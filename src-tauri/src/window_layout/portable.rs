// @created 2026-12-10
// @description 吸附 Windows 和 X11 上用户通过窗口管理器拖动的主窗口
// @author yunhungo

use std::cell::RefCell;

use tauri::WebviewWindow;

use super::{
    Rect, apply_drag_snap,
    geometry::{Pointer, SnapZone, detect_edge_snap_zone},
    inspect_monitor, is_applying_layout, visible,
};

thread_local! {
    static DRAG: RefCell<Option<Drag>> = const { RefCell::new(None) };
}

struct Drag {
    main: WebviewWindow,
    target: Option<(SnapZone, Rect)>,
    timer: platform::Timer,
}

pub(super) fn cancel_drag(_main: &WebviewWindow) {
    if let Some(drag) = DRAG.with_borrow_mut(Option::take) {
        platform::stop_timer(drag.timer);
    }
}

pub(super) fn window_moved(main: &WebviewWindow) {
    if DRAG.with_borrow(Option::is_some) || platform::left_pressed(main) != Some(true) {
        return;
    }
    if let Some(timer) = platform::start_timer() {
        DRAG.with_borrow_mut(|drag| {
            *drag = Some(Drag {
                main: main.clone(),
                target: None,
                timer,
            })
        });
    }
}

fn tick() {
    let Some((main, previous)) =
        DRAG.with_borrow(|slot| slot.as_ref().map(|drag| (drag.main.clone(), drag.target)))
    else {
        return;
    };
    if !visible(&main) || !main.is_focused().unwrap_or(false) || is_applying_layout(&main) {
        return cancel_drag(&main);
    }
    let Some(pressed) = platform::left_pressed(&main) else {
        return cancel_drag(&main);
    };
    let target = (|| {
        let cursor = main.cursor_position().ok()?;
        let monitor = main.monitor_from_point(cursor.x, cursor.y).ok()??;
        let geo = inspect_monitor(&main, &monitor).ok()?;
        let point = cursor.to_logical::<f64>(geo.monitor_scale);
        let current = previous
            .filter(|(_, area)| *area == geo.area)
            .map(|(zone, _)| zone);
        let pointer = Pointer {
            x: point.x,
            y: point.y,
        }
        .clamp(geo.area);
        detect_edge_snap_zone(geo.area, pointer, current).map(|zone| (zone, geo))
    })();
    if !pressed {
        cancel_drag(&main);
        if let Some((zone, geo)) = target {
            apply_drag_snap(&main, zone, geo);
        }
    } else {
        DRAG.with_borrow_mut(|slot| {
            if let Some(drag) = slot {
                drag.target = target.map(|(zone, geo)| (zone, geo.area));
            }
        });
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use std::ffi::c_void;

    use super::{DRAG, WebviewWindow, tick};

    pub type Timer = usize;

    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetAsyncKeyState(key: i32) -> i16;
        fn GetSystemMetrics(index: i32) -> i32;
        fn SetTimer(window: *mut c_void, id: usize, interval: u32, callback: TimerProc) -> usize;
        fn KillTimer(window: *mut c_void, id: usize) -> i32;
    }

    type TimerProc = extern "system" fn(*mut c_void, u32, usize, u32);

    pub fn left_pressed(_main: &WebviewWindow) -> Option<bool> {
        // SAFETY: These User32 getters take integer constants and return the current mouse state.
        unsafe {
            let primary = if GetSystemMetrics(23) != 0 {
                0x02
            } else {
                0x01
            }; // SM_SWAPBUTTON
            Some(GetAsyncKeyState(primary) < 0)
        }
    }

    pub fn start_timer() -> Option<Timer> {
        // SAFETY: A null HWND attaches the timer to this UI thread, including its modal move loop.
        let id = unsafe { SetTimer(std::ptr::null_mut(), 0, 16, on_timer) };
        (id != 0).then_some(id)
    }

    pub fn stop_timer(id: Timer) {
        // SAFETY: This timer was created on the same UI thread with a null HWND.
        unsafe { KillTimer(std::ptr::null_mut(), id) };
    }

    extern "system" fn on_timer(_: *mut c_void, _: u32, id: usize, _: u32) {
        if DRAG.with_borrow(|drag| drag.as_ref().is_some_and(|drag| drag.timer == id)) {
            tick();
        }
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use std::time::Duration;

    use gtk::{gdk::ModifierType, glib, prelude::*};

    use super::{WebviewWindow, tick};

    pub type Timer = glib::SourceId;

    pub fn left_pressed(main: &WebviewWindow) -> Option<bool> {
        let window = main.gtk_window().ok()?;
        let display = window.display();
        if !display.is_x11() {
            return None;
        }
        let pointer = display.default_seat()?.pointer()?;
        let (_, _, _, buttons) = window.window()?.device_position(&pointer);
        Some(buttons.contains(ModifierType::BUTTON1_MASK))
    }

    pub fn start_timer() -> Option<Timer> {
        Some(glib::timeout_add_local(Duration::from_millis(16), || {
            tick();
            glib::ControlFlow::Continue
        }))
    }

    pub fn stop_timer(timer: Timer) {
        timer.remove();
    }
}

#[cfg(not(any(target_os = "windows", target_os = "linux")))]
mod platform {
    use super::{WebviewWindow, tick};

    pub type Timer = ();

    pub fn left_pressed(_main: &WebviewWindow) -> Option<bool> {
        None
    }
    pub fn start_timer() -> Option<Timer> {
        let _ = tick;
        None
    }
    pub fn stop_timer(_timer: Timer) {}
}
