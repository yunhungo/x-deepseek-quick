/**
 * @created 2026-12-05
 * @description 验证 HTTP、流内错误及网络异常的提示优先级和信息隔离
 * @author yunhungo
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { APICallError } from 'ai';
import { createServer } from 'vite';
import { sourceAlias } from '../source-alias.mjs';

const server = await createServer({
  configFile: false, resolve: { alias: sourceAlias },
  server: { middlewareMode: true, ws: false, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
after(() => server.close());
const { requestError } = await server.ssrLoadModule('/extension/workspace/request-error.ts');
const { contextError } = await server.ssrLoadModule('/extension/workspace/request-context.ts');
const connection = { provider: 'openai', model: 'gpt-6-sol' };

function apiError(statusCode, responseBody, message = 'fixture failure') {
  return new APICallError({ message, url: 'https://example.org/api', statusCode, responseBody,
    requestBodyValues: { private: 'secret marker' } });
}

test('HTTP error classification respects status and targeted parameter errors', () => {
  assert.equal(requestError(apiError(413, 'context_length_exceeded'), connection), contextError);
  assert.match(requestError(apiError(413, 'payload size'), connection), /请求体太大/);
  assert.match(requestError(apiError(401, 'web_search rejected'), connection), /API Key.*HTTP 401/);
  assert.match(requestError(apiError(403, 'web_search rejected'), connection), /拒绝了联网搜索/);
  assert.match(requestError(apiError(403, 'model_not_found'), connection), /无权访问.*HTTP 403/);
  assert.match(requestError(apiError(404, 'model_not_found'), connection), /无法使用所选模型/);
  assert.match(requestError(apiError(404, ''), connection), /OpenAI Responses.*HTTP 404/);
  assert.match(requestError(apiError(422, 'reasoning_effort'), connection), /思考级别/);
  assert.match(requestError(apiError(422, 'max_completion_tokens'), connection), /输出长度/);
  assert.match(requestError(apiError(429, 'insufficient_quota'), connection), /余额或配额/);
  assert.match(requestError(apiError(429, ''), connection), /过于频繁/);
  assert.match(requestError(apiError(503, 'context_length_exceeded'), connection), /服务繁忙/);
});

test('stream errors are validated and opaque failures do not expose payloads or credentials', () => {
  assert.match(requestError({ message: 'failure', code: 'context_length_exceeded' }, connection), /上下文上限/);
  assert.match(requestError({ message: 'failure', type: 'rate_limit_error' }, connection), /过于频繁/);
  assert.match(requestError({ message: 'failure', type: 'authentication_error' }, connection), /未通过验证/);
  assert.match(requestError({ message: 'failure', statusCode: 200 }, connection), /未取得明确/);
  assert.match(requestError({ message: 'failure', code: { raw: 'secret marker' } }, connection), /未取得明确/);
  assert.match(requestError(new TypeError('fetch failed'), connection), /无法连接/);
  assert.match(requestError(new DOMException('timeout', 'TimeoutError'), connection), /响应超时/);
  assert.match(requestError(apiError(200, '', 'Failed to process successful response'), connection), /传输中断/);
  for (const error of [apiError(500, 'secret marker'), { message: 'secret marker' }, new Error('secret marker')]) {
    assert.doesNotMatch(requestError(error, connection), /secret marker|example\.org/);
  }
});
