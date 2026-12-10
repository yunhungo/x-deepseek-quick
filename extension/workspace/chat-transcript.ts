/**
 * @created 2026-11-27
 * @description 在模型请求、本地历史和聊天组件之间保留附件及消息元数据
 * @author yunhungo
 */
import type { CompleteAttachment, ReasoningMessagePart, SourceMessagePart, TextMessagePart, ThreadMessageLike } from '@assistant-ui/react';
import type { WorkspaceMessage } from './agent';
import { historyPart, messageMetadata, settleStoredSearch } from './conversation-history';
import type { HistoryMessage } from './conversation-history';
import { hasSearchActivity } from './search-activity';

type SavedAttachment = CompleteAttachment & { bytes?: number; storedTextSize?: boolean };

function visibleMessage({ id, role, parts, metadata }: WorkspaceMessage): HistoryMessage[] {
  if (role !== 'user' && role !== 'assistant') return [];
  const citations = new Map<string, Extract<HistoryMessage['parts'][number], { type: 'source-url' }>>();
  const content = parts.flatMap((part): HistoryMessage['parts'] => {
    if (part.type === 'text' && part.text.trim()) {
      if (role === 'user' && part.providerMetadata?.dsquick) {
        const result = historyPart.safeParse(part);
        if (result.success) return [result.data];
      }
      return [{ type: 'text', text: part.text }];
    }
    if (role === 'assistant' && part.type === 'reasoning' && part.text.trim()) {
      return [{ type: 'reasoning', text: part.text }];
    }
    if (role === 'assistant' && part.type === 'source-url') {
      const parsed = historyPart.safeParse(part);
      if (parsed.success && parsed.data.type === 'source-url') {
        const title = parsed.data.title?.trim() || undefined;
        const first = citations.get(part.url);
        if (first) {
          first.title ??= title;
          return [];
        }
        const source = { ...parsed.data, title };
        citations.set(part.url, source);
        return [source];
      }
    }
    if (role === 'user' && part.type === 'file') {
      const result = historyPart.safeParse(part);
      if (result.success) return [result.data];
    }
    return [];
  });
  const info = messageMetadata.safeParse(metadata).data;
  return content.length || (role === 'assistant' && hasSearchActivity(info))
    ? [{ id, role, parts: content, ...(info && { metadata: info }) }] : [];
}

export function transcript(messages: WorkspaceMessage[]): HistoryMessage[] {
  return messages.flatMap(visibleMessage).map(settleStoredSearch);
}

export function createTranscript() {
  const cache = new WeakMap<WorkspaceMessage, HistoryMessage[]>();
  return (messages: WorkspaceMessage[]) => messages.flatMap((message) => {
    const cached = cache.get(message);
    if (cached) return cached;
    const visible = visibleMessage(message);
    cache.set(message, visible);
    return visible;
  });
}

export function retryQuestionMessages(messages: WorkspaceMessage[], questionIndex: number): WorkspaceMessage[] {
  const question = messages[questionIndex];
  return [...messages.slice(0, questionIndex), { ...question, metadata: {
    ...question.metadata, failure: undefined, outcome: undefined,
  } }];
}

// The assistant-ui text adapter adds this envelope for the model. Keep the original whitespace in previews.
export function documentBody(text: string): string {
  const opening = /^<attachment name="[^"]*">\n/.exec(text);
  const closing = '\n</attachment>';
  return opening && text.endsWith(closing) ? text.slice(opening[0].length, -closing.length) : text;
}

function readAttachment(part: HistoryMessage['parts'][number], fallbackId: string): SavedAttachment | undefined {
  if (part.type !== 'file' && part.type !== 'text') return;
  const info = part.providerMetadata?.dsquick;
  const id = info?.id ?? fallbackId;
  const status = { type: 'complete' } as const;
  if (part.type === 'file') {
    const name = part.filename ?? `图片.${part.mediaType.slice(6)}`;
    const payloadLength = part.url.length - part.url.indexOf(',') - 1;
    const padding = part.url.endsWith('==') ? 2 : part.url.endsWith('=') ? 1 : 0;
    return { id, name, type: 'image', contentType: part.mediaType, status,
      bytes: info?.bytes ?? Math.max(0, Math.floor(payloadLength * 3 / 4) - padding),
      content: [{ type: 'image', image: part.url, filename: name }] };
  }
  if (!info) return;
  const text = documentBody(part.text);
  return { id, name: info.filename, type: 'document', contentType: info.mime || 'text/plain', status,
    bytes: info.bytes ?? new Blob([text]).size, storedTextSize: info.bytes === undefined,
    content: [{ type: 'text', text }] };
}

export function toThreadMessage({ id, role, parts, metadata }: HistoryMessage): ThreadMessageLike {
  const attachments: SavedAttachment[] = [];
  const content: (TextMessagePart | SourceMessagePart | ReasoningMessagePart)[] = [];
  parts.forEach((part, index) => {
    const file = role === 'user' && readAttachment(part, `${id}:${index}`);
    if (role === 'assistant' && part.type === 'source-url') {
      content.push({ type: 'source', sourceType: 'url', id: part.sourceId, url: part.url, title: part.title });
    } else if (role === 'assistant' && part.type === 'reasoning') {
      content.push({ type: 'reasoning', text: part.text });
    } else if (file) attachments.push(file);
    else if (part.type === 'text') content.push({ type: 'text', text: part.text });
  });
  return { id, role, content, attachments, createdAt: metadata?.createdAt ? new Date(metadata.createdAt) : undefined,
    metadata: { custom: metadata } };
}

export function outgoingParts(text: string, files: readonly CompleteAttachment[]): WorkspaceMessage['parts'] {
  const parts: WorkspaceMessage['parts'] = text ? [{ type: 'text', text }] : [];
  for (const file of files) {
    const dsquick = { id: file.id, filename: file.name, mime: file.contentType ?? '',
      ...(file.file && { bytes: file.file.size }) };
    for (const part of file.content) {
      if (part.type === 'text') parts.push({ type: 'text', text: part.text, providerMetadata: { dsquick } });
      if (part.type === 'image') parts.push({ type: 'file', url: part.image, mediaType: file.contentType ?? 'image/png',
        filename: file.name, providerMetadata: { dsquick } });
    }
  }
  return parts;
}
