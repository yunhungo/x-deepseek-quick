/**
 * @created 2026-11-10
 * @description 面板工具栏、窗口布局、主题与经用户触发的附件传递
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
import { mountServiceMenu, mountServicePicker } from './provider-ui.js';
import { providerName, restorableUrl } from './provider-routes.js';
import { selectionKey } from './provider-sessions.js';
import { workspaceUrl, isChatId } from './workspace-service.js';
import { listChats, watchChats } from './api-keys.js';
import { mountLayoutPopover } from './layout-ui.js';

const floating = new URLSearchParams(location.search).has('floating');
document.documentElement.dataset.mode = floating ? 'floating' : 'fixed';
let selecting = false;
const chat = document.querySelector('#chat');
const chatStatus = document.querySelector('#chat-status span');
let theme = 'system';
function configureGlass() {
  if (!chat.getAttribute('src')) return;
  chat.contentWindow.postMessage(
    {
      type: 'dsquick-configure',
      destination: chat.src,
      scheme: resolveScheme(
        theme,
        matchMedia('(prefers-color-scheme: dark)').matches,
      ),
    },
    'https://chat.deepseek.com',
  );
}
chat.addEventListener('load', configureGlass);
let timer;
let requesting = null;
let authTimer;
const sourceTab = Number(new URLSearchParams(location.search).get('source'));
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
  if (!result?.ok) {
    if (result?.error === '未知操作' &&
        ['apply-floating-layout', 'floating-layout-state', 'restore-floating-layout', 'reset-floating'].includes(type))
      throw new Error('请先在扩展页重新加载 DSQuick 后再试');
    throw new Error(result?.error || '操作失败');
  }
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
const serviceKey = selectionKey(sourceTab);
const providerChat = document.querySelector('#provider-chat');
const webChats = new Map(providers.map((provider) => [provider.id, {
  frame: provider.id === 'deepseek' ? chat : providerChat,
  origin: new URL(provider.home).origin,
  ready: false,
  pending: null,
}]));
const openWebChat = document.querySelector('#open-web-chat');
const frames = new Map();
const chatContainer = document.querySelector('main');
const workspaceActions = document.querySelector('#workspace-actions');
const workspaceTab = document.querySelector('#workspace-tab');
const [settings, session, profiles] = await Promise.all([
  chrome.storage.local.get(['theme', 'defaultProvider', 'providerOrder', ...(floating ? ['windowLayouts'] : [])]),
  chrome.storage.session.get([routeKey, serviceKey]),
  listChats().catch(() => []),
]);
let services = [...providers, ...profiles];
let providerOrder = settings.providerOrder;
const deepseek = providers[0];
const savedService = session[serviceKey];
let service = [savedService?.current ?? savedService, settings.defaultProvider]
  .find((value) => services.some(({ id }) => id === value)) ?? deepseek.id;
let previousService = savedService?.current === service ? savedService.previous : undefined;
let loaded = false;
let switching = false;

const layoutButton = document.querySelector('#layout');
const layoutMenu = document.querySelector('#layout-menu');
let layoutGeneration = 0;
function closeLayout(restoreFocus = false) {
  if (layoutMenu.hidden) return;
  layoutGeneration++;
  layoutMenu.hidden = true;
  layoutButton.setAttribute('aria-expanded', 'false');
  if (restoreFocus) layoutButton.focus();
}

const serviceMenu = mountServiceMenu(
  document.querySelector('#service'),
  document.querySelector('#service-menu'),
  services,
  {
    onSelect: (id) => act(() => selectService(id)),
    onSettings: () => act(() => chrome.runtime.openOptionsPage()),
    onOpen: closeLayout,
  },
);
serviceMenu.setOrder(providerOrder);
const pickerDialog = document.querySelector('#panel-picker');
let heldPickerKeys = [];
let pickerGeneration = 0;
const releasedInPanel = new Map();
const panelPicker = mountServicePicker(pickerDialog, services, {
  onConfirm: async (id) => {
    await selectService(id);
    pickerDialog.close();
  },
  onClose: () => pickerDialog.close(),
});
panelPicker.setOrder(providerOrder);
pickerDialog.addEventListener('click', (event) => {
  if (event.target !== pickerDialog) return;
  const rect = pickerDialog.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right ||
      event.clientY < rect.top || event.clientY > rect.bottom) pickerDialog.close();
});
window.addEventListener('keyup', (event) => {
  if (event.isTrusted && ['Control', 'Meta', 'Alt', 'Shift'].includes(event.key)) {
    releasedInPanel.set(event.key, Date.now());
  }
  if (!pickerDialog.open || !heldPickerKeys.includes(event.key)) return;
  heldPickerKeys = [];
  void panelPicker.confirm();
}, true);
async function consumePicker() {
  const { picker } = await request('take-picker');
  if (!picker) return;
  const generation = ++pickerGeneration;
  heldPickerKeys = picker.held;
  if (pickerDialog.open) {
    for (let i = 0; i < picker.steps; i++) panelPicker.advance();
  } else {
    pickerDialog.showModal();
    if (previousService !== service && services.some(({ id }) => id === previousService)) {
      panelPicker.begin(previousService, picker.steps - 1);
    } else {
      panelPicker.begin(service, picker.steps);
    }
  }
  const pageKeys = await chrome.tabs.sendMessage(sourceTab, {
    type: 'picker-modifiers', held: picker.held, started: picker.started,
  }, { frameId: 0 }).catch(() => null);
  if (generation === pickerGeneration && pickerDialog.open && heldPickerKeys.length &&
      (pageKeys?.released || heldPickerKeys.some((key) => releasedInPanel.get(key) >= picker.started))) {
    heldPickerKeys = [];
    void panelPicker.confirm();
  }
}
chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.id === chrome.runtime.id && message.type === 'panel-picker-ready' &&
      message.tabId === sourceTab && message.mode === (floating ? 'floating' : 'fixed')) void act(consumePicker);
});
void act(consumePicker);
let profileGeneration = 0;
watchChats(async () => {
  const generation = ++profileGeneration;
  const chats = await listChats().catch(() => null);
  if (!chats || generation !== profileGeneration) return;
  services = [...providers, ...chats];
  serviceMenu.setProviders(services, providerOrder);
  panelPicker.setProviders(services, providerOrder);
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
  document.getElementById('login').hidden = !deepseekSelected;
}

async function loadDeepSeek() {
  if (loaded) return;
  const [, saved] = await Promise.all([request('prepare'), chrome.storage.session.get(routeKey)]);
  if (loaded) return;
  authTimer = setTimeout(() => {
    chat.dataset.slow = '';
    updateChatStatus();
  }, 8000);
  chat.src = restorableUrl(deepseek, saved[routeKey]) ?? deepseek.home;
  loaded = true;
}

function updateChatStatus() {
  const loading = chat.hasAttribute('data-slow') ? 'DeepSeek 加载较慢，请稍候' : '正在加载 DeepSeek…';
  chatStatus.textContent = webChats.get(deepseek.id).pending ? `网页已抓取，${loading}` : loading;
}

function revealDeepSeek() {
  clearTimeout(authTimer);
  delete chat.dataset.slow;
  chat.removeAttribute('aria-busy');
  sendPending(webChats.get(deepseek.id));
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
    await chrome.storage.session.set({ [serviceKey]: { current: id, previous: service } });
    previousService = service;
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
  closeLayout();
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
let applyingLayout = false;
async function applyFloatingLayout(type, extra) {
  if (applyingLayout) return;
  applyingLayout = true;
  try {
    await act(async () => {
      await request(type, extra);
      closeLayout(true);
    });
  } finally {
    applyingLayout = false;
  }
}
const layoutPopover = floating ? mountLayoutPopover(layoutMenu, {
  config: settings.windowLayouts,
  onClose: () => closeLayout(true),
  onManage: () => {
    closeLayout(true);
    void act(() => chrome.tabs.create({ url: chrome.runtime.getURL('settings.html#layout-settings') }));
  },
  onRestore: () => void applyFloatingLayout('restore-floating-layout'),
  onApply: (preset) => void applyFloatingLayout('apply-floating-layout', { preset }),
}) : null;

if (layoutPopover) {
  layoutButton.hidden = false;
  layoutButton.onclick = () => {
    if (!layoutMenu.hidden) {
      closeLayout(true);
      return;
    }
    closeTheme();
    serviceMenu.close();
    const generation = ++layoutGeneration;
    layoutPopover.setState({});
    layoutMenu.hidden = false;
    layoutButton.setAttribute('aria-expanded', 'true');
    layoutPopover.focus();
    void act(async () => {
      const state = await request('floating-layout-state');
      if (generation === layoutGeneration) layoutPopover.setState(state);
    });
  };
  document.addEventListener('pointerdown', (event) => {
    if (!layoutMenu.contains(event.target) && !layoutButton.contains(event.target)) closeLayout();
  });
  window.addEventListener('blur', () => closeLayout());
}
document.querySelector('#login').onclick = () =>
  chrome.tabs.create({ url: 'https://chat.deepseek.com/' });
document.querySelector('#pick').onclick = () => capture('pick');
document.querySelector('#page').onclick = () => capture('page');
async function capture(type) {
  await act(async () => {
    const webChat = webChats.get(service);
    if (requesting || webChat?.pending?.sent) throw new Error('请等待当前附件处理完成');
    if (webChat?.pending) {
      deliver(webChat);
      return;
    }
    const actions = workspaceActions.querySelector(`[data-chat-actions="${CSS.escape(service)}"]`);
    const target = { service, type, actions, attach: actions?.attachCapture };
    requesting = target;
    try {
      if (actions && !target.attach) {
        await new Promise((resolve, reject) => {
          const timeout = setTimeout(() => {
            actions.removeEventListener('composer-ready', ready);
            reject(new Error('聊天尚未就绪，请重新添加附件'));
          }, 8000);
          function ready() { clearTimeout(timeout); resolve(); }
          actions.addEventListener('composer-ready', ready, { once: true });
        });
        target.attach = actions.attachCapture;
      }
      if (requesting !== target || service !== target.service) return;
      selecting = type === 'pick';
      const result = await request(type);
      if (result.payload && requesting === target) {
        requesting = null;
        selecting = false;
        await attachCapture(target, { type: 'text/plain', text: result.payload.text });
      }
    } catch (error) {
      if (requesting === target) { requesting = null; selecting = false; }
      throw error;
    }
  });
}

async function attachCapture(target, file) {
  if (target.service !== service) throw new Error('当前聊天已切换，请重新添加附件');
  const image = file.type === 'image/png';
  if (!image && (typeof file.text !== 'string' || file.text.length > 220000)) throw new Error('网页内容无效或过大');
  const id = crypto.randomUUID();
  const namedFile = { ...file, name: `${id}.${image ? 'png' : 'txt'}` };
  if (isChatId(target.service)) {
    if (!target.attach || target.actions.attachCapture !== target.attach)
      throw new Error('当前会话已切换，请重新添加附件');
    await target.attach(namedFile);
    return;
  }
  const webChat = webChats.get(target.service);
  if (webChat.pending) throw new Error('请等待当前附件处理完成');
  webChat.pending = { id, files: [namedFile] };
  deliver(webChat);
}
if (floating) {
  const pin = document.querySelector('#pin');
  let updating = false;
  async function updatePin(pinned) {
    if (updating) return;
    updating = true;
    try {
      const state = await chrome.tabs.sendMessage(sourceTab, { type: 'floating-pin', pinned }, { frameId: 0 });
      if (typeof state?.pinned !== 'boolean') throw new Error('无法读取悬浮窗状态，请重新打开悬浮窗');
      pin.setAttribute('aria-pressed', String(state.pinned));
      pin.title = state.pinned ? '取消固定悬浮窗' : '固定悬浮窗';
    } finally {
      updating = false;
    }
  }
  pin.hidden = false;
  pin.onclick = () => act(() => updatePin(pin.getAttribute('aria-pressed') !== 'true'));
  void act(() => updatePin());
}
document.querySelector('#close').hidden = !floating;
document.querySelector('#close').onclick = () =>
  act(() => request('hide-floating'));
function cancelSelection() {
  requesting = null;
  if (!selecting) return;
  selecting = false;
  act(() => request('cancel-pick'));
}
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  if (pointer) {
    event.preventDefault();
    finishDrag('cancel');
    return;
  }
  if (!themeMenu.hidden) return;
  if (!layoutMenu.hidden) {
    event.preventDefault();
    closeLayout(true);
    return;
  }
  cancelSelection();
});
let pointer;
const toolbar = document.querySelector('#toolbar');
function sendDrag(phase, data) {
  chrome.tabs.sendMessage(sourceTab, { type: 'floating-drag', phase, ...data }, { frameId: 0 })
    .then((response) => { if (response?.ok === false) notify(response.error); })
    .catch(() => {});
}
function updateDrag(event) {
  const dx = event.screenX - pointer.x;
  const dy = event.screenY - pointer.y;
  if (pointer.delta || Math.hypot(dx, dy) >= 3) pointer.delta = { dx, dy };
}
function finishDrag(phase, event) {
  if (!pointer || (event && event.pointerId !== pointer.id)) return;
  if (phase === 'end') updateDrag(event);
  const { id, raf, delta } = pointer;
  pointer = undefined;
  cancelAnimationFrame(raf);
  sendDrag(phase, delta);
  if (toolbar.hasPointerCapture(id)) toolbar.releasePointerCapture(id);
}
toolbar.addEventListener('dblclick', (event) => {
  if (!floating || event.target.closest('button,a,input,select,img')) return;
  event.preventDefault();
  act(() => request('reset-floating'));
});
toolbar.addEventListener('pointerdown', (event) => {
  if (!floating || pointer || event.button !== 0 || event.target.closest('button,a,input,select,img')) return;
  pointer = { id: event.pointerId, x: event.screenX, y: event.screenY };
  toolbar.setPointerCapture(event.pointerId);
  sendDrag('start', { panelX: event.clientX, panelY: event.clientY });
});
toolbar.addEventListener('pointermove', (event) => {
  if (pointer?.id !== event.pointerId) return;
  updateDrag(event);
  if (!pointer.delta) return;
  pointer.raf ??= requestAnimationFrame(() => {
    pointer.raf = undefined;
    sendDrag('move', pointer.delta);
  });
});
toolbar.addEventListener('pointerup', (event) => finishDrag('end', event));
for (const type of ['pointercancel', 'lostpointercapture'])
  toolbar.addEventListener(type, (event) => finishDrag('cancel', event));
window.addEventListener('pagehide', () => finishDrag('cancel'));
function deliver(webChat) {
  webChat.pending.failed = false;
  sendPending(webChat);
  if (webChat.pending.sent || webChat !== webChats.get(service)) return;
  if (webChat.frame === chat && chat.hasAttribute('aria-busy')) updateChatStatus();
  else notify('网页已抓取，正在等待官网聊天加载');
}
function attachmentFailed(webChat, message) {
  const item = webChat.pending;
  clearTimeout(item.timeout);
  item.sent = false;
  item.failed = true;
  if (webChat === webChats.get(service)) notify(message);
}
function sendPending(webChat) {
  const item = webChat.pending;
  if (!item || item.sent || item.failed || !webChat.ready || webChat.frame.hasAttribute('aria-busy')) return;
  item.sent = true;
  item.timeout = setTimeout(() => {
    attachmentFailed(webChat, '官网尚未确认附件，请点击采集按钮重试');
  }, 8000);
  webChat.frame.contentWindow.postMessage(
    { type: 'dsquick-upload', id: item.id, files: item.files },
    webChat.origin,
  );
}
window.addEventListener('message', (event) => {
  const webChat = [...webChats.values()].find(({ origin, frame }) =>
    event.origin === origin && event.source === frame.contentWindow);
  if (!webChat) return;
  const { type, href, scheme, id, ok, error } = event.data ?? {};
  if (type === 'dsquick-escape' && webChat === webChats.get(service)) cancelSelection();
  if (webChat.frame === chat) {
    if (type === 'dsquick-bootstrap-ready') {
      webChat.ready = false;
      configureGlass();
    }
    if (type === 'dsquick-auth-ready') revealDeepSeek();
    if (!chat.hasAttribute('aria-busy') && ['dsquick-auth-ready', 'dsquick-ready', 'dsquick-location'].includes(type)) {
      const route = restorableUrl(deepseek, href);
      if (route) chrome.storage.session.set({ [routeKey]: route }).catch(() => {});
    }
    if (type === 'dsquick-glass-ready' && ['light', 'dark'].includes(scheme)) chat.style.colorScheme = scheme;
    if (type === 'dsquick-ready') configureGlass();
  }
  if (type === 'dsquick-ready') {
    webChat.ready = true;
    sendPending(webChat);
  }
  const item = webChat.pending;
  if (item && type === 'dsquick-result' && id === item.id) {
    if (ok) {
      clearTimeout(item.timeout);
      webChat.pending = null;
    } else {
      attachmentFailed(webChat, (error || '附件添加失败') + '；点击采集按钮重试');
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
  const target = requesting;
  requesting = null;
  selecting = false;
  if (message.type === 'capture-cancelled') return;
  act(async () => {
    if (
      !message.payload ||
      typeof message.payload.text !== 'string' ||
      message.payload.text.length > 220000
    )
      throw new Error('网页内容无效或过大');
    let file = { type: 'text/plain', text: message.payload.text };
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
      file = { type: 'image/png', data: canvas.toDataURL() };
    }
    await attachCapture(target, file);
  });
});
window.addEventListener('pagehide', () => {
  clearTimeout(timer);
  clearTimeout(authTimer);
  for (const webChat of webChats.values()) clearTimeout(webChat.pending?.timeout);
});

if (service === deepseek.id) void act(loadDeepSeek);

const captureKey = `capture:${sourceTab}`;
async function consumeCapture(task) {
  if (
    !task ||
    task.mode !== (floating ? 'floating' : 'fixed') ||
    !['pick', 'page'].includes(task.action)
  )
    return;
  await chrome.storage.session.remove(captureKey);
  await capture(task.action);
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes[serviceKey] && !switching) {
    const selection = changes[serviceKey].newValue;
    const id = selection?.current ?? selection;
    if (services.some((entry) => entry.id === id)) {
      previousService = selection?.previous;
      if (id !== service) {
        cancelSelection();
        service = id;
        renderService();
        if (id === deepseek.id) act(loadDeepSeek);
      }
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
    panelPicker.setOrder(providerOrder);
  }
  if (area === 'local' && changes.windowLayouts) {
    layoutPopover?.setConfig(changes.windowLayouts.newValue);
  }
});
consumeCapture((await chrome.storage.session.get(captureKey))[captureKey]);

matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (theme === 'system') applyTheme();
});
