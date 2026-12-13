#![windows_subsystem = "windows"]
mod desktop;
mod firmware;
mod hii;
mod library;
mod navigation;
mod plan;
mod profile;
mod update;

use serde_json::json;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::mpsc::{Receiver, RecvTimeoutError},
    time::Duration,
};
use windows::{Win32::System::Registry::*, core::*};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn main() {
    if let Err(e) = desktop::run() {
        desktop::show_error(&e.to_string());
    }
}

fn system_value(key: PCWSTR, name: PCWSTR) -> Option<String> {
    let mut buffer = [0u16; 256];
    let mut size = size_of_val(&buffer) as u32;
    unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            key,
            name,
            RRF_RT_REG_SZ,
            None,
            Some(buffer.as_mut_ptr().cast()),
            Some(&mut size),
        )
        .ok()
        .ok()?;
    }
    Some(
        String::from_utf16_lossy(&buffer[..buffer.iter().position(|&n| n == 0)?])
            .trim()
            .to_owned(),
    )
}
fn root() -> PathBuf {
    if let Ok(exe) = std::env::current_exe()
        && let Some(base) = exe
            .ancestors()
            .skip(1)
            .take(4)
            .find(|p| p.join("Originals").is_dir())
    {
        return base.to_owned();
    }
    std::env::current_dir().unwrap_or_default()
}
fn stamps(root: &Path) -> Vec<(PathBuf, u64, Option<std::time::SystemTime>)> {
    let mut items = Vec::new();
    for dir in ["Originals/Profiles", "Database/Profiles"] {
        let Ok(entries) = fs::read_dir(root.join(dir)) else {
            continue;
        };
        for entry in entries.flatten() {
            if let Ok(m) = entry.metadata()
                && m.is_file()
            {
                items.push((entry.path(), m.len(), m.modified().ok()));
            }
        }
    }
    items.sort();
    items
}
fn image_data(bytes: &[u8]) -> Result<String> {
    use windows::Win32::Security::Cryptography::*;
    let flags = CRYPT_STRING(CRYPT_STRING_BASE64.0 | CRYPT_STRING_NOCRLF);
    let mut size = 0;
    // The Windows encoder includes the final NUL in its size query only.
    unsafe {
        CryptBinaryToStringA(bytes, flags, None, &mut size).ok()?;
        let mut data = vec![0; size as usize];
        CryptBinaryToStringA(bytes, flags, Some(PSTR(data.as_mut_ptr())), &mut size).ok()?;
        data.truncate(size as usize);
        Ok(String::from_utf8(data)?)
    }
}
fn device() -> serde_json::Value {
    let bios = w!("HARDWARE\\DESCRIPTION\\System\\BIOS");
    json!({
        "board":system_value(bios,w!("BaseBoardProduct")),
        "version":system_value(bios,w!("BIOSVersion")),
        "cpu":system_value(w!("HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0"),w!("ProcessorNameString")),
    })
}
fn valid_appearance(s: &str) -> bool {
    matches!(
        s.split_once(':'),
        Some(("dark" | "oled" | "light", "standard" | "expert"))
    )
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Hardware {
    goal: String,
    modules: String,
    ram: String,
    cooling: String,
    gpu: String,
    compact: bool,
}
fn hardware(bytes: &[u8]) -> Result<Hardware> {
    let h: Hardware = serde_json::from_slice(bytes)?;
    if !matches!(
        h.goal.as_str(),
        "balanced" | "gaming" | "quiet" | "speed" | "stable" | "eco"
    ) || !matches!(h.modules.as_str(), "" | "1" | "2" | "4")
        || [&h.ram, &h.cooling, &h.gpu]
            .iter()
            .any(|v| v.chars().count() > 80 || v.chars().any(char::is_control))
    {
        return Err("Invalid hardware profile".into());
    }
    Ok(h)
}

#[test]
fn hardware_fields() {
    let valid = r#"{"goal":"eco","modules":"4","ram":"Kit","gpu":"","cooling":"","compact":false}"#;
    assert!(hardware(valid.as_bytes()).is_ok());
    for bad in [
        valid.replace("eco", "auto"),
        valid.replace('4', "8"),
        valid.replace("Kit", &"A".repeat(81)),
        valid.replace("Kit", r"\n"),
    ] {
        assert!(hardware(bad.as_bytes()).is_err());
    }
}

fn worker(commands: Receiver<String>, handle: usize, send: impl Fn(String)) {
    let root = root();
    let mut snapshot = stamps(&root);
    let mut initialized = false;
    let auto = root.join("Database/auto-update");
    let mut lib = library::Library::default();
    loop {
        let command = match commands.recv_timeout(Duration::from_secs(5)) {
            Ok(s) => s,
            Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => {
                if !initialized || stamps(&root) == snapshot {
                    continue;
                }
                "load".to_owned()
            }
        };
        if let Some(value) = command
            .strip_prefix("appearance:")
            .filter(|s| valid_appearance(s))
        {
            if let Err(e) = update::database(&root)
                .and_then(|dir| update::replace_local(&dir.join("appearance"), value.as_bytes()))
            {
                send(json!({"error":format!("View not saved · {e}")}).to_string());
            }
            continue;
        }
        if let Some(request) = command.strip_prefix("hardware:") {
            let result = hardware(request.as_bytes()).and_then(|h| {
                update::replace_local(
                    &update::database(&root)?.join("hardware.json"),
                    &serde_json::to_vec(&h)?,
                )?;
                Ok(h)
            });
            send(
                match result {
                    Ok(h) => json!({"hardwareSaved":h}),
                    Err(e) => json!({"hardwareError":e.to_string()}),
                }
                .to_string(),
            );
            continue;
        }
        if let Some(request) = command.strip_prefix("details:") {
            send(
                match profile::save_details(&root, &mut lib.profiles, request) {
                    Ok(_) => json!({"detailsSaved":true}),
                    Err(e) => json!({"detailsError":e.to_string()}),
                }
                .to_string(),
            );
            continue;
        }
        if command.starts_with("import-") {
            if command == "import-plan" {
                let restored = desktop::pick_file(handle, &command)
                    .and_then(|path| path.map(|p| plan::restore(&root, &mut lib, &p)).transpose());
                send(match restored{
                    Ok(Some((version,name)))=>json!({"data":lib,"device":device(),"imported":{"version":version,"plan":name}}),
                    Ok(None)=>json!({"importCancelled":true}),
                    Err(e)=>json!({"importError":e.to_string()}),
                }.to_string());
                continue;
            }
            let import = desktop::pick_file(handle, &command).and_then(|path| {
                path.map(|p| library::import(&root, &lib, &p, &command))
                    .transpose()
            });
            let response = match import {
                Ok(Some((version, name))) => {
                    snapshot = stamps(&root);
                    lib = library::load(&root);
                    json!({"data":lib,"device":device(),"automatic":auto.is_file(),"imported":{"version":version,"name":name}})
                }
                Ok(None) => json!({"importCancelled":true}),
                Err(e) => json!({"importError":e.to_string()}),
            };
            send(response.to_string());
            continue;
        }
        if let Some(request) = command.strip_prefix("preview:") {
            send(
                match plan::preview(&root, &lib, request) {
                    Ok(summary) => json!({"preview":request,"summary":summary}),
                    Err(e) => json!({"preview":request,"failure":e.to_string()}),
                }
                .to_string(),
            );
            continue;
        }
        if command == "portable" {
            let result = std::env::current_exe()
                .map_err(Into::into)
                .and_then(|exe| library::portable(&root, &lib, &exe));
            send(
                match result {
                    Ok(path) => json!({"portable":path}),
                    Err(e) => json!({"portableError":e.to_string()}),
                }
                .to_string(),
            );
            continue;
        }
        if let Some(request) = command.strip_prefix("export:") {
            send(
                match plan::export(&root, &lib, request) {
                    Ok(path) => json!({"exported":path}),
                    Err(e) => json!({"planError":e.to_string()}),
                }
                .to_string(),
            );
            continue;
        }
        if let Some(request) = command.strip_prefix("plan:") {
            let result = plan::edit(&root, &mut lib, request);
            send(
                match result {
                    Ok(archive) => json!({"saved":archive,"values":lib.plans[&archive]}),
                    Err(e) => json!({"planError":e.to_string()}),
                }
                .to_string(),
            );
            continue;
        }
        if let Some(number) = command
            .strip_prefix("picture:")
            .and_then(|n| n.parse::<usize>().ok())
        {
            let result = lib
                .picture(&root, number)
                .and_then(|bytes| image_data(&bytes));
            send(
                match result {
                    Ok(data) => json!({"picture":number,"bmp":data}),
                    Err(e) => json!({"picture":number,"failure":e.to_string()}),
                }
                .to_string(),
            );
            continue;
        }
        let mut check = matches!(command.as_str(), "update" | "check");
        if command.starts_with("auto-") {
            let enabled = command == "auto-on";
            let error = update::automatic(&root, enabled)
                .err()
                .map(|e| e.to_string());
            check = enabled && error.is_none();
            send(json!({"automatic":auto.is_file(),"error":error}).to_string());
        }
        if command == "load" {
            snapshot = stamps(&root);
            lib = library::load(&root);
            check = !initialized && auto.is_file();
            let appearance = library::read(&root.join("Database/appearance"), 32)
                .ok()
                .and_then(|bytes| String::from_utf8(bytes).ok())
                .filter(|s| valid_appearance(s));
            let system = library::read(&root.join("Database/hardware.json"), 4096)
                .ok()
                .and_then(|bytes| hardware(&bytes).ok());
            initialized = true;
            send(json!({"data":lib,"device":device(),"automatic":auto.is_file(),"appearance":appearance,"hardware":system}).to_string());
        }
        if check && command != "update" {
            send(json!({"checking":true}).to_string());
            let system = device();
            let installed = if system["board"] == "X870E Nova WiFi" {
                system["version"].as_str()
            } else {
                None
            };
            let result =
                update::availability(installed, lib.firmware.first().map(|f| f.version.as_str()));
            send(json!({"availability":result}).to_string());
            continue;
        }
        if check {
            let Some(current) = lib.firmware.first() else {
                send(json!({"error":"No local reference version"}).to_string());
                continue;
            };
            send(json!({"checking":true}).to_string());
            let status = update::check(&root, &current.version)
                .unwrap_or_else(|e| format!("Fetch failed · {e}"));
            // Earlier versions may already have been committed if a later download failed.
            snapshot = stamps(&root);
            lib = library::load(&root);
            send(
                json!({"data":lib,"device":device(),"automatic":auto.is_file(),"status":status})
                    .to_string(),
            );
        }
    }
}
