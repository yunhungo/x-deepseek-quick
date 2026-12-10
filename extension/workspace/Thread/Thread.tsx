/**
 * @created 2026-11-27
 * @description 将 assistant-ui 官方 Thread 布局接到扩展的工具栏和输入框
 * @author yunhungo
 */
import { AuiIf, ThreadPrimitive } from '@assistant-ui/react';
import { useCallback } from 'react';
import type { ReactNode, RefObject } from 'react';
import type { ModelPricing } from '@/extension/workspace/pricing';
import { ConversationMessage } from '@/extension/workspace/ConversationMessage/ConversationMessage';
import { SelectionQuoteBar } from '@/extension/workspace/SelectionQuoteBar/SelectionQuoteBar';
import { WorkspaceIcon } from '@/extension/workspace/WorkspaceIcon/WorkspaceIcon';
import type { MessageQuote } from '@/extension/workspace/conversation-history';

// Adapted from assistant-ui's Elements Thread (MIT), with extension-specific composer and status slots.
// Copyright (c) 2026 AgentbaseAI Inc. MIT license terms are reproduced in the project LICENSE.
// https://www.assistant-ui.com/elements/thread
type Props = {
  toolbar: ReactNode;
  composer: ReactNode;
  children: ReactNode;
  pricing: Record<string, ModelPricing>;
  onOpenSettings: () => void;
  onQuote: (quote: MessageQuote) => void;
  onJumpQuote: (quote: MessageQuote) => void;
  transcriptRef: RefObject<HTMLDivElement | null>;
  quoteJumpActive: boolean;
  quoteDisabled: boolean;
};

export function Thread({ toolbar, composer, children, pricing, onOpenSettings, onQuote, onJumpQuote, transcriptRef,
  quoteJumpActive, quoteDisabled }: Props) {
  const renderMessage = useCallback(({ message }: { message: { role: string } }) =>
    <ConversationMessage role={message.role === 'user' ? 'user' : 'assistant'} pricing={pricing}
      onOpenSettings={onOpenSettings} onJumpQuote={onJumpQuote} />,
  [pricing, onOpenSettings, onJumpQuote]);
  return <ThreadPrimitive.Root className='conversation'>
    <ThreadPrimitive.Viewport className='conversation-feed' autoScroll={!quoteJumpActive}>
      {toolbar}
      <div className='thread-column'>
        <AuiIf condition={(s) => s.thread.isEmpty}>
          <div className='conversation-empty'><h1>有什么想聊的？</h1></div>
        </AuiIf>
        <div className='conversation-transcript' ref={transcriptRef} tabIndex={-1}>
          <ThreadPrimitive.Messages>{renderMessage}</ThreadPrimitive.Messages>
          {children}
        </div>
        <ThreadPrimitive.ViewportFooter className='composer-shell'>
          <ThreadPrimitive.ScrollToBottom className='scroll-latest icon-control' aria-label='回到最新消息' title='回到最新消息'><WorkspaceIcon name='chevron-down' /></ThreadPrimitive.ScrollToBottom>
          {composer}
        </ThreadPrimitive.ViewportFooter>
      </div>
    </ThreadPrimitive.Viewport>
    {!quoteDisabled && <SelectionQuoteBar transcriptRef={transcriptRef} onQuote={onQuote} />}
  </ThreadPrimitive.Root>;
}
