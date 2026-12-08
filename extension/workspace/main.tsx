/**
 * @created 2026-11-24
 * @description 初始化指定聊天入口、来源标签页和扩展主题
 * @author yunhungo
 */
import './zod-csp';
import { createRoot } from 'react-dom/client';
import { applyAppearance } from '@/extension/appearance.js';
import { getChat, listChats } from '@/extension/api-keys.js';
import { chatSettingsUrl, legacyChatId } from '@/extension/workspace-service.js';
import { getPageSource, getWorkspacePanel } from './page-source';
import { loadHistory } from './conversation-history';
import { Workspace } from './Workspace/Workspace';

const root = document.getElementById('workspace-root');
if (!root) throw new Error('找不到工作台容器');
const embedded = window.parent !== window;
const requestedId = new URLSearchParams(location.search).get('chat');
if (embedded) document.documentElement.dataset.embedded = 'true';

async function mount() {
  const panel = embedded ? getWorkspacePanel(requestedId ?? '') : null;
  if (embedded && !panel) throw new Error('聊天只能在 DSQuick 面板内打开');
  if (panel?.searchParams.has('floating')) document.documentElement.dataset.floating = 'true';
  const chatId = requestedId ?? (await listChats()).find(({ id }) => id === legacyChatId)?.id;
  const { theme } = await chrome.storage.local.get('theme');
  applyAppearance(theme);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.theme) applyAppearance(changes.theme.newValue);
  });

  const profile = chatId ? await getChat(chatId) : null;
  if (!profile) return <p><a href='settings.html#chat-settings'>打开设置管理聊天入口</a></p>;
  const toolbarActions = panel && window.parent.document.querySelector(`[data-chat-actions="${CSS.escape(profile.id)}"]`);
  const settingsUrl = chrome.runtime.getURL(chatSettingsUrl(profile.id));
  const [source, history] = await Promise.all([
    getPageSource(panel), loadHistory(profile.id).catch(() => null),
  ]);

  function openConfiguration() {
    if (embedded) window.parent.postMessage({ type: 'dsquick-workspace-configure' }, location.origin);
    else void chrome.tabs.create({ url: settingsUrl });
  }
  return <Workspace profile={profile} history={history} source={source}
    toolbarActions={toolbarActions} configureInTab={openConfiguration} />;
}

const app = createRoot(root);
mount().then(
  (workspace) => app.render(workspace),
  () => app.render(<p role='alert'>无法加载聊天，请重新打开。</p>),
);
