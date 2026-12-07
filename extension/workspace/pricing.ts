/**
 * @created 2026-12-07
 * @description 解析模型价格并按本次请求的 Token 用量计算分项费用
 * @author yunhungo
 */
import { z } from 'zod';
import { normalizeModelPricing, presetPricing } from '@/extension/model-pricing.js';
import type { ModelPricing } from '@/extension/model-pricing.js';
import type { MessageMetadata } from './conversation-history';

export type { ModelPricing };
export const modelPricingSchema = z.unknown().transform((value, ctx): ModelPricing => {
  const pricing = normalizeModelPricing(value);
  if (pricing) return pricing;
  ctx.addIssue({ code: 'custom', message: '模型价格无效。' });
  return z.NEVER;
});

export function resolvePricing(model: string, custom: Record<string, ModelPricing>) {
  const configured = Object.hasOwn(custom, model) ? modelPricingSchema.safeParse(custom[model]).data : undefined;
  if (configured) return { pricing: configured, source: 'custom' as const };
  const preset = presetPricing(model);
  return preset && { pricing: preset, source: 'preset' as const };
}

export function calculateUsageCost(usage: Pick<MessageMetadata, 'inputTokens' | 'outputTokens' | 'cacheReadTokens'>, pricing: ModelPricing) {
  const { inputTokens, outputTokens, cacheReadTokens } = usage;
  const cacheRate = pricing.cacheReadPerMillion;
  const cached = cacheRate !== undefined && cacheReadTokens !== undefined
    ? Math.min(cacheReadTokens, inputTokens ?? cacheReadTokens) : undefined;
  const inputCost = inputTokens === undefined ? undefined : (inputTokens - (cached ?? 0)) * pricing.inputPerMillion / 1_000_000;
  const cacheCost = cached === undefined || cacheRate === undefined ? undefined : cached * cacheRate / 1_000_000;
  const outputCost = outputTokens === undefined ? undefined : outputTokens * pricing.outputPerMillion / 1_000_000;
  const totalCost = inputCost === undefined || outputCost === undefined ? undefined : inputCost + (cacheCost ?? 0) + outputCost;
  return { inputCost, cacheCost, outputCost, totalCost };
}

const amountFormat = new Intl.NumberFormat('en-US', { useGrouping: false, maximumSignificantDigits: 12 });
export function formatAmount(value: number, currency: ModelPricing['currency']) {
  return (currency === 'CNY' ? '¥' : '$') + amountFormat.format(value);
}
