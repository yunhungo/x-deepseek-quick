// @created 2026-11-18
// @description 注册并保存用于显示或隐藏桌面主窗口的系统快捷键
// @author yunhungo

use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::{
    MAIN_LABEL,
    providers::{Sessions, shortcut_valid},
    reveal,
};

fn register(app: &AppHandle, shortcut: &str) -> Result<(), tauri_plugin_global_shortcut::Error> {
    app.global_shortcut()
        .on_shortcut(shortcut, |app, _, event| {
            if event.state() == ShortcutState::Pressed {
                toggle_main_window(app);
            }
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
        if let Err(error) = window.hide() {
            eprintln!("DSQuick: 无法隐藏主窗口 ({error})");
        }
    } else {
        reveal(app);
    }
}

pub fn install(app: &AppHandle) {
    let shortcut = app.state::<Sessions>().open_shortcut();
    if let Err(error) = register(app, &shortcut) {
        eprintln!("DSQuick: 无法注册唤起快捷键 ({error})");
    }
}

pub fn is_registered(app: &AppHandle, shortcut: &str) -> bool {
    app.global_shortcut().is_registered(shortcut)
}

pub fn same_combination(left: &str, right: &str) -> bool {
    left.parse::<Shortcut>()
        .ok()
        .zip(right.parse::<Shortcut>().ok())
        .is_some_and(|(left, right)| left == right)
}

#[tauri::command]
pub fn set_open_shortcut(app: AppHandle, shortcut: String) -> Result<(), String> {
    if !shortcut_valid(&shortcut) {
        return Err("请使用 Command、Ctrl 或 Option，并搭配字母、数字或空格。".into());
    }
    let sessions = app.state::<Sessions>();
    if same_combination(&shortcut, &sessions.shortcut()) {
        return Err("切换服务和显示／隐藏窗口需要不同的快捷键。".into());
    }
    let previous = sessions.open_shortcut();
    let manager = app.global_shortcut();
    let previously_registered = manager.is_registered(previous.as_str());
    if same_combination(&shortcut, &previous) && previously_registered {
        return Ok(());
    }

    register(&app, &shortcut).map_err(|_| "此快捷键不可用，请换一个组合。")?;
    if previously_registered && let Err(error) = manager.unregister(previous.as_str()) {
        let _ = manager.unregister(shortcut.as_str());
        return Err(error.to_string());
    }
    if let Err(error) = sessions.set_open_shortcut(shortcut.clone()) {
        let _ = manager.unregister(shortcut.as_str());
        if previously_registered {
            let _ = register(&app, &previous);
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
}
