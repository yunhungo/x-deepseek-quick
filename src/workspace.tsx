/**
 * @created 2026-11-27
 * @description 在原生主窗口打开选中的 API 聊天及其历史
 * @author yunhungo
 */
import './chat-host';
import { invoke } from '@tauri-apps/api/core';
import { createRoot } from 'react-dom/client';
import { getChat } from '@/extension/api-keys.js';
import { loadHistory } from '@/extension/workspace/conversation-history';
import { Workspace } from '@/extension/workspace/Workspace/Workspace';
import 'virtual:file-card.css';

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
