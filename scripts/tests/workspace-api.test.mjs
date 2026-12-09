/**
 * @created 2026-11-26
 * @description 验证自定义 API 地址、授权范围及模型发现
 * @author yunhungo
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discoverModels, resolveApiBaseURL, sameKeyEndpoint } from '../../extension/api-keys.js';
import { readModelCatalog } from '../../extension/model-catalog.js';

test('model discovery preserves supported reasoning levels from the service', () => {
  const levels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  const [model] = readModelCatalog({ data: [{
    id: 'gateway-model',
    effort: { supported_levels: [...levels, 'unknown', 'xhigh'] },
  }] });
  assert.deepEqual(model.levels, levels);
});

test('API addresses preserve preset URLs and normalize custom bases', () => {
  assert.equal(resolveApiBaseURL('deepseek', 'https://example.com/v1'), 'https://api.deepseek.com');
  assert.equal(resolveApiBaseURL('doubao'), 'https://ark.cn-beijing.volces.com/api/v3');
  assert.equal(resolveApiBaseURL('custom', 'https://example.com:9443/tenant/v1///'), 'https://example.com:9443/tenant/v1');
  assert.equal(resolveApiBaseURL('custom', 'http://localhost:11434/v1/'), 'http://localhost:11434/v1');
  for (const address of ['https://key@example.com/v1', 'https://example.com/v1?key=test',
    'https://example.com/v1#fragment', 'http://example.com/v1', 'file:///tmp/v1']) {
    assert.equal(resolveApiBaseURL('custom', address), '');
  }
});

function recordPermissions(t) {
  const authorized = [];
  const oldChrome = globalThis.chrome;
  globalThis.chrome = { permissions: {
    async request(permission) {
      authorized.push(permission);
      return true;
    },
  } };
  t.after(() => {
    if (oldChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = oldChrome;
  });
  return authorized;
}

test('model discovery requests only the configured origin and reads namespaced identifiers', async (t) => {
  const authorized = recordPermissions(t);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, options });
    return Response.json({ data: [{ id: 'org/model:free', name: 'Model' }] });
  });

  const values = { provider: 'custom', baseURL: 'https://example.com:9443/tenant/v1/', secret: 'test-key' };
  const models = await discoverModels(values, new AbortController().signal);
  assert.deepEqual(models, [{ id: 'org/model:free', label: 'Model', levels: [] }]);
  assert.deepEqual(authorized, [{ origins: ['https://example.com:9443/*'] }]);
  assert.equal(requests[0].url, 'https://example.com:9443/tenant/v1/models');
  assert.equal(requests[0].options.headers.Authorization, 'Bearer test-key');
  assert.equal(requests[0].options.redirect, 'error');

  await discoverModels({ ...values, secret: '' }, new AbortController().signal);
  assert.equal(requests[1].options.headers, undefined);
  await assert.rejects(
    discoverModels({ ...values, baseURL: 'http://example.com/v1' }, new AbortController().signal),
    /HTTPS/,
  );
  assert.equal(authorized.length, 2);
  assert.equal(requests.length, 2);
});

test('model discovery uses native authentication and follows the protocol cursor', async (t) => {
  const authorized = recordPermissions(t);
  const requests = [];
  const baseURL = 'https://example.com/proxy/v1';
  t.mock.method(globalThis, 'fetch', async (href, options) => {
    const url = new URL(href);
    requests.push({ url, headers: options.headers });
    if (options.headers['x-api-key']) {
      return url.searchParams.has('after_id')
        ? Response.json({ data: [{ id: 'model-b', display_name: 'Claude B' }] })
        : Response.json({ data: [{ id: 'model-a', display_name: 'Claude A' }], has_more: true, last_id: 'model-a' });
    }
    return url.searchParams.has('pageToken')
      ? Response.json({ models: [{ name: 'models/model-b', displayName: 'Gemini B', supportedGenerationMethods: ['generateContent'] }] })
      : Response.json({ models: [
        { name: 'models/model-a', displayName: 'Gemini A', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/embedding', supportedGenerationMethods: ['embedContent'] },
      ], nextPageToken: 'next/page' });
  });

  for (const [provider, labels] of [['anthropic', ['Claude A', 'Claude B']], ['google', ['Gemini A', 'Gemini B']]]) {
    const models = await discoverModels({ provider, baseURL, secret: 'test-key' }, new AbortController().signal);
    assert.deepEqual(models.map(({ id, label }) => [id, label]), [['model-a', labels[0]], ['model-b', labels[1]]]);
  }
  assert.deepEqual(authorized, Array.from({ length: 2 }, () => ({ origins: ['https://example.com/*'] })));
  assert.deepEqual(requests[0].headers, { 'x-api-key': 'test-key', 'anthropic-version': '2023-06-01' });
  assert.equal(requests[1].url.searchParams.get('after_id'), 'model-a');
  assert.deepEqual(requests[2].headers, { 'x-goog-api-key': 'test-key' });
  assert.equal(requests[3].url.searchParams.get('pageToken'), 'next/page');
  assert.ok(requests.every(({ url }) => url.origin === 'https://example.com' && !url.href.includes('test-key')));
});

test('stored credentials follow compatible requests only at the same API base', () => {
  const saved = { provider: 'custom', baseURL: 'https://example.com/tenant/v1' };
  for (const provider of ['custom', 'openai']) {
    assert.ok(sameKeyEndpoint(saved, provider, saved.baseURL + '/'));
    assert.equal(sameKeyEndpoint(saved, provider, 'https://example.com/other/v1'), false);
    assert.equal(sameKeyEndpoint(saved, provider, 'https://other.example.com/tenant/v1'), false);
  }
  assert.equal(sameKeyEndpoint(saved, 'anthropic', saved.baseURL), false);
  assert.equal(sameKeyEndpoint(undefined, 'custom', saved.baseURL), false);
  assert.equal(sameKeyEndpoint({ provider: 'custom' }, 'custom', ''), false);
  assert.ok(sameKeyEndpoint({ provider: 'deepseek' }, 'deepseek', ''));
});

test('an xRouter virtual key survives an explicit Messages protocol switch at the same base', () => {
  const baseURL = 'https://example.com/router/v1';
  const secret = 'xr_' + 'a'.repeat(43);
  assert.ok(sameKeyEndpoint({ provider: 'custom', baseURL, secret }, 'anthropic', baseURL + '/'));
  assert.ok(sameKeyEndpoint({ provider: 'anthropic', baseURL, hasXRouterKey: true }, 'custom', baseURL));
  assert.equal(sameKeyEndpoint({ provider: 'custom', baseURL, secret: 'another-key' }, 'anthropic', baseURL), false);
  assert.equal(sameKeyEndpoint({ provider: 'custom', baseURL, secret }, 'anthropic', 'https://example.com/v1'), false);
  assert.equal(sameKeyEndpoint({ provider: 'custom', baseURL, secret }, 'anthropic', 'https://other.example.com/router/v1'), false);
  assert.equal(sameKeyEndpoint({ provider: 'custom', baseURL, secret }, 'google', baseURL), false);
});
