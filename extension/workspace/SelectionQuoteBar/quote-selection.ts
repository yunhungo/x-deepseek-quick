/**
 * @created 2026-12-10
 * @description 识别会话中的有效选区并计算引用按钮位置
 * @author yunhungo
 */
import { normalizeQuoteText } from '@/extension/workspace/quote-reply';
import type { MessageQuote } from '@/extension/workspace/conversation-history';
import { excludedQuoteContent, normalizeAnchorText, quoteSourceFor, readQuoteSource } from '@/extension/workspace/quote-anchor';

export const excludedSelection = `textarea, input, [role=dialog], .composer-shell, ${excludedQuoteContent}`;

function sourceFor(node: Node) {
  const element = node instanceof Element ? node : node.parentElement;
  if (element && !element.closest(excludedSelection)) return quoteSourceFor(element);
}

export function selectedQuote(selection: Selection | null, transcript: HTMLElement) {
  if (!selection || selection.isCollapsed || !selection.rangeCount) return;
  const range = selection.getRangeAt(0);
  const source = sourceFor(range.startContainer);
  if (!source || source.container !== sourceFor(range.endContainer)?.container) return;
  const message = source.container.closest<HTMLElement>('.conversation-message');
  if (!message || !transcript.contains(message)) return;
  const role = message.dataset.role;
  if (role !== 'assistant' && role !== 'user') return;
  const content = readQuoteSource(source.container);
  const offsets = content.selectionOffsets(range);
  if (!offsets) return;
  const selected = content.text.slice(offsets.start, offsets.end).trimStart();
  const text = normalizeQuoteText(selected);
  if (!text) return;

  const start = offsets.end - selected.length;
  const prefix = normalizeAnchorText(content.text.slice(0, start)).trimStart().slice(-48).replace(/^[\uDC00-\uDFFF]/, '');
  const suffix = normalizeAnchorText(content.text.slice(start)).slice(normalizeAnchorText(text).length)
    .trimEnd().slice(0, 48).replace(/[\uD800-\uDBFF]$/, '');
  const messageId = message.dataset.messageId;
  const quote: MessageQuote = { text, role, prefix, suffix, sourceArea: source.sourceArea,
    ...(messageId && messageId.length <= 160 && { messageId }) };
  return { quote, range };
}

type Bounds = Pick<DOMRectReadOnly, 'top' | 'bottom' | 'left' | 'right'>;

export function quoteBarPosition(range: Range, bounds: Bounds, width: number, height: number) {
  const rect = range.getBoundingClientRect();
  const anchor = rect.width && rect.height ? rect : Array.from(range.getClientRects()).find((candidate) => candidate.width && candidate.height);
  if (!anchor) return;

  const gap = 8;
  const left = Math.max(anchor.left, bounds.left);
  const right = Math.min(anchor.right, bounds.right);
  if (left >= right || anchor.bottom <= bounds.top || anchor.top >= bounds.bottom) return;
  if (bounds.right - bounds.left < width + 2 * gap || bounds.bottom - bounds.top < height + 2 * gap) return;

  const above = anchor.top - height - gap;
  return {
    left: Math.max(bounds.left + gap, Math.min((left + right - width) / 2, bounds.right - width - gap)),
    top: above >= bounds.top + gap ? above : Math.min(anchor.bottom + gap, bounds.bottom - height - gap),
  };
}
