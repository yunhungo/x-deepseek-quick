/**
 * @created 2026-11-27
 * @description 识别接口明确拒绝搜索的错误，并读取兼容接口的标准流式引用
 * @author yunhungo
 */
import { APICallError } from 'ai';
import type { LanguageModelMiddleware } from 'ai';
import { z } from 'zod';
import { tokenCount } from './request-usage';
import { SearchActivityBatch, searchActivityUpdate, searchURLSchema } from './search-activity';
import type { SearchActivityStep, SearchActivityUpdate } from './search-activity';

export const deepSeekWebTools = ['deepseek_web_search', 'deepseek_read_url'] as const;
const searchField = /\b(?:deepseek_(?:web_search|read_url)|web[_ -]?search(?:[_ -]options|_\d+)?)\b|联网搜索/i;
const unsupported = /unsupported|not (?:supported|allowed|available|a valid)|does not support|unknown|unrecognized|unexpected|extra (?:inputs|fields)|extra_forbidden|not permitted|only (?:supports|accepts)|不支持|未知参数/i;
const unrelated = /quota|rate.limit|context.length|permission|authenticat|余额|配额/i;
const rejectedField = z.object({
  param: z.string().nullish(), code: z.string().nullish(), message: z.string().optional(),
});
const validationIssue = z.object({
  loc: z.array(z.union([z.string(), z.number()])), type: z.string(), msg: z.string().optional(),
  input: z.union([z.string(), z.object({ type: z.string() })]).optional().catch(undefined),
});
const rejectionBody = z.object({
  error: z.union([rejectedField, z.string()]).optional(), message: z.string().optional(),
  detail: z.union([z.array(validationIssue), z.string()]).optional(),
});

export function rejectsSearch(error: unknown) {
  if (!APICallError.isInstance(error) || (error.statusCode !== 400 && error.statusCode !== 422)) return false;
  let raw: unknown;
  try { raw = JSON.parse(error.responseBody ?? ''); } catch { /* Some gateways reply with plain text. */ }
  const body = rejectionBody.safeParse(raw).data;
  const field = typeof body?.error === 'object' ? body.error : undefined;
  const reason = field?.message ?? (typeof body?.error === 'string' ? body.error : undefined) ??
    body?.message ?? (typeof body?.detail === 'string' ? body.detail : undefined) ?? (error.responseBody || error.message);
  if (unrelated.test(reason)) return false;
  if (field?.param) {
    if (searchField.test(field.param) && (unsupported.test(field.code ?? '') || unsupported.test(reason))) return true;
    if (!searchField.test(field.param) && !/^tools(?:$|\[|\.)/.test(field.param)) return false;
  }
  if (Array.isArray(body?.detail) && body.detail.length) return body.detail.every(({ loc, type, msg, input }) => {
    if (type === 'extra_forbidden' && loc.some((key) => searchField.test(String(key)))) return true;
    const value = typeof input === 'string' ? input : input?.type;
    return loc.includes('tools') && searchField.test(value ?? msg ?? '') &&
      (unsupported.test(`${type} ${msg ?? ''}`) || /^(?:literal_error|enum|union_tag_invalid)$/.test(type));
  });
  return searchField.test(reason) && unsupported.test(reason);
}

const webLink = z.object({ url: searchURLSchema, title: z.string().nullish() });
const citation = z.object({ type: z.literal('url_citation'), url_citation: webLink });
const chatAnnotations = z.object({ annotations: z.array(z.unknown()).nullish().catch(undefined) });
const responsesSearchItem = z.object({ type: z.literal('web_search_call'), id: z.string(), action: z.unknown() });

export function responsesSearchStart(raw: unknown) {
  // The Responses SDK emits an empty tool input and omits action from its added-item schema.
  if (!raw || typeof raw !== 'object' || !('type' in raw) || raw.type !== 'response.output_item.added' || !('item' in raw)) return;
  const item = responsesSearchItem.safeParse(raw.item).data;
  if (item?.action != null) return searchActivityUpdate(item.id, 'running', item.action);
}

const searchStep = z.object({ index: z.number().int().optional().catch(undefined), calls: z.array(z.unknown()) });
const searchCall = z.object({
  type: z.enum(deepSeekWebTools),
  id: z.string().optional().catch(undefined),
  index: z.number().int().optional().catch(undefined),
  kind: z.string().optional().catch(undefined),
  status: z.string().optional().catch(undefined),
  action: z.unknown().optional(),
  sources: z.array(z.unknown()).nullish().catch(undefined),
  page: z.unknown().optional(),
});
const chatChunk = z.object({
  choices: z.array(z.object({
    delta: chatAnnotations.extend({
      server_tool_calls: z.array(z.unknown()).nullish().catch(undefined),
    }).nullish().catch(undefined),
    message: chatAnnotations.nullish().catch(undefined),
    server_tool_event: z.object({
      type: z.enum(['call_started', 'call_completed']),
      step: z.number().int().optional().catch(undefined),
      call: searchCall,
    }).nullish().catch(undefined),
  })).optional().catch(undefined),
  usage: z.object({
    server_tool_use: z.object({
      tool_search: z.unknown().optional(),
      tool_fetch: z.unknown().optional(),
      tool_image_search: z.unknown().optional(),
    })
      .nullish().catch(undefined),
  }).nullish().catch(undefined),
});

function addResultTitles(titles: Map<string, string>, { sources, page }: z.infer<typeof searchCall>) {
  for (const entry of [...(sources ?? []), page]) {
    const link = webLink.safeParse(entry).data;
    const title = link?.title?.trim();
    if (link && title && title !== link.url) titles.set(link.url, title);
  }
}

function deepSeekStep(call: z.infer<typeof searchCall>, stepIndex: number | undefined, phase: SearchActivityStep['status']) {
  const id = call.id ?? (stepIndex !== undefined && call.index !== undefined ? `deepseek:${stepIndex}:${call.index}` : undefined);
  const status = call.status === 'failed' || call.status === 'incomplete' ? 'failed'
    : call.status === 'completed' ? 'completed' : phase;
  const kind = call.type === 'deepseek_read_url' || call.kind === 'read_link' ? 'read_link' : undefined;
  return searchActivityUpdate(id, status, call.action, call.sources, call.page, kind);
}

// DeepSeek's choice.server_tool_event and delta.server_tool_calls are server-side
// data. The compatible SDK only executes delta.tool_calls and exposes the rest as raw chunks.
export const chatCitations: LanguageModelMiddleware = {
  specificationVersion: 'v3',
  transformParams: async ({ params }) => ({ ...params, includeRawChunks: true }),
  async wrapStream({ doStream }) {
    const result = await doStream();
    const seen = new Set<string>();
    const titles = new Map<string, string>();
    const untitled = new Set<string>();
    let searchRequested = false;
    let searchCalls: number | undefined;
    return { ...result, stream: result.stream.pipeThrough(new TransformStream({
      transform(part, controller) {
        if (part.type === 'finish') {
          for (const url of untitled) {
            controller.enqueue({ type: 'source', sourceType: 'url', id: crypto.randomUUID(), url, title: titles.get(url) });
          }
          controller.enqueue(searchRequested ? { ...part, providerMetadata: { ...part.providerMetadata,
            dsquick: { ...part.providerMetadata?.dsquick, searchRequested: true,
              ...(searchCalls !== undefined && { searchCalls }) } } } : part);
          return;
        }
        if (part.type !== 'raw') { controller.enqueue(part); return; }
        // Skip Zod parsing for plain text/reasoning token chunks on the high-frequency stream path.
        const raw = part.rawValue;
        if (!raw || typeof raw !== 'object') return;
        const rawChunk = raw as { choices?: unknown; usage?: unknown };
        const firstChoice = Array.isArray(rawChunk.choices) && rawChunk.choices[0] && typeof rawChunk.choices[0] === 'object'
          ? rawChunk.choices[0] as { delta?: unknown; message?: unknown; server_tool_event?: unknown } : undefined;
        const rawDelta = firstChoice?.delta && typeof firstChoice.delta === 'object'
          ? firstChoice.delta as { annotations?: unknown; server_tool_calls?: unknown } : undefined;
        const hasServerUsage = Boolean(rawChunk.usage && typeof rawChunk.usage === 'object' &&
          (rawChunk.usage as { server_tool_use?: unknown }).server_tool_use != null);
        if (!hasServerUsage && firstChoice?.server_tool_event == null &&
          firstChoice?.message == null && rawDelta?.annotations == null && rawDelta?.server_tool_calls == null) return;
        const chunk = chatChunk.safeParse(raw).data;
        const usage = chunk?.usage?.server_tool_use;
        if (usage) {
          const total = (tokenCount(usage.tool_search) ?? 0) + (tokenCount(usage.tool_fetch) ?? 0) +
            (tokenCount(usage.tool_image_search) ?? 0);
          // Usage snapshots are cumulative within one provider request.
          if (total > 0 && Number.isSafeInteger(total)) {
            searchCalls = total;
            searchRequested = true;
          }
        }
        const choice = chunk?.choices?.[0];
        const updates: SearchActivityUpdate[] = [];
        const event = choice?.server_tool_event;
        if (event) {
          searchRequested = true;
          addResultTitles(titles, event.call);
          const update = deepSeekStep(event.call, event.step, event.type === 'call_started' ? 'running' : 'completed');
          if (update) updates.push(update);
        }
        const delta = choice?.delta;
        for (const entry of delta?.server_tool_calls ?? []) {
          const step = searchStep.safeParse(entry).data;
          for (const value of step?.calls ?? []) {
            const call = searchCall.safeParse(value).data;
            if (!call) continue;
            searchRequested = true;
            addResultTitles(titles, call);
            const update = deepSeekStep(call, step?.index, 'completed');
            if (update) updates.push(update);
          }
        }
        if (updates.length) controller.enqueue({ type: 'raw', rawValue: new SearchActivityBatch(updates) });
        for (const item of [...(delta?.annotations ?? []), ...(choice?.message?.annotations ?? [])]) {
          const link = citation.safeParse(item).data?.url_citation;
          if (!link || seen.has(link.url)) continue;
          const suppliedTitle = link.title?.trim();
          const title = suppliedTitle && suppliedTitle !== link.url ? suppliedTitle : titles.get(link.url);
          if (!title) { untitled.add(link.url); continue; }
          untitled.delete(link.url);
          seen.add(link.url);
          controller.enqueue({ type: 'source', sourceType: 'url', id: crypto.randomUUID(), url: link.url, title });
        }
      },
    })) };
  },
};
