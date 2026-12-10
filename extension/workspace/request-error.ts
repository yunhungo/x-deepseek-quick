/**
 * @created 2026-12-05
 * @description 将 SDK 与流式接口错误归类为可显示的聊天提示
 * @author yunhungo
 */
import { APICallError, EmptyResponseBodyError, InvalidPromptError, InvalidResponseDataError,
  JSONParseError, MessageConversionError, TypeValidationError } from 'ai';
import { z } from 'zod';
import { apiProviders } from '@/extension/api-providers.js';
import type { Connection } from './config';
import { contextError } from './request-context';

const streamError = z.object({
  message: z.string(),
  code: z.union([z.string(), z.number()]).nullish(),
  type: z.string().nullish(),
  param: z.string().nullish(),
  statusCode: z.number().int().min(400).max(599).optional(),
});

function invalidResponse(error: unknown) {
  return JSONParseError.isInstance(error) || InvalidResponseDataError.isInstance(error) || TypeValidationError.isInstance(error);
}

export function requestError(error: unknown, { provider }: Connection) {
  const api = APICallError.isInstance(error) ? error : undefined;
  // The Messages SDK serializes validation failures in the initial SSE frame as HTTP 500.
  const initialMessagesValidation = provider === 'anthropic' && api?.statusCode === 500 &&
    api.responseHeaders?.['content-type']?.startsWith('text/event-stream') &&
    api.responseBody?.startsWith('{"name":"AI_TypeValidationError","cause":');
  if (invalidResponse(error) || (api?.statusCode === 200 && invalidResponse(api.cause)) || initialMessagesValidation) {
    return '回复格式有误，请检查 API 接口是否匹配。';
  }
  // Providers can report failures inside an HTTP 200 stream instead of rejecting the HTTP request.
  const streamed = !api && !(error instanceof Error) ? streamError.safeParse(error).data : undefined;
  const status = api?.statusCode ?? streamed?.statusCode;
  const errorMessage = error instanceof Error ? error.message : streamed?.message ?? '';
  const detail = [errorMessage, api?.responseBody?.slice(0, 8192), streamed?.code, streamed?.type, streamed?.param].join(' ');
  if (api || streamed) {
    const marker = api && status && status >= 400 ? `（HTTP ${status}）` : '';
    if ((!status || [400, 413, 422].includes(status)) && /context_length_exceeded|context.window|maximum context length|prompt is too long|input.{0,25}exceeds.{0,30}(?:limit|token)|too many (?:input )?tokens|上下文.{0,10}(?:超过|超出|过长)/i.test(detail)) return contextError;
    if (status === 413) return '请求体太大，请缩短提问或移除附件后再发送。';
    if (status === 402 || ((status === 400 || status === 429 || streamed) &&
      /insufficient_quota|quota_exhausted|no credits remaining/i.test(detail))) return '服务账户余额或配额不足，请检查服务商账户。';
    if (status === 408 || status === 504) return '服务响应超时，可以稍后重试。';
    if (status === 401 || streamed?.type === 'authentication_error') return `API Key 未通过验证${marker}。`;
    const invalid = status === 400 || status === 404 || status === 422;
    if ((invalid || status === 403 || (streamed && !status)) && /web[ _-]?search|search tool|联网搜索/i.test(detail)) {
      return '当前服务拒绝了联网搜索。可以关闭搜索后重试。';
    }
    if (status === 403) return `当前 API Key 无权访问该服务或模型${marker}。`;
    if (invalid || (streamed && !status)) {
      if (/model_not_found|model_not_available|no_such_model/i.test(detail))
        return `此 API Key 无法使用所选模型，请检查模型 ID 和权限${marker}。`;
      if (/service_tier|serviceTier/i.test(detail))
        return `服务拒绝了当前速度设置，请将请求速度改回「自动」${marker}。`;
      if (/reasoning_effort|reasoning\.effort/i.test(detail))
        return `服务拒绝了当前思考级别，请换个级别或选择「自动」${marker}。`;
      if (/max_completion_tokens|max_output_tokens|max_tokens/i.test(detail))
        return `服务拒绝了输出长度参数，请检查所选 API 接口${marker}。`;
      if (status === 404) return `未找到请求接口或模型，请检查 API Base URL、${apiProviders[provider].label} 和模型 ID${marker}。`;
      if (invalid || streamed?.type === 'invalid_request_error') return `服务拒绝了请求参数，请检查模型设置${marker}。`;
    }
    if (status === 429 || /rate_limit_exceeded|rate_limit_error/i.test(String(streamed?.code ?? streamed?.type ?? ''))) return `当前请求过于频繁，请稍后重试${marker}。`;
    if (status === 503 || status === 529) return '模型服务繁忙，请稍后重试。';
    if (streamed) return '模型服务在回复过程中返回错误。';
    if (status && status >= 400) return `模型服务请求失败${marker}，请稍后重试。`;
    if (api?.message === 'Failed to process successful response') return '回复传输中断了。';
  }
  if (error instanceof Error && /timeout|timed out/i.test(`${error.name} ${errorMessage}`)) return '服务响应超时，可以稍后重试。';
  if ((api && !status) || (error instanceof TypeError && /failed to fetch|fetch failed|network/i.test(errorMessage))) return '无法连接到 API 服务，请检查网络或 API 地址。';
  if (InvalidPromptError.isInstance(error) || MessageConversionError.isInstance(error)) return '本轮提问或附件无法转换为 API 请求。';
  if (EmptyResponseBodyError.isInstance(error)) return '服务返回了空回复。';
  return '请求失败，未取得明确的错误原因。';
}
