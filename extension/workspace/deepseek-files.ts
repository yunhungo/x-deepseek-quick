/**
 * @created 2026-12-09
 * @description 将 DeepSeek 文本附件上传到 Files API，并在消息里引用文件。
 * @author yunhungo
 */
import type { ModelMessage } from 'ai';
import { z } from 'zod';
import { documentBody } from './chat-transcript';

const attachmentMetadata = z.object({ filename: z.string().min(1) });
const fileReceipt = z.object({ id: z.string().min(1), expires_at: z.number().int().positive() });
const unavailableFile = z.object({ error: z.object({ code: z.literal('file_reference_unavailable') }) });
type FileReceipt = z.infer<typeof fileReceipt>;
const filesBeta = 'files-api-2025-04-14';

const textDocument = z.looseObject({
  type: z.literal('document'),
  title: z.string().optional(),
  source: z.object({ type: z.literal('text'), media_type: z.literal('text/plain'), data: z.string() }),
});
const messagesRequest = z.looseObject({
  messages: z.array(z.looseObject({
    role: z.string(),
    content: z.union([z.string(), z.array(z.looseObject({ type: z.string() }))]),
  })),
});

export function deepSeekDocumentMessages(messages: ModelMessage[]): ModelMessage[] {
  return messages.map((message): ModelMessage => {
    if (message.role !== 'user' || typeof message.content === 'string') return message;
    return {
      ...message,
      content: message.content.map((part) => {
        if (part.type !== 'text') return part;
        const metadata = attachmentMetadata.safeParse(part.providerOptions?.dsquick);
        if (!metadata.success) return part;
        const text = documentBody(part.text);
        if (!text) return part;
        return {
          type: 'file',
          mediaType: 'text/plain',
          filename: metadata.data.filename,
          data: new TextEncoder().encode(text),
        };
      }),
    };
  });
}

export function createDeepSeekFileCache() {
  let connection: { baseURL: string; apiKey: string; files: Map<string, FileReceipt> } | undefined;
  return (baseURL: string, apiKey: string) => {
    if (connection?.baseURL !== baseURL || connection.apiKey !== apiKey) {
      connection = { baseURL, apiKey, files: new Map() };
    }
    return connection.files;
  };
}

type FileCache = ReturnType<typeof createDeepSeekFileCache>;

export function deepSeekFilesFetch(fetch: typeof globalThis.fetch, baseURL: string, apiKey: string, cache: FileCache): typeof globalThis.fetch {
  const files = cache(baseURL, apiKey);
  const filesURL = new URL(baseURL.replace(/\/$/, '') + '/files');
  if (filesURL.origin === 'https://api.deepseek.com') filesURL.pathname = '/files';

  async function upload(filename: string, text: string, signal?: AbortSignal | null) {
    signal?.throwIfAborted();
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([filename, text])));
    const key = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
    const existing = files.get(key);
    if (existing && existing.expires_at * 1000 > Date.now() + 5000) return existing.id;
    const form = new FormData();
    form.append('purpose', 'user_data');
    form.append('expires_after[anchor]', 'created_at');
    form.append('expires_after[seconds]', '3600');
    form.append('file', new Blob([text], { type: 'text/plain' }), filename);
    const response = await fetch(filesURL, {
      method: 'POST',
      body: form,
      headers: { authorization: `Bearer ${apiKey}`, 'anthropic-beta': filesBeta },
      signal,
    });
    if (!response.ok) throw new Error(`附件「${filename}」上传失败（HTTP ${response.status}）。`);
    const receipt = fileReceipt.safeParse(await response.json());
    if (!receipt.success || receipt.data.expires_at * 1000 <= Date.now()) {
      throw new Error(`附件「${filename}」没有取得有效的文件编号。`);
    }
    files.delete(key);
    if (files.size >= 20) {
      const first = files.keys().next().value;
      if (first !== undefined) files.delete(first);
    }
    files.set(key, receipt.data);
    return receipt.data.id;
  }

  return async (input, init) => {
    if (typeof init?.body !== 'string') return fetch(input, init);
    const request = messagesRequest.parse(JSON.parse(init.body));
    let replaced = false;
    for (const message of request.messages) {
      if (message.role !== 'user' || !Array.isArray(message.content)) continue;
      for (const [index, part] of message.content.entries()) {
        if (part.type !== 'document') continue;
        const file = textDocument.safeParse(part);
        if (!file.success) continue;
        const filename = file.data.title || 'attachment.txt';
        const fileId = await upload(filename, file.data.source.data, init.signal);
        message.content[index] = { ...file.data, source: { type: 'file', file_id: fileId } };
        replaced = true;
      }
    }
    if (!replaced) return fetch(input, init);
    const headers = new Headers(init.headers);
    const betas = new Set(headers.get('anthropic-beta')?.split(',').map((beta) => beta.trim()).filter(Boolean));
    betas.add(filesBeta);
    headers.set('anthropic-beta', Array.from(betas).join(','));
    const response = await fetch(input, { ...init, headers, body: JSON.stringify(request) });
    if (response.status === 400 && unavailableFile.safeParse(
      await response.clone().json().catch(() => null),
    ).success) {
      files.clear();
    }
    return response;
  };
}
