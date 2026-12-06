/**
 * @created 2026-12-06
 * @description 验证桌面外链的点击路由、修饰键和站点边界
 * @author yunhungo
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const script = await readFile(new URL('../../src-tauri/scripts/desktop-links.js', import.meta.url), 'utf8');
const providers = (await Promise.all(['shared/providers.json', 'src-tauri/desktop-providers.json'].map(async (file) =>
  JSON.parse(await readFile(new URL('../../' + file, import.meta.url), 'utf8'))))).flat();
const sites = Object.fromEntries(providers.map(({ id, hosts }) => [id, hosts.map((host) => `https://${host}`)]));
const workspace = 'tauri://localhost/workspace.html';
const external = 'https://example.com/reference';

function page(source, { macOS = true, mainFrame = true } = {}) {
  const calls = [];
  const listeners = {};
  const window = {
    addEventListener(type, listener, options) {
      assert.equal(options.capture, true);
      listeners[type] = listener;
    },
    open(...args) { calls.push(['popup', ...args]); },
    webkit: { messageHandlers: {
      dsqOpenExternalLink: {
        postMessage(message) {
          const { href, mode } = JSON.parse(message);
          calls.push([mode, href]);
        },
      },
    } },
  };
  window.top = mainFrame ? window : {};
  class Anchor {
    constructor(href, target, download) {
      this.href = href;
      this.target = target;
      this.download = download;
    }
    hasAttribute(name) {
      return name === 'href' || (name === 'download' && this.download);
    }
  }
  vm.runInNewContext(`${script}(sites, ['accounts.google.com'], workspaceUrl)`, {
    window, sites, workspaceUrl: macOS ? workspace : null,
    HTMLAnchorElement: Anchor, URL, location: new URL(source), document: { baseURI: source },
  });
  return {
    calls,
    click({ href = external, target = '_blank', download = false, type = 'click',
      button = 0, isTrusted = true, defaultPrevented = false, detail = 1, metaKey = true } = {}) {
      let prevented = false;
      let stopped = false;
      listeners[type]?.({
        type, button, isTrusted, defaultPrevented, detail, metaKey,
        composedPath: () => [{}, new Anchor(href, target, download)],
        preventDefault() { prevented = true; },
        stopImmediatePropagation() { stopped = true; },
      });
      assert.equal(stopped, prevented);
      return prevented;
    },
  };
}

test('Command pointer clicks use the background handler on every desktop provider', () => {
  for (const origin of Object.values(sites).flat()) {
    const view = page(origin);
    assert.equal(view.click({ target: '' }), true, origin);
    assert.deepEqual(view.calls, [['background', external]], origin);
  }
});

test('ordinary, keyboard and middle-button clicks use the foreground on macOS', () => {
  const view = page('https://chatgpt.com/');
  for (const click of [{ metaKey: false }, { detail: 0 }, { type: 'auxclick', button: 1 }]) {
    assert.equal(view.click(click), true);
  }
  assert.deepEqual(view.calls, Array(3).fill(['foreground', external]));
});

test('non-macOS provider links retain popup routing', () => {
  const otherPlatform = page('https://chatgpt.com/', { macOS: false });
  assert.equal(otherPlatform.click(), true);
  assert.deepEqual(otherPlatform.calls, [['popup', external, '_blank', 'noopener']]);
});

test('the workspace routes only new-window anchors and shares the click mode policy', () => {
  const view = page(workspace + '?chat=profile#reference');
  assert.equal(view.click({ target: '_BLANK' }), true);
  assert.equal(view.click({ metaKey: false }), true);
  assert.equal(view.click({ target: '' }), false);
  assert.equal(view.click({ detail: 0 }), true);
  assert.deepEqual(view.calls, [['background', external], ['foreground', external], ['foreground', external]]);
  assert.equal(page(workspace, { macOS: false }).click(), false);
});

test('login links, same-site navigation, downloads and synthetic events stay off the bridge', () => {
  const view = page('https://gemini.google.com/app');
  for (const click of [
    { href: 'https://accounts.google.com/ServiceLogin' },
    { href: '/app/dialog' },
    { href: 'file:///tmp/document' },
    { href: 'javascript:void(0)' },
    { download: true },
    { isTrusted: false },
    { defaultPrevented: true },
    { button: 2 },
  ]) {
    assert.equal(view.click(click), false);
  }
  assert.deepEqual(view.calls, []);
  assert.equal(page('https://gemini.google.com/', { mainFrame: false }).click(), false);
  assert.equal(page('https://gemini.google.com.example.com/').click(), false);
  assert.equal(page('tauri://other/workspace.html').click(), false);
});

test('Google redirects still route to the browser', () => {
  const view = page('https://www.google.com/search?udm=50');
  const href = 'https://www.google.com/url?q=https%3A%2F%2Fexample.com';
  assert.equal(view.click({ href }), true);
  assert.deepEqual(view.calls, [['background', href]]);
});
