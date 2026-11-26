/**
 * @created 2026-11-24
 * @description 使用 assistant-ui 会话列表组件显示本地历史和会话操作
 * @author yunhungo
 */
import { ThreadListItemPrimitive, ThreadListPrimitive } from '@assistant-ui/react';
import { WorkspaceIcon } from '../WorkspaceIcon/WorkspaceIcon';
import './ConversationSidebar.scss';

type Props = { profile: { name: string; iconSrc: string }; hasHistory: boolean; locked: boolean; error: string; onBack: () => void; onSettings: () => void };

export function ConversationSidebar({ profile, hasHistory, locked, error, onBack, onSettings }: Props) {
  return (
    <aside className='conversation-sidebar' aria-label='会话列表'>
      <header className='sidebar-header'>
        <img src={profile.iconSrc} width='26' height='26' alt='' />
        <span className='sidebar-brand' title={profile.name}>{profile.name}</span>
        <button type='button' className='icon-control history-back' aria-label='返回对话' onClick={onBack}>
          <WorkspaceIcon name='close' />
        </button>
      </header>
      <ThreadListPrimitive.Root className='sidebar-list'>
        <ThreadListPrimitive.New className='sidebar-new' disabled={locked}>
          <WorkspaceIcon name='plus' />新对话
        </ThreadListPrimitive.New>
        <h2>历史会话</h2>
        <div className='history-scroll'>
          {!hasHistory && <p className='muted history-empty'>暂无会话</p>}
          <ThreadListPrimitive.Items>
            {({ threadListItem }) => (
              <ThreadListItemPrimitive.Root className='history-row'>
                <ThreadListItemPrimitive.Trigger className='history-select' disabled={locked}
                  title={threadListItem.title}>
                  <span><ThreadListItemPrimitive.Title fallback='新对话' /></span>
                </ThreadListItemPrimitive.Trigger>
                <ThreadListItemPrimitive.Delete className='icon-control history-delete' disabled={locked}
                  aria-label={`删除会话：${threadListItem.title ?? '新对话'}`} title='删除会话'
                  onClick={(event) => { if (!window.confirm('删除这个会话？')) event.preventDefault(); }}>
                  <WorkspaceIcon name='close' />
                </ThreadListItemPrimitive.Delete>
              </ThreadListItemPrimitive.Root>
            )}
          </ThreadListPrimitive.Items>
        </div>
      </ThreadListPrimitive.Root>
      {error && <p className='sidebar-error error' role='alert'>{error}</p>}
      <button type='button' className='sidebar-settings quiet-control' disabled={locked} onClick={onSettings}>
        <WorkspaceIcon name='settings' />编辑聊天
      </button>
    </aside>
  );
}
