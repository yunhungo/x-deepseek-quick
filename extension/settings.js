/**
 * @created 2026-11-18
 * @description 配置 Chrome 扩展的聊天入口、默认服务与窗口布局
 * @author yunhungo
 */
import { providers } from './provider-catalog.js';
import { mountServiceSettings } from './provider-ui.js';
import { applyAppearance } from './appearance.js';
import { listChats, watchChats } from './api-keys.js';
import { mountWorkspaceSettings } from './workspace-settings.js';
import { mountLayoutSettings } from './layout-ui.js';

const { theme, windowLayouts } = await chrome.storage.local.get(['theme', 'windowLayouts']);
applyAppearance(theme);
const layoutSection = document.querySelector('#layout-settings');
const layouts = mountLayoutSettings(layoutSection, {
  config: windowLayouts,
  save: (_next, update) => navigator.locks.request('windowLayouts', async () => {
    const saved = await chrome.storage.local.get('windowLayouts');
    const config = update(saved.windowLayouts);
    await chrome.storage.local.set({ windowLayouts: config });
    return config;
  }),
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.theme) applyAppearance(changes.theme.newValue);
  if (area === 'local' && changes.windowLayouts) layouts.setConfig(changes.windowLayouts.newValue);
});
const shortcut = document.querySelector('#service-shortcut');
shortcut.textContent = '在 Chrome 中更改 ↗';
shortcut.onclick = () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
document.querySelector('#remember-provider-section').hidden = false;
const remember = document.querySelector('#remember-provider-links');
const status = document.querySelector('.settings-status');
const doubao = providers.find(({ id }) => id === 'doubao');
const origins = { origins: doubao.hosts.map((host) => `https://${host}/*`) };
function renderRemember(enabled) {
  remember.textContent = enabled ? '关闭' : '开启';
  remember.setAttribute('aria-label', enabled ? '关闭官网链接恢复' : '开启官网链接恢复');
  remember.onclick = async () => {
    status.textContent = '';
    try {
      if (enabled) await chrome.permissions.remove(origins);
      else await chrome.permissions.request(origins);
      renderRemember(await chrome.permissions.contains(origins));
    } catch {
      status.textContent = '无法更新权限，请重试。';
    }
  };
}
renderRemember(await chrome.permissions.contains(origins));
const list = document.querySelector('#settings-services');
const editChat = mountWorkspaceSettings(document, refresh);
let generation = 0;

async function refresh() {
  const current = ++generation;
  try {
    const [profiles, { defaultProvider, providerOrder }] = await Promise.all([
      listChats(), chrome.storage.local.get(['defaultProvider', 'providerOrder']),
    ]);
    if (current !== generation) return [];
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset.editChat : null;
    const services = [...providers, ...profiles.map((profile) => ({ ...profile, managed: true }))];
    list.replaceChildren();
    mountServiceSettings(document, services, {
      value: services.some(({ id }) => id === defaultProvider) ? defaultProvider : providers[0].id,
      save: (id) => chrome.storage.local.set({ defaultProvider: id }),
      order: providerOrder,
      saveOrder: (ids) => chrome.storage.local.set({ providerOrder: ids }),
      edit: editChat,
      showIcons: true,
    });
    if (focused) list.querySelector(`[data-edit-chat="${CSS.escape(focused)}"]`)?.focus();
    return profiles;
  } catch {
    status.textContent = '无法读取聊天入口，请重新打开设置。';
    return [];
  }
}

const profiles = await refresh();
watchChats(() => { void refresh(); });
const requested = new URLSearchParams(location.search).get('chat');
const selected = profiles.find(({ id }) => id === requested);
if (selected) editChat(selected);
function scrollToLayout() {
  if (location.hash === '#layout-settings') layoutSection.scrollIntoView({ block: 'start' });
}
window.addEventListener('hashchange', scrollToLayout);
scrollToLayout();
