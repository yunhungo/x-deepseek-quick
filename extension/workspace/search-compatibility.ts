/**
 * @created 2026-11-27
 * @description 识别接口明确拒绝搜索的错误，并读取兼容接口的标准流式引用
 * @author yunhungo
 */
import { APICallError } from 'ai';
import type { LanguageModelMiddleware } from 'ai';
import { z } from 'zod';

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
const annotations = z.object({ choices: z.array(z.object({ delta: z.object({
  annotations: z.array(z.unknown()).optional(),
  server_tool_calls: z.array(z.unknown()).nullish().catch(undefined),
}).nullish() })) });
const citation = z.object({ type: z.literal('url_citation'), url_citation: webLink });
const searchStep = z.object({ calls: z.array(z.unknown()) });
const searchCall = z.object({ type: z.literal('deepseek_web_search') });
const searchResult = z.object({ sources: z.array(z.unknown()).optional(), page: z.unknown().optional() });

function containsDeepSeekSearch(steps: unknown[]) {
  return steps.some((step) => searchStep.safeParse(step).data?.calls.some((call) => searchCall.safeParse(call).success));
}

function resultTitles(steps: unknown[]) {
  const titles = new Map<string, string>();
  for (const step of steps) {
    for (const call of searchStep.safeParse(step).data?.calls ?? []) {
      const result = searchResult.safeParse(call).data;
      if (!result) continue;
      for (const entry of [...(result.sources ?? []), result.page]) {
        const link = webLink.safeParse(entry).data;
        if (link?.title) titles.set(link.url, link.title);
      }
    }
  }
  return titles;
}

// DeepSeek's choice.server_tool_event and delta.server_tool_calls are server-side
// data. The compatible SDK only executes delta.tool_calls and exposes the rest as raw chunks.
export const chatCitations: LanguageModelMiddleware = {
  specificationVersion: 'v3',
  transformParams: async ({ params }) => ({ ...params, includeRawChunks: true }),
  async wrapStream({ doStream }) {
    const result = await doStream();
    const seen = new Set<string>();
    let searchRequested = false;
    return { ...result, stream: result.stream.pipeThrough(new TransformStream({
      transform(part, controller) {
        if (part.type === 'finish' && searchRequested) {
          controller.enqueue({ ...part, providerMetadata: { ...part.providerMetadata,
            dsquick: { ...part.providerMetadata?.dsquick, searchRequested: true } } });
          return;
        }
        if (part.type !== 'raw') { controller.enqueue(part); return; }
        const delta = annotations.safeParse(part.rawValue).data?.choices[0]?.delta;
        if (delta?.server_tool_calls && containsDeepSeekSearch(delta.server_tool_calls)) searchRequested = true;
        if (!delta?.annotations?.length) return;
        const titles = resultTitles(delta.server_tool_calls ?? []);
        for (const item of delta.annotations) {
          const link = citation.safeParse(item).data?.url_citation;
          if (!link || seen.has(link.url)) continue;
          seen.add(link.url);
          controller.enqueue({ type: 'source', sourceType: 'url', id: crypto.randomUUID(), url: link.url,
            title: link.title || titles.get(link.url) });
        }
      },
    })) };
  },
};
