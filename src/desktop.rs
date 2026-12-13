use crate::Result;
use std::{cell::RefCell, ptr, sync::mpsc};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::{
    Win32::{
        Foundation::*,
        System::{Com::*, LibraryLoader::GetModuleHandleW},
        UI::{HiDpi::*, WindowsAndMessaging::*},
    },
    core::*,
};

thread_local! {
    static CONTROLLER:RefCell<Option<ICoreWebView2Controller>>=const{RefCell::new(None)};
}

unsafe extern "system" fn window_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    unsafe {
        match msg {
            WM_SIZE => {
                CONTROLLER.with(|slot| {
                    let controller = slot.borrow().clone();
                    let mut bounds = RECT::default();
                    if let Some(c) = controller
                        && GetClientRect(hwnd, &mut bounds).is_ok()
                    {
                        let _ = c.SetBounds(bounds);
                    }
                });
            }
            WM_GETMINMAXINFO => {
                let limits = &mut *(lp.0 as *mut MINMAXINFO);
                limits.ptMinTrackSize = POINT { x: 850, y: 570 };
            }
            WM_DESTROY => PostQuitMessage(0),
            _ => return DefWindowProcW(hwnd, msg, wp, lp),
        }
        LRESULT(0)
    }
}

fn create_controller(window: HWND) -> Result<ICoreWebView2Controller> {
    let (send, recv) = mpsc::channel();
    CreateCoreWebView2EnvironmentCompletedHandler::wait_for_async_operation(
        Box::new(|handler| unsafe {
            CreateCoreWebView2Environment(&handler).map_err(webview2_com::Error::WindowsError)
        }),
        Box::new(move |status, env| {
            let _ = send.send(status.map(|_| env));
            Ok(())
        }),
    )?;
    let env = recv.recv()??.ok_or("WebView2 Runtime missing")?;
    let (send, recv) = mpsc::channel();
    CreateCoreWebView2ControllerCompletedHandler::wait_for_async_operation(
        Box::new(move |handler| unsafe {
            env.CreateCoreWebView2Controller(window, &handler)
                .map_err(webview2_com::Error::WindowsError)
        }),
        Box::new(move |status, controller| {
            let _ = send.send(status.map(|_| controller));
            Ok(())
        }),
    )?;
    recv.recv()??
        .ok_or_else(|| "WebView2 initialization failed".into())
}

pub fn show_error(error: &str) {
    unsafe {
        MessageBoxW(
            None,
            &HSTRING::from(error),
            w!("BIOS Workbench"),
            MB_ICONERROR,
        );
    }
}
pub fn pick_file(handle: usize, command: &str) -> Result<Option<std::path::PathBuf>> {
    use std::{ffi::OsString, os::windows::ffi::OsStringExt};
    use windows::Win32::UI::Controls::Dialogs::*;
    let mut buffer = vec![0u16; 32768];
    let exports = crate::root().join("Database");
    let initial = HSTRING::from(exports.as_os_str());
    let mut dialog = OPENFILENAMEW {
        lpstrInitialDir: if command == "import-plan" && exports.is_dir() {
            PCWSTR(initial.as_ptr())
        } else {
            PCWSTR::null()
        },
        lStructSize: size_of::<OPENFILENAMEW>() as u32,
        hwndOwner: HWND(handle as _),
        lpstrFile: PWSTR(buffer.as_mut_ptr()),
        nMaxFile: buffer.len() as u32,
        lpstrTitle: if command == "import-plan" {
            w!("Import Workbench plan as copy")
        } else if command != "import-profile" {
            w!("Import BIOS version")
        } else {
            w!("Import BIOS profile")
        },
        lpstrFilter: if command == "import-plan" {
            w!("Workbench exports\0Custom-*.json\0All JSON files\0*.json\0")
        } else if command != "import-profile" {
            w!("ASRock BIOS (*.zip)\0*.zip\0")
        } else {
            w!("A25 profile (all files)\0*.*\0")
        },
        Flags: OFN_FILEMUSTEXIST
            | OFN_PATHMUSTEXIST
            | OFN_NOCHANGEDIR
            | OFN_DONTADDTORECENT
            | OFN_EXPLORER,
        ..Default::default()
    };
    unsafe {
        if !GetOpenFileNameW(&mut dialog).as_bool() {
            let code = CommDlgExtendedError().0;
            if code == 0 {
                return Ok(None);
            }
            return Err(format!("Windows file picker failed ({code:#x})").into());
        }
    }
    let end = buffer
        .iter()
        .position(|&n| n == 0)
        .ok_or("File path too long")?;
    Ok(Some(OsString::from_wide(&buffer[..end]).into()))
}

pub fn run() -> Result<()> {
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let class = WNDCLASSW {
            lpfnWndProc: Some(window_proc),
            hInstance: HINSTANCE(GetModuleHandleW(None)?.0),
            lpszClassName: w!("BIOSWorkbench"),
            hCursor: LoadCursorW(None, IDC_ARROW)?,
            ..Default::default()
        };
        if RegisterClassW(&class) == 0 {
            return Err(windows::core::Error::from_win32().into());
        }
        let width = (GetSystemMetrics(SM_CXSCREEN) - 100).clamp(900, 1560);
        let height = (GetSystemMetrics(SM_CYSCREEN) - 140).clamp(610, 1000);
        let window = CreateWindowExW(
            Default::default(),
            class.lpszClassName,
            w!("BIOS Workbench  ·  ASRock X870E Nova WiFi"),
            WS_OVERLAPPEDWINDOW,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            width,
            height,
            None,
            None,
            Some(class.hInstance),
            None,
        )?;
        let controller = create_controller(window)?;
        CONTROLLER.with(|slot| slot.replace(Some(controller.clone())));
        controller
            .cast::<ICoreWebView2Controller4>()?
            .SetAllowExternalDrop(false)?;
        let view = controller.CoreWebView2()?;
        let settings = view.Settings()?;
        settings.SetAreDevToolsEnabled(false)?;
        settings.SetAreDefaultContextMenusEnabled(false)?;
        settings.SetAreHostObjectsAllowed(false)?;
        settings.SetIsStatusBarEnabled(false)?;
        let mut token = 0;
        view.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(|_, args| {
                if let Some(a) = args {
                    a.SetHandled(true)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        // The only navigation is our own NavigateToString, issued before ShowWindow.
        let mut initial = true;
        view.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                if let Some(a) = args {
                    a.SetCancel(!initial)?;
                    initial = false;
                }
                Ok(())
            })),
            &mut token,
        )?;
        let (command, commands) = mpsc::sync_channel(3);
        view.add_WebMessageReceived(
            &WebMessageReceivedEventHandler::create(Box::new(move |sender, args| {
                if let Some(a) = args {
                    let mut msg = PWSTR(ptr::null_mut());
                    a.TryGetWebMessageAsString(&mut msg)?;
                    let text = CoTaskMemPWSTR::from(msg).to_string();
                    let allowed = matches!(text.as_str(), "portable" | "load" | "check" | "update" | "auto-on" | "auto-off" | "import-profile" | "import-bios" | "import-online" | "import-plan")
                        || text.strip_prefix("appearance:").is_some_and(crate::valid_appearance)
                        || (text.starts_with("plan:") && text.len()<=512000)
                        || (text.starts_with("hardware:") && text.len()<=4096)
                        || (text.starts_with("details:") && text.len() <= 16384)
                        || ((text.starts_with("export:") || text.starts_with("preview:")) && text.len()<=2048)
                        || text
                            .strip_prefix("picture:")
                            .is_some_and(|s| s.parse::<usize>().is_ok());
                    if allowed && let Err(mpsc::TrySendError::Full(pending))=command.try_send(text)
                        && let Some(view)=sender
                    {
                            let reply=if pending=="portable"{
                                serde_json::json!({"portableError":"Database busy."})
                            } else if pending.starts_with("hardware:"){
                                serde_json::json!({"hardwareError":"Database busy. Please save again."})
                            } else if pending.starts_with("details:"){
                                serde_json::json!({"detailsError":"Database busy. Please save again."})
                            } else if pending.starts_with("plan:") || pending.starts_with("export:"){
                                serde_json::json!({"planError":"Database busy. Please save again."})
                            } else if let Some(request)=pending.strip_prefix("preview:"){
                                serde_json::json!({"preview":request,"failure":"Database busy. Please check again."})
                            } else if pending.starts_with("import-") {serde_json::json!({"importError":"Database busy."})} else if let Some(n)=pending.strip_prefix("picture:"){
                                serde_json::json!({"picture":n.parse::<usize>().ok(),"failure":"Database busy."})
                            } else {serde_json::json!({"error":"Database busy."})};
                            view.PostWebMessageAsJson(&HSTRING::from(reply.to_string()))?;
                    }
                }
                Ok(())
            })),
            &mut token,
        )?;
        let (report, reports) = mpsc::channel::<String>();
        let handle = window.0 as usize;
        std::thread::spawn(move || {
            crate::worker(commands, handle, move |json| {
                if report.send(json).is_ok() {
                    let _ = PostMessageW(Some(HWND(handle as _)), WM_APP, WPARAM(0), LPARAM(0));
                }
            });
        });
        let page = include_str!("index.html")
            .replace("/* STYLE */", include_str!("style.css"))
            .replace(
                "/* SCRIPT */",
                concat!(
                    include_str!("view.js"),
                    "\n",
                    include_str!("plan.js"),
                    "\n",
                    include_str!("guide.js"),
                    "\n",
                    include_str!("menu.js")
                ),
            );
        view.NavigateToString(&HSTRING::from(page))?;
        let mut bounds = RECT::default();
        GetClientRect(window, &mut bounds)?;
        controller.SetBounds(bounds)?;
        controller.SetIsVisible(true)?;
        let _ = ShowWindow(window, SW_SHOW);
        let _ = controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
        let mut message = MSG::default();
        while GetMessageW(&mut message, None, 0, 0).0 > 0 {
            if message.message == WM_APP && message.hwnd == window {
                for json in reports.try_iter() {
                    view.PostWebMessageAsJson(&HSTRING::from(json))?;
                }
            } else {
                let _ = TranslateMessage(&message);
                DispatchMessageW(&message);
            }
        }
        CONTROLLER.with(|slot| slot.replace(None));
        controller.Close()?;
    }
    Ok(())
}
