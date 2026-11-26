/**
 * @created 2026-11-24
 * @description 保存本地会话的可见正文、模型和列表标题
 * @author yunhungo
 */
import { z } from 'zod';
import { isChatId, legacyChatId } from '../workspace-service.js';
import { connectionSchema, thinkingLevelSchema } from './config';
import type { Connection, ThinkingLevel } from './config';

export const historyPrefix = 'workspaceConversation:';
const textMessage = z.object({
  id: z.string().min(1),
  role: z.enum(['user', 'assistant']),
  parts: z.array(z.object({ type: z.literal('text'), text: z.string() })).min(1),
});
const historyRecord = z.object({
  id: z.uuid(),
  profileId: z.string().refine(isChatId).default(legacyChatId),
  revision: z.uuid(),
  updated: z.number(),
  title: z.string(),
  connection: connectionSchema,
  effort: thinkingLevelSchema.default('off'),
  messages: z.array(textMessage).min(1),
});

export type HistoryRecord = z.infer<typeof historyRecord>;
export type TextMessage = z.infer<typeof textMessage>;

export function parseHistory(key: string, value: unknown) {
  if (!key.startsWith(historyPrefix)) return;
  const record = historyRecord.safeParse(value).data;
  return record && key === `${historyPrefix}${record.id}` ? record : undefined;
}

export async function loadHistory(profileId: string) {
  const values = await chrome.storage.local.get(null);
  return Object.entries(values).flatMap(([key, value]) => {
    const record = parseHistory(key, value);
    return record?.profileId === profileId ? [record] : [];
  });
}

export async function saveHistory(profileId: string, id: string, revision: string | undefined, connection: Connection, effort: ThinkingLevel, messages: TextMessage[]) {
  const key = `${historyPrefix}${id}`;
  return navigator.locks.request(key, async () => {
    const current = parseHistory(key, (await chrome.storage.local.get(key))[key]);
    if (current?.revision !== revision) throw new Error('当前会话已在另一个工作台更新。');
    const first = messages.find(({ role }) => role === 'user')?.parts[0]?.text ?? '';
    const title = Array.from(first.trim().replace(/\s+/g, ' ')).slice(0, 42).join('') || '新对话';
    const record = historyRecord.parse({ id, profileId, revision: crypto.randomUUID(), title, connection, effort, messages, updated: Date.now() });
    await chrome.storage.local.set({ [key]: record });
    return record;
  });
}

export async function removeHistory(id: string) {
  const key = `${historyPrefix}${id}`;
  await navigator.locks.request(key, () => chrome.storage.local.remove(key));
}
