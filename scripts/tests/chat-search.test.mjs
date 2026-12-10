/**
 * @created 2026-11-27
 * @description 用真实服务商适配器验证搜索请求、流式引用和普通聊天的隔离
 * @author yunhungo
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';
import { sourceAlias } from '../source-alias.mjs';

const server = await createServer({
  configFile: false, server: { middlewareMode: true, ws: false, hmr: false, watch: null },
  resolve: { alias: sourceAlias },
  optimizeDeps: { noDiscovery: true, include: [] },
});
after(() => server.close());
const { createAgent } = await server.ssrLoadModule('/extension/workspace/agent.ts');
const { thinkingLevels } = await server.ssrLoadModule('/extension/workspace/config.ts');
const { supportsWebSearch } = await server.ssrLoadModule('/extension/workspace/provider-capabilities.ts');
const citation = { title: '公告', url: 'https://example.org/news', start_index: 0, end_index: 2 };

function responseStream(chunks) {
  return new Response(chunks.map((chunk) => 'data: ' + JSON.stringify(chunk) + '\n\n').join(''), {
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

test('DeepSeek Flash Messages keeps thinking controls and sends their selection with hosted search', async (t) => {
  const connection = { provider: 'anthropic', model: 'deepseek-flash' };
  const requests = [];
  assert.deepEqual(thinkingLevels(connection, [{ id: connection.model, levels: [], levelsExplicitlyEmpty: true }]),
    ['off', 'low', 'high', 'max']);
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ path: new URL(url).pathname, body: JSON.parse(init.body) });
    return responseStream([
      { type: 'message_start', message: { id: 'msg_1', type: 'message', model: connection.model, role: 'assistant',
        content: [], usage: { input_tokens: 1, output_tokens: 0 }, stop_reason: null, stop_sequence: null } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '回答' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } },
      { type: 'message_stop' },
    ]);
  });
  for (const effort of ['off', 'high']) {
    const agent = await createAgent({ connection, effort, baseURL: 'https://example.org/v1', source: null,
      serviceTier: 'auto', usePageSelection: false, webSearch: true }, 'fixture-key');
    const result = await agent.stream({ prompt: '查一查' });
    assert.equal(await result.text, '回答');
  }
  const [off, high] = requests;
  for (const request of requests) {
    assert.equal(request.path, '/v1/messages');
    assert.ok(request.body.tools.some(({ type }) => type === 'web_search_20250305'));
  }
  assert.deepEqual(off.body.thinking, { type: 'disabled' });
  assert.equal(off.body.output_config, undefined);
  assert.deepEqual(high.body.thinking, { type: 'enabled', budget_tokens: 1024 });
  assert.deepEqual(high.body.output_config, { effort: 'high' });
});

for (const provider of ['openai', 'custom', 'anthropic']) {
  for (const webSearch of [true, false]) {
    test(provider + ' hosted search ' + (webSearch ? 'enabled' : 'disabled'), async (t) => {
      let target;
      let body;
      t.mock.method(globalThis, 'fetch', async (input, init) => {
        target = new URL(input);
        body = JSON.parse(init.body);
        if (provider === 'openai') return responseStream([
          { type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'msg_1' } },
          { type: 'response.output_text.delta', item_id: 'msg_1', delta: '回答' },
          ...(webSearch ? [{ type: 'response.output_text.annotation.added', annotation: { type: 'url_citation', ...citation } }] : []),
          { type: 'response.output_item.done', output_index: 0, item: { type: 'message', id: 'msg_1' } },
          { type: 'response.completed', response: {} },
        ]);
        if (provider === 'custom') return responseStream([{ choices: [{ index: 0, delta: { content: '回答',
          ...(webSearch && { annotations: [{ type: 'url_citation', url_citation: citation }] }),
        }, finish_reason: 'stop' }] }]);
        return responseStream([
          { type: 'message_start', message: { id: 'msg_1', type: 'message', model: 'claude', role: 'assistant',
            content: [], usage: { input_tokens: 1, output_tokens: 0 }, stop_reason: null, stop_sequence: null } },
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '回答' } },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } },
          { type: 'message_stop' },
        ]);
      });
      const agent = await createAgent({ connection: { provider, model: 'gateway-model' }, baseURL: 'https://example.org/v1',
        source: null, effort: 'off', serviceTier: 'auto', usePageSelection: false, webSearch }, 'fixture-key');
      const result = await agent.stream({ prompt: '提问' });
      const parts = [];
      for await (const part of result.fullStream) {
        if (part.type === 'error') throw part.error;
        parts.push(part);
      }
      assert.equal(target.pathname, '/v1/' + ({ custom: 'chat/completions', openai: 'responses', anthropic: 'messages' })[provider]);
      assert.ok(parts.some((part) => part.type === 'text-delta' && part.text === '回答'));
      const tools = body.tools ?? [];
      if (provider === 'custom') assert.deepEqual(body.web_search_options, webSearch ? {} : undefined);
      else assert.equal(tools.some((tool) => tool.type.startsWith('web_search')), webSearch);
      if (webSearch && provider === 'openai') assert.ok(body.tool_choice === 'auto' || body.tool_choice === undefined);
      if (provider !== 'anthropic') assert.equal(parts.some((part) => part.type === 'source' && part.url === citation.url), webSearch);
    });
  }
}

const custom = { connection: { provider: 'custom', model: 'gpt-6.2-sol' }, baseURL: 'https://example.org/v1',
  source: null, keyId: 'fixture', effort: 'low', serviceTier: 'priority', usePageSelection: false, webSearch: true };
const incompatible = { error: { message: "Unknown parameter: 'web_search_options'.", param: 'web_search_options', code: 'unknown_parameter' } };

for (const [provider, model, effort] of [
  ['deepseek', 'deepseek-flash', 'off'], ['deepseek', 'deepseek-flash', 'high'],
  ['custom', 'deepseek-flash', 'off'], ['custom', 'deepseek/deepseek-flash', 'high'],
]) {
  test(`${provider} ${model} ${effort} uses the DeepSeek tool and streams sources without local tool calls`, async (t) => {
    const connection = { provider, model };
    const searching = { index: 0, id: 'srvtoolu_s_00_example', type: 'deepseek_web_search',
      kind: effort === 'off' ? 'search' : 'deep_search', action: { type: 'search', queries: ['最新采访'] } };
    const sources = [{ type: 'url', url: citation.url, title: citation.title },
      { type: 'url', url: 'https://example.org/uncited', title: '未被引用的搜索结果' }];
    const completed = { ...searching, status: 'completed', sources };
    const annotations = [
      { type: 'url_citation', url_citation: { ...citation, title: null } },
      { type: 'url_citation', url_citation: citation },
      { type: 'url_citation', url_citation: { ...citation, url: 'javascript:alert(0)' } },
    ];
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      requests.push({ url: new URL(input), body: JSON.parse(init.body) });
      return responseStream([
        { choices: [{ index: 0, delta: { reasoning_content: effort === 'off' ? '' : '思考' } }] },
        { choices: [{ index: 0, delta: null, server_tool_event: { type: 'step_reasoning_done', step: 0 } }] },
        { choices: [{ index: 0, server_tool_event: { type: 'call_started', step: 0, call: searching } }] },
        { choices: [{ index: 0, delta: {}, server_tool_event: { type: 'call_completed', step: 0, call: completed } }] },
        { choices: [{ index: 0, delta: { content: '采访报道' } }] },
        { choices: [{ index: 0, delta: { annotations, server_tool_calls: [{ index: 0, calls: [completed] }] },
          finish_reason: 'stop' }], usage: { server_tool_use: { tool_search: 1 } } },
      ]);
    });
    const baseURL = provider === 'deepseek' ? 'https://api.deepseek.com' : custom.baseURL;
    const agent = await createAgent({ ...custom, baseURL, connection, effort, source: { id: 7, url: citation.url },
      usePageSelection: true }, 'fixture-key');
    const result = await agent.stream({ prompt: '你能联网搜索马斯克最新的采访吗？' });
    const parts = [];
    for await (const part of result.fullStream) {
      if (part.type === 'error') throw part.error;
      parts.push(part);
    }
    assert.equal(supportsWebSearch(connection), true);
    assert.equal(requests.length, 1);
    const [{ url, body }] = requests;
    assert.equal(url.href, baseURL + '/chat/completions');
    assert.deepEqual(body.tools.filter((entry) => entry.type !== 'function'),
      [{ type: 'deepseek_web_search' }, { type: 'deepseek_read_url' }]);
    assert.deepEqual(body.tools.filter((entry) => entry.type === 'function').map((entry) => entry.function.name),
      effort === 'off' ? ['readPage'] : []);
    assert.equal(body.tool_choice === 'auto' || body.tool_choice === undefined, true);
    assert.equal(body.web_search_options, undefined);
    assert.deepEqual(body.thinking, { type: effort === 'off' ? 'disabled' : 'enabled' });
    assert.equal(body.reasoning_effort, effort === 'off' ? undefined : effort);
    assert.equal(parts.some((part) => part.type === 'tool-call' || part.type === 'tool-approval-request'), false);
    assert.equal(parts.some((part) => part.type === 'text-delta' && part.text === '采访报道'), true);
    assert.deepEqual(parts.filter((part) => part.type === 'source').map(({ url, title }) => [url, title]),
      [[citation.url, citation.title]]);
    assert.equal(await result.finishReason, 'stop');
  });
}

test('Chat Completions search stays off for unsupported DeepSeek models and Doubao', async (t) => {
  const bodies = [];
  t.mock.method(globalThis, 'fetch', async (_input, init) => {
    bodies.push(JSON.parse(init.body));
    return responseStream([{ choices: [{ delta: { content: '回答' }, finish_reason: 'stop' }] }]);
  });
  for (const connection of [
    { provider: 'deepseek', model: 'deepseek-v4-pro' }, { provider: 'custom', model: 'deepseek-v4-pro' },
    { provider: 'custom', model: 'deepseek/deepseek-r1' }, { provider: 'doubao', model: 'deepseek-flash' },
  ]) {
    assert.equal(supportsWebSearch(connection), false);
    const agent = await createAgent({ ...custom, connection }, 'fixture-key');
    assert.equal(await (await agent.stream({ prompt: '提问' })).text, '回答');
    assert.equal(bodies.at(-1).tools?.length ?? 0, 0);
    assert.equal(bodies.at(-1).web_search_options, undefined);
  }
});

for (const provider of ['deepseek', 'custom']) {
  test(`${provider} Chat Completions requires a completion signal and retains real stream errors`, async (t) => {
    const options = { ...custom, connection: { provider, model: 'deepseek-flash' }, effort: 'off' };
    const text = { choices: [{ delta: { content: '实际回答' } }] };
    const usage = { choices: [], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } };
    const event = { server_tool_event: { type: 'call_started', step: 0,
      call: { id: 'search-fixture', type: 'deepseek_web_search', action: { type: 'search', query: '测试' } } } };
    const failure = { choices: [], error: { message: 'upstream generation failed', type: 'api_error' } };
    const cases = [
      { chunks: [event, text, usage], done: true, expected: 'other' },
      { chunks: [text, usage], done: false, expected: 'invalid-data' },
      { chunks: [usage], done: true, expected: 'invalid-data' },
      { chunks: [text, { choices: [{ delta: { tool_calls: [
        { index: 0, id: 'pending', function: { name: 'readPage', arguments: '{' } },
      ] }, finish_reason: null }] }], done: true,
        expected: 'invalid-data' },
      { chunks: [text, failure], done: false, expected: 'upstream generation failed' },
      { chunks: [text, { choices: [], error: { message: 123 } }], done: false, expected: 'validation' },
      { chunks: [text, { type: 'message_stop' }], done: true, expected: 'validation' },
    ];
    const { InvalidResponseDataError, TypeValidationError } = await import('ai');
    for (const { chunks, done, expected } of cases) {
      const mocked = t.mock.method(globalThis, 'fetch', async () => new Response(
        chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + (done ? 'data: [DONE]\n\n' : ''),
        { headers: { 'content-type': 'text/event-stream' } },
      ));
      const agent = await createAgent(options, 'fixture-key');
      const result = await agent.stream({ prompt: '请联网查询', onError() {} });
      const parts = [];
      for await (const part of result.fullStream) parts.push(part);
      const errors = parts.filter(({ type }) => type === 'error').map(({ error }) => error);
      if (expected === 'other') {
        assert.deepEqual(errors, []);
        assert.equal(await result.finishReason, 'other');
        assert.equal((await result.usage).totalTokens, 8);
        assert(parts.some((part) => part.type === 'raw' && part.rawValue.updates?.[0]?.queries?.[0] === '测试'));
      } else if (expected === 'invalid-data') {
        assert(errors.some((error) => InvalidResponseDataError.isInstance(error)));
      } else if (expected === 'validation') {
        assert(errors.some((error) => TypeValidationError.isInstance(error)));
      } else {
        assert(errors.some((error) => error.message === expected));
      }
      mocked.mock.restore();
    }
  });
}

test('unsupported search falls back once on the same connection and preserves normal request options', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    calls.push({ url: String(input), headers: [...new Headers(init.headers)], body: JSON.parse(init.body) });
    if (calls.length === 1) return Response.json(incompatible, { status: 400 });
    return responseStream([{ choices: [{ index: 0, delta: { content: '普通回复' }, finish_reason: 'stop' }] }]);
  });
  let rejected = 0;
  const agent = await createAgent(custom, 'fixture-key', () => rejected++);
  const result = await agent.stream({ prompt: '提问' });
  assert.equal(await result.text, '普通回复');
  assert.equal(rejected, 1);
  assert.equal(calls.length, 2);
  const [first, plain] = calls;
  assert.equal(first.url, plain.url);
  assert.deepEqual(first.headers, plain.headers);
  assert.deepEqual(first.body.web_search_options, {});
  assert.equal(plain.body.web_search_options, undefined);
  assert.match(first.body.messages[0].content, /^用用户的语言回答。需要时效信息/);
  assert.equal(plain.body.messages[0].content, '用用户的语言回答。本轮没有联网搜索工具。需要实时资料时请说明限制，不能声称已联网查证。');
  assert.deepEqual(plain.body.messages.slice(1), first.body.messages.slice(1));
  for (const field of ['model', 'reasoning_effort', 'service_tier', 'max_completion_tokens'])
    assert.equal(plain.body[field], first.body[field]);
});

for (const [status, error] of [
  [401, incompatible], [403, incompatible], [429, incompatible], [500, incompatible],
  [400, { error: { message: 'maximum context length exceeded' } }],
  [422, { error: { message: 'unsupported reasoning_effort with web_search_options', param: 'reasoning_effort' } }],
  [400, { error: { message: 'web search quota is not available' } }],
]) {
  test('preserves HTTP ' + status + ' ' + error.error.message, async (t) => {
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(error, { status }));
    const agent = await createAgent(custom, 'fixture-key', () => assert.fail('unexpected fallback'));
    const result = await agent.stream({ prompt: '提问', onError() {} });
    const parts = [];
    for await (const part of result.fullStream) parts.push(part);
    assert.ok(parts.some((part) => part.type === 'error'));
    assert.equal(fetch.mock.callCount(), 1);
  });
}

test('a failure after text starts does not replay the request', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => responseStream([
    { choices: [{ index: 0, delta: { content: '已收到' }, finish_reason: null }] },
    incompatible,
  ]));
  const agent = await createAgent(custom, 'fixture-key', () => assert.fail('unexpected fallback'));
  const result = await agent.stream({ prompt: '提问', onError() {} });
  const parts = [];
  for await (const part of result.fullStream) parts.push(part);
  assert.equal(parts.filter((part) => part.type === 'text-delta').length, 1);
  assert.ok(parts.some((part) => part.type === 'error'));
  assert.equal(fetch.mock.callCount(), 1);
});

test('legacy chats default to search and an explicit opt-out survives history parsing', async () => {
  const { parseHistory, historyPrefix } = await server.ssrLoadModule('/extension/workspace/conversation-history.ts');
  const id = crypto.randomUUID();
  const record = { id, revision: crypto.randomUUID(), updated: 1, title: '旧会话', connection: custom.connection,
    messages: [{ id: 'user', role: 'user', parts: [{ type: 'text', text: '你好' }] }] };
  assert.equal(parseHistory(historyPrefix + id, record).webSearch, true);
  assert.equal(parseHistory(historyPrefix + id, { ...record, webSearch: false }).webSearch, false);
});

for (const provider of ['openai', 'anthropic']) {
  test(provider + ' removes only the incompatible hosted search tool before retrying', async (t) => {
    const bodies = [];
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      if (bodies.length === 1) return Response.json({ error: { type: 'invalid_request_error', message: 'web_search is not supported by this model' } }, { status: 400 });
      return Response.json({ error: { type: 'authentication_error', message: 'Rejected test credential' } }, { status: 401 });
    });
    const agent = await createAgent({ ...custom, connection: { provider, model: 'fixture' }, usePageSelection: true,
      source: { host: 'example.org', tabId: 7 }, effort: 'off', serviceTier: 'auto' }, 'fixture-key');
    const result = await agent.stream({ prompt: '提问', onError() {} });
    const parts = [];
    for await (const part of result.fullStream) parts.push(part);
    const failure = parts.find((part) => part.type === 'error');
    assert.equal(failure?.error.statusCode, 401);
    assert.equal(bodies.length, 2);
    assert.ok(bodies[0].tools.some((tool) => tool.type.startsWith('web_search')));
    assert.deepEqual(bodies[1].tools.map((tool) => tool.name), ['readPage']);
  });
}
