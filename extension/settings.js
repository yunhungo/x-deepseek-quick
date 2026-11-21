/**
 * @created 2026-11-18
 * @description 保存 Chrome 扩展的默认聊天服务
 * @author yunhungo
 */
import { providers } from './provider-catalog.js';
import { mountServiceSettings } from './provider-ui.js';
import { applyAppearance } from './appearance.js';

const { defaultProvider, theme, externalPresentation, providerOrder } =
  await chrome.storage.local.get(['defaultProvider', 'theme', 'externalPresentation', 'providerOrder']);
applyAppearance(theme);
const shortcut = document.querySelector('#service-shortcut');
shortcut.textContent = '在 Chrome 中更改 ↗';
shortcut.onclick = () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
document.querySelector('#external-presentation-section').hidden = false;
const layout = document.querySelector('#external-presentation');
const splitOption = layout.querySelector('[value="split"]');
splitOption.disabled = typeof chrome.tabs.createSplit !== 'function';
layout.value = externalPresentation === 'tab'
  ? externalPresentation
  : splitOption.disabled ? 'tab' : 'split';
const remember = document.querySelector('#remember-provider-links');
const status = document.querySelector('.settings-status');
const origins = { origins: chrome.runtime.getManifest().optional_host_permissions ?? [] };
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
layout.onchange = async () => {
  status.textContent = '';
  try {
    await chrome.storage.local.set({ externalPresentation: layout.value });
  } catch {
    status.textContent = '保存打开方式失败，请重试。';
  }
};
mountServiceSettings(document, providers, {
  value: providers.find(({ id }) => id === defaultProvider)?.id ?? providers[0].id,
  save: (id) => chrome.storage.local.set({ defaultProvider: id }),
  order: providerOrder,
  saveOrder: (ids) => chrome.storage.local.set({ providerOrder: ids }),
});
