/**
 * @created 2026-11-27
 * @description 识别接口明确拒绝搜索的错误，并读取兼容接口的标准流式引用
 * @author yunhungo
 */
import { APICallError } from 'ai';
import type { LanguageModelMiddleware } from 'ai';
import { z } from 'zod';

const searchField = /\bweb[_ -]?search(?:[_ -]options|_\d+)?\b|联网搜索/i;
const unsupported = /unsupported|not (?:supported|allowed|available)|does not support|unknown|unrecognized|unexpected|extra (?:inputs|fields)|extra_forbidden|not permitted|不支持|未知参数/i;
const rejectedField = z.object({
  param: z.string().nullish(), code: z.string().nullish(), message: z.string().optional(),
});
const validationIssue = z.object({
  loc: z.array(z.union([z.string(), z.number()])), type: z.string(), msg: z.string().optional(),
});

export function rejectsSearch(error: unknown) {
  if (!APICallError.isInstance(error) || (error.statusCode !== 400 && error.statusCode !== 422)) return false;
  let body;
  try { body = JSON.parse(error.responseBody ?? ''); } catch { /* Some gateways reply with plain text. */ }
  const field = rejectedField.safeParse(body?.error).data;
  if (field?.param) {
    if (searchField.test(field.param) && unsupported.test(field.code ?? '')) return true;
    if (!searchField.test(field.param) && !/^tools(?:$|\[|\.)/.test(field.param)) return false;
  }
  const issues = z.array(validationIssue).safeParse(body?.detail).data;
  if (issues?.length) return issues.every(({ loc, type }) => loc.some((key) => searchField.test(String(key))) && type === 'extra_forbidden');
  const reason = field?.message ?? (typeof body?.error === 'string' ? body.error : error.message);
  return searchField.test(reason) && unsupported.test(reason) &&
    !/quota|rate.limit|context.length|permission|authenticat|余额|配额/i.test(reason);
}

const annotations = z.object({ choices: z.array(z.object({ delta: z.object({
  annotations: z.array(z.unknown()).optional(),
}) })) });
const citation = z.object({ type: z.literal('url_citation'), url_citation: z.object({
  url: z.url({ protocol: /^https?$/ }), title: z.string().optional(),
}) });

// The compatible adapter preserves gateway-specific reasoning and text deltas.
// Promote only standard citations from the same stream to AI SDK source parts.
export const chatCitations: LanguageModelMiddleware = {
  specificationVersion: 'v3',
  transformParams: async ({ params }) => ({ ...params, includeRawChunks: true }),
  async wrapStream({ doStream }) {
    const result = await doStream();
    const seen = new Set<string>();
    return { ...result, stream: result.stream.pipeThrough(new TransformStream({
      transform(part, controller) {
        if (part.type !== 'raw') { controller.enqueue(part); return; }
        const items = annotations.safeParse(part.rawValue).data?.choices[0]?.delta.annotations;
        for (const item of items ?? []) {
          const link = citation.safeParse(item).data?.url_citation;
          if (!link || seen.has(link.url)) continue;
          seen.add(link.url);
          controller.enqueue({ type: 'source', sourceType: 'url', id: crypto.randomUUID(), url: link.url, title: link.title });
        }
      },
    })) };
  },
};
