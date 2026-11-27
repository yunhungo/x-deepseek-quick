/**
 * @created 2026-11-27
 * @description 为共用聊天组件提供当前宿主的存储、权限及请求接口
 * @author yunhungo
 */
/** @typedef {{newValue?: unknown}} StorageChange */
/** @typedef {(changes: Record<string, StorageChange>, area: string) => void} ChangeListener */
/** @typedef {{
 *   get: (keys: string | string[] | null) => Promise<Record<string, any>>,
 *   set: (items: Record<string, unknown>) => Promise<void>,
 *   remove: (key: string) => Promise<void>,
 *   QUOTA_BYTES: number
 * }} ChatStore */
/** @typedef {{
 *   storage: ChatStore,
 *   subscribe: (listener: ChangeListener) => () => void,
 *   historyModifiersHeld?: () => Promise<boolean>,
 *   fetch: typeof fetch
 * }} DesktopHost */
/** @type {DesktopHost | undefined} */
let desktop;

/** @param {DesktopHost} host */
export function useDesktopHost(host) {
  desktop = host;
}

export function nativeHistoryModifiers() {
  return desktop?.historyModifiersHeld;
}

export function chatStore() {
  return desktop?.storage ?? chrome.storage.local;
}

/** @param {ChangeListener} listener */
export function watchStorage(listener) {
  if (desktop) return desktop.subscribe(listener);
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

/** @param {string} baseURL @param {boolean} request */
export async function apiAccess(baseURL, request) {
  // Native requests are scoped by Tauri and both callers validate the endpoint.
  if (desktop) return true;
  const permission = { origins: [new URL(baseURL).origin + '/*'] };
  return request ? chrome.permissions.request(permission) : chrome.permissions.contains(permission);
}

/** @param {() => void} listener */
export function watchApiAccess(listener) {
  if (desktop) return () => {};
  chrome.permissions.onAdded.addListener(listener);
  chrome.permissions.onRemoved.addListener(listener);
  return () => {
    chrome.permissions.onAdded.removeListener(listener);
    chrome.permissions.onRemoved.removeListener(listener);
  };
}

/** @type {typeof fetch} */
export const apiFetch = (input, init) => desktop ? desktop.fetch(input, init) : fetch(input, init);
