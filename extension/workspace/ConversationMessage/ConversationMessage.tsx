/**
 * @created 2026-11-24
 * @description 使用 assistant-ui 的消息、附件和复制操作呈现带时间的聊天记录
 * @author yunhungo
 */
import { ActionBarPrimitive, MessagePartPrimitive, MessagePrimitive, useAuiState } from '@assistant-ui/react';
import { MarkdownTextPrimitive } from '@assistant-ui/react-markdown';
import { ChatAttachment } from '../ChatAttachment/ChatAttachment';
import { ChatTime } from '../ChatTime/ChatTime';
import { WorkspaceIcon } from '../WorkspaceIcon/WorkspaceIcon';
import './ConversationMessage.scss';

const outcomes: Record<string, string> = { stopped: '已停止', interrupted: '回答中断', length: '已达输出上限', filtered: '回答被服务商过滤' };

export function ConversationMessage({ role }: { role: 'user' | 'assistant' }) {
  const info = useAuiState((s) => s.message.metadata.custom);
  const hasSources = useAuiState((s) => s.message.content.some((part) => part.type === 'source'));
  const running = useAuiState((s) => s.message.status?.type === 'running' || (s.thread.isRunning && s.message.isLast));
  const copied = useAuiState((s) => s.message.isCopied);
  const user = role === 'user';
  return <MessagePrimitive.Root className='conversation-message' role='group' aria-label={user ? '你' : '助手'} data-role={role}>
    {user && <div className='chat-files message-files'><MessagePrimitive.Attachments>{() => <ChatAttachment />}</MessagePrimitive.Attachments></div>}
    <div className='message-body'><MessagePrimitive.Parts>
      {({ part }) => {
        if (part.type === 'source' && part.sourceType === 'url' && /^https?:\/\//i.test(part.url)) {
          return <a className='message-citation' href={part.url} target='_blank' rel='noopener noreferrer'>
            {part.title?.trim() || new URL(part.url).hostname}
          </a>;
        }
        if (part.type !== 'text') return null;
        if (user) return <p className='user-text'><MessagePartPrimitive.Text /></p>;
        return <MarkdownTextPrimitive skipHtml disallowedElements={['img']}
          components={{ a: ({ href, children }) => <a href={href} target='_blank' rel='noopener noreferrer'>{children}</a> }}
          urlTransform={(url) => /^https?:\/\//i.test(url) ? url : ''} />;
      }}
    </MessagePrimitive.Parts></div>
    <footer className='message-meta'>
      {typeof info.createdAt === 'number' && <ChatTime value={info.createdAt} />}
      {info.searchUnavailable === true && <span>当前接口不支持搜索，本条为普通回复</span>}
      {info.searchRequested === true && !hasSources && !running && <span>服务未返回搜索来源</span>}
      {info.contextStart === true && <span>上下文从此开始</span>}
      {typeof info.outcome === 'string' && <span>{outcomes[info.outcome]}</span>}
      {!user && <ActionBarPrimitive.Root hideWhenRunning><ActionBarPrimitive.Copy className='message-copy icon-control quiet-control'
        aria-label={copied ? '已复制' : '复制回复'} title={copied ? '已复制' : '复制回复'}>
        <WorkspaceIcon name={copied ? 'check' : 'copy'} />
      </ActionBarPrimitive.Copy></ActionBarPrimitive.Root>}
    </footer>
  </MessagePrimitive.Root>;
}
