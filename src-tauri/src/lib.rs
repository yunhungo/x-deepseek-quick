// @created 2026-11-03
// @description 组装桌面窗口、磨砂材质与链接处理
// @author yunhungo
//! DeepSeek Glass — a native window around the public DeepSeek chat page.
//!
//! The webview loads `https://chat.deepseek.com/` (or the URL in launcher.json).
//! Window material, transparency, and the title bar live in `tauri.conf.json`.
//! Rust adds the background softening script and popup handling for sign-in.

mod config;
mod desktop_links;
mod open_shortcut;
mod providers;
mod service_menu;
mod window_controls;
mod window_layout;

#[cfg(target_os = "linux")]
mod linux_glass;

#[cfg(target_os = "macos")]
mod macos_glass;

#[cfg(target_os = "macos")]
mod macos_shortcut;

use std::sync::atomic::{AtomicBool, Ordering};

use config::Settings;
use tauri::{
    AppHandle, Manager, RunEvent, WindowEvent,
    webview::{WebviewWindow, WebviewWindowBuilder},
};
use url::Url;

const MAIN_LABEL: &str = "main";

struct QuitFlag(AtomicBool);

// WKWebView may omit the DOM keyup for a Command chord after focus moves.
#[tauri::command]
fn history_modifiers_held() -> bool {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSEvent, NSEventModifierFlags as Modifiers};
        NSEvent::modifierFlags_class().contains(Modifiers::Command | Modifiers::Shift)
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Accelerated WebKit compositing needs DRI3. Without it (llvmpipe, many
    // VNC servers) a translucent CSS color is flattened against white, so the
    // frosted page looks solid. Software compositing keeps the alpha channel
    // and lets the window compositor show through. Set the variable to 0
    // before launch to opt back into the GPU path.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_COMPOSITING_MODE").is_none() {
        // SAFETY: this runs before Tauri spawns threads, so no other thread
        // is reading the environment at the same time.
        unsafe {
            std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
        }
    }

    let mut builder = tauri::Builder::default().plugin(tauri_plugin_http::init());

    #[cfg(desktop)]
    {
        use tauri_plugin_window_state::StateFlags;

        builder = builder
            .plugin(tauri_plugin_global_shortcut::Builder::new().build())
            .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
                reveal(app);
            }))
            .plugin(
                tauri_plugin_window_state::Builder::default()
                    .with_denylist(&[
                        service_menu::PICKER,
                        window_controls::LABEL,
                        window_layout::POPOVER,
                    ])
                    .with_state_flags(
                        StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED,
                    )
                    .build(),
            );
    }

    builder
        .invoke_handler(tauri::generate_handler![
            history_modifiers_held,
            service_menu::get_service_preferences,
            service_menu::sync_api_chats,
            service_menu::edit_active_chat,
            service_menu::take_chat_to_edit,
            service_menu::set_default_provider,
            service_menu::set_provider_order,
            service_menu::set_service_shortcut,
            open_shortcut::set_open_shortcut,
            open_shortcut::set_pin_shortcut,
            service_menu::open_window_settings,
            window_controls::window_pin_state,
            window_controls::toggle_window_pin,
            window_controls::set_window_controls_expanded,
            service_menu::open_provider,
            service_menu::current_service,
            service_menu::highlight_provider,
            service_menu::close_service_picker,
            window_layout::get_window_layouts,
            window_layout::save_window_layouts,
            window_layout::apply_window_layout,
            window_layout::restore_window_layout,
            window_layout::capture_current_window_layout,
            window_layout::toggle_layout_popover,
            window_layout::close_layout_popover,
            window_layout::open_layout_settings,
        ])
        .on_menu_event(service_menu::on_menu)
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.manage(QuitFlag(AtomicBool::new(false)));

            let settings = Settings::load(app.handle());
            let home = Url::parse(&settings.chat_url)?;
            app.manage(providers::Sessions::load(app.handle(), home)?);
            app.manage(window_layout::WindowLayouts::load(app.handle())?);
            service_menu::install(app.handle())?;
            open_main(app.handle(), &settings)?;
            open_shortcut::install(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build DeepSeek Glass")
        .run(on_run_event);
}

fn remember_main(app: &AppHandle) {
    if let Some(url) = app
        .get_webview_window(MAIN_LABEL)
        .and_then(|window| window.url().ok())
    {
        app.state::<providers::Sessions>().remember(url);
    }
}

fn on_run_event(app: &AppHandle, event: RunEvent) {
    if matches!(event, RunEvent::ExitRequested { .. }) {
        remember_main(app);
    }
    // ExitRequested is emitted before windows are torn down, so the close
    // handler can tell a real quit (Command+Q) from the red close button.
    #[cfg(target_os = "macos")]
    match event {
        RunEvent::ExitRequested { .. } => {
            app.state::<QuitFlag>().0.store(true, Ordering::SeqCst);
        }
        RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => reveal(app),
        _ => {}
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, event);
    }
}

fn open_main(app: &AppHandle, settings: &Settings) -> Result<(), Box<dyn std::error::Error>> {
    let mut window_cfg = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == MAIN_LABEL)
        .cloned()
        .ok_or("tauri.conf.json is missing the main window")?;

    let sessions = app.state::<providers::Sessions>();
    window_cfg.always_on_top = sessions.always_on_top();
    window_cfg.url = tauri::WebviewUrl::External(sessions.destination(app, &sessions.active())?);
    let navigation_app = app.clone();

    let prelude = settings.prelude_script();
    let links = desktop_links::DesktopLinks::new(&Url::parse(&settings.chat_url)?);
    let link_app = app.clone();
    let script_path = if cfg!(debug_assertions) {
        std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("scripts/glass.js")
    } else {
        app.path()
            .resolve("scripts/glass.js", tauri::path::BaseDirectory::Resource)?
    };
    let glass_script = std::fs::read_to_string(script_path)?;
    let window_builder = WebviewWindowBuilder::from_config(app, &window_cfg)?
        .initialization_script(prelude)
        .initialization_script(glass_script)
        .initialization_script(include_str!("../scripts/desktop-surfaces.js"));
    #[cfg(target_os = "macos")]
    let window_builder = {
        use objc2::MainThreadMarker;
        use objc2_foundation::NSString;
        use objc2_web_kit::WKWebViewConfiguration;

        let main_thread =
            MainThreadMarker::new().ok_or("webview must be created on the main thread")?;
        // DeepSeek needs the Safari token for IME. Google also checks the
        // browser version before serving the AI Mode search interface.
        let configuration = unsafe { WKWebViewConfiguration::new(main_thread) };
        let application_name = NSString::from_str(&webkit_user_agent_suffix());
        unsafe { configuration.setApplicationNameForUserAgent(Some(&application_name)) };
        let window_builder = window_builder.with_webview_configuration(configuration.clone());
        if objc2::available!(macos = 11) {
            links.install_macos_handler(&configuration, providers::workspace_url(app)?)?;
            window_builder
        } else {
            window_builder.initialization_script(links.script(None)?)
        }
    };
    #[cfg(not(target_os = "macos"))]
    let window_builder = window_builder.initialization_script(links.script(None)?);
    let window = window_builder
        .on_navigation(move |url| {
            let sessions = navigation_app.state::<providers::Sessions>();
            let active = sessions.active();
            if service_menu::local_navigation(&navigation_app, url) {
                return providers::get(&active).is_none()
                    && sessions.destination(&navigation_app, &active).as_ref() == Ok(url);
            }
            providers::get(&active).is_some() && navigation_allowed(url)
        })
        .on_page_load(|window, event| {
            if event.event() == tauri::webview::PageLoadEvent::Finished {
                window
                    .state::<providers::Sessions>()
                    .remember(event.url().clone());
            }
        })
        .on_new_window(move |url, _features| {
            let active = link_app.state::<providers::Sessions>().active();
            links.popup(&url, &active)
        })
        .on_document_title_changed(|window, title| {
            let trimmed = title.trim();
            if !trimmed.is_empty() {
                let _ = window.set_title(trimmed);
            }
        })
        .build()?;

    // macOS vibrancy and Windows Mica are applied by Tauri from `windowEffects`.
    // Linux keeps the transparent window and asks the compositor for blur.
    #[cfg(target_os = "linux")]
    linux_glass::apply(&window);

    #[cfg(target_os = "macos")]
    {
        configure_macos_window(&window, 20.0)?;
        if settings.glass_applies() {
            macos_glass::apply(&window, 20.0)?;
        }
        hide_instead_of_close(&window);
    }
    // Typecheck the macOS close path on other hosts. It is not installed there.
    #[cfg(not(target_os = "macos"))]
    let _ = hide_instead_of_close;

    eprintln!(
        "DeepSeek Glass: chat {} | glass {}",
        settings.chat_url,
        if settings.glass_applies() {
            "on"
        } else {
            "off"
        }
    );
    if let Err(error) = window_controls::install(app, &window) {
        eprintln!("DSQuick: 无法显示贴边菜单 ({error})");
    }
    window_layout::watch_main(&window);
    Ok(())
}

#[cfg(target_os = "macos")]
fn webkit_user_agent_suffix() -> String {
    use objc2_foundation::{NSBundle, NSString, ns_string};

    let version = [
        ns_string!("/Applications/Safari.app"),
        ns_string!("/System/Applications/Safari.app"),
    ]
    .into_iter()
    .find_map(|path| {
        let bundle = NSBundle::bundleWithPath(path)?;
        let version = bundle
            .objectForInfoDictionaryKey(ns_string!("CFBundleShortVersionString"))?
            .downcast::<NSString>()
            .ok()?
            .to_string();
        version
            .split('.')
            .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()))
            .then_some(version)
    });
    let app = concat!("DSQuick/", env!("CARGO_PKG_VERSION"));
    match version {
        Some(version) => format!("{app} Version/{version} Safari"),
        None => format!("{app} Safari"),
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn configure_macos_window(
    window: &WebviewWindow,
    radius: f64,
) -> Result<(), Box<dyn std::error::Error>> {
    use objc2::{msg_send, runtime::AnyObject};
    // SAFETY: setup runs on the AppKit main thread and Tauri owns this NSWindow.
    unsafe {
        let native = window.ns_window()? as *mut AnyObject;
        let content: *mut AnyObject = msg_send![native, contentView];
        let _: () = msg_send![content, setWantsLayer: true];
        let layer: *mut AnyObject = msg_send![content, layer];
        let _: () = msg_send![layer, setCornerRadius: radius];
        let _: () = msg_send![layer, setMasksToBounds: true];
        for button in 0_usize..3 {
            let control: *mut AnyObject = msg_send![native, standardWindowButton: button];
            if !control.is_null() {
                let _: () = msg_send![control, setHidden: true];
            }
        }
    }
    Ok(())
}

/// Top-level navigations. Subresource requests are not affected.
fn navigation_allowed(url: &Url) -> bool {
    matches!(url.scheme(), "https" | "http" | "about" | "blob")
}

fn hide_instead_of_close(window: &WebviewWindow) {
    let app = window.app_handle().clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            let quitting = app.state::<QuitFlag>().0.load(Ordering::SeqCst);
            if !quitting {
                remember_main(&app);
                api.prevent_close();
                if let Some(main) = app.get_webview_window(MAIN_LABEL) {
                    let _ = hide_main(&main);
                }
            }
        }
    });
}

fn hide_main(main: &WebviewWindow) -> tauri::Result<()> {
    window_layout::cancel_drag_snap(main);
    main.hide()?;
    window_layout::hide_popover(main.app_handle());
    #[cfg(not(target_os = "macos"))]
    window_controls::sync_visibility(main);
    Ok(())
}

fn reveal(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.show();
    let Some(window) = app.get_webview_window(MAIN_LABEL) else {
        return;
    };
    let _ = window.show();
    let _ = window.unminimize();
    #[cfg(not(target_os = "macos"))]
    window_controls::sync_visibility(&window);
    let _ = window.set_focus();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_chat_and_oauth_navigations() {
        let chat = Url::parse("https://chat.deepseek.com/a/chat/s/new").unwrap();
        let google = Url::parse("https://accounts.google.com/o/oauth2/v2/auth").unwrap();
        let blank = Url::parse("about:blank").unwrap();
        assert!(navigation_allowed(&chat));
        assert!(navigation_allowed(&google));
        assert!(navigation_allowed(&blank));
    }

    #[test]
    fn blocks_local_and_script_navigations() {
        let file = Url::parse("file:///etc/passwd").unwrap();
        let script = Url::parse("javascript:alert(1)").unwrap();
        assert!(!navigation_allowed(&file));
        assert!(!navigation_allowed(&script));
    }
}
