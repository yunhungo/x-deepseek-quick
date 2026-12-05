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
import { providerCapabilities, supportsPageSelection } from './provider-capabilities';
import { createAgent } from './tool-loop-agent';
import type { RequestOptions, WorkspaceMessage } from './tool-loop-agent';

export { createAgent };
export type { WorkspaceMessage };

function transportMessages(messages: WorkspaceMessage[], options: RequestOptions, webSearch: boolean) {
  const { provider } = options.connection;
  const pageToolEnabled = options.usePageSelection && options.source !== null && supportsPageSelection(provider, options.effort);
  const hostedSearch = webSearch && providerCapabilities(provider).webSearch === 'tool';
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

export function createTransport(currentOptions: () => RequestOptions): ChatTransport<WorkspaceMessage> & { resetSearchCapability(): void } {
  // Scope a short-lived negative result to this chat and exact request configuration.
  let rejected: { scope: string; until: number } | undefined;
  return {
    resetSearchCapability() { rejected = undefined; },
    async sendMessages(messageOptions) {
      const options = currentOptions();
      const scope = JSON.stringify([options.keyId, options.baseURL, options.connection.provider, options.connection.model,
        options.effort, options.serviceTier, options.usePageSelection]);
      let unavailable = options.webSearch && rejected?.scope === scope && rejected.until > Date.now();
      const connection = await loadApiConnection(options.connection.provider, options.keyId, options.baseURL);
      if (!connection) throw new Error('API 配置或访问权限已变更，请检查聊天设置后重试。');
      try {
        const webSearch = options.webSearch && !unavailable;
        return await new DirectChatTransport({
          agent: await createAgent({ ...options, webSearch }, connection.apiKey, () => {
            unavailable = true;
            rejected = { scope, until: Date.now() + 5 * 60_000 };
          }),
          sendSources: true,
          messageMetadata: ({ part }) => {
            if (part.type === 'start') return { createdAt: Date.now() };
            if (unavailable && part.type === 'start-step') return { searchUnavailable: true as const };
            if (part.type === 'tool-call' && part.toolName === 'web_search') return { searchRequested: true as const };
          },
          onError: (error) => requestError(error, options.connection),
        }).sendMessages({ ...messageOptions, messages: transportMessages(messageOptions.messages, options, webSearch) });
      } catch (error) {
        if (messageOptions.abortSignal?.aborted) throw error;
        throw new Error(requestError(error, options.connection));
      }
    },
    async reconnectToStream() { return null; },
  };
}
