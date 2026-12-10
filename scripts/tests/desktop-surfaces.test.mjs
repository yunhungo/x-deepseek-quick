/**
 * @created 2026-11-18
 * @description 验证桌面网页拖拽与毛玻璃初始化
 * @author yunhungo
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const adapter = await readFile(new URL('../../src-tauri/scripts/desktop-surfaces.js', import.meta.url), 'utf8');
const providers = (await Promise.all(['shared/providers.json', 'src-tauri/desktop-providers.json'].map(async (file) =>
  JSON.parse(await readFile(new URL('../../' + file, import.meta.url), 'utf8'))))).flat();
const desktop = JSON.parse(await readFile(new URL('../../src-tauri/capabilities/default.json', import.meta.url), 'utf8'));

function desktopPage(host, port = '') {
  const listeners = {};
  const calls = [];
  let selection = 'None';
  const window = {
    __DEEPSEEK_GLASS__: { enabled: false },
    __TAURI_INTERNALS__: {
      invoke(command, args) {
        calls.push([command, args?.label]);
        return Promise.resolve();
      },
    },
    addEventListener(name, callback, options) {
      if (name === 'dblclick') assert.equal(options.capture, true);
      listeners[name] = callback;
    },
    getSelection: () => ({ type: selection }),
  };
  window.top = window;
  vm.runInNewContext(adapter, {
    window,
    location: { hostname: host, protocol: 'https:', port },
    document: { readyState: 'loading', addEventListener() {} },
  });
  return {
    calls,
    select() { selection = 'Range'; },
    click({ y = 10, control = false, dialog = false, trusted = true, button = 0, type = 'mousedown',
      defaultPrevented = false } = {}) {
      let prevented = false;
      listeners[type]?.({
        isTrusted: trusted, button, clientX: 0, clientY: y, defaultPrevented,
        target: { closest: (selector) => control || (dialog && selector.includes('[role="dialog"]')) },
        preventDefault() { prevented = true; },
      });
      return prevented;
    },
    move(x, y = 10, buttons = 1) {
      listeners.mousemove?.({ isTrusted: true, clientX: x, clientY: y, buttons });
    },
    release() { listeners.mouseup?.(); },
  };
}

test('the ChatGPT title area drags without intercepting interactive or synthetic input', () => {
  const page = desktopPage('chatgpt.com');
  assert.equal(page.click(), true);
  page.move(2);
  assert.deepEqual(page.calls, []);
  page.move(6);
  assert.deepEqual(page.calls, [['plugin:window|start_dragging', 'main']]);
  assert.equal(page.click({ control: true }), false);
  assert.equal(page.click({ y: 29 }), false);
  assert.equal(page.click({ trusted: false }), false);
  assert.equal(page.click({ button: 2 }), false);
  page.move(6);
  page.select();
  assert.equal(page.click(), false);
  assert.equal(page.calls.length, 1);
});

test('double-click restores from the top drag area and ignores interactive or synthetic events', () => {
  const page = desktopPage('gemini.google.com');
  const click = (options) => page.click({ ...options, type: 'dblclick' });
  for (let press = 0; press < 2; press++) {
    assert.equal(page.click(), true);
    page.release();
  }
  page.move(10);
  assert.equal(click(), true);
  for (const options of [{ y: -1 }, { y: 28 }, { control: true }, { dialog: true },
    { trusted: false }, { button: 2 }, { defaultPrevented: true }]) {
    assert.equal(click(options), false);
  }
  page.select();
  assert.equal(click(), false);
  assert.deepEqual(page.calls, [['restore_window_layout', undefined]]);
  assert.equal(desktopPage('accounts.google.com').click({ type: 'dblclick' }), false);
  assert.ok(desktop.permissions.includes('allow-restore-window-layout'));
});

test('all catalog providers support dragging, and external origins do not', () => {
  for (const host of providers.flatMap(({ hosts }) => hosts)) {
    const page = desktopPage(host);
    assert.equal(page.click(), true, host);
    page.move(6);
    assert.deepEqual(page.calls, [['plugin:window|start_dragging', 'main']], host);
    assert.ok(desktop.remote.urls.includes(`https://${host}/*`), host);
  }
  assert.equal(desktopPage('accounts.google.com').click(), false);
  assert.equal(desktopPage('chatgpt.com.example.org').click(), false);
});

test('Gemini drags from the title area without grabbing controls or dialogs', () => {
  const page = desktopPage('gemini.google.com');
  assert.equal(page.click({ y: 26 }), true);
  page.move(6, 26);
  assert.equal(page.click({ y: 28 }), false);
  assert.equal(page.click({ control: true }), false);
  assert.equal(page.click({ dialog: true }), false);
  assert.deepEqual(page.calls, [['plugin:window|start_dragging', 'main']]);
  assert.equal(desktopPage('gemini.google.com', '8443').click(), false);
  assert.ok(!desktop.remote.urls.includes('https://accounts.google.com/*'));
});

function deferredSurface({ hostname, pathname = '/', search = '', glass = true, reduced = false, canvas = 'rgb(32, 33, 36)' }) {
  let domReady;
  let style;
  let refresh;
  const listeners = new Map();
  const location = { hostname, protocol: 'https:', pathname, search };
  const markers = new Set();
  const properties = new Map();
  const window = {
    __DEEPSEEK_GLASS__: { enabled: glass },
    addEventListener(event, callback) { listeners.set(event, callback); },
  };
  window.top = window;
  const document = {
    readyState: 'loading',
    documentElement: null,
    body: null,
    head: { append(node) { style = node.textContent; } },
    addEventListener(event, callback) {
      if (event === 'DOMContentLoaded') domReady = callback;
    },
    createElement: () => ({}),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  vm.runInNewContext(adapter, {
    window,
    document,
    location,
    URLSearchParams,
    matchMedia: (query) => ({ matches: reduced && query.includes('reduced-transparency'), addEventListener() {} }),
    requestAnimationFrame(callback) { refresh = callback; return 1; },
    getComputedStyle: () => ({ backgroundColor: canvas }),
    MutationObserver: class { observe() {} },
  });
  return {
    markers, properties,
    get style() { return style; },
    navigate(path) {
      location.pathname = path;
      listeners.get('popstate')();
      refresh();
    },
    ready() {
      document.body = { children: [] };
      document.documentElement = {
        style: { getPropertyValue: (name) => properties.get(name), setProperty: (name, value) => properties.set(name, value) },
        removeAttribute: (name) => markers.delete(name),
        setAttribute: (name) => markers.add(name),
        toggleAttribute(name, active) {
          if (active) markers.add(name);
          else markers.delete(name);
        },
      };
      domReady?.();
    },
  };
}

test('the glass adapter waits for the document root before applying the surface', () => {
  const page = deferredSurface({ hostname: 'chat.qwen.ai' });
  assert.equal(page.markers.size, 0);
  page.ready();
  assert.ok(page.markers.has('data-dsq-provider-glass'));
});

test('Doubao uses the glass surface only for chat pages', () => {
  const chat = deferredSurface({ hostname: 'www.doubao.com', pathname: '/chat/' });
  chat.ready();
  assert.ok(chat.markers.has('data-dsq-provider-glass'));
  assert.ok(chat.style.includes('#chat-route-main > main[data-container-name="main"]'));
  assert.ok(chat.style.includes('[data-presentation="inline"] > [data-testid="chat_route_layout_leftside_nav"] #flow_chat_sidebar'));
  const login = deferredSurface({ hostname: 'www.doubao.com', pathname: '/login' });
  login.ready();
  assert.equal(login.markers.size, 0);
});

test('only AI Mode uses the compact Google layout, even with glass disabled', () => {
  const host = 'www.google.com.hk';
  const ai = deferredSurface({ hostname: host, pathname: '/search', search: '?udm=50', glass: false });
  ai.ready();
  assert.deepEqual([...ai.markers], ['data-dsq-google-ai']);
  const search = deferredSurface({ hostname: host, pathname: '/search', search: '?q=weather' });
  search.ready();
  assert.equal(search.markers.size, 0);
});

test('Google exposes the glass with a tint from the actual site palette', () => {
  for (const canvas of ['rgb(32, 33, 36)', 'rgb(255, 255, 255)']) {
    const chat = deferredSurface({ hostname: 'www.google.com', pathname: '/search', search: '?udm=50', canvas });
    chat.ready();
    assert.ok(chat.markers.has('data-dsq-google-ai'));
    assert.ok(chat.markers.has('data-dsq-provider-glass'));
    assert.equal(chat.properties.get('--dsq-site-tint'), canvas.replace('rgb(', 'rgba(').replace(')', ', 0.72)'));
  }
});

test('Google preserves the original page if transparency is reduced or the canvas is unknown', () => {
  for (const options of [{ reduced: true }, { canvas: 'rgba(0, 0, 0, 0)' }]) {
    const chat = deferredSurface({ hostname: 'www.google.com', pathname: '/aimode', ...options });
    chat.ready();
    assert.deepEqual([...chat.markers], ['data-dsq-google-ai']);
  }
});

test('Gemini tints only the page canvas with its own light or dark color', () => {
  for (const [path, canvas, tint] of [
    ['/app', 'rgb(250, 249, 249)', 'rgba(250, 249, 249, 0.72)'],
    ['/u/1/app/ab0123456789cdef', 'rgb(0, 0, 0)', 'rgba(0, 0, 0, 0.72)'],
  ]) {
    const page = deferredSurface({ hostname: 'gemini.google.com', pathname: path, canvas });
    page.ready();
    assert.deepEqual([...page.markers], ['data-dsq-provider-glass']);
    assert.equal(page.properties.get('--dsq-site-tint'), tint);
    assert.match(page.style, /html\[data-dsq-provider-glass\] :is\(body\)\{\s*background-color:transparent!important;\s*\}/);
    assert.doesNotMatch(page.style, /data-dsq-provider-shell|data-dsq-google-ai|background-image/);
    page.navigate('/share/ab0123456789');
    assert.equal(page.markers.size, 0);
    page.navigate('/app');
    assert.ok(page.markers.has('data-dsq-provider-glass'));
  }
});

test('Gemini preserves the page without glass on login, reduced transparency or unknown colors', () => {
  for (const options of [
    { hostname: 'accounts.google.com', pathname: '/v3/signin/identifier' },
    { pathname: '/oauth/callback' },
    { glass: false },
    { reduced: true },
    { canvas: 'rgba(0, 0, 0, 0)' },
  ]) {
    const page = deferredSurface({ hostname: 'gemini.google.com', pathname: '/app', ...options });
    page.ready();
    assert.equal(page.markers.size, 0);
  }
});
