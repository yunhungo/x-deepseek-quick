// @created 2026-11-18
// @description 提供原生服务菜单、设置窗口与中央快捷切换器
// @author yunhungo

use std::sync::Mutex;

use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
    menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu},
    window::{Effect, EffectState, EffectsBuilder},
};

use crate::{
    MAIN_LABEL, open_shortcut,
    providers::{self, ApiChat, PROVIDERS, Sessions},
};

pub(crate) const SETTINGS: &str = "settings";
pub(crate) const PICKER: &str = "service-picker";
const CYCLE: &str = "cycle-service";
const RELOAD: &str = "reload-service";
const BROWSER: &str = "browser-service";
const PICKER_WIDTH: f64 = 318.0;

fn picker_height(services: usize) -> f64 {
    // Keep the row, padding, and border in sync with provider-ui.scss.
    services as f64 * 45.0 + 24.0
}

#[derive(Default)]
struct PickerState(Mutex<Option<String>>);

#[derive(Default)]
struct RequestedChat(Mutex<Option<String>>);

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    app.manage(PickerState::default());
    app.manage(RequestedChat::default());
    let menu = Menu::default(app)?;
    let services = Submenu::with_id(app, "services", "服务", true)?;
    let sessions = app.state::<Sessions>();
    update_service_rows(&services, app)?;
    services.append(&PredefinedMenuItem::separator(app)?)?;
    services.append(&MenuItem::with_id(
        app,
        CYCLE,
        "切换服务…",
        true,
        if cfg!(target_os = "macos") {
            None
        } else {
            let shortcut = sessions.shortcut();
            (!shortcut.is_empty()).then_some(shortcut)
        },
    )?)?;
    services.append(&MenuItem::with_id(
        app,
        RELOAD,
        "刷新当前网页",
        true,
        Some("CmdOrCtrl+R"),
    )?)?;
    services.append(&MenuItem::with_id(
        app,
        BROWSER,
        "在默认浏览器打开",
        providers::get(&sessions.active()).is_some(),
        None::<&str>,
    )?)?;
    services.append(&MenuItem::with_id(
        app,
        SETTINGS,
        "服务设置…",
        true,
        Some("CmdOrCtrl+Comma"),
    )?)?;
    menu.insert(&services, 1)?;
    app.set_menu(menu)?;
    #[cfg(target_os = "macos")]
    crate::macos_shortcut::install(app);
    Ok(())
}

fn service_menu(app: &AppHandle) -> Option<Submenu<tauri::Wry>> {
    app.menu()?.get("services")?.as_submenu().cloned()
}

fn update_service_rows(menu: &Submenu<tauri::Wry>, app: &AppHandle) -> tauri::Result<()> {
    let sessions = app.state::<Sessions>();
    for item in menu.items()? {
        if let Some(check) = item.as_check_menuitem() {
            menu.remove(check)?;
        }
    }
    for (index, id) in sessions.order().iter().enumerate() {
        if let Some(label) = sessions.label(id) {
            let item = CheckMenuItem::with_id(
                app,
                id,
                label,
                true,
                *id == sessions.active(),
                None::<&str>,
            )?;
            menu.insert(&item, index)?;
        }
    }
    Ok(())
}

fn select(app: &AppHandle, id: &str) -> Result<(), String> {
    let main = app.get_webview_window(MAIN_LABEL).ok_or("主窗口已关闭")?;
    app.state::<Sessions>().switch(&main, id)?;
    clear_highlight(app);
    if let Some(menu) = service_menu(app) {
        for entry in app.state::<Sessions>().order() {
            if let Some(item) = menu
                .get(&entry)
                .and_then(|item| item.as_check_menuitem().cloned())
            {
                let _ = item.set_checked(entry == id);
            }
        }
        if let Some(item) = menu
            .get(BROWSER)
            .and_then(|item| item.as_menuitem().cloned())
        {
            let _ = item.set_enabled(providers::get(id).is_some());
        }
    }
    if let Some(picker) = app.get_webview_window(PICKER) {
        let _ = picker.hide();
    }
    main.show()
        .and_then(|_| main.unminimize())
        .and_then(|_| main.set_focus())
        .map_err(|err| err.to_string())
}

pub(crate) fn local_navigation(app: &AppHandle, url: &url::Url) -> bool {
    if tauri::is_dev() {
        return app
            .config()
            .build
            .dev_url
            .as_ref()
            .is_some_and(|entry| entry.origin() == url.origin());
    }
    matches!(
        (url.scheme(), url.host_str()),
        ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
    )
}

fn local_window(app: &AppHandle, label: &'static str, page: &str) -> tauri::Result<WebviewWindow> {
    if let Some(window) = app.get_webview_window(label) {
        return Ok(window);
    }
    let picker = label == PICKER;
    let handle = app.clone();
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App(page.into()))
        .title(if picker {
            "切换服务"
        } else {
            "DSQuick 设置"
        })
        .center()
        .on_navigation(move |url| local_navigation(&handle, url))
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);
    if picker {
        builder = builder
            .inner_size(PICKER_WIDTH, picker_height(PROVIDERS.len()))
            .decorations(false)
            .resizable(false)
            .always_on_top(true)
            .skip_taskbar(true);
    } else {
        builder = builder
            .inner_size(510.0, 540.0)
            .min_inner_size(350.0, 380.0);
        #[cfg(target_os = "macos")]
        {
            builder = builder.title_bar_style(tauri::TitleBarStyle::Overlay);
        }
    }
    if picker || cfg!(target_os = "macos") {
        builder = builder
            .visible(false)
            .transparent(true)
            .background_color(tauri::window::Color(0, 0, 0, 0))
            .effects(
                EffectsBuilder::new()
                    .effect(Effect::HudWindow)
                    .effect(Effect::Acrylic)
                    .state(EffectState::Active)
                    .radius(20.0)
                    .build(),
            );
    }
    let window = builder.build()?;
    #[cfg(target_os = "macos")]
    {
        let handle = window.clone();
        window.run_on_main_thread(move || {
            if picker && let Err(error) = crate::configure_macos_window(&handle, 20.0) {
                eprintln!("DSQuick: 无法设置选择器圆角 ({error})");
            }
            if let Err(error) = crate::macos_glass::apply(&handle, 20.0) {
                eprintln!("DSQuick: 无法设置 {label} 窗口模糊 ({error})");
            }
        })?;
    }
    if picker {
        let handle = window.clone();
        let app = app.clone();
        window.on_window_event(move |event| {
            if let tauri::WindowEvent::Focused(false) = event {
                clear_highlight(&app);
                let _ = handle.hide();
            }
        });
    } else {
        let handle = window.clone();
        window.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::Focused(false)) {
                let _ = handle.set_always_on_top(false);
            }
        });
    }
    Ok(window)
}

fn next_highlight<'a>(
    order: &'a [String],
    active: &str,
    previous: Option<&str>,
    highlighted: Option<&str>,
) -> &'a str {
    if highlighted.is_none()
        && let Some(recent) = previous.and_then(|id| order.iter().find(|entry| *entry == id))
    {
        return recent;
    }
    let start = order
        .iter()
        .position(|entry| entry == highlighted.unwrap_or(active))
        .unwrap_or_default();
    &order[(start + 1) % order.len()]
}

pub fn cycle(app: &AppHandle) -> tauri::Result<()> {
    let picker = local_window(app, PICKER, "index.html?picker=1")?;
    let visible = picker.is_visible()?;
    let state = app.state::<PickerState>();
    let sessions = app.state::<Sessions>();
    let (active, previous) = sessions.recent();
    let order = sessions.order();
    let highlighted = {
        let mut current = state.0.lock().expect("picker lock");
        let next = next_highlight(
            &order,
            &active,
            previous.as_deref(),
            current.as_deref().filter(|_| visible),
        )
        .to_owned();
        *current = Some(next.clone());
        (next, order)
    };
    if visible {
        return app.emit_to(PICKER, "highlight-provider", highlighted);
    }
    if let Some(main) = app.get_webview_window(MAIN_LABEL) {
        let position = main.outer_position()?;
        let size = main.outer_size()?;
        let monitor = main.current_monitor()?;
        let work_area = monitor.as_ref().map(|monitor| monitor.work_area());
        let mut picker_size = LogicalSize::new(PICKER_WIDTH, picker_height(highlighted.1.len()))
            .to_physical::<u32>(main.scale_factor()?);
        picker_size.width = picker_size.width.min(size.width);
        picker_size.height = picker_size.height.min(size.height);
        if let Some(area) = work_area {
            picker_size.width = picker_size.width.min(area.size.width);
            picker_size.height = picker_size.height.min(area.size.height);
        }
        let mut x = position.x + (size.width as i32 - picker_size.width as i32) / 2;
        let mut y = position.y + (size.height as i32 - picker_size.height as i32) / 2;
        if let Some(area) = work_area {
            x = x.clamp(
                area.position.x,
                area.position.x + (area.size.width - picker_size.width) as i32,
            );
            y = y.clamp(
                area.position.y,
                area.position.y + (area.size.height - picker_size.height) as i32,
            );
        }
        picker.set_size(picker_size)?;
        picker.set_position(PhysicalPosition::new(x, y))?;
    }
    let _ = app.emit_to(PICKER, "highlight-provider", highlighted);
    picker.show()?;
    picker.set_focus()
}

fn clear_highlight(app: &AppHandle) {
    app.state::<PickerState>()
        .0
        .lock()
        .expect("picker lock")
        .take();
}

#[cfg(target_os = "macos")]
pub fn cancel_keyboard_cycle(app: &AppHandle) {
    clear_highlight(app);
    if let Some(picker) = app.get_webview_window(PICKER) {
        let _ = picker.hide();
    }
}

pub fn settings_focused(app: &AppHandle) -> bool {
    app.get_webview_window(SETTINGS)
        .is_some_and(|window| window.is_focused().unwrap_or(false))
}

#[cfg(target_os = "macos")]
pub fn finish_keyboard_cycle(app: &AppHandle) {
    let current = app
        .state::<PickerState>()
        .0
        .lock()
        .expect("picker lock")
        .take();
    if let Some(id) = current {
        if let Err(error) = select(app, &id) {
            eprintln!("DSQuick: {error}");
        }
    }
}

#[tauri::command]
pub fn highlight_provider(app: AppHandle, id: String) {
    if app.state::<Sessions>().label(&id).is_some() {
        let state = app.state::<PickerState>();
        let mut current = state.0.lock().expect("picker lock");
        if current.is_some() {
            *current = Some(id);
        }
    }
}

pub fn on_menu(app: &AppHandle, event: MenuEvent) {
    let result = match event.id().as_ref() {
        CYCLE => cycle(app).map_err(|err| err.to_string()),
        SETTINGS => show_settings(app)
            .map(|_| ())
            .map_err(|err| err.to_string()),
        RELOAD => app
            .get_webview_window(MAIN_LABEL)
            .ok_or("主窗口已关闭".into())
            .and_then(|main| main.reload().map_err(|err| err.to_string())),
        BROWSER => {
            let sessions = app.state::<Sessions>();
            if let Some(url) = app
                .get_webview_window(MAIN_LABEL)
                .and_then(|main| main.url().ok())
            {
                sessions.remember(url);
            }
            let Some(provider) = providers::get(&sessions.active()) else {
                return;
            };
            open::that_detached(sessions.target(provider).as_str()).map_err(|err| err.to_string())
        }
        id if app.state::<Sessions>().label(id).is_some() => select(app, id),
        _ => return,
    };
    if let Err(error) = result {
        eprintln!("DSQuick: {error}");
    }
}

pub(crate) fn show_settings(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    show_settings_at(app, false)
}

pub(crate) fn show_layout_settings(app: &AppHandle) -> tauri::Result<()> {
    let window = show_settings_at(app, true)?;
    window.emit_to(
        tauri::EventTarget::webview_window(SETTINGS),
        "focus-layout-settings",
        (),
    )
}

fn show_settings_at(app: &AppHandle, layout: bool) -> tauri::Result<WebviewWindow> {
    let page = if layout {
        "index.html?layout=1"
    } else {
        "index.html"
    };
    let window = local_window(app, SETTINGS, page)?;
    window.set_always_on_top(app.state::<Sessions>().always_on_top())?;
    window.show()?;
    window.unminimize()?;
    window.set_focus()?;
    Ok(window)
}

#[tauri::command]
pub async fn open_window_settings(app: AppHandle) -> Result<(), String> {
    show_settings(&app)
        .map(|_| ())
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub fn get_service_preferences(
    app: AppHandle,
) -> (String, String, String, bool, Vec<String>, String, bool) {
    let sessions = app.state::<Sessions>();
    let launch = sessions.open_shortcut();
    let registered = open_shortcut::is_registered(&app, &launch);
    let pin = sessions.pin_shortcut();
    let pin_registered = open_shortcut::is_registered(&app, &pin);
    (
        sessions.default_provider(),
        sessions.shortcut(),
        launch,
        registered,
        sessions.order(),
        pin,
        pin_registered,
    )
}

#[tauri::command]
pub fn set_default_provider(app: AppHandle, id: String) -> Result<(), String> {
    app.state::<Sessions>().set_default(id)
}

#[tauri::command]
pub fn set_provider_order(app: AppHandle, ids: Vec<String>) -> Result<(), String> {
    let sessions = app.state::<Sessions>();
    sessions.set_order(ids)?;
    if let Some(menu) = service_menu(&app) {
        update_service_rows(&menu, &app).map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn sync_api_chats(app: AppHandle, chats: Vec<ApiChat>) -> Result<(), String> {
    let sessions = app.state::<Sessions>();
    sessions.sync_chats(chats)?;
    if sessions.label(&sessions.active()).is_none() {
        select(&app, &sessions.default_provider())?;
    }
    if let Some(menu) = service_menu(&app) {
        update_service_rows(&menu, &app).map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn take_chat_to_edit(app: AppHandle) -> Option<String> {
    app.state::<RequestedChat>()
        .0
        .lock()
        .expect("requested chat")
        .take()
}

#[tauri::command]
pub async fn edit_active_chat(app: AppHandle) -> Result<(), String> {
    let active = app.state::<Sessions>().active();
    *app.state::<RequestedChat>()
        .0
        .lock()
        .expect("requested chat") = Some(active);
    show_settings(&app)
        .and_then(|_| app.emit_to(SETTINGS, "edit-active-chat", ()))
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn set_service_shortcut(app: AppHandle, shortcut: String) -> Result<(), String> {
    open_shortcut::update_on_main_thread(&app, move |app| update_service_shortcut(app, shortcut))
}

fn update_service_shortcut(app: &AppHandle, shortcut: String) -> Result<(), String> {
    let sessions = app.state::<Sessions>();
    open_shortcut::validate(
        &shortcut,
        &[&sessions.open_shortcut(), &sessions.pin_shortcut()],
    )?;
    if !shortcut.is_empty() {
        #[cfg(target_os = "macos")]
        crate::macos_shortcut::check_availability(&shortcut)?;
        #[cfg(not(target_os = "macos"))]
        open_shortcut::check_service_availability(app, &shortcut)?;
    }
    #[cfg(target_os = "macos")]
    return sessions.set_shortcut(shortcut);

    #[cfg(not(target_os = "macos"))]
    let item = service_menu(app)
        .and_then(|menu| menu.get(CYCLE))
        .and_then(|entry| entry.as_menuitem().cloned())
        .ok_or("快捷切换菜单暂不可用")?;
    #[cfg(not(target_os = "macos"))]
    {
        item.set_accelerator((!shortcut.is_empty()).then_some(shortcut.as_str()))
            .map_err(|err| err.to_string())?;
        if let Err(err) = sessions.set_shortcut(shortcut) {
            let previous = sessions.shortcut();
            let _ = item.set_accelerator((!previous.is_empty()).then_some(previous));
            return Err(err);
        }
        Ok(())
    }
}

#[tauri::command]
pub fn open_provider(app: AppHandle, id: String) -> Result<(), String> {
    select(&app, &id)
}

#[tauri::command]
pub fn current_service(app: AppHandle) -> (String, Vec<String>) {
    let sessions = app.state::<Sessions>();
    let id = app
        .state::<PickerState>()
        .0
        .lock()
        .expect("picker lock")
        .clone()
        .unwrap_or_else(|| sessions.active());
    (id, sessions.order())
}

#[tauri::command]
pub fn close_service_picker(app: AppHandle) {
    clear_highlight(&app);
    if let Some(window) = app.get_webview_window(PICKER) {
        let _ = window.hide();
    }
    if let Some(main) = app.get_webview_window(MAIN_LABEL) {
        let _ = main.set_focus();
    }
}

#[cfg(test)]
mod tests {
    use super::{next_highlight, picker_height};

    #[test]
    fn picker_fits_each_catalog_row_with_padding() {
        assert_eq!(picker_height(5), 249.0);
        assert_eq!(picker_height(6), 294.0);
        assert_eq!(picker_height(8), 384.0);
    }

    #[test]
    fn picker_starts_with_the_previous_service_and_then_follows_the_list() {
        let order = ["first", "second", "third", "fourth"].map(String::from);
        let first = next_highlight(&order, "second", Some("fourth"), None);
        assert_eq!(first, "fourth");
        assert_eq!(
            next_highlight(&order, "second", Some("fourth"), Some(first)),
            "first"
        );
        assert_eq!(
            next_highlight(&order, "fourth", Some("second"), None),
            "second"
        );
    }

    #[test]
    fn picker_falls_back_to_the_next_service_without_a_valid_previous_page() {
        let order = ["first", "second", "third"].map(String::from);
        assert_eq!(next_highlight(&order, "second", None, None), "third");
        assert_eq!(
            next_highlight(&order, "second", Some("removed"), None),
            "third"
        );
    }
}
