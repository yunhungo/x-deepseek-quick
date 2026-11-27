/**
 * @created 2026-11-27
 * @description 将 assistant-ui 官方 Thread 布局接到扩展的工具栏和输入框
 * @author yunhungo
 */
import { AuiIf, ThreadPrimitive } from '@assistant-ui/react';
import type { ReactNode } from 'react';
import { ConversationMessage } from '../ConversationMessage/ConversationMessage';
import { WorkspaceIcon } from '../WorkspaceIcon/WorkspaceIcon';

// Adapted from assistant-ui's Elements Thread (MIT), with extension-specific composer and status slots.
// Copyright (c) 2026 AgentbaseAI Inc. MIT license terms are reproduced in the project LICENSE.
// https://www.assistant-ui.com/elements/thread
export function Thread({ toolbar, composer, children }: { toolbar: ReactNode; composer: ReactNode; children: ReactNode }) {
  return <ThreadPrimitive.Root className='conversation'>
    {toolbar}
    <ThreadPrimitive.Viewport className='conversation-feed'>
      <div className='thread-column'>
        <AuiIf condition={(s) => s.thread.isEmpty}>
          <div className='conversation-empty'><h1>有什么想聊的？</h1></div>
        </AuiIf>
        <div className='conversation-transcript'>
          <ThreadPrimitive.Messages>{({ message }) => <ConversationMessage role={message.role === 'user' ? 'user' : 'assistant'} />}</ThreadPrimitive.Messages>
          {children}
        </div>
        <ThreadPrimitive.ViewportFooter className='composer-shell'>
          <ThreadPrimitive.ScrollToBottom className='scroll-latest icon-control' aria-label='回到最新消息' title='回到最新消息'><WorkspaceIcon name='chevron-down' /></ThreadPrimitive.ScrollToBottom>
          {composer}
        </ThreadPrimitive.ViewportFooter>
      </div>
    </ThreadPrimitive.Viewport>
  </ThreadPrimitive.Root>;
}
