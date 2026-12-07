/**
 * @created 2026-12-07
 * @description 将双缓冲文本分块渲染并保持已完成内容稳定
 * @author yunhungo
 */
import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import { MarkdownBlockGroup } from './MarkdownBlockGroup';
import { advanceMarkdownBlocks, createIncrementalMarkdownSplitter } from './markdown-blocks';
import { useDoubleBufferedText } from './useDoubleBufferedText';
import './MarkdownContent.scss';

const blockGroupSize = 32;

export const MarkdownContent = memo(function MarkdownContent({ text, streaming }: { text: string; streaming: boolean }) {
  const buffered = useDoubleBufferedText(text, streaming);
  const committed = useRef<ReturnType<typeof createIncrementalMarkdownSplitter> | null>(null);
  const blocks = useMemo(() => advanceMarkdownBlocks(
    committed.current ?? createIncrementalMarkdownSplitter(), buffered, streaming,
  ), [buffered, streaming]);
  useLayoutEffect(() => { committed.current = blocks; }, [blocks]);
  const groups = useMemo(() => {
    const result: string[][] = [];
    for (let start = 0; start <= blocks.settled.length; start += blockGroupSize) {
      result.push(blocks.settled.slice(start, start + blockGroupSize));
    }
    return result;
  }, [blocks.settled]);

  return <div className='markdown-content'>
    {groups.map((settled, index) =>
      <MarkdownBlockGroup key={index} blocks={settled} active={index === groups.length - 1 ? blocks.active : ''} />)}
  </div>;
});
