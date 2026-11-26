/**
 * @created 2026-11-10
 * @description 扩展图标弹出的显示与采集设置，保存用户偏好
 * @author yunhungo
 */
import {
  normalizeTheme,
  applyAppearance,
  saveAppearance,
} from './appearance.js';
import { configureFixedPanel, openFixedPanel } from './panel-opening.js';

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const settings = await chrome.storage.local.get(['mode', 'theme']);
const mode = document.querySelector('#mode');
const theme = document.querySelector('#appearance');
const openButton = document.querySelector('#open');
mode.value = settings.mode === 'fixed' ? 'fixed' : 'floating';
function labelOpenButton() {
  openButton.querySelector('span').textContent = mode.value === 'fixed' ? '打开固定侧栏' : '打开悬浮层';
}
labelOpenButton();
theme.value = normalizeTheme(settings.theme);
function applyTheme() {
  applyAppearance(theme.value);
}
applyTheme();
// Prepare the tab-specific path before enabling click handlers. Opening itself
// stays inside the subsequent user gesture, directly in this extension page.
if (tab?.id && /^https?:/.test(tab.url || '')) {
  try {
    await configureFixedPanel(chrome, tab.id);
  } catch {
    // Opening retries configuration and reports failure through the normal toast.
  }
}
let timer;
function report(error) {
  const notice = document.querySelector('#notice');
  notice.querySelector('span').textContent = error.message || '操作失败';
  notice.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => {
    notice.hidden = true;
  }, 5000);
}
async function act(fn) {
  try {
    await fn();
  } catch (error) {
    report(error);
  }
}
function requestPanel(type, action) {
  if (!tab?.id) return Promise.reject(new Error('请先打开网页'));
  const selectedMode = mode.value;
  const fixed = selectedMode === 'fixed';
  const opening = fixed ? openFixedPanel(chrome, tab.id) : Promise.resolve();
  return opening
    .then(() =>
      chrome.runtime.sendMessage({
        type,
        tabId: tab.id,
        mode: selectedMode,
        action,
        panelOpened: fixed,
      }),
    )
    .then((result) => {
      if (!result?.ok) throw new Error(result?.error || '无法打开面板');
    });
}
function show() {
  return requestPanel('show');
}
mode.onchange = () =>
  act(async () => {
    labelOpenButton();
    const opening = show();
    await Promise.all([
      opening,
      chrome.storage.local.set({ mode: mode.value }),
    ]);
    window.close();
  });
theme.onchange = () =>
  act(async () => {
    await saveAppearance(theme.value);
    applyTheme();
  });
document.querySelector('#settings').onclick = () => act(() => chrome.runtime.openOptionsPage());
openButton.onclick = () => act(async () => {
  await show();
  window.close();
});
async function capture(action) {
  await requestPanel('capture-request', action);
  window.close();
}
document.querySelector('#select').onclick = () => act(() => capture('pick'));
document.querySelector('#whole').onclick = () => act(() => capture('page'));
function cancel() {
  return chrome.runtime.sendMessage({ type: 'cancel-pick', tabId: tab.id });
}
document.querySelector('#cancel').onclick = () => act(cancel);
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') act(cancel);
});
document.querySelector('#notice button').onclick = () => {
  document.querySelector('#notice').hidden = true;
};

// Debug-only entry; normal popup layout stays unchanged.
if (new URLSearchParams(location.search).has('diagnostics')) {
  const button = document.createElement('button');
  button.textContent = '复制登录诊断';
  button.onclick = () =>
    act(async () => {
      const response = await chrome.runtime.sendMessage({
        type: 'login-probe-status',
      });
      if (!response?.ok) throw new Error('诊断尚不可用');
      await navigator.clipboard.writeText(
        JSON.stringify(
          {
            reports: response.reports,
            comparison: response.comparison,
            auth: response.auth,
          },
          null,
          2,
        ),
      );
      button.textContent = '已复制';
    });
  document.querySelector('.preferences').after(button);
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.theme) return;
  theme.value = normalizeTheme(changes.theme.newValue);
  applyTheme();
});
