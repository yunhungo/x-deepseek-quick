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

export const thinkingLevelSchema = z.enum(['off', 'low', 'medium', 'high', 'max']);
export type ThinkingLevel = z.infer<typeof thinkingLevelSchema>;
export const thinkingLabels: Record<ThinkingLevel, string> = {
  off: '快速回答', low: '轻度思考', medium: '均衡思考', high: '深度思考', max: '最高思考',
};

// Preserve the controls of chats saved before model metadata was available.
const legacyEffort: Record<string, ThinkingLevel[]> = {
  'deepseek-flash': ['low', 'high', 'max'],
  'deepseek-v4-pro': ['low', 'high', 'max'],
  'doubao-seed-2-1-pro-260915': ['low', 'medium', 'high'],
  'doubao-seed-2-1-lite-260915': ['low', 'medium', 'high'],
};

export function thinkingLevels({ provider, model }: Connection, catalog: DiscoveredModel[]): ThinkingLevel[] {
  if (provider !== 'custom' && !apiProviders[provider].preset) return ['off'];
  const found = catalog.find((item) => item.id === model);
  if (!found) return ['off', ...(catalog.length || provider === 'custom' ? [] : legacyEffort[model] ?? [])];
  return ['off', ...found.levels.flatMap((level) => {
    const parsed = thinkingLevelSchema.safeParse(level);
    return parsed.success && parsed.data !== 'off' ? [parsed.data] : [];
  })];
}
