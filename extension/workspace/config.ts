/**
 * @created 2026-11-24
 * @description 定义聊天模型和思考级别
 * @author yunhungo
 */
import { z } from 'zod';
import { isProvider } from '@/extension/api-providers.js';
import type { ProviderId } from '@/extension/api-providers.js';
import { modelIdPattern } from '@/extension/model-catalog.js';
import type { DiscoveredModel } from '@/extension/model-catalog.js';

import { claudeThinking, isDeepSeekModel, thinkingControls } from './provider-capabilities';

export { openAIReasoning, supportsFastMode, supportsWebSearch } from './provider-capabilities';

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

export function thinkingLevels(connection: Connection, catalog: DiscoveredModel[]): ThinkingLevel[] {
  const { provider, model } = connection;
  const controls = thinkingControls[provider];
  if (!controls) return ['off'];
  const found = catalog.find((item) => item.id === model);
  const reported = found?.levels.flatMap((level) => {
    const parsed = thinkingLevelSchema.safeParse(level);
    return parsed.success && parsed.data !== 'off' ? [parsed.data] : [];
  }) ?? [];
  // A gateway may omit its effort metadata or report an empty list for a known model.
  if (reported.some((level) => level !== 'none')) return ['off', ...new Set(reported)];
  const fallback = controls.fallback(model);
  return fallback.length ? ['off', ...new Set([...reported, ...fallback])] : ['off'];
}

export function thinkingLabel(provider: ProviderId, effort: ThinkingLevel, model = '') {
  if (effort === 'off' && (provider === 'deepseek' || isDeepSeekModel(model))) return '快速回答';
  if (effort === 'off' && provider === 'anthropic' && claudeThinking(model)?.off !== 'disabled') return '自动';
  return effort === 'off' ? thinkingControls[provider]?.offLabel ?? thinkingLabels.off : thinkingLabels[effort];
}
