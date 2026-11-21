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
const providers = JSON.parse(await readFile(new URL('../../shared/providers.json', import.meta.url), 'utf8'));
const desktop = JSON.parse(await readFile(new URL('../../src-tauri/capabilities/default.json', import.meta.url), 'utf8'));

function desktopPage(host) {
  const listeners = {};
  const calls = [];
  let selection = 'None';
  const window = {
    __DEEPSEEK_GLASS__: { enabled: false },
    __TAURI_INTERNALS__: {
      invoke(command, args) {
        calls.push([command, args.label]);
        return Promise.resolve();
      },
    },
    addEventListener(name, callback) { listeners[name] = callback; },
    getSelection: () => ({ type: selection }),
  };
  window.top = window;
  vm.runInNewContext(adapter, {
    window,
    location: { hostname: host, protocol: 'https:' },
    document: { readyState: 'loading', addEventListener() {} },
  });
  return {
    calls,
    select() { selection = 'Range'; },
    click({ y = 10, control = false, trusted = true, button = 0 } = {}) {
      let prevented = false;
      listeners.mousedown?.({
        isTrusted: trusted, button, clientY: y, target: { closest: () => control },
        preventDefault() { prevented = true; },
      });
      return prevented;
    },
  };
}

test('the ChatGPT title area drags without intercepting interactive or synthetic input', () => {
  const page = desktopPage('chatgpt.com');
  assert.equal(page.click(), true);
  assert.deepEqual(page.calls, [['plugin:window|start_dragging', 'main']]);
  assert.equal(page.click({ control: true }), false);
  assert.equal(page.click({ y: 29 }), false);
  assert.equal(page.click({ trusted: false }), false);
  assert.equal(page.click({ button: 2 }), false);
  page.select();
  assert.equal(page.click(), false);
  assert.equal(page.calls.length, 1);
});

test('all catalog providers support dragging, and external origins do not', () => {
  for (const host of providers.flatMap(({ hosts }) => hosts)) {
    assert.equal(desktopPage(host).click(), true, host);
    assert.ok(desktop.remote.urls.includes(`https://${host}/*`), host);
  }
  assert.equal(desktopPage('accounts.google.com').click(), false);
  assert.equal(desktopPage('chatgpt.com.example.org').click(), false);
});

function deferredSurface({ hostname, pathname = '/', search = '', glass = true }) {
  let domReady;
  let style;
  const markers = new Set();
  const window = {
    __DEEPSEEK_GLASS__: { enabled: glass },
    addEventListener() {},
  };
  window.top = window;
  const document = {
    readyState: 'loading',
    documentElement: null,
    body: null,
    head: { append(node) { style = node.textContent; } },
    addEventListener(event, callback) {
      assert.equal(event, 'DOMContentLoaded');
      domReady = callback;
    },
    createElement: () => ({}),
    querySelectorAll: () => [],
  };
  vm.runInNewContext(adapter, {
    window,
    document,
    location: { hostname, protocol: 'https:', pathname, search },
    URLSearchParams,
    matchMedia: () => ({ matches: false }),
    MutationObserver: class { observe() {} },
  });
  return {
    markers,
    get style() { return style; },
    ready() {
      document.body = { children: [] };
      document.documentElement = {
        toggleAttribute(name, active) {
          if (active) markers.add(name);
        },
      };
      domReady();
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
