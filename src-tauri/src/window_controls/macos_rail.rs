// @created 2026-12-02
// @description 在 macOS 主窗口内绘制并处理置顶工具栏
// @author yunhungo

use std::{ptr, sync::OnceLock};

use objc2::{
    class, msg_send,
    rc::Retained,
    runtime::{AnyClass, AnyObject, ClassBuilder, Sel},
    sel,
};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString, ns_string};

use super::{AppHandle, WebviewWindow};
use crate::{providers::Sessions, service_menu, window_controls, window_layout};
use tauri::Manager;

static APP: OnceLock<AppHandle> = OnceLock::new();
static RAIL_CLASS: OnceLock<&'static AnyClass> = OnceLock::new();

const HANDLE_TAG: isize = 501;
const SETTINGS_TAG: isize = 502;
const PIN_TAG: isize = 503;
const RAIL_TAG: isize = 504;
const LAYOUT_TAG: isize = 505;
const HANDLE_SIZE: NSSize = NSSize::new(17.0, 52.0);
const MENU_SIZE: NSSize = NSSize::new(42.0, 116.0);
const EDGE_INSET: f64 = 8.0;
pub(super) const MENU_WIDTH_WITH_INSET: f64 = MENU_SIZE.width + EDGE_INSET;

pub(super) fn install(app: &AppHandle, main: &WebviewWindow) -> tauri::Result<()> {
    let _ = APP.set(app.clone());
    // SAFETY: called on the AppKit main thread during setup, before returning the window.
    unsafe {
        let window = main.ns_window()? as *mut AnyObject;
        let content: *mut AnyObject = msg_send![window, contentView];
        let bounds: NSRect = msg_send![content, bounds];
        let rail = view(rail_class(), position(bounds, false))?;
        let handle = button(
            &rail,
            NSRect::new(NSPoint::new(0.0, 0.0), HANDLE_SIZE),
            HANDLE_TAG,
            ns_string!("展开窗口控制"),
            sel!(expandRail:),
        )?;
        let settings = button(
            &rail,
            rect(5.0, 78.0, 32.0, 32.0),
            SETTINGS_TAG,
            ns_string!("设置"),
            sel!(showRailSettings:),
        )?;
        icon(&settings, ns_string!("gearshape"), ns_string!("⚙"));
        let layout = button(
            &rail,
            rect(5.0, 42.0, 32.0, 32.0),
            LAYOUT_TAG,
            ns_string!("窗口布局"),
            sel!(toggleRailLayout:),
        )?;
        icon(&layout, ns_string!("rectangle.split.2x2"), ns_string!("⊞"));
        let pin = button(
            &rail,
            rect(5.0, 6.0, 32.0, 32.0),
            PIN_TAG,
            ns_string!("置顶窗口"),
            sel!(toggleRailPin:),
        )?;
        show_pin(&pin, app.state::<Sessions>().always_on_top());
        let _: () = msg_send![&*settings, setHidden: true];
        let _: () = msg_send![&*layout, setHidden: true];
        let _: () = msg_send![&*pin, setHidden: true];
        let _: () = msg_send![&*handle, setNextKeyView: &*settings];
        let _: () = msg_send![&*settings, setNextKeyView: &*layout];
        let _: () = msg_send![&*layout, setNextKeyView: &*pin];
        let _: () = msg_send![&*handle, setTitle: ns_string!("")];

        // Flexible left, top and bottom margins keep the rail centered at the right.
        let _: () = msg_send![&*rail, setAutoresizingMask: (1_usize | 8 | 32)];
        add_tracking(&rail)?;
        let _: () = msg_send![content, addSubview: &*rail,
            positioned: 1_isize, relativeTo: ptr::null::<AnyObject>()];
    }
    Ok(())
}

pub(super) fn set_pin(main: &WebviewWindow, pinned: bool) {
    // SAFETY: the button belongs to the main window, which owns it for this callback.
    unsafe {
        if let Ok(handle) = main.ns_window() {
            let window = handle as *mut AnyObject;
            let content: *mut AnyObject = msg_send![window, contentView];
            let button: *mut AnyObject = msg_send![content, viewWithTag: PIN_TAG];
            if let Some(button) = button.as_ref() {
                show_pin(button, pinned);
            }
        }
    }
}

fn rect(x: f64, y: f64, width: f64, height: f64) -> NSRect {
    NSRect::new(NSPoint::new(x, y), NSSize::new(width, height))
}

fn position(parent: NSRect, expanded: bool) -> NSRect {
    let size = if expanded { MENU_SIZE } else { HANDLE_SIZE };
    NSRect::new(
        NSPoint::new(
            parent.origin.x + parent.size.width - EDGE_INSET - size.width,
            parent.origin.y + (parent.size.height - size.height) / 2.0,
        ),
        size,
    )
}

unsafe fn view(class: &AnyClass, frame: NSRect) -> tauri::Result<Retained<AnyObject>> {
    unsafe {
        let value: *mut AnyObject = msg_send![class, alloc];
        let value: *mut AnyObject = msg_send![value, initWithFrame: frame];
        Retained::from_raw(value).ok_or_else(|| tauri::Error::WindowNotFound)
    }
}

unsafe fn button(
    parent: &AnyObject,
    frame: NSRect,
    tag: isize,
    label: &NSString,
    action: Sel,
) -> tauri::Result<Retained<AnyObject>> {
    unsafe {
        let button = view(class!(NSButton), frame)?;
        let _: () = msg_send![&*button, setBordered: false];
        let _: () = msg_send![&*button, setTag: tag];
        let _: () = msg_send![&*button, setAccessibilityLabel: label];
        let _: () = msg_send![&*button, setToolTip: label];
        let _: () = msg_send![&*button, setTarget: parent];
        let _: () = msg_send![&*button, setAction: action];
        let _: () = msg_send![parent, addSubview: &*button];
        Ok(button)
    }
}

unsafe fn icon(button: &AnyObject, symbol: &NSString, fallback: &NSString) {
    unsafe {
        let supports_symbols: bool = msg_send![class!(NSImage), respondsToSelector:
            sel!(imageWithSystemSymbolName:accessibilityDescription:)];
        if supports_symbols {
            let image: *mut AnyObject = msg_send![class!(NSImage), imageWithSystemSymbolName: symbol,
                accessibilityDescription: ptr::null::<AnyObject>()];
            if !image.is_null() {
                let _: () = msg_send![button, setImage: image];
                let _: () = msg_send![button, setImagePosition: 1_usize]; // NSImageOnly
                return;
            }
        }
        let _: () = msg_send![button, setTitle: fallback];
    }
}

unsafe fn show_pin(button: &AnyObject, pinned: bool) {
    let label = if pinned {
        ns_string!("取消窗口置顶")
    } else {
        ns_string!("置顶窗口")
    };
    let symbol = if pinned {
        ns_string!("pin.fill")
    } else {
        ns_string!("pin")
    };
    unsafe {
        let color: *mut AnyObject = if pinned {
            msg_send![class!(NSColor), controlAccentColor]
        } else {
            msg_send![class!(NSColor), labelColor]
        };
        icon(button, symbol, ns_string!("📌"));
        let _: () = msg_send![button, setContentTintColor: color];
        let _: () = msg_send![button, setAccessibilityLabel: label];
        let _: () = msg_send![button, setToolTip: label];
    }
}

unsafe fn add_tracking(rail: &AnyObject) -> tauri::Result<()> {
    // Entered/exited, active always, and synchronized with the visible rectangle.
    const TRACKING: usize = 0x01 | 0x80 | 0x200;
    unsafe {
        let bounds: NSRect = msg_send![rail, bounds];
        let area: *mut AnyObject = msg_send![class!(NSTrackingArea), alloc];
        let area: *mut AnyObject = msg_send![area, initWithRect: bounds,
            options: TRACKING, owner: rail, userInfo: ptr::null::<AnyObject>()];
        let area = Retained::from_raw(area).ok_or(tauri::Error::WindowNotFound)?;
        let _: () = msg_send![rail, addTrackingArea: &*area];
    }
    Ok(())
}

fn rail_class() -> &'static AnyClass {
    RAIL_CLASS.get_or_init(|| {
        let mut builder = ClassBuilder::new(c"DSQuickWindowControlRail", class!(NSView))
            .expect("unique DSQuick window control class");
        // SAFETY: all implementations have the selector's AppKit method signature.
        unsafe {
            builder.add_method(sel!(tag), rail_tag as extern "C" fn(_, _) -> _);
            builder.add_method(sel!(drawRect:), draw as extern "C" fn(_, _, _));
            builder.add_method(sel!(mouseEntered:), expand as extern "C" fn(_, _, _));
            builder.add_method(
                sel!(mouseExited:),
                collapse_if_outside as extern "C" fn(_, _, _),
            );
            builder.add_method(sel!(expandRail:), expand as extern "C" fn(_, _, _));
            builder.add_method(
                sel!(showRailSettings:),
                show_settings as extern "C" fn(_, _, _),
            );
            builder.add_method(sel!(toggleRailPin:), toggle_pin as extern "C" fn(_, _, _));
            builder.add_method(
                sel!(toggleRailLayout:),
                toggle_layout as extern "C" fn(_, _, _),
            );
        }
        builder.register()
    })
}

extern "C" fn rail_tag(_: &AnyObject, _: Sel) -> isize {
    RAIL_TAG
}

extern "C" fn draw(rail: &AnyObject, _: Sel, _: NSRect) {
    // SAFETY: AppKit calls drawing with a live graphics context for this main-thread view.
    unsafe {
        let bounds: NSRect = msg_send![rail, bounds];
        let expanded = bounds.size.width >= MENU_SIZE.width;
        let (shape, radius, fill) = if expanded {
            let surface: *mut AnyObject = msg_send![class!(NSColor), windowBackgroundColor];
            (
                rect(0.5, 0.5, bounds.size.width - 1.0, bounds.size.height - 1.0),
                10.0_f64,
                surface,
            )
        } else {
            let ink: *mut AnyObject = msg_send![class!(NSColor), labelColor];
            let ink: *mut AnyObject = msg_send![ink, colorWithAlphaComponent: 0.48_f64];
            (
                rect(
                    (bounds.size.width - 4.0) / 2.0,
                    6.0,
                    4.0,
                    bounds.size.height - 12.0,
                ),
                2.0_f64,
                ink,
            )
        };
        let path: *mut AnyObject = msg_send![class!(NSBezierPath), bezierPathWithRoundedRect: shape,
            xRadius: radius, yRadius: radius];
        let _: () = msg_send![fill, setFill];
        let _: () = msg_send![path, fill];
        if expanded {
            let border: *mut AnyObject = msg_send![class!(NSColor), separatorColor];
            let _: () = msg_send![border, setStroke];
            let _: () = msg_send![path, setLineWidth: 1.0_f64];
            let _: () = msg_send![path, stroke];
        }
    }
}

fn display_menu(rail: &AnyObject, expanded: bool) {
    // SAFETY: all callers are AppKit handlers and the parent retains the rail and its buttons.
    unsafe {
        let current: NSRect = msg_send![rail, bounds];
        if expanded == (current.size.width >= MENU_SIZE.width) {
            return;
        }
        let parent: *mut AnyObject = msg_send![rail, superview];
        if parent.is_null() {
            return;
        }
        let bounds: NSRect = msg_send![parent, bounds];
        let _: () = msg_send![rail, setFrame: position(bounds, expanded)];
        for (tag, hidden) in [
            (HANDLE_TAG, expanded),
            (SETTINGS_TAG, !expanded),
            (LAYOUT_TAG, !expanded),
            (PIN_TAG, !expanded),
        ] {
            let button: *mut AnyObject = msg_send![rail, viewWithTag: tag];
            let _: () = msg_send![button, setHidden: hidden];
        }
        let _: () = msg_send![rail, setNeedsDisplay: true];
    }
}

extern "C" fn expand(rail: &AnyObject, _: Sel, _: *mut AnyObject) {
    display_menu(rail, true);
}

extern "C" fn collapse_if_outside(rail: &AnyObject, _: Sel, event: *mut AnyObject) {
    // SAFETY: mouseExited delivers a live NSEvent in the same window as the rail.
    unsafe {
        let point: NSPoint = msg_send![event, locationInWindow];
        let local: NSPoint =
            msg_send![rail, convertPoint: point, fromView: ptr::null::<AnyObject>()];
        let bounds: NSRect = msg_send![rail, bounds];
        let inside = (0.0..bounds.size.width).contains(&local.x)
            && (0.0..bounds.size.height).contains(&local.y);
        if !inside {
            display_menu(rail, false);
        }
    }
}

extern "C" fn show_settings(rail: &AnyObject, _: Sel, _: *mut AnyObject) {
    if let Some(app) = APP.get() {
        display_menu(rail, false);
        if let Err(error) = service_menu::show_settings(app) {
            eprintln!("DSQuick: 无法打开设置 ({error})");
        }
    }
}

extern "C" fn toggle_pin(_: &AnyObject, _: Sel, _: *mut AnyObject) {
    if let Some(app) = APP.get()
        && let Err(error) = window_controls::toggle(app)
    {
        eprintln!("DSQuick: 无法更改窗口置顶 ({error})");
    }
}

extern "C" fn toggle_layout(rail: &AnyObject, _: Sel, _: *mut AnyObject) {
    if let Some(app) = APP.get() {
        display_menu(rail, false);
        if let Err(error) = window_layout::toggle_popover(app) {
            eprintln!("DSQuick: 无法打开窗口布局 ({error})");
        }
    }
}
