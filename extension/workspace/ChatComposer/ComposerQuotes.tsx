/**
 * @created 2026-12-10
 * @description 显示可移除的草稿引用
 * @author yunhungo
 */
import { WorkspaceIcon } from '@/extension/workspace/WorkspaceIcon/WorkspaceIcon';
import type { MessageQuote } from '@/extension/workspace/conversation-history';
import type { ComposerQuote } from '@/extension/workspace/quote-reply';
import './ComposerQuotes.scss';

type Props = {
  quotes: readonly ComposerQuote[];
  onRemove: (id: string) => void;
  onJump?: (quote: MessageQuote) => void;
};

export function ComposerQuotes({ quotes, onRemove, onJump }: Props) {
  return <ul className='composer-quotes' aria-label='待发送的引用'>
    {quotes.map((quote) => {
      const content = <>
        <WorkspaceIcon name='quote' />
        <span className='composer-quote-text' title={quote.text}>{quote.text}</span>
      </>;
      return <li className='composer-quote' key={quote.id}>
        {onJump && quote.messageId ? <button type='button' className='composer-quote-jump' title='跳转到原文'
          onClick={() => onJump(quote)}>{content}<WorkspaceIcon name='arrow-up' /></button> : <div className='composer-quote-content'>{content}</div>}
        <button type='button' className='composer-quote-remove icon-control quiet-control'
          aria-label='移除引用' title='移除引用' onClick={() => onRemove(quote.id)}>×</button>
      </li>;
    })}
  </ul>;
}
