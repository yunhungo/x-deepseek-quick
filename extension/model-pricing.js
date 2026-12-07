/**
 * @created 2026-12-07
 * @description 为聊天设置和本地存储共享模型价格校验与参考单价
 * @author yunhungo
 */
import { modelIdPattern } from './model-catalog.js';

/** @typedef {{currency: 'CNY', inputPerMillion: number, outputPerMillion: number, cacheReadPerMillion?: number}} ModelPricing */

// V4 uses the published peak rates; the retired aliases retain their V3.2 reference.
// https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
/** @type {Map<string, ModelPricing>} */
const presets = new Map([
  ['deepseek-flash', { currency: 'CNY', inputPerMillion: 2, outputPerMillion: 8, cacheReadPerMillion: 0.04 }],
  ['deepseek-v4-pro', { currency: 'CNY', inputPerMillion: 9, outputPerMillion: 27, cacheReadPerMillion: 0.3 }],
  ['deepseek-chat', { currency: 'CNY', inputPerMillion: 2, outputPerMillion: 3, cacheReadPerMillion: 0.2 }],
  ['deepseek-reasoner', { currency: 'CNY', inputPerMillion: 2, outputPerMillion: 3, cacheReadPerMillion: 0.2 }],
]);

/** @param {string} model */
export function presetPricing(model) {
  return presets.get(model.toLowerCase().split('/').at(-1) ?? '');
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function record(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** @param {unknown} value @returns {value is number} */
function validRate(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
}

/** @param {unknown} value @returns {ModelPricing | undefined} */
export function normalizeModelPricing(value) {
  if (!record(value)) return;
  const { currency, inputPerMillion, outputPerMillion, cacheReadPerMillion } = value;
  if ((currency !== undefined && currency !== 'CNY' && currency !== 'USD') || !validRate(inputPerMillion) || !validRate(outputPerMillion)) return;
  if (cacheReadPerMillion !== undefined && !validRate(cacheReadPerMillion)) return;
  return { currency: 'CNY', inputPerMillion, outputPerMillion, ...(cacheReadPerMillion !== undefined && { cacheReadPerMillion }) };
}

/** @param {unknown} value @param {boolean} [strict] @returns {Record<string, ModelPricing>} */
export function normalizePricing(value, strict = false) {
  if (!record(value)) {
    if (strict) throw new Error('模型价格格式无效。');
    return {};
  }
  /** @type {[string, ModelPricing][]} */
  const entries = [];
  for (const [model, input] of Object.entries(value)) {
    const price = normalizeModelPricing(input);
    if (modelIdPattern.test(model) && price) entries.push([model, price]);
    else if (strict) throw new Error(`「${model}」的模型价格无效，请填写非负数值。`);
  }
  return Object.fromEntries(entries);
}
