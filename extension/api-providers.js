/**
 * @created 2026-12-05
 * @description 声明 API 服务的地址策略、认证关系和接入协议
 * @author yunhungo
 */
const editableBase = { fixedBaseURL: false, keyRequired: true, modelPlaceholder: '输入模型 ID', legacyModel: '' };
const bearerCatalog = /** @type {const} */ ({ modelList: 'bearer' });

export const apiProviders = /** @type {const} */ ({
  custom: { ...editableBase, ...bearerCatalog, label: 'OpenAI Chat Completions', baseURL: '',
    keyRequired: false, keyFamily: 'openai', protocol: 'openai-chat' },
  openai: { ...editableBase, ...bearerCatalog, label: 'OpenAI Responses', baseURL: 'https://api.openai.com/v1',
    keyFamily: 'openai', protocol: 'openai-responses' },
  anthropic: { ...editableBase, label: 'Anthropic Messages', baseURL: 'https://api.anthropic.com/v1',
    keyFamily: 'anthropic', protocol: 'anthropic-messages', modelList: 'anthropic' },
  google: { ...editableBase, label: 'Gemini API', baseURL: 'https://generativelanguage.googleapis.com/v1beta',
    keyFamily: 'google', protocol: 'gemini', modelList: 'gemini' },
  deepseek: { ...editableBase, ...bearerCatalog, label: 'DeepSeek', baseURL: 'https://api.deepseek.com',
    fixedBaseURL: true, keyFamily: 'deepseek', protocol: 'thinking-chat', legacyModel: 'deepseek-flash' },
  doubao: { ...editableBase, ...bearerCatalog, label: '火山方舟', baseURL: 'https://ark.cn-beijing.volces.com/api/v3',
    fixedBaseURL: true, keyFamily: 'doubao', protocol: 'thinking-chat', legacyModel: 'doubao-seed-2-1-pro-260915',
    modelPlaceholder: '模型 ID 或接入点 ID' },
});

/** @typedef {keyof typeof apiProviders} ProviderId */

/** @param {unknown} value @returns {value is ProviderId} */
export function isProvider(value) {
  return typeof value === 'string' && Object.hasOwn(apiProviders, value);
}

/** @param {ProviderId} provider */
export function presetModels(provider) {
  return provider === 'deepseek' ? [
    { id: 'deepseek-flash', label: 'DeepSeek Flash', levels: [] },
    { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', levels: [] },
    { id: 'deepseek-chat', label: 'DeepSeek Chat（旧版）', levels: [] },
    { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner（旧版）', levels: [] },
  ] : [];
}
