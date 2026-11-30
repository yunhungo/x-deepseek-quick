/**
 * @created 2026-11-03
 * @description 将桌面服务设置与中央选择器连接到原生应用
 * @author yunhungo
 */
import './chat-host';
import { listChats, watchChats } from '../extension/api-keys.js';
import chatDialog from '../extension/chat-settings.html?raw';
import { mountWorkspaceSettings } from '../extension/workspace-settings.js';
import { mountSettingsSelect } from '../extension/workspace/SettingsSelect/SettingsSelect';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import commonProviders from '../shared/providers.json';
import desktopProviders from '../src-tauri/desktop-providers.json';
import { mountServicePicker, mountServiceSettings } from '../shared/provider-ui.js';

const providers = [...commonProviders, ...desktopProviders];
const isMac = /Mac/.test(navigator.platform);

function formatShortcut(value: string) {
  if (!isMac) return value.replace('Super', 'Win');
  const symbols: Record<string, string> = { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Super: '⌘' };
  return value.split('+').map((key) => symbols[key] ?? key).join(' ');
}

function bindShortcut(selector: string, value: string, command: string) {
  const button = document.querySelector<HTMLButtonElement>(selector);
  const status = document.querySelector<HTMLElement>('.settings-status');
  if (!button || !status) return;
  const shortcutButton = button;
  let current = value;
  let recording = false;
  let saving = false;
  button.textContent = formatShortcut(current);
  function stop() {
    recording = false;
    shortcutButton.textContent = formatShortcut(current);
  }
  button.onclick = () => {
    if (saving) return;
    // WKWebView does not give a button keyboard focus on a mouse click.
    button.focus({ preventScroll: true });
    recording = true;
    status.textContent = '';
    button.textContent = '按下组合键';
  };
  button.onblur = stop;
  button.onkeydown = async (event) => {
    if (!recording || saving || event.repeat) return;
    if (event.key === 'Tab') {
      stop();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') {
      stop();
      return;
    }
    const key = event.code === 'Space' ? 'Space' :
      /^(Key[A-Z]|Digit[0-9])$/.test(event.code) ? event.code.slice(-1) : '';
    if (!key || !(event.ctrlKey || event.altKey || event.metaKey)) return;
    const next = [
      event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift',
      event.metaKey && 'Super', key,
    ].filter(Boolean).join('+');
    saving = true;
    try {
      await invoke(command, { shortcut: next });
      current = next;
    } catch (error) {
      status.textContent = typeof error === 'string' ? error : '保存快捷键失败。';
    } finally {
      saving = false;
      stop();
    }
  };
}

async function init() {
  if (new URLSearchParams(location.search).has('picker')) {
    document.body.className = 'picker-page';
    document.body.dataset.surface = isMac ? 'desktop' : 'system';
    const settings = document.querySelector<HTMLElement>('.settings-shell');
    const dialog = document.querySelector<HTMLElement>('.picker-dialog');
    if (!settings || !dialog) return;
    settings.hidden = true;
    dialog.hidden = false;
    const picker = mountServicePicker(dialog, [...providers, ...await listChats().catch(() => [])], {
      onConfirm: (id: string) => invoke('open_provider', { id }),
      onClose: () => invoke('close_service_picker'),
      onHighlight: (id: string) => void invoke('highlight_provider', { id }).catch(() => {}),
    });
    type PickerState = [id: string, order: string[]];
    function show([id, order]: PickerState) {
      picker.setOrder(order);
      picker.begin(id, 0);
    }
    watchChats(async () => {
      const profiles = await listChats();
      const [, order] = await invoke<PickerState>('current_service');
      picker.setProviders([...providers, ...profiles], order);
    });
    let receivedHighlight = false;
    await listen<PickerState>('highlight-provider', ({ payload }) => {
      receivedHighlight = true;
      show(payload);
    });
    const initial = await invoke<PickerState>('current_service');
    if (!receivedHighlight) show(initial);
    return;
  }
  document.body.insertAdjacentHTML('beforeend', chatDialog);
  type Preferences = [string, string, string, boolean, string[]];
  const [, shortcut, launch, registered] = await invoke<Preferences>('get_service_preferences');
  const openRow = document.querySelector<HTMLElement>('#open-shortcut-row');
  if (openRow) openRow.hidden = false;
  bindShortcut('#service-shortcut', shortcut, 'set_service_shortcut');
  bindShortcut('#open-shortcut', launch, 'set_open_shortcut');
  if (!registered) {
    const status = document.querySelector<HTMLElement>('.settings-status');
    if (status) status.textContent = `${formatShortcut(launch)} 未能注册，请换一个快捷键。`;
  }

  const editChat = mountWorkspaceSettings(document, refresh, mountSettingsSelect);
  async function refresh() {
    const profiles = await listChats();
    await invoke('sync_api_chats', { chats: profiles.map(({ id, name }) => ({ id, name })) });
    const [value, , , , order] = await invoke<Preferences>('get_service_preferences');
    const services = [...providers, ...profiles.map((profile) => ({ ...profile, managed: true }))];
    document.getElementById('settings-services')!.replaceChildren();
    mountServiceSettings(document, services, {
      value, order, showIcons: true, edit: editChat,
      save: (id: string) => invoke('set_default_provider', { id }),
      saveOrder: (ids: string[]) => invoke('set_provider_order', { ids }),
      open: (id: string) => invoke('open_provider', { id }),
    });
    return profiles;
  }
  await refresh();
  async function editRequested() {
    const id = await invoke<string | null>('take_chat_to_edit');
    if (!id || document.querySelector('dialog[open]')) return;
    const selected = (await listChats()).find((entry) => entry.id === id);
    if (selected) editChat(selected);
  }
  await listen('edit-active-chat', editRequested);
  await editRequested();
}

void init().catch(() => {
  const status = document.querySelector('[role="status"]');
  if (status) status.textContent = '读取设置失败，请重新打开设置。';
});
