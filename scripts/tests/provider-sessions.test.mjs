/**
 * @created 2026-11-18
 * @description 验证服务标签页复用、会话恢复及国内外路由的隔离
 * @author yunhungo
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createProviderSessions } from '../../extension/provider-sessions.js';
import { restorableUrl } from '../../shared/provider-routes.js';

const providers = JSON.parse(await readFile(new URL('../../shared/providers.json', import.meta.url), 'utf8'));
const manifest = JSON.parse(await readFile(new URL('../../extension/manifest.json', import.meta.url), 'utf8'));

test('an official chat tab keeps its URL per provider and source even after closing', async () => {
  const data = {};
  const tabs = new Map([[4, { windowId: 1 }], [9, { windowId: 2 }]]);
  const visits = [];
  const calls = {};
  const sessions = createProviderSessions({
    storage: { session: {
      get: async (key) => ({ [key]: data[key] }),
      set: async (values) => Object.assign(data, values),
      remove: async (keys) => keys.forEach((key) => delete data[key]),
    } },
    permissions: { contains: async () => true },
    tabs: {
      onUpdated: { addListener: (listen) => { calls.updated = listen; } },
      onRemoved: { addListener: (listen) => { calls.removed = listen; } },
      get: async (id) => tabs.get(id),
      update: async (id) => { visits.push(['reused', id]); },
      create: async ({ url, openerTabId }) => {
        const tab = { id: 100 + visits.length, windowId: 1, url };
        visits.push([openerTabId, url]);
        tabs.set(tab.id, tab);
        return tab;
      },
    },
    windows: { update: async () => {} },
  }, providers, restorableUrl);

  await sessions.open(4, 'doubao');
  const href = 'https://www.doubao.com/chat/123456';
  tabs.get(100).url = `${href}?access_token=discarded`;
  calls.updated(100, { url: tabs.get(100).url }, tabs.get(100));
  await sessions.open(4, 'doubao');
  assert.deepEqual(visits[0], [4, 'https://www.doubao.com/chat/']);
  assert.deepEqual(visits.at(-1), ['reused', 100]);
  assert.equal(await sessions.sourceFor(100), 4);

  tabs.delete(100);
  calls.removed(100);
  await sessions.open(4, 'qwen-cn');
  await sessions.open(9, 'doubao');
  await sessions.open(4, 'doubao');
  assert.deepEqual(visits.slice(-3), [
    [4, 'https://www.qianwen.com/'],
    [9, 'https://www.doubao.com/chat/'],
    [4, href],
  ]);
});

test('Doubao link restoration uses optional permissions for the official hosts', () => {
  const doubao = providers.find(({ id }) => id === 'doubao');
  for (const host of doubao.hosts) {
    const origin = `https://${host}/*`;
    assert.ok(manifest.optional_host_permissions.includes(origin), origin);
    assert.ok(!manifest.host_permissions.includes(origin), origin);
  }
  assert.equal(restorableUrl(doubao, 'https://www.doubao.com/auth/callback'), null);
  assert.equal(restorableUrl(doubao, 'https://www.doubao.com.example.org/chat/123'), null);
});

test('Google restores AI search only, and transient login URLs are excluded', () => {
  const google = providers.find(({ id }) => id === 'google-ai');
  assert.equal(restorableUrl(google, 'https://www.google.com/search?q=ordinary'), null);
  assert.equal(restorableUrl(google, 'https://www.google.com/search?udm=50&q=hello&code=abc'),
    'https://www.google.com/search?udm=50&q=hello');
  const chat = providers.find(({ id }) => id === 'chatgpt');
  assert.equal(restorableUrl(chat, 'https://chatgpt.com/auth/callback'), null);
  assert.equal(restorableUrl(chat, 'https://chatgpt.com.example.org/c/123'), null);
});

test('native split keeps the source at the right and reuses chat tabs on the left', async () => {
  const source = { id: 1, active: true, index: 2, windowId: 3, pinned: false, groupId: -1, splitViewId: -1 };
  const tabs = new Map([[source.id, source]]);
  const values = {};
  const launches = [];
  const pairs = [];
  let nextId = 2;
  let splitId = 10;
  function pair([chat, page]) {
    pairs.push([chat, page]);
    tabs.get(chat).splitViewId = splitId;
    tabs.get(page).splitViewId = splitId++;
  }
  const sessions = createProviderSessions({
    permissions: { contains: async () => false },
    storage: {
      session: {
        get: async (key) => ({ [key]: values[key] }),
        set: async (patch) => Object.assign(values, patch),
      },
    },
    tabs: {
      onUpdated: { addListener() {} },
      onRemoved: { addListener() {} },
      get: async (id) => tabs.get(id),
      query: async () => [...tabs.values()],
      update: async () => { assert.fail('the chat stole focus from the active source'); },
      move: async (id, { index }) => { tabs.get(id).index = index; },
      create: async ({ url, active, index, splitWithTabId, windowId }) => {
        assert.equal(active, false);
        assert.equal(splitWithTabId, source.id);
        assert.equal(index, source.index);
        assert.equal(windowId, source.windowId);
        launches.push(url);
        const id = nextId++;
        const tab = { ...source, id, url };
        tabs.set(id, tab);
        pair([id, source.id]);
        return tab;
      },
      createSplit: async (ids) => pair(ids),
      unsplit: async (id) => {
        for (const tab of tabs.values()) if (tab.splitViewId === id) tab.splitViewId = -1;
      },
    },
    windows: { update: async () => {} },
  }, providers, restorableUrl);

  assert.deepEqual(await sessions.open(1, 'chatgpt', 'split'), { presentation: 'split' });
  await sessions.open(1, 'qwen-cn', 'split');
  await sessions.open(1, 'chatgpt', 'split');
  assert.deepEqual(launches, ['https://chatgpt.com/', 'https://www.qianwen.com/']);
  assert.deepEqual(pairs, [[2, 1], [3, 1], [2, 1]]);
  assert.equal(await sessions.sourceFor(2), 1);

  await sessions.closeSplit(1);
  source.splitViewId = 99;
  assert.deepEqual(await sessions.open(1, 'chatgpt', 'split'), { presentation: null });
  assert.equal(source.splitViewId, 99);
});
