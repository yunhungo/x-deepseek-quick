// @created 2026-12-02
// @description 将贴边菜单附在聊天窗口上并管理原生置顶状态
// @author yunhungo

use tauri::{AppHandle, LogicalSize, Manager, PhysicalPosition, WebviewWindow};

#[cfg(not(target_os = "macos"))]
use tauri::{Emitter, WebviewUrl, WebviewWindowBuilder, WindowEvent, window::Color};

#[cfg(not(target_os = "macos"))]
use crate::service_menu;
use crate::{MAIN_LABEL, open_shortcut::update_on_main_thread, providers::Sessions};

#[cfg(target_os = "macos")]
mod macos_rail;

pub const LABEL: &str = "window-controls";
const HANDLE_SIZE: LogicalSize<f64> = LogicalSize::new(10.0, 48.0);
const MENU_SIZE: LogicalSize<f64> = LogicalSize::new(38.0, 112.0);
#[cfg(target_os = "macos")]
pub const LAYOUT_CLEARANCE: f64 = macos_rail::MENU_WIDTH_WITH_INSET + 6.0;
#[cfg(not(target_os = "macos"))]
pub const LAYOUT_CLEARANCE: f64 = MENU_SIZE.width + 6.0;

#[cfg(target_os = "macos")]
pub fn install(app: &AppHandle, main: &WebviewWindow) -> tauri::Result<()> {
    macos_rail::install(app, main)
}

#[cfg(not(target_os = "macos"))]
pub fn install(app: &AppHandle, main: &WebviewWindow) -> tauri::Result<()> {
    let handle = app.clone();
    let controls =
        WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("window-controls.html".into()))
            .parent(main)?
            .title("DSQuick 窗口控制")
            .inner_size(HANDLE_SIZE.width, HANDLE_SIZE.height)
            .decorations(false)
            .resizable(false)
            .transparent(true)
            .background_color(Color(0, 0, 0, 0))
            .shadow(false)
            .focused(false)
            .accept_first_mouse(true)
            .skip_taskbar(true)
            .visible(false)
            .on_navigation(move |url| {
                service_menu::local_navigation(&handle, url)
                    && url.path() == "/window-controls.html"
            })
            .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
            .build()?;
    place(main, &controls, false)?;

    let owner = main.clone();
    main.on_window_event(move |event| match event {
        WindowEvent::Moved(_)
        | WindowEvent::Resized(_)
        | WindowEvent::ScaleFactorChanged { .. }
        | WindowEvent::Focused(true) => sync_visibility(&owner),
        WindowEvent::Destroyed => {
            if let Some(controls) = owner.app_handle().get_webview_window(LABEL) {
                let _ = controls.destroy();
            }
        }
        _ => {}
    });
    sync_visibility(main);
    Ok(())
}

fn place(main: &WebviewWindow, controls: &WebviewWindow, expanded: bool) -> tauri::Result<()> {
    let origin = main.inner_position()?;
    let size = main.inner_size()?;
    let logical = if expanded { MENU_SIZE } else { HANDLE_SIZE };
    let extent = logical.to_physical::<u32>(main.scale_factor()?);
    let position = PhysicalPosition::new(
        origin.x + size.width.saturating_sub(extent.width) as i32,
        origin.y + (size.height.saturating_sub(extent.height) / 2) as i32,
    );
    if controls.inner_size()? != extent {
        controls.set_size(extent)?;
    }
    if controls.outer_position()? != position {
        controls.set_position(position)?;
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn sync_visibility(main: &WebviewWindow) {
    let Some(controls) = main.app_handle().get_webview_window(LABEL) else {
        return;
    };
    let visible = main.is_visible().unwrap_or(false) && !main.is_minimized().unwrap_or(false);
    if !visible {
        let _ = controls.hide();
        return;
    }
    let expanded = controls
        .inner_size()
        .and_then(|size| {
            controls
                .scale_factor()
                .map(|scale| size.to_logical::<f64>(scale))
        })
        .is_ok_and(|size| size.width > (HANDLE_SIZE.width + MENU_SIZE.width) / 2.0);
    if place(main, &controls, expanded).is_ok() && !controls.is_visible().unwrap_or(false) {
        let _ = controls.show();
    }
}

#[tauri::command]
pub fn set_window_controls_expanded(app: AppHandle, expanded: bool) -> Result<(), String> {
    update_on_main_thread(&app, move |app| {
        let main = app.get_webview_window(MAIN_LABEL).ok_or("主窗口已关闭")?;
        let controls = app.get_webview_window(LABEL).ok_or("贴边菜单已关闭")?;
        place(&main, &controls, expanded).map_err(|err| err.to_string())
    })
}

#[tauri::command]
pub fn window_pin_state(app: AppHandle) -> bool {
    app.state::<Sessions>().always_on_top()
}

pub fn toggle(app: &AppHandle) -> Result<bool, String> {
    let main = app.get_webview_window(MAIN_LABEL).ok_or("主窗口已关闭")?;
    let sessions = app.state::<Sessions>();
    let pinned = !sessions.always_on_top();
    main.set_always_on_top(pinned)
        .map_err(|err| err.to_string())?;
    if let Err(error) = sessions.set_always_on_top(pinned) {
        let _ = main.set_always_on_top(!pinned);
        return Err(error);
    }
    #[cfg(target_os = "macos")]
    macos_rail::set_pin(&main, pinned);
    #[cfg(not(target_os = "macos"))]
    let _ = app.emit_to(
        tauri::EventTarget::webview_window(LABEL),
        "window-pin-changed",
        pinned,
    );
    Ok(pinned)
}

#[tauri::command]
pub fn toggle_window_pin(app: AppHandle) -> Result<bool, String> {
    update_on_main_thread(&app, toggle)
}
