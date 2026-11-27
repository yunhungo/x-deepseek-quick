/**
 * @created 2026-11-24
 * @description 定义聊天模型和思考级别
 * @author yunhungo
 */
import { z } from 'zod';
import { apiProviders, isProvider } from '../api-keys.js';
import type { ProviderId } from '../api-keys.js';
import { modelIdPattern } from '../model-catalog.js';
import type { DiscoveredModel } from '../model-catalog.js';

const providerSchema = z.custom<ProviderId>(isProvider);
const modelSchema = z.string().trim().regex(modelIdPattern);
export const connectionSchema = z.object({ provider: providerSchema, model: modelSchema });

export type Connection = z.infer<typeof connectionSchema>;

export const thinkingLevelSchema = z.enum(['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
export type ThinkingLevel = z.infer<typeof thinkingLevelSchema>;
export const thinkingLabels: Record<ThinkingLevel, string> = {
  off: '自动', none: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高',
};
export const serviceTierSchema = z.enum(['auto', 'priority']);
export type ServiceTier = z.infer<typeof serviceTierSchema>;
export const serviceTierLabels: Record<ServiceTier, string> = { auto: '自动', priority: '加速' };

// Preserve the controls of chats saved before model metadata was available.
const legacyEffort: Record<string, ThinkingLevel[]> = {
  'deepseek-flash': ['low', 'high', 'max'],
  'deepseek-v4-pro': ['low', 'high', 'max'],
  'doubao-seed-2-1-pro-260915': ['low', 'medium', 'high'],
  'doubao-seed-2-1-lite-260915': ['low', 'medium', 'high'],
};

export function openAIReasoning({ provider, model }: Connection): ThinkingLevel[] {
  if (provider !== 'openai' && provider !== 'custom') return [];
  if (!/^gpt-(?:[5-9]|\d{2,})(?:[.-]|$)|^o[1-9]\d*(?:-|$)/.test(model) || /-chat(?:-|$)/.test(model)) return [];
  if (/^gpt-(?:[6-9]|\d{2,})(?:[.-]|$)/.test(model)) {
    const canDisable = /^(gpt-6-sol|gpt-6-luna|gpt-6\.1-terra)(?:$|-\d{4}-)/.test(model);
    return [...(canDisable ? ['none' as const] : []), 'low', 'medium', 'high', 'xhigh', 'max'];
  }
  if (/^gpt-5(?:$|-(?:mini|nano|\d{4}))/i.test(model)) return ['minimal', 'low', 'medium', 'high'];
  return ['low', 'medium', 'high'];
}

export function supportsWebSearch(provider: ProviderId) {
  return provider === 'openai' || provider === 'custom' || provider === 'anthropic';
}

export function supportsFastMode({ provider, model }: Connection) {
  return (provider === 'openai' || provider === 'custom') &&
    /^gpt-(?:[5-9]|\d{2,})(?:[.-]|$)/.test(model) && !/-(?:nano|chat)(?:-|$)/.test(model);
}

export function thinkingLevels(connection: Connection, catalog: DiscoveredModel[]): ThinkingLevel[] {
  const { provider, model } = connection;
  if (provider !== 'openai' && provider !== 'custom' && !apiProviders[provider].preset) return ['off'];
  const found = catalog.find((item) => item.id === model);
  const reported = found?.levels.flatMap((level) => {
    const parsed = thinkingLevelSchema.safeParse(level);
    return parsed.success && parsed.data !== 'off' ? [parsed.data] : [];
  }) ?? [];
  if (reported.length) return ['off', ...reported];
  const fallback = apiProviders[provider].preset ? legacyEffort[model] ?? [] : openAIReasoning(connection);
  return ['off', ...fallback];
}
