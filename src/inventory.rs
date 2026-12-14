//! Read-only Windows inventory, independent of the loaded BIOS archive.
use serde_json::{Value, json};
use std::{
    io::Read,
    os::windows::process::CommandExt,
    path::PathBuf,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use windows::Win32::{
    Graphics::Dxgi::{CreateDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE, IDXGIFactory1},
    System::SystemInformation::GetSystemDirectoryW,
};

// Select public inventory fields explicitly. No serials, machine identifiers or firmware writes.
const QUERY: &str = r#"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$p = @{ OperationTimeoutSec = 3; ErrorAction = 'SilentlyContinue' }
$cpu = @(Get-CimInstance Win32_Processor @p |
  Select-Object Name, NumberOfCores, NumberOfLogicalProcessors, MaxClockSpeed, L2CacheSize, L3CacheSize, VirtualizationFirmwareEnabled)
$memory = @(Get-CimInstance Win32_PhysicalMemory @p |
  Select-Object Capacity, ConfiguredClockSpeed, SMBIOSMemoryType, FormFactor, Manufacturer, PartNumber)
$arrays = @(Get-CimInstance Win32_PhysicalMemoryArray -Filter 'Use=3' @p |
  Select-Object MemoryDevices)
$video = @(Get-CimInstance Win32_VideoController @p | Select-Object Name, DriverVersion)
$os = Get-CimInstance Win32_OperatingSystem @p | Select-Object -First 1 -Property TotalVisibleMemorySize
@{cpu=$cpu; memory=$memory; arrays=$arrays; video=$video; usableKiB=$os.TotalVisibleMemorySize} |
  ConvertTo-Json -Compress -Depth 4
"#;

fn cim_inventory() -> Option<Value> {
    let mut system = [0; 1024];
    let len = unsafe { GetSystemDirectoryW(Some(&mut system)) } as usize;
    if len == 0 || len >= system.len() {
        return None;
    }
    let exe = PathBuf::from(String::from_utf16_lossy(&system[..len]))
        .join(r"WindowsPowerShell\v1.0\powershell.exe");
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mut child = Command::new(exe)
        .creation_flags(CREATE_NO_WINDOW)
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            QUERY,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let stdout = child.stdout.take()?;
    let output = thread::spawn(move || {
        let mut bytes = Vec::new();
        stdout.take(128 * 1024).read_to_end(&mut bytes).ok()?;
        serde_json::from_slice::<Value>(&bytes).ok()
    });
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return output.join().ok().flatten(),
            Ok(Some(_)) => return None,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(40)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

fn adapters(video: &Value) -> Vec<Value> {
    let Ok(factory) = (unsafe { CreateDXGIFactory1::<IDXGIFactory1>() }) else {
        return Vec::new();
    };
    (0..32)
        .map_while(|i| unsafe { factory.EnumAdapters1(i).ok() })
        .filter_map(|adapter| {
            let d = unsafe { adapter.GetDesc1().ok()? };
            if d.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 != 0 {
                return None;
            }
            let len = d
                .Description
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(d.Description.len());
            let name = String::from_utf16_lossy(&d.Description[..len]);
            let mut candidates = video.as_array().into_iter().flatten().filter(|v| {
                v["Name"]
                    .as_str()
                    .is_some_and(|s| s.trim().eq_ignore_ascii_case(name.trim()))
            });
            let driver = candidates.next().and_then(|v| v["DriverVersion"].as_str());
            Some(json!({
                "name": name.trim(),
                "dedicated": d.DedicatedVideoMemory,
                "shared": d.SharedSystemMemory,
                "driver": driver.filter(|_| candidates.next().is_none())
            }))
        })
        .collect()
}

pub fn read() -> Value {
    let mut data = cim_inventory()
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}));
    data["gpu"] = json!(adapters(&data["video"]));
    if data["gpu"].as_array().is_some_and(Vec::is_empty) {
        data["gpu"] =
            json!(data["video"].as_array().into_iter().flatten().filter_map(|v| {
            Some(json!({"name": v["Name"].as_str()?.trim(), "driver": v["DriverVersion"]}))
        }).collect::<Vec<_>>());
    }
    data.as_object_mut().unwrap().remove("video");
    data
}
