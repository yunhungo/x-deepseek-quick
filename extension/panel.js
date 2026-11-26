/**
 * @created 2026-11-10
 * @description 面板工具栏、主题与经用户触发的附件传递
 * @author yunhungo
 */
import {
  THEME_LABELS,
  normalizeTheme,
  applyAppearance,
  saveAppearance,
  resolveScheme,
} from './appearance.js';
import { extensionVersion, providers } from './provider-catalog.js';
import { mountServiceMenu } from './provider-ui.js';
import { providerName, restorableUrl } from './provider-routes.js';
import { workspaceUrl, isChatId } from './workspace-service.js';
import { listChats, watchChats } from './api-keys.js';

const floating = new URLSearchParams(location.search).has('floating');
document.documentElement.dataset.mode = floating ? 'floating' : 'fixed';
let selecting = false;
const chat = document.querySelector('#chat');
let theme = 'system';
function configureGlass() {
  if (!chat.getAttribute('src')) return;
  chat.contentWindow.postMessage(
    {
      type: 'dsquick-configure',
      scheme: resolveScheme(
        theme,
        matchMedia('(prefers-color-scheme: dark)').matches,
      ),
    },
    'https://chat.deepseek.com',
  );
}
chat.addEventListener('load', configureGlass);
let ready = false,
  timer,
  requesting = false,
  busy = false;
const sourceTab = Number(new URLSearchParams(location.search).get('source'));
const pending = [];
function notify(text) {
  const notice = document.querySelector('#notice');
  notice.querySelector('span').textContent = text;
  notice.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => {
    notice.hidden = true;
  }, 5000);
}
async function request(type, extra = {}) {
  const result = await chrome.runtime.sendMessage({ type, ...extra });
  if (!result?.ok) throw new Error(result?.error || '操作失败');
  return result;
}
async function act(fn) {
  try {
    await fn();
  } catch (error) {
    notify(error.message);
  }
}
document.querySelector('#notice button').onclick = () => {
  document.querySelector('#notice').hidden = true;
};
const routeKey = `route:${sourceTab}`;
const serviceKey = `service:${sourceTab}`;
const providerChat = document.querySelector('#provider-chat');
const openWebChat = document.querySelector('#open-web-chat');
const frames = new Map();
const chatContainer = document.querySelector('main');
const workspaceActions = document.querySelector('#workspace-actions');
const workspaceTab = document.querySelector('#workspace-tab');
const [settings, session, profiles] = await Promise.all([
  chrome.storage.local.get(['theme', 'defaultProvider', 'providerOrder']),
  chrome.storage.session.get([routeKey, serviceKey]),
  listChats().catch(() => []),
]);
let services = [...providers, ...profiles];
let providerOrder = settings.providerOrder;
const deepseek = providers[0];
let service = [session[serviceKey], settings.defaultProvider]
  .find((value) => services.some(({ id }) => id === value)) ?? deepseek.id;
let loaded = false;
let switching = false;

const serviceMenu = mountServiceMenu(
  document.querySelector('#service'),
  document.querySelector('#service-menu'),
  services,
  {
    onSelect: (id) => act(() => selectService(id)),
    onSettings: () => act(() => chrome.runtime.openOptionsPage()),
  },
);
serviceMenu.setOrder(providerOrder);
let profileGeneration = 0;
watchChats(async () => {
  const generation = ++profileGeneration;
  const chats = await listChats().catch(() => null);
  if (!chats || generation !== profileGeneration) return;
  services = [...providers, ...chats];
  serviceMenu.setProviders(services, providerOrder);
  renderService();
});

function showWorkspace(profile) {
  let frame = frames.get(profile.id);
  if (!frame) {
    const actions = document.createElement('div');
    actions.dataset.chatActions = profile.id;
    workspaceActions.append(actions);
    frame = document.createElement('iframe');
    frame.dataset.chatProfile = profile.id;
    frame.src = workspaceUrl(profile.id);
    frames.set(profile.id, frame);
    chatContainer.append(frame);
  }
  frame.title = profile.name;
  frame.hidden = false;
  workspaceTab.title = `在标签页打开${profile.name}`;
  workspaceTab.setAttribute('aria-label', workspaceTab.title);
}

function renderService() {
  const provider = providers.find(({ id }) => id === service);
  const deepseekSelected = service === deepseek.id;
  const profile = isChatId(service) && services.find(({ id }) => id === service);
  const inWorkspace = Boolean(profile);
  serviceMenu.select(service);
  chat.hidden = inWorkspace || !deepseekSelected;
  providerChat.hidden = inWorkspace || deepseekSelected;
  openWebChat.hidden = providerChat.hidden;
  for (const [id, frame] of frames) frame.hidden = id !== service;
  workspaceTab.hidden = !inWorkspace;
  if (profile) showWorkspace(profile);
  for (const actions of workspaceActions.children) actions.hidden = actions.dataset.chatActions !== service;
  if (!providerChat.hidden) {
    if (!providerChat.getAttribute('src')) providerChat.src = provider.home;
    openWebChat.title = `在官网打开${providerName(provider)}`;
    openWebChat.setAttribute('aria-label', openWebChat.title);
  }
  for (const id of ['pick', 'page', 'login']) {
    document.getElementById(id).hidden = chat.hidden;
  }
}

async function loadDeepSeek() {
  if (loaded) return;
  await request('prepare');
  const saved = await chrome.storage.session.get(routeKey);
  chat.src = restorableUrl(deepseek, saved[routeKey]) ?? deepseek.home;
  loaded = true;
}

async function openWorkspace(configure = false) {
  if (chrome.runtime.getManifest().version !== extensionVersion) {
    await chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
    return;
  }
  try {
    await request('open-workspace', { chat: service, configure });
  } catch (error) {
    if (error.message !== '未知操作') throw error;
    notify('请重新加载 DSQuick 扩展后再试。');
  }
}

async function selectService(id) {
  if (switching || id === service || !services.some((entry) => entry.id === id)) return;
  switching = true;
  try {
    if (id === deepseek.id) await loadDeepSeek();
    cancelSelection();
    await chrome.storage.session.set({ [serviceKey]: id });
    service = id;
    renderService();
  } finally {
    switching = false;
  }
}

openWebChat.onclick = () => act(() => request('open-provider', { service }));
workspaceTab.onclick = () => act(() => openWorkspace());
window.addEventListener('message', (event) => {
  if (event.source === frames.get(service)?.contentWindow && event.origin === location.origin &&
      event.data?.type === 'dsquick-workspace-configure') act(() => openWorkspace(true));
});
renderService();
const labels = THEME_LABELS;
theme = normalizeTheme(settings.theme);
const themeButton = document.querySelector('#theme');
const themeMenu = document.querySelector('#theme-menu');
const themeOptions = [...themeMenu.querySelectorAll('button')];
function applyTheme() {
  applyAppearance(theme);
  configureGlass();
  themeButton.title = `外观：${labels[theme]}`;
  themeButton.setAttribute('aria-label', themeButton.title);
  for (const option of themeOptions) {
    option.setAttribute(
      'aria-checked',
      String(option.dataset.themeChoice === theme),
    );
  }
}
function closeTheme(restoreFocus = false) {
  themeMenu.hidden = true;
  themeButton.setAttribute('aria-expanded', 'false');
  if (restoreFocus) themeButton.focus();
}
function openTheme() {
  themeMenu.hidden = false;
  themeButton.setAttribute('aria-expanded', 'true');
  themeOptions.find((option) => option.dataset.themeChoice === theme).focus();
}
applyTheme();
themeButton.onclick = () => (themeMenu.hidden ? openTheme() : closeTheme(true));
themeButton.addEventListener('keydown', (event) => {
  if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
    event.preventDefault();
    openTheme();
  }
});
for (const option of themeOptions) {
  option.onclick = () =>
    act(async () => {
      const previous = theme;
      theme = option.dataset.themeChoice;
      applyTheme();
      closeTheme(true);
      try {
        await saveAppearance(theme);
      } catch (error) {
        theme = previous;
        applyTheme();
        throw error;
      }
    });
}
themeMenu.addEventListener('keydown', (event) => {
  const index = themeOptions.indexOf(document.activeElement);
  if (event.key === 'Escape') {
    event.preventDefault();
    closeTheme(true);
  }
  if (event.key === 'Tab') closeTheme();
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? 2
          : (index + (event.key === 'ArrowDown' ? 1 : 2)) % 3;
    themeOptions[next].focus();
  }
});
document.addEventListener('pointerdown', (event) => {
  if (!themeMenu.contains(event.target) && !themeButton.contains(event.target))
    closeTheme();
});
window.addEventListener('blur', () => closeTheme());
document.querySelector('#login').onclick = () =>
  chrome.tabs.create({ url: 'https://chat.deepseek.com/' });
document.querySelector('#pick').onclick = () => capture('pick');
document.querySelector('#page').onclick = () => capture('page');
async function capture(type) {
  await act(async () => {
    if (busy) throw new Error('请等待当前附件处理完成');
    if (pending.length) {
      await deliver();
      return;
    }
    await request('source');
    requesting = true;
    selecting = type === 'pick';
    const result = await request(type);
    if (result.payload) {
      requesting = false;
      selecting = false;
      const id = crypto.randomUUID();
      pending.push({
        id,
        files: [
          { name: `${id}.txt`, type: 'text/plain', text: result.payload.text },
        ],
      });
      await deliver();
    }
  });
}
document.querySelector('#pin').hidden = true;
document.querySelector('#close').hidden = !floating;
document.querySelector('#close').onclick = () =>
  act(() => request('hide-floating'));
function cancelSelection() {
  if (!selecting) return;
  selecting = false;
  requesting = false;
  act(() => request('cancel-pick'));
}
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !themeMenu.hidden) return;
  cancelSelection();
});
window.addEventListener('message', (event) => {
  if (
    event.origin === 'https://chat.deepseek.com' &&
    event.source === chat.contentWindow &&
    event.data?.type === 'dsquick-escape'
  )
    cancelSelection();
});
let pointer;
const toolbar = document.querySelector('#toolbar');
toolbar.addEventListener('dblclick', (event) => {
  if (!floating || event.target.closest('button,a,input,select,img')) return;
  event.preventDefault();
  pointer = undefined;
  act(() => request('reset-floating'));
});
toolbar.addEventListener('pointerdown', (event) => {
  if (!floating || event.target.closest('button')) return;
  pointer = { x: event.screenX, y: event.screenY };
  toolbar.setPointerCapture(event.pointerId);
});
toolbar.addEventListener('pointermove', (event) => {
  if (!pointer) return;
  request('move-floating', {
    dx: event.screenX - pointer.x,
    dy: event.screenY - pointer.y,
  }).catch(() => {});
  pointer = { x: event.screenX, y: event.screenY };
});
for (const type of ['pointerup', 'lostpointercapture'])
  toolbar.addEventListener(type, () => {
    pointer = undefined;
  });
async function deliver() {
  if (!ready || busy || !pending.length) return;
  busy = true;
  const item = pending[0];
  chat.contentWindow.postMessage(
    { type: 'dsquick-upload', id: item.id, files: item.files },
    'https://chat.deepseek.com',
  );
  item.timeout = setTimeout(() => {
    busy = false;
    notify('官网尚未接受附件，请打开附件控件后再点整页或选择');
  }, 8000);
}
window.addEventListener('message', (event) => {
  if (
    event.origin !== 'https://chat.deepseek.com' ||
    event.source !== chat.contentWindow
  )
    return;
  if (['dsquick-ready', 'dsquick-location'].includes(event.data?.type)) {
    const href = restorableUrl(deepseek, event.data.href);
    if (href) chrome.storage.session.set({ [routeKey]: href }).catch(() => {});
  }
  if (
    event.data?.type === 'dsquick-glass-ready' &&
    ['light', 'dark'].includes(event.data.scheme)
  )
    chat.style.colorScheme = event.data.scheme;
  if (event.data?.type === 'dsquick-ready') {
    configureGlass();
    ready = true;
    deliver();
  }
  if (
    event.data?.type === 'dsquick-result' &&
    event.data.id === pending[0]?.id
  ) {
    clearTimeout(pending[0].timeout);
    busy = false;
    if (event.data.ok) {
      pending.shift();
      deliver();
    } else {
      notify((event.data.error || '附件添加失败') + '；点击采集按钮重试');
    }
  }
});
chrome.runtime.onMessage.addListener((message, sender) => {
  if (
    sender.id === chrome.runtime.id &&
    sender.url === chrome.runtime.getURL('worker.js') &&
    message.type === 'command-error' &&
    message.tabId === sourceTab
  ) {
    notify('无法执行快捷键，请在网页中重试');
    return;
  }
  if (
    sender.id === chrome.runtime.id &&
    sender.url === chrome.runtime.getURL('controls.html') &&
    message.tabId === sourceTab
  ) {
    if (message.type === 'panel-capture') capture(message.action);
    if (message.type === 'panel-cancel') cancelSelection();
    return;
  }
  if (
    !requesting ||
    sender.id !== chrome.runtime.id ||
    sender.tab?.id !== sourceTab ||
    sender.frameId !== 0 ||
    !['capture', 'capture-cancelled'].includes(message.type)
  )
    return;
  requesting = false;
  selecting = false;
  if (message.type === 'capture-cancelled') return;
  act(async () => {
    if (
      !message.payload ||
      typeof message.payload.text !== 'string' ||
      message.payload.text.length > 220000
    )
      throw new Error('网页内容无效或过大');
    const id = crypto.randomUUID();
    if (!message.imageRect) await request('restore');
    const files = [
      { name: `${id}.txt`, type: 'text/plain', text: message.payload.text },
    ];
    if (message.imageRect) {
      const r = message.imageRect;
      let image;
      try {
        ({ image } = await request('screenshot'));
      } finally {
        await request('restore');
      }
      const bitmap = await createImageBitmap(await (await fetch(image)).blob());
      const scale = bitmap.width / r.viewportWidth;
      const x = Math.max(0, r.x),
        y = Math.max(0, r.y);
      const width = Math.min(r.width + Math.min(r.x, 0), r.viewportWidth - x);
      const height = Math.min(
        r.height + Math.min(r.y, 0),
        r.viewportHeight - y,
      );
      if (width <= 0 || height <= 0) throw new Error('图片不在可见区域');
      const canvas = document.createElement('canvas');
      canvas.width = width * scale;
      canvas.height = height * scale;
      canvas
        .getContext('2d')
        .drawImage(
          bitmap,
          x * scale,
          y * scale,
          width * scale,
          height * scale,
          0,
          0,
          canvas.width,
          canvas.height,
        );
      bitmap.close();
      files.splice(0, 1, {
        name: `${id}.png`,
        type: 'image/png',
        data: canvas.toDataURL(),
      });
    }
    pending.push({ id, files });
    await deliver();
  });
});
window.addEventListener('pagehide', () => {
  clearTimeout(timer);
  for (const item of pending) clearTimeout(item.timeout);
});

if (service === deepseek.id) await act(loadDeepSeek);

const captureKey = `capture:${sourceTab}`;
async function consumeCapture(task) {
  if (
    !task ||
    task.mode !== (floating ? 'floating' : 'fixed') ||
    !['pick', 'page'].includes(task.action)
  )
    return;
  await chrome.storage.session.remove(captureKey);
  if (service !== deepseek.id) await selectService(deepseek.id);
  await capture(task.action);
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes[serviceKey] && !switching) {
    const id = changes[serviceKey].newValue;
    if (services.some((entry) => entry.id === id) && id !== service) {
      cancelSelection();
      service = id;
      renderService();
      if (id === deepseek.id) act(loadDeepSeek);
    }
  }
  if (area === 'session' && changes[captureKey]?.newValue)
    consumeCapture(changes[captureKey].newValue);
  if (area === 'local' && changes.theme) {
    theme = normalizeTheme(changes.theme.newValue);
    applyTheme();
  }
  if (area === 'local' && changes.providerOrder) {
    providerOrder = changes.providerOrder.newValue;
    serviceMenu.setOrder(providerOrder);
  }
});
consumeCapture((await chrome.storage.session.get(captureKey))[captureKey]);

matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (theme === 'system') applyTheme();
});
