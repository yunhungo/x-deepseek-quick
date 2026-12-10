/**
 * @created 2026-12-05
 * @description 声明聊天协议能力以及各服务的思考档位展示和兜底
 * @author yunhungo
 */
import { apiProviders } from '@/extension/api-providers.js';
import type { ProviderId } from '@/extension/api-providers.js';
import type { Connection, ThinkingLevel } from './config';

type Protocol = (typeof apiProviders)[ProviderId]['protocol'];
type ProtocolCapabilities = {
  webSearch: 'tool' | 'request' | false;
  supportsToolsWhileThinking: boolean;
  openAIModelControls: boolean;
};

const protocols: Record<Protocol, ProtocolCapabilities> = {
  // The SDK round-trips encrypted reasoning items when Responses uses store: false.
  'openai-responses': { webSearch: 'tool', supportsToolsWhileThinking: true, openAIModelControls: true },
  // Model IDs on a configurable gateway do not prove that its tool/reasoning combination is supported.
  'openai-chat': { webSearch: 'request', supportsToolsWhileThinking: false, openAIModelControls: true },
  // Native SDKs round-trip Claude thinking signatures and Gemini thought signatures in the active turn.
  'anthropic-messages': { webSearch: 'tool', supportsToolsWhileThinking: true, openAIModelControls: false },
  gemini: { webSearch: false, supportsToolsWhileThinking: true, openAIModelControls: false },
  // DeepSeek requires prior reasoning across turns when tools are present, including restored history.
  // Recent Ark Chat models require encrypted_content, which the compatible SDK does not round-trip.
  'thinking-chat': { webSearch: false, supportsToolsWhileThinking: false, openAIModelControls: false },
};

export function providerCapabilities(provider: ProviderId) {
  return protocols[apiProviders[provider].protocol];
}

export function isThinking(effort: ThinkingLevel): effort is Exclude<ThinkingLevel, 'off' | 'none'> {
  return effort !== 'off' && effort !== 'none';
}

export function supportsPageSelection(provider: ProviderId, effort: ThinkingLevel) {
  return !isThinking(effort) || providerCapabilities(provider).supportsToolsWhileThinking;
}

export function webSearchMode({ provider, model }: Connection) {
  if (provider === 'deepseek' || (provider === 'custom' && isDeepSeekModel(model))) {
    // The Chat Completions web tools are documented for Flash. V4 Pro uses other search protocols.
    const id = model.trim().split('/').at(-1) ?? '';
    return /^deepseek-(?:flash|v4-flash(?:-vision-exp)?)(?::[\w.+-]+)?$/i.test(id) ? 'deepseek' : false;
  }
  return providerCapabilities(provider).webSearch;
}

export function supportsWebSearch(connection: Connection) {
  return webSearchMode(connection) !== false;
}

export function isOpenAIReasoningModel(model: string) {
  return /^gpt-(?:[5-9]|\d{2,})(?:[.-]|$)|^o[1-9]\d*(?:-|$)/.test(model) && !/-chat(?:-|$)/.test(model);
}

export function isDeepSeekModel(model: string) {
  return /^deepseek[-._][\w.-]+(?::[\w.+-]+)?$/i.test(model.trim().split('/').at(-1) ?? '');
}

function deepSeekModelEfforts(model: string): readonly ThinkingLevel[] {
  const id = model.trim().split('/').at(-1) ?? '';
  return /^deepseek-(?:flash|reasoner|chat|r1|v3\.[12]|v[4-9]\d*)(?:[-.:]|$)/i.test(id) ? deepSeekEffort : [];
}

export function claudeThinking(model: string) {
  const id = model.trim().split('/').at(-1)?.toLowerCase() ?? '';
  if (/^claude-(?:opus|sonnet|haiku|fable|mythos)-5(?:[.-]|$)|^claude-mythos-preview(?:[-.:]|$)|^claude-(?:opus|sonnet)-4[.-](?:[6-9]|\d{2,})(?:[-.:]|$)/.test(id)) {
    const off = /^claude-sonnet-5[.-]5(?:[-.:]|$)/.test(id) ? 'between_tools' :
      /^claude-opus-5[.-]5(?:[-.:]|$)|^claude-(?:fable-5|mythos-(?:5|preview))(?:[-.:]|$)/.test(id) ? 'default' : 'disabled';
    return { mode: 'adaptive', off } as const;
  }
  if (/^claude-3[.-]7-sonnet(?:[-.:]|$)|^claude-(?:opus|sonnet)-4(?:[-.:]|$)|^claude-haiku-4[.-]5(?:[-.:]|$)/.test(id)) {
    return { mode: 'enabled', off: 'disabled' } as const;
  }
}

function openAIModelEfforts(model: string): ThinkingLevel[] {
  if (!isOpenAIReasoningModel(model)) return [];
  if (/^gpt-(?:[6-9]|\d{2,})(?:[.-]|$)/.test(model)) {
    const canDisable = /^(gpt-6-sol|gpt-6-luna|gpt-6\.1-terra)(?:$|-\d{4}-)/.test(model);
    return canDisable ? ['none', 'low', 'medium', 'high', 'xhigh', 'max'] : ['low', 'medium', 'high', 'xhigh', 'max'];
  }
  if (/^gpt-5(?:$|-(?:mini|nano|\d{4}))/i.test(model)) return ['minimal', 'low', 'medium', 'high'];
  return ['low', 'medium', 'high'];
}

export function openAIReasoning({ provider, model }: Connection) {
  return providerCapabilities(provider).openAIModelControls ? openAIModelEfforts(model) : [];
}

export function supportsFastMode({ provider, model }: Connection) {
  return providerCapabilities(provider).openAIModelControls &&
    /^gpt-(?:[5-9]|\d{2,})(?:[.-]|$)/.test(model) && !/-(?:nano|chat)(?:-|$)/.test(model);
}

type ThinkingControls = { offLabel: string; fallback: (model: string) => readonly ThinkingLevel[] };
const automatic = { offLabel: '自动', fallback: openAIModelEfforts };
const deepSeekEffort: readonly ThinkingLevel[] = ['low', 'high', 'max'];
const claudeEffort: readonly ThinkingLevel[] = ['low', 'medium', 'high', 'max'];
const doubaoEffort: readonly ThinkingLevel[] = ['low', 'medium', 'high'];

function doubaoModelEfforts(model: string): readonly ThinkingLevel[] {
  return /^doubao-seed-(?:evolving|2-1-(?:pro|lite|turbo)|2-0-(?:pro|lite|mini)|1-8|1-6-251015)(?:-\d{6})?$/.test(model)
    ? doubaoEffort : [];
}

// Preserve the controls of chats saved before model metadata was available.
export const thinkingControls: Record<ProviderId, ThinkingControls | undefined> = {
  custom: { ...automatic, fallback: (model) => isDeepSeekModel(model) ? deepSeekModelEfforts(model) : openAIModelEfforts(model) },
  openai: automatic,
  anthropic: { offLabel: '关闭', fallback: (model) =>
    claudeThinking(model) ? claudeEffort : deepSeekModelEfforts(model) },
  google: undefined,
  deepseek: { offLabel: '快速回答', fallback: deepSeekModelEfforts },
  doubao: { offLabel: '快速回答', fallback: doubaoModelEfforts },
};
