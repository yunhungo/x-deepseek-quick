/**
 * @created 2026-12-10
 * @description 整理选中的引用文本、草稿列表和模型提示
 * @author yunhungo
 */
import type { MessageQuote } from './conversation-history';

export type ComposerQuote = MessageQuote & { id: string };

export const maxQuoteLength = 4000;
export const maxQuotes = 5;

export function normalizeQuoteText(raw: string): string {
  return raw.replace(/\r\n?/g, '\n').replace(/\n(?:[\t ]*\n){2,}/g, '\n\n').trim()
    .slice(0, maxQuoteLength).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
}

export function formatQuotedPrompt(quotes: readonly MessageQuote[]): string {
  if (!quotes.length) return '';
  const excerpts = quotes.map(({ text }) => normalizeQuoteText(text).split('\n')
    .map((line) => line ? `> ${line}` : '>').join('\n'));
  return `针对以下引用内容回复：\n\n${excerpts.join('\n\n')}`;
}

export function appendQuote(list: ComposerQuote[], candidate: ComposerQuote): ComposerQuote[] {
  if (list.length >= maxQuotes) return list;
  const text = normalizeQuoteText(candidate.text);
  if (!text || list.some((quote) => quote.text === text && (
    !quote.messageId || !candidate.messageId || (
      quote.messageId === candidate.messageId && quote.sourceArea === candidate.sourceArea &&
      quote.prefix === candidate.prefix && quote.suffix === candidate.suffix
    )
  ))) return list;
  return [...list, { ...candidate, text }];
}
