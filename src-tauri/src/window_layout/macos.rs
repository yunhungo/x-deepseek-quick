// @created 2026-12-10
// @description 在 AppKit 工作区坐标中调整窗口并显示原生吸附预览
// @author yunhungo

use std::{cell::RefCell, ptr::NonNull, time::Instant};

use block2::RcBlock;
use objc2::{MainThreadMarker, MainThreadOnly, msg_send, rc::Retained, runtime::AnyObject};
use objc2_app_kit::{
    NSBackingStoreType, NSColor, NSEvent, NSEventTrackingRunLoopMode, NSFont, NSFontWeightSemibold,
    NSScreen, NSTextAlignment, NSTextField, NSVisualEffectBlendingMode, NSVisualEffectMaterial,
    NSVisualEffectState, NSVisualEffectView, NSWindow, NSWindowAnimationBehavior,
    NSWindowCollectionBehavior, NSWindowOrderingMode, NSWindowStyleMask, NSWorkspace,
};
use objc2_foundation::{
    NSPoint, NSRect, NSRunLoop, NSRunLoopCommonModes, NSSize, NSString, NSTimer,
};
use tauri::WebviewWindow;

use super::{
    Rect, SNAP_MINIMUM, WindowGeometry, apply_drag_snap,
    geometry::{Constraints, Pointer, SnapZone, detect_edge_snap_zone, resolve_layout_rect},
    is_applying_layout,
};

fn native_window(window: &WebviewWindow) -> tauri::Result<&NSWindow> {
    if MainThreadMarker::new().is_none() {
        return Err(std::io::Error::other("窗口布局必须在主线程更新").into());
    }
    let raw = window.ns_window()?.cast::<NSWindow>();
    // SAFETY: The WebviewWindow retains the NSWindow and all callers run on the AppKit thread.
    unsafe { raw.as_ref() }.ok_or(tauri::Error::WindowNotFound)
}

pub(super) fn inspect(window: &WebviewWindow) -> Result<WindowGeometry, String> {
    let mtm = MainThreadMarker::new().ok_or("窗口布局必须在主线程读取")?;
    let native = native_window(window).map_err(|error| error.to_string())?;
    let primary = NSScreen::screens(mtm).firstObject().ok_or("找不到显示器")?;
    let screen = native.screen().unwrap_or_else(|| primary.clone());
    let desktop_top = primary.frame().origin.y + primary.frame().size.height;
    screen_geometry(native, &screen, desktop_top).ok_or("无法读取窗口或显示器尺寸".into())
}

fn screen_geometry(
    native: &NSWindow,
    screen: &NSScreen,
    desktop_top: f64,
) -> Option<WindowGeometry> {
    let to_layout = |frame: NSRect| Rect {
        left: frame.origin.x,
        top: desktop_top - frame.origin.y - frame.size.height,
        width: frame.size.width,
        height: frame.size.height,
    };
    let area = to_layout(screen.visibleFrame());
    let outer = to_layout(native.frame());
    if !area.is_valid() || !outer.is_valid() {
        return None;
    }
    Some(WindowGeometry {
        area,
        outer,
        monitor_scale: screen.backingScaleFactor(),
        window_scale: native.backingScaleFactor(),
        desktop_top,
    })
}

fn native_frame(geo: &WindowGeometry, rect: Rect) -> NSRect {
    frame_at(geo.desktop_top, rect)
}

fn frame_at(desktop_top: f64, rect: Rect) -> NSRect {
    NSRect::new(
        NSPoint::new(rect.left, desktop_top - rect.bottom()),
        NSSize::new(rect.width, rect.height),
    )
}

pub(super) fn set_layout_rect(
    window: &WebviewWindow,
    geo: &WindowGeometry,
    rect: Rect,
    minimum: Constraints,
) -> tauri::Result<()> {
    let native = native_window(window)?;
    let area = geo.area;
    native.setMinSize(NSSize::new(
        (area.right().floor() - area.left.ceil()).min(minimum.min_width),
        (area.bottom().floor() - area.top.ceil()).min(minimum.min_height),
    ));
    native.setFrame_display_animate(native_frame(geo, rect), true, !reduce_motion());
    Ok(())
}

fn reduce_motion() -> bool {
    NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceMotion()
}

thread_local! {
    static DRAG: RefCell<Option<Drag>> = const { RefCell::new(None) };
}

struct Drag {
    timer: Retained<NSTimer>,
    target: Option<(SnapZone, Rect)>,
    preview: Option<Preview>,
    reduce_motion: bool,
}

impl Drop for Drag {
    fn drop(&mut self) {
        self.timer.invalidate();
        if let Some(preview) = &self.preview {
            preview.window.orderOut(None);
        }
    }
}

pub(super) fn cancel_drag(_main: &WebviewWindow) {
    if MainThreadMarker::new().is_some() {
        drop(DRAG.with_borrow_mut(Option::take));
    }
}

pub(super) fn window_moved(main: &WebviewWindow) {
    let Ok(native) = native_window(main) else {
        return;
    };
    if NSEvent::pressedMouseButtons() & 1 == 0
        || !can_drag(native)
        || DRAG.with_borrow(Option::is_some)
    {
        return;
    }
    let main = main.clone();
    let callback = RcBlock::new(move |_: NonNull<NSTimer>| drag_tick(&main));
    // SAFETY: The timer and its retained block run only on AppKit's main run loop.
    // The event-tracking mode also runs while AppKit is dragging the title bar.
    let timer = unsafe {
        let timer = NSTimer::timerWithTimeInterval_repeats_block(1.0 / 60.0, true, &callback);
        let run_loop = NSRunLoop::mainRunLoop();
        run_loop.addTimer_forMode(&timer, NSRunLoopCommonModes);
        run_loop.addTimer_forMode(&timer, NSEventTrackingRunLoopMode);
        timer
    };
    DRAG.with_borrow_mut(|slot| {
        *slot = Some(Drag {
            timer,
            target: None,
            preview: None,
            reduce_motion: reduce_motion(),
        })
    });
}

fn can_drag(native: &NSWindow) -> bool {
    native.isVisible()
        && native.isKeyWindow()
        && !native.isMiniaturized()
        && !native.inLiveResize()
        && !native.styleMask().contains(NSWindowStyleMask::FullScreen)
}

fn screen_contains(frame: NSRect, location: NSPoint, inclusive: bool) -> bool {
    let left = frame.origin.x;
    let right = left + frame.size.width;
    let bottom = frame.origin.y;
    let top = bottom + frame.size.height;
    if inclusive {
        (left..=right).contains(&location.x) && (bottom..=top).contains(&location.y)
    } else {
        (left..right).contains(&location.x) && location.y > bottom && location.y <= top
    }
}

fn cursor_geometry(native: &NSWindow, mtm: MainThreadMarker) -> Option<(WindowGeometry, Pointer)> {
    let location = NSEvent::mouseLocation();
    let screens = NSScreen::screens(mtm);
    let primary = screens.firstObject()?.frame();
    let desktop_top = primary.origin.y + primary.size.height;
    // Resolve shared display edges before considering inclusive outer edges.
    let screen = screens
        .iter()
        .find(|screen| screen_contains(screen.frame(), location, false))
        .or_else(|| {
            screens
                .iter()
                .find(|screen| screen_contains(screen.frame(), location, true))
        })?;
    let geo = screen_geometry(native, &screen, desktop_top)?;
    // The menu bar and Dock are outside the work area but still on this screen.
    let pointer = Pointer {
        x: location.x,
        y: desktop_top - location.y,
    }
    .clamp(geo.area);
    Some((geo, pointer))
}

fn drag_tick(main: &WebviewWindow) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let Ok(native) = native_window(main) else {
        return cancel_drag(main);
    };
    if !can_drag(native) || is_applying_layout(main) {
        return cancel_drag(main);
    }
    let cursor = cursor_geometry(native, mtm);
    let target = cursor.and_then(|(geo, pointer)| {
        let previous = DRAG.with_borrow(|drag| drag.as_ref()?.target);
        let current = previous
            .filter(|(_, area)| *area == geo.area)
            .map(|(zone, _)| zone);
        detect_edge_snap_zone(geo.area, pointer, current).map(|zone| (zone, geo))
    });
    if NSEvent::pressedMouseButtons() & 1 == 0 {
        cancel_drag(main);
        if let Some((zone, geo)) = target {
            apply_drag_snap(main, zone, geo);
        }
        return;
    }
    DRAG.with_borrow_mut(|slot| {
        let Some(drag) = slot.as_mut() else { return };
        let next = target.as_ref().map(|(zone, geo)| (*zone, geo.area));
        if drag.target != next {
            drag.target = next;
            if let Some((zone, geo)) = target {
                let preview = drag.preview.get_or_insert_with(|| Preview::new(mtm));
                let rect = resolve_layout_rect(&zone.preset(), geo.area, geo.outer, SNAP_MINIMUM);
                preview.show(native, geo.desktop_top, rect, zone.label());
            } else if let Some(preview) = &mut drag.preview {
                preview.fade_out();
            }
        }
        if let Some(preview) = &mut drag.preview {
            preview.update(drag.reduce_motion);
        }
    });
}

struct Preview {
    window: Retained<NSWindow>,
    pill: Retained<NSVisualEffectView>,
    label: Retained<NSTextField>,
    label_width: f64,
    motion: Option<PreviewMotion>,
}

struct PreviewMotion {
    start: Instant,
    from: NSRect,
    to: NSRect,
    alpha: f64,
    target_alpha: f64,
    duration: f64,
}

impl Preview {
    fn new(mtm: MainThreadMarker) -> Self {
        let unit = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(1.0, 1.0));
        // SAFETY: A main-thread borderless window with buffered backing and no deferred creation.
        let window = unsafe {
            let window = NSWindow::initWithContentRect_styleMask_backing_defer(
                NSWindow::alloc(mtm),
                unit,
                NSWindowStyleMask::Borderless,
                NSBackingStoreType::Buffered,
                false,
            );
            window.setReleasedWhenClosed(false);
            window
        };
        window.setOpaque(false);
        window.setBackgroundColor(Some(&NSColor::clearColor()));
        window.setHasShadow(true);
        window.setIgnoresMouseEvents(true);
        window.setAnimationBehavior(NSWindowAnimationBehavior::None);
        window.setCollectionBehavior(
            NSWindowCollectionBehavior::Transient | NSWindowCollectionBehavior::IgnoresCycle,
        );
        let glass = NSVisualEffectView::initWithFrame(NSVisualEffectView::alloc(mtm), unit);
        glass.setMaterial(NSVisualEffectMaterial::Popover);
        glass.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
        glass.setState(NSVisualEffectState::Active);
        glass.setWantsLayer(true);
        let pill = NSVisualEffectView::initWithFrame(NSVisualEffectView::alloc(mtm), unit);
        pill.setMaterial(NSVisualEffectMaterial::HUDWindow);
        pill.setBlendingMode(NSVisualEffectBlendingMode::WithinWindow);
        pill.setState(NSVisualEffectState::Active);
        pill.setWantsLayer(true);
        let label = NSTextField::labelWithString(&NSString::from_str(""), mtm);
        // SAFETY: The label and rounded layers are owned by this AppKit window on the main thread.
        unsafe {
            label.setFont(Some(&NSFont::systemFontOfSize_weight(
                13.0,
                NSFontWeightSemibold,
            )));
            let border = NSColor::controlAccentColor()
                .colorWithAlphaComponent(0.78)
                .CGColor();
            let layer: *mut AnyObject = msg_send![&*glass, layer];
            let _: () = msg_send![layer, setCornerRadius: 16.0_f64];
            let _: () = msg_send![layer, setMasksToBounds: true];
            let _: () = msg_send![layer, setBorderWidth: 1.5_f64];
            let _: () = msg_send![layer, setBorderColor: &*border];
            let pill_layer: *mut AnyObject = msg_send![&*pill, layer];
            let _: () = msg_send![pill_layer, setCornerRadius: 14.0_f64];
            let _: () = msg_send![pill_layer, setMasksToBounds: true];
        }
        label.setAlignment(NSTextAlignment::Center);
        label.setSelectable(false);
        pill.addSubview(&label);
        glass.addSubview(&pill);
        window.setContentView(Some(&glass));
        Self {
            window,
            pill,
            label,
            label_width: 0.0,
            motion: None,
        }
    }

    fn show(&mut self, main: &NSWindow, desktop_top: f64, rect: Rect, label: &str) {
        let to = frame_at(desktop_top, rect);
        self.label.setStringValue(&NSString::from_str(label));
        self.label.sizeToFit();
        self.label_width = self.label.frame().size.width;
        self.place_label(self.window.frame().size);
        let visible = self.window.isVisible();
        if !visible {
            let inset = NSRect::new(
                NSPoint::new(
                    to.origin.x + to.size.width * 0.02,
                    to.origin.y + to.size.height * 0.02,
                ),
                NSSize::new(to.size.width * 0.96, to.size.height * 0.96),
            );
            self.set_frame(inset);
            self.window.setAlphaValue(0.0);
        }
        self.window.setLevel(main.level());
        self.window
            .orderWindow_relativeTo(NSWindowOrderingMode::Below, main.windowNumber());
        self.animate(to, 1.0, if visible { 0.20 } else { 0.18 });
    }

    fn fade_out(&mut self) {
        self.animate(self.window.frame(), 0.0, 0.18);
    }

    fn animate(&mut self, to: NSRect, target_alpha: f64, duration: f64) {
        self.motion = Some(PreviewMotion {
            start: Instant::now(),
            from: self.window.frame(),
            to,
            alpha: self.window.alphaValue(),
            target_alpha,
            duration,
        });
    }

    fn set_frame(&self, frame: NSRect) {
        self.window.setFrame_display(frame, true);
        self.place_label(frame.size);
    }

    fn place_label(&self, size: NSSize) {
        let width = (self.label_width + 28.0).min(size.width);
        self.pill.setFrame(NSRect::new(
            NSPoint::new((size.width - width) / 2.0, (size.height - 28.0) / 2.0),
            NSSize::new(width, 28.0),
        ));
        self.label.setFrame(NSRect::new(
            NSPoint::new(0.0, 5.0),
            NSSize::new(width, 18.0),
        ));
    }

    fn update(&mut self, reduce: bool) {
        let Some(motion) = &self.motion else { return };
        let t = if reduce {
            1.0
        } else {
            (motion.start.elapsed().as_secs_f64() / motion.duration).min(1.0)
        };
        let easing = 1.0 - (1.0 - t).powi(3);
        let lerp = |from, to| from + (to - from) * easing;
        let from = motion.from;
        let to = motion.to;
        if from != to {
            self.set_frame(NSRect::new(
                NSPoint::new(
                    lerp(from.origin.x, to.origin.x),
                    lerp(from.origin.y, to.origin.y),
                ),
                NSSize::new(
                    lerp(from.size.width, to.size.width),
                    lerp(from.size.height, to.size.height),
                ),
            ));
        }
        self.window
            .setAlphaValue(lerp(motion.alpha, motion.target_alpha));
        if t >= 1.0 {
            if motion.target_alpha == 0.0 {
                self.window.orderOut(None);
            }
            self.motion = None;
        }
    }
}

pub(super) fn place_popover(
    window: &WebviewWindow,
    geo: &WindowGeometry,
    rect: Rect,
) -> tauri::Result<()> {
    native_window(window)?.setFrame_display_animate(native_frame(geo, rect), true, false);
    Ok(())
}

pub(super) fn focus_popover(window: &WebviewWindow) -> tauri::Result<()> {
    native_window(window)?.makeKeyAndOrderFront(None);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{NSPoint, NSRect, NSSize, screen_contains};

    #[test]
    fn screen_contains_bottom_and_right_edges_inclusively() {
        let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(100.0, 80.0));
        for point in [
            NSPoint::new(0.0, 0.0),
            NSPoint::new(100.0, 0.0),
            NSPoint::new(100.0, 40.0),
        ] {
            assert!(!screen_contains(frame, point, false));
            assert!(screen_contains(frame, point, true));
        }
        for point in [NSPoint::new(50.0, -1.0), NSPoint::new(101.0, 40.0)] {
            assert!(!screen_contains(frame, point, true));
        }
    }

    #[test]
    fn half_open_bounds_preserve_display_seams() {
        let size = NSSize::new(100.0, 80.0);
        let primary = NSRect::new(NSPoint::new(0.0, 0.0), size);
        let right = NSRect::new(NSPoint::new(100.0, 0.0), size);
        let below = NSRect::new(NSPoint::new(0.0, -80.0), size);
        let right_seam = NSPoint::new(100.0, 40.0);
        let bottom_seam = NSPoint::new(50.0, 0.0);

        assert!(!screen_contains(primary, right_seam, false));
        assert!(screen_contains(right, right_seam, false));
        assert!(!screen_contains(primary, bottom_seam, false));
        assert!(screen_contains(below, bottom_seam, false));
    }
}
