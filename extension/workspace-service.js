/**
 * @created 2026-11-25
 * @description 定义聊天入口标识、默认图标和扩展页面路由
 * @author yunhungo
 */
export const defaultChatIcon = 'icons/32.png';
export const legacyChatId = 'workspace';

/** @param {unknown} value */
export function isChatId(value) {
  return typeof value === 'string' && (value === legacyChatId ||
    /^workspace:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value));
}

/** @param {unknown} value */
export function chatIcon(value) {
  return typeof value === 'string' && value.length <= 100000 &&
    /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : defaultChatIcon;
}

/** @param {string} id */
export function workspaceUrl(id) {
  const params = new URLSearchParams({ chat: id });
  return `workspace.html?${params}`;
}

/** @param {string} id */
export function chatSettingsUrl(id) {
  const params = new URLSearchParams({ chat: id });
  return `settings.html?${params}#chat-settings`;
}
