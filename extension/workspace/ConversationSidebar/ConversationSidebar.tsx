/**
 * @created 2026-11-24
 * @description 使用 assistant-ui 会话列表组件显示本地历史和会话操作
 * @author yunhungo
 */
import { memo } from 'react';
import { ThreadListItemPrimitive, ThreadListPrimitive } from '@assistant-ui/react';
import { WorkspaceIcon } from '@/extension/workspace/WorkspaceIcon/WorkspaceIcon';
import { ChatTime } from '@/extension/workspace/ChatTime/ChatTime';
import { isMacShortcutPlatform as isMac } from '@/extension/workspace/shortcut-platform';
import './ConversationSidebar.scss';

type Props = {
  profile?: { name: string; iconSrc: string };
  updatedTimes: Map<string, number>;
  locked: boolean;
  error: string;
  onSettings: () => void;
};

export const ConversationSidebar = memo(function ConversationSidebar({ profile, updatedTimes, locked, error, onSettings }: Props) {
  return (
    <aside className='conversation-sidebar' aria-label='会话列表'>
      {profile && <header className='sidebar-header' data-tauri-drag-region>
        <img src={profile.iconSrc} width='26' height='26' alt='' />
        <span className='sidebar-brand' title={profile.name}>{profile.name}</span>
      </header>}
      <ThreadListPrimitive.Root className='sidebar-list'>
        <ThreadListPrimitive.New className='sidebar-new' disabled={locked} aria-keyshortcuts={isMac ? 'Meta+J' : 'Control+J'}>
          <WorkspaceIcon name='plus' />新对话
          <kbd className='sidebar-shortcut' aria-hidden='true'>{isMac ? '⌘J' : 'Ctrl+J'}</kbd>
        </ThreadListPrimitive.New>
        <h2>历史会话</h2>
        <div className='history-scroll'>
          {!updatedTimes.size && <p className='muted history-empty'>暂无会话</p>}
          <ThreadListPrimitive.Items>
            {({ threadListItem }) => {
              const updated = updatedTimes.get(threadListItem.id);
              return (
                <ThreadListItemPrimitive.Root className='history-row'>
                  <ThreadListItemPrimitive.Trigger className='history-select' disabled={locked}
                    title={threadListItem.title}>
                    <span><ThreadListItemPrimitive.Title fallback='新对话' /></span>
                    {updated !== undefined && <ChatTime value={updated} compact />}
                  </ThreadListItemPrimitive.Trigger>
                  <ThreadListItemPrimitive.Delete className='icon-control history-delete' disabled={locked}
                    aria-label={`删除会话：${threadListItem.title ?? '新对话'}`} title='删除会话'
                    onClick={(event) => { if (!window.confirm('删除这个会话？')) event.preventDefault(); }}>
                    <WorkspaceIcon name='close' />
                  </ThreadListItemPrimitive.Delete>
                </ThreadListItemPrimitive.Root>
              );
            }}
          </ThreadListPrimitive.Items>
        </div>
      </ThreadListPrimitive.Root>
      {error && <p className='sidebar-error error' role='alert'>{error}</p>}
      <div className='sidebar-footer'>
        <button type='button' className='sidebar-settings quiet-control' disabled={locked} onClick={onSettings}>
          <WorkspaceIcon name='settings' />编辑聊天
        </button>
      </div>
    </aside>
  );
});
