// @created 2026-11-18
// @description 仅在应用前台处理服务切换快捷键和修饰键松开
// @author yunhungo

use std::{
    cell::Cell,
    ptr::{NonNull, null_mut},
};

use block2::RcBlock;
use objc2_app_kit::{NSEvent, NSEventMask, NSEventModifierFlags as Modifiers, NSEventType};
use tauri::{AppHandle, Manager};

use crate::{
    providers::Sessions,
    service_menu::{cancel_keyboard_cycle, cycle, finish_keyboard_cycle, settings_focused},
};

const SUPPORTED: Modifiers = Modifiers::Control
    .union(Modifiers::Command)
    .union(Modifiers::Option)
    .union(Modifiers::Shift);

fn shortcut_matches(shortcut: &str, flags: Modifiers, key: &str) -> bool {
    let Some((prefix, expected_key)) = shortcut.rsplit_once('+') else {
        return false;
    };
    let key = if key == " " { "Space" } else { key };
    if !expected_key.eq_ignore_ascii_case(key) {
        return false;
    }
    let mut expected = Modifiers::empty();
    for part in prefix.split('+') {
        expected |= match part {
            "Ctrl" => Modifiers::Control,
            "Super" => Modifiers::Command,
            "Alt" => Modifiers::Option,
            "Shift" => Modifiers::Shift,
            _ => return false,
        };
    }
    flags == expected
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
        let key = input
            .charactersIgnoringModifiers()
            .map(|value| value.to_string());
        if !key
            .as_deref()
            .is_some_and(|key| shortcut_matches(&shortcut, flags, key))
            || settings_focused(&app)
        {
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
    fn respects_configured_modifier_and_letter() {
        assert!(shortcut_matches("Ctrl+M", Modifiers::Control, "m"));
        assert!(shortcut_matches(
            "Alt+Shift+7",
            Modifiers::Option | Modifiers::Shift,
            "7"
        ));
        assert!(!shortcut_matches("Ctrl+M", Modifiers::Command, "m"));
        assert!(!shortcut_matches(
            "Ctrl+M",
            Modifiers::Control | Modifiers::Shift,
            "M"
        ));
    }
}
