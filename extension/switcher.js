/**
 * @created 2026-11-18
 * @description 在来源网页中央展示 Chrome 的服务选择器
 * @author yunhungo
 */
import { providers } from './provider-catalog.js';
import { mountServicePicker } from './provider-ui.js';
import { listChats, watchChats } from './api-keys.js';

const settings = document.querySelector('.settings-shell');
const dialog = document.querySelector('.picker-dialog');
settings.hidden = true;
dialog.hidden = false;
dialog.removeAttribute('aria-modal');
document.body.className = 'picker-page';
document.body.dataset.surface = 'browser';

let hostOrigin;
let held = [];
let { providerOrder } = await chrome.storage.local.get('providerOrder');
let services = [...providers, ...await listChats().catch(() => [])];
const picker = mountServicePicker(dialog, services, {
  onConfirm: (id) => parent.postMessage({ type: 'dsquick-picker-confirm', id }, hostOrigin),
  onClose: () => parent.postMessage({ type: 'dsquick-picker-close' }, hostOrigin),
});
picker.setOrder(providerOrder);
let generation = 0;
watchChats(async () => {
  const current = ++generation;
  const chats = await listChats().catch(() => null);
  if (!chats || current !== generation) return;
  services = [...providers, ...chats];
  picker.setProviders(services, providerOrder);
  publishRows();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.providerOrder) {
    providerOrder = changes.providerOrder.newValue;
    picker.setOrder(providerOrder);
  }
});
window.addEventListener('message', (event) => {
  if (event.source !== parent || !/^https?:\/\//.test(event.origin)) return;
  if (event.data?.type === 'dsquick-picker-begin') {
    hostOrigin = event.origin;
    held = Array.isArray(event.data.held) ? event.data.held : [];
    picker.begin(event.data.id, event.data.steps);
  } else if (event.origin === hostOrigin) {
    if (event.data?.type === 'dsquick-picker-step') picker.advance();
    if (event.data?.type === 'dsquick-picker-release') {
      held = [];
      void picker.confirm();
    }
    if (event.data?.type === 'dsquick-picker-error') picker.reportError();
  }
});

window.addEventListener('keyup', (event) => {
  if (!event.isTrusted || !held.includes(event.key)) return;
  held = [];
  void picker.confirm();
});

function publishRows() {
  parent.postMessage({ type: 'dsquick-picker-ready', rows: services.length }, '*');
}
publishRows();
