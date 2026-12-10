/**
 * @created 2026-12-02
 * @description 管理贴边菜单的悬停、键盘交互和置顶状态
 * @author yunhungo
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import './window-controls.scss';

const handle = document.querySelector<HTMLButtonElement>('#handle');
const controls = document.querySelector<HTMLElement>('#controls');
const settings = document.querySelector<HTMLButtonElement>('#settings');
const layout = document.querySelector<HTMLButtonElement>('#layout');
const pin = document.querySelector<HTMLButtonElement>('#pin');
const status = document.querySelector('output');

if (handle && controls && settings && layout && pin && status) {
  let expanded = false;
  let requested = false;
  let syncing = false;
  let focusMenu = false;
  let closeTimer: number | undefined;

  const renderMenu = () => {
    handle.hidden = expanded;
    handle.setAttribute('aria-expanded', String(expanded));
    controls.hidden = !expanded;
  };

  const expand = async (next: boolean) => {
    requested = next;
    if (syncing) return;
    syncing = true;
    try {
      while (expanded !== requested) {
        const target = requested;
        await invoke('set_window_controls_expanded', { expanded: target });
        expanded = target;
        renderMenu();
      }
      if (expanded && focusMenu) settings.focus();
      focusMenu = false;
    } catch {
      status.textContent = '无法调整窗口菜单';
    } finally {
      syncing = false;
    }
  };

  const renderPin = (pinned: boolean) => {
    pin.setAttribute('aria-pressed', String(pinned));
    pin.title = pinned ? '取消窗口置顶' : '置顶窗口';
  };

  document.documentElement.addEventListener('pointerenter', () => {
    clearTimeout(closeTimer);
    void expand(true);
  });
  document.documentElement.addEventListener('pointerleave', () => {
    closeTimer = window.setTimeout(() => {
      if (!controls.matches(':focus-within') || !document.activeElement?.matches(':focus-visible')) {
        void expand(false);
      }
    }, 100);
  });
  window.addEventListener('blur', () => {
    clearTimeout(closeTimer);
    void expand(false);
  });
  handle.addEventListener('click', () => {
    focusMenu = true;
    void expand(true);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !expanded) return;
    void expand(false).then(() => handle.focus());
  });

  settings.onclick = () => {
    void invoke('open_window_settings').catch(() => { status.textContent = '无法打开设置'; });
  };
  layout.onclick = async () => {
    clearTimeout(closeTimer);
    layout.disabled = true;
    try {
      await invoke('toggle_layout_popover');
      await expand(false);
    } catch {
      status.textContent = '无法打开窗口布局';
    } finally {
      layout.disabled = false;
    }
  };
  pin.onclick = async () => {
    pin.disabled = true;
    try {
      renderPin(await invoke<boolean>('toggle_window_pin'));
    } catch {
      status.textContent = '无法更改窗口置顶';
    } finally {
      pin.disabled = false;
    }
  };
  void (async () => {
    let updated = false;
    await listen<boolean>('window-pin-changed', ({ payload }) => {
      updated = true;
      renderPin(payload);
    });
    const pinned = await invoke<boolean>('window_pin_state');
    if (!updated) renderPin(pinned);
  })().catch(() => { status.textContent = '无法读取窗口置顶状态'; });
}
