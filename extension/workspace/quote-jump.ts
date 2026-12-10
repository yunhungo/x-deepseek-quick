/**
 * @created 2026-12-10
 * @description 匹配引用原文并在会话内滚动和短暂高亮对应选区
 * @author yunhungo
 */
import type { MessageQuote } from './conversation-history';
import { normalizeAnchorText, quoteBlockSelector, quoteSourceSelectors, readQuoteSource } from './quote-anchor';

type Match = { start: number; end: number };
const highlightName = 'dsquick-quote-jump';
let clearActiveHighlight: (() => void) | undefined;

function bestQuoteMatch(fullText: string, quote: MessageQuote) {
  const text = normalizeAnchorText(fullText).trim();
  const exact = normalizeAnchorText(quote.text).trim();
  if (!exact) return;
  const prefix = normalizeAnchorText(quote.prefix ?? '');
  const suffix = normalizeAnchorText(quote.suffix ?? '');
  let best: { match: Match; score: number } | undefined;
  for (let start = text.indexOf(exact); start !== -1; start = text.indexOf(exact, start + 1)) {
    const end = start + exact.length;
    let before = 0;
    let after = 0;
    while (before < prefix.length && prefix.at(-1 - before) === text[start - 1 - before]) before++;
    while (after < suffix.length && suffix[after] === text[end + after]) after++;
    const score = before + after;
    if (!best || score > best.score) best = { match: { start, end }, score };
    if (score === prefix.length + suffix.length) break;
  }
  return best;
}

export function findQuoteMatch(fullText: string, quote: MessageQuote): Match | null {
  return bestQuoteMatch(fullText, quote)?.match ?? null;
}

export function clearQuoteJumpHighlight() {
  clearActiveHighlight?.();
  clearActiveHighlight = undefined;
}

function quotedRange(message: HTMLElement, quote: MessageQuote) {
  const areas = quote.sourceArea ? [quote.sourceArea] : ['body', 'reasoning', 'quote'] as const;
  let best: { source: ReturnType<typeof readQuoteSource>; match: Match; score: number } | undefined;
  for (const area of areas) {
    for (const container of message.querySelectorAll(quoteSourceSelectors[area])) {
      const source = readQuoteSource(container);
      const found = bestQuoteMatch(source.text, quote);
      if (found && (!best || found.score > best.score)) best = { source, ...found };
    }
  }
  return best?.source.toRange(best.match.start, best.match.end);
}

export function jumpToQuotedSource(transcript: HTMLElement, quote: MessageQuote, onHighlightEnd?: () => void): boolean {
  const view = transcript.ownerDocument.defaultView;
  const feed = transcript.closest<HTMLElement>('.conversation-feed');
  if (!view || !feed || !quote.messageId) return false;
  const message = transcript.querySelector<HTMLElement>(`[data-message-id='${view.CSS.escape(quote.messageId)}']`);
  if (!message) return false;

  clearQuoteJumpHighlight();
  const range = quotedRange(message, quote);
  const origin = range?.startContainer.parentElement;
  let details = origin?.closest<HTMLDetailsElement>('details') ??
    (quote.sourceArea === 'reasoning' ? message.querySelector<HTMLDetailsElement>('details.message-reasoning, .message-reasoning details') : null);
  while (details && message.contains(details)) {
    details.open = true;
    details = details.parentElement?.closest<HTMLDetailsElement>('details') ?? null;
  }

  const block = range?.commonAncestorContainer;
  const element = block instanceof Element ? block : block?.parentElement;
  const target = element?.closest<HTMLElement>(`${quoteBlockSelector}, .message-quote-text, .message-body`) ?? message;
  target.dataset.quoteTarget = 'true';
  const registry = view.CSS.highlights;
  if (range && registry && typeof view.Highlight === 'function') registry.set(highlightName, new view.Highlight(range));

  const feedRect = feed.getBoundingClientRect();
  const bar = feed.querySelector('.conversation-bar')?.getBoundingClientRect();
  const footer = feed.querySelector('.composer-shell')?.getBoundingClientRect();
  const top = Math.max(feedRect.top, bar?.bottom ?? feedRect.top);
  const bottom = Math.min(feedRect.bottom, footer?.top ?? feedRect.bottom);
  const height = Math.max(0, bottom - top);
  const rect = range?.getBoundingClientRect();
  const passage = rect && (rect.width || rect.height) ? rect : target.getBoundingClientRect();
  feed.scrollTo({
    top: feed.scrollTop + passage.top + Math.min(passage.height, height) / 2 - (top + height / 2),
    behavior: view.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
  });

  const timer = view.setTimeout(() => {
    clearQuoteJumpHighlight();
    onHighlightEnd?.();
  }, 1800);
  clearActiveHighlight = () => {
    view.clearTimeout(timer);
    registry?.delete(highlightName);
    delete target.dataset.quoteTarget;
  };
  return true;
}
