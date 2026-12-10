/**
 * @created 2026-11-24
 * @description 保存本地会话的可见正文、模型和列表标题
 * @author yunhungo
 */
import { chatStore } from '@/extension/chat-host.js';
import { z } from 'zod';
import { isChatId, legacyChatId } from '@/extension/workspace-service.js';
import { connectionSchema, serviceTierSchema, thinkingLevelSchema } from './config';
import type { Connection, ServiceTier, ThinkingLevel } from './config';
import { maxQuoteLength, maxQuotes } from './quote-reply';
import { failPendingSearchSteps, hasSearchActivity, searchURLSchema, validatedSearchSteps } from './search-activity';

export const historyPrefix = 'workspaceConversation:';
const fileMetadata = z.object({ dsquick: z.object({
  filename: z.string(), id: z.string().optional(), bytes: z.number().int().nonnegative().optional(), mime: z.string().optional(),
}) });
const tokenCount = z.number().int().nonnegative().optional().catch(undefined);
export const messageQuoteSchema = z.object({
  text: z.string().trim().min(1).max(maxQuoteLength),
  role: z.enum(['user', 'assistant']).optional(),
  messageId: z.string().min(1).max(160).optional(),
  prefix: z.string().max(80).optional(),
  suffix: z.string().max(80).optional(),
  sourceArea: z.enum(['body', 'reasoning', 'quote']).optional(),
});
export type MessageQuote = z.infer<typeof messageQuoteSchema>;
export const messageQuotesSchema = z.array(messageQuoteSchema).max(maxQuotes).optional().catch(undefined);
export const messageMetadata = z.object({
  createdAt: z.number().int().positive().max(8640000000000000).optional(),
  quotes: messageQuotesSchema,
  contextStart: z.literal(true).optional(),
  searchUnavailable: z.literal(true).optional(),
  searchRequested: z.literal(true).optional(),
  searchCalls: tokenCount,
  searchSteps: z.unknown().transform(validatedSearchSteps).optional(),
  failure: z.string().max(400).optional(),
  outcome: z.enum(['length', 'stopped', 'interrupted', 'filtered']).optional(),
  ...connectionSchema.partial().shape,
  effort: thinkingLevelSchema.optional(),
  durationMs: tokenCount,
  ttftMs: tokenCount,
  generationMs: tokenCount,
  inputTokens: tokenCount,
  outputTokens: tokenCount,
  totalTokens: tokenCount,
  cacheReadTokens: tokenCount,
  cacheWriteTokens: tokenCount,
  reasoningTokens: tokenCount,
});
const textPart = z.object({
  type: z.literal('text'),
  text: z.string(),
  providerMetadata: fileMetadata.optional(),
});
const imagePart = z.object({
  type: z.literal('file'),
  filename: z.string().optional(),
  providerMetadata: fileMetadata.optional(),
  mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  url: z.string().regex(/^data:image\/(?:png|jpeg|webp|gif);base64,/),
});
const sourcePart = z.object({
  type: z.literal('source-url'),
  sourceId: z.string(),
  url: searchURLSchema,
  title: z.string().optional(),
});
const reasoningPart = z.object({
  type: z.literal('reasoning'),
  text: z.string().refine((text) => Boolean(text.trim())),
});
export const historyPart = z.union([textPart, imagePart, sourcePart, reasoningPart]);
const historyMessage = z.object({
  id: z.string().min(1),
  role: z.enum(['user', 'assistant']),
  parts: z.array(historyPart),
  metadata: messageMetadata.optional(),
}).refine(({ role, parts, metadata }) => parts.length > 0 || (role === 'assistant' && hasSearchActivity(metadata)));
const historyRecord = z.object({
  id: z.uuid(),
  profileId: z.string().refine(isChatId).default(legacyChatId),
  revision: z.uuid(),
  updated: z.number(),
  title: z.string(),
  connection: connectionSchema,
  effort: thinkingLevelSchema.default('off'),
  serviceTier: serviceTierSchema.default('auto'),
  webSearch: z.boolean().default(true),
  messages: z.array(historyMessage).min(1),
});

export type HistoryRecord = z.infer<typeof historyRecord>;
export type HistoryMessage = z.infer<typeof historyMessage>;
export type MessageMetadata = z.infer<typeof messageMetadata>;

export function settleStoredSearch(message: HistoryMessage): HistoryMessage {
  const metadata = message.metadata;
  const searchSteps = failPendingSearchSteps(metadata?.searchSteps);
  return searchSteps === metadata?.searchSteps ? message : { ...message, metadata: { ...metadata, searchSteps } };
}

export function parseHistory(key: string, value: unknown) {
  if (!key.startsWith(historyPrefix)) return;
  const record = historyRecord.safeParse(value).data;
  if (record && key === `${historyPrefix}${record.id}`)
    return { ...record, messages: record.messages.map(settleStoredSearch) };
}

export async function loadHistory(profileId: string) {
  const values = await chatStore().get(null);
  return Object.entries(values).flatMap(([key, value]) => {
    const record = parseHistory(key, value);
    return record?.profileId === profileId ? [record] : [];
  });
}

export async function saveHistory(profileId: string, id: string, revision: string | undefined,
  options: { connection: Connection; effort: ThinkingLevel; serviceTier: ServiceTier; webSearch: boolean }, messages: HistoryMessage[]) {
  const key = `${historyPrefix}${id}`;
  return navigator.locks.request(key, async () => {
    const current = parseHistory(key, (await chatStore().get(key))[key]);
    if (current?.revision !== revision) throw new Error('当前会话已在另一个工作台更新。');
    const parts = messages.find(({ role }) => role === 'user')?.parts ?? [];
    const prompt = parts.find((part) => part.type === 'text' && !part.providerMetadata);
    const attachment = parts[0];
    const first = prompt?.type === 'text' ? prompt.text :
      (attachment?.type === 'file' ? attachment.filename : attachment?.type === 'text' ? attachment.providerMetadata?.dsquick.filename : undefined) ?? '';
    const title = Array.from(first.trim().replace(/\s+/g, ' ')).slice(0, 42).join('') || '新对话';
    const record = historyRecord.parse({ id, profileId, revision: crypto.randomUUID(), title, ...options,
      messages: messages.map(settleStoredSearch), updated: Date.now() });
    await chatStore().set({ [key]: record });
    return record;
  });
}

export async function removeHistory(id: string) {
  const key = `${historyPrefix}${id}`;
  await navigator.locks.request(key, () => chatStore().remove(key));
}
