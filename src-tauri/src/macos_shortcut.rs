// @created 2026-11-18
// @description 检查 macOS 快捷键占用并处理应用前台的服务切换
// @author yunhungo

use std::{
    cell::Cell,
    ffi::c_void,
    ptr::{NonNull, null_mut},
};

use block2::RcBlock;
use objc2::rc::Retained;
use objc2_app_kit::{NSEvent, NSEventMask, NSEventModifierFlags as Modifiers, NSEventType};
use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSString};
use tauri::{AppHandle, Manager};

use crate::{
    providers::Sessions,
    service_menu::{cancel_keyboard_cycle, cycle, finish_keyboard_cycle, settings_focused},
};

const SUPPORTED: Modifiers = Modifiers::Control
    .union(Modifiers::Command)
    .union(Modifiers::Option)
    .union(Modifiers::Shift);

fn shortcut_parts(shortcut: &str) -> Option<(u16, Modifiers)> {
    let (prefix, key) = shortcut.rsplit_once('+')?;
    // The indices match the ANSI virtual key codes in Carbon's Events.h.
    let key_code = if key == "Space" {
        0x31
    } else {
        const ANSI_KEYS: &str = concat!("ASDFHGZXCV_BQWER", "YT123465_97_80_O", "U_IP_LJ_K____NM_");
        let [key] = *key.as_bytes() else { return None };
        ANSI_KEYS
            .bytes()
            .position(|code| code != b'_' && code == key)? as u16
    };
    let mut expected = Modifiers::empty();
    for part in prefix.split('+') {
        expected |= match part {
            "Ctrl" => Modifiers::Control,
            "Super" => Modifiers::Command,
            "Alt" => Modifiers::Option,
            "Shift" => Modifiers::Shift,
            _ => return None,
        };
    }
    Some((key_code, expected))
}

#[repr(C)]
struct EventHotKeyId {
    signature: u32,
    id: u32,
}

#[link(name = "Carbon", kind = "framework")]
unsafe extern "C" {
    fn CopySymbolicHotKeys(array: *mut *mut c_void) -> i32;
    fn GetApplicationEventTarget() -> *mut c_void;
    fn RegisterEventHotKey(
        key: u32,
        modifiers: u32,
        id: EventHotKeyId,
        target: *mut c_void,
        options: u32,
        hot_key: *mut *mut c_void,
    ) -> i32;
    fn UnregisterEventHotKey(hot_key: *mut c_void) -> i32;
}

pub fn check_availability(shortcut: &str) -> Result<(), String> {
    let (key_code, flags) = shortcut_parts(shortcut).ok_or(crate::open_shortcut::UNAVAILABLE)?;
    let key_code = u32::from(key_code);
    let modifiers = [
        (Modifiers::Command, 1 << 8),
        (Modifiers::Shift, 1 << 9),
        (Modifiers::Option, 1 << 11),
        (Modifiers::Control, 1 << 12),
    ]
    .into_iter()
    .filter_map(|(flag, bit)| flags.contains(flag).then_some(bit))
    .fold(0, |modifiers, bit| modifiers | bit);
    let mut raw = null_mut();
    // SAFETY: this runs on the main thread; Carbon initializes the retained CFArray on success.
    if unsafe { CopySymbolicHotKeys(&mut raw) } != 0 {
        return Err("暂时无法读取 macOS 快捷键，请重试。".into());
    }
    // SAFETY: the dictionaries contain string keys and toll-free bridged CFNumber/CFBoolean values.
    let entries =
        unsafe { Retained::<NSArray<NSDictionary<NSString, NSNumber>>>::from_raw(raw.cast()) }
            .ok_or("暂时无法读取 macOS 快捷键，请重试。")?;
    let enabled = NSString::from_str("kHISymbolicHotKeyEnabled");
    let key = NSString::from_str("kHISymbolicHotKeyCode");
    let modifiers_key = NSString::from_str("kHISymbolicHotKeyModifiers");
    if (0..entries.count()).any(|index| {
        let entry = entries.objectAtIndex(index);
        entry
            .objectForKey(&enabled)
            .is_some_and(|value| value.boolValue())
            && entry
                .objectForKey(&key)
                .is_some_and(|value| value.unsignedIntValue() == key_code)
            && entry
                .objectForKey(&modifiers_key)
                .is_some_and(|value| value.unsignedIntValue() == modifiers)
    }) {
        return Err(crate::open_shortcut::CONFLICT.into());
    }

    const EXCLUSIVE: u32 = 1;
    // Carbon's eventHotKeyExistsErr.
    const ALREADY_REGISTERED: i32 = -9878;
    let id = EventHotKeyId {
        signature: u32::from_be_bytes(*b"DSQK"),
        id: 1,
    };
    let mut probe = null_mut();
    // SAFETY: Carbon registration runs on the main thread and writes the handle on success.
    let result = unsafe {
        RegisterEventHotKey(
            key_code,
            modifiers,
            id,
            GetApplicationEventTarget(),
            EXCLUSIVE,
            &mut probe,
        )
    };
    if result == ALREADY_REGISTERED {
        return Err(crate::open_shortcut::CONFLICT.into());
    }
    if result != 0 {
        return Err(crate::open_shortcut::UNAVAILABLE.into());
    }
    // SAFETY: the successful registration above returned this live handle.
    if unsafe { UnregisterEventHotKey(probe) } != 0 {
        return Err("暂时无法完成快捷键检查，请重试。".into());
    }
    Ok(())
}

pub fn install(app: &AppHandle) {
    let app = app.clone();
    let held = Cell::new(None::<Modifiers>);
    let monitor = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
        // SAFETY: AppKit delivers a live event to its local monitor on the main thread.
        let input = unsafe { event.as_ref() };
        let flags = input.modifierFlags() & SUPPORTED;
        if input.r#type() == NSEventType::FlagsChanged {
            if held
                .get()
                .is_some_and(|modifiers| !flags.contains(modifiers))
            {
                held.set(None);
                finish_keyboard_cycle(&app);
            }
            return event.as_ptr();
        }
        if flags.is_empty() {
            return event.as_ptr();
        }
        let shortcut = app.state::<Sessions>().shortcut();
        if shortcut_parts(&shortcut) != Some((input.keyCode(), flags)) || settings_focused(&app) {
            return event.as_ptr();
        }

        match cycle(&app) {
            Ok(()) => held.set(Some(flags & !Modifiers::Shift)),
            Err(error) => {
                held.set(None);
                cancel_keyboard_cycle(&app);
                eprintln!("DSQuick: 无法打开服务选择器 ({error})");
            }
        }
        null_mut()
    });
    // SAFETY: installed once during main-thread setup. AppKit copies the block
    // and owns this application-local monitor until the process exits.
    unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(
            NSEventMask::KeyDown | NSEventMask::FlagsChanged,
            &monitor,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn configured_shortcuts_resolve_to_native_keys() {
        assert_eq!(shortcut_parts("Ctrl+M"), Some((0x2e, Modifiers::Control)));
        assert_eq!(
            shortcut_parts("Alt+Shift+7"),
            Some((0x1a, Modifiers::Option | Modifiers::Shift))
        );
        assert_eq!(
            shortcut_parts("Super+Space"),
            Some((0x31, Modifiers::Command))
        );
        assert_eq!(shortcut_parts(""), None);
    }
}
