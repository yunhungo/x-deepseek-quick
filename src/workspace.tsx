/**
 * @created 2026-11-27
 * @description 在原生主窗口打开选中的 API 聊天及其历史
 * @author yunhungo
 */
import './chat-host';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { createRoot } from 'react-dom/client';
import { getChat } from '@/extension/api-keys.js';
import { loadHistory } from '@/extension/workspace/conversation-history';
import { Workspace } from '@/extension/workspace/Workspace/Workspace';

if (isTauri()) {
  const isTitleBar = (event: MouseEvent) => event.button === 0 && event.target instanceof HTMLElement &&
    event.target.matches('.conversation-bar[data-tauri-drag-region]');
  const capture = { capture: true };
  let press: MouseEvent | undefined;
  window.addEventListener('mousedown', (event) => {
    press = undefined;
    if (!isTitleBar(event)) return;
    // The built-in drag-region handler would maximize on the second press.
    event.stopPropagation();
    if (!event.isTrusted || event.defaultPrevented || getSelection()?.type === 'Range') return;
    event.preventDefault();
    press = event;
  }, capture);
  window.addEventListener('mousemove', (event) => {
    if (!event.isTrusted || !press) return;
    if (!(event.buttons & 1)) {
      press = undefined;
      return;
    }
    if (Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) < 4) return;
    press = undefined;
    void invoke('plugin:window|start_dragging').catch(() => {});
  }, capture);
  window.addEventListener('mouseup', (event) => {
    press = undefined;
    if (isTitleBar(event)) event.stopPropagation();
  }, capture);
  window.addEventListener('blur', () => { press = undefined; }, capture);
  window.addEventListener('dblclick', (event) => {
    if (!isTitleBar(event) || !event.isTrusted || event.defaultPrevented || getSelection()?.type === 'Range') return;
    event.preventDefault();
    void invoke('restore_window_layout').catch(() => {});
  }, capture);
}

async function openWorkspace() {
  const id = new URLSearchParams(location.search).get('chat');
  const profile = id && await getChat(id);
  if (!profile) throw new Error('找不到这个聊天入口。');
  const history = await loadHistory(profile.id).catch(() => null);
  return <Workspace profile={profile} history={history} source={null} toolbarActions={null}
    configureInTab={() => void invoke('edit_active_chat')} />;
}
const container = document.getElementById('workspace-root');
if (!container) throw new Error('找不到工作台挂载节点。');
const root = createRoot(container);
const glass = (window as Window & { __DEEPSEEK_GLASS__?: { enabled?: boolean } }).__DEEPSEEK_GLASS__;
if (glass?.enabled && !matchMedia('(prefers-reduced-transparency: reduce)').matches) {
  document.documentElement.dataset.floating = 'true';
}
openWorkspace().then((workspace) => root.render(workspace), () => root.render(
  <p role='alert'>无法读取这项聊天。<button type='button' onClick={() => void invoke('edit_active_chat')}>打开服务设置</button></p>,
));
