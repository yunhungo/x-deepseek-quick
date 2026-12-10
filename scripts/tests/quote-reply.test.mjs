/**
 * @created 2026-12-10
 * @description 验证选区引用、原文匹配、滚动高亮和按钮定位
 * @author yunhungo
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';
import { sourceAlias } from '../source-alias.mjs';

const server = await createServer({
  configFile: false, resolve: { alias: sourceAlias },
  server: { middlewareMode: true, ws: false, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
after(() => server.close());

const { appendQuote, formatQuotedPrompt, normalizeQuoteText } = await server.ssrLoadModule('/extension/workspace/quote-reply.ts');
const { quoteBarPosition, selectedQuote } = await server.ssrLoadModule('/extension/workspace/SelectionQuoteBar/quote-selection.ts');
const { findQuoteMatch, jumpToQuotedSource, clearQuoteJumpHighlight } = await server.ssrLoadModule('/extension/workspace/quote-jump.ts');

test('quote normalization preserves line breaks and code indentation within the excerpt', () => {
  assert.equal(normalizeQuoteText(' \r\n第一行\r\n \r\n\r\n  const x = 1;\r下一行\n '),
    '第一行\n\n  const x = 1;\n下一行');
  assert.equal(normalizeQuoteText(' \r\n\t \r'), '');
  assert.equal(normalizeQuoteText('汉'.repeat(4001)), '汉'.repeat(4000));
  assert.equal(normalizeQuoteText('x'.repeat(3999) + '🙂尾'), 'x'.repeat(3999));
  assert.equal(normalizeQuoteText('x'.repeat(3998) + '🙂尾'), 'x'.repeat(3998) + '🙂');
  assert.equal(normalizeQuoteText('x'.repeat(3999) + ' 尾'), 'x'.repeat(3999));
});

test('draft quotes suppress normalized duplicates and stop at five', () => {
  const first = { id: 'first', text: ' 一段\r\n文字 ', role: 'assistant', messageId: 'original' };
  const empty = Object.freeze([]);
  const added = appendQuote(empty, first);
  assert.deepEqual(added, [{ ...first, text: '一段\n文字' }]);
  assert.strictEqual(appendQuote(added, { id: 'duplicate', text: '一段\n文字', role: 'user' }), added);
  assert.strictEqual(appendQuote(added, { id: 'blank', text: '\n ' }), added);
  const capped = ['二', '三', '四', '五', '六'].reduce((quotes, text) => appendQuote(quotes, { id: text, text }), added);
  assert.deepEqual(capped.map(({ id }) => id), ['first', '二', '三', '四', '五']);
  assert.strictEqual(appendQuote(capped, { id: 'extra', text: '额外' }), capped);
  assert.equal(first.text, ' 一段\r\n文字 ');
});

test('equal excerpts at different anchored locations survive draft deduplication', () => {
  const first = { id: 'first', text: '重复内容', messageId: 'reply', prefix: '前一段 ', suffix: ' 后一句', sourceArea: 'body' };
  const quotes = appendQuote([], first);
  assert.strictEqual(appendQuote(quotes, { ...first, id: 'same' }), quotes);
  assert.deepEqual(appendQuote(quotes, { ...first, id: 'next', suffix: ' 另一句' }).map(({ id }) => id), ['first', 'next']);
  assert.equal(appendQuote(quotes, { ...first, messageId: 'other' }).length, 2);
  assert.equal(appendQuote(quotes, { ...first, sourceArea: 'reasoning' }).length, 2);
});

test('matching uses normalized offsets, chooses the best partial context, and supports legacy or missing text', () => {
  const rendered = '\n  First same\tpassage before.\n\n Revised second same\n passage \t after.  ';
  const normalized = 'First same passage before. Revised second same passage after.';
  const text = 'same   passage';
  const first = normalized.indexOf('same');
  const last = normalized.lastIndexOf('same');
  assert.deepEqual(findQuoteMatch(rendered, { text, prefix: 'original second\n', suffix: '\tafter!' }), { start: last, end: last + 12 });
  assert.deepEqual(findQuoteMatch(rendered, { text, prefix: 'second ' }), { start: last, end: last + 12 });
  assert.deepEqual(findQuoteMatch(rendered, { text, suffix: ' after.' }), { start: last, end: last + 12 });
  assert.deepEqual(findQuoteMatch(rendered, { text }), { start: first, end: first + 12 });
  assert.deepEqual(findQuoteMatch('aaa saved', { text: 'aa', suffix: ' saved' }), { start: 1, end: 3 });
  assert.equal(findQuoteMatch(rendered, { text: 'missing' }), null);
  assert.equal(findQuoteMatch(rendered, { text: '  \n ' }), null);
});

test('selection captures an exact occurrence and jump opens reasoning, scrolls the feed and clears feedback', (t) => {
  const rect = (top, height) => ({ top, bottom: top + height, width: 140, height });
  class Element {
    dataset = {};
    constructor(tag, className, ...children) {
      Object.assign(this, { tag, className, childNodes: children });
      for (const child of children) child.parentElement = this;
    }
    get ownerDocument() { return document; }
    matches(selectors) {
      return selectors.split(', ').some((selector) => selector === this.tag || selector === `.${this.className}` ||
        (this.tag === 'button' && selector === 'button:not(.message-quote-jump)' && this.className !== 'message-quote-jump') ||
        (this === reply && selector === String.raw`[data-message-id='reply\'one']`));
    }
    closest(selectors) { return this.matches(selectors) ? this : this.parentElement?.closest(selectors) ?? null; }
    contains(node) { return node === this || Boolean(node?.parentElement && this.contains(node.parentElement)); }
    querySelectorAll(selector) {
      return this.childNodes.flatMap((node) => node instanceof Element ? [
        ...(node.matches(selector) ? [node] : []), ...node.querySelectorAll(selector),
      ] : []);
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0]; }
  }
  class Text {
    constructor(data) { this.data = data; this.length = data.length; }
  }
  const element = (tag, name, ...children) => new Element(tag, name, ...children);
  const exactStart = new Text('the exact'), exactEnd = new Text('passage');
  const target = element('p', '', new Text('Second '), element('strong', '', exactStart), element('br', ''),
    element('code', '', exactEnd), new Text(' after.'), element('button', 'copy', new Text('ignored')));
  const details = element('details', 'message-reasoning', element('summary', '', new Text('Thinking')),
    element('p', '', new Text('First the exact passage before.')), target);
  details.open = false;
  const body = element('div', 'message-body', details, element('p', '', new Text('Body the exact passage.')));
  const reply = element('div', 'conversation-message', body);
  reply.dataset = { messageId: 'reply\'one', role: 'assistant' };
  const transcript = element('div', 'conversation-transcript', reply);
  const bar = element('header', 'conversation-bar');
  const footer = element('div', 'composer-shell');
  const feed = element('div', 'conversation-feed', bar, transcript, footer);
  bar.getBoundingClientRect = () => rect(100, 42);
  footer.getBoundingClientRect = () => rect(510, 80);
  feed.getBoundingClientRect = () => rect(100, 490);
  feed.scrollTop = 50;
  const scrolls = [];
  feed.scrollTo = (options) => scrolls.push(options);
  reply.getBoundingClientRect = () => rect(150, 250);
  const highlights = new Map();
  const timers = new Map();
  let timerId = 0;
  let reduceMotion = true;
  const document = {
    defaultView: {
      CSS: { escape: (value) => value.replace('\'', String.raw`\'`), highlights },
      Highlight: class { constructor(range) { this.range = range; } },
      matchMedia: () => ({ matches: reduceMotion }),
      setTimeout(callback, delay) { assert.equal(delay, 1800); timers.set(++timerId, callback); return timerId; },
      clearTimeout: (id) => timers.delete(id),
    },
    createRange: () => ({
      setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
      setEnd(node, offset) { this.endContainer = node; this.endOffset = offset; },
      get commonAncestorContainer() { return this.startContainer === exactStart ? target : this.startContainer; },
      getBoundingClientRect() { assert.equal(details.open, true); return rect(600, 30); },
    }),
  };
  Object.assign(globalThis, { Element, Text });
  t.after(() => { clearQuoteJumpHighlight(); delete globalThis.Element; delete globalThis.Text; });

  const selectionRange = { startContainer: exactStart, startOffset: 0, endContainer: exactEnd, endOffset: 7,
    intersectsNode: (node) => [exactStart, exactEnd].includes(node) };
  const { quote } = selectedQuote({ isCollapsed: false, rangeCount: 1, getRangeAt: () => selectionRange }, transcript);
  assert.deepEqual(quote, { text: 'the exact\npassage', prefix: 'First the exact passage before. Second ', suffix: ' after.',
    sourceArea: 'reasoning', role: 'assistant', messageId: reply.dataset.messageId });
  assert.equal(jumpToQuotedSource(transcript, { ...quote, messageId: 'missing' }), false);
  assert.equal(jumpToQuotedSource(transcript, { text: quote.text }), false);
  const ended = [];
  assert.equal(jumpToQuotedSource(transcript, quote, () => ended.push('first')), true);
  assert.equal(details.open, true);
  const highlight = highlights.get('dsquick-quote-jump');
  assert.equal(highlight.range.startContainer, exactStart);
  assert.equal(highlight.range.startOffset, 0);
  assert.equal(highlight.range.endContainer, exactEnd);
  assert.equal(highlight.range.endOffset, 7);
  assert.equal(target.dataset.quoteTarget, 'true');
  assert.deepEqual(scrolls, [{ top: 339, behavior: 'auto' }]);

  reduceMotion = false;
  assert.equal(jumpToQuotedSource(transcript, { text: 'the exact passage', messageId: quote.messageId }, () => ended.push('second')), true);
  assert.equal(scrolls.at(-1).behavior, 'smooth');
  assert.equal(target.dataset.quoteTarget, undefined);
  assert.equal(highlights.get('dsquick-quote-jump').range.startContainer.data, 'Body the exact passage.');
  assert.deepEqual([...timers.keys()], [2]);
  timers.get(2)();
  assert.equal(timers.size, 0);
  assert.deepEqual(ended, ['second']);
  assert.equal(highlights.size, 0);
  assert.equal(reply.dataset.quoteTarget, undefined);

  delete document.defaultView.CSS.highlights;
  assert.equal(jumpToQuotedSource(transcript, { ...quote, text: 'edited away' }), true);
  assert.equal(reply.dataset.quoteTarget, 'true');
  clearQuoteJumpHighlight();
  assert.equal(reply.dataset.quoteTarget, undefined);
  assert.equal(timers.size, 0);
});

test('the model prompt separates excerpts and quotes every selected line', () => {
  assert.equal(formatQuotedPrompt([]), '');
  assert.equal(formatQuotedPrompt([
    { text: ' 甲\r\n\r\n  return 42; ', role: 'assistant', messageId: 'local-id' },
    { text: '乙\n> 原文', role: 'user' },
  ]), '针对以下引用内容回复：\n\n> 甲\n>\n>   return 42;\n\n> 乙\n> > 原文');
});

test('positioning centers, clamps and flips within the visible feed and hides clipped selections', () => {
  const bounds = { left: 20, top: 42, right: 340, bottom: 400 };
  const rect = (left, top, width = 40, height = 20) => ({ left, top, width, height, right: left + width, bottom: top + height });
  const position = (anchor, fallback = []) => quoteBarPosition({ getBoundingClientRect: () => anchor,
    getClientRects: () => fallback }, bounds, 80, 32);
  assert.deepEqual(position(rect(120, 120)), { left: 100, top: 80 });
  assert.deepEqual(position(rect(21, 45)), { left: 28, top: 73 });
  assert.deepEqual(position(rect(320, 100)), { left: 252, top: 60 });
  assert.deepEqual(position(rect(0, 0, 0, 0), [rect(0, 0, 0, 0), rect(120, 120)]), { left: 100, top: 80 });
  assert.equal(position(rect(120, 10)), undefined);
  assert.equal(position(rect(120, 400)), undefined);
});
