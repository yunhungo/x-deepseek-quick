/**
 * @created 2026-12-05
 * @description 按聊天协议创建 SDK 模型并转换请求参数
 * @author yunhungo
 */
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { OpenAICompatibleProviderSettings } from '@ai-sdk/openai-compatible';
import type { OpenAIResponsesProviderOptions } from '@ai-sdk/openai';
import { wrapLanguageModel } from 'ai';
import type { LanguageModel } from 'ai';
import { apiProviders } from '@/extension/api-providers.js';
import { apiFetch } from '@/extension/chat-host.js';
import type { Connection, ServiceTier, ThinkingLevel } from './config';
import { isDeepSeekModel, isOpenAIReasoningModel, isThinking } from './provider-capabilities';
import { tokenCount } from './request-usage';
import { chatCitations } from './search-compatibility';

export type ModelOptions = {
  connection: Connection;
  baseURL: string;
  effort: ThinkingLevel;
  serviceTier: ServiceTier;
  webSearch: boolean;
};

type ModelConfig = { baseURL: string; apiKey: string; fetch: typeof fetch };
type Adapter = { createModel: (options: ModelOptions, config: ModelConfig) => LanguageModel | Promise<LanguageModel> };

const convertUsage: NonNullable<OpenAICompatibleProviderSettings['convertUsage']> = (usage) => {
  const input = tokenCount(usage?.prompt_tokens);
  const output = tokenCount(usage?.completion_tokens);
  const cacheRead = tokenCount(usage?.prompt_tokens_details?.cached_tokens) ?? tokenCount(usage?.prompt_cache_hit_tokens);
  const cacheWrite = tokenCount(usage?.prompt_tokens_details?.cache_write_tokens);
  const reasoning = tokenCount(usage?.completion_tokens_details?.reasoning_tokens);
  const cacheMiss = tokenCount(usage?.prompt_cache_miss_tokens);
  const total = tokenCount(usage?.total_tokens);
  return {
    inputTokens: { total: input, cacheRead, cacheWrite,
      noCache: cacheMiss ?? (input !== undefined && cacheRead !== undefined ? Math.max(0, input - cacheRead) : undefined) },
    outputTokens: { total: output, reasoning,
      text: output !== undefined && reasoning !== undefined ? Math.max(0, output - reasoning) : undefined },
    raw: total === undefined ? undefined : { total_tokens: total },
  };
};

const adapters = {
  'openai-responses': {
    async createModel({ connection }, config) {
      const { createOpenAI } = await import('@ai-sdk/openai');
      return createOpenAI(config).responses(connection.model);
    },
    providerOptions({ effort, serviceTier }: ModelOptions): { openai: OpenAIResponsesProviderOptions } {
      return { openai: {
        store: false,
        ...(effort !== 'off' ? { reasoningEffort: effort, forceReasoning: true } : {}),
        ...(serviceTier !== 'auto' ? { serviceTier } : {}),
      } };
    },
    async searchTool() {
      const { openai } = await import('@ai-sdk/openai');
      return openai.tools.webSearch({});
    },
  },
  'anthropic-messages': {
    async createModel({ connection }, config) {
      const { createAnthropic } = await import('@ai-sdk/anthropic');
      return createAnthropic(config)(connection.model);
    },
    async searchTool() {
      const { anthropic } = await import('@ai-sdk/anthropic');
      return anthropic.tools.webSearch_20250305({ maxUses: 3 });
    },
  },
  gemini: {
    async createModel({ connection }, config) {
      const { createGoogleGenerativeAI } = await import('@ai-sdk/google');
      return createGoogleGenerativeAI(config)(connection.model);
    },
  },
  'openai-chat': {
    createModel({ connection, effort, serviceTier, webSearch }, config) {
      const usesOpenAIReasoning = isOpenAIReasoningModel(connection.model);
      const deepSeek = isDeepSeekModel(connection.model);
      const thinking = isThinking(effort);
      const model = createOpenAICompatible({
        ...config,
        name: connection.provider,
        includeUsage: true,
        convertUsage,
        transformRequestBody({ max_tokens, ...body }) {
          return {
            ...body,
            ...(usesOpenAIReasoning ? { max_completion_tokens: max_tokens } : { max_tokens }),
            ...(webSearch ? { web_search_options: {} } : {}),
            ...(deepSeek ? { thinking: { type: thinking ? 'enabled' : 'disabled' } } : {}),
            ...((deepSeek ? thinking : effort !== 'off') ? { reasoning_effort: effort } : {}),
            ...(serviceTier !== 'auto' ? { service_tier: serviceTier } : {}),
          };
        },
      }).chatModel(connection.model);
      return webSearch ? wrapLanguageModel({ model, middleware: chatCitations }) : model;
    },
  },
  'thinking-chat': {
    createModel({ connection, effort, serviceTier }, config) {
      const thinking = isThinking(effort);
      return createOpenAICompatible({
        ...config,
        name: connection.provider,
        includeUsage: true,
        convertUsage,
        transformRequestBody(body) {
          return {
            ...body,
            thinking: { type: thinking ? 'enabled' : 'disabled' },
            ...(thinking ? { reasoning_effort: effort } : {}),
            ...(serviceTier !== 'auto' ? { service_tier: serviceTier } : {}),
          };
        },
      }).chatModel(connection.model);
    },
  },
} satisfies Record<(typeof apiProviders)[Connection['provider']]['protocol'], Adapter & {
  providerOptions?: (options: ModelOptions) => { openai: OpenAIResponsesProviderOptions };
  searchTool?: () => Promise<unknown>;
}>;

export function modelAdapter(provider: Connection['provider']) {
  return adapters[apiProviders[provider].protocol];
}

export function createModel(options: ModelOptions, apiKey: string) {
  return modelAdapter(options.connection.provider).createModel(options, {
    baseURL: options.baseURL,
    apiKey,
    fetch: (input, init) => apiFetch(input, { ...init, redirect: 'error', credentials: 'omit' }),
  });
}
