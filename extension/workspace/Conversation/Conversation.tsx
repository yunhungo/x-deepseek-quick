/**
 * @created 2026-11-24
 * @description 将现有 AI SDK 会话接入 assistant-ui 运行时和本地历史
 * @author yunhungo
 */
import { AssistantRuntimeProvider, ThreadPrimitive, useExternalStoreRuntime } from '@assistant-ui/react';
import { useChat } from '@ai-sdk/react';
import { isToolUIPart, lastAssistantMessageIsCompleteWithApprovalResponses } from 'ai';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { createTransport } from '../agent';
import type { WorkspaceMessage } from '../agent';
import { thinkingLevels } from '../config';
import type { Connection, ThinkingLevel } from '../config';
import type { DiscoveredModel } from '../../model-catalog.js';
import { saveHistory } from '../conversation-history';
import type { HistoryRecord, TextMessage } from '../conversation-history';
import type { PageSource } from '../page-source';
import { ChatComposer } from '../ChatComposer/ChatComposer';
import { ConversationMessage } from '../ConversationMessage/ConversationMessage';
import { ConversationSidebar } from '../ConversationSidebar/ConversationSidebar';
import { ToolActivity } from '../ToolActivity/ToolActivity';
import { WorkspaceIcon } from '../WorkspaceIcon/WorkspaceIcon';
import './Conversation.scss';

type Props = {
  id: string;
  entry?: HistoryRecord;
  connection: Connection;
  preferred: Connection;
  profile: { id: string; name: string; iconSrc: string; baseURL: string; catalog: DiscoveredModel[] };
  connected: boolean;
  source: PageSource | null;
  toolbarActions: Element | null;
  history: HistoryRecord[];
  historyError: string;
  initialDraft: string;
  onDraftChange: (text: string) => void;
  onModelChange: (connection: Connection) => void;
  onOpenSettings: () => void;
  onToggleHistory: (show: boolean) => void;
  onNew: () => void;
  onSelect: (id: string) => void;
  onDelete: (id: string) => Promise<void>;
};

function transcript(messages: WorkspaceMessage[]): TextMessage[] {
  return messages.flatMap(({ id, role, parts }) => {
    if (role !== 'user' && role !== 'assistant') return [];
    const textParts = parts.flatMap((part) => part.type === 'text' && part.text.trim()
      ? [{ type: 'text' as const, text: part.text }]
      : []);
    return textParts.length ? [{ id, role, parts: textParts }] : [];
  });
}

export default function Conversation({ id, entry, connection, preferred, profile, connected, source, toolbarActions, history, historyError,
  initialDraft, onDraftChange, onModelChange, onOpenSettings, onToggleHistory, onNew, onSelect, onDelete }: Props) {
  const [chosenEffort, setEffort] = useState<ThinkingLevel>(entry?.effort ?? 'off');
  const [selectionEnabled, setSelectionEnabled] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const revision = useRef(entry?.revision);
  const stored = useRef(JSON.stringify(entry?.messages ?? []));
  const levels = thinkingLevels(connection, profile.catalog);
  const effort = levels.includes(chosenEffort) ? chosenEffort : 'off';
  const currentRequest = { connection, source, effort, usePageSelection: selectionEnabled, keyId: profile.id, baseURL: profile.baseURL };
  const request = useRef(currentRequest);
  useLayoutEffect(() => { request.current = currentRequest; }, [currentRequest]);
  const [transport] = useState(() => createTransport(() => request.current));

  async function persist(messages: WorkspaceMessage[]) {
    const visible = transcript(messages);
    const serialized = JSON.stringify(visible);
    if (!visible.length || serialized === stored.current) return;
    setSaving(true);
    setSaveError('');
    try {
      const updated = await saveHistory(profile.id, id, revision.current, connection, effort, visible);
      revision.current = updated.revision;
      stored.current = serialized;
    } catch (error) {
      setSaveError(error instanceof Error && error.message === '当前会话已在另一个工作台更新。'
        ? error.message : '未能保存这次对话。');
    } finally {
      setSaving(false);
    }
  }

  const chat = useChat<WorkspaceMessage>({
    id, transport, messages: entry?.messages,
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
    onFinish: ({ messages, isAbort, isError }) => {
      if (isAbort || isError) {
        chat.setMessages((current) => current.map((message) => message.id === current.at(-1)?.id
          ? { ...message, parts: message.parts.filter((part) => !isToolUIPart(part) || part.state.startsWith('output-')) }
          : message));
      }
      void persist(messages);
    },
  });
  const running = chat.status === 'submitted' || chat.status === 'streaming';
  const latest = chat.messages.at(-1);
  const pageTools = latest?.parts.filter((part) => part.type === 'tool-readPage') ?? [];
  const awaitingApproval = pageTools.some((part) => part.state === 'approval-requested');
  const locked = running || awaitingApproval || saving;
  const answering = latest?.role === 'assistant' && latest.parts.some((part) => part.type === 'text' && part.text.trim());
  const status = running ? (answering ? '正在回答' : effort === 'off' ? '等待回复' : '思考中')
    : awaitingApproval ? '待确认' : saving ? '保存中' : '';
  const visible = useMemo(() => transcript(chat.messages), [chat.messages]);
  const runtime = useExternalStoreRuntime({
    messages: visible,
    convertMessage: ({ id, role, parts }) => ({ id, role, content: parts }),
    isRunning: running,
    isSendDisabled: !connected || locked,
    onNew: async (message) => {
      const text = message.content.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n').trim();
      if (text && connected && !locked) await chat.sendMessage({ text });
    },
    onCancel: chat.stop,
    adapters: {
      threadList: {
        threadId: id,
        threads: history.map(({ id, title }) => ({ id, title, status: 'regular' })),
        onSwitchToThread: onSelect,
        onSwitchToNewThread: onNew,
        onDelete,
      },
    },
  });
  const selectionAction = source && (
    <button type='button' className={toolbarActions ? 'icon-button workspace-page' : 'conversation-source quiet-control'}
      aria-label='网页选区' aria-pressed={effort === 'off' && selectionEnabled}
      title={effort === 'off' ? `分析 ${source.host} 中选中的文字` : '切换到快速回答后可使用网页选区'}
      disabled={locked || effort !== 'off'} onClick={() => setSelectionEnabled((enabled) => !enabled)}>
      <WorkspaceIcon name='target' />{!toolbarActions && <span>网页选区</span>}
    </button>
  );

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      {selectionAction && toolbarActions && createPortal(selectionAction, toolbarActions)}
      <ConversationSidebar profile={profile} hasHistory={history.length > 0} locked={locked} error={historyError}
        onBack={() => onToggleHistory(false)} onSettings={onOpenSettings} />
      <ThreadPrimitive.Root className='conversation'>
        <header className='conversation-bar'>
          <button type='button' className='history-open quiet-control' onClick={() => onToggleHistory(true)}>
            <WorkspaceIcon name='open' />会话
          </button>
          {!toolbarActions && selectionAction}
        </header>
        <ThreadPrimitive.Viewport className='conversation-feed'>
          {!visible.length && <div className='conversation-empty'>
            <h1>有什么想聊的？</h1>
          </div>}
          <div className='conversation-transcript'>
            <ThreadPrimitive.Messages>
              {({ message }) => <ConversationMessage role={message.role === 'user' ? 'user' : 'assistant'} />}
            </ThreadPrimitive.Messages>
            {pageTools.map((part) => <ToolActivity key={part.toolCallId} part={part} source={source} canRespond={!running && !saving}
              onApproval={(approvalId, approved) => { void chat.addToolApprovalResponse({ id: approvalId, approved }); }} />)}
            {chat.error && <div className='conversation-error' role='alert'>
              <span>{chat.error.message}</span>
              <button type='button' className='quiet-control' disabled={locked || !connected}
                onClick={() => void chat.regenerate()}>重试</button>
            </div>}
            {saveError && <p className='error conversation-error' role='alert'>{saveError}</p>}
          </div>
        </ThreadPrimitive.Viewport>
        <footer className='composer-shell'>
          <ChatComposer connection={connection} preferred={preferred} catalog={profile.catalog} levels={levels} effort={effort} connected={connected}
            locked={locked} running={running} status={status} onSettings={onOpenSettings}
            initialDraft={initialDraft} onDraftChange={onDraftChange}
            onModelChange={onModelChange} onEffortChange={(level) => {
              setEffort(level);
              if (level !== 'off') setSelectionEnabled(false);
            }} />
        </footer>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}
