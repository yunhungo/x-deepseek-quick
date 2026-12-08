/**
 * @created 2026-11-27
 * @description 识别接口明确拒绝搜索的错误，并读取兼容接口的标准流式引用
 * @author yunhungo
 */
import { APICallError } from 'ai';
import type { LanguageModelMiddleware } from 'ai';
import { z } from 'zod';
import { tokenCount } from './request-usage';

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

const webLink = z.object({ url: z.url({ protocol: /^https?$/ }), title: z.string().nullish() });
const citation = z.object({ type: z.literal('url_citation'), url_citation: webLink });
const searchStep = z.object({ calls: z.array(z.unknown()) });
const searchCall = z.object({
  type: z.enum(deepSeekWebTools),
  sources: z.array(z.unknown()).nullish().catch(undefined),
  page: z.unknown().optional(),
});
const chatChunk = z.object({
  choices: z.array(z.object({
    delta: z.object({
      annotations: z.array(z.unknown()).nullish().catch(undefined),
      server_tool_calls: z.array(z.unknown()).nullish().catch(undefined),
    }).nullish().catch(undefined),
    server_tool_event: z.object({
      type: z.enum(['call_started', 'call_completed']),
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
        const chunk = chatChunk.safeParse(part.rawValue).data;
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
        if (choice?.server_tool_event) {
          searchRequested = true;
          addResultTitles(titles, choice.server_tool_event.call);
        }
        const delta = choice?.delta;
        for (const entry of delta?.server_tool_calls ?? []) {
          for (const value of searchStep.safeParse(entry).data?.calls ?? []) {
            const call = searchCall.safeParse(value).data;
            if (!call) continue;
            searchRequested = true;
            addResultTitles(titles, call);
          }
        }
        if (!delta?.annotations?.length) return;
        for (const item of delta.annotations) {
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
