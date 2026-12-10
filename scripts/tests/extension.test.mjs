/**
 * @created 2026-11-10
 * @description 验证扩展的消息信任边界、嵌入规则和附件重试幂等性
 * @author yunhungo
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import * as windowLayout from '../../shared/window-layout.js';
const panelOpening = await import('../../extension/panel-opening.js');
const selection = await import('../../extension/page-selection.js');
const authContract = await import('../../extension/auth-session.js');
const { chatSettingsUrl, workspaceUrl } = await import('../../extension/workspace-service.js');
const testChatId = 'workspace:3198104a-7d40-4915-b0a6-08036cb211d8';
const workerSource = (
  await readFile(new URL('../../extension/worker.js', import.meta.url), 'utf8')
)
  .replace(/^import[\s\S]*?from '\.\/auth-session\.js';\s*/m, '')
  .replace(/^import .*panel-opening.js';\s*/m, '')
  .replace(/^import .*page-selection.js';\s*/m, '')
  .replace(/^import .*provider-(?:sessions|catalog|routes).js';\s*/gm, '')
  .replace(/^import .*from '\.\/(?:api-keys|workspace-service|window-layout)\.js';\s*/gm, '');
const uploadSource = await readFile(
  new URL('../../extension/upload.js', import.meta.url),
  'utf8',
);
const panelSource = await readFile(new URL('../../extension/panel.js', import.meta.url), 'utf8');
function worker(selectedText = '', pagePayload, send = () => {}) {
  const handlers = {},
    calls = [];
  const state = { windowsByTab: {} };
  const local = {};
  const rules = new Map();
  const chrome = {
    storage: {
      local: {
        get: async () => local,
        set: async (value) => Object.assign(local, value),
      },
      onChanged: {
        addListener: (fn) => {
          handlers.settings = fn;
        },
      },
      session: {
        get: async () => state,
        set: async (value) => Object.assign(state, value),
        remove: async (key) => {
          delete state[key];
        },
      },
    },
    windows: {
      get: async (id) =>
        id === 3 ? { id, left: 0, top: 0 } : { id, state: 'normal' },
      create: async (options) => {
        calls.push(['window', options]);
        return { id: 22 };
      },
      update: async (...args) => {
        calls.push(['window-update', ...args]);
      },
      remove: async () => {},
    },
    runtime: {
      onInstalled: {
        addListener: (fn) => {
          handlers.install = fn;
        },
      },
      id: 'test-id',
      sendMessage: async (message) => { calls.push(['runtime', message]); },
      getURL: (path) => `chrome-extension://test-id/${path}`,
      getContexts: async (filter) => {
        calls.push(['contexts', filter]);
        return filter.documentIds?.includes('floating-document') && filter.tabIds?.includes(7) ? [{ frameId: 4 }] : [];
      },
      onMessage: {
        addListener: (fn) => {
          handlers.message = fn;
        },
      },
    },
    action: {
      onClicked: {
        addListener: (fn) => {
          handlers.action = fn;
        },
      },
    },
    commands: {
      getAll: async () => [{ name: 'cycle-provider', shortcut: 'Ctrl+M' }],
      onCommand: {
        addListener: (fn) => {
          handlers.command = fn;
        },
      },
    },
    tabs: {
      onRemoved: {
        addListener: (fn) => {
          handlers.remove = fn;
        },
      },
      query: async () => [{ id: 7, windowId: 3 }],
      get: async (id) => ({ id, windowId: 3, url: 'https://example.com/' }),
      sendMessage: async (...args) => {
        calls.push(['send', ...args]);
        send(...args);
        return args[1]?.type === 'page' ? { payload: pagePayload } : {};
      },
      create: async (options) => {
        calls.push(['create', options]);
      },
      captureVisibleTab: async () => 'data:image/png;base64,AAAA',
    },
    scripting: {
      executeScript: async (options) => {
        calls.push(['inject', options]);
        return [{ result: selectedText }];
      },
    },
    sidePanel: {
      setOptions: async (options) => {
        calls.push(['panel-options', options]);
      },
      open: async (options) => {
        calls.push(['open', options]);
      },
    },
    declarativeNetRequest: {
      getSessionRules: async () => [...rules.values()],
      updateSessionRules: async (options) => {
        calls.push(['rules', options]);
        for (const id of options.removeRuleIds) rules.delete(id);
        for (const rule of options.addRules) rules.set(rule.id, rule);
      },
    },
  };
  vm.runInNewContext(workerSource, {
    createProviderSessions: () => ({ sourceFor: async (id) => id }),
    getChat: async (id) => id === testChatId ? { id } : null,
    chatSettingsUrl, workspaceUrl,
    providers: [],
    restorableUrl: () => null,
    chrome,
    console,
    navigator: { locks: { request: async (_name, update) => update() } },
    URL,
    crypto,
    ...authContract,
    ...panelOpening,
    ...selection,
    ...windowLayout,
  });
  const message = (body, sender) =>
    new Promise((resolve) => handlers.message(body, sender, resolve));
  return { calls, handlers, message, state, rules, local };
}

test('service cycling is delivered once to the owning tab and panel mode after cold start', async () => {
  const w = worker();
  const owner = { id: 7, url: 'https://example.com/' };
  await w.handlers.command('cycle-provider', owner);
  await w.handlers.command('cycle-provider', owner);
  const take = (url) => w.message({ type: 'take-picker' }, { id: 'test-id', url });
  assert.equal((await take(owner.url)).ok, false);
  assert.equal((await take('chrome-extension://test-id/panel.html?source=7')).picker, null);
  assert.equal((await take('chrome-extension://test-id/panel.html?source=8&floating=1')).picker, null);
  const url = 'chrome-extension://test-id/panel.html?source=7&floating=1';
  const result = await take(url);
  assert.equal(result.picker.steps, 2);
  assert.deepEqual([...result.picker.held], ['Control']);
  assert.equal((await take(url)).picker, null);
});
const panel = {
  id: 'test-id',
  url: 'chrome-extension://test-id/panel.html?source=7',
  tab: { id: 7, url: 'https://example.com' },
};
test('web page and DeepSeek frames cannot invoke privileged panel commands', async () => {
  const context = worker();
  const result = await context.message(
    { type: 'screenshot' },
    { id: 'test-id', url: 'https://chat.deepseek.com', tab: { id: 7 } },
  );
  assert.equal(result.ok, false);
  assert.equal(context.calls.length, 0);
});
test('layout requests are limited to the floating extension frame in its owning tab', async () => {
  const context = worker();
  const preset = windowLayout.defaultLayoutConfig().presets[0];
  const floatingPanel = { ...panel, url: `${panel.url}&floating=1`, frameId: 4 };
  const command = { type: 'apply-floating-layout', preset, tabId: 99 };
  for (const sender of [
    { url: 'https://example.com/', tab: { id: 7 } },
    { ...floatingPanel, url: 'https://chat.deepseek.com/' },
    panel,
    { ...floatingPanel, url: 'chrome-extension://test-id/controls.html' },
    { ...floatingPanel, frameId: 0 },
    { ...floatingPanel, tab: { id: 8 } },
  ]) {
    assert.equal((await context.message(command, sender)).ok, false);
  }
  assert.equal((await context.message({ ...command, preset: { ...preset, margin: '8' } }, floatingPanel)).ok, false);
  assert.deepEqual(context.calls, []);
  assert.equal((await context.message(command, floatingPanel)).ok, true);
  assert.equal(context.calls.at(-1)[0], 'send');
  assert.equal(context.calls.at(-1)[1], 7);
  const [, , received, options] = context.calls.at(-1);
  assert.equal(received.type, 'apply-floating-layout');
  assert.deepEqual(received.preset, preset);
  assert.equal(received.tabId, undefined);
  assert.equal(options.frameId, 0);
  for (const type of ['floating-layout-state', 'restore-floating-layout', 'reset-floating']) {
    assert.equal((await context.message({ type }, floatingPanel)).ok, true);
    assert.equal(context.calls.at(-1)[2].type, type);
  }
  const compact = windowLayout.defaultLayoutConfig().presets.at(-1);
  context.local.windowLayouts = { version: 1, presets: [{ ...compact, visible: false }] };
  assert.equal((await context.message({
    ...command, preset: { ...compact, anchor: 'center-left' },
  }, floatingPanel)).ok, true);
  const preferred = context.local.windowLayouts.presets.find(({ id }) => id === 'compact-quarter');
  assert.deepEqual(preferred, { ...compact, anchor: 'center-left', visible: false });
});

test('layout dispatch restores a missing top-frame receiver and retries the command once', async () => {
  let dispatched = 0;
  const context = worker('', undefined, (_tab, { type }) => {
    if (type === 'floating-layout-state' && dispatched++ === 0) {
      throw new Error('Could not establish connection. Receiving end does not exist.');
    }
  });
  const sender = { ...panel, url: `${panel.url}&floating=1`, frameId: 4 };
  assert.equal((await context.message({ type: 'floating-layout-state' }, sender)).ok, true);
  assert.equal(dispatched, 2);
  assert.deepEqual(context.calls.filter(([type]) => type === 'send').map(([, , { type }]) => type),
    ['floating-layout-state', 'show-floating', 'floating-layout-state']);
  assert.ok(context.calls.some(([type, details]) => type === 'inject' && details.files.includes('source.js')));
});

test('layout dispatch verifies the extension document when Chrome omits tab metadata', async () => {
  const context = worker();
  const url = `${panel.url}&floating=1`;
  const sender = { id: panel.id, url, documentId: 'floating-document' };
  assert.equal((await context.message({ type: 'floating-layout-state' }, sender)).ok, true);
  const [, filter] = context.calls.find(([type]) => type === 'contexts');
  assert.deepEqual(JSON.parse(JSON.stringify(filter)), {
    contextTypes: ['TAB'], documentIds: ['floating-document'], documentUrls: [url], tabIds: [7],
  });
  assert.equal((await context.message({ type: 'floating-layout-state' }, { ...sender, tab: { id: 8 } })).ok, false);
  assert.equal((await context.message({ type: 'floating-layout-state' }, { ...sender, documentId: 'unowned' })).ok, false);
});
test('workspace opens independently and takes its opener from the trusted panel URL', async () => {
  const context = worker();
  const chat = { type: 'open-workspace', chat: testChatId, tabId: 99 };
  const response = await context.message(chat, panel);
  assert.equal(response.ok, true, response.error);
  const [, opened] = context.calls.find(([type]) => type === 'create');
  assert.equal(opened.url, `chrome-extension://test-id/${workspaceUrl(testChatId)}`);
  assert.equal(opened.openerTabId, 7);
  assert.equal(opened.windowId, 3);
  const edited = await context.message({ ...chat, configure: true }, panel);
  assert.equal(edited.ok, true);
  assert.equal(context.calls.filter(([type]) => type === 'create').at(-1)[1].url,
    `chrome-extension://test-id/${chatSettingsUrl(testChatId)}`);
  const foreign = await context.message(chat, { id: 'test-id', url: 'https://chat.deepseek.com/' });
  assert.equal(foreign.ok, false);
  assert.equal((await context.message({ ...chat, chat: 'unknown' }, panel)).ok, false);
  assert.equal(context.calls.filter(([type]) => type === 'create').length, 2);
});
test('embedding exceptions are limited to own initiator, DeepSeek and child documents', async () => {
  const context = worker();
  assert.equal((await context.message({ type: 'prepare' }, panel)).ok, true);
  const condition = context.calls[0][1].addRules[0].condition;
  assert.deepEqual(Array.from(condition.initiatorDomains), ['test-id']);
  assert.deepEqual(Array.from(condition.requestDomains), ['chat.deepseek.com']);
  assert.deepEqual(Array.from(condition.resourceTypes), ['sub_frame']);
});
test('selection commands inject only into the originating tab', async () => {
  const context = worker();
  assert.equal((await context.message({ type: 'pick' }, panel)).ok, true);
  assert.equal(context.calls[0][1].target.tabId, 7);
  const send = context.calls.find((call) => call[0] === 'send');
  assert.equal(send[1], 7);
  assert.equal(send[2].type, 'pick');
});
test('page events are left for the requesting panel rather than treated as commands', () => {
  const context = worker();
  assert.equal(
    context.handlers.message({ type: 'capture' }, {}, () => assert.fail()),
    undefined,
  );
});
function upload(hasInput = true, hostname = 'chat.deepseek.com') {
  const handlers = {},
    replies = [],
    events = [],
    selectors = [];
  const parent = { postMessage: (message) => replies.push(message) };
  const input = {
    disabled: false,
    accept: '.txt',
    dispatchEvent: (event) => events.push(event),
  };
  class Transfer {
    files = [];
    items = { add: (file) => this.files.push(file) };
  }
  const window = {
    top: {},
    addEventListener: (type, fn) => {
      handlers[type] = fn;
    },
  };
  vm.runInNewContext(uploadSource, {
    window,
    parent,
    chrome: {
      runtime: {
        getURL: () => 'chrome-extension://test-id/',
        sendMessage: async () => ({ ok: false }),
      },
    },
    location: { href: `https://${hostname}/chat/`, hostname },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    document: {
      documentElement: {},
      querySelectorAll: (selector) => {
        selectors.push(selector);
        return hasInput ? [input] : [];
      },
    },
    DataTransfer: Transfer,
    File,
    Event,
    Set,
    URL,
    fetch,
  });
  const send = (data, origin = 'chrome-extension://test-id', source = parent) =>
    handlers.message({ data, origin, source });
  return { send, input, replies, events, selectors };
}
const attachment = {
  type: 'dsquick-upload',
  id: 'uuid',
  files: [{ name: 'uuid.txt', type: 'text/plain', text: '# public example' }],
};
test('foreign origins cannot attach content even with a matching message shape', async () => {
  const context = upload();
  await context.send(attachment, 'https://example.com');
  assert.equal(context.events.length, 0);
});
test('attachment retries dispatch once and preserve UUID file contents', async () => {
  const context = upload();
  await context.send(attachment);
  await context.send(attachment);
  assert.equal(context.events.length, 1);
  assert.equal(context.events[0].type, 'change');
  assert.equal(context.input.files[0].name, 'uuid.txt');
  assert.equal(await context.input.files[0].text(), '# public example');
  assert.equal(context.replies.at(-1).ok, true);
});

test('queued capture starts its attachment timeout only after both website and login are ready', () => {
  const timers = new Map();
  const sent = [];
  const notices = [];
  let busy = true;
  let timerId = 0;
  const origin = 'https://chat.deepseek.com';
  const chat = {
    hasAttribute: () => busy,
    contentWindow: { postMessage: (message, target) => sent.push({ message, target }) },
  };
  const webChat = { ready: false, pending: { id: attachment.id, files: attachment.files }, frame: chat, origin };
  const context = vm.createContext({
    chat,
    webChat,
    service: 'deepseek',
    webChats: new Map([['deepseek', webChat]]),
    updateChatStatus() {},
    notify: (message) => notices.push(message),
    setTimeout: (callback) => {
      timers.set(++timerId, callback);
      return timerId;
    },
    clearTimeout: (id) => timers.delete(id),
  });
  const start = panelSource.indexOf('function deliver(webChat)');
  const delivery = panelSource.slice(start, panelSource.indexOf("window.addEventListener('message'", start));
  vm.runInContext(`${delivery}; deliver(webChat)`, context);
  assert.equal(timers.size, 0);
  assert.equal(sent.length, 0);

  webChat.ready = true;
  vm.runInContext('sendPending(webChat)', context);
  assert.equal(timers.size, 0);
  busy = false;
  vm.runInContext('sendPending(webChat); sendPending(webChat)', context);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].target, origin);
  assert.equal(sent[0].message.id, attachment.id);
  assert.equal(timers.size, 1);

  timers.get(webChat.pending.timeout)();
  assert.equal(notices.length, 1);
  vm.runInContext('sendPending(webChat)', context);
  assert.equal(sent.length, 1);
  vm.runInContext('deliver(webChat)', context);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].message.id, sent[0].message.id);
});

test('Doubao attachments target the official chat uploader and ignore unrelated messages', async () => {
  const context = upload(true, 'www.doubao.com');
  await context.send(attachment, 'https://example.com');
  await context.send(attachment, 'chrome-extension://test-id', {});
  assert.equal(context.selectors.length, 0);
  await context.send(attachment);
  assert.deepEqual(context.selectors, ['input[type="file"][data-testid="upload-file-input"]']);
  assert.equal(await context.input.files[0].text(), '# public example');
  assert.equal(context.events[0].type, 'change');
});
test('missing or incompatible official upload controls fail explicitly', async () => {
  const context = upload(false);
  await context.send(attachment);
  assert.equal(context.replies.at(-1).ok, false);
  const other = upload();
  other.input.accept = 'image/*';
  await other.send(attachment);
  assert.equal(other.events.length, 0);
  assert.equal(other.replies.at(-1).ok, false);
});

test('fixed panels are scoped to an explicitly requested tab, without creating windows', async () => {
  const context = worker();
  const controls = {
    id: 'test-id',
    url: 'chrome-extension://test-id/controls.html',
  };
  assert.equal(
    (await context.message({ type: 'show', mode: 'fixed', tabId: 7 }, controls))
      .ok,
    true,
  );
  assert.equal(
    (await context.message({ type: 'show', mode: 'fixed', tabId: 8 }, controls))
      .ok,
    true,
  );
  assert.equal(context.calls.filter((call) => call[0] === 'window').length, 0);
  const options = context.calls.filter((call) => call[0] === 'panel-options');
  assert.equal(options[0][1].path, 'panel.html?source=7');
  assert.equal(options[1][1].path, 'panel.html?source=8');
  assert.ok(options.every((call) => Number.isInteger(call[1].tabId)));
});
test('install disables the global panel instead of enabling it across all websites', async () => {
  const context = worker();
  await context.handlers.install();
  assert.equal(context.calls[0][0], 'panel-options');
  assert.equal(context.calls[0][1].enabled, false);
});

const sourceScript = (await readFile(
  new URL('../../extension/source.js', import.meta.url),
  'utf8',
)).replace(/^import \{[\s\S]*?\} from '\.\.\/shared\/window-layout\.js';\s*/m, '');
function sourceContext(previousHosts = []) {
  const listeners = new Map();
  let receive;
  class FakeElement {
    addEventListener() {}
    style = {
      setProperty(name, value) {
        this[name] = value;
      },
    };
    dataset = {};
    attributes = new Map();
    children = [];
    textContent = '';
    append(...nodes) {
      this.children.push(...nodes);
    }
    attachShadow() {
      this.shadow = new FakeElement();
      return this.shadow;
    }
    focus() {}
    remove() {
      this.removed = true;
    }
    setAttribute(key, value) {
      this.attributes.set(key, value);
    }
    getAttribute(key) {
      return this.attributes.get(key) || null;
    }
    set src(value) {
      this.setAttribute('src', value);
    }
    get src() {
      return this.getAttribute('src');
    }
  }
  const window = {
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(handler);
    },
    removeEventListener(type, handler) {
      listeners.get(type)?.delete(handler);
    },
  };
  let focused = true;
  let hovered;
  let hoverPoint;
  let animationFrame;
  const sent = [];
  const document = {
    createElement: () => new FakeElement(),
    documentElement: new FakeElement(),
    hasFocus: () => focused,
    elementFromPoint(x, y) {
      hoverPoint = [x, y];
      return hovered;
    },
  };
  document.documentElement.querySelectorAll = () => previousHosts;
  document.documentElement.clientWidth = 1200;
  document.documentElement.clientHeight = 800;
  vm.runInNewContext(sourceScript, {
    ...windowLayout,
    window,
    document,
    Element: FakeElement,
    CSSStyleSheet: class { replaceSync() {} },
    innerWidth: 1200,
    innerHeight: 800,
    chrome: {
      dom: { openOrClosedShadowRoot: (host) => host.shadow },
      storage: { local: { get: async () => ({}), set: async () => {} } },
      runtime: {
        id: 'test-id',
        sendMessage: async (message) => { sent.push(message); },
        getURL: (value) => `chrome-extension://test-id/${value}`,
        onMessage: {
          addListener: (fn) => {
            receive = fn;
          },
        },
      },
    },
    ResizeObserver: class {
      observe() {}
    },
    setInterval() { return 1; },
    clearInterval() {},
    cancelAnimationFrame() {},
    requestAnimationFrame(callback) { animationFrame = callback; },
    clearTimeout,
    setTimeout,
  });
  const message = (type, extra = {}) => receive({ type, ...extra }, { id: 'test-id' }, () => {});
  const host = document.documentElement.children[0];
  const box = host.shadow.children.find(
    (node) => node.className === 'floating',
  );
  return {
    listeners,
    document,
    host,
    box,
    frame: box.children[0],
    sent,
    setHovered(value) {
      hovered = value;
    },
    get hoverPoint() { return hoverPoint; },
    draw() { animationFrame?.(); },
    message,
    setFocus(value) {
      focused = value;
    },
    dispatch(type, event = {}) {
      for (const handler of listeners.get(type) || []) handler(event);
    },
  };
}
test('element capture temporarily hides the panel and restores its previous presentation', () => {
  const source = sourceContext();
  source.message('show-floating');
  source.message('pick');
  assert.equal(source.box.dataset.picking, 'true');
  assert.equal(source.box.inert, true);
  source.setHovered({
    tagName: 'P', closest: () => null,
    getBoundingClientRect: () => ({ left: 32, top: 41, width: 170, height: 50 }),
  });
  source.dispatch('pointermove', { clientX: 45, clientY: 62 });
  source.draw();
  const mark = source.host.shadow.children.find(({ className }) => className === 'mark');
  assert.equal(mark.hidden, false);
  assert.deepEqual(source.hoverPoint, [45, 62]);
  assert.equal(mark.style.left, '32px');
  source.message('cancel-pick');
  assert.equal(source.box.dataset.picking, 'false');
  assert.equal(source.box.inert, false);
});

test('page press collapses only unpinned chat and leaves the original page event intact', () => {
  const source = sourceContext();
  const clickPage = () => source.dispatch('pointerdown', { target: {}, button: 0,
    preventDefault: () => assert.fail('page control lost its click'),
    stopPropagation: () => assert.fail('page control lost its click'),
  });
  source.message('show-floating', { tabId: 7 });
  const url = source.frame.src;
  source.setFocus(false);
  source.dispatch('blur');
  source.draw();
  assert.equal(source.box.hidden, false);
  clickPage();
  assert.equal(source.box.hidden, true);
  source.message('show-floating', { toggle: true, tabId: 7 });
  source.message('floating-pin', { pinned: true });
  clickPage();
  assert.equal(source.box.hidden, false);
  source.message('show-floating', { toggle: true, tabId: 7 });
  source.message('show-floating', { toggle: true, tabId: 7 });
  clickPage();
  assert.equal(source.box.hidden, false);
  source.message('floating-pin', { pinned: false });
  assert.equal(source.box.hidden, false);
  clickPage();
  assert.equal(source.box.hidden, true);
  assert.equal(source.frame.src, url);
});

test('fresh injection removes only floating panels left by a previous extension context', () => {
  function hostWithFrame(url) {
    return {
      removed: false,
      shadow: { querySelector: () => ({ getAttribute: () => url }) },
      remove() { this.removed = true; },
    };
  }
  const previous = hostWithFrame('chrome-extension://test-id/panel.html?floating=1&source=7');
  const website = hostWithFrame('https://example.com/panel.html?floating=1&source=7');
  const source = sourceContext([previous, website]);
  assert.equal(previous.removed, true);
  assert.equal(website.removed, false);
  source.message('show-floating');
  assert.equal(source.box.hidden, false);
  source.message('hide-floating');
  assert.equal(source.box.hidden, true);
});
test('Escape removes selection interceptors and selection can start again', async () => {
  const { listeners, message } = sourceContext();
  const baselinePointerListeners = listeners.get('pointerdown').size;
  message('pick');
  assert.equal(listeners.get('click').size, 1);
  assert.equal(listeners.get('pointerdown').size, baselinePointerListeners + 1);
  let prevented = false;
  for (const handler of [...listeners.get('keydown')])
    handler({
      key: 'Escape',
      preventDefault() {
        prevented = true;
      },
      stopImmediatePropagation() {},
    });
  assert.equal(prevented, true);
  for (const type of ['click', 'pointermove', 'keydown', 'scroll'])
    assert.equal(listeners.get(type)?.size || 0, 0);
  assert.equal(listeners.get('pointerdown').size, baselinePointerListeners);
  message('pick');
  assert.equal(listeners.get('click').size, 1);
  message('cancel-pick');
  assert.equal(listeners.get('click').size, 0);
});

const bootstrapScript = await readFile(
  new URL('../../extension/bootstrap.js', import.meta.url),
  'utf8',
);
test('bootstrap announces readiness before load and only accepts configuration from the extension parent', () => {
  const handlers = {},
    notices = [],
    styles = new Map();
  const parent = { postMessage: (message) => notices.push(message) };
  const window = {
    top: {},
    addEventListener: (type, fn) => {
      handlers[type] = fn;
    },
  };
  const context = vm.createContext({
    window,
    parent,
    location: { href: 'https://chat.deepseek.com/' },
    getComputedStyle: () => ({ colorScheme: 'normal' }),
    matchMedia: () => ({ matches: false }),
    chrome: {
      runtime: {
        getURL: () => 'chrome-extension://test-id/',
        sendMessage: async () => ({ ok: false }),
      },
    },
    document: {
      referrer: '',
      documentElement: {
        hasAttribute: () => false,
        style: {
          getPropertyValue: (name) => styles.get(name),
          setProperty: (name, value) => styles.set(name, value),
        },
      },
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
  });
  vm.runInContext(bootstrapScript, context);
  assert.equal(notices[0].type, 'dsquick-bootstrap-ready');
  let installs = 0;
  context.__DSQUICK_REGISTER_ADAPTER__({ install: () => installs++ });
  const message = { type: 'dsquick-configure' };
  handlers.message({
    source: parent,
    origin: 'https://example.com',
    data: message,
  });
  assert.equal(installs, 0);
  handlers.message({
    source: {},
    origin: 'chrome-extension://test-id',
    data: message,
  });
  assert.equal(installs, 0);
  handlers.message({
    source: parent,
    origin: 'chrome-extension://test-id',
    data: message,
  });
  handlers.message({
    source: parent,
    origin: 'chrome-extension://test-id',
    data: message,
  });
  assert.equal(installs, 1);
  assert.equal(notices.filter(({ type }) => type === 'dsquick-auth-ready').length, 1);
  assert.equal(context.__DEEPSEEK_GLASS__.enabled, true);
  assert.equal(context.__DEEPSEEK_GLASS__.imeConfirmation, false);
  assert.equal(styles.get('--dsq-backdrop-tint'), 'rgba(255,255,255,.32)');
  assert.equal(notices.at(-1).type, 'dsquick-glass-ready');
  assert.equal(notices.at(-1).scheme, 'light');
});

const { resolveScheme } = await import('../../extension/appearance.js');
test('frame canvas scheme follows explicit theme and resolves system preference', () => {
  assert.equal(resolveScheme('light', true), 'light');
  assert.equal(resolveScheme('dark', false), 'dark');
  assert.equal(resolveScheme('system', true), 'dark');
  assert.equal(resolveScheme('system', false), 'light');
  assert.equal(resolveScheme('invalid', true), 'dark');
});

const loginModule = { exports: {} };
vm.runInNewContext(
  await readFile(
    new URL('../../extension/login-scope.js', import.meta.url),
    'utf8',
  ),
  { module: loginModule },
);
test('login probe distinguishes shared versus isolated storage without reading other keys', async () => {
  function storage() {
    const values = new Map();
    return {
      getItem(key) {
        assert.equal(key, '__dsquick_probe_test');
        return values.get(key) ?? null;
      },
      setItem(key, value) {
        assert.equal(key, '__dsquick_probe_test');
        values.set(key, value);
      },
    };
  }
  const shared = storage();
  const inspect = (value) =>
    loginModule.exports.inspect(
      {
        localStorage: value,
        document: { hasStorageAccess: async () => false },
      },
      '__dsquick_probe_test',
    );
  assert.equal((await inspect(shared)).local.sharedMarkerSeen, false);
  assert.equal((await inspect(shared)).local.sharedMarkerSeen, true);
  const isolated = await inspect(storage());
  assert.equal(isolated.local.sharedMarkerSeen, false);
  assert.equal(isolated.cookieAccess, 'not-granted');
});
test('login probe reports storage denial rather than treating it as logged out', async () => {
  const w = {
    get localStorage() {
      throw new Error('denied');
    },
    document: {},
  };
  const report = await loginModule.exports.inspect(w, '__dsquick_probe_test');
  assert.equal(report.local.available, false);
  assert.equal(report.cookieAccess, 'unknown');
});

test('sequential login challenge reads another context without creating a marker there', () => {
  const challenge = loginModule.exports.challenge;
  const store = () => {
    const data = new Map();
    return {
      data,
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => data.set(key, value),
      removeItem: (key) => data.delete(key),
    };
  };
  const a = store(),
    b = store();
  const message = {
    key: '__dsquick_challenge_test',
    value: 'public-test-marker',
  };
  assert.equal(challenge(a, { ...message, operation: 'write' }).matched, true);
  assert.equal(challenge(a, { ...message, operation: 'read' }).matched, true);
  assert.equal(challenge(b, { ...message, operation: 'read' }).matched, false);
  assert.equal(b.data.size, 0);
  challenge(a, { ...message, operation: 'remove' });
  assert.equal(a.data.size, 0);
  assert.equal(
    challenge(a, { ...message, key: 'unrelated-key', operation: 'read' }).ok,
    false,
  );
});

test('auth vault shares only the allowlisted login item across approved DeepSeek frames', async () => {
  const context = worker();
  const a = {
    id: 'test-id',
    url: 'https://chat.deepseek.com/',
    tab: { id: 7 },
    frameId: 1,
  };
  const b = { ...a, tab: { id: 8 }, frameId: 2 };
  const value = JSON.stringify({ value: 'fixture-token-one', __version: '0' });
  const published = await context.message({ type: 'auth-connect', value }, a);
  assert.equal(published.ok, true);
  assert.equal(published.status, 'published');
  const seeded = await context.message(
    { type: 'auth-connect', value: null },
    b,
  );
  assert.equal(seeded.status, 'seed');
  assert.equal(seeded.key, 'userToken');
  assert.equal(seeded.value, value);
  const denied = await context.message(
    { type: 'auth-connect', value: null },
    { ...b, url: 'https://example.com/' },
  );
  assert.equal(denied.ok, false);
  assert.equal(Object.hasOwn(denied, 'value'), false);
});
test('different existing login is preserved and logout clears the matching vault', async () => {
  const context = worker();
  const a = {
    id: 'test-id',
    url: 'https://chat.deepseek.com/',
    tab: { id: 7 },
    frameId: 1,
  };
  const b = { ...a, tab: { id: 8 }, frameId: 2 };
  const first = await context.message(
    { type: 'auth-connect', value: 'fixture-token-one' },
    a,
  );
  const conflict = await context.message(
    { type: 'auth-connect', value: 'fixture-token-two' },
    b,
  );
  assert.equal(conflict.status, 'conflict');
  assert.equal(Object.hasOwn(conflict, 'value'), false);
  await context.message({ type: 'auth-forget', revision: first.revision }, a);
  const empty = await context.message({ type: 'auth-connect', value: null }, b);
  assert.equal(empty.status, 'empty');
});
test('credential refresh replaces only a matching vault revision', async () => {
  const context = worker();
  const sender = {
    id: 'test-id',
    url: 'https://chat.deepseek.com/',
    tab: { id: 7 },
    frameId: 1,
  };
  const first = await context.message(
    { type: 'auth-connect', value: 'fixture-token-one' },
    sender,
  );
  const refreshed = await context.message(
    {
      type: 'auth-connect',
      value: 'fixture-token-renewed',
      revision: first.revision,
    },
    sender,
  );
  assert.equal(refreshed.status, 'published');
  assert.notEqual(refreshed.revision, first.revision);
  const seeded = await context.message(
    { type: 'auth-connect', value: null },
    { ...sender, frameId: 2 },
  );
  assert.equal(seeded.value, 'fixture-token-renewed');
});

const authClientSource = await readFile(
  new URL('../../extension/auth-client.js', import.meta.url),
  'utf8',
);
async function runAuthClient({
  value = null,
  revision = null,
  draft = false,
  embedded = false,
  shared = true,
  destination,
} = {}) {
  const local = new Map(value === null ? [] : [['userToken', value]]);
  const session = new Map(
    revision ? [['__dsquick_auth_seed_revision', revision]] : [],
  );
  const calls = [];
  const redirects = [];
  let reloads = 0;
  let ready = 0;
  const window = { addEventListener() {} };
  window.top = embedded ? {} : window;
  const storage = (data) => ({
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, next) => data.set(key, next),
  });
  const context = {
    window,
    __DSQUICK_AUTH_CONTRACT__: authContract,
    document: {
      documentElement: {},
      querySelectorAll: () =>
        draft ? [{ value: 'unsent fixture draft' }] : [],
    },
    URL,
    location: {
      href: 'https://chat.deepseek.com/sign_in',
      origin: 'https://chat.deepseek.com',
      pathname: draft ? '/' : '/sign_in',
      reload: () => reloads++,
      replace: (url) => redirects.push(url),
    },
    localStorage: storage(local),
    sessionStorage: storage(session),
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    setTimeout,
    clearTimeout,
    chrome: {
      runtime: {
        id: 'test-id',
        onMessage: { addListener() {} },
        sendMessage: async (message) => {
          calls.push(message);
          return message.type === 'auth-connect'
            ? {
                ok: true,
                status:
                  authContract.classifyAuthValue(value) === 'valid'
                    ? 'conflict'
                    : shared ? 'seed' : 'empty',
                key: 'userToken',
                value: 'fixture-shared-token',
                revision: 'fixture-revision',
              }
            : { ok: true };
        },
      },
    },
  };
  vm.runInNewContext(authClientSource, context);
  if (embedded) context.__DSQUICK_AUTH__.activate(() => ready++, destination);
  await new Promise((resolve) => setImmediate(resolve));
  return { local, session, calls, reloads, ready, redirects };
}
test('missing login is seeded once and only the website frame reloads', async () => {
  const context = await runAuthClient({ embedded: true });
  assert.equal(context.local.get('userToken'), 'fixture-shared-token');
  assert.equal(context.local.size, 1);
  assert.equal(
    context.session.get('__dsquick_auth_seed_revision'),
    'fixture-revision',
  );
  assert.equal(context.reloads, 1);
  assert.equal(context.ready, 0);
});
test('an embedded page is shown when no shared login is available or accepted', async () => {
  for (const options of [{ shared: false }, { revision: 'fixture-revision' }]) {
    const context = await runAuthClient({ ...options, embedded: true });
    assert.equal(context.reloads, 0);
    assert.equal(context.ready, 1);
  }
});
test('retrying an initial sign-in returns to the requested conversation on the same origin', async () => {
  const destination = 'https://chat.deepseek.com/a/chat/s/example';
  const sameOrigin = await runAuthClient({ embedded: true, destination });
  assert.deepEqual(sameOrigin.redirects, [destination]);
  assert.equal(sameOrigin.ready, 0);
  const foreign = await runAuthClient({ embedded: true, destination: 'https://example.com/' });
  assert.deepEqual(foreign.redirects, []);
  assert.equal(foreign.reloads, 1);
});
test('invalid login cannot cause repeated seed reloads and nonempty drafts stay intact', async () => {
  const rejected = await runAuthClient({ revision: 'fixture-revision' });
  assert.equal(rejected.reloads, 0);
  assert.equal(rejected.local.size, 0);
  assert.ok(
    rejected.calls.some((call) => call.status === 'login-not-accepted'),
  );
  const editing = await runAuthClient({ draft: true });
  assert.equal(editing.reloads, 0);
  assert.equal(editing.local.size, 0);
  assert.ok(
    editing.calls.some((call) => call.status === 'active-page-preserved'),
  );
});
test('client never replaces an existing different login', async () => {
  const context = await runAuthClient({ value: 'fixture-existing-token' });
  assert.equal(context.local.get('userToken'), 'fixture-existing-token');
  assert.equal(context.reloads, 0);
});

test('signed-out JSON wrappers are empty login, not a conflicting account', async () => {
  for (const value of [
    'null',
    '{"value":null,"__version":"0"}',
    '{"value":"","__version":"0"}',
  ]) {
    assert.equal(authContract.classifyAuthValue(value), 'empty');
    const context = worker();
    const sender = {
      id: 'test-id',
      url: 'https://chat.deepseek.com/',
      tab: { id: 7 },
      frameId: 1,
    };
    await context.message(
      { type: 'auth-connect', value: 'fixture-token-one' },
      sender,
    );
    const result = await context.message(
      { type: 'auth-connect', value },
      { ...sender, frameId: 2 },
    );
    assert.equal(result.status, 'seed');
    const client = await runAuthClient({ value });
    assert.equal(client.local.get('userToken'), 'fixture-shared-token');
    assert.equal(client.reloads, 1);
  }
  assert.equal(
    authContract.classifyAuthValue('{"unknown":"fixture"}'),
    'unsupported',
  );
});

test('dark website styling does not force a dark canvas, and auth failure cannot stop glass', () => {
  const handlers = {},
    posts = [];
  let refresh,
    installs = 0,
    writes = 0;
  const styles = new Map();
  const parent = { postMessage: (value) => posts.push(value) };
  const context = vm.createContext({
    parent,
    location: { href: 'https://chat.deepseek.com/' },
    window: {
      top: {},
      addEventListener: (type, fn) => {
        handlers[type] = fn;
      },
    },
    document: {
      documentElement: {
        hasAttribute: () => true,
        style: {
          getPropertyValue: (key) => styles.get(key),
          setProperty: (key, value) => {
            writes++;
            styles.set(key, value);
          },
        },
      },
    },
    getComputedStyle: () => ({ colorScheme: 'normal' }),
    matchMedia: () => ({ matches: false }),
    MutationObserver: class {
      constructor(callback) {
        refresh = callback;
      }
      observe() {}
      disconnect() {}
    },
    chrome: {
      runtime: {
        getURL: () => 'chrome-extension://test-id/',
        sendMessage: async () => ({ ok: false }),
      },
    },
    __DSQUICK_AUTH__: {
      activate() {
        throw new Error('fixture unavailable');
      },
    },
  });
  vm.runInContext(bootstrapScript, context);
  context.__DSQUICK_REGISTER_ADAPTER__({ install: () => installs++ });
  assert.doesNotThrow(() =>
    handlers.message({
      source: parent,
      origin: 'chrome-extension://test-id',
      data: { type: 'dsquick-configure' },
    }),
  );
  assert.equal(installs, 1);
  assert.equal(posts.at(-1).scheme, 'light');
  assert.equal(styles.get('--dsq-backdrop-tint'), 'rgba(0,0,0,.42)');
  refresh();
  assert.equal(writes, 1);
});

function allowsEmbeddedRequest(
  rules,
  {
    initiator,
    tabId,
    type = 'sub_frame',
    url = 'https://chat.deepseek.com/sign_in',
  },
) {
  return [...rules.values()].some(
    ({ condition }) =>
      condition.resourceTypes.includes(type) &&
      condition.initiatorDomains.includes(initiator) &&
      (!condition.tabIds || condition.tabIds.includes(tabId)) &&
      new RegExp(condition.regexFilter).test(url),
  );
}
test('first embedded load and website-initiated login reload both match, other pages do not', async () => {
  const context = worker();
  assert.equal((await context.message({ type: 'prepare' }, panel)).ok, true);
  assert.equal(
    allowsEmbeddedRequest(context.rules, { initiator: 'test-id', tabId: 7 }),
    true,
  );
  assert.equal(
    allowsEmbeddedRequest(context.rules, {
      initiator: 'chat.deepseek.com',
      tabId: 7,
    }),
    true,
  );
  assert.equal(
    allowsEmbeddedRequest(context.rules, {
      initiator: 'chat.deepseek.com',
      tabId: -1,
    }),
    true,
  );
  assert.equal(
    allowsEmbeddedRequest(context.rules, {
      initiator: 'chat.deepseek.com',
      tabId: 8,
    }),
    false,
  );
  assert.equal(
    allowsEmbeddedRequest(context.rules, {
      initiator: 'example.com',
      tabId: 7,
    }),
    false,
  );
  assert.equal(
    allowsEmbeddedRequest(context.rules, {
      initiator: 'chat.deepseek.com',
      tabId: 7,
      type: 'main_frame',
    }),
    false,
  );
  assert.equal(
    allowsEmbeddedRequest(context.rules, {
      initiator: 'chat.deepseek.com',
      tabId: 7,
      url: 'https://chat.deepseek.com.example.org/',
    }),
    false,
  );
});
test('concurrent panel preparation keeps both tab scopes and reuses existing rules', async () => {
  const context = worker();
  await Promise.all([
    context.message({ type: 'prepare' }, panel),
    context.message(
      { type: 'prepare' },
      { ...panel, url: 'chrome-extension://test-id/panel.html?source=8' },
    ),
  ]);
  assert.deepEqual(Array.from(context.rules.get(3).condition.tabIds), [7, 8]);
  const count = context.calls.filter((call) => call[0] === 'rules').length;
  await context.message({ type: 'prepare' }, panel);
  assert.equal(
    context.calls.filter((call) => call[0] === 'rules').length,
    count,
  );
});

test('browser property ordering does not cause rules to be repeatedly replaced', async () => {
  const context = worker();
  await context.message({ type: 'prepare' }, panel);
  for (const rule of context.rules.values()) {
    rule.condition = Object.fromEntries(
      Object.entries(rule.condition).reverse(),
    );
  }
  const before = context.calls.filter((call) => call[0] === 'rules').length;
  await context.message({ type: 'prepare' }, panel);
  assert.equal(
    context.calls.filter((call) => call[0] === 'rules').length,
    before,
  );
});

test('manifest exposes invocation, service switching and both capture commands', async () => {
  const manifest = JSON.parse(
    await readFile(
      new URL('../../extension/manifest.json', import.meta.url),
      'utf8',
    ),
  );
  assert.deepEqual(Object.keys(manifest.commands).sort(), [
    'capture-page',
    'capture-selection',
    'cycle-provider',
    'toggle',
  ]);
  assert.equal(manifest.commands['cycle-provider'].suggested_key.mac, 'MacCtrl+M');
  assert.equal(manifest.commands.toggle.suggested_key.mac, 'Command+Shift+D');
  assert.equal(manifest.commands['capture-selection'].suggested_key, undefined);
  assert.equal(manifest.commands['capture-page'].suggested_key, undefined);
});
test('capture shortcuts queue the existing actions and open without toggling the panel closed', async () => {
  for (const [command, action] of [
    ['capture-selection', 'pick'],
    ['capture-page', 'page'],
  ]) {
    const context = worker();
    await context.handlers.command(command, {
      id: 7,
      windowId: 3,
      url: 'https://example.com/',
    });
    assert.equal(context.state['capture:7'].action, action);
    assert.equal(context.state['capture:7'].mode, 'floating');
    const show = context.calls.find(
      (call) => call[0] === 'send' && call[2].type === 'show-floating',
    );
    assert.equal(show[2].toggle, false);
  }
});
test('popup capture and shortcut capture use the same queue contract', async () => {
  const context = worker();
  const controls = {
    id: 'test-id',
    url: 'chrome-extension://test-id/controls.html',
  };
  const response = await context.message(
    { type: 'capture-request', tabId: 7, action: 'page', mode: 'fixed' },
    controls,
  );
  assert.equal(response.ok, true);
  assert.equal(context.state['capture:7'].action, 'page');
  assert.equal(context.state['capture:7'].mode, 'fixed');
  assert.ok(context.calls.some((call) => call[0] === 'open'));
});

test('popup opens fixed panels inside the click before settings or worker messages', async () => {
  const source = (
    await readFile(
      new URL('../../extension/controls.js', import.meta.url),
      'utf8',
    )
  ).replace(/^import[\s\S]*?from '[^']+';\s*/gm, '');
  const elements = new Map();
  const element = (key) => {
    if (!elements.has(key)) {
      const label = { textContent: '' };
      elements.set(key, {
        value: '',
        querySelector: () => label,
      });
    }
    return elements.get(key);
  };
  const calls = [];
  let gesture = false;
  let appearanceChanged;
  const chrome = {
    tabs: { query: async () => [{ id: 7, url: 'https://example.com/' }] },
    storage: {
      onChanged: {
        addListener(fn) {
          appearanceChanged = fn;
        },
      },
      local: {
        get: async () => ({ mode: 'fixed', theme: 'system' }),
        set: async () => {
          calls.push('save');
          await Promise.resolve();
        },
      },
    },
    sidePanel: {
      setOptions: async () => {
        calls.push('configure');
      },
      open: async () => {
        assert.equal(gesture, true);
        calls.push('open');
      },
    },
    runtime: {
      sendMessage: async (message) => {
        calls.push(message);
        return { ok: true };
      },
    },
  };
  await vm.runInNewContext(`(async () => { ${source} })()`, {
    chrome,
    document: { querySelector: element },
    window: { addEventListener() {}, close: () => calls.push('close') },
    location: { search: '' },
    URLSearchParams,
    normalizeTheme: (theme) => theme,
    applyAppearance() {},
    saveAppearance: async () => {},
    ...panelOpening,
    setTimeout,
    clearTimeout,
  });
  appearanceChanged({ theme: { newValue: 'dark' } }, 'local');
  assert.equal(element('#appearance').value, 'dark');
  appearanceChanged({ theme: { newValue: 'system' } }, 'local');
  assert.equal(element('#appearance').value, 'system');
  assert.equal(element('#open').querySelector('span').textContent, '打开固定侧栏');
  for (const selector of ['#open', '#select', '#whole', '#mode']) {
    calls.length = 0;
    gesture = true;
    const target = element(selector);
    (selector === '#mode' ? target.onchange : target.onclick)();
    gesture = false;
    await new Promise((resolve) => setImmediate(resolve));
    const opened = calls.indexOf('open');
    const dispatched = calls.findIndex((call) => typeof call === 'object');
    assert.ok(opened >= 0 && dispatched > opened);
    if (selector === '#mode') assert.ok(calls.indexOf('save') > opened);
    assert.equal(calls[dispatched].panelOpened, true);
    assert.equal(calls.at(-1), 'close');
  }
  calls.length = 0;
  element('#mode').value = 'floating';
  element('#mode').onchange();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(element('#open').querySelector('span').textContent, '打开悬浮层');
  assert.equal(calls.find((call) => typeof call === 'object').mode, 'floating');
  assert.equal(calls.at(-1), 'close');
});

test('popup completion never reopens a side panel from the worker', async () => {
  for (const type of ['show', 'capture-request']) {
    const context = worker();
    const response = await context.message(
      { type, tabId: 7, mode: 'fixed', panelOpened: true, action: 'page' },
      { id: 'test-id', url: 'chrome-extension://test-id/controls.html' },
    );
    assert.equal(response.ok, true);
    assert.equal(
      context.calls.some((call) => call[0] === 'open'),
      false,
    );
    assert.ok(context.calls.some((call) => call[0] === 'rules'));
  }
});

test('the shortcut toggles the same chat without adding a floating page button', () => {
  const { message, host, box, frame } = sourceContext();
  message('show-floating', { tabId: 7 });
  const src = frame.src;
  assert.equal(box.hidden, false);
  assert.equal(host.shadow.children.some((node) => node.className === 'floating-toggle'), false);
  message('show-floating', { toggle: true, tabId: 7 });
  assert.equal(box.hidden, true);
  message('show-floating', { toggle: true, tabId: 7 });
  assert.equal(box.hidden, false);
  assert.equal(frame.src, src);
  message('hide-floating');
  assert.equal(box.hidden, true);
});

test('clicking a page control exits element capture and keeps the original click', () => {
  const context = sourceContext();
  context.message('show-floating');
  context.message('pick');
  context.setHovered({
    closest(selector) {
      return selector.startsWith('button') ? this : null;
    },
  });
  const event = {
    target: {}, button: 0, clientX: 32, clientY: 80,
    preventDefault() { assert.fail('capture swallowed a click on a page control'); },
    stopImmediatePropagation() { assert.fail('capture swallowed a click on a page control'); },
  };
  context.dispatch('pointerdown', event);
  assert.equal(context.listeners.get('click').size, 0);
  assert.equal(context.box.inert, false);
  assert.equal(context.sent.at(-1).type, 'capture-cancelled');
});

test('embedded website switches both ways only for trusted panel theme messages', () => {
  const handlers = {};
  const parent = { postMessage() {} };
  function element() {
    const tokens = new Set();
    const styles = new Map();
    return {
      dataset: {},
      classList: {
        toggle: (name, enabled) =>
          enabled ? tokens.add(name) : tokens.delete(name),
        contains: (name) => tokens.has(name),
      },
      style: {
        getPropertyValue: (name) => styles.get(name),
        setProperty: (name, value) => styles.set(name, value),
      },
    };
  }
  const root = element();
  const body = element();
  const context = vm.createContext({
    parent,
    location: { href: 'https://chat.deepseek.com/' },
    window: {
      top: {},
      addEventListener: (type, fn) => {
        handlers[type] = fn;
      },
    },
    document: { documentElement: root, body },
    chrome: { runtime: { getURL: () => 'chrome-extension://test-id/' } },
  });
  vm.runInContext(bootstrapScript, context);
  const send = (scheme, origin = 'chrome-extension://test-id') =>
    handlers.message({
      source: parent,
      origin,
      data: { type: 'dsquick-configure', scheme },
    });
  send('dark', 'https://untrusted.example');
  assert.equal(root.dataset.theme, undefined);
  for (const scheme of ['dark', 'light', 'dark']) {
    send(scheme);
    for (const node of [root, body]) {
      assert.equal(node.dataset.theme, scheme);
      assert.equal(node.classList.contains('dark'), scheme === 'dark');
      assert.equal(node.classList.contains('light'), scheme === 'light');
    }
    assert.equal(root.style.getPropertyValue('color-scheme'), scheme);
  }
  send('invalid');
  assert.equal(root.dataset.theme, 'dark');
});

test('floating iframe keeps system media queries independent of explicit themes', () => {
  const context = sourceContext();
  const frame = context.box.children[0];
  assert.equal(frame.style['color-scheme'], 'light dark');
});

test('read-only article editor text is captured while editable drafts are excluded', () => {
  class Element {
    constructor(tag, children = [], editable = false) {
      this.tagName = tag;
      this.childNodes = children;
      this.isContentEditable = editable;
    }
    matches() {
      return false;
    }
    getClientRects() {
      return [1];
    }
    getAttribute() {
      return null;
    }
  }
  const text = (value) => ({ nodeType: 3, textContent: value });
  const root = new Element('ARTICLE', [
    new Element('DIV', [text('Published X article body')], false),
    new Element('DIV', [text('Unsent private draft')], true),
  ]);
  const functionSource = sourceScript.slice(
    sourceScript.indexOf('  function snapshot(root)'),
    sourceScript.indexOf('  function stop()'),
  );
  const payload = vm.runInNewContext(`${functionSource}; snapshot(root)`, {
    root,
    Element,
    Node: { TEXT_NODE: 3 },
    host: {},
    blocked: 'input,textarea,select',
    visible: () => true,
    document: { title: 'Article', body: root },
    location: { href: 'https://x.com/example/article/1' },
  });
  assert.match(payload.text, /Published X article body/);
  assert.doesNotMatch(payload.text, /Unsent private draft/);
  const longRoot = new Element('ARTICLE', [text('x'.repeat(220000))]);
  const capped = vm.runInNewContext(`${functionSource}; snapshot(root)`, {
    root: longRoot,
    Element,
    Node: { TEXT_NODE: 3 },
    host: {},
    blocked: 'input,textarea,select',
    visible: () => true,
    document: { title: 'Article', body: longRoot },
    location: { href: 'https://example.com/article' },
  });
  assert.equal(capped.truncated, true);
  assert.ok(capped.text.length < 181000);

  let siblingsRead = 0;
  const manySiblings = new Element('ARTICLE', {
    *[Symbol.iterator]() {
      for (let index = 0; index < 50000; index++) {
        siblingsRead++;
        yield text('item');
      }
    },
  });
  const bounded = vm.runInNewContext(`${functionSource}; snapshot(root)`, {
    root: manySiblings,
    Element,
    Node: { TEXT_NODE: 3 },
    host: {},
    blocked: 'input,textarea,select',
    visible: () => true,
    document: { title: 'Article', body: manySiblings },
    location: { href: 'https://example.com/article' },
  });
  assert.equal(bounded.truncated, true);
  assert.equal(siblingsRead, 12000);
});

test('existing page selection bypasses both picking and full-page capture', async () => {
  for (const type of ['pick', 'page']) {
    const context = worker('Selected article passage');
    const response = await context.message({ type }, panel);
    assert.equal(response.ok, true);
    assert.equal(response.payload.text, 'Selected article passage');
    assert.equal(
      context.calls.filter((call) => call[0] === 'inject').length,
      1,
    );
    assert.equal(
      context.calls.some((call) => call[0] === 'send'),
      false,
    );
  }
});

test('whole-page capture uses the DOM source without requesting a debugging session', async () => {
  const payload = { text: 'Semantic page text', images: [], truncated: false };
  const context = worker('', payload);
  const response = await context.message({ type: 'page' }, panel);
  assert.equal(response.ok, true);
  assert.deepEqual(response.payload, payload);
  assert.ok(
    context.calls.some(
      (call) => call[0] === 'inject' && call[1].files?.includes('source.js'),
    ),
  );
  assert.ok(
    context.calls.some((call) => call[0] === 'send' && call[2].type === 'page'),
  );
  const manifest = JSON.parse(
    await readFile(
      new URL('../../extension/manifest.json', import.meta.url),
      'utf8',
    ),
  );
  assert.equal(manifest.permissions.includes('debugger'), false);
});
