/**
 * @created 2026-12-07
 * @description 按回复和模型汇总当前会话的用量与人民币费用
 * @author yunhungo
 */
import type { WorkspaceMessage } from './agent';
import type { MessageMetadata } from './conversation-history';
import { calculateUsageCost, resolvePricing } from './pricing';
import type { ModelPricing } from './pricing';
import { usageFields } from './request-usage';
import type { UsageField } from './request-usage';

type CostField = 'inputCost' | 'cacheCost' | 'outputCost';
const costFields: CostField[] = ['inputCost', 'cacheCost', 'outputCost'];

type CostSubtotal = Partial<Record<CostField, number>> & {
  totalCost: number;
  pricedCount: number;
  partialCount: number;
};

export type SessionUsage = Partial<Record<UsageField | 'cacheMissTokens', number>> & {
  replyCount: number;
  trackedCount: number;
  missingUsageCount: number;
  unpricedCount: number;
  totalDurationMs?: number;
  cacheHitRate?: number;
  cost?: CostSubtotal;
  models: (CostSubtotal & { model: string })[];
};

export function completedReplyUsage(messages: readonly WorkspaceMessage[]) {
  const replies: (MessageMetadata | undefined)[] = [];
  for (const { role, metadata, parts } of messages) {
    if (role !== 'assistant' || metadata?.failure || (metadata?.outcome && metadata.outcome !== 'length')) continue;
    if (parts.some((part) => (part.type === 'text' || part.type === 'reasoning') && part.state === 'streaming' ||
      part.type === 'tool-readPage' && part.state === 'approval-requested')) continue;
    if (parts.some((part) => (part.type === 'text' || part.type === 'reasoning') && part.text.trim())) replies.push(metadata);
  }
  return replies;
}

function add<T extends string>(target: Partial<Record<T, number>>, field: T, value: number | undefined) {
  if (value !== undefined) target[field] = (target[field] ?? 0) + value;
}

function emptyCost(): CostSubtotal {
  return { totalCost: 0, pricedCount: 0, partialCount: 0 };
}

function addCost(subtotal: CostSubtotal, cost: ReturnType<typeof calculateUsageCost>) {
  subtotal.pricedCount++;
  if (cost.totalCost === undefined) subtotal.partialCount++;
  for (const field of costFields) {
    add(subtotal, field, cost[field]);
    subtotal.totalCost += cost[field] ?? 0;
  }
}

export function aggregateSessionUsage(replies: readonly (MessageMetadata | undefined)[], pricing: Record<string, ModelPricing>): SessionUsage {
  const usage: SessionUsage = { replyCount: replies.length, trackedCount: 0, missingUsageCount: 0, unpricedCount: 0,
    models: [] };
  let totalCost: CostSubtotal | undefined;
  const modelCosts = new Map<string, CostSubtotal & { model: string }>();
  const modelPrices = new Map<string, ReturnType<typeof resolvePricing>>();
  let comparableInput = 0;
  let comparableHits = 0;

  for (const reply of replies) {
    const { model, durationMs, inputTokens, outputTokens, totalTokens, cacheReadTokens } = reply ?? {};
    add(usage, 'totalDurationMs', durationMs);
    if (model && !modelPrices.has(model)) modelPrices.set(model, resolvePricing(model, pricing));
    const rate = model ? modelPrices.get(model)?.pricing : undefined;
    if (!rate) usage.unpricedCount++;
    if (!reply || !usageFields.some((field) => reply[field] !== undefined)) continue;

    usage.trackedCount++;
    for (const field of usageFields) add(usage, field, reply[field]);
    if (totalTokens === undefined && inputTokens !== undefined && outputTokens !== undefined) {
      add(usage, 'totalTokens', inputTokens + outputTokens);
    }
    if (inputTokens !== undefined && cacheReadTokens !== undefined) {
      const hits = Math.min(inputTokens, cacheReadTokens);
      comparableInput += inputTokens;
      comparableHits += hits;
      add(usage, 'cacheMissTokens', inputTokens - hits);
    }
    if (!model || !rate) continue;
    const cost = calculateUsageCost(reply, rate);
    if (!costFields.some((field) => cost[field] !== undefined)) continue;

    totalCost ??= emptyCost();
    addCost(totalCost, cost);

    const modelSubtotal = modelCosts.get(model) ?? { ...emptyCost(), model };
    addCost(modelSubtotal, cost);
    modelCosts.set(model, modelSubtotal);
  }

  usage.missingUsageCount = usage.replyCount - usage.trackedCount;
  if (comparableInput > 0) usage.cacheHitRate = comparableHits / comparableInput;
  usage.cost = totalCost;
  if (modelPrices.size > 1) usage.models = [...modelCosts.values()];
  return usage;
}
