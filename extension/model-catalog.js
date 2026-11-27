/**
 * @created 2026-11-26
 * @description 解析 API 返回的聊天模型和思考级别
 * @author yunhungo
 */
export const modelIdPattern = /^[\w./:@+-]{1,200}$/;
const effortLevels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** @typedef {{id: string, label: string, levels: string[]}} DiscoveredModel */

/** @param {unknown} value @returns {DiscoveredModel[]} */
export function readModelCatalog(value) {
  if (!value || typeof value !== 'object' || !('data' in value) || !Array.isArray(value.data))
    throw new Error('服务返回的模型列表格式不正确。');

  const models = new Map();
  for (const item of value.data) {
    if (typeof item?.id !== 'string' || !modelIdPattern.test(item.id) || models.has(item.id)) continue;
    const inputs = item.input_modalities ?? item.modalities?.input_modalities;
    const outputs = item.output_modalities ?? item.modalities?.output_modalities;
    if ([inputs, outputs].some((modalities) =>
      Array.isArray(modalities) && modalities.length > 0 && !modalities.includes('text'))) continue;
    if (item.domain && !['LLM', 'VLM'].includes(item.domain)) continue;

    const name = item.display_name ?? item.name;
    const label = typeof name === 'string' ? name.trim().slice(0, 120) : '';
    const levels = Array.isArray(item.effort?.supported_levels)
      ? [...new Set(item.effort.supported_levels.filter((level) => effortLevels.includes(level)))]
      : [];
    models.set(item.id, { id: item.id, label: label || item.id, levels });
    if (models.size >= 500) break;
  }
  return [...models.values()];
}

/** @param {import('./api-keys.js').ProviderId} provider @param {unknown} payload */
export function readModelPage(provider, payload) {
  if (provider === 'google') {
    if (!payload || typeof payload !== 'object' || !('models' in payload) || !Array.isArray(payload.models))
      throw new Error('服务返回的模型列表格式不正确。');
    const data = payload.models
      .filter((model) => typeof model?.name === 'string' &&
        Array.isArray(model.supportedGenerationMethods) && model.supportedGenerationMethods.includes('generateContent'))
      .map((model) => ({ id: model.name.replace(/^models\//, ''), name: model.displayName }));
    const cursor = 'nextPageToken' in payload && typeof payload.nextPageToken === 'string' ? payload.nextPageToken : '';
    return { entries: readModelCatalog({ data }), cursor };
  }
  const entries = readModelCatalog(payload);
  const cursor = provider === 'anthropic' && payload && typeof payload === 'object' &&
    'has_more' in payload && payload.has_more === true &&
    'last_id' in payload && typeof payload.last_id === 'string' ? payload.last_id : '';
  return { entries, cursor };
}
