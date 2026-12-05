/**
 * @created 2026-12-05
 * @description 按聊天协议创建 SDK 模型并转换请求参数
 * @author yunhungo
 */
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { OpenAIResponsesProviderOptions } from '@ai-sdk/openai';
import { wrapLanguageModel } from 'ai';
import type { LanguageModel } from 'ai';
import { apiProviders } from '@/extension/api-providers.js';
import { apiFetch } from '@/extension/chat-host.js';
import type { Connection, ServiceTier, ThinkingLevel } from './config';
import { isOpenAIReasoningModel, isThinking } from './provider-capabilities';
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
      const model = createOpenAICompatible({
        ...config,
        name: connection.provider,
        transformRequestBody({ max_tokens, ...body }) {
          return {
            ...body,
            ...(usesOpenAIReasoning ? { max_completion_tokens: max_tokens } : { max_tokens }),
            ...(webSearch ? { web_search_options: {} } : {}),
            ...(effort !== 'off' ? { reasoning_effort: effort } : {}),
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
