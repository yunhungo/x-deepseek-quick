/**
 * @created 2026-12-07
 * @description 从 SDK 用量中保留服务真实报告的 Token 字段
 * @author yunhungo
 */
import type { LanguageModelUsage } from 'ai';
import type { ProviderId } from '@/extension/api-providers.js';

export const usageFields = ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens'] as const;
export type UsageField = (typeof usageFields)[number];

export function tokenCount(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function usageDetail(value: unknown, key: string): unknown {
  return value && typeof value === 'object' && Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined;
}

export function requestUsage(usage: LanguageModelUsage, provider: ProviderId): Partial<Record<UsageField, number>> {
  const raw = usage.raw;
  let input = tokenCount(usage.inputTokens);
  let output = tokenCount(usage.outputTokens);
  let cached = tokenCount(usage.inputTokenDetails?.cacheReadTokens ?? usage.cachedInputTokens);
  let cacheWrite = tokenCount(usage.inputTokenDetails?.cacheWriteTokens);
  let reasoning = tokenCount(usage.outputTokenDetails?.reasoningTokens ?? usage.reasoningTokens);
  if (raw && provider === 'google') {
    if (raw.promptTokenCount == null) input = undefined;
    if (raw.candidatesTokenCount == null && raw.thoughtsTokenCount == null) output = undefined;
    if (raw.cachedContentTokenCount == null) cached = undefined;
    if (raw.thoughtsTokenCount == null) reasoning = undefined;
  }
  if (raw && provider === 'openai') {
    cached = tokenCount(usageDetail(raw.input_tokens_details, 'cached_tokens'));
    reasoning = tokenCount(usageDetail(raw.output_tokens_details, 'reasoning_tokens'));
  }
  if (raw && provider === 'anthropic') {
    if (raw.dsquick_missing_input_tokens === true) input = undefined;
    if (raw.dsquick_missing_output_tokens === true) output = undefined;
    if (raw.cache_read_input_tokens == null) cached = undefined;
    if (raw.cache_creation_input_tokens == null) cacheWrite = undefined;
  }
  const total = tokenCount(raw?.total_tokens ?? raw?.totalTokenCount) ??
    (input !== undefined && output !== undefined ? tokenCount(usage.totalTokens) : undefined);
  return { inputTokens: input, outputTokens: output, totalTokens: total,
    cacheReadTokens: cached, cacheWriteTokens: cacheWrite, reasoningTokens: reasoning };
}
