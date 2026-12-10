/**
 * @created 2026-11-10
 * @description 协调按标签页唤起的悬浮与固定模式，保存用户偏好
 * @author yunhungo
 */
import {
  AUTH_KEY,
  classifyAuthValue,
  validAuthValue,
  validVault,
} from './auth-session.js';
import { openFixedPanel } from './panel-opening.js';
import { readPageSelection } from './page-selection.js';
import { createProviderSessions } from './provider-sessions.js';
import { providers } from './provider-catalog.js';
import { restorableUrl } from './provider-routes.js';
import { getChat } from './api-keys.js';
import { chatSettingsUrl, workspaceUrl } from './workspace-service.js';
import { normalizeLayoutConfig, normalizeLayoutPreset } from './window-layout.js';

const providerSessions = createProviderSessions(chrome, providers, restorableUrl);

// Serialize preparation so parallel panels cannot replace one another's rules.
let embedQueue = Promise.resolve();
function prepareEmbed(tabId, remove = false) {
  const operation = embedQueue.then(async () => {
    const current = await chrome.declarativeNetRequest.getSessionRules();
    const tabs = new Set(
      current.find((rule) => rule.id === 3)?.condition.tabIds || [],
    );
    if (Number.isInteger(tabId) && tabId > 0) {
      if (remove) tabs.delete(tabId);
      else tabs.add(tabId);
    }
    const action = {
      type: 'modifyHeaders',
      responseHeaders: [
        { header: 'x-frame-options', operation: 'remove' },
        { header: 'content-security-policy', operation: 'remove' },
      ],
    };
    const condition = {
      regexFilter: '^https://chat\\.deepseek\\.com/',
      requestDomains: ['chat.deepseek.com'],
      resourceTypes: ['sub_frame'],
    };
    const desired = [
      // Initial navigation is initiated by the extension page.
      {
        id: 1,
        priority: 1,
        action,
        condition: { ...condition, initiatorDomains: [chrome.runtime.id] },
      },
      // Side-panel documents may have no browser tab; preserve their own reloads.
      {
        id: 2,
        priority: 1,
        action,
        condition: {
          ...condition,
          initiatorDomains: ['chat.deepseek.com'],
          tabIds: [-1],
        },
      },
    ];
    if (tabs.size)
      desired.push({
        id: 3,
        priority: 1,
        action,
        condition: {
          ...condition,
          initiatorDomains: ['chat.deepseek.com'],
          tabIds: [...tabs].sort((a, b) => a - b),
        },
      });
    const owned = current
      .filter((rule) => [1, 2, 3].includes(rule.id))
      .sort((a, b) => a.id - b.id);
    const signature = (rules) =>
      JSON.stringify(rules, (_key, value) =>
        value && typeof value === 'object' && !Array.isArray(value)
          ? Object.fromEntries(
              Object.entries(value).sort(([a], [b]) => a.localeCompare(b)),
            )
          : value,
      );
    if (signature(owned) === signature(desired)) return;
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: owned.map((rule) => rule.id),
      addRules: desired,
    });
  });
  embedQueue = operation.catch(() => {});
  return operation;
}
async function compareLoginScopes(reports) {
  const endpoints = [
    ...new Map(reports.map((item) => [item.tabId, item])).values(),
  ];
  if (endpoints.length < 2) return { status: 'need-two-panels' };
  const key = `__dsquick_challenge_${crypto.randomUUID()}`;
  const value = crypto.randomUUID();
  const call = (target, operation) =>
    chrome.tabs.sendMessage(
      target.tabId,
      { type: 'login-scope-challenge', operation, key, value },
      { frameId: target.frameId },
    );
  const first = endpoints[endpoints.length - 2];
  const second = endpoints[endpoints.length - 1];
  try {
    const write = await call(first, 'write');
    if (!write?.ok || !write.matched) return { status: 'write-unavailable' };
    const read = await call(second, 'read');
    if (!read?.ok) return { status: 'read-unavailable' };
    return { status: 'complete', sharedLocalStorage: read.matched === true };
  } catch {
    return { status: 'panel-changed-reopen-both' };
  } finally {
    await call(first, 'remove').catch(() => {});
  }
}
// A serialized queue prevents two newly logged-in panels from replacing each other.
let authQueue = Promise.resolve();
function authOperation(message, sender) {
  const operation = authQueue.then(async () => {
    if (
      sender.id !== chrome.runtime.id ||
      !sender.tab?.id ||
      !sender.url?.startsWith('https://chat.deepseek.com/')
    ) {
      throw new Error('无效的登录共享来源');
    }
    const saved = await chrome.storage.session.get([
      'deepseekAuthVault',
      'deepseekAuthClients',
    ]);
    const vault = validVault(saved.deepseekAuthVault)
      ? saved.deepseekAuthVault
      : null;
    const clients = Array.isArray(saved.deepseekAuthClients)
      ? saved.deepseekAuthClients
      : [];
    const endpoint = { tabId: sender.tab.id, frameId: sender.frameId || 0 };
    const others = clients.filter(
      (item) =>
        item.tabId !== endpoint.tabId || item.frameId !== endpoint.frameId,
    );
    if (message.type === 'auth-client-status') {
      const statuses = [
        'inactive',
        'unavailable',
        'signed-out',
        'connected',
        'existing-login-preserved',
        'no-shared-login',
        'active-page-preserved',
        'login-not-accepted',
        'seeded',
        'storage-unavailable',
      ];
      if (!statuses.includes(message.status))
        throw new Error('无效的登录共享状态');
      await chrome.storage.session.set({
        deepseekAuthClients: [
          ...others,
          { ...endpoint, status: message.status },
        ].slice(-32),
      });
      return {};
    }
    await chrome.storage.session.set({
      deepseekAuthClients: [...others, endpoint].slice(-32),
    });
    if (message.type === 'auth-forget') {
      if (vault && message.revision === vault.revision)
        await chrome.storage.session.remove('deepseekAuthVault');
      return {};
    }
    if (message.type !== 'auth-connect') throw new Error('未知登录操作');
    if (validAuthValue(message.value)) {
      if (
        vault &&
        (vault.value === message.value || message.revision !== vault.revision)
      ) {
        return {
          status: vault.value === message.value ? 'existing' : 'conflict',
          revision: vault.value === message.value ? vault.revision : undefined,
        };
      }
      const next = {
        key: AUTH_KEY,
        value: message.value,
        revision: crypto.randomUUID(),
      };
      await chrome.storage.session.set({ deepseekAuthVault: next });
      for (const client of others) {
        chrome.tabs
          .sendMessage(
            client.tabId,
            { type: 'auth-available' },
            { frameId: client.frameId },
          )
          .catch(() => {});
      }
      return { status: 'published', revision: next.revision };
    }
    if (classifyAuthValue(message.value) !== 'empty')
      return { status: 'unsupported-existing-login' };
    return vault ? { status: 'seed', ...vault } : { status: 'empty' };
  });
  authQueue = operation.catch(() => {});
  return operation;
}
let preferredMode = 'floating';
chrome.storage.local.get('mode').then((settings) => {
  preferredMode = settings.mode === 'fixed' ? 'fixed' : 'floating';
});
chrome.storage.onChanged.addListener((changes) => {
  if (changes.mode)
    preferredMode = changes.mode.newValue === 'fixed' ? 'fixed' : 'floating';
});
chrome.runtime.onInstalled.addListener(() =>
  chrome.sidePanel.setOptions({ enabled: false }),
);
async function activate(
  tab,
  mode = preferredMode,
  toggle = false,
  panelOpened = false,
) {
  if (!tab?.id || !/^https?:/.test(tab.url || ''))
    throw new Error('请先打开网页');
  if (mode === 'fixed') {
    await Promise.all([
      panelOpened ? Promise.resolve() : openFixedPanel(chrome, tab.id),
      prepareEmbed(tab.id),
    ]);
    await chrome.tabs
      .sendMessage(tab.id, { type: 'hide-floating' })
      .catch(() => {});
    return;
  }
  await prepareEmbed(tab.id);
  if (chrome.sidePanel.close)
    await chrome.sidePanel.close({ tabId: tab.id }).catch(() => {});
  await chrome.sidePanel.setOptions({ tabId: tab.id, enabled: false });
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ['source.js'],
  });
  await chrome.tabs.sendMessage(tab.id, {
    type: 'show-floating',
    tabId: tab.id,
    toggle,
  });
}
async function openCapture(
  tab,
  action,
  mode = preferredMode,
  panelOpened = false,
) {
  if (!tab?.id || !/^https?:/.test(tab.url || ''))
    throw new Error('请先打开网页');
  const key = `capture:${tab.id}`;
  const task = { action, mode, id: crypto.randomUUID() };
  // Start opening synchronously so Chrome retains the shortcut's user gesture.
  // New panels read the task on startup; existing panels observe its update.
  const opening = activate(tab, mode, false, panelOpened);
  try {
    await Promise.all([opening, chrome.storage.session.set({ [key]: task })]);
  } catch (error) {
    const saved = await chrome.storage.session.get(key);
    if (saved[key]?.id === task.id) await chrome.storage.session.remove(key);
    throw error;
  }
}
// Keep early key presses until the panel has mounted. Only its owning tab and mode can claim them.
const pendingPickers = new Map();
async function openServicePicker(tab) {
  const started = Date.now();
  let mode = preferredMode;
  // Only independently opened provider tabs have a recorded owner.
  const managedSite = providers.some((provider) => provider.id !== 'deepseek' && restorableUrl(provider, tab.url));
  const source = managedSite ? await providerSessions.sourceFor(tab.id) : tab.id;
  const owner = source === tab.id ? tab : await chrome.tabs.get(source);
  if (source !== tab.id) {
    await chrome.tabs.update(source, { active: true });
    await chrome.windows.update(owner.windowId, { focused: true });
  }
  const opening = activate(owner, mode).catch(async (error) => {
    if (mode !== 'fixed') throw error;
    // A delayed command from a linked provider tab can outlive Chrome's opening gesture.
    const existing = await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'],
      documentUrls: [chrome.runtime.getURL(`panel.html?source=${source}`)] });
    if (existing.length) return;
    mode = 'floating';
    await activate(owner, mode);
  });
  const [commands] = await Promise.all([chrome.commands.getAll(), opening]);
  const key = `${source}:${mode}`;
  const shortcut = commands.find(({ name }) => name === 'cycle-provider')?.shortcut ?? '';
  const held = [];
  if (/ctrl|⌃/i.test(shortcut)) held.push('Control');
  if (/alt|option|⌥/i.test(shortcut)) held.push('Alt');
  if (/command|cmd|search|⌘/i.test(shortcut)) held.push('Meta');
  if (/shift|⇧/i.test(shortcut)) held.push('Shift');
  const previous = pendingPickers.get(key);
  const steps = previous && previous.expires > Date.now() ? previous.steps + 1 : 1;
  pendingPickers.set(key, { held, steps, started, expires: Date.now() + 5000 });
  // Existing panels consume now. A cold panel also checks once after installing its listener.
  await chrome.runtime.sendMessage({ type: 'panel-picker-ready', tabId: source, mode }).catch(() => {});
}
chrome.commands.onCommand.addListener(async (command, eventTab) => {
  if (!['toggle', 'capture-selection', 'capture-page', 'cycle-provider'].includes(command))
    return;
  const tab =
    eventTab ||
    (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  try {
    if (command === 'cycle-provider') {
      await openServicePicker(tab);
    } else if (command === 'toggle') await activate(tab, preferredMode, true);
    else
      await openCapture(tab, command === 'capture-selection' ? 'pick' : 'page');
  } catch {
    chrome.runtime
      .sendMessage({ type: 'command-error', tabId: tab?.id })
      .catch(() => {});
  }
});
const trustedPanel = (sender) =>
  sender.id === chrome.runtime.id &&
  sender.url?.split('?')[0] === chrome.runtime.getURL('panel.html');

async function ownsFloatingPanel(sender, tabId) {
  if (!trustedPanel(sender) || !new URL(sender.url).searchParams.has('floating') ||
      !Number.isInteger(tabId) || tabId <= 0 ||
      (sender.tab?.id !== undefined && sender.tab.id !== tabId) || sender.frameId === 0) return false;
  if (sender.tab?.id === tabId && Number.isInteger(sender.frameId) && sender.frameId > 0) return true;
  // When MessageSender has partial frame metadata, verify ownership by document ID.
  if (!sender.documentId) return false;
  const [context] = await chrome.runtime.getContexts({
    contextTypes: ['TAB'], documentIds: [sender.documentId], documentUrls: [sender.url], tabIds: [tabId],
  });
  return Number.isInteger(context?.frameId) && context.frameId > 0;
}

async function sendFloatingLayout(tabId, command) {
  const send = (message) => chrome.tabs.sendMessage(tabId, message, { frameId: 0 });
  try {
    return await send(command);
  } catch (error) {
    if (!/Receiving end does not exist/.test(error.message)) throw error;
    await chrome.scripting.executeScript({ target: { tabId }, files: ['source.js'] });
    await send({ type: 'show-floating', tabId });
    return send(command);
  }
}
async function saveQuickAnchor(preset) {
  // Serialize with Settings at the extension origin, also for panels embedded in HTTP tabs.
  await navigator.locks.request('windowLayouts', async () => {
    const { windowLayouts } = await chrome.storage.local.get('windowLayouts');
    const config = normalizeLayoutConfig(windowLayouts);
    const entry = config.presets.find(({ id }) => id === preset.id);
    if (!entry?.quickAnchors?.includes(preset.anchor) || entry.anchor === preset.anchor) return;
    entry.anchor = preset.anchor;
    await chrome.storage.local.set({ windowLayouts: config });
  });
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (['capture', 'capture-cancelled'].includes(message?.type)) return;
  const run = async () => {
    if (
      ['auth-connect', 'auth-forget', 'auth-client-status'].includes(
        message?.type,
      )
    )
      return authOperation(message, sender);
    if (['login-probe-start', 'login-probe-result'].includes(message?.type)) {
      if (
        sender.id !== chrome.runtime.id ||
        !sender.url?.startsWith('https://chat.deepseek.com/') ||
        !sender.tab?.id ||
        !sender.frameId
      ) {
        throw new Error('无效的登录诊断来源');
      }
      const saved = await chrome.storage.session.get([
        'loginProbeKey',
        'loginProbeReports',
      ]);
      if (message.type === 'login-probe-start') {
        const key =
          saved.loginProbeKey || `__dsquick_probe_${crypto.randomUUID()}`;
        if (!saved.loginProbeKey)
          await chrome.storage.session.set({ loginProbeKey: key });
        return { key };
      }
      const result = message.result;
      if (
        !result ||
        typeof result.local?.available !== 'boolean' ||
        typeof result.local.sharedMarkerSeen !== 'boolean' ||
        !['unknown', 'granted', 'not-granted', 'unavailable'].includes(
          result.cookieAccess,
        )
      )
        throw new Error('无效的诊断结果');
      const reports = Array.isArray(saved.loginProbeReports)
        ? saved.loginProbeReports
        : [];
      const report = {
        tabId: sender.tab.id,
        frameId: sender.frameId,
        localAvailable: result.local.available,
        sharedMarkerSeen: result.local.sharedMarkerSeen,
        cookieAccess: result.cookieAccess,
      };
      const filtered = reports.filter((item) => item.tabId !== report.tabId);
      await chrome.storage.session.set({
        loginProbeReports: [...filtered, report].slice(-16),
      });
      return {};
    }

    const controls =
      sender.id === chrome.runtime.id &&
      sender.url?.split('?')[0] === chrome.runtime.getURL('controls.html');
    if (!trustedPanel(sender) && !controls) throw new Error('无效的面板请求');
    if (message.type === 'login-probe-status' && controls) {
      const { loginProbeReports = [], deepseekAuthClients = [] } =
        await chrome.storage.session.get([
          'loginProbeReports',
          'deepseekAuthClients',
        ]);
      return {
        reports: loginProbeReports,
        comparison: await compareLoginScopes(loginProbeReports),
        auth: deepseekAuthClients,
      };
    }
    if (message.type === 'prepare') {
      const source = Number(new URL(sender.url).searchParams.get('source'));
      if (!Number.isInteger(source) || source <= 0)
        throw new Error('无效的面板来源');
      await prepareEmbed(source);
      return {};
    }
    const tabId = controls
      ? message.tabId
      : Number(new URL(sender.url).searchParams.get('source'));
    if (message.type === 'take-picker' && trustedPanel(sender)) {
      const floating = new URL(sender.url).searchParams.has('floating');
      const key = `${tabId}:${floating ? 'floating' : 'fixed'}`;
      const pending = pendingPickers.get(key);
      pendingPickers.delete(key);
      return { picker: pending?.expires > Date.now() ? pending : null };
    }
    if (['apply-floating-layout', 'floating-layout-state', 'restore-floating-layout', 'reset-floating'].includes(message.type)) {
      if (!await ownsFloatingPanel(sender, tabId))
        throw new Error('无效的悬浮面板来源');
      const command = { type: message.type };
      if (message.type === 'apply-floating-layout') {
        const preset = normalizeLayoutPreset(message.preset);
        if (!preset) throw new Error('无效的窗口布局');
        command.preset = preset;
      }
      const result = await sendFloatingLayout(tabId, command);
      if (!result) throw new Error('找不到悬浮窗，请重新打开');
      if (result.ok !== false && command.preset?.quickAnchors?.includes(command.preset.anchor))
        await saveQuickAnchor(command.preset);
      return result;
    }
    if (message.type === 'open-workspace') {
      const source = Number.isInteger(tabId) && tabId > 0
        ? await chrome.tabs.get(tabId).catch(() => null)
        : null;
      const profile = trustedPanel(sender) ? await getChat(message.chat) : null;
      if (!profile) throw new Error('找不到聊天入口。');
      const path = message.configure === true ? chatSettingsUrl(profile.id) : workspaceUrl(profile.id);
      await chrome.tabs.create({
        url: chrome.runtime.getURL(path),
        ...(/^https?:/.test(source?.url ?? '') ? { openerTabId: tabId, windowId: source.windowId } : {}),
      });
      return {};
    }
    if (!Number.isInteger(tabId) || tabId <= 0)
      throw new Error('请在目标网页点击 DSQuick 图标');
    const tab = await chrome.tabs.get(tabId);
    if (message.type === 'open-provider' && !controls) {
      await providerSessions.open(tabId, message.service);
      return {};
    }
    if (message.type === 'capture-request' && controls) {
      if (!['pick', 'page'].includes(message.action))
        throw new Error('无效的采集操作');
      await openCapture(
        tab,
        message.action,
        message.mode === 'fixed' ? 'fixed' : 'floating',
        message.panelOpened === true,
      );
      return {};
    }
    if (message.type === 'show') {
      await activate(
        tab,
        message.mode === 'fixed' ? 'fixed' : 'floating',
        false,
        controls && message.panelOpened === true,
      );
      return {};
    }
    if (['pick', 'page'].includes(message.type) && trustedPanel(sender)) {
      const results = await chrome.scripting.executeScript({
        target: { tabId },
        func: readPageSelection,
      });
      const text = results?.[0]?.result;
      if (typeof text === 'string' && text.trim()) {
        if (text.length > 180000) throw new Error('选中文字过多，请缩小范围');
        return { payload: { text, images: [], truncated: false } };
      }
    }
    if (message.type === 'screenshot') {
      const [active] = await chrome.tabs.query({
        active: true,
        windowId: tab.windowId,
      });
      if (active?.id !== tabId) throw new Error('网页已切换，请重新选择图片');
      return {
        image: await chrome.tabs.captureVisibleTab(tab.windowId, {
          format: 'png',
        }),
      };
    }
    if (
      ![
        'pick',
        'page',
        'cancel-pick',
        'hide-floating',
        'restore',
        'frame-scheme',
      ].includes(message.type)
    )
      throw new Error('未知操作');
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['source.js'],
    });
    if (message.type === 'pick')
      await chrome.windows.update(tab.windowId, { focused: true });
    return await chrome.tabs.sendMessage(tabId, message);
  };
  run().then(
    (value) => reply({ ok: true, ...value }),
    (error) => reply({ ok: false, error: error.message }),
  );
  return true;
});

// Source-tab metadata has the same lifetime as its browser tab.
chrome.tabs.onRemoved.addListener((tabId) => {
  pendingPickers.delete(`${tabId}:floating`);
  pendingPickers.delete(`${tabId}:fixed`);
  prepareEmbed(tabId, true).catch(() => {});
  chrome.storage.session.remove(`route:${tabId}`).catch(() => {});
});
