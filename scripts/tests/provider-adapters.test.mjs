/**
 * @created 2026-12-05
 * @description 验证协议参数、思考能力和网页选区审批的续跑边界
 * @author yunhungo
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readUIMessageStream } from 'ai';
import { createServer } from 'vite';
import { sourceAlias } from '../source-alias.mjs';

const server = await createServer({
  configFile: false, resolve: { alias: sourceAlias },
  server: { middlewareMode: true, ws: false, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
after(() => server.close());

const { createAgent, createTransport } = await server.ssrLoadModule('/extension/workspace/agent.ts');
const { thinkingLabel, thinkingLevels, supportsFastMode } = await server.ssrLoadModule('/extension/workspace/config.ts');
const { supportsPageSelection } = await server.ssrLoadModule('/extension/workspace/provider-capabilities.ts');
const { prepareAgentMessages } = await server.ssrLoadModule('/extension/workspace/request-context.ts');

const source = { id: 7, url: 'https://example.org/article', host: 'example.org' };
const { createDeepSeekFileCache } = await server.ssrLoadModule('/extension/workspace/deepseek-files.ts');

const openai = { connection: { provider: 'openai', model: 'gpt-6-sol' }, effort: 'high',
  baseURL: 'https://example.org/v1', keyId: 'workspace', webSearch: false, serviceTier: 'auto',
  usePageSelection: true, source };

test('model settings keep catalog priority, provider defaults and legacy fallbacks independent', () => {
  const catalog = [{ id: 'deepseek-v4-pro', levels: ['off', 'medium', 'unknown'] }];
  const deepseek = { provider: 'deepseek', model: 'deepseek-v4-pro' };
  assert.deepEqual(thinkingLevels(deepseek, catalog), ['off', 'medium']);
  assert.deepEqual(thinkingLevels(deepseek, []), ['off', 'low', 'high', 'max']);
  assert.deepEqual(thinkingLevels({ ...deepseek, model: 'constructor' }, []), ['off']);
  assert.deepEqual(thinkingLevels({ provider: 'doubao', model: 'doubao-seed-2-1-lite-260915' }, []),
    ['off', 'low', 'medium', 'high']);
  assert.deepEqual(thinkingLevels(openai.connection, []), ['off', 'none', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(thinkingLevels({ provider: 'anthropic', model: deepseek.model }, catalog), ['off']);
  assert.deepEqual(thinkingLevels({ provider: 'google', model: deepseek.model }, catalog), ['off']);
  assert.equal(thinkingLabel('doubao', 'off'), '快速回答');
  assert.equal(thinkingLabel('custom', 'off'), '自动');
  assert.equal(thinkingLabel('deepseek', 'high'), '高');
  assert.equal(supportsFastMode(openai.connection), true);
  assert.equal(supportsFastMode({ provider: 'deepseek', model: 'gpt-6-sol' }), false);
});

test('DeepSeek Flash uploads a text attachment separately and renews a rejected file reference on retry', async (t) => {
  const calls = [];
  let chatCount = 0;
  const contents = 'This attachment begins and ends here.\n';
  const receipt = { id: 'file-xr-fixture', expires_at: Math.floor(Date.now() / 1000) + 3600 };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const path = new URL(url).pathname;
    const headers = new Headers(init.headers);
    if (path === '/v1/files') {
      const file = init.body.get('file');
      calls.push({ path, authentication: headers.get('authorization'), filename: file.name, text: await file.text() });
      return Response.json(receipt);
    }
    calls.push({ path, beta: headers.get('anthropic-beta'), body: JSON.parse(init.body) });
    chatCount++;
    if (chatCount === 2) {
      return Response.json({ error: { code: 'file_reference_unavailable', message: 'fixture expired' } }, { status: 400 });
    }
    return Response.json({ error: { message: 'fixture request captured' } }, { status: 400 });
  });
  const options = {
    ...openai, connection: { provider: 'anthropic', model: 'deepseek-flash' },
    effort: 'off', webSearch: true, usePageSelection: false, deepSeekFileCache: createDeepSeekFileCache(),
  };
  const messages = [{ role: 'user', content: [
    { type: 'text', text: '看附件并联网查证' },
    { type: 'text', text: `<attachment name="note.txt">\n${contents}\n</attachment>`,
      providerOptions: { dsquick: { filename: 'note.txt', id: 'attachment-fixture' } } },
  ] }];
  for (let turn = 0; turn < 3; turn++) {
    const agent = await createAgent(options, 'fixture-key');
    const stream = await agent.stream({ messages, onError() {} });
    await stream.consumeStream();
  }
  assert.deepEqual(calls.map(({ path }) => path), [
    '/v1/files', '/v1/messages', '/v1/messages', '/v1/files', '/v1/messages',
  ]);
  assert.deepEqual(calls[0], {
    path: '/v1/files', authentication: 'Bearer fixture-key', filename: 'note.txt', text: contents,
  });
  for (const call of calls.filter(({ path }) => path === '/v1/messages')) {
    assert.ok(call.beta.split(',').includes('files-api-2025-04-14'));
    assert.ok(call.body.tools.some((tool) => tool.type === 'web_search_20250305'));
    const documents = call.body.messages[0].content.filter((part) => part.type === 'document');
    assert.deepEqual(documents.map(({ source }) => source), [{ type: 'file', file_id: receipt.id }]);
    assert.ok(!JSON.stringify(call.body).includes(contents.trim()));
  }
});

test('model settings keep catalog priority, provider defaults and legacy fallbacks independent', () => {
  const catalog = [{ id: 'deepseek-v4-pro', levels: ['off', 'medium', 'unknown'] }];
  const deepseek = { provider: 'deepseek', model: 'deepseek-v4-pro' };
  assert.deepEqual(thinkingLevels(deepseek, catalog), ['off', 'medium']);
  assert.deepEqual(thinkingLevels(deepseek, []), ['off', 'low', 'high', 'max']);
  assert.deepEqual(thinkingLevels({ ...deepseek, model: 'constructor' }, []), ['off']);
  assert.deepEqual(thinkingLevels({ provider: 'doubao', model: 'doubao-seed-2-1-lite-260915' }, []),
    ['off', 'low', 'medium', 'high']);
  assert.deepEqual(thinkingLevels(openai.connection, []), ['off', 'none', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(thinkingLevels({ provider: 'anthropic', model: deepseek.model }, catalog), ['off']);
  assert.deepEqual(thinkingLevels({ provider: 'google', model: deepseek.model }, catalog), ['off']);
  assert.equal(thinkingLabel('doubao', 'off'), '快速回答');
  assert.equal(thinkingLabel('custom', 'off'), '自动');
  assert.equal(thinkingLabel('deepseek', 'high'), '高');
  assert.equal(supportsFastMode(openai.connection), true);
  assert.equal(supportsFastMode({ provider: 'deepseek', model: 'gpt-6-sol' }), false);
});

const protocolCases = [
  { provider: 'openai', path: '/v1/responses', canThinkWithTools: true },
  { provider: 'custom', path: '/v1/chat/completions', canThinkWithTools: false },
  { provider: 'anthropic', path: '/v1/messages', canThinkWithTools: true },
  { provider: 'google', path: '/v1/models/gpt-6-sol:streamGenerateContent', canThinkWithTools: true },
  { provider: 'deepseek', path: '/v1/chat/completions', canThinkWithTools: false, thinkingToggle: true },
  { provider: 'doubao', path: '/v1/chat/completions', canThinkWithTools: false, thinkingToggle: true },
];

for (const { provider, path, canThinkWithTools, thinkingToggle } of protocolCases) {
  test(provider + ' uses its protocol parameters and exposes readPage only in supported modes', async (t) => {
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      requests.push({ url: new URL(url), init, body: JSON.parse(init.body) });
      return Response.json({ error: { message: 'fixture unavailable' } }, { status: 400 });
    });
    for (const effort of ['off', 'none', 'high']) {
      const agent = await createAgent({ ...openai, effort, serviceTier: 'priority',
        connection: { ...openai.connection, provider } }, 'fixture-key');
      const stream = await agent.stream({ prompt: '分析网页选区', onError() {} });
      await stream.consumeStream();
      const { url, init, body } = requests.at(-1);
      const hasPageTool = (body.tools ?? []).some((tool) =>
        tool.name === 'readPage' || tool.function?.name === 'readPage' ||
        tool.functionDeclarations?.some(({ name }) => name === 'readPage'));
      const thinking = effort === 'high';
      assert.equal(url.pathname, path);
      assert.equal(init.redirect, 'error');
      assert.equal(init.credentials, 'omit');
      assert.equal(supportsPageSelection(provider, effort), !thinking || canThinkWithTools);
      assert.equal(hasPageTool, !thinking || canThinkWithTools);
      assert.deepEqual(body.thinking, thinkingToggle ? { type: thinking ? 'enabled' : 'disabled' } : undefined);
      if (provider === 'openai') {
        assert.equal(body.store, false);
        assert.equal(body.service_tier, 'priority');
        assert.equal(body.reasoning?.effort, effort === 'off' ? undefined : effort);
        assert.equal(body.max_output_tokens, thinking ? 8192 : 4096);
        if (thinking) assert.ok(body.include.includes('reasoning.encrypted_content'));
      } else if (provider === 'custom') {
        assert.equal(body.max_completion_tokens, thinking ? 8192 : 4096);
        assert.equal(body.max_tokens, undefined);
        assert.equal(body.reasoning_effort, effort === 'off' ? undefined : effort);
      } else if (thinkingToggle) {
        assert.equal(body.max_tokens, thinking ? 8192 : 4096);
        assert.equal(body.reasoning_effort, thinking ? effort : undefined);
      }
    }
  });
}

test('history filtering keeps the active turn signatures and tool results together', () => {
  const text = { type: 'text', text: '可见回复' };
  const reason = { type: 'reasoning', text: '', providerOptions: { google: { thoughtSignature: 'signature' } } };
  const call = { type: 'tool-call', toolName: 'readPage', toolCallId: 'call_7', input: {} };
  const messages = [
    { role: 'user', content: '此前的问题' },
    { role: 'assistant', content: [reason, text] },
    { role: 'user', content: '当前问题' },
    { role: 'assistant', content: [reason, call] },
    { role: 'tool', content: [{ type: 'tool-result', toolName: 'readPage', toolCallId: 'call_7', output: { type: 'text', value: '选区' } }] },
  ];
  assert.deepEqual(prepareAgentMessages(messages, {
    keepToolHistory: true, keepTurnReasoning: true, keepHostedResults: false,
  }), [messages[0], { role: 'assistant', content: [text] }, ...messages.slice(2)]);
  assert.deepEqual(prepareAgentMessages(messages, {
    keepToolHistory: false, keepTurnReasoning: false, keepHostedResults: false,
  }), [messages[0], { role: 'assistant', content: [text] }, messages[2]]);
});

function responseStream(chunks) {
  return new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join(''), {
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function outputEvents(item, output_index, added = item) {
  return [
    { type: 'response.output_item.added', output_index, item: added },
    { type: 'response.output_item.done', output_index, item },
  ];
}

function fixtureStorage(t, record) {
  const database = {
    close() {},
    transaction() {
      const transaction = { objectStore: () => ({
        get(id) {
          const request = { result: id === record.id ? record : undefined };
          queueMicrotask(() => { request.onsuccess(); transaction.oncomplete(); });
          return request;
        },
      }) };
      return transaction;
    },
  };
  const indexedDB = { open() {
    const request = { result: database };
    queueMicrotask(() => request.onsuccess());
    return request;
  } };
  const reads = [];
  const chrome = {
    storage: { local: { get: async () => ({}) } },
    permissions: { contains: async () => true },
    tabs: { get: async (id) => id === source.id ? { url: source.url } : null },
    scripting: { executeScript: async (details) => {
      reads.push(details);
      return [{ result: '仅在审批后发送的选区' }];
    } },
  };
  Object.assign(globalThis, { indexedDB, chrome });
  t.after(() => {
    database.onversionchange?.();
    delete globalThis.indexedDB;
    delete globalThis.chrome;
  });
  return reads;
}

for (const decision of ['approved', 'denied', 'disabled']) {
  test('Responses handles a thinking tool call after the selection is ' + decision, async (t) => {
    const webSearch = decision === 'approved';
    const reads = fixtureStorage(t, { id: openai.keyId, provider: 'openai', baseURL: openai.baseURL, secret: 'fixture-key' });
    const bodies = [];
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      if (bodies.length === 1) return responseStream([
        ...outputEvents({ type: 'reasoning', id: 'rs_active', encrypted_content: 'opaque-reasoning' }, 0),
        ...(webSearch ? outputEvents({ type: 'web_search_call', id: 'ws_active', status: 'completed',
          action: { type: 'search', query: 'fixture' } }, 2) : []),
        ...outputEvents({ type: 'function_call', id: 'fc_active', call_id: 'call_page', name: 'readPage',
          arguments: '{}', status: 'completed' }, 1, {
          type: 'function_call', id: 'fc_active', call_id: 'call_page', name: 'readPage', arguments: '',
        }),
        { type: 'response.completed', response: {} },
      ]);
      const [added, done] = outputEvents({ type: 'message', id: 'msg_reply' }, 0);
      return responseStream([added, { type: 'response.output_text.delta', item_id: 'msg_reply', delta: '完成' },
        done, { type: 'response.completed', response: {} }]);
    });

    let options = { ...openai, webSearch };
    const transport = createTransport(() => options);
    const user = { id: 'question', role: 'user', parts: [{ type: 'text', text: '分析网页选区' }] };
    const history = [{ ...user, id: 'previous' }, { id: 'old-reply', role: 'assistant', parts: [
      { type: 'reasoning', text: '', providerMetadata: { openai: { itemId: 'rs_old', reasoningEncryptedContent: 'old-secret' } } },
      { type: 'text', text: '此前的回答' },
    ] }, user];
    const send = (messages) => transport.sendMessages({ trigger: 'submit-message', chatId: 'fixture', messages });
    let latest;
    for await (const message of readUIMessageStream({ stream: await send(history), terminateOnError: true })) latest = message;
    const approval = latest.parts.find((part) => part.type === 'tool-readPage');
    assert.equal(approval.state, 'approval-requested');
    assert.equal(reads.length, 0);
    assert.equal(bodies.length, 1);
    assert.ok(bodies[0].tools.some((tool) => tool.name === 'readPage'));

    const approved = decision !== 'denied';
    if (decision === 'disabled') options = { ...openai, usePageSelection: false };
    const parts = latest.parts.map((part) => part === approval
      ? { ...part, state: 'approval-responded', approval: { ...approval.approval, approved } } : part);
    for await (const message of readUIMessageStream({ message: latest, stream: await send([...history, { ...latest, parts }]),
      terminateOnError: true })) latest = message;
    assert.ok(latest.parts.some((part) => part.type === 'text' && part.text === '完成'));
    assert.equal(bodies.length, 2);
    const input = bodies[1].input;
    if (decision === 'disabled') {
      assert.equal(reads.length, 0);
      assert.ok(!input.some((item) => ['function_call', 'function_call_output', 'reasoning'].includes(item.type)));
      return;
    }
    assert.equal(reads.length, approved ? 1 : 0);
    if (approved) assert.deepEqual(reads[0].target, { tabId: source.id });
    assert.deepEqual(input.filter((item) => item.type === 'reasoning').map(({ id, encrypted_content }) => [id, encrypted_content]),
      [['rs_active', 'opaque-reasoning']]);
    assert.equal(input.some((item) => item.type === 'web_search_call' && item.id === 'ws_active'), webSearch);
    const toolCall = input.findIndex((item) => item.type === 'function_call' && item.call_id === 'call_page');
    const toolOutput = input.findIndex((item) => item.type === 'function_call_output' && item.call_id === 'call_page');
    assert.ok(toolCall > 0 && toolOutput > toolCall);
    if (approved) assert.match(input[toolOutput].output, /仅在审批后发送的选区/);
    else assert.doesNotMatch(input[toolOutput].output, /仅在审批后发送的选区/);
  });
}

test('DeepSeek gateway models get fallback thinking with catalog overrides and protocol-compatible streaming usage', async (t) => {
  const connection = { provider: 'custom', model: 'deepseek/deepseek-v3.2' };
  const options = { ...openai, connection, usePageSelection: false };
  assert.deepEqual(thinkingLevels(connection, []), ['off', 'low', 'high', 'max']);
  assert.deepEqual(thinkingLevels(connection, [{ id: connection.model, levels: ['medium'] }]), ['off', 'medium']);
  const { readModelCatalog } = await server.ssrLoadModule('/extension/model-catalog.js');
  assert.deepEqual(thinkingLevels(connection, readModelCatalog({ data: [{ id: connection.model, levels: [] }] })), ['off']);
  assert.equal(thinkingLabel(connection.provider, 'off', connection.model), '快速回答');
  const { isDeepSeekModel } = await server.ssrLoadModule('/extension/workspace/provider-capabilities.ts');
  for (const model of ['deepseek-chat', 'deepseek-reasoner', 'deepseek-flash', 'deepseek-v4-pro', 'deepseek-v3', 'deepseek-r1', connection.model]) {
    assert.equal(isDeepSeekModel(model), true, model);
  }
  assert.equal(isDeepSeekModel('constructor'), false);
  assert.equal(isDeepSeekModel('deepseek/gpt-6-sol'), false);
  fixtureStorage(t, { id: options.keyId, provider: 'custom', baseURL: options.baseURL, secret: 'fixture-key' });
  const bodies = [];
  let sentUsage;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return responseStream([
      { choices: [{ index: 0, delta: { reasoning_content: '思考' } }] },
      { choices: [{ index: 0, delta: { content: '回答' }, finish_reason: 'stop' }] },
      { choices: [], usage: sentUsage },
    ]);
  });
  for (const [effort, usage] of [
    ['off', undefined],
    ['none', {}],
    ['high', { prompt_tokens: 200, completion_tokens: 100, total_tokens: 300, prompt_cache_hit_tokens: 150,
      prompt_tokens_details: { cache_write_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 75 } }],
    ['max', { total_tokens: 21 }],
  ]) {
    sentUsage = usage;
    const transport = createTransport(() => ({ ...options, effort }));
    const stream = await transport.sendMessages({ trigger: 'submit-message', chatId: 'fixture', messages: [
      { id: 'q', role: 'user', parts: [{ type: 'text', text: '提问' }] },
    ] });
    let latest;
    for await (const message of readUIMessageStream({ stream, terminateOnError: true })) latest = message;
    const body = bodies.at(-1);
    const thinking = effort === 'high' || effort === 'max';
    assert.deepEqual(body.thinking, { type: thinking ? 'enabled' : 'disabled' });
    assert.deepEqual(body.stream_options, { include_usage: true });
    assert.equal(body.reasoning_effort, thinking ? effort : undefined);
    const { metadata } = latest;
    assert.equal(metadata.provider, 'custom');
    assert.equal(metadata.model, connection.model);
    assert.equal(metadata.effort, effort);
    assert.ok(metadata.createdAt > 0);
    assert.ok(metadata.durationMs >= 0);
    assert.equal(metadata.inputTokens, usage?.prompt_tokens);
    assert.equal(metadata.outputTokens, usage?.completion_tokens);
    assert.equal(metadata.totalTokens, usage?.total_tokens);
    assert.equal(metadata.cacheReadTokens, usage?.prompt_cache_hit_tokens);
    assert.equal(metadata.cacheWriteTokens, usage?.prompt_tokens_details?.cache_write_tokens);
    assert.equal(metadata.reasoningTokens, usage?.completion_tokens_details?.reasoning_tokens);
  }
});

const flash = { ...openai, effort: 'off', webSearch: true, connection: { provider: 'custom', model: 'deepseek-flash' } };
const plainReply = { choices: [{ index: 0, delta: { content: '普通回复' }, finish_reason: 'stop' }] };

async function receiveSearchReply(transport) {
  const stream = await transport.sendMessages({ trigger: 'submit-message', chatId: 'fixture', messages: [
    { id: 'q', role: 'user', parts: [{ type: 'text', text: '搜索最新采访' }] },
  ] });
  let latest;
  for await (const message of readUIMessageStream({ stream, terminateOnError: true })) latest = message;
  return latest;
}

async function searchChunks(transport, messages = [{ id: 'query', role: 'user', parts: [{ type: 'text', text: '核对今天的数据' }] }], abortSignal) {
  const stream = await transport.sendMessages({ trigger: 'submit-message', chatId: 'fixture', messages, abortSignal });
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

test('DeepSeek streams each search, page and find event before text, then reconciles only changed steps', async (t) => {
  fixtureStorage(t, { id: flash.keyId, ...flash.connection, baseURL: flash.baseURL, secret: 'fixture-key' });
  const url = 'https://example.org/market';
  const result = { url, title: '行情', site_name: '交易所' };
  const call = (id, action) => ({ id, type: 'deepseek_web_search', kind: 'deep_search', action });
  const search = call('query-1', { type: 'search', queries: ['今日行情', '上证指数'] });
  const page = call('open-1', { type: 'open_page', url });
  const find = call('find-1', { type: 'find_in_page', url, pattern: '3639' });
  const event = (type, call) => ({ choices: [{ index: 0, delta: null, server_tool_event: { step: 0, type, call } }] });
  const complete = (call, extra) => ({ ...call, status: 'completed', ...extra });
  const choice = (delta, finish_reason) => ({ choices: [{ index: 0, delta, finish_reason }] });
  t.mock.method(globalThis, 'fetch', async () => responseStream([
    event('call_started', search), event('call_completed', complete(search, { sources: [result, { url: 'javascript:alert(1)' }] })),
    event('call_started', page), event('call_completed', complete(page, { page: result })),
    event('call_started', find), choice({ content: '核对' }), choice({ content: '结果' }),
    choice({ annotations: null, server_tool_calls: [{ index: 0, calls: [
      complete(search, { sources: [result] }), complete(page, { page: result }), complete(find),
      complete(call('gateway-final-only', { type: 'search', query: '补录' })),
    ] }] }, 'stop'),
  ]));
  const chunks = await searchChunks(createTransport(() => flash));
  const firstText = chunks.findIndex((chunk) => chunk.type === 'text-delta');
  const lastText = chunks.findLastIndex((chunk) => chunk.type === 'text-delta');
  const snapshots = chunks.flatMap((chunk, index) => chunk.messageMetadata?.searchSteps
    ? [{ index, steps: chunk.messageMetadata.searchSteps }] : []);
  assert.deepEqual(snapshots.map(({ steps }) => steps.map(({ kind, status }) => [kind, status])), [
    [['search', 'running']], [['search', 'completed']],
    [['search', 'completed'], ['open_page', 'running']], [['search', 'completed'], ['open_page', 'completed']],
    [['search', 'completed'], ['open_page', 'completed'], ['find_in_page', 'running']],
    [['search', 'completed'], ['open_page', 'completed'], ['find_in_page', 'completed']],
    [['search', 'completed'], ['open_page', 'completed'], ['find_in_page', 'completed'], ['search', 'completed']],
  ]);
  assert(snapshots[4].index < firstText && snapshots[5].index > firstText && snapshots[5].index < lastText);
  assert(snapshots[6].index > lastText);
  assert.deepEqual(snapshots[1].steps[0].sources, [{ url, title: '行情', siteName: '交易所' }]);
  assert.equal(snapshots[3].steps[1].title, '行情');
  assert.equal(snapshots[4].steps[2].pattern, '3639');
  assert.strictEqual(snapshots[6].steps[0], snapshots[5].steps[0]);
  assert.equal(chunks.some((chunk) => chunk.type === 'tool-input-available'), false);
});

for (const provider of ['openai', 'anthropic']) {
  test(provider + ' maps real hosted search tools, queries and result sources to message metadata', async (t) => {
    const options = { ...openai, connection: { provider, model: provider === 'openai' ? 'gpt-6-sol' : 'claude-sonnet-4-5' },
      usePageSelection: false, source: null, webSearch: true, effort: 'off' };
    fixtureStorage(t, { id: options.keyId, ...options.connection, baseURL: options.baseURL, secret: 'fixture-key' });
    const url = 'https://example.org/market';
    const id = 'web-1';
    t.mock.method(globalThis, 'fetch', async () => responseStream(provider === 'openai' ? [
      ...outputEvents({ type: 'web_search_call', id, status: 'completed',
        action: { type: 'search', query: '今日行情', sources: [{ url, type: 'url' }] } }, 0),
      ...outputEvents({ type: 'message', id: 'msg_reply' }, 1),
      { type: 'response.completed', response: {} },
    ] : [
      { type: 'message_start', message: { id: 'msg', type: 'message', model: 'claude', role: 'assistant',
        content: [], usage: { input_tokens: 20, output_tokens: 0 }, stop_reason: null, stop_sequence: null } },
      { type: 'content_block_start', index: 0, content_block: { type: 'server_tool_use', id, name: 'web_search', input: {} } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"query":"今日行情"}' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { type: 'web_search_tool_result', tool_use_id: id, content: [
        { type: 'web_search_result', url, title: '行情', encrypted_content: 'opaque', page_age: null },
      ] } },
      { type: 'content_block_stop', index: 1 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 30 } },
      { type: 'message_stop' },
    ]));
    const chunks = await searchChunks(createTransport(() => options));
    assert(!chunks.some((chunk) => chunk.type === 'error'));
    const steps = chunks.flatMap((chunk) => chunk.messageMetadata?.searchSteps ?? []);
    assert(steps.some((step) => step.id === id && step.status === 'running'));
    const final = steps.at(-1);
    assert.equal(final.status, 'completed');
    assert.equal(final.kind, 'search');
    assert.deepEqual(final.queries, ['今日行情']);
    assert.deepEqual(final.sources.map((source) => source.url), [url]);
    if (provider === 'anthropic') assert.equal(final.sources[0].title, '行情');
    assert(!JSON.stringify(final).includes('opaque'));
  });
}

test('an aborted search converges to failed before persisting even without answer text', async (t) => {
  fixtureStorage(t, { id: flash.keyId, ...flash.connection, baseURL: flash.baseURL, secret: 'fixture-key' });
  const abort = new AbortController();
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    start(controller) {
      abort.signal.addEventListener('abort', () => controller.close(), { once: true });
      const chunk = { choices: [{ index: 0, delta: null, server_tool_event: { step: 0, type: 'call_started',
        call: { id: 'abort-search', type: 'deepseek_web_search', action: { type: 'search', query: '停止测试' } },
      } }] };
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`));
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } }));
  const messages = [{ id: 'q', role: 'user', parts: [{ type: 'text', text: '提问' }] }];
  const stream = await createTransport(() => flash).sendMessages({ trigger: 'submit-message', chatId: 'fixture', messages, abortSignal: abort.signal });
  let reply;
  for await (const update of readUIMessageStream({ stream })) {
    reply = update;
    if (update.metadata.searchSteps?.[0]?.status === 'running') abort.abort();
  }
  assert.equal(reply.metadata.searchSteps[0].status, 'failed');
  const { transcript } = await server.ssrLoadModule('/extension/workspace/chat-transcript.ts');
  const [saved] = transcript([reply]);
  assert.equal(saved.parts.length, 0);
  assert.equal(saved.metadata.searchSteps[0].status, 'failed');
});

test('stored search activity does not enter a subsequent model request', async (t) => {
  fixtureStorage(t, { id: flash.keyId, ...flash.connection, baseURL: flash.baseURL, secret: 'fixture-key' });
  let request;
  t.mock.method(globalThis, 'fetch', async (_input, init) => {
    request = init.body;
    return responseStream([plainReply]);
  });
  const reply = { id: 'old-assistant', role: 'assistant', parts: [{ type: 'text', text: '保留的回答' }], metadata: {
    searchSteps: [{ id: 'old-search', kind: 'search', status: 'completed', queries: ['仅限本地的搜索词'] }],
  } };
  const user = { id: 'question', role: 'user', parts: [{ type: 'text', text: '继续' }] };
  await searchChunks(createTransport(() => flash), [{ ...user, id: 'old-user' }, reply, user]);
  assert(request.includes('保留的回答'));
  assert(!request.includes('仅限本地的搜索词') && !request.includes('searchSteps'));
});

test('DeepSeek server search events do not interfere with a real readPage approval', async (t) => {
  const reads = fixtureStorage(t, { id: flash.keyId, ...flash.connection, baseURL: flash.baseURL, secret: 'fixture-key' });
  const search = { index: 0, id: 'srvtoolu_s_00_example', type: 'deepseek_web_search',
    action: { type: 'search', queries: ['采访'] } };
  t.mock.method(globalThis, 'fetch', async () => responseStream([
    { choices: [{ index: 0, server_tool_event: { type: 'call_started', step: 0, call: search } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_page', type: 'function',
      function: { name: 'readPage', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] },
  ]));
  const reply = await receiveSearchReply(createTransport(() => flash));
  const tools = reply.parts.filter((part) => part.type.startsWith('tool-'));
  assert.deepEqual(tools.map(({ type, state, toolCallId }) => [type, state, toolCallId]),
    [['tool-readPage', 'approval-requested', 'call_page']]);
  assert.equal(reads.length, 0);
  assert.equal(reply.metadata.searchRequested, true);
});

for (const [status, error] of [
  [400, { error: { message: 'Unknown tool type deepseek_web_search', param: 'tools[1].type' } }],
  [422, { detail: [{ loc: ['body', 'tools', 1, 'type'], type: 'literal_error', msg: "Input should be 'function'",
    input: 'deepseek_web_search' }] }],
  [422, { detail: [{ loc: ['body', 'tools', 2, 'type'], type: 'literal_error', msg: 'Unrecognized tool type',
    input: 'deepseek_read_url' }] }],
]) {
  test(`DeepSeek gateway HTTP ${status} falls back once, keeps readPage and marks the reply`, async (t) => {
    fixtureStorage(t, { id: flash.keyId, ...flash.connection, baseURL: flash.baseURL, secret: 'fixture-key' });
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      requests.push({ url: String(input), body: JSON.parse(init.body) });
      return requests.length === 1 ? Response.json(error, { status }) : responseStream([plainReply]);
    });
    const transport = createTransport(() => flash);
    const reply = await receiveSearchReply(transport);
    assert.equal(reply.metadata.searchUnavailable, true);
    assert.equal(reply.metadata.searchRequested, undefined);
    assert.equal(reply.parts.find((part) => part.type === 'text')?.text, '普通回复');
    assert.equal(requests.length, 2);
    assert.equal(requests[0].url, requests[1].url);
    assert.deepEqual(requests[0].body.tools,
      [...requests[1].body.tools, { type: 'deepseek_web_search' }, { type: 'deepseek_read_url' }]);
    assert.deepEqual(requests[1].body.tools.map((tool) => tool.function?.name), ['readPage']);
    assert.match(requests[0].body.messages[0].content, /当前日期：\d{4}-\d{2}-\d{2}。/);
    assert.equal(requests[1].body.messages[0].content, requests[0].body.messages[0].content.replace(
      /当前日期：\d{4}-\d{2}-\d{2}。需要时效信息.*$/, '本轮没有联网搜索工具。需要实时资料时请说明限制，不能声称已联网查证。'));
    const cached = await receiveSearchReply(transport);
    assert.equal(cached.metadata.searchUnavailable, true);
    assert.equal(requests.length, 3);
    assert.deepEqual(requests[2].body.tools, requests[1].body.tools);
  });
}

test('DeepSeek search metadata distinguishes casual replies, URL reads and executed searches', async (t) => {
  fixtureStorage(t, { id: flash.keyId, ...flash.connection, baseURL: flash.baseURL, secret: 'fixture-key' });
  const requests = [];
  const url = 'https://example.org/interview';
  const search = { index: 0, calls: [{ type: 'deepseek_web_search', kind: 'deep_search', status: 'completed' }] };
  const read = { index: 0, calls: [{ type: 'deepseek_read_url', kind: 'read_link', status: 'completed' }] };
  const citation = { type: 'url_citation', url_citation: { url } };
  const completions = [
    {}, { server_tool_calls: [] }, { server_tool_calls: [read] },
    { server_tool_calls: [search], annotations: null }, { server_tool_calls: [search], annotations: [citation] },
  ];
  t.mock.method(globalThis, 'fetch', async (_input, init) => {
    const delta = completions[requests.length];
    requests.push(JSON.parse(init.body));
    return responseStream([
      { choices: [{ index: 0, delta: { content: '采访报道' } }] },
      { choices: [{ index: 0, delta, finish_reason: 'stop' }] },
    ]);
  });
  const transport = createTransport(() => flash);
  const { messageMetadata } = await server.ssrLoadModule('/extension/workspace/conversation-history.ts');
  for (const [index, delta] of completions.entries()) {
    const reply = await receiveSearchReply(transport);
    assert.equal(messageMetadata.parse(reply.metadata).searchRequested, index >= 2 ? true : undefined);
    assert.equal(reply.metadata.searchUnavailable, undefined);
    assert.deepEqual(reply.parts.filter((part) => part.type === 'source-url').map((part) => part.url), delta.annotations ? [url] : []);
  }
  assert.equal(requests.length, completions.length);
  assert.ok(requests.every(({ tools }) => tools.some((tool) => tool.type === 'deepseek_web_search')));
});

test('DeepSeek choice events supply citation titles and usage-only chunks survive transcript persistence', async (t) => {
  fixtureStorage(t, { id: flash.keyId, ...flash.connection, baseURL: flash.baseURL, secret: 'fixture-key' });
  const searchUrl = 'https://example.org/news';
  const pageUrl = 'https://example.org/page';
  const sources = [{ url: searchUrl, title: '报道' }];
  const page = { url: pageUrl, title: '原文' };
  const cite = (url, title) => ({ type: 'url_citation', url_citation: { url, title } });
  const event = (type, call) => ({ choices: [{ index: 0, delta: null, server_tool_event: { type, step: 0, call } }] });
  const usage = { choices: [], usage: { server_tool_use: { tool_search: 1, tool_fetch: 1, tool_image_search: 1 } } };
  t.mock.method(globalThis, 'fetch', async () => responseStream([
    event('call_started', { type: 'deepseek_web_search' }),
    { choices: [{ index: 0, delta: { content: '报道与原文', annotations: [cite(searchUrl, null)] } }] },
    event('call_completed', { type: 'deepseek_web_search', sources }),
    event('call_completed', { type: 'deepseek_read_url', page }),
    { choices: [{ index: 0, delta: { annotations: [cite(pageUrl, pageUrl)] }, finish_reason: 'stop' }] },
    usage,
    usage,
  ]));
  const reply = await receiveSearchReply(createTransport(() => flash));
  const { messageMetadata } = await server.ssrLoadModule('/extension/workspace/conversation-history.ts');
  const { transcript, toThreadMessage } = await server.ssrLoadModule('/extension/workspace/chat-transcript.ts');
  assert.deepEqual(reply.parts.filter((part) => part.type === 'source-url').map(({ url, title }) => [url, title]).sort(),
    [[searchUrl, '报道'], [pageUrl, '原文']]);
  assert.equal(reply.metadata.searchRequested, true);
  assert.equal(reply.metadata.searchCalls, 3);
  const [saved] = transcript([reply]);
  assert.equal(toThreadMessage(saved).metadata.custom.searchCalls, 3);
  assert.deepEqual(messageMetadata.parse({ searchRequested: true }), { searchRequested: true });
  assert.equal(messageMetadata.parse({ searchCalls: -1 }).searchCalls, undefined);
});

test('DeepSeek reports server activity from a completed choice event without calls or usage in the final chunk', async (t) => {
  fixtureStorage(t, { id: flash.keyId, ...flash.connection, baseURL: flash.baseURL, secret: 'fixture-key' });
  t.mock.method(globalThis, 'fetch', async () => responseStream([
    { choices: [{ index: 0, delta: null, server_tool_event: { type: 'call_completed', step: 0,
      call: { type: 'deepseek_read_url', page: { url: 'https://example.org/page', title: '原文' } } } }] },
    { choices: [{ index: 0, delta: { content: '原文', annotations: null }, finish_reason: 'stop' }] },
  ]));
  const reply = await receiveSearchReply(createTransport(() => flash));
  assert.equal(reply.metadata.searchRequested, true);
  assert.equal(reply.metadata.searchCalls, undefined);
  assert.equal(reply.parts.some((part) => part.type === 'source-url'), false);
});

test('native adapter usage omits synthesized zeros while preserving explicitly reported zeros', async () => {
  const { requestUsage } = await server.ssrLoadModule('/extension/workspace/request-usage.ts');
  const empty = {
    inputTokens: 0, outputTokens: 0, totalTokens: 0, raw: {},
    inputTokenDetails: { cacheReadTokens: 0 }, outputTokenDetails: { reasoningTokens: 0 },
  };
  const unreported = requestUsage(empty, 'google');
  assert.ok(Object.values(unreported).every((value) => value === undefined));
  const actual = requestUsage({ ...empty, raw: { totalTokenCount: 0, cachedContentTokenCount: 0 } }, 'google');
  assert.equal(actual.totalTokens, 0);
  assert.equal(actual.cacheReadTokens, 0);
  assert.equal(actual.reasoningTokens, undefined);
});
