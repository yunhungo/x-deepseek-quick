/**
 * @created 2026-12-07
 * @description 验证模型目录合并、价格归一化及按实际用量计费
 * @author yunhungo
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';
import { sourceAlias } from '../source-alias.mjs';
import { mergeModelCatalog, normalizeManualModels } from '../../extension/model-catalog.js';
import { normalizePricing } from '../../extension/model-pricing.js';

const server = await createServer({
  configFile: false, resolve: { alias: sourceAlias },
  server: { middlewareMode: true, ws: false, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
after(() => server.close());
const { calculateUsageCost, formatAmount, modelPricingSchema, resolvePricing } =
  await server.ssrLoadModule('/extension/workspace/pricing.ts');
const { aggregateSessionUsage, completedReplyUsage } = await server.ssrLoadModule('/extension/workspace/session-usage.ts');
const custom = { currency: 'CNY', inputPerMillion: 2, outputPerMillion: 5, cacheReadPerMillion: 0.1 };

test('catalog keeps server levels when merging defaults and manually added models', () => {
  const reported = { id: 'deepseek-flash', label: '网关 Flash', levels: ['medium'] };
  const catalog = mergeModelCatalog('deepseek', [reported], ['deepseek-flash', 'private-model']);
  assert.equal(catalog.length, 5);
  assert.deepEqual(catalog[0], reported);
  assert.deepEqual(catalog.at(-1), { id: 'private-model', label: 'private-model', levels: [] });
  assert.deepEqual(normalizeManualModels(['好', 'path/model', 'path/model', null, 'second']), ['path/model', 'second']);
});

test('custom pricing overrides references, normalizes legacy records, and rejects malformed values', () => {
  assert.deepEqual(resolvePricing('deepseek-flash', { 'deepseek-flash': custom }), { pricing: custom, source: 'custom' });
  assert.deepEqual(resolvePricing('deepseek-flash', { 'deepseek-flash': { ...custom, currency: 'USD' } }),
    { pricing: custom, source: 'custom' });
  assert.equal(resolvePricing('deepseek/deepseek-v4-pro', {}).pricing.currency, 'CNY');
  assert.equal(resolvePricing('constructor', {}), undefined);
  assert.equal(resolvePricing('deepseek-flash', Object.create({ 'deepseek-flash': custom })).source, 'preset');
  assert.equal(modelPricingSchema.safeParse({ ...custom, outputPerMillion: -1 }).success, false);
  assert.equal(modelPricingSchema.safeParse({ ...custom, outputPerMillion: Infinity }).success, false);
  assert.deepEqual(normalizePricing({ unknown: custom, broken: { inputPerMillion: 3 } }), { unknown: custom });
  assert.throws(() => normalizePricing({ invalid: { ...custom, inputPerMillion: '0' } }, true), /无效/);
});

test('cache hits are billed once, output includes reasoning, and zero and missing usage stay distinct', () => {
  const usage = { inputTokens: 1_000, outputTokens: 50, cacheReadTokens: 900, reasoningTokens: 30 };
  const { inputCost, cacheCost, outputCost, totalCost } = calculateUsageCost(usage, custom);
  assert.equal(formatAmount(inputCost), '¥0.0002');
  assert.equal(formatAmount(cacheCost), '¥0.00009');
  assert.equal(formatAmount(outputCost), '¥0.00025');
  assert.equal(formatAmount(totalCost), '¥0.00054');
  assert.equal(calculateUsageCost(usage, { ...custom, cacheReadPerMillion: undefined }).inputCost, 0.002);
  assert.equal(calculateUsageCost({ inputTokens: 0 }, custom).totalCost, undefined);
  assert.equal(calculateUsageCost({ inputTokens: 0, outputTokens: 0 }, custom).totalCost, 0);
  assert.equal(formatAmount(0.00042 + 2e-20), '¥0.00042');
});

test('session sums CNY cost and counts cache misses only for comparable replies', () => {
  const model = 'test-model';
  const usage = aggregateSessionUsage([
    { model, inputTokens: 1_000, cacheReadTokens: 900, cacheWriteTokens: 50, outputTokens: 50, reasoningTokens: 30, durationMs: 950 },
    { model, inputTokens: 250, cacheReadTokens: 0, outputTokens: 100, totalTokens: 360, durationMs: 150 },
    { model, inputTokens: 500, outputTokens: 100 },
  ], { [model]: custom });
  assert.deepEqual({ ...usage, cost: undefined }, { replyCount: 3, trackedCount: 3, missingUsageCount: 0, unpricedCount: 0,
    totalDurationMs: 1100, inputTokens: 1750, cacheReadTokens: 900, cacheMissTokens: 350, cacheWriteTokens: 50,
    outputTokens: 250, reasoningTokens: 30, totalTokens: 2010, cacheHitRate: 0.72, cost: undefined, models: [] });
  assert.equal(usage.cost.pricedCount, 3);
  assert.equal(formatAmount(usage.cost.inputCost), '¥0.0017');
  assert.equal(formatAmount(usage.cost.cacheCost), '¥0.00009');
  assert.equal(formatAmount(usage.cost.outputCost), '¥0.00125');
  assert.equal(formatAmount(usage.cost.totalCost), '¥0.00304');
});

test('session keeps model subtotals, missing usage and missing pricing in CNY', () => {
  const usage = aggregateSessionUsage([
    { model: 'first', inputTokens: 100, outputTokens: 40 },
    { model: 'first', inputTokens: 0, outputTokens: 0 },
    { model: 'second', inputTokens: 1_000, cacheReadTokens: 300, outputTokens: 80 },
    { model: 'third', outputTokens: 100 },
    { model: 'unpriced', inputTokens: 2, outputTokens: 4 },
    { model: 'second', durationMs: 0 },
    undefined,
  ], { first: custom, second: custom, third: custom });
  assert.equal(usage.replyCount, 7);
  assert.equal(usage.trackedCount, 5);
  assert.equal(usage.missingUsageCount, 2);
  assert.equal(usage.unpricedCount, 2);
  assert.equal(usage.totalDurationMs, 0);
  assert.deepEqual([formatAmount(usage.cost.totalCost), usage.cost.pricedCount, usage.cost.partialCount], ['¥0.00273', 4, 1]);
  assert.deepEqual(usage.models.map(({ model, totalCost }) => [model, formatAmount(totalCost)]),
    [['first', '¥0.0004'], ['second', '¥0.00183'], ['third', '¥0.0005']]);
  assert.equal(aggregateSessionUsage([{ model: 'first', totalTokens: 11 }], { first: custom }).cost, undefined);
  assert.equal(aggregateSessionUsage([{ model: 'first', inputTokens: 30 }], { first: custom }).cacheHitRate, undefined);
});

test('session snapshot keeps complete legacy replies and excludes active or interrupted replies', () => {
  const info = { model: 'deepseek-flash', outputTokens: 200 };
  const reply = { role: 'assistant', parts: [{ type: 'text', text: '回答' }], metadata: info };
  const completed = completedReplyUsage([
    reply, { ...reply, metadata: undefined }, { ...reply, role: 'user' },
    { ...reply, parts: [{ type: 'text', text: '还在生成', state: 'streaming' }] },
    { ...reply, parts: [...reply.parts, { type: 'tool-readPage', state: 'approval-requested' }] },
    { ...reply, metadata: { outcome: 'interrupted' } }, { ...reply, metadata: { outcome: 'stopped' } },
    { ...reply, metadata: { outcome: 'filtered' } }, { ...reply, metadata: { failure: '没有回复' } },
    { ...reply, metadata: { ...info, outcome: 'length' } },
  ]);
  assert.deepEqual(completed, [info, undefined, { ...info, outcome: 'length' }]);
  assert.equal(aggregateSessionUsage([], {}).replyCount, 0);
  assert.equal(formatAmount(aggregateSessionUsage(completed, {}).cost.totalCost), '¥0.0032');
});
