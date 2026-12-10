// @created 2026-12-10
// @description 保存桌面窗口布局并管理原生调整与布局弹窗
// @author yunhungo

mod geometry;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(not(target_os = "macos"))]
mod portable;

use std::{
    fs,
    path::PathBuf,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
    window::{Color, Effect, EffectState, EffectsBuilder},
};
#[cfg(not(target_os = "macos"))]
use tauri::{LogicalSize, PhysicalPosition, PhysicalSize};

use crate::{MAIN_LABEL, open_shortcut::update_on_main_thread, service_menu, window_controls};
use geometry::{
    Anchor9, Constraints, LayoutPreset, Rect, SnapZone, WindowLayoutConfig, js_round,
    nearest_anchor, normalize_layout_config, rects_match, resolve_layout_rect,
    validate_layout_config,
};

#[cfg(target_os = "macos")]
use macos as drag_backend;
#[cfg(not(target_os = "macos"))]
use portable as drag_backend;

pub const POPOVER: &str = "layout-popover";
const CHANGED: &str = "window-layouts-changed";
const PAGE: &str = "layout-popover.html";
const POPOVER_WIDTH: f64 = 292.0;
const POPOVER_RADIUS: f64 = 16.0;
const DESKTOP_MINIMUM: Constraints = Constraints {
    min_width: 420.0,
    min_height: 480.0,
};
const SNAP_MINIMUM: Constraints = Constraints {
    min_width: 300.0,
    min_height: 280.0,
};

#[derive(Clone, Deserialize, Serialize)]
struct RememberedLayout {
    preset: LayoutPreset,
    rect: Rect,
    #[serde(default)]
    snapped: bool,
}

impl RememberedLayout {
    fn seed(&self, geometry: &WindowGeometry) -> Rect {
        let mut rect = self.rect;
        // A preserved horizontal offset belongs to the display where it was last used.
        let center = rect.left + rect.width / 2.0;
        if !(geometry.area.left..geometry.area.right()).contains(&center) {
            rect.left = geometry.outer.left;
        }
        rect
    }
}

#[derive(Clone, Serialize)]
struct SavedLayouts {
    config: WindowLayoutConfig,
    remembered: Option<RememberedLayout>,
}

pub struct WindowLayouts {
    file: PathBuf,
    saved: Mutex<SavedLayouts>,
    is_applying_layout: AtomicBool,
    applied_rect: Mutex<Option<Rect>>,
}

impl WindowLayouts {
    pub fn load(app: &AppHandle) -> Result<Self, String> {
        let file = app
            .path()
            .app_config_dir()
            .map_err(|error| error.to_string())?
            .join("window-layouts.json");
        let raw: Value = match fs::read(&file) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or(Value::Null),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Value::Null,
            Err(error) => return Err(error.to_string()),
        };
        let remembered = raw
            .get("remembered")
            .and_then(|entry| RememberedLayout::deserialize(entry).ok())
            .filter(|entry| entry.rect.is_valid())
            .and_then(|entry| {
                Some(RememberedLayout {
                    preset: entry.preset.normalize()?,
                    rect: entry.rect,
                    snapped: entry.snapped,
                })
            });
        Ok(Self {
            file,
            is_applying_layout: AtomicBool::new(false),
            applied_rect: Mutex::new(None),
            saved: Mutex::new(SavedLayouts {
                config: normalize_layout_config(&raw["config"]),
                remembered,
            }),
        })
    }

    fn snapshot(&self) -> Result<SavedLayouts, String> {
        self.saved
            .lock()
            .map(|saved| saved.clone())
            .map_err(|error| error.to_string())
    }

    fn update(&self, edit: impl FnOnce(&mut SavedLayouts)) -> Result<(), String> {
        let mut saved = self.saved.lock().map_err(|error| error.to_string())?;
        let mut next = saved.clone();
        edit(&mut next);
        let directory = self.file.parent().ok_or("找不到布局配置目录")?;
        let temporary = self.file.with_extension("tmp");
        let contents = serde_json::to_vec_pretty(&next).map_err(|error| error.to_string())?;
        fs::create_dir_all(directory).map_err(|error| error.to_string())?;
        if let Err(error) =
            fs::write(&temporary, contents).and_then(|_| fs::rename(&temporary, &self.file))
        {
            let _ = fs::remove_file(&temporary);
            return Err(error.to_string());
        }
        *saved = next;
        Ok(())
    }
}

struct WindowGeometry {
    area: Rect,
    outer: Rect,
    monitor_scale: f64,
    window_scale: f64,
    #[cfg(not(target_os = "macos"))]
    frame: PhysicalSize<u32>,
    #[cfg(target_os = "macos")]
    desktop_top: f64,
}

fn main_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window(MAIN_LABEL)
        .ok_or_else(|| "主窗口已关闭".into())
}

#[cfg(target_os = "macos")]
use macos::{inspect, set_layout_rect};

#[cfg(not(target_os = "macos"))]
fn inspect(window: &WebviewWindow) -> Result<WindowGeometry, String> {
    let monitor = match window.current_monitor().ok().flatten() {
        Some(monitor) => monitor,
        None => window
            .primary_monitor()
            .map_err(|error| error.to_string())?
            .ok_or("找不到显示器")?,
    };
    inspect_monitor(window, &monitor)
}

#[cfg(not(target_os = "macos"))]
fn inspect_monitor(
    window: &WebviewWindow,
    monitor: &tauri::Monitor,
) -> Result<WindowGeometry, String> {
    let area = monitor.work_area();
    let monitor_scale = monitor.scale_factor();
    let window_scale = window.scale_factor().map_err(|error| error.to_string())?;
    let area_origin = area.position.to_logical::<f64>(monitor_scale);
    let area_size = area.size.to_logical::<f64>(monitor_scale);
    let outer_origin = window
        .outer_position()
        .map_err(|error| error.to_string())?
        .to_logical::<f64>(monitor_scale);
    let outer_size = window.outer_size().map_err(|error| error.to_string())?;
    let inner_size = window.inner_size().map_err(|error| error.to_string())?;
    let outer_logical = outer_size.to_logical::<f64>(window_scale);
    let area = Rect {
        left: area_origin.x,
        top: area_origin.y,
        width: area_size.width,
        height: area_size.height,
    };
    let outer = Rect {
        left: outer_origin.x,
        top: outer_origin.y,
        width: outer_logical.width,
        height: outer_logical.height,
    };
    if !area.is_valid() || !outer.is_valid() {
        return Err("无法读取窗口或显示器尺寸".into());
    }
    Ok(WindowGeometry {
        area,
        outer,
        monitor_scale,
        window_scale,
        frame: PhysicalSize::new(
            outer_size.width.saturating_sub(inner_size.width),
            outer_size.height.saturating_sub(inner_size.height),
        ),
    })
}

#[cfg(not(target_os = "macos"))]
fn set_layout_rect(
    main: &WebviewWindow,
    geo: &WindowGeometry,
    rect: Rect,
    minimum: Constraints,
) -> tauri::Result<()> {
    let scale = geo.monitor_scale;
    // Tauri sizes the client area but positions the outer frame.
    let frame = geo
        .frame
        .to_logical::<f64>(geo.window_scale)
        .to_physical::<u32>(scale);
    let inner_size = |width, height| {
        let outer = LogicalSize::new(width, height).to_physical::<u32>(scale);
        PhysicalSize::new(
            outer.width.saturating_sub(frame.width).max(1),
            outer.height.saturating_sub(frame.height).max(1),
        )
    };
    let min_width = (geo.area.right().floor() - geo.area.left.ceil()).min(minimum.min_width);
    let min_height = (geo.area.bottom().floor() - geo.area.top.ceil()).min(minimum.min_height);
    main.set_min_size(Some(inner_size(min_width, min_height)))?;
    let origin = PhysicalPosition::new(
        js_round(rect.left * scale) as i32,
        js_round(rect.top * scale) as i32,
    );
    main.set_position(origin)?;
    main.set_size(inner_size(rect.width, rect.height))?;
    main.set_position(origin)
}

fn execute_layout(
    main: &WebviewWindow,
    preset: &LayoutPreset,
    remembered: Option<&RememberedLayout>,
    target: Option<WindowGeometry>,
) -> Result<Rect, String> {
    let layouts = main.state::<WindowLayouts>();
    let _applying = ApplyingLayout::begin(&layouts.is_applying_layout);
    cancel_drag_snap(main);
    let use_cursor_monitor = target.is_some();
    let minimum = if use_cursor_monitor || remembered.is_some_and(|saved| saved.snapped) {
        SNAP_MINIMUM
    } else {
        DESKTOP_MINIMUM
    };
    let geo = match target {
        Some(geo) => geo,
        None => inspect(main)?,
    };
    let seed = remembered.map_or(geo.outer, |saved| saved.seed(&geo));
    // AppKit replaces the zoomed frame directly. A queued unzoom could overwrite it.
    #[cfg(not(target_os = "macos"))]
    let geo = if main.is_maximized().unwrap_or(false) {
        main.unmaximize().map_err(|error| error.to_string())?;
        if use_cursor_monitor {
            geo
        } else {
            inspect(main)?
        }
    } else {
        geo
    };
    let mut rect = resolve_layout_rect(preset, geo.area, seed, minimum);
    set_layout_rect(main, &geo, rect, minimum).map_err(|error| error.to_string())?;
    if use_cursor_monitor {
        if let Ok(mut applied) = layouts.applied_rect.lock() {
            *applied = Some(rect);
        }
        #[cfg(not(target_os = "macos"))]
        window_controls::sync_visibility(main);
        return Ok(rect);
    }
    let after = inspect(main)?;
    if after.area != geo.area
        || after.window_scale != geo.window_scale
        || after.monitor_scale != geo.monitor_scale
    {
        let retry_seed = Rect {
            left: remembered.map_or(after.outer.left, |saved| saved.seed(&after).left),
            ..seed
        };
        rect = resolve_layout_rect(preset, after.area, retry_seed, minimum);
        set_layout_rect(main, &after, rect, minimum).map_err(|error| error.to_string())?;
    }
    if let Ok(mut applied) = layouts.applied_rect.lock() {
        *applied = Some(rect);
    }
    #[cfg(not(target_os = "macos"))]
    window_controls::sync_visibility(main);
    Ok(rect)
}

struct ApplyingLayout<'a>(&'a AtomicBool);

impl<'a> ApplyingLayout<'a> {
    fn begin(flag: &'a AtomicBool) -> Self {
        flag.store(true, Ordering::Release);
        Self(flag)
    }
}

impl Drop for ApplyingLayout<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

fn is_applying_layout(main: &WebviewWindow) -> bool {
    main.state::<WindowLayouts>()
        .is_applying_layout
        .load(Ordering::Acquire)
}

fn is_user_move(main: &WebviewWindow) -> bool {
    if is_applying_layout(main) {
        return false;
    }
    let layouts = main.state::<WindowLayouts>();
    let Ok(mut applied) = layouts.applied_rect.lock() else {
        return false;
    };
    // Tauri can deliver move notifications after the native frame update returns.
    if let Some(rect) = *applied {
        if inspect(main).is_ok_and(|geo| rects_match(geo.outer, rect, 1.0)) {
            return false;
        }
        *applied = None;
    }
    true
}

fn apply_drag_snap(main: &WebviewWindow, zone: SnapZone, geo: WindowGeometry) {
    let preset = zone.preset();
    let result = execute_layout(main, &preset, None, Some(geo)).and_then(|rect| {
        main.state::<WindowLayouts>().update(|saved| {
            saved.remembered = Some(RememberedLayout {
                preset,
                rect,
                snapped: true,
            });
        })
    });
    match result {
        Ok(()) => notify(main.app_handle()),
        Err(error) => eprintln!("DSQuick: 无法保存窗口吸附布局 ({error})"),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LayoutState {
    active_preset_id: Option<String>,
    last_anchor: Option<Anchor9>,
    has_remembered: bool,
    drifted: bool,
    remembered_preset: Option<LayoutPreset>,
}

#[derive(Serialize)]
pub struct LayoutSnapshot {
    config: WindowLayoutConfig,
    state: LayoutState,
}

#[tauri::command]
pub async fn get_window_layouts(app: AppHandle) -> Result<LayoutSnapshot, String> {
    update_on_main_thread(&app, |app| {
        let SavedLayouts { config, remembered } = app.state::<WindowLayouts>().snapshot()?;
        let drifted = remembered.as_ref().is_some_and(|saved| {
            let Ok(geo) = main_window(app).and_then(|main| inspect(&main)) else {
                return true;
            };
            let minimum = if saved.snapped {
                SNAP_MINIMUM
            } else {
                DESKTOP_MINIMUM
            };
            let target = resolve_layout_rect(&saved.preset, geo.area, saved.seed(&geo), minimum);
            !rects_match(geo.outer, target, 3.0)
        });
        let active_preset_id = remembered
            .as_ref()
            .filter(|_| !drifted)
            .map(|saved| saved.preset.id.clone());
        Ok(LayoutSnapshot {
            config,
            state: LayoutState {
                active_preset_id,
                last_anchor: remembered.as_ref().map(|saved| saved.preset.anchor),
                has_remembered: remembered.is_some(),
                drifted,
                remembered_preset: remembered.map(|saved| saved.preset),
            },
        })
    })
}

fn notify(app: &AppHandle) {
    for label in [POPOVER, service_menu::SETTINGS] {
        if let Some(window) = app.get_webview_window(label)
            && let Err(error) =
                window.emit_to(tauri::EventTarget::webview_window(label), CHANGED, ())
        {
            eprintln!("DSQuick: 无法通知布局更新 ({error})");
        }
    }
}

#[tauri::command]
pub async fn save_window_layouts(
    app: AppHandle,
    config: Value,
) -> Result<WindowLayoutConfig, String> {
    let config = validate_layout_config(&config)?;
    update_on_main_thread(&app, move |app| {
        app.state::<WindowLayouts>().update(|saved| {
            if let Some(remembered) = &mut saved.remembered
                && !remembered.snapped
                && let Some(preset) = config
                    .presets
                    .iter()
                    .find(|preset| preset.id == remembered.preset.id)
            {
                remembered.preset = preset.clone();
            }
            saved.config = config.clone();
        })?;
        notify(app);
        Ok(config)
    })
}

#[tauri::command]
pub async fn apply_window_layout(app: AppHandle, preset: Value) -> Result<(), String> {
    let requested = LayoutPreset::deserialize(&preset)
        .ok()
        .and_then(LayoutPreset::normalize)
        .ok_or("无效的窗口布局")?;
    update_on_main_thread(&app, move |app| {
        let main = main_window(app)?;
        let layouts = app.state::<WindowLayouts>();
        let mut preset = layouts
            .snapshot()?
            .config
            .presets
            .into_iter()
            .find(|preset| preset.id == requested.id && preset.visible)
            .ok_or("此布局已隐藏或删除")?;
        if preset.quick_anchors.contains(&requested.anchor) {
            preset.anchor = requested.anchor;
        }
        let rect = execute_layout(&main, &preset, None, None)?;
        layouts.update(|saved| {
            if let Some(entry) = saved
                .config
                .presets
                .iter_mut()
                .find(|entry| entry.id == preset.id)
            {
                entry.anchor = preset.anchor;
            }
            saved.remembered = Some(RememberedLayout {
                preset,
                rect,
                snapped: false,
            });
        })?;
        notify(app);
        hide_popover(app);
        main.set_focus().map_err(|error| error.to_string())
    })
}

#[tauri::command]
pub async fn restore_window_layout(app: AppHandle) -> Result<(), String> {
    update_on_main_thread(&app, |app| {
        let main = main_window(app)?;
        let layouts = app.state::<WindowLayouts>();
        let remembered = layouts.snapshot()?.remembered;
        let default = LayoutPreset::default_window();
        let preset = remembered.as_ref().map_or(&default, |saved| &saved.preset);
        execute_layout(&main, preset, remembered.as_ref(), None)?;
        // Keep the original logical dimensions available after restoring on a smaller display.
        notify(app);
        hide_popover(app);
        main.set_focus().map_err(|error| error.to_string())
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedLayout {
    width: f64,
    height: f64,
    work_width: f64,
    work_height: f64,
    anchor: Anchor9,
    margin: u8,
}

#[tauri::command]
pub async fn capture_current_window_layout(app: AppHandle) -> Result<CapturedLayout, String> {
    update_on_main_thread(&app, |app| {
        let geo = inspect(&main_window(app)?)?;
        let (anchor, margin) = nearest_anchor(geo.area, geo.outer);
        Ok(CapturedLayout {
            width: js_round(geo.outer.width),
            height: js_round(geo.outer.height),
            work_width: geo.area.width,
            work_height: geo.area.height,
            anchor,
            margin,
        })
    })
}

fn popover_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(window) = app.get_webview_window(POPOVER) {
        return Ok(window);
    }
    let handle = app.clone();
    let window = WebviewWindowBuilder::new(app, POPOVER, WebviewUrl::App(PAGE.into()))
        .title("窗口布局")
        .inner_size(POPOVER_WIDTH, 300.0)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .accept_first_mouse(true)
        .skip_taskbar(true)
        .transparent(true)
        .background_color(Color(0, 0, 0, 0))
        .shadow(false)
        .effects(
            EffectsBuilder::new()
                .effect(Effect::HudWindow)
                .effect(Effect::Acrylic)
                .state(EffectState::Active)
                .radius(POPOVER_RADIUS)
                .build(),
        )
        .visible(false)
        .on_navigation(move |url| {
            service_menu::local_navigation(&handle, url) && url.path() == "/layout-popover.html"
        })
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .build()?;
    #[cfg(target_os = "macos")]
    {
        if let Err(error) = crate::configure_macos_window(&window, POPOVER_RADIUS) {
            eprintln!("DSQuick: 无法设置布局弹窗圆角 ({error})");
        }
        if let Err(error) = crate::macos_glass::apply(&window, POPOVER_RADIUS) {
            eprintln!("DSQuick: 无法设置布局弹窗模糊 ({error})");
        }
    }
    let handle = window.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Focused(false)) {
            let popover = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                if !popover.is_focused().unwrap_or(false) {
                    let _ = popover.hide();
                }
            });
        }
    });
    Ok(window)
}

fn popover_height(config: &WindowLayoutConfig) -> f64 {
    // Match the shared grid's 74px tiles, 144px monitor card, and 8px row gap.
    let mut height = 0.0_f64;
    let mut half_row = false;
    for preset in config.presets.iter().filter(|preset| preset.visible) {
        if preset.quick_anchors.is_empty() {
            if !half_row {
                height += 82.0;
            }
            half_row = !half_row;
        } else {
            height += 152.0;
            half_row = false;
        }
    }
    56.0 + (height - 8.0).max(40.0)
}

fn place_popover(window: &WebviewWindow, geo: &WindowGeometry, height: f64) -> tauri::Result<()> {
    let area = geo.area;
    let outer = geo.outer;
    let width = POPOVER_WIDTH.min(area.width);
    let height = height.min(540.0).min((area.height - 32.0).max(1.0));
    let clearance = window_controls::LAYOUT_CLEARANCE;
    #[cfg(not(target_os = "macos"))]
    let clearance = clearance + f64::from(geo.frame.width) / (2.0 * geo.window_scale);
    let rect = Rect {
        left: (outer.right() - clearance - width).clamp(area.left, area.right() - width),
        top: (outer.top + (outer.height - height) / 2.0).clamp(area.top, area.bottom() - height),
        width,
        height,
    };
    #[cfg(target_os = "macos")]
    return macos::place_popover(window, geo, rect);
    #[cfg(not(target_os = "macos"))]
    {
        let scale = geo.monitor_scale;
        window.set_size(LogicalSize::new(width, height).to_physical::<u32>(scale))?;
        window.set_position(PhysicalPosition::new(
            js_round(rect.left * scale) as i32,
            js_round(rect.top * scale) as i32,
        ))
    }
}

fn visible(main: &WebviewWindow) -> bool {
    main.is_visible().unwrap_or(false) && !main.is_minimized().unwrap_or(false)
}

pub fn toggle_popover(app: &AppHandle) -> Result<(), String> {
    let main = main_window(app)?;
    if !visible(&main) {
        hide_popover(app);
        return Ok(());
    }
    if let Some(window) = app.get_webview_window(POPOVER)
        && window.is_visible().unwrap_or(false)
    {
        return window
            .hide()
            .and_then(|_| main.set_focus())
            .map_err(|error| error.to_string());
    }
    let geo = inspect(&main)?;
    let config = app.state::<WindowLayouts>().snapshot()?.config;
    let window = popover_window(app).map_err(|error| error.to_string())?;
    place_popover(&window, &geo, popover_height(&config))
        .and_then(|_| window.show())
        .and_then(|_| {
            #[cfg(target_os = "macos")]
            return macos::focus_popover(&window);
            #[cfg(not(target_os = "macos"))]
            window.set_focus()
        })
        .map_err(|error| error.to_string())?;
    window
        .emit_to(
            tauri::EventTarget::webview_window(POPOVER),
            "layout-popover-opened",
            (),
        )
        .map_err(|error| error.to_string())
}

pub fn hide_popover(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(POPOVER)
        && window.is_visible().unwrap_or(false)
    {
        let _ = window.hide();
    }
}

pub fn watch_main(main: &WebviewWindow) {
    let main_handle = main.clone();
    main.on_window_event(move |event| match event {
        WindowEvent::Resized(_) | WindowEvent::Moved(_) | WindowEvent::Focused(false)
            if !visible(&main_handle) =>
        {
            cancel_drag_snap(&main_handle);
            hide_popover(main_handle.app_handle());
        }
        WindowEvent::Moved(_) if is_user_move(&main_handle) => {
            drag_backend::window_moved(&main_handle)
        }
        WindowEvent::Focused(false) | WindowEvent::CloseRequested { .. } => {
            cancel_drag_snap(&main_handle)
        }
        #[cfg(not(target_os = "macos"))]
        WindowEvent::Resized(_) => cancel_drag_snap(&main_handle),
        WindowEvent::Destroyed => {
            cancel_drag_snap(&main_handle);
            if let Some(window) = main_handle.app_handle().get_webview_window(POPOVER) {
                let _ = window.destroy();
            }
        }
        _ => {}
    });
}

pub fn cancel_drag_snap(main: &WebviewWindow) {
    drag_backend::cancel_drag(main);
}

#[tauri::command]
pub async fn toggle_layout_popover(app: AppHandle) -> Result<(), String> {
    update_on_main_thread(&app, toggle_popover)
}

#[tauri::command]
pub async fn close_layout_popover(app: AppHandle) -> Result<(), String> {
    update_on_main_thread(&app, |app| {
        hide_popover(app);
        if let Ok(main) = main_window(app)
            && visible(&main)
        {
            main.set_focus().map_err(|error| error.to_string())?;
        }
        Ok(())
    })
}

#[tauri::command]
pub async fn open_layout_settings(app: AppHandle) -> Result<(), String> {
    update_on_main_thread(&app, |app| {
        service_menu::show_layout_settings(app).map_err(|error| error.to_string())?;
        hide_popover(app);
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use geometry::default_layout_config;
    use serde_json::json;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Fixture {
        name: String,
        preset: LayoutPreset,
        work_area: Rect,
        current_rect: Rect,
        constraints: Constraints,
        expected: Rect,
    }

    #[test]
    fn matches_every_shared_geometry_fixture() {
        #[derive(Deserialize)]
        struct Fixtures {
            geometry: Vec<Fixture>,
        }
        let fixtures: Fixtures = serde_json::from_str(include_str!(
            "../../scripts/tests/window-layout.fixtures.json"
        ))
        .unwrap();
        assert!(!fixtures.geometry.is_empty());
        for fixture in fixtures.geometry {
            assert_eq!(
                resolve_layout_rect(
                    &fixture.preset,
                    fixture.work_area,
                    fixture.current_rect,
                    fixture.constraints
                ),
                fixture.expected,
                "{}",
                fixture.name
            );
        }
    }

    #[test]
    fn matches_every_shared_snap_fixture_and_builtin() {
        use geometry::{Pointer, detect_edge_snap_zone};

        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Fixtures {
            defaults: Vec<LayoutPreset>,
            snap_zones: Vec<Zone>,
            snap_cases: Vec<Case>,
        }
        #[derive(Deserialize)]
        struct Zone {
            id: SnapZone,
            label: String,
            preset: LayoutPreset,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Case {
            name: String,
            work_area: Rect,
            pointer: Pointer,
            current_zone_id: Option<SnapZone>,
            expected: Option<SnapZone>,
        }

        let fixtures: Fixtures = serde_json::from_str(include_str!(
            "../../scripts/tests/window-layout.fixtures.json"
        ))
        .unwrap();
        assert_eq!(default_layout_config().presets, fixtures.defaults);
        assert_eq!(fixtures.snap_zones.len(), 9);
        for zone in fixtures.snap_zones {
            assert_eq!(zone.id.label(), zone.label);
            assert_eq!(zone.id.preset(), zone.preset);
        }
        assert!(!fixtures.snap_cases.is_empty());
        for case in fixtures.snap_cases {
            assert_eq!(
                detect_edge_snap_zone(case.work_area, case.pointer, case.current_zone_id),
                case.expected,
                "{}",
                case.name
            );
        }
    }

    #[test]
    fn rejects_invalid_saves_and_recovers_corrupted_config() {
        let defaults = default_layout_config();
        let mut invalid = serde_json::to_value(&defaults.presets[0]).unwrap();
        invalid["width"]["value"] = json!("1");
        let raw = json!({"version": 1, "presets": [invalid, null]});
        assert!(validate_layout_config(&raw).is_err());
        assert_eq!(normalize_layout_config(&raw), defaults);
        assert!(validate_layout_config(&json!({"version": 2, "presets": []})).is_err());
        assert_eq!(normalize_layout_config(&json!([])), defaults);
    }

    #[test]
    fn normalizes_presets_and_reserves_space_for_builtins() {
        let defaults = default_layout_config();
        let entries: Vec<_> = (0..25).map(|i| json!({
            "id": format!("custom-{i}"), "name": "  自定义 ", "visible": false, "builtin": true,
            "width": {"mode": "ratio", "value": 2}, "height": {"mode": "px", "value": 240.5},
            "anchor": "top-right", "margin": 70, "keepHorizontal": true,
            "quickAnchors": ["center", "center", "top-right"],
        })).collect();
        let raw = json!({"version": 1, "presets": [&entries[0], &entries[0], &entries[1]]});
        let saved = validate_layout_config(&raw).unwrap();
        assert_eq!(saved.presets.len(), 10);
        let first = serde_json::to_value(&saved.presets[0]).unwrap();
        assert_eq!(
            first,
            json!({"id": "custom-0", "name": "自定义", "visible": false,
            "width": {"mode": "ratio", "value": 1.0}, "height": {"mode": "px", "value": 241.0},
            "anchor": "top-right", "margin": 48.0, "quickAnchors": ["center", "top-right"]})
        );
        let raw = json!({"version": 1, "presets": entries});
        let recovered = normalize_layout_config(&raw);
        assert_eq!(recovered.presets.len(), 24);
        assert_eq!(recovered.presets[16..], defaults.presets);
        assert!(validate_layout_config(&raw).is_err());
    }

    #[test]
    fn captures_an_inset_corner_and_clamps_the_default_window() {
        let area = Rect {
            left: -720.0,
            top: -80.0,
            width: 720.0,
            height: 560.0,
        };
        let rect = Rect {
            left: -436.0,
            top: -64.0,
            width: 420.0,
            height: 480.0,
        };
        assert_eq!(nearest_anchor(area, rect), (Anchor9::TopRight, 16));
        assert_eq!(
            resolve_layout_rect(&LayoutPreset::default_window(), area, rect, DESKTOP_MINIMUM),
            area
        );
    }
}
