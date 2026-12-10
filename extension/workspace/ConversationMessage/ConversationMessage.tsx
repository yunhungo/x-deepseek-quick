/**
 * @created 2026-11-24
 * @description 呈现聊天消息、折叠思考过程和单次请求详情
 * @author yunhungo
 */
import { ActionBarPrimitive, MessagePartPrimitive, MessagePrimitive, useAuiState } from '@assistant-ui/react';
import { memo } from 'react';
import { ChatAttachment } from '@/extension/workspace/ChatAttachment/ChatAttachment';
import { ChatTime } from '@/extension/workspace/ChatTime/ChatTime';
import { MarkdownContent } from '@/extension/workspace/MarkdownContent/MarkdownContent';
import { MessageReasoning } from '@/extension/workspace/MessageReasoning/MessageReasoning';
import { MessageSearchActivity } from '@/extension/workspace/MessageSearchActivity/MessageSearchActivity';
import { MessageUsagePopover } from '@/extension/workspace/MessageUsagePopover/MessageUsagePopover';
import { WorkspaceIcon } from '@/extension/workspace/WorkspaceIcon/WorkspaceIcon';
import type { MessageMetadata, MessageQuote } from '@/extension/workspace/conversation-history';
import type { ModelPricing } from '@/extension/workspace/pricing';
import { validatedSearchSteps } from '@/extension/workspace/search-activity';
import { MessageCitations } from './MessageCitations';
import { MessageQuoteCard } from './MessageQuoteCard';
import './ConversationMessage.scss';

const outcomes: Record<string, string> = { stopped: '已停止', interrupted: '回答中断', length: '已达输出上限', filtered: '回答被服务商过滤' };
const emptyMetadata: MessageMetadata = {};

type Props = {
  role: 'user' | 'assistant';
  pricing: Record<string, ModelPricing>;
  onOpenSettings: () => void;
  onJumpQuote?: (quote: MessageQuote) => void;
};

export const ConversationMessage = memo(function ConversationMessage({ role, pricing, onOpenSettings, onJumpQuote }: Props) {
  const messageId = useAuiState((s) => s.message.id);
  // The transcript adapter supplies validated custom metadata.
  const quotes = useAuiState((s) => role === 'user' ? s.message.metadata.custom.quotes as MessageMetadata['quotes'] : undefined);
  const createdAt = useAuiState((s) => s.message.metadata.custom.createdAt);
  const searchUnavailable = useAuiState((s) => s.message.metadata.custom.searchUnavailable === true);
  const contextStart = useAuiState((s) => s.message.metadata.custom.contextStart === true);
  const outcome = useAuiState((s) => s.message.metadata.custom.outcome);
  const noSearchSources = useAuiState((s) => s.message.metadata.custom.searchRequested === true &&
    !s.message.content.some((part) => part.type === 'source') &&
    !validatedSearchSteps(s.message.metadata.custom.searchSteps)?.some((step) =>
      Boolean(step.sources?.length || (step.status === 'completed' && step.url))));
  const running = useAuiState((s) => s.message.status?.type === 'running' || (s.message.isLast && s.thread.isRunning));
  // The transcript adapter already validates custom metadata. Read full usage only when the reply finishes.
  const info = useAuiState((s) => role === 'assistant' && s.message.status?.type !== 'running'
    ? s.message.metadata.custom as MessageMetadata : emptyMetadata);
  const copied = useAuiState((s) => s.message.isCopied);
  const hasAnswer = useAuiState((s) => s.message.content.some((part) => part.type === 'text' && Boolean(part.text.trim())));
  const user = role === 'user';

  return <MessagePrimitive.Root className='conversation-message' role='group' aria-label={user ? '你' : '助手'}
    data-role={role} data-message-id={messageId} data-settled={!running || undefined}>
    {user && <div className='chat-files message-files'><MessagePrimitive.Attachments>{() => <ChatAttachment />}</MessagePrimitive.Attachments></div>}
    {quotes && quotes.length > 0 && <div className='message-quotes' role='group' aria-label='引用内容'>
      {quotes.map((quote, index) => <MessageQuoteCard key={index} quote={quote} onJump={onJumpQuote} />)}
    </div>}
    <div className='message-body'>
      {!user && <MessageSearchActivity />}
      <MessagePrimitive.Parts>
      {({ part }) => {
        if (part.type === 'reasoning' && !user) {
          return <MessageReasoning text={part.text} streaming={part.status.type === 'running'} />;
        }
        if (part.type !== 'text') return null;
        if (user) return <p className='user-text'><MessagePartPrimitive.Text /></p>;
        return <MarkdownContent text={part.text} streaming={part.status.type === 'running'} />;
      }}
    </MessagePrimitive.Parts></div>
    {!user && hasAnswer && <MessageCitations />}
    <footer className='message-meta'>
      {typeof createdAt === 'number' && <ChatTime value={createdAt} />}
      {searchUnavailable && <span>当前接口不支持搜索，本条为普通回复</span>}
      {noSearchSources && !running && <span>服务未返回搜索来源</span>}
      {contextStart && <span>上下文从此开始</span>}
      {typeof outcome === 'string' && <span>{outcomes[outcome]}</span>}
      {!user && !running && <ActionBarPrimitive.Root className='message-actions' hideWhenRunning>
        {hasAnswer && <ActionBarPrimitive.Copy className='message-copy icon-control quiet-control'
          aria-label={copied ? '已复制' : '复制回复'} title={copied ? '已复制' : '复制回复'}>
          <WorkspaceIcon name={copied ? 'check' : 'copy'} />
        </ActionBarPrimitive.Copy>}
        <MessageUsagePopover info={info} pricing={pricing} onOpenSettings={onOpenSettings} />
      </ActionBarPrimitive.Root>}
    </footer>
  </MessagePrimitive.Root>;
});
