/**
 * @created 2026-11-26
 * @description 解析 API 返回的聊天模型和思考级别
 * @author yunhungo
 */
import { apiProviders, presetModels } from './api-providers.js';

export const modelIdPattern = /^[\w./:@+-]{1,200}$/;
const effortLevels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** @typedef {{id: string, label: string, levels: string[], levelsExplicitlyEmpty?: true}} DiscoveredModel */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** @param {unknown} value @returns {DiscoveredModel[]} */
export function readModelCatalog(value) {
  if (!isRecord(value) || !Array.isArray(value.data))
    throw new Error('服务返回的模型列表格式不正确。');

  /** @type {unknown[]} */
  const data = value.data;
  /** @type {Map<string, DiscoveredModel>} */
  const models = new Map();
  for (const item of data) {
    if (!isRecord(item) || typeof item.id !== 'string' || !modelIdPattern.test(item.id) || models.has(item.id)) continue;
    const modalities = isRecord(item.modalities) ? item.modalities : {};
    const inputs = item.input_modalities ?? modalities.input_modalities;
    const outputs = item.output_modalities ?? modalities.output_modalities;
    if ([inputs, outputs].some((modalities) =>
      Array.isArray(modalities) && modalities.length > 0 && !modalities.includes('text'))) continue;
    if (item.domain && item.domain !== 'LLM' && item.domain !== 'VLM') continue;

    const name = item.display_name ?? item.name;
    const label = typeof name === 'string' ? name.trim().slice(0, 120) : '';
    const supported = (isRecord(item.effort) ? item.effort.supported_levels : undefined) ?? item.levels;
    // Intersect with known levels while retaining the service's order.
    /** @type {unknown[]} */
    const levels = Array.isArray(supported) ? supported : [];
    const validLevels = levels.filter((level) => typeof level === 'string' && effortLevels.includes(level));
    models.set(item.id, { id: item.id, label: label || item.id, levels: [...new Set(validLevels)],
      ...(Array.isArray(supported) && supported.length === 0 && { levelsExplicitlyEmpty: true }) });
    if (models.size >= 500) break;
  }
  return [...models.values()];
}

/** @type {Record<'bearer' | 'anthropic' | 'gemini', {
 *   cursorParameter?: string,
 *   headers: (key: string) => Record<string, string> | undefined,
 *   readPage: (payload: unknown) => {entries: DiscoveredModel[], cursor: string},
 * }>}
 */
export const modelListProtocols = {
  bearer: {
    headers: (key) => key ? { Authorization: `Bearer ${key}` } : undefined,
    readPage: (payload) => ({ entries: readModelCatalog(payload), cursor: '' }),
  },
  anthropic: {
    cursorParameter: 'after_id',
    headers: (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01' }),
    readPage: (payload) => ({
      entries: readModelCatalog(payload),
      cursor: isRecord(payload) && payload.has_more === true && typeof payload.last_id === 'string' ? payload.last_id : '',
    }),
  },
  gemini: {
    cursorParameter: 'pageToken',
    headers: (key) => ({ 'x-goog-api-key': key }),
    readPage(payload) {
      if (!isRecord(payload) || !Array.isArray(payload.models))
        throw new Error('服务返回的模型列表格式不正确。');
      /** @type {unknown[]} */
      const models = payload.models;
      const data = models.flatMap((model) => isRecord(model) && typeof model.name === 'string' &&
        Array.isArray(model.supportedGenerationMethods) && model.supportedGenerationMethods.includes('generateContent')
        ? [{ id: model.name.replace(/^models\//, ''), name: model.displayName }] : []);
      return { entries: readModelCatalog({ data }), cursor: typeof payload.nextPageToken === 'string' ? payload.nextPageToken : '' };
    },
  },
};

/** @param {import('./api-providers.js').ProviderId} provider @param {unknown} payload */
export function readModelPage(provider, payload) {
  return modelListProtocols[apiProviders[provider]?.modelList ?? 'bearer'].readPage(payload);
}

/**
 * @param {import('./api-providers.js').ProviderId} provider
 * @param {DiscoveredModel[]} catalog
 * @param {string[]} [manualModels]
 * @returns {DiscoveredModel[]}
 */
export function mergeModelCatalog(provider, catalog, manualModels = []) {
  const models = new Map();
  for (const entry of [...catalog, ...presetModels(provider), ...manualModels.map((id) => ({ id, label: id, levels: [] }))]) {
    if (!models.has(entry.id)) models.set(entry.id, entry);
  }
  return [...models.values()];
}

/** @param {unknown} values @returns {string[]} */
export function normalizeManualModels(values) {
  return Array.isArray(values)
    ? [...new Set(values.filter((id) => typeof id === 'string' && modelIdPattern.test(id)))]
    : [];
}
