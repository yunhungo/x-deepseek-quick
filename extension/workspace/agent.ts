/**
 * @created 2026-11-24
 * @description 将聊天流传输绑定到当前会话、凭据和搜索状态
 * @author yunhungo
 */
import { DirectChatTransport } from 'ai';
import type { ChatTransport } from 'ai';
import { loadApiConnection } from '@/extension/api-keys.js';
import { contextMessages, lastUserIndex } from './request-context';
import { requestError } from './request-error';
import { requestUsage, tokenCount, usageFields } from './request-usage';
import type { UsageField } from './request-usage';
import { supportsPageSelection, webSearchMode } from './provider-capabilities';
import { createAgent } from './tool-loop-agent';
import type { RequestOptions, WorkspaceMessage } from './tool-loop-agent';
import { createStreamSpeed } from './stream-speed';

export { createAgent };
export type { WorkspaceMessage };

function transportMessages(messages: WorkspaceMessage[], options: RequestOptions, webSearch: boolean) {
  const { provider } = options.connection;
  const pageToolEnabled = options.usePageSelection && options.source !== null && supportsPageSelection(provider, options.effort);
  const hostedSearch = webSearch && webSearchMode(options.connection) === 'tool';
  const context = contextMessages(messages);
  const start = lastUserIndex(context);
  return context.flatMap((message, index) => {
    if (message.role !== 'assistant') return [message];
    const parts = message.parts.filter((part) => {
      if (part.type === 'tool-readPage') return pageToolEnabled;
      if (part.type === 'tool-web_search') return hostedSearch && start >= 0 && index > start;
      return true;
    });
    return parts.length ? [{ ...message, parts }] : [];
  });
}

export function createTransport(currentOptions: () => RequestOptions, speed = createStreamSpeed()): ChatTransport<WorkspaceMessage> & { resetSearchCapability(): void } {
  // Scope a short-lived negative result to this chat and exact request configuration.
  let rejected: { scope: string; until: number } | undefined;
  return {
    resetSearchCapability() { rejected = undefined; },
    async sendMessages(messageOptions) {
      const options = currentOptions();
      const scope = JSON.stringify([options.keyId, options.baseURL, options.connection.provider, options.connection.model,
        options.effort, options.serviceTier, options.usePageSelection]);
      const searchMode = options.webSearch && webSearchMode(options.connection);
      let unavailable = Boolean(searchMode && rejected?.scope === scope && rejected.until > Date.now());
      const connection = await loadApiConnection(options.connection.provider, options.keyId, options.baseURL);
      if (!connection) throw new Error('API 配置或访问权限已变更，请检查聊天设置后重试。');
      let speedRun: ReturnType<typeof speed.begin> | undefined;
      const signal = messageOptions.abortSignal;
      const stopSpeed = () => { finishSpeed(); };
      function finishSpeed(outputTokens?: number) {
        signal?.removeEventListener('abort', stopSpeed);
        return speedRun?.finish(outputTokens);
      }
      try {
        const webSearch = Boolean(searchMode && !unavailable);
        let startedAt = Date.now();
        let reportedTotal: number | undefined;
        let searchCalls: number | undefined;
        let completeTotals = true;
        let completeOutput = true;
        let sawStep = false;
        const reportedFields = new Set<UsageField>();
        const previous = messageOptions.messages.at(-1);
        return await new DirectChatTransport({
          agent: await createAgent({ ...options, webSearch }, connection.apiKey, () => {
            unavailable = true;
            rejected = { scope, until: Date.now() + 5 * 60_000 };
          }),
          sendSources: true,
          messageMetadata: ({ part }) => {
            if (part.type === 'start') {
              startedAt = Date.now();
              if (!signal?.aborted) {
                speedRun = speed.begin();
                signal?.addEventListener('abort', stopSpeed, { once: true });
              }
              const { model, provider } = options.connection;
              // A tool approval can resume on the same assistant message. The SDK merges metadata.
              const reset: Partial<Record<UsageField | 'durationMs' | 'ttftMs' | 'generationMs' | 'searchCalls', null>> = {};
              if (previous?.role === 'assistant' && previous.metadata) {
                for (const field of usageFields) {
                  if (previous.metadata[field] !== undefined) reset[field] = null;
                }
                for (const field of ['durationMs', 'ttftMs', 'generationMs', 'searchCalls'] as const) {
                  if (previous.metadata[field] !== undefined) reset[field] = null;
                }
              }
              return { ...reset, createdAt: startedAt, model, provider, effort: options.effort };
            }
            if (part.type === 'text-delta' || part.type === 'reasoning-delta') speedRun?.delta(part.text);
            if (part.type === 'abort' || part.type === 'error') finishSpeed();
            if (part.type === 'finish-step') {
              sawStep = true;
              const step = requestUsage(part.usage, options.connection.provider);
              for (const field of usageFields) {
                if (step[field] !== undefined) reportedFields.add(field);
              }
              if (step.totalTokens === undefined) completeTotals = false;
              else reportedTotal = (reportedTotal ?? 0) + step.totalTokens;
              if (step.outputTokens === undefined) completeOutput = false;
              const search = part.providerMetadata?.dsquick;
              if (searchMode === 'deepseek' && search?.searchRequested === true) {
                const count = tokenCount(search.searchCalls);
                if (count !== undefined) searchCalls = tokenCount((searchCalls ?? 0) + count);
                return { searchRequested: true as const, ...(searchCalls !== undefined && { searchCalls }) };
              }
            }
            if (part.type === 'finish') {
              const usage = requestUsage(part.totalUsage, options.connection.provider);
              if (sawStep) usage.totalTokens = completeTotals ? reportedTotal : undefined;
              const tokens: Partial<Record<UsageField, number>> = {};
              for (const field of usageFields) {
                const value = usage[field];
                if (value !== undefined && (!sawStep || reportedFields.has(field))) tokens[field] = value;
              }
              return { ...tokens, ...finishSpeed(completeOutput ? tokens.outputTokens : undefined),
                durationMs: Math.max(0, Date.now() - startedAt) };
            }
            if (unavailable && part.type === 'start-step') return { searchUnavailable: true as const };
            if (part.type === 'tool-call' && part.toolName === 'web_search') return { searchRequested: true as const };
          },
          onError: (error) => requestError(error, options.connection),
        }).sendMessages({ ...messageOptions, messages: transportMessages(messageOptions.messages, options, webSearch) });
      } catch (error) {
        finishSpeed();
        if (messageOptions.abortSignal?.aborted) throw error;
        throw new Error(requestError(error, options.connection));
      }
    },
    async reconnectToStream() { return null; },
  };
}
