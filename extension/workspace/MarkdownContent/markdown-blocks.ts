/**
 * @created 2026-12-07
 * @description 增量扫描 GFM 消息并保留已完成块的源码边界
 * @author yunhungo
 */
import type { Nodes, RootContent } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

const parser = unified().use(remarkParse).use(remarkGfm).freeze();
const lineBreak = /\r\n?|\n/g;
const fenceOpening = /^ {0,3}(`{3,}|~{3,})/;
const fenceClosing = /^ {0,3}(`{3,}|~{3,})[\t ]*$/;
const referenceMarker = /(?:^|[\t >])\[(?:\\.|[^\[\]\\])+\]:|^[^\[]*\]:/;
const largeTailLength = 8_192;

type MarkdownBlocks = { settled: string[]; active: string };
type SplitterState = MarkdownBlocks & {
  prefix: string;
  settledEnd: number;
  scannedEnd: number;
  completeEnd: number;
  nextTailCheck: number;
  referenceMarkerEnd: number;
  hasRefDef: boolean;
  openFence?: string;
  streaming: boolean;
};

export function createIncrementalMarkdownSplitter(): SplitterState {
  return {
    prefix: '', settled: [], active: '', settledEnd: 0, scannedEnd: 0, completeEnd: 0,
    nextTailCheck: 0, referenceMarkerEnd: 0, hasRefDef: false, streaming: true,
  };
}

function beginningOfLine(source: string, offset: number) {
  let start = offset;
  while (start > 0 && source[start - 1] !== '\n' && source[start - 1] !== '\r') start--;
  return start;
}

function closesFence(fence: string | undefined, closing: string | undefined) {
  return Boolean(fence && closing && closing[0] === fence[0] && closing.length >= fence.length);
}

export function hasClosingFence(source: string) {
  const fence = fenceOpening.exec(source)?.[1];
  const lastStart = beginningOfLine(source, source.length);
  // Nested code positions start at the opener; the closing line still includes any quote markers.
  const closing = /^[\t >]*(`{3,}|~{3,})[\t ]*$/.exec(source.slice(lastStart))?.[1];
  return lastStart > 0 && closesFence(fence, closing);
}

function scanCompleteLines(previous: SplitterState, text: string) {
  let { completeEnd, referenceMarkerEnd, openFence } = previous;
  lineBreak.lastIndex = previous.scannedEnd;
  for (let match = lineBreak.exec(text); match; match = lineBreak.exec(text)) {
    const end = lineBreak.lastIndex;
    // A trailing CR can still grow into CRLF.
    if (end === text.length && match[0] === '\r') break;
    const line = text.slice(completeEnd, match.index);
    if (openFence) {
      if (closesFence(openFence, fenceClosing.exec(line)?.[1])) openFence = undefined;
    } else if (referenceMarker.test(line)) {
      referenceMarkerEnd = end;
    }
    completeEnd = end;
  }
  const scannedEnd = text.endsWith('\r') ? text.length - 1 : text.length;
  return { completeEnd, scannedEnd, referenceMarkerEnd, openFence };
}

function containsDefinition(node: Nodes): boolean {
  return node.type === 'definition' || node.type === 'footnoteDefinition' ||
    ('children' in node && node.children.some(containsDefinition));
}

function documentContextStart(source: string, nodes: RootContent[]) {
  // Keep earlier potential references together with definitions that can still arrive later.
  const bracket = source.indexOf('[');
  const first = nodes.findIndex((node) => {
    const end = node.position?.end.offset;
    return end !== undefined && end > bracket;
  });
  return first < 0 ? nodes.length - 1 : first;
}

function collectBlocks(source: string, nodes: RootContent[], through: number) {
  const blocks: string[] = [];
  let offset = 0;
  for (let index = 1; index <= through; index++) {
    const start = nodes[index].position?.start.offset;
    if (start === undefined) continue;
    const boundary = beginningOfLine(source, start);
    if (boundary <= offset) continue;
    blocks.push(source.slice(offset, boundary));
    offset = boundary;
  }
  return { blocks, offset };
}

export function advanceMarkdownBlocks(previous: SplitterState, text: string, streaming: boolean): SplitterState {
  if (previous.prefix === text && previous.streaming === streaming) return previous;
  if (!previous.streaming || !text.startsWith(previous.prefix)) previous = createIncrementalMarkdownSplitter();
  if (!text) return { ...previous, streaming };

  const scan = streaming ? scanCompleteLines(previous, text) : {
    completeEnd: text.length, scannedEnd: text.length, referenceMarkerEnd: text.length, openFence: undefined,
  };
  const next = { ...previous, ...scan, prefix: text, streaming, active: text.slice(previous.settledEnd) };
  if (next.hasRefDef) return finishBlocks(next);
  if (streaming && (scan.completeEnd === previous.completeEnd || scan.openFence)) return next;
  // Check a single growing container at increasing sizes. A closing fence or a possible definition
  // gets checked immediately because it can change how earlier content is rendered.
  if (streaming && scan.completeEnd < previous.nextTailCheck &&
    scan.referenceMarkerEnd === previous.referenceMarkerEnd && !previous.openFence) return next;

  const source = text.slice(previous.settledEnd, scan.completeEnd);
  const nodes = parser.parse(source).children;
  if (nodes.some(containsDefinition)) {
    const whole = text.slice(0, scan.completeEnd);
    const all = previous.settledEnd ? parser.parse(whole).children : nodes;
    const { blocks, offset } = collectBlocks(whole, all, documentContextStart(whole, all));
    return finishBlocks({ ...next, settled: blocks, settledEnd: offset, active: text.slice(offset), hasRefDef: true });
  }

  const { blocks, offset } = collectBlocks(source, nodes, nodes.length - 1);
  const settledEnd = previous.settledEnd + offset;
  const tailLength = scan.completeEnd - settledEnd;
  next.nextTailCheck = scan.completeEnd + (tailLength >= largeTailLength ? Math.ceil(tailLength / 2) : 0);
  const last = nodes.at(-1);
  if (streaming && last?.type === 'code') {
    const start = last.position?.start.offset;
    const end = last.position?.end.offset;
    if (start !== undefined && end !== undefined) {
      const opening = beginningOfLine(source, start);
      const closing = beginningOfLine(source, end);
      const fence = fenceOpening.exec(source.slice(opening, end))?.[1];
      if (closing <= opening || !closesFence(fence, fenceClosing.exec(source.slice(closing, end))?.[1])) {
        next.openFence = fence;
      }
    }
  }
  return finishBlocks({ ...next, settled: blocks.length ? previous.settled.concat(blocks) : previous.settled,
    settledEnd, active: text.slice(settledEnd) });
}

function finishBlocks(state: SplitterState): SplitterState {
  if (state.streaming || !state.active) return state;
  return { ...state, settled: [...state.settled, state.active], settledEnd: state.prefix.length, active: '' };
}

export function splitMarkdownBlocks(text: string, streaming: boolean): MarkdownBlocks {
  const { settled, active } = advanceMarkdownBlocks(createIncrementalMarkdownSplitter(), text, streaming);
  return { settled, active };
}
