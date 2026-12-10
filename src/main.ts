/**
 * @created 2026-11-03
 * @description 将桌面服务设置与中央选择器连接到原生应用
 * @author yunhungo
 */
import './chat-host';
import { listChats, watchChats } from '@/extension/api-keys.js';
import chatDialog from '@/extension/chat-settings.html?raw';
import { mountWorkspaceSettings } from '@/extension/workspace-settings.js';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { initLayoutSettings } from './layout-settings';
import { mountShortcutSettings } from './shortcut-settings';
import commonProviders from '@/shared/providers.json';
import desktopProviders from '@/src-tauri/desktop-providers.json';
import { mountServicePicker, mountServiceSettings } from '@/shared/provider-ui.js';

const providers = [...commonProviders, ...desktopProviders];
const isMac = /Mac/.test(navigator.platform);

async function init() {
  const params = new URLSearchParams(location.search);
  if (params.has('picker')) {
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
  if (isMac) {
    document.body.dataset.surface = 'desktop';
    document.querySelector('.settings-titlebar-drag')?.removeAttribute('hidden');
  }
  const layoutSection = document.querySelector<HTMLElement>('#layout-settings');
  if (layoutSection) {
    void initLayoutSettings(layoutSection, params.has('layout')).catch(() => {
      const status = document.querySelector('.settings-status');
      if (status) status.textContent = '无法读取窗口布局设置。';
    });
  }
  document.body.insertAdjacentHTML('beforeend', chatDialog);
  type Preferences = [string, string, string, boolean, string[], string, boolean];
  const [, shortcut, launch, registered, , pin, pinRegistered] = await invoke<Preferences>('get_service_preferences');
  mountShortcutSettings({ shortcut, launch, registered, pin, pinRegistered, isMac });

  const editChat = mountWorkspaceSettings(document, refresh);
  async function refresh() {
    const profiles = await listChats();
    await invoke('sync_api_chats', { chats: profiles.map(({ id, name }) => ({ id, name })) });
    const [value, , , , order] = await invoke<Preferences>('get_service_preferences');
    const services = [...providers, ...profiles.map((profile) => ({ ...profile, managed: true }))];
    document.getElementById('settings-services')?.replaceChildren();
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
    if (document.querySelector('dialog[open]')) return;
    const id = await invoke<string | null>('take_chat_to_edit');
    if (!id) return;
    const selected = (await listChats()).find((entry) => entry.id === id);
    if (selected) editChat(selected);
  }
  document.addEventListener('close', () => void editRequested().catch(() => {}), { capture: true });
  await listen('edit-active-chat', editRequested);
  await editRequested();
}

void init().catch(() => {
  const status = document.querySelector('[role="status"]');
  if (status) status.textContent = '读取设置失败，请重新打开设置。';
});
