/**
 * @created 2026-12-07
 * @description 可折叠地展示助手正在生成或已经保存的思考过程
 * @author yunhungo
 */
import { memo, useState } from 'react';
import { MarkdownContent } from '@/extension/workspace/MarkdownContent/MarkdownContent';
import { WorkspaceIcon } from '@/extension/workspace/WorkspaceIcon/WorkspaceIcon';
import './MessageReasoning.scss';

export const MessageReasoning = memo(function MessageReasoning({ text, streaming }: { text: string; streaming: boolean }) {
  const [expanded, setExpanded] = useState<boolean>();
  const open = expanded ?? streaming;
  return <details className='message-reasoning' open={open} onToggle={(event) => {
    const actual = event.currentTarget.open;
    if (actual !== open) setExpanded(actual);
  }}>
    <summary>
      <WorkspaceIcon name='thinking' />
      <span>思考过程</span>
      {streaming && <span className='reasoning-status' role='status'>思考中…</span>}
      <WorkspaceIcon name='chevron-down' />
    </summary>
    <div className='reasoning-body'><MarkdownContent text={text} streaming={streaming} /></div>
  </details>;
});
