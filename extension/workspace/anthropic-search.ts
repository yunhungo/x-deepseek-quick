/**
 * @created 2026-12-10
 * @description 从 Messages 流提取联网步骤并保留回答实际引用
 * @author yunhungo
 */
import type { LanguageModelMiddleware } from 'ai';
import { eventObject } from './search-event-stream';
import { SearchActivityBatch, searchActivityUpdate } from './search-activity';
import type { SearchActivityStep } from './search-activity';

function toolKind(name: unknown): SearchActivityStep['kind'] | undefined {
  if (name === 'web_search' || name === 'deepseek_web_search') return 'search';
  if (name === 'deepseek_read_url') return 'read_link';
  if (name === 'web_fetch') return 'open_page';
}

function searchInput(value: unknown) {
  const input = eventObject(value);
  return typeof input?.action === 'string' ? { ...input, type: input.action } : input;
}

export const anthropicSearch: LanguageModelMiddleware = {
  specificationVersion: 'v3',
  transformParams: async ({ params }) => ({ ...params, includeRawChunks: true }),
  async wrapStream({ doStream }) {
    const result = await doStream();
    const pending = new Map<number, { id: string; kind: SearchActivityStep['kind']; json: string }>();
    const kinds = new Map<string, SearchActivityStep['kind']>();
    const titles = new Map<string, string>();
    const sdkToolCalls = new Set<string>();
    return { ...result, stream: result.stream.pipeThrough(new TransformStream({
      transform(part, controller) {
        if (part.type === 'source' && part.sourceType === 'url') {
          // The SDK adds pageAge only to raw hits; citations carry citedText and encryptedIndex.
          if (Object.hasOwn(part.providerMetadata?.anthropic ?? {}, 'pageAge')) return;
          const title = part.title?.trim() || titles.get(part.url);
          controller.enqueue(title === part.title ? part : { ...part, title });
          return;
        }
        if (part.type !== 'raw') {
          if (part.type === 'tool-call') sdkToolCalls.add(part.toolCallId);
          // The SDK parses DeepSeek's result but emits no invocation for its provider-specific tool name.
          if (part.type === 'tool-result' && (part.toolName === 'web_search' || part.toolName === 'web_fetch') &&
              !sdkToolCalls.has(part.toolCallId)) return;
          controller.enqueue(part);
          return;
        }
        const raw = eventObject(part.rawValue);
        if (!raw || typeof raw.index !== 'number') return;
        const index = raw.index;
        const publish = (update: ReturnType<typeof searchActivityUpdate>) => {
          if (update) controller.enqueue({ type: 'raw', rawValue: new SearchActivityBatch([update]) });
        };
        if (raw.type === 'content_block_start') {
          const block = eventObject(raw.content_block);
          const kind = toolKind(block?.name);
          if (block?.type === 'server_tool_use' && kind && typeof block.id === 'string') {
            kinds.set(block.id, kind);
            pending.set(index, { id: block.id, kind, json: '' });
            publish(searchActivityUpdate(block.id, 'running', searchInput(block.input), undefined, undefined,
              kind === 'search' ? undefined : kind));
          } else if (block?.type === 'web_search_tool_result' && typeof block.tool_use_id === 'string') {
            const sources = Array.isArray(block.content) ? block.content : undefined;
            const error = eventObject(block.content);
            if (sources?.every((item) => {
              const itemData = eventObject(item);
              return itemData?.type === 'web_search_result' && typeof itemData.url === 'string';
            })) {
              const update = searchActivityUpdate(block.tool_use_id, 'completed', undefined, sources, undefined, 'search');
              for (const source of update?.sources ?? []) {
                if (source.title && !titles.has(source.url)) titles.set(source.url, source.title);
              }
              publish(update);
            } else if (error?.type === 'web_search_tool_result_error' && typeof error.error_code === 'string') {
              publish(searchActivityUpdate(block.tool_use_id, 'failed', undefined, undefined, undefined, 'search'));
            }
          } else if (block?.type === 'web_fetch_tool_result' && typeof block.tool_use_id === 'string') {
            const page = eventObject(block.content);
            const fallback = kinds.get(block.tool_use_id) ?? 'open_page';
            const kind = fallback === 'search' ? undefined : fallback;
            if (page?.type === 'web_fetch_result' && typeof page.url === 'string') {
              const update = searchActivityUpdate(block.tool_use_id, 'completed', undefined, undefined,
                { url: page.url, title: eventObject(page.content)?.title }, kind);
              if (update?.url && update.title && !titles.has(update.url)) titles.set(update.url, update.title);
              publish(update);
            } else if (page?.type === 'web_fetch_tool_result_error' && typeof page.error_code === 'string') {
              publish(searchActivityUpdate(block.tool_use_id, 'failed', undefined, undefined, undefined, kind));
            }
          }
        } else if (raw.type === 'content_block_delta') {
          const call = pending.get(index);
          const delta = eventObject(raw.delta);
          if (call && delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
            if (call.json.length + delta.partial_json.length <= 16_384) call.json += delta.partial_json;
            else pending.delete(index);
          }
        } else if (raw.type === 'content_block_stop') {
          const call = pending.get(index);
          pending.delete(index);
          if (!call?.json) return;
          let input: unknown;
          try { input = JSON.parse(call.json); } catch { return; }
          publish(searchActivityUpdate(call.id, 'running', searchInput(input), undefined, undefined,
            call.kind === 'search' ? undefined : call.kind));
        }
      },
    })) };
  },
};
