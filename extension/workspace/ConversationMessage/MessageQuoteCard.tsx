/**
 * @created 2026-12-10
 * @description 展示与展开已发送消息中的引用摘录
 * @author yunhungo
 */
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useAuiState } from '@assistant-ui/react';
import type { MessageQuote } from '@/extension/workspace/conversation-history';
import { WorkspaceIcon } from '@/extension/workspace/WorkspaceIcon/WorkspaceIcon';

type Props = { quote: MessageQuote; onJump?: (quote: MessageQuote) => void };

export function MessageQuoteCard({ quote, onJump }: Props) {
  const { text, messageId } = quote;
  const sourceExists = useAuiState(({ thread }) => !!messageId && thread.messages.some(({ id }) => id === messageId));
  const canJump = Boolean(onJump && sourceExists);
  const id = useId();
  const excerpt = useRef<HTMLSpanElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const long = text.length > 140 || text.split('\n', 4).length > 3;

  useLayoutEffect(() => {
    const element = excerpt.current;
    if (!element || expanded || long) return;
    const measure = () => setOverflowing(element.scrollHeight > element.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [expanded, long, text, canJump]);

  const content = <>
    <WorkspaceIcon name='quote' />
    <span className='message-quote-text' id={id} ref={excerpt}>{text}</span>
  </>;
  return <blockquote className='message-quote' data-expanded={expanded} data-jumpable={canJump || undefined}>
    {canJump ? <button type='button' className='message-quote-jump' title='跳转到原文' onClick={(event) => {
      const selection = event.currentTarget.ownerDocument.getSelection();
      if (event.detail && selection && !selection.isCollapsed && excerpt.current?.contains(selection.anchorNode)) return;
      onJump?.(quote);
    }}>{content}<WorkspaceIcon name='arrow-up' /></button> : <div className='message-quote-content'>{content}</div>}
    {(long || overflowing || expanded) && <button type='button' className='message-quote-toggle icon-control quiet-control'
      aria-controls={id} aria-expanded={expanded} aria-label={expanded ? '收起引用' : '展开引用'}
      title={expanded ? '收起引用' : '展开引用'} onClick={() => setExpanded(!expanded)}>
      <WorkspaceIcon name='chevron-down' />
    </button>}
  </blockquote>;
}
