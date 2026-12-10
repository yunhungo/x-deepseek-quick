/**
 * @created 2026-12-05
 * @description 按聊天协议创建 SDK 模型并转换请求参数
 * @author yunhungo
 */
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { OpenAICompatibleProviderSettings } from '@ai-sdk/openai-compatible';
import type { OpenAIResponsesProviderOptions } from '@ai-sdk/openai';
import type { AnthropicProviderOptions } from '@ai-sdk/anthropic';
import { wrapLanguageModel } from 'ai';
import type { LanguageModel } from 'ai';
import { apiProviders } from '@/extension/api-providers.js';
import { apiFetch } from '@/extension/chat-host.js';
import type { Connection, ServiceTier, ThinkingLevel } from './config';
import { claudeThinking, isDeepSeekModel, isOpenAIReasoningModel, isThinking, webSearchMode } from './provider-capabilities';
import { tokenCount } from './request-usage';
import { chatCitations, deepSeekWebTools } from './search-compatibility';
import { createDeepSeekFileCache, deepSeekFilesFetch } from './deepseek-files';
import { anthropicSearch } from './anthropic-search';
import { adaptSearchFetch, deepSeekChatStream, deepSeekMessagesStream } from './search-event-stream';

export type ModelOptions = {
  connection: Connection;
  baseURL: string;
  effort: ThinkingLevel;
  serviceTier: ServiceTier;
  webSearch: boolean;
  deepSeekFileCache?: ReturnType<typeof createDeepSeekFileCache>;
};

type ModelConfig = { baseURL: string; apiKey: string; fetch: typeof fetch };
type Adapter = { createModel: (options: ModelOptions, config: ModelConfig) => LanguageModel | Promise<LanguageModel> };
type AnthropicThinkingOptions = Pick<AnthropicProviderOptions, 'thinking' | 'effort'>;
type AnthropicRequestOptions = AnthropicThinkingOptions & Pick<AnthropicProviderOptions, 'cacheControl'>;

function anthropicThinkingOptions({ connection, effort }: ModelOptions): AnthropicThinkingOptions | undefined {
  if (isDeepSeekModel(connection.model)) {
    return isThinking(effort)
      ? { thinking: { type: 'enabled', budgetTokens: 1024 },
          effort: effort === 'max' ? 'max' : effort === 'low' || effort === 'minimal' ? 'low' : 'high' }
      : { thinking: { type: 'disabled' } };
  }

  const claude = claudeThinking(connection.model);
  if (!isThinking(effort)) {
    return !claude || claude.off === 'default' ? undefined : { thinking: { type: claude.off } };
  }
  const level = effort === 'minimal' ? 'low' : effort;
  if (claude?.mode === 'adaptive') {
    return { thinking: { type: 'adaptive', display: 'summarized' }, effort: level };
  }
  const budget = { low: 1024, medium: 2048, high: 4096, xhigh: 6144, max: 8192 };
  return { thinking: { type: 'enabled', budgetTokens: budget[level] } };
}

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

function createCompatibleModel({ connection, effort, serviceTier, webSearch }: ModelOptions, config: ModelConfig) {
  const openAIChat = apiProviders[connection.provider].protocol === 'openai-chat';
  const usesOpenAIReasoning = openAIChat && isOpenAIReasoningModel(connection.model);
  const hasThinkingToggle = !openAIChat || isDeepSeekModel(connection.model);
  const thinking = isThinking(effort);
  const search = webSearch && webSearchMode(connection);
  const model = createOpenAICompatible({
    ...config,
    fetch: search === 'deepseek' ? adaptSearchFetch(config.fetch, deepSeekChatStream) : config.fetch,
    name: connection.provider,
    includeUsage: true,
    convertUsage,
    transformRequestBody({ max_tokens, ...body }) {
      const tools: unknown[] = Array.isArray(body.tools) ? [...body.tools] : [];
      if (search === 'deepseek') {
        for (const type of deepSeekWebTools) {
          if (!tools.some((tool) => tool !== null && typeof tool === 'object' && 'type' in tool && tool.type === type)) {
            tools.push({ type });
          }
        }
      }
      return {
        ...body,
        ...(usesOpenAIReasoning ? { max_completion_tokens: max_tokens } : { max_tokens }),
        ...(search === 'request' ? { web_search_options: {} } : {}),
        ...(search === 'deepseek' ? { tools } : {}),
        ...(hasThinkingToggle ? { thinking: { type: thinking ? 'enabled' : 'disabled' } } : {}),
        ...((hasThinkingToggle ? thinking : effort !== 'off') ? { reasoning_effort: effort } : {}),
        ...(serviceTier !== 'auto' ? { service_tier: serviceTier } : {}),
      };
    },
  }).chatModel(connection.model);
  return search ? wrapLanguageModel({ model, middleware: chatCitations }) : model;
}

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
    providerOptions(options: ModelOptions): { anthropic: AnthropicRequestOptions } | undefined {
      const thinking = anthropicThinkingOptions(options);
      if (options.connection.provider === 'anthropic' && !isDeepSeekModel(options.connection.model)) {
        // Claude moves this breakpoint with the conversation without rewriting older blocks.
        return { anthropic: { ...thinking, cacheControl: { type: 'ephemeral' } } };
      }
      return thinking ? { anthropic: thinking } : undefined;
    },
    async createModel({ connection, webSearch }, config) {
      const { createAnthropic } = await import('@ai-sdk/anthropic');
      const fetch = webSearch && isDeepSeekModel(connection.model)
        ? adaptSearchFetch(config.fetch, deepSeekMessagesStream)
        : config.fetch;
      const model = createAnthropic({ ...config, fetch })(connection.model);
      return webSearch ? wrapLanguageModel({ model, middleware: anthropicSearch }) : model;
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
  'openai-chat': { createModel: createCompatibleModel },
  'thinking-chat': { createModel: createCompatibleModel },
} satisfies Record<(typeof apiProviders)[Connection['provider']]['protocol'], Adapter & {
  providerOptions?: (options: ModelOptions) => { openai: OpenAIResponsesProviderOptions } | { anthropic: AnthropicRequestOptions } | undefined;
  searchTool?: () => Promise<unknown>;
}>;

export function modelAdapter(provider: Connection['provider']) {
  return adapters[apiProviders[provider].protocol];
}

export function usesDeepSeekFiles(connection: Connection): boolean {
  return connection.provider === 'anthropic' && connection.model === 'deepseek-flash';
}

export function createModel(options: ModelOptions, apiKey: string) {
  const fetch: typeof apiFetch = (input, init) =>
    apiFetch(input, { ...init, redirect: 'error', credentials: 'omit' });
  return modelAdapter(options.connection.provider).createModel(options, {
    baseURL: options.baseURL,
    apiKey,
    fetch: usesDeepSeekFiles(options.connection)
      ? deepSeekFilesFetch(fetch, options.baseURL, apiKey, options.deepSeekFileCache ?? createDeepSeekFileCache())
      : fetch,
  });
}
