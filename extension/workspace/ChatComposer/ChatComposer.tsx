/**
 * @created 2026-11-24
 * @description 复用 assistant-ui 输入框、发送和停止按钮并显示模型控件
 * @author yunhungo
 */
import { ComposerPrimitive, useAui, useAuiEvent, useAuiState } from '@assistant-ui/react';
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Ref } from 'react';
import type { Draft } from '@/extension/workspace/Workspace/Workspace';
import type { Connection, ServiceTier, ThinkingLevel } from '@/extension/workspace/config';
import type { DiscoveredModel } from '@/extension/model-catalog.js';
import { ModelMenu } from '@/extension/workspace/ModelMenu/ModelMenu';
import { WorkspaceIcon } from '@/extension/workspace/WorkspaceIcon/WorkspaceIcon';
import { ChatAttachment } from '@/extension/workspace/ChatAttachment/ChatAttachment';
import { ThinkingControl } from '@/extension/workspace/ThinkingControl/ThinkingControl';
import { SessionUsagePopover } from '@/extension/workspace/SessionUsagePopover/SessionUsagePopover';
import type { SessionUsage } from '@/extension/workspace/session-usage';
import { StreamSpeedPopover } from '@/extension/workspace/StreamSpeedPopover/StreamSpeedPopover';
import type { StreamSpeed } from '@/extension/workspace/stream-speed';
import type { ComposerQuote } from '@/extension/workspace/quote-reply';
import type { MessageQuote } from '@/extension/workspace/conversation-history';
import { ComposerQuotes } from './ComposerQuotes';
import './ChatComposer.scss';

type Props = {
  profileId: string;
  connection: Connection;
  preferred: Connection;
  catalog: DiscoveredModel[];
  levels: ThinkingLevel[];
  effort: ThinkingLevel;
  canSearch: boolean;
  webSearch: boolean;
  onSearchChange: (enabled: boolean) => void;
  canAccelerate: boolean;
  serviceTier: ServiceTier;
  connected: boolean;
  locked: boolean;
  running: boolean;
  sessionUsage: SessionUsage;
  speed: StreamSpeed;
  initialDraft?: Draft;
  quotes: ComposerQuote[];
  onRemoveQuote: (id: string) => void;
  onJumpQuote?: (quote: MessageQuote) => void;
  inputRef: Ref<HTMLTextAreaElement>;
  toolbarActions: Element | null;
  onDraftChange: (draft: Draft) => void;
  onSettings: () => void;
  onModelChange: (connection: Connection) => void;
  onEffortChange: (effort: ThinkingLevel) => void;
  onServiceTierChange: (tier: ServiceTier) => void;
};

export const ChatComposer = memo(function ChatComposer({ profileId, connection, preferred, catalog, levels, effort, connected, locked, running, initialDraft, onDraftChange, toolbarActions,
  canSearch, webSearch, onSearchChange, onSettings, onModelChange, onEffortChange, canAccelerate, serviceTier, onServiceTierChange,
  sessionUsage, speed, quotes, onRemoveQuote, onJumpQuote, inputRef }: Props) {
  const aui = useAui();
  const text = useAuiState((state) => state.composer.text);
  const attachments = useAuiState((state) => state.composer.attachments);
  const [attachmentError, setAttachmentError] = useState('');
  useAuiEvent('composer.attachmentAddError', ({ reason, message }) => {
    setAttachmentError(reason === 'not-accepted' ? '此聊天支持文本文件和常见图片。' : reason === 'adapter-error' && message.startsWith('文件过大') ? message : '无法读取这个附件，请重新选择。');
  });
  useEffect(() => {
    if (!attachmentError) return;
    const timeout = setTimeout(() => setAttachmentError(''), 5000);
    return () => clearTimeout(timeout);
  }, [attachmentError]);
  const draftToRestore = useRef(initialDraft);
  useLayoutEffect(() => {
    const saved = draftToRestore.current;
    draftToRestore.current = undefined;
    if (!saved) return;
    const composer = aui.composer();
    if (saved.text) composer.setText(saved.text);
    for (const file of saved.files) void composer.addAttachment(file).catch(() => {});
  }, [aui]);
  useEffect(() => onDraftChange({ text, files: attachments.flatMap((item) => item.file ? [item.file] : []), quotes }),
    [text, attachments, quotes, onDraftChange]);
  useLayoutEffect(() => {
    if (!toolbarActions) return;
    async function attach(file: { type: string; data?: string; text?: string; name: string }) {
      const blob = file.data ? await (await fetch(file.data)).blob() : new Blob([file.text ?? ''], { type: 'text/plain' });
      if (slot.attachCapture !== attach) throw new Error('会话已切换，请重新添加附件');
      await aui.composer().addAttachment(new File([blob], file.name, { type: blob.type }));
    }
    const slot = toolbarActions as Element & { attachCapture?: typeof attach };
    slot.attachCapture = attach;
    slot.dispatchEvent(new Event('composer-ready'));
    return () => { delete slot.attachCapture; };
  }, [aui, toolbarActions]);

  return (
    <ComposerPrimitive.Root className='chat-composer'>
      <div className='chat-files composer-attachments'>
        <ComposerPrimitive.Attachments>{() => <ChatAttachment removable />}</ComposerPrimitive.Attachments>
      </div>
      {quotes.length > 0 && <ComposerQuotes quotes={quotes} onRemove={onRemoveQuote} onJump={onJumpQuote} />}
      <ComposerPrimitive.Input asChild aria-label='消息' placeholder={quotes.length ? '针对引用内容提问…' : '输入消息…'}
        unstable_insertNewlineOnTouchEnter addAttachmentOnPaste={false}>
        <textarea ref={inputRef} rows={1} />
      </ComposerPrimitive.Input>
      <div className='composer-toolbar'>
        <ComposerPrimitive.AddAttachment multiple className='icon-control quiet-control' aria-label='添加文件' title='添加文件' disabled={locked}>
          <WorkspaceIcon name='plus' />
        </ComposerPrimitive.AddAttachment>
        {canSearch && <button type='button' className='icon-control quiet-control search-toggle'
          aria-label='联网搜索' aria-pressed={webSearch}
          title={webSearch ? '自动联网搜索 · 点击关闭' : '开启自动联网搜索'}
          disabled={locked || !connected} onClick={() => onSearchChange(!webSearch)}>
          <WorkspaceIcon name='globe' />
        </button>}
        <ThinkingControl profileId={profileId} connection={connection} levels={levels} effort={effort}
          disabled={locked || !connected} onChange={onEffortChange} />
        {sessionUsage.replyCount > 0 && <SessionUsagePopover usage={sessionUsage} onOpenSettings={onSettings} />}
        <StreamSpeedPopover speed={speed} />
        <div className='composer-actions'>
          <ModelMenu connection={connection} preferred={preferred} catalog={catalog} disabled={locked}
            canAccelerate={canAccelerate} serviceTier={serviceTier} onServiceTierChange={onServiceTierChange}
            onModelChange={onModelChange} />
          {running ? (
            <ComposerPrimitive.Cancel className='icon-control composer-stop' aria-label='停止生成' title='停止生成'>
              <WorkspaceIcon name='stop' />
            </ComposerPrimitive.Cancel>
          ) : !connected ? (
            <button type='button' className='composer-connect' onClick={onSettings}>配置聊天</button>
          ) : (
            <ComposerPrimitive.Send className='primary icon-control composer-send' aria-label='发送' title='发送'>
              <WorkspaceIcon name='arrow-up' />
            </ComposerPrimitive.Send>
          )}
        </div>
      </div>
      {attachmentError && <span className='composer-status' role='status'>{attachmentError}</span>}
    </ComposerPrimitive.Root>
  );
});
