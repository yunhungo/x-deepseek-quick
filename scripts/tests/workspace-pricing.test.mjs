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
const custom = { currency: 'USD', inputPerMillion: 2, outputPerMillion: 5, cacheReadPerMillion: 0.1 };

test('catalog keeps server levels when merging defaults and manually added models', () => {
  const reported = { id: 'deepseek-flash', label: '网关 Flash', levels: ['medium'] };
  const catalog = mergeModelCatalog('deepseek', [reported], ['deepseek-flash', 'private-model']);
  assert.equal(catalog.length, 5);
  assert.deepEqual(catalog[0], reported);
  assert.deepEqual(catalog.at(-1), { id: 'private-model', label: 'private-model', levels: [] });
  assert.deepEqual(normalizeManualModels(['好', 'path/model', 'path/model', null, 'second']), ['path/model', 'second']);
});

test('custom pricing overrides references and rejects malformed or inherited values', () => {
  assert.deepEqual(resolvePricing('deepseek-flash', { 'deepseek-flash': custom }), { pricing: custom, source: 'custom' });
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
  assert.equal(formatAmount(inputCost, 'USD'), '$0.0002');
  assert.equal(formatAmount(cacheCost, 'USD'), '$0.00009');
  assert.equal(formatAmount(outputCost, 'USD'), '$0.00025');
  assert.equal(formatAmount(totalCost, 'USD'), '$0.00054');
  assert.equal(calculateUsageCost(usage, { ...custom, cacheReadPerMillion: undefined }).inputCost, 0.002);
  assert.equal(calculateUsageCost({ inputTokens: 0 }, custom).totalCost, undefined);
  assert.equal(calculateUsageCost({ inputTokens: 0, outputTokens: 0 }, custom).totalCost, 0);
  assert.equal(formatAmount(0.00042 + 2e-20, 'CNY'), '¥0.00042');
});
