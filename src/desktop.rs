use crate::Result;
use std::{
    cell::{Cell, RefCell},
    ptr,
    sync::mpsc,
};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::{
    Win32::{
        Foundation::*,
        Graphics::Dwm::{DWMWA_CAPTION_COLOR, DwmSetWindowAttribute},
        System::{
            Com::*,
            LibraryLoader::GetModuleHandleW,
            WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
        },
        UI::{HiDpi::*, WindowsAndMessaging::*},
    },
    core::*,
};

pub(crate) fn allowed_source(url: &str) -> bool {
    matches!(
        url,
        "https://www.amd.com/en/products/processors/desktops/ryzen/9000-series/amd-ryzen-9-9950x3d.html"
            | "https://www.amd.com/en/products/processors/technologies/expo.html"
            | "https://www.amd.com/en/resources/support-articles/faqs/CPU-PB2.html"
            | "https://docs.amd.com/r/en-US/68886-ryzen-master-user-guide/CPU"
            | "https://www.amd.com/en/resources/support-articles/faqs/TS-TIPS.html"
            | "https://pg.asrock.com/mb/amd/X870E%20Nova%20WiFi/bios.html"
            | "https://pg.asrock.com/mb/AMD/X870E%20Nova%20WiFi/index.asp#Specification"
            | "https://download.asrock.com/Manual/Software/AMD%20X870/Software_BIOS%20Setup%20Guide_English.pdf"
            | "https://www.amd.com/content/dam/amd/en/documents/processor-tech-docs/user-guides/53987_1.pdf"
    )
}

pub(crate) fn open_source(url: &str) -> bool {
    if !allowed_source(url) {
        return false;
    }
    // Wait for Windows on the worker, keeping the WebView message loop responsive.
    if unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.is_err() {
        return false;
    }
    let launched = windows::Foundation::Uri::CreateUri(&HSTRING::from(url))
        .and_then(|uri| windows::System::Launcher::LaunchUriAsync(&uri))
        .and_then(|operation| operation.get());
    unsafe { RoUninitialize() };
    launched.unwrap_or(false)
}

#[test]
fn source_links_are_explicit() {
    let guide = include_str!("guide.js");
    let urls: Vec<_> = guide
        .split('"')
        .filter(|s| s.starts_with("www.amd.com/") || s.starts_with("docs.amd.com/"))
        .collect();
    assert_eq!(urls.len(), 5);
    for path in urls {
        let url = format!("https://{path}");
        assert!(allowed_source(&url));
        assert!(!allowed_source(&format!("{url}?redirect=file:///C:/")));
        assert!(!allowed_source(&format!("http://{path}")));
    }
    assert!(!allowed_source("file:///C:/Windows/explorer.exe"));
    let asrock = include_str!("menu.js")
        .split('"')
        .find(|s| s.starts_with("https://pg.asrock.com/"))
        .unwrap();
    assert!(allowed_source(asrock));
    assert!(!allowed_source(&asrock.replace("Nova", "Challenger")));
    assert!(!allowed_source(&format!("{asrock}?redirect=file:///C:/")));
    let spec = include_str!("view.js")
        .split('"')
        .find(|s| s.starts_with("https://pg.asrock.com/"))
        .unwrap();
    assert!(allowed_source(spec));
    assert!(!allowed_source(&spec.replace("#Specification", "#BIOS")));
    let setup = guide
        .split('"')
        .find(|s| s.starts_with("https://download.asrock.com/Manual/"))
        .unwrap();
    assert!(allowed_source(setup));
    assert!(!allowed_source(&format!("{setup}?file=other")));
    let raid = guide
        .split('"')
        .find(|s| s.ends_with("/53987_1.pdf"))
        .unwrap();
    assert!(allowed_source(raid));
    assert!(!allowed_source(&raid.replace("53987_1", "other")));
}

thread_local! {
    static CONTROLLER:RefCell<Option<ICoreWebView2Controller>>=const{RefCell::new(None)};
    static INTEGRATED_CAPTION: Cell<bool> = const { Cell::new(false) };
}

fn color_caption(hwnd: HWND, theme: &str) {
    let color: u32 = match theme {
        "light" => 0x00ff_ffff,
        "oled" => 0,
        _ => 0x0019_1410,
    };
    // Keep the remaining Windows resize frame in the same color as the title bar.
    unsafe {
        let _ = DwmSetWindowAttribute(hwnd, DWMWA_CAPTION_COLOR, ptr::from_ref(&color).cast(), 4);
    }
}

unsafe extern "system" fn window_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    unsafe {
        match msg {
            WM_NCCALCSIZE if wp.0 != 0 && INTEGRATED_CAPTION.get() => {
                let params = lp.0 as *mut NCCALCSIZE_PARAMS;
                let top = (*params).rgrc[0].top;
                let _ = DefWindowProcW(hwnd, msg, wp, lp);
                let dpi = GetDpiForWindow(hwnd);
                (*params).rgrc[0].top = top
                    + GetSystemMetricsForDpi(SM_CYSIZEFRAME, dpi)
                    + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi);
            }
            WM_MOVE | WM_MOVING => {
                if let Some(controller) = CONTROLLER.with(|slot| slot.borrow().clone()) {
                    let _ = controller.NotifyParentWindowPositionChanged();
                }
                return DefWindowProcW(hwnd, msg, wp, lp);
            }
            WM_DPICHANGED => {
                let bounds = &*(lp.0 as *const RECT);
                let _ = SetWindowPos(
                    hwnd,
                    None,
                    bounds.left,
                    bounds.top,
                    bounds.right - bounds.left,
                    bounds.bottom - bounds.top,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                );
            }
            WM_SIZE => {
                CONTROLLER.with(|slot| {
                    let controller = slot.borrow().clone();
                    let mut bounds = RECT::default();
                    if let Some(c) = controller
                        && GetClientRect(hwnd, &mut bounds).is_ok()
                    {
                        let _ = c.SetBounds(bounds);
                        if wp.0 != SIZE_MINIMIZED as usize
                            && INTEGRATED_CAPTION.get()
                            && let Ok(view) = c.CoreWebView2()
                        {
                            let state = if wp.0 == SIZE_MAXIMIZED as usize {
                                w!("{\"windowMaximized\":true}")
                            } else {
                                w!("{\"windowMaximized\":false}")
                            };
                            let _ = view.PostWebMessageAsJson(state);
                        }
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

#[test]
fn dpi_change_applies_the_suggested_window_bounds() {
    let suggested = RECT {
        left: 164,
        top: 120,
        right: 1284,
        bottom: 880,
    };
    unsafe {
        let window = CreateWindowExW(
            Default::default(),
            w!("STATIC"),
            w!(""),
            WS_POPUP,
            20,
            20,
            900,
            600,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        let result = window_proc(
            window,
            WM_DPICHANGED,
            WPARAM(144 | (144 << 16)),
            LPARAM(ptr::from_ref(&suggested) as isize),
        );
        let mut actual = RECT::default();
        let measured = GetWindowRect(window, &mut actual);
        DestroyWindow(window).unwrap();
        measured.unwrap();
        assert_eq!(result.0, 0);
        assert_eq!(actual, suggested);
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
        let instance = HINSTANCE(GetModuleHandleW(None)?.0);
        let class = WNDCLASSW {
            lpfnWndProc: Some(window_proc),
            hInstance: instance,
            hIcon: LoadIconW(Some(instance), PCWSTR(1 as _))?,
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
        let integrated_caption = settings
            .cast::<ICoreWebView2Settings9>()
            .is_ok_and(|settings| settings.SetIsNonClientRegionSupportEnabled(true).is_ok());
        if integrated_caption {
            INTEGRATED_CAPTION.set(true);
            color_caption(window, "dark");
            SetWindowPos(
                window,
                None,
                0,
                0,
                0,
                0,
                SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
            )?;
        }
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
                    // The only allowed navigation is the embedded NavigateToString document.
                    let mut source = PWSTR(ptr::null_mut());
                    a.Source(&mut source)?;
                    if CoTaskMemPWSTR::from(source).to_string() != "about:blank" {
                        return Ok(());
                    }
                    let mut msg = PWSTR(ptr::null_mut());
                    a.TryGetWebMessageAsString(&mut msg)?;
                    let text = CoTaskMemPWSTR::from(msg).to_string();
                    if let Some(theme @ ("light" | "dark" | "oled")) = text.strip_prefix("caption:") {
                        if integrated_caption {
                            color_caption(window, theme);
                        }
                        return Ok(());
                    }
                    if let Some(action) = text.strip_prefix("window:") {
                        let system_command = match action {
                            "minimize" => SC_MINIMIZE,
                            "toggle" if IsZoomed(window).as_bool() => SC_RESTORE,
                            "toggle" => SC_MAXIMIZE,
                            "close" => SC_CLOSE,
                            _ => return Ok(()),
                        };
                        let _ = PostMessageW(Some(window), WM_SYSCOMMAND, WPARAM(system_command as usize), LPARAM(0));
                        return Ok(());
                    }
                    let allowed = matches!(text.as_str(), "portable" | "load" | "check" | "update" | "auto-on" | "auto-off" | "import-profile" | "import-bios" | "import-online" | "import-plan")
                        || text.strip_prefix("source:").is_some_and(allowed_source)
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
                            } else if pending.starts_with("source:"){
                                serde_json::json!({"sourceStatus":"Workbench is busy. Please try again."})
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
            .replace(
                "/* HISTORICAL HELP */",
                &include_str!("historical-help-4.70.json").replace('<', "\\u003c"),
            )
            .replace(
                "/* CAPTION */",
                if integrated_caption {
                    "integratedCaption"
                } else {
                    ""
                },
            )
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
