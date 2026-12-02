// @created 2026-11-18
// @description 注册并保存桌面主窗口的全局快捷键
// @author yunhungo

use std::sync::mpsc;

use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{
    Error as ShortcutError, GlobalShortcutExt, Shortcut, ShortcutState,
};

use crate::{
    MAIN_LABEL,
    providers::{Sessions, shortcut_valid},
    reveal, window_controls,
};

pub const CONFLICT: &str = "检测到快捷键冲突";
pub const UNAVAILABLE: &str = "无法注册快捷键";

#[derive(Clone, Copy)]
enum WindowAction {
    Visibility,
    Pin,
}

impl WindowAction {
    fn saved(self, sessions: &Sessions) -> String {
        match self {
            Self::Visibility => sessions.open_shortcut(),
            Self::Pin => sessions.pin_shortcut(),
        }
    }

    fn save(self, sessions: &Sessions, shortcut: String) -> Result<(), String> {
        match self {
            Self::Visibility => sessions.set_open_shortcut(shortcut),
            Self::Pin => sessions.set_pin_shortcut(shortcut),
        }
    }

    fn run(self, app: &AppHandle) {
        match self {
            Self::Visibility => toggle_main_window(app),
            Self::Pin => {
                if let Err(error) = window_controls::toggle(app) {
                    eprintln!("DSQuick: 无法更改窗口置顶 ({error})");
                }
            }
        }
    }
}

fn register(app: &AppHandle, shortcut: &str, action: WindowAction) -> Result<(), ShortcutError> {
    app.global_shortcut()
        .on_shortcut(shortcut, move |app, shortcut, event| {
            if event.state() != ShortcutState::Pressed {
                return;
            }
            let handle = app.clone();
            let pressed = *shortcut;
            let _ = app.run_on_main_thread(move || {
                let saved = action.saved(&handle.state::<Sessions>());
                if saved.parse::<Shortcut>().ok() == Some(pressed)
                    && !crate::service_menu::settings_focused(&handle)
                {
                    action.run(&handle);
                }
            });
        })
}

fn toggle_main_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window(MAIN_LABEL) else {
        return;
    };
    if window.is_visible().unwrap_or(false)
        && !window.is_minimized().unwrap_or(false)
        && window.is_focused().unwrap_or(false)
    {
        if let Err(error) = crate::hide_main(&window) {
            eprintln!("DSQuick: 无法隐藏主窗口 ({error})");
        }
    } else {
        reveal(app);
    }
}

pub fn install(app: &AppHandle) {
    let sessions = app.state::<Sessions>();
    for action in [WindowAction::Visibility, WindowAction::Pin] {
        let shortcut = action.saved(&sessions);
        if shortcut.is_empty() {
            continue;
        }
        if let Err(error) = register_available(app, &shortcut, action) {
            eprintln!("DSQuick: 无法注册窗口快捷键 ({error})");
        }
    }
}

pub fn is_registered(app: &AppHandle, shortcut: &str) -> bool {
    app.global_shortcut().is_registered(shortcut)
}

fn same_combination(left: &str, right: &str) -> bool {
    left.parse::<Shortcut>()
        .ok()
        .zip(right.parse::<Shortcut>().ok())
        .is_some_and(|(left, right)| left == right)
}

pub fn validate(shortcut: &str, others: &[&str]) -> Result<(), String> {
    if shortcut.is_empty() {
        return Ok(());
    }
    if !shortcut_valid(shortcut) {
        return Err("请搭配 Ctrl、Alt 或 Command / Win，并选择字母、数字或空格。".into());
    }
    if others.iter().any(|other| same_combination(shortcut, other)) {
        return Err(CONFLICT.into());
    }
    let reserved = if cfg!(target_os = "macos") {
        &[
            "Super+R",
            "Super+Q",
            "Super+W",
            "Super+M",
            "Super+H",
            "Alt+Super+H",
            "Super+A",
            "Super+C",
            "Super+V",
            "Super+X",
            "Super+Z",
            "Shift+Super+Z",
            "Super+J",
            "Shift+Super+L",
            "Ctrl+Super+F",
            "Ctrl+R",
            "Ctrl+Q",
            "Ctrl+W",
        ][..]
    } else {
        &[
            "Ctrl+R", "Ctrl+Q", "Ctrl+W", "Ctrl+A", "Ctrl+C", "Ctrl+V", "Ctrl+X", "Ctrl+Z",
            "Ctrl+Y", "Ctrl+J", "Ctrl+L", "Super+R", "Super+Q", "Super+W",
        ][..]
    };
    if reserved
        .iter()
        .any(|entry| same_combination(shortcut, entry))
    {
        return Err(CONFLICT.into());
    }
    Ok(())
}

// Keep the availability check, registration and preference update in one main-thread operation.
pub fn update_on_main_thread<T: Send + 'static>(
    app: &AppHandle,
    update: impl FnOnce(&AppHandle) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (sender, receiver) = mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = sender.send(update(&handle));
    })
    .map_err(|error| error.to_string())?;
    receiver.recv().map_err(|error| error.to_string())?
}

#[cfg(not(target_os = "macos"))]
pub fn check_service_availability(app: &AppHandle, shortcut: &str) -> Result<(), String> {
    let manager = app.global_shortcut();
    manager.register(shortcut).map_err(registration_error)?;
    manager
        .unregister(shortcut)
        .map_err(|error| error.to_string())
}

fn registration_error(error: ShortcutError) -> &'static str {
    // The plugin preserves the upstream AlreadyRegistered error as a message.
    match error {
        ShortcutError::GlobalHotkey(message)
            if message.starts_with("HotKey already registered:") =>
        {
            CONFLICT
        }
        _ => UNAVAILABLE,
    }
}

#[tauri::command]
pub fn set_open_shortcut(app: AppHandle, shortcut: String) -> Result<(), String> {
    update_on_main_thread(&app, move |app| {
        replace(app, shortcut, WindowAction::Visibility)
    })
}

#[tauri::command]
pub fn set_pin_shortcut(app: AppHandle, shortcut: String) -> Result<(), String> {
    update_on_main_thread(&app, move |app| replace(app, shortcut, WindowAction::Pin))
}

fn register_available(app: &AppHandle, shortcut: &str, action: WindowAction) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    crate::macos_shortcut::check_availability(shortcut)?;
    register(app, shortcut, action).map_err(|error| registration_error(error).into())
}

fn replace(app: &AppHandle, shortcut: String, action: WindowAction) -> Result<(), String> {
    let sessions = app.state::<Sessions>();
    let other = match action {
        WindowAction::Visibility => sessions.pin_shortcut(),
        WindowAction::Pin => sessions.open_shortcut(),
    };
    validate(&shortcut, &[&sessions.shortcut(), &other])?;
    let previous = action.saved(&sessions);
    let manager = app.global_shortcut();
    let previously_registered = manager.is_registered(previous.as_str());
    if same_combination(&shortcut, &previous) && previously_registered {
        return Ok(());
    }

    if !shortcut.is_empty() {
        register_available(app, &shortcut, action)?;
    }
    if previously_registered && let Err(error) = manager.unregister(previous.as_str()) {
        if !shortcut.is_empty() {
            let _ = manager.unregister(shortcut.as_str());
        }
        return Err(error.to_string());
    }
    if let Err(error) = action.save(&sessions, shortcut.clone()) {
        if !shortcut.is_empty() {
            let _ = manager.unregister(shortcut.as_str());
        }
        if previously_registered {
            let _ = register(app, &previous, action);
        }
        return Err(error);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shortcuts_compare_by_their_keys_instead_of_modifier_order() {
        assert!(same_combination("Ctrl+Alt+M", "Alt+Ctrl+M"));
        assert!(!same_combination("Super+Space", "Ctrl+Space"));
        assert!(!same_combination("Invalid", "Invalid"));
    }

    #[test]
    fn confirmed_conflicts_use_the_same_message() {
        assert_eq!(
            validate("Ctrl+M", &["Alt+M", "Ctrl+M"]),
            Err(CONFLICT.into())
        );
        assert_eq!(validate("Ctrl+R", &[]), Err(CONFLICT.into()));
        assert_eq!(
            registration_error(ShortcutError::GlobalHotkey(
                "HotKey already registered: Ctrl+M".into()
            )),
            CONFLICT
        );
    }
}
