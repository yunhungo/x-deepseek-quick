/**
 * @created 2026-12-05
 * @description 验证协议参数、思考能力和网页选区审批的续跑边界
 * @author yunhungo
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, test } from 'node:test';
import { Chat, useChat } from '@ai-sdk/react';
import { AssistantRuntimeProvider, ThreadPrimitive, useExternalStoreRuntime } from '@assistant-ui/react';
import { readUIMessageStream } from 'ai';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { apiProviders } from '../../extension/api-providers.js';
import { sourceAlias } from '../source-alias.mjs';

const server = await createServer({
  configFile: false, resolve: { alias: sourceAlias },
  server: { middlewareMode: true, ws: false, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
after(() => server.close());

const { createAgent, createTransport, transportMessages } = await server.ssrLoadModule('/extension/workspace/agent.ts');
const { thinkingLabel, thinkingLevels, supportsFastMode } = await server.ssrLoadModule('/extension/workspace/config.ts');
const { supportsPageSelection } = await server.ssrLoadModule('/extension/workspace/provider-capabilities.ts');
const { prepareAgentMessages } = await server.ssrLoadModule('/extension/workspace/request-context.ts');
const { createTranscript, retryQuestionMessages, transcript, toThreadMessage } = await server.ssrLoadModule('/extension/workspace/chat-transcript.ts');
const { MessageSearchActivity } = await server.ssrLoadModule('/extension/workspace/MessageSearchActivity/MessageSearchActivity.tsx');
const { Thread } = await server.ssrLoadModule('/extension/workspace/Thread/Thread.tsx');

function SearchView({ chat, visible }) {
  const { messages, status } = useChat({ chat });
  const runtime = useExternalStoreRuntime({ messages: visible(messages), convertMessage: toThreadMessage,
    isRunning: status === 'submitted' || status === 'streaming' });
  return createElement(AssistantRuntimeProvider, { runtime }, createElement(ThreadPrimitive.Messages, {
    children: ({ message }) => message.role === 'assistant' ? createElement(MessageSearchActivity) : null,
  }));
}

const source = { id: 7, url: 'https://example.org/article', host: 'example.org' };
const openai = { connection: { provider: 'openai', model: 'gpt-6-sol' }, effort: 'high',
  baseURL: 'https://example.org/v1', keyId: 'workspace', webSearch: false, serviceTier: 'auto',
  usePageSelection: true, source };

test('DeepSeek Flash keeps quote context outside the uploaded document and renews a rejected file reference on retry', async (t) => {
  const calls = [];
  let chatCount = 0;
  const contents = 'This attachment begins and ends here.\n';
  const expires_at = Math.floor(Date.now() / 1000) + 3600;
  let uploads = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const path = new URL(url).pathname;
    const headers = new Headers(init.headers);
    if (path === '/v1/files') {
      const file = init.body.get('file');
      calls.push({ path, authentication: headers.get('authorization'), filename: file.name, text: await file.text() });
      return Response.json({ id: `file-xr-${++uploads}`, expires_at });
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
    effort: 'off', webSearch: true, usePageSelection: false,
  };
  fixtureStorage(t, { id: options.keyId, ...options.connection, baseURL: options.baseURL, secret: 'fixture-key' });
  const transport = createTransport(() => options);
  const [question, document] = [
    { type: 'text', text: '看附件并联网查证' },
    { type: 'text', text: `<attachment name="note.txt">\n${contents}\n</attachment>`,
      providerMetadata: { dsquick: { filename: 'note.txt', id: 'attachment-fixture' } } },
  ];
  for (let turn = 0; turn < 3; turn++) {
    await searchChunks(transport, [{ id: `q${turn}`, role: 'user', parts: turn === 0 ? [question, document] : [document],
      metadata: { quotes: [{ text: '引用上下文', role: 'assistant', messageId: 'local-reference' }] } }]);
  }
  assert.deepEqual(calls.map(({ path }) => path), [
    '/v1/files', '/v1/messages', '/v1/messages', '/v1/files', '/v1/messages', '/v1/messages',
  ]);
  assert.deepEqual(calls[0], {
    path: '/v1/files', authentication: 'Bearer fixture-key', filename: 'note.txt', text: contents,
  });
  for (const call of calls.filter(({ path }) => path === '/v1/messages')) {
    assert.ok(call.beta.split(',').includes('files-api-2025-04-14'));
    assert.ok(call.body.tools.some((tool) => tool.type === 'web_search_20250305'));
    const content = call.body.messages[0].content;
    const documents = content.filter((part) => part.type === 'document');
    assert.deepEqual(documents.map(({ source }) => source), [{ type: 'file', file_id: calls.indexOf(call) < 3 ? 'file-xr-1' : 'file-xr-2' }]);
    const questionText = call === calls[1] ? '\n\n看附件并联网查证' : '';
    assert.equal(content.find((part) => part.type === 'text').text, `针对以下引用内容回复：\n\n> 引用上下文${questionText}`);
    assert.ok(!JSON.stringify(call.body).includes(contents.trim()));
    assert.ok(!JSON.stringify(call.body).includes('local-reference'));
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
  assert.deepEqual(thinkingLevels({ provider: 'anthropic', model: deepseek.model }, catalog), ['off', 'medium']);
  assert.deepEqual(thinkingLevels({ provider: 'google', model: deepseek.model }, catalog), ['off']);
  assert.equal(thinkingLabel('doubao', 'off'), '快速回答');
  assert.equal(thinkingLabel('custom', 'off'), '自动');
  assert.equal(thinkingLabel('deepseek', 'high'), '高');
  assert.equal(supportsFastMode(openai.connection), true);
  assert.equal(supportsFastMode({ provider: 'deepseek', model: 'gpt-6-sol' }), false);
});

test('known thinking models keep their controls when discovery reports no effort levels', () => {
  for (const provider of ['anthropic', 'deepseek', 'custom']) {
    for (const model of ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-reasoner']) {
      const empty = [{ id: model, levels: [], levelsExplicitlyEmpty: true }];
      assert.deepEqual(thinkingLevels({ provider, model }, empty), ['off', 'low', 'high', 'max']);
      assert.equal(thinkingLabel(provider, 'off', model), '快速回答');
    }
  }
  const sonnet = { provider: 'anthropic', model: 'claude-sonnet-4-6' };
  assert.deepEqual(thinkingLevels(sonnet, []), ['off', 'low', 'medium', 'high', 'max']);
  assert.equal(thinkingLabel(sonnet.provider, 'off', sonnet.model), '关闭');
  for (const model of ['claude-3-haiku-20240307', 'deepseek-ocr']) {
    assert.deepEqual(thinkingLevels({ provider: 'anthropic', model }, [{ id: model, levels: [], levelsExplicitlyEmpty: true }]), ['off']);
  }
  for (const model of ['doubao-seed-2-1-turbo-260628', 'doubao-seed-2-0-lite-260428', 'doubao-seed-evolving']) {
    assert.deepEqual(thinkingLevels({ provider: 'doubao', model }, []), ['off', 'low', 'medium', 'high']);
  }
  assert.deepEqual(thinkingLevels({ provider: 'doubao', model: 'doubao-seed-character-251128' }, []), ['off']);
});

test('Anthropic serializes DeepSeek effort and Claude thinking for the selected model', async (t) => {
  let request;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    request = { path: new URL(url).pathname, beta: new Headers(init.headers).get('anthropic-beta'), ...JSON.parse(init.body) };
    return Response.json({ error: { message: 'fixture request captured' } }, { status: 400 });
  });
  for (const [model, effort, thinking, output] of [
    ['deepseek-flash', 'off', { type: 'disabled' }, undefined],
    ['deepseek-flash', 'low', { type: 'enabled', budget_tokens: 1024 }, { effort: 'low' }],
    ['deepseek-v4-pro', 'max', { type: 'enabled', budget_tokens: 1024 }, { effort: 'max' }],
    ['claude-sonnet-4-6', 'high', { type: 'adaptive', display: 'summarized' }, { effort: 'high' }],
    ['claude-sonnet-4-6', 'off', { type: 'disabled' }, undefined],
    ['claude-3-7-sonnet-20250219', 'medium', { type: 'enabled', budget_tokens: 2048 }, undefined],
    ['claude-sonnet-5-5', 'off', { type: 'between_tools' }, undefined],
    ['claude-opus-5-5', 'off', undefined, undefined],
    ['claude-3-haiku-20240307', 'off', undefined, undefined],
  ]) {
    request = undefined;
    const agent = await createAgent({ ...openai, effort, usePageSelection: false,
      connection: { provider: 'anthropic', model } }, 'fixture-key');
    const stream = await agent.stream({ prompt: '你好', onError() {} });
    await stream.consumeStream();
    assert.equal(request?.path, '/v1/messages');
    assert.deepEqual(request.thinking, thinking, model);
    assert.deepEqual(request.output_config, output, model);
    assert.equal(request.beta, null, model);
  }
});

const protocolCases = [
  { provider: 'openai', path: '/v1/responses', canThinkWithTools: true },
  { provider: 'custom', path: '/v1/chat/completions', canThinkWithTools: false },
  { provider: 'anthropic', path: '/v1/messages', canThinkWithTools: true },
  { provider: 'google', path: '/v1/models/gpt-6-sol:streamGenerateContent', canThinkWithTools: true },
  { provider: 'deepseek', path: '/v1/chat/completions', canThinkWithTools: false, thinkingToggle: true },
  { provider: 'doubao', path: '/v1/chat/completions', canThinkWithTools: false, thinkingToggle: true },
];

test('transport quote injection strips only local quote metadata and never mutates the question', () => {
  const quotes = Object.freeze([{ text: '旧回复', role: 'assistant', messageId: 'local-reference' }]);
  const parts = Object.freeze([{ type: 'text', text: '原因？' }]);
  const question = Object.freeze({ id: 'question', role: 'user', parts, metadata: Object.freeze({ createdAt: 123, quotes }) });
  const [outgoing] = transportMessages([question], openai, false);
  assert.deepEqual(outgoing.metadata, { createdAt: 123 });
  assert.deepEqual(outgoing.parts, [{ type: 'text', text: '针对以下引用内容回复：\n\n> 旧回复\n\n原因？' }]);
  assert.strictEqual(question.metadata.quotes, quotes);
  assert.equal(question.parts[0].text, '原因？');
});

for (const { provider, path } of protocolCases) {
  test(`${provider} sends quoted context in the prompt and preserves the clean question on regeneration`, async (t) => {
    const api = apiProviders[provider];
    const baseURL = api.fixedBaseURL ? api.baseURL : openai.baseURL;
    const options = { ...openai, baseURL, connection: { ...openai.connection, provider }, effort: 'off', usePageSelection: false };
    fixtureStorage(t, { id: options.keyId, ...options.connection, baseURL: options.baseURL, secret: 'fixture-key' });
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      requests.push({ path: new URL(url).pathname, body: JSON.parse(init.body) });
      return Response.json({ error: { message: 'fixture request captured' } }, { status: 400 });
    });
    const quotes = [{ text: '第一行\n第二行', role: 'assistant', messageId: 'local-reference' }, { text: '另一段' }];
    const parts = [{ type: 'text', text: '这里是什么意思？' }];
    const user = { id: 'question', role: 'user', parts, metadata: { quotes } };
    const chat = new Chat({ transport: createTransport(() => options) });
    await chat.sendMessage(user);
    chat.messages = retryQuestionMessages(chat.messages, 0);
    await chat.regenerate();

    assert.equal(requests.length, 2);
    const expected = '针对以下引用内容回复：\n\n> 第一行\n> 第二行\n\n> 另一段\n\n这里是什么意思？';
    for (const request of requests) {
      assert.equal(request.path, new URL(baseURL).pathname.replace(/\/$/, '') + path.slice('/v1'.length));
      const { body } = request;
      const userMessage = (body.input ?? body.messages ?? body.contents).find(({ role }) => role === 'user');
      const content = userMessage.content ?? userMessage.parts;
      assert.equal(typeof content === 'string' ? content : content.map(({ text }) => text).join(''), expected);
      assert.doesNotMatch(JSON.stringify(body), /"quotes"|local-reference/);
    }
    assert.deepEqual(transcript(chat.messages)[0].parts, parts);
    assert.deepEqual(chat.messages[0].metadata.quotes, quotes);
  });
}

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
      const expectedThinking = thinkingToggle ? { type: thinking ? 'enabled' : 'disabled' }
        : provider === 'anthropic' && thinking ? { type: 'enabled', budget_tokens: 4096 } : undefined;
      assert.deepEqual(body.thinking, expectedThinking);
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

function fixtureStorage(t, record, local = { get: async () => ({}) }) {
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
    storage: { local },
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
  assert.deepEqual(thinkingLevels(connection, readModelCatalog({ data: [{ id: connection.model, levels: [] }] })),
    ['off', 'low', 'high', 'max']);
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
    [['search', 'completed'], ['open_page', 'completed'], ['find_in_page', 'completed'], ['search', 'completed']],
  ]);
  assert(snapshots[4].index < firstText && snapshots[5].index > lastText);
  assert.deepEqual(snapshots[1].steps[0].sources, [{ url, title: '行情', siteName: '交易所' }]);
  assert.equal(snapshots[3].steps[1].title, '行情');
  assert.equal(snapshots[4].steps[2].pattern, '3639');
  assert.strictEqual(snapshots[5].steps[0], snapshots[4].steps[0]);
  assert.equal(chunks.some((chunk) => chunk.type === 'tool-input-available'), false);

  const chat = new Chat({ transport: createTransport(() => flash) });
  const visible = createTranscript();
  let beforeAnswer;
  let duringAnswer;
  const unsubscribe = chat['~registerMessagesCallback'](() => {
    const reply = chat.messages.at(-1);
    if (reply.metadata?.searchSteps?.at(-1)?.status !== 'running') return;
    const markup = renderToStaticMarkup(createElement(SearchView, { chat, visible }));
    if (reply.parts.some((part) => part.type === 'text' && part.text)) duringAnswer = markup;
    else beforeAnswer = markup;
  });
  t.after(unsubscribe);
  await chat.sendMessage({ text: '核对今天的数据' });
  assert.equal(chat.status, 'ready');
  for (const markup of [beforeAnswer, duringAnswer]) {
    assert.match(markup, /<details class="message-search-activity" open="" data-live="true"/);
    assert.match(markup, /正在页内查找「3639」/);
  }
  assert.match(renderToStaticMarkup(createElement(SearchView, { chat, visible })),
    /<details class="message-search-activity"><summary title="已搜索 2 次/);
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
    if (provider === 'anthropic') {
      assert.equal(final.sources[0].title, '行情');
      assert(!chunks.some((part) => part.type === 'source-url'));
    }
    assert(!JSON.stringify(final).includes('opaque'));
  });
}

test('Responses retains live actions, and only provider-confirmed steps complete', async (t) => {
  const options = { ...openai, usePageSelection: false, webSearch: true };
  fixtureStorage(t, { id: options.keyId, ...options.connection, baseURL: options.baseURL, secret: 'fixture-key' });
  const url = 'https://example.org/article';
  const start = (id, action, output_index) => ({ type: 'response.output_item.added', output_index,
    item: { type: 'web_search_call', id, status: 'in_progress', action } });
  t.mock.method(globalThis, 'fetch', async () => responseStream([
    start('ws_lookup', { type: 'search', query: '市场行情' }, 0),
    { type: 'response.web_search_call.searching', item_id: 'ws_lookup', output_index: 0 },
    start('ws_page', { type: 'open_page', url }, 1),
    { type: 'response.output_item.added', output_index: 2, item: { type: 'message', id: 'msg_reply' } },
    { type: 'response.output_text.delta', item_id: 'msg_reply', output_index: 2, content_index: 0, delta: '行情' },
    { type: 'response.output_item.done', output_index: 0, item: { type: 'web_search_call', id: 'ws_lookup',
      status: 'completed', action: { type: 'search', sources: [{ type: 'url', url }] } } },
    { type: 'response.output_item.done', output_index: 2, item: { type: 'message', id: 'msg_reply' } },
    { type: 'response.completed', response: {} },
  ]));
  const chunks = await searchChunks(createTransport(() => options));
  assert(!chunks.some((chunk) => chunk.type === 'error'));
  const textIndex = chunks.findIndex((chunk) => chunk.type === 'text-delta');
  assert(textIndex > 0);
  const beforeText = chunks.slice(0, textIndex).findLast((chunk) => chunk.messageMetadata?.searchSteps).messageMetadata.searchSteps;
  assert.deepEqual(beforeText.map(({ id, kind, status }) => [id, kind, status]), [
    ['ws_lookup', 'search', 'running'], ['ws_page', 'open_page', 'running'],
  ]);
  assert.deepEqual(beforeText[0].queries, ['市场行情']);
  assert.equal(beforeText[1].url, url);
  const afterText = chunks.findLast((chunk) => chunk.messageMetadata?.searchSteps).messageMetadata.searchSteps;
  assert.deepEqual(afterText.map(({ id, status }) => [id, status]), [['ws_lookup', 'completed'], ['ws_page', 'failed']]);
  assert.deepEqual(afterText[0].queries, ['市场行情']);
  assert.equal(afterText[0].sources[0].url, url);
});

const messagesFlash = {
  ...flash, connection: { provider: 'anthropic', model: 'deepseek-flash' },
  baseURL: 'https://api.deepseek.com/anthropic/v1', usePageSelection: false, source: null,
};
const messageStart = (usage) => ({ type: 'message_start', message: { id: 'msg-fixture', usage, content: [] } });
const blockStart = (index, content_block) => ({ type: 'content_block_start', index, content_block });
const blockDelta = (index, delta) => ({ type: 'content_block_delta', index, delta });
const blockStop = (index) => ({ type: 'content_block_stop', index });
const messageDelta = (usage, stop_details) => ({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_details }, usage });
const messageStop = { type: 'message_stop' };
const formatError = '回复格式有误，请检查 API 接口是否匹配。';
const searchResultURL = 'https://example.org/result/0';

test('DeepSeek Messages keeps three turn prefixes stable across midnight and transport recreation, and replaces stale receipts', async (t) => {
  const start = new Date(2026, 11, 8, 23, 59);
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const storage = {};
  const storageKey = 'deepSeekFileReceipts:v1';
  const key = 'fixture-cache-secret';
  const filename = 'brief.txt';
  const text = 'Long-lived attachment content.\n';
  const options = { ...messagesFlash, source, usePageSelection: true, effort: 'off' };
  fixtureStorage(t, { id: options.keyId, ...options.connection, baseURL: options.baseURL, secret: key }, {
    get: async (name) => structuredClone({ [name]: storage[name] }),
    set: async (items) => Object.assign(storage, structuredClone(items)),
  });
  const digest = (value) => createHash('sha256').update(value).digest('hex');
  const receiptKey = digest(JSON.stringify([options.baseURL, digest(key), filename, text]));
  const expired = 'a'.repeat(64);
  storage[storageKey] = { [expired]: { id: 'file-expired', expires_at: Math.floor(start.getTime() / 1000) - 1 } };
  const expiresAt = Math.floor(start.getTime() / 1000) + 3600;
  const bodies = [];
  const files = [];
  let uploads = 0;
  let reject = 'none';
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const { pathname } = new URL(input);
    if (pathname === '/files') {
      assert.deepEqual(storage[storageKey], {});
      const file = init.body.get('file');
      assert.equal(file.name, filename);
      assert.equal(await file.text(), text);
      uploads++;
      return Response.json({ id: `file-${uploads}`, expires_at: expiresAt, filename });
    }
    assert.equal(pathname, '/anthropic/v1/messages');
    const body = JSON.parse(init.body);
    const fileId = body.messages[0].content.find(({ type }) => type === 'document').source.file_id;
    bodies.push(body);
    files.push(fileId);
    if (reject === 'all' || reject === 'first' && fileId === 'file-1') {
      return Response.json({ error: { code: 'file_reference_unavailable', message: 'fixture rejected file' } }, { status: 400 });
    }
    return wireStream([
      messageStart({ input_tokens: 100 }), blockStart(0, { type: 'text', text: '' }),
      blockDelta(0, { type: 'text_delta', text: `Reply ${bodies.length}` }), blockStop(0),
      messageDelta({ output_tokens: 7 }), messageStop,
    ].map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join(''));
  });

  let transport = createTransport(() => options);
  const history = [];
  async function sendTurn(turn, parts) {
    history.push({ id: `q${turn}`, role: 'user', parts });
    const stream = await transport.sendMessages({ trigger: 'submit-message', chatId: `thread-${turn >= 3 ? 2 : 1}`,
      messages: structuredClone(history) });
    let reply;
    for await (const message of readUIMessageStream({ stream, terminateOnError: true })) reply = message;
    assert.ok(reply.parts.some(({ type }) => type === 'text'));
    history.push(reply);
  }

  await sendTurn(1, [{ type: 'text', text: 'Read the attachment.' }, {
    type: 'text', text: `<attachment name="${filename}">\n${text}\n</attachment>`,
    providerMetadata: { dsquick: { filename, id: 'local-document' } },
  }]);
  assert.deepEqual(storage[storageKey], { [receiptKey]: { id: 'file-1', expires_at: expiresAt } });
  t.mock.timers.setTime(start.getTime() + 2 * 60_000);
  await sendTurn(2, [{ type: 'text', text: 'What does it cover?' }]);
  transport = createTransport(() => options);
  await sendTurn(3, [{ type: 'text', text: 'Summarize the first section.' }]);
  assert.deepEqual(files, ['file-1', 'file-1', 'file-1']);
  assert.equal(uploads, 1);
  for (let index = 1; index < bodies.length; index++) {
    const previous = bodies[index - 1];
    assert.equal(JSON.stringify(bodies[index].system), JSON.stringify(previous.system));
    assert.equal(JSON.stringify(bodies[index].tools), JSON.stringify(previous.tools));
    assert.equal(JSON.stringify(bodies[index].messages.slice(0, previous.messages.length)), JSON.stringify(previous.messages));
  }
  assert.equal(bodies[0].cache_control, undefined);
  assert.ok(bodies[0].tools.some(({ name }) => name === 'readPage'));
  assert.ok(bodies[0].tools.some(({ type }) => type === 'web_search_20250305'));

  reject = 'first';
  await sendTurn(4, [{ type: 'text', text: 'What else matters?' }]);
  assert.deepEqual(files.slice(3), ['file-1', 'file-2']);
  assert.deepEqual(storage[storageKey], { [receiptKey]: { id: 'file-2', expires_at: expiresAt } });
  transport = createTransport(() => options);
  await sendTurn(5, [{ type: 'text', text: 'Quote the first sentence.' }]);
  assert.equal(files.at(-1), 'file-2');
  assert.equal(uploads, 2);

  reject = 'all';
  const failed = await searchChunks(transport, [...history, { id: 'q6', role: 'user', parts: [{ type: 'text', text: 'Follow up.' }] }]);
  assert.equal(failed.filter(({ type }) => type === 'error').length, 1);
  assert.deepEqual(files.slice(6), ['file-2', 'file-3']);
  assert.deepEqual(storage[storageKey], {});
});

test('Claude uses an ephemeral history breakpoint without modifying earlier messages', async (t) => {
  const options = { ...messagesFlash, connection: { provider: 'anthropic', model: 'claude-sonnet-4-6' },
    baseURL: 'https://example.org/v1', effort: 'high' };
  const bodies = [];
  t.mock.method(globalThis, 'fetch', async (_input, init) => {
    bodies.push(JSON.parse(init.body));
    return wireStream([
      messageStart({ input_tokens: 20 }), blockStart(0, { type: 'text', text: '' }),
      blockDelta(0, { type: 'text_delta', text: 'Response' }), blockStop(0),
      messageDelta({ output_tokens: 4 }), messageStop,
    ].map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join(''));
  });
  const agent = await createAgent(options, 'fixture-key');
  const first = { role: 'user', content: 'Read this.' };
  assert.equal(await (await agent.stream({ messages: [first] })).text, 'Response');
  assert.equal(await (await agent.stream({ messages: [first, { role: 'assistant', content: 'Response' },
    { role: 'user', content: 'Now summarize.' }] })).text, 'Response');
  for (const body of bodies) {
    assert.deepEqual(body.cache_control, { type: 'ephemeral' });
    assert.equal(body.thinking.type, 'adaptive');
  }
  assert.equal(JSON.stringify(bodies[0].system), JSON.stringify(bodies[1].system));
  assert.equal(JSON.stringify(bodies[0].messages[0]), JSON.stringify(bodies[1].messages[0]));
});

function wireStream(data) {
  const bytes = new TextEncoder().encode(data);
  let offset = 0;
  return new Response(new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) controller.close();
      else {
        controller.enqueue(bytes.subarray(offset, offset + 37));
        offset += 37;
      }
    },
  }), { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
}

test('DeepSeek Messages normalizes web search results, queries, citations and fetch blocks before SDK validation', async (t) => {
  fixtureStorage(t, { id: messagesFlash.keyId, ...messagesFlash.connection, baseURL: messagesFlash.baseURL, secret: 'fixture-key' });
  const results = Array.from({ length: 28 }, (_, index) => ({
    type: 'web_search_result', url: `https://example.org/result/${index}`,
    title: index === 1 ? null : `搜索结果 ${index}`, encrypted_content: index === 2 ? null : undefined,
    page_age: index === 3 ? 1797499320 : null, site_name: index === 0 ? '研究站点' : null,
  }));
  const page = 'https://example.org/article';
  const chunks = [
    messageStart({ input_tokens: null }),
    blockStart(0, { type: 'server_tool_use', id: 'search', name: 'deepseek_web_search',
      input: JSON.stringify({ action: 'search', queries: ['测试查询', '另一个查询'] }) }),
    blockStop(0),
    blockStart(1, { type: 'web_search_tool_result', tool_use_id: 'search', content: results }), blockStop(1),
    blockStart(2, { type: 'server_tool_use', id: 'failed-search', name: 'web_search' }),
    blockDelta(2, { type: 'input_json_delta', partial_json: '{"query":"补查' }),
    blockDelta(2, { type: 'input_json_delta', partial_json: '关键词"}' }), blockStop(2),
    blockStart(3, { type: 'web_search_tool_result', tool_use_id: 'failed-search',
      content: [{ type: 'web_search_tool_result_error', error_code: 'unavailable' }] }), blockStop(3),
    blockStart(4, { type: 'server_tool_use', id: 'read', name: 'deepseek_read_url', input: { action: 'read_link', url: page } }),
    blockStop(4),
    blockStart(5, { type: 'web_fetch_tool_result', tool_use_id: 'read', content: {
      type: 'web_fetch_result', url: page, published_at: null,
      content: { type: 'document', title: '原文', source: { type: 'text', media_type: 'text/plain', data: '' } },
    } }), blockStop(5),
    blockStart(6, { type: 'text', text: '' }),
    blockDelta(6, { type: 'text_delta', text: '有依据的回复' }),
    blockDelta(6, { type: 'citations_delta', citation: {
      type: 'web_search_result_location', url: searchResultURL, title: null, encrypted_index: null,
    } }),
    blockDelta(6, { type: 'citations_delta', citation: {
      type: 'web_search_result_location', url: page, title: '原文', cited_text: '有依据的回复',
    } }),
    blockStop(6),
    messageDelta({ output_tokens: null, input_tokens: 41, cache_read_input_tokens: 3,
      iterations: [{ type: 'server_inference' }] }, {}),
    messageDelta({ output_tokens: 11 }),
    messageStop,
  ];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    assert.equal(new URL(input).pathname, '/anthropic/v1/messages');
    assert.equal(JSON.parse(init.body).tools[0].type, 'web_search_20250305');
    return wireStream(['\uFEFF: keep-alive\r\n\r\n', 'event: ping\r\ndata: {}\r\n\r\n', 'data:\r\n\r\n',
      ...chunks.map((chunk) => `event: ${chunk.type}\r\ndata: ${JSON.stringify(chunk, null, 1).replaceAll('\n', '\r\ndata: ')}\r\n\r\n`),
      'event: heartbeat\r\ndata: {"type":"heartbeat"}\r\n\r\n'].join(''));
  });
  const received = await searchChunks(createTransport(() => messagesFlash));
  assert.deepEqual(received.filter(({ type }) => type === 'error'), []);
  const firstText = received.findIndex(({ type }) => type === 'text-delta');
  const firstQuery = received.findIndex((chunk) => chunk.messageMetadata?.searchSteps?.[0]?.queries?.includes('测试查询'));
  assert(firstQuery >= 0 && firstQuery < firstText);
  const reply = await receiveSearchReply(createTransport(() => messagesFlash));
  assert.deepEqual(reply.parts.filter(({ type }) => type === 'text').map(({ text }) => text), ['有依据的回复']);
  assert.deepEqual(reply.parts.filter(({ type }) => type === 'source-url').map(({ url, title }) => [url, title]),
    [[searchResultURL, '搜索结果 0'], [page, '原文']]);
  const [search, failed, read] = reply.metadata.searchSteps;
  assert.equal(search.status, 'completed');
  assert.equal(search.sources.length, 28);
  assert.equal(search.sources[0].siteName, '研究站点');
  assert.deepEqual([failed.status, failed.queries], ['failed', ['补查关键词']]);
  assert.deepEqual([read.kind, read.status, read.url], ['read_link', 'completed', page]);
  assert.deepEqual([reply.metadata.inputTokens, reply.metadata.outputTokens, reply.metadata.totalTokens], [44, 11, 55]);
});

test('DeepSeek Messages keeps missing usage distinct from zero', async (t) => {
  fixtureStorage(t, { id: messagesFlash.keyId, ...messagesFlash.connection, baseURL: messagesFlash.baseURL, secret: 'fixture-key' });
  t.mock.method(globalThis, 'fetch', async () => responseStream([
    messageStart(), blockStart(0, { type: 'text', text: '' }), blockDelta(0, { type: 'text_delta', text: '回复' }),
    blockStop(0), messageDelta(), messageStop,
  ]));
  const reply = await receiveSearchReply(createTransport(() => messagesFlash));
  for (const key of ['inputTokens', 'outputTokens', 'totalTokens']) assert.equal(reply.metadata[key], undefined);
});

test('DeepSeek Messages preserves server failures and rejects wrong protocols, malformed frames and incomplete streams', async (t) => {
  fixtureStorage(t, { id: messagesFlash.keyId, ...messagesFlash.connection, baseURL: messagesFlash.baseURL, secret: 'fixture-key' });
  const text = [blockStart(0, { type: 'text', text: '' }), blockDelta(0, { type: 'text_delta', text: '部分内容' }), blockStop(0)];
  const start = messageStart({ input_tokens: 3 });
  const cases = [
    { response: () => Response.json({ choices: [] }), expected: formatError },
    { response: () => responseStream([{ choices: [] }]), expected: formatError },
    { response: () => wireStream('data: {"type":\n\n'), expected: formatError },
    { response: () => responseStream([messageStart({ input_tokens: 'bad' }), messageStop]), expected: formatError },
    { response: () => responseStream([start, ...text]), expected: formatError },
    { response: () => responseStream([start, messageStart({ input_tokens: 3 }), ...text, messageStop]),
      expected: undefined },
    { response: () => responseStream([start, { ...start, message: { ...start.message, id: 'different-message' } }, messageStop]),
      expected: formatError },
    { response: () => responseStream([start, blockStart(0, { type: 'unknown_tool_result' }), ...text, messageStop]),
      expected: formatError },
    { response: () => responseStream([start, blockStart(0, { type: 'server_tool_use', id: 'bad', name: 'web_search', input: ['bad'] }),
      messageStop]), expected: formatError },
    { response: () => responseStream([start, blockStart(0, { type: 'web_search_tool_result', tool_use_id: 'bad',
      content: [{ type: 'unknown_result', url: searchResultURL }] }), messageStop]), expected: formatError },
    { response: () => responseStream([start, ...text, messageDelta({ output_tokens: 'bad' }), messageStop]),
      expected: formatError },
    { response: () => responseStream([start, { type: 'error', error: { type: 'overloaded_error', message: 'fixture overload' } }]),
      expected: '模型服务在回复过程中返回错误。' },
    { response: () => responseStream([{ error: { message: 'generation unavailable' } }]),
      expected: '模型服务请求失败（HTTP 500），请稍后重试。' },
  ];
  for (const [index, { response, expected }] of cases.entries()) {
    const mockedFetch = t.mock.method(globalThis, 'fetch', async () => response());
    const chat = new Chat({ transport: createTransport(() => messagesFlash) });
    await chat.sendMessage({ text: '测试失败响应' });
    assert.equal(chat.error?.message, expected, `response fixture ${index}`);
    assert.equal(mockedFetch.mock.callCount(), 1);
    mockedFetch.mock.restore();
  }
});

test('citations deduplicate and collapse in restored messages, and an empty assistant reply has no Copy action', () => {
  const sources = Array.from({ length: 27 }, (_, index) => ({
    type: 'source-url', sourceId: `source-${index}`, url: `https://example.org/${index}`,
    title: index === 0 ? ' ' : `标题 ${index}`,
  }));
  const contents = [...sources, { ...sources[0], title: '第一个有效标题' },
    { ...sources[0], title: '后来的标题' }, { ...sources[0], url: 'javascript:alert(1)' }];
  const render = (parts) => {
    function Fixture() {
      const runtime = useExternalStoreRuntime({
        messages: [{ id: 'restored', role: 'assistant', parts }], convertMessage: toThreadMessage,
      });
      return createElement(AssistantRuntimeProvider, { runtime }, createElement(Thread, {
        toolbar: createElement('header', { className: 'conversation-bar' }, '会话'),
        pricing: {}, onOpenSettings() {}, quoteDisabled: true,
      }));
    }
    return renderToStaticMarkup(createElement(Fixture));
  };
  const text = { type: 'text', text: '回答' };
  const crowded = render([text, ...contents]);
  assert.match(crowded, /引用来源 · 27/);
  assert.match(crowded, /aria-expanded="false".*展开全部/);
  assert.match(crowded, /第一个有效标题/);
  assert.doesNotMatch(crowded, /后来的标题|javascript:|example\.org\/4/);
  assert.equal((crowded.match(/class="message-citation"/g) ?? []).length, 4);
  assert.match(crowded, /class="conversation-feed"><header class="conversation-bar">/);
  assert.match(crowded, /aria-label="复制回复"/);
  assert.doesNotMatch(render([text, ...sources.slice(0, 3)]), /展开全部/);
  assert.doesNotMatch(render([{ ...text, text: '  ' }, ...contents]), /复制回复|message-citations/);
});

for (const evidence of ['citation', 'usage', 'none']) {
  test(`Chat and assistant-ui retain provider search evidence from ${evidence} SSE`, async (t) => {
    const options = evidence === 'usage' ? flash : { ...flash, connection: { provider: 'custom', model: 'gpt-5-search-api' } };
    fixtureStorage(t, { id: options.keyId, ...options.connection, baseURL: options.baseURL, secret: 'fixture-key' });
    const url = 'https://example.org/article';
    const annotation = { type: 'url_citation', url_citation: { url, title: '报道', start_index: 0, end_index: 2 } };
    const chunks = evidence === 'citation' ? [
      { choices: [{ index: 0, delta: { annotations: [annotation] } }] },
      { choices: [{ index: 0, message: { annotations: [annotation, { ...annotation,
        url_citation: { ...annotation.url_citation, url: 'https://example.org/second' } }] }, finish_reason: 'stop' }] },
    ] : evidence === 'usage' ? [
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { server_tool_use: { tool_search: 2 } } },
    ] : [{ choices: [{ index: 0, delta: { content: `正文 ${url}`, annotations: [
      { type: 'url_citation', url_citation: { url: 'javascript:alert(1)' } },
    ] }, finish_reason: 'stop' }] }];
    t.mock.method(globalThis, 'fetch', async () => {
      const sse = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\r\n\r\n`).join('') + 'data: [DONE]\r\n\r\n';
      const bytes = new TextEncoder().encode(sse);
      return new Response(new ReadableStream({ start(controller) {
        for (let offset = 0; offset < bytes.length; offset += 5) controller.enqueue(bytes.subarray(offset, offset + 5));
        controller.close();
      } }), { headers: { 'Content-Type': 'text/event-stream' } });
    });
    const chat = new Chat({ transport: createTransport(() => options) });
    const visible = createTranscript();
    await chat.sendMessage({ text: '核对行情' });
    assert.equal(chat.status, 'ready');
    const reply = toThreadMessage(visible(chat.messages).at(-1));
    assert.equal(reply.role, 'assistant');
    assert.equal(reply.metadata.custom.searchRequested, evidence === 'none' ? undefined : true);
    assert.equal(reply.metadata.custom.searchCalls, evidence === 'usage' ? 2 : undefined);
    assert.equal(reply.metadata.custom.searchSteps, undefined);
    assert.deepEqual(reply.content.filter((part) => part.type === 'source').map(({ url, title }) => [url, title]),
      evidence === 'citation' ? [[url, '报道'], ['https://example.org/second', '报道']] : []);
    assert.equal(transcript(chat.messages).at(-1).id, reply.id);
    const markup = renderToStaticMarkup(createElement(SearchView, { chat, visible }));
    if (evidence === 'none') assert.doesNotMatch(markup, /message-search-activity/);
    else {
      assert.match(markup, /<summary title="联网过程"/);
      assert.match(markup, /服务未提供步骤详情/);
      assert.doesNotMatch(markup, /<ol/);
    }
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
    assert.match(requests[0].body.messages[0].content, /需要时效信息/);
    assert.equal(requests[1].body.messages[0].content, requests[0].body.messages[0].content.replace(
      /需要时效信息.*$/, '本轮没有联网搜索工具。需要实时资料时请说明限制，不能声称已联网查证。'));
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
