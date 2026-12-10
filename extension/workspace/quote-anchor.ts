/**
 * @created 2026-12-10
 * @description 在引用选区、规范化文本和原文 DOM 节点之间映射位置
 * @author yunhungo
 */
import type { MessageQuote } from './conversation-history';

export const quoteSourceSelectors = {
  body: '.message-body',
  reasoning: '.message-reasoning',
  quote: '.message-quote-text',
} satisfies Record<NonNullable<MessageQuote['sourceArea']>, string>;

export const excludedQuoteContent = 'button:not(.message-quote-jump), summary, .message-meta, .message-search-activity, .markdown-code-header, svg, [hidden]';
export const quoteBlockSelector = 'p, li, pre, td, th, h1, h2, h3, h4, h5, h6, blockquote';
const blockBoundary = `${quoteBlockSelector}, div, ol, ul, table, tr, hr, details`;

export function normalizeAnchorText(text: string) {
  return text.replace(/\s+/g, ' ');
}

export function quoteSourceFor(element: Element) {
  for (const sourceArea of ['quote', 'reasoning', 'body'] as const) {
    const container = element.closest(quoteSourceSelectors[sourceArea]);
    if (container) return { sourceArea, container };
  }
}

export function readQuoteSource(container: Element) {
  const pieces: string[] = [];
  const nodes: { node: Text; offset: number }[] = [];
  let length = 0;

  function add(text: string) {
    pieces.push(text);
    length += text.length;
  }

  function visit(node: Node) {
    if (node instanceof Text) {
      if (node.length) {
        nodes.push({ node, offset: length });
        add(node.data);
      }
    } else if (node instanceof Element && !node.matches(`${excludedQuoteContent}, ${quoteSourceSelectors.reasoning}`)) {
      if (node.matches('br')) { add('\n'); return; }
      const block = node.matches(blockBoundary);
      if (block) add('\n');
      node.childNodes.forEach(visit);
      if (block) add('\n');
    }
  }

  container.childNodes.forEach(visit);
  const text = pieces.join('');

  return {
    text,
    selectionOffsets(range: Range) {
      let start: number | undefined;
      let end = 0;
      for (const { node, offset } of nodes) {
        if (!range.intersectsNode(node)) continue;
        const from = range.startContainer === node ? range.startOffset : 0;
        const to = range.endContainer === node ? range.endOffset : node.length;
        if (from === to) continue;
        start ??= offset + from;
        end = offset + to;
      }
      return start === undefined ? undefined : { start, end };
    },
    toRange(start: number, end: number) {
      // Match offsets use collapsed whitespace. Both endpoints of a match are non-whitespace.
      function domPoint(index: number) {
        let offset = 0;
        for (const word of text.matchAll(/\S+/g)) {
          if (index < offset + word[0].length) {
            const raw = word.index + index - offset;
            const span = nodes.find(({ node, offset }) => offset <= raw && raw < offset + node.length);
            return span && { node: span.node, offset: raw - span.offset };
          }
          offset += word[0].length + 1;
        }
      }
      const first = domPoint(start);
      const last = domPoint(end - 1);
      if (!first || !last) return;
      const range = container.ownerDocument.createRange();
      range.setStart(first.node, first.offset);
      range.setEnd(last.node, last.offset + 1);
      return range;
    },
  };
}
