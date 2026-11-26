/**
 * @created 2026-11-24
 * @description 复用 assistant-ui 输入框、发送和停止按钮并显示模型控件
 * @author yunhungo
 */
import { ComposerPrimitive, useAui, useAuiState } from '@assistant-ui/react';
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { Connection, ThinkingLevel } from '../config';
import type { DiscoveredModel } from '../../model-catalog.js';
import { ModelMenu } from '../ModelMenu/ModelMenu';
import { WorkspaceIcon } from '../WorkspaceIcon/WorkspaceIcon';
import './ChatComposer.scss';

type Props = {
  connection: Connection;
  preferred: Connection;
  catalog: DiscoveredModel[];
  levels: ThinkingLevel[];
  effort: ThinkingLevel;
  connected: boolean;
  locked: boolean;
  running: boolean;
  status: string;
  initialDraft: string;
  onDraftChange: (text: string) => void;
  onSettings: () => void;
  onModelChange: (connection: Connection) => void;
  onEffortChange: (effort: ThinkingLevel) => void;
};

export function ChatComposer({ connection, preferred, catalog, levels, effort, connected, locked, running, status, initialDraft, onDraftChange,
  onSettings, onModelChange, onEffortChange }: Props) {
  const aui = useAui();
  const draft = useAuiState((state) => state.composer.text);
  const draftToRestore = useRef(initialDraft);
  useLayoutEffect(() => {
    if (draftToRestore.current) aui.composer().setText(draftToRestore.current);
    draftToRestore.current = '';
  }, [aui]);
  useEffect(() => onDraftChange(draft), [draft, onDraftChange]);

  return (
    <ComposerPrimitive.Root className='chat-composer'>
      <ComposerPrimitive.Input aria-label='消息' placeholder='输入消息…' rows={1} maxLength={12000}
        unstable_insertNewlineOnTouchEnter addAttachmentOnPaste={false} />
      <div className='composer-toolbar'>
        {status && <span className='composer-status' role='status'>{status}</span>}
        <div className='composer-actions'>
          <ModelMenu connection={connection} preferred={preferred} catalog={catalog} levels={levels} effort={effort} disabled={locked}
            onSettings={onSettings}
            onModelChange={onModelChange} onEffortChange={onEffortChange} />
          {running ? (
            <ComposerPrimitive.Cancel className='icon-control composer-stop' aria-label='停止' title='停止'>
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
    </ComposerPrimitive.Root>
  );
}
