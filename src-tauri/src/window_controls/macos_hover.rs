// @created 2026-12-02
// @description 用 AppKit 跟踪窄浮层的鼠标进出并保留 WebView 按钮点击
// @author yunhungo

use std::{ptr, sync::OnceLock};

use objc2::{
    class, msg_send,
    rc::Retained,
    runtime::{AnyClass, AnyObject, ClassBuilder, Sel},
    sel,
};
use objc2_app_kit::NSEvent;
use objc2_foundation::{NSPoint, NSRect};

use super::{AppHandle, LABEL, MAIN_LABEL, MENU_SIZE, Manager, WebviewWindow, place};

static APP: OnceLock<AppHandle> = OnceLock::new();
static TRACKING_VIEW: OnceLock<&'static AnyClass> = OnceLock::new();
const MOUSE_ENTERED_AND_EXITED: usize = 0x01;
const ACTIVE_ALWAYS: usize = 0x80;
const IN_VISIBLE_RECT: usize = 0x200;
const ENABLED_DURING_MOUSE_DRAG: usize = 0x400;

pub(super) fn install(controls: &WebviewWindow) -> tauri::Result<()> {
    let _ = APP.set(controls.app_handle().clone());
    // SAFETY: installed from main-thread setup while this window owns its content view.
    unsafe {
        let window = controls.ns_window()? as *mut AnyObject;
        let content: *mut AnyObject = msg_send![window, contentView];
        let bounds: NSRect = msg_send![content, bounds];
        let raw_view: *mut AnyObject = msg_send![tracking_class(), alloc];
        let raw_view: *mut AnyObject = msg_send![raw_view, initWithFrame: bounds];
        let Some(view) = Retained::from_raw(raw_view) else {
            return Ok(());
        };
        let raw_area: *mut AnyObject = msg_send![class!(NSTrackingArea), alloc];
        let options =
            MOUSE_ENTERED_AND_EXITED | ACTIVE_ALWAYS | IN_VISIBLE_RECT | ENABLED_DURING_MOUSE_DRAG;
        let raw_area: *mut AnyObject = msg_send![raw_area, initWithRect: bounds,
            options: options, owner: &*view, userInfo: ptr::null::<AnyObject>()];
        let Some(area) = Retained::from_raw(raw_area) else {
            return Ok(());
        };
        let _: () = msg_send![&*view, setAutoresizingMask: 18_usize]; // Width + height
        let _: () = msg_send![&*view, addTrackingArea: &*area];
        let _: () = msg_send![content, addSubview: &*view];
    }
    Ok(())
}

fn tracking_class() -> &'static AnyClass {
    TRACKING_VIEW.get_or_init(|| {
        let mut builder = ClassBuilder::new(c"DSQuickEdgeTrackingView", class!(NSView))
            .expect("unique DSQuick tracking view class");
        // SAFETY: the callbacks match NSView's hit-test and mouse event selectors.
        unsafe {
            builder.add_method(sel!(hitTest:), pass_through as extern "C" fn(_, _, _) -> _);
            builder.add_method(sel!(mouseEntered:), update_hover as extern "C" fn(_, _, _));
            builder.add_method(sel!(mouseExited:), update_hover as extern "C" fn(_, _, _));
        }
        builder.register()
    })
}

extern "C" fn pass_through(_: &AnyObject, _: Sel, _: NSPoint) -> *mut AnyObject {
    ptr::null_mut()
}

extern "C" fn update_hover(view: &AnyObject, _: Sel, _: *mut AnyObject) {
    // SAFETY: AppKit calls these tracking callbacks on the main thread with a live view.
    let frame: NSRect = unsafe {
        let window: *mut AnyObject = msg_send![view, window];
        if window.is_null() {
            return;
        }
        msg_send![window, frame]
    };
    let point = NSEvent::mouseLocation();
    let inside = (frame.origin.x..frame.origin.x + frame.size.width).contains(&point.x)
        && (frame.origin.y..frame.origin.y + frame.size.height).contains(&point.y);
    if inside == (frame.size.width >= MENU_SIZE.width) {
        return;
    }
    if let Some(app) = APP.get()
        && let (Some(main), Some(controls)) = (
            app.get_webview_window(MAIN_LABEL),
            app.get_webview_window(LABEL),
        )
        && controls.is_visible().unwrap_or(false)
    {
        let _ = place(&main, &controls, inside);
    }
}
