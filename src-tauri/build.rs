// @created 2026-11-03
// @description 生成桌面应用构建数据及本地窗口命令权限
// @author yunhungo
fn main() {
    let commands = tauri_build::AppManifest::new().commands(&[
        "history_modifiers_held",
        "get_service_preferences",
        "set_default_provider",
        "set_provider_order",
        "set_service_shortcut",
        "set_open_shortcut",
        "set_pin_shortcut",
        "open_window_settings",
        "window_pin_state",
        "toggle_window_pin",
        "set_window_controls_expanded",
        "open_provider",
        "current_service",
        "sync_api_chats",
        "edit_active_chat",
        "take_chat_to_edit",
        "highlight_provider",
        "close_service_picker",
        "get_window_layouts",
        "save_window_layouts",
        "apply_window_layout",
        "restore_window_layout",
        "capture_current_window_layout",
        "toggle_layout_popover",
        "close_layout_popover",
        "open_layout_settings",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(commands))
        .expect("failed to build Tauri assets");
}
