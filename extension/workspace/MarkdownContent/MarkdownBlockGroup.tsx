/**
 * @created 2026-12-07
 * @description 隔离已冻结分组并保持尾块冻结前后的组件身份
 * @author yunhungo
 */
import { memo } from 'react';
import { MarkdownBlock } from './MarkdownBlock';

type Props = { blocks: readonly string[]; active: string };

export const MarkdownBlockGroup = memo(function MarkdownBlockGroup({ blocks, active }: Props) {
  const rendered = blocks.map((source, index) => <MarkdownBlock key={index} source={source} settled />);
  if (active) rendered.push(<MarkdownBlock key={blocks.length} source={active} settled={false} />);
  return rendered;
}, (previous, next) => previous.active === next.active &&
  (previous.blocks === next.blocks || (previous.blocks.length === next.blocks.length &&
    previous.blocks.every((source, index) => source === next.blocks[index]))));
