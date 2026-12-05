/**
 * @created 2026-11-18
 * @description 验证豆包官网标签页复用、会话恢复及服务权限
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
  await assert.rejects(sessions.open(4, 'qwen-cn'), /无效的服务/);
  await assert.rejects(sessions.open(4, 'gemini'), /无效的服务/);
  await sessions.open(9, 'doubao');
  await sessions.open(4, 'doubao');
  assert.deepEqual(visits.slice(-2), [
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

test('the extension catalog contains exactly the two independently embedded providers', () => {
  assert.deepEqual(providers.map(({ id }) => id), ['deepseek', 'doubao']);
  const framePolicy = manifest.content_security_policy.extension_pages
    .split(';')
    .map((directive) => directive.trim().split(/\s+/))
    .find(([directive]) => directive === 'frame-src');
  assert.deepEqual(framePolicy, [
    'frame-src',
    "'self'",
    ...providers.map(({ home }) => new URL(home).origin),
  ]);
  const explicitOrigins = [...manifest.host_permissions, ...manifest.optional_host_permissions,
    ...manifest.content_scripts.flatMap(({ matches }) => matches)];
  assert.ok(!explicitOrigins.some((origin) => /^https:\/\/(gemini|accounts)\.google\.com\//.test(origin)));
  const accessible = manifest.web_accessible_resources.flatMap(({ resources }) => resources);
  assert.ok(accessible.includes('workspace.html'));
  assert.ok(!accessible.some((resource) => resource.startsWith('workspace-assets/')));
});

test('extension and desktop fixtures use the same official conversation route contract', async () => {
  const fixtures = JSON.parse(await readFile(new URL('./provider-routes.fixtures.json', import.meta.url), 'utf8'));
  for (const { provider: id, input, expected } of fixtures) {
    const provider = providers.find((item) => item.id === id);
    assert.ok(provider, id);
    assert.equal(restorableUrl(provider, input), expected, input);
    if (expected) assert.equal(restorableUrl(provider, expected), expected);
  }
});

test('route length is limited before and after canonical URL encoding', () => {
  const provider = providers.find(({ id }) => id === 'doubao');
  const base = 'https://www.doubao.com/chat?chatId=';
  const limit = base + 'a'.repeat(8192 - base.length);
  assert.equal(restorableUrl(provider, limit), limit);
  assert.equal(restorableUrl(provider, limit + 'a'), null);
  assert.equal(restorableUrl(provider, base + '字'.repeat(1000)), null);
  assert.equal(restorableUrl(provider, base + '~'.repeat(3000)), null);
});
