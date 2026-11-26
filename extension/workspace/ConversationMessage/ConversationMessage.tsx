/**
 * @created 2026-11-24
 * @description 使用 assistant-ui 消息组件平铺显示对话和 Markdown
 * @author yunhungo
 */
import { MessagePartPrimitive, MessagePrimitive } from '@assistant-ui/react';
import { MarkdownTextPrimitive } from '@assistant-ui/react-markdown';
import './ConversationMessage.scss';

export function ConversationMessage({ role }: { role: 'user' | 'assistant' }) {
  return (
    <MessagePrimitive.Root className='conversation-message' role='group' aria-label={role === 'user' ? '你' : '助手'} data-role={role}>
      <MessagePrimitive.Parts>
        {({ part }) => part.type === 'text' && (role === 'assistant'
          ? <MarkdownTextPrimitive skipHtml disallowedElements={['img']}
              urlTransform={(url) => /^https?:\/\//i.test(url) ? url : ''} />
          : <p className='user-text'><MessagePartPrimitive.Text /></p>)}
      </MessagePrimitive.Parts>
    </MessagePrimitive.Root>
  );
}
