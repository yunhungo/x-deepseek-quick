/**
 * @created 2026-11-24
 * @description 将现有 AI SDK 会话接入 assistant-ui 运行时和本地历史
 * @author yunhungo
 */
import { chatStore } from '../../chat-host.js';
import { AssistantRuntimeProvider, useExternalStoreRuntime, CompositeAttachmentAdapter, SimpleImageAttachmentAdapter, SimpleTextAttachmentAdapter } from '@assistant-ui/react';
import { useChat } from '@ai-sdk/react';
import * as Popover from '@radix-ui/react-popover';
import { isToolUIPart, lastAssistantMessageIsCompleteWithApprovalResponses } from 'ai';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { createTransport } from '../agent';
import type { WorkspaceMessage } from '../agent';
import { supportsFastMode, supportsWebSearch, thinkingLevels } from '../config';
import type { Connection, ServiceTier, ThinkingLevel } from '../config';
import type { DiscoveredModel } from '../../model-catalog.js';
import { saveHistory } from '../conversation-history';
import type { HistoryRecord } from '../conversation-history';
import type { Draft } from '../Workspace/Workspace';
import type { PageSource } from '../page-source';
import { ChatComposer } from '../ChatComposer/ChatComposer';
import { Thread } from '../Thread/Thread';
import { HistorySwitcher } from '../HistorySwitcher/HistorySwitcher';
import { ConversationSidebar } from '../ConversationSidebar/ConversationSidebar';
import { ToolActivity } from '../ToolActivity/ToolActivity';
import { WorkspaceIcon } from '../WorkspaceIcon/WorkspaceIcon';
import { outgoingParts, restoreQuestion, toThreadMessage, transcript } from '../chat-transcript';
import { contextError, contextMessages } from '../request-context';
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
  history: Pick<HistoryRecord, 'id' | 'title' | 'updated'>[];
  historyError: string;
  initialDraft?: Draft;
  onDraftChange: (draft: Draft) => void;
  onModelChange: (connection: Connection) => void;
  onOpenSettings: () => void;
  onNew: (draft?: Draft) => void;
  onSelect: (id: string) => void;
  onDelete: (id: string) => Promise<void>;
};

const images = new SimpleImageAttachmentAdapter();
images.accept = 'image/png,image/jpeg,image/webp,image/gif';
const documents = new SimpleTextAttachmentAdapter();
documents.accept += ',.txt,.md,.csv,.json,.log';
class LocalAttachments extends CompositeAttachmentAdapter {
  override add({ file }: { file: File }) {
    const serializedBytes = file.type.startsWith('image/') ? Math.ceil(file.size / 3) * 4 : file.size;
    if (serializedBytes >= chatStore().QUOTA_BYTES) {
      throw new Error('文件过大，超过本机聊天存储上限。请拆分文件再添加。');
    }
    return super.add({ file });
  }
}
const attachments = new LocalAttachments([images, documents]);

export default function Conversation({ id, entry, connection, preferred, profile, connected, source, toolbarActions, history, historyError,
  initialDraft, onDraftChange, onModelChange, onOpenSettings, onNew, onSelect, onDelete }: Props) {
  const [chosenEffort, setEffort] = useState<ThinkingLevel>(entry?.effort ?? 'off');
  const [chosenTier, setServiceTier] = useState<ServiceTier>(entry?.serviceTier ?? 'auto');
  const [selectionEnabled, setSelectionEnabled] = useState(false);
  const [searchEnabled, setSearchEnabled] = useState(entry?.webSearch ?? true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const revision = useRef(entry?.revision);
  const stored = useRef(entry && JSON.stringify([entry.connection, entry.effort, entry.serviceTier, entry.webSearch, entry.messages]));
  const levels = thinkingLevels(connection, profile.catalog);
  const effort = levels.includes(chosenEffort) ? chosenEffort : 'off';
  const canAccelerate = supportsFastMode(connection);
  const serviceTier = canAccelerate ? chosenTier : 'auto';
  const thinking = effort !== 'off' && effort !== 'none';
  const canSearch = supportsWebSearch(connection.provider);
  const webSearch = canSearch && searchEnabled;
  const currentRequest = { connection, source, effort, serviceTier, webSearch, usePageSelection: selectionEnabled, keyId: profile.id, baseURL: profile.baseURL };
  const request = useRef(currentRequest);
  useLayoutEffect(() => { request.current = currentRequest; }, [currentRequest]);
  const [transport] = useState(() => createTransport(() => request.current));

  const sending = useRef(false);
  const [unsentId, setUnsentId] = useState<string>();
  const saveQueue = useRef(Promise.resolve(true));
  const saveCount = useRef(0);
  const requestFailure = useRef('');
  const activeSnapshot = useRef(() => {});
  function persist(messages: WorkspaceMessage[], searchPreference = searchEnabled) {
    saveCount.current++;
    setSaving(true);
    const save = saveQueue.current.then(() => writeSnapshot(messages, searchPreference)).finally(() => {
      if (--saveCount.current === 0) setSaving(false);
    });
    saveQueue.current = save;
    return save;
  }
  async function writeSnapshot(messages: WorkspaceMessage[], searchPreference: boolean) {
    const visible = transcript(messages);
    const serialized = JSON.stringify([connection, effort, serviceTier, searchPreference, visible]);
    setSaveError('');
    if (!visible.length || serialized === stored.current) return true;
    try {
      const updated = await saveHistory(profile.id, id, revision.current, { connection, effort, serviceTier, webSearch: searchPreference }, visible);
      revision.current = updated.revision;
      stored.current = serialized;
      return true;
    } catch (error) {
      setSaveError(error instanceof Error && error.message === '当前会话已在另一个工作台更新。'
        ? error.message : /quota/i.test(String(error)) ? '本机聊天存储空间不足。请移除大附件或清理旧会话后重试。' : '未能保存这次对话。');
      return false;
    }
  }

  const chat = useChat<WorkspaceMessage>({
    id, transport, messages: entry?.messages,
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
    onError: (error) => { requestFailure.current = error.message; },
    onFinish: ({ messages, isAbort, isError, isDisconnect, finishReason }) => {
      activeSnapshot.current = () => {};
      const outcome = isAbort ? 'stopped' : isDisconnect || isError ? 'interrupted' :
        finishReason === 'length' ? 'length' : finishReason === 'content-filter' ? 'filtered' : undefined;
      let last = messages.at(-1);
      const hasAnswer = last?.role === 'assistant' && last.parts.some((part) => part.type === 'text' && part.text.trim());
      const hasTools = last?.parts.some((part) => part.type === 'tool-readPage');
      let failure = isError ? requestFailure.current : '';
      if (!hasAnswer && !hasTools && !outcome) failure = '服务没有返回正文，可以重试或更换模型。';
      if (last?.role === 'assistant' && !hasAnswer && (outcome || failure)) {
        messages = messages.slice(0, -1);
        last = messages.at(-1);
      }
      if (last && (outcome || failure)) {
        const updated: WorkspaceMessage = { ...last, metadata: { ...last.metadata,
          failure: failure || undefined, outcome: isError && !hasAnswer ? undefined : outcome },
          parts: last.parts.filter((part) => !isToolUIPart(part) || part.state.startsWith('output-')) };
        messages = [...messages.slice(0, -1), updated];
        chat.setMessages(messages);
      }
      requestFailure.current = '';
      void persist(messages);
    },
  });
  const running = chat.status === 'submitted' || chat.status === 'streaming';
  const latest = chat.messages.at(-1);
  const answering = latest?.role === 'assistant' && latest.parts.some((part) => part.type === 'text' && part.text.trim());
  // A hard close can pre-empt asynchronous storage. Checkpoint the visible response while it streams.
  useLayoutEffect(() => {
    activeSnapshot.current = () => {
      const last = chat.messages.at(-1);
      if (!running || last?.role !== 'assistant' || !last.parts.some((part) => part.type === 'text' && part.text)) return;
      void persist([...chat.messages.slice(0, -1), { ...last, metadata: { ...last.metadata, outcome: 'interrupted' } }]);
    };
  });
  useEffect(() => {
    if (!running || !answering) return;
    activeSnapshot.current();
    const onHide = () => { if (document.hidden) activeSnapshot.current(); };
    const timer = setInterval(() => activeSnapshot.current(), 5000);
    document.addEventListener('visibilitychange', onHide);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onHide); };
  }, [running, answering, latest?.id]);
  const incomplete = latest?.metadata?.outcome;
  const pageTools = latest?.parts.filter((part) => part.type === 'tool-readPage') ?? [];
  const awaitingApproval = pageTools.some((part) => part.state === 'approval-requested');
  const locked = running || awaitingApproval || saving;
  const status = running ? (answering ? '正在回答' : thinking ? '思考中' : '等待回复')
    : awaitingApproval ? '待确认' : saving ? '保存中' : '';
  const visible = useMemo(() => transcript(chat.messages), [chat.messages]);
  async function sendQuestion(parts: WorkspaceMessage['parts']) {
    if (!parts.length || !connected || locked || sending.current) return;
    sending.current = true;
    try {
      const submitted: WorkspaceMessage = { id: crypto.randomUUID(), role: 'user', parts, metadata: { createdAt: Date.now() } };
      const next = [...chat.messages, submitted];
      if (await persist(next)) await chat.sendMessage(submitted);
      else { setUnsentId(submitted.id); chat.setMessages(next); }
    } finally { sending.current = false; }
  }
  const runtime = useExternalStoreRuntime({
    messages: visible,
    convertMessage: toThreadMessage,
    isRunning: running,
    isSendDisabled: !connected || locked,
    onNew: async (message) => {
      const text = message.content.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n').trim();
      await sendQuestion(outgoingParts(text, message.attachments ?? []));
    },
    onCancel: chat.stop,
    adapters: {
      attachments,
      threadList: {
        threadId: id,
        threads: history.map(({ id, title }) => ({ id, title, status: 'regular' })),
        onSwitchToThread: (threadId) => {
          setHistoryOpen(false);
          onSelect(threadId);
        },
        onSwitchToNewThread: () => {
          setHistoryOpen(false);
          onNew();
        },
        onDelete,
      },
    },
  });
  const selectionAction = source && (
    <button type='button' className={toolbarActions ? 'icon-button workspace-page' : 'conversation-source quiet-control'}
      aria-label='引用网页选区' aria-pressed={!thinking && selectionEnabled}
      title={thinking ? '切换到默认或关闭思考后可使用网页选区' : `分析 ${source.host} 中选中的文字`}
      disabled={locked || thinking} onClick={() => setSelectionEnabled((enabled) => !enabled)}>
      <WorkspaceIcon name='quote' />{!toolbarActions && <span>网页选区</span>}
    </button>
  );
  const updatedTimes = useMemo(() => new Map(history.map((row) => [row.id, row.updated])), [history]);
  const sidebar = { updatedTimes, locked, error: historyError, onSettings: onOpenSettings };

  const lastQuestion = visible.slice().reverse().find((message) => message.role === 'user');
  const errorText = running ? '' : chat.error?.message || latest?.metadata?.failure;
  const overContext = errorText === contextError;
  const canShorten = lastQuestion && contextMessages(chat.messages)[0]?.id !== lastQuestion.id;
  async function editInNewChat() {
    if (!lastQuestion) return;
    try { onNew(await restoreQuestion(lastQuestion)); }
    catch { setSaveError('无法恢复附件，请重新选择文件。'); }
  }
  async function retryQuestion(startHere = false) {
    if (!lastQuestion || locked || !connected || sending.current) return;
    sending.current = true;
    try {
      const next = chat.messages.map<WorkspaceMessage>((item) => item.id === lastQuestion.id ? { ...item, metadata: {
        ...item.metadata, failure: undefined, outcome: undefined, ...(startHere && { contextStart: true }),
      } } : item);
      if (!await persist(next)) return;
      chat.setMessages(next);
      setUnsentId(undefined);
      await chat.regenerate();
    } finally { sending.current = false; }
  }

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      {selectionAction && toolbarActions && createPortal(selectionAction, toolbarActions)}
      <HistorySwitcher current={id} history={history} toolbar={toolbarActions}
        locked={locked || Boolean(saveError)} onSelect={onSelect} onNew={onNew} />
      <ConversationSidebar profile={profile} {...sidebar} />
      <Thread toolbar={
        <header className='conversation-bar' data-tauri-drag-region>
          <Popover.Root open={historyOpen} onOpenChange={setHistoryOpen}>
            <Popover.Trigger className='history-open quiet-control'>
              <WorkspaceIcon name='open' />会话
            </Popover.Trigger>
            <Popover.Content className='history-popover' aria-label='会话'
              sideOffset={5} collisionPadding={10} align='start'>
              <ConversationSidebar {...sidebar} onSettings={() => {
                setHistoryOpen(false);
                onOpenSettings();
              }} />
            </Popover.Content>
          </Popover.Root>
          {!toolbarActions && selectionAction}
        </header>
      } composer={
          <ChatComposer toolbarActions={toolbarActions} connection={connection} preferred={preferred} catalog={profile.catalog} levels={levels} effort={effort} connected={connected}
            canAccelerate={canAccelerate} serviceTier={serviceTier} onServiceTierChange={setServiceTier}
            canSearch={canSearch} webSearch={webSearch} onSearchChange={(enabled) => {
              if (enabled) transport.resetSearchCapability();
              setSearchEnabled(enabled);
              void persist(chat.messages, enabled);
            }}
            locked={locked} running={running} status={status} onSettings={onOpenSettings}
            initialDraft={initialDraft} onDraftChange={onDraftChange}
            onModelChange={onModelChange} onEffortChange={(level) => {
              setEffort(level);
              if (level !== 'off' && level !== 'none') setSelectionEnabled(false);
            }} />
      }>
            {pageTools.map((part) => <ToolActivity key={part.toolCallId} part={part} source={source} canRespond={!running && !saving}
              onApproval={(approvalId, approved) => { void chat.addToolApprovalResponse({ id: approvalId, approved }); }} />)}
            {errorText && <div className='conversation-error' role='alert'>
              <span>{errorText}</span>
              <div className='conversation-error-actions'>
                {overContext ? canShorten && <button type='button' className='quiet-control' disabled={locked || !connected}
                  onClick={() => void retryQuestion(true)}>仅用本轮提问重试</button> : <button type='button' className='quiet-control' disabled={locked || !connected}
                  onClick={() => void retryQuestion()}>重试</button>}
                {lastQuestion && <button type='button' className='quiet-control' disabled={locked} onClick={editInNewChat}>带到新会话编辑</button>}
                <button type='button' className='quiet-control' onClick={onOpenSettings}>编辑聊天</button>
              </div>
            </div>}
            {latest?.role === 'assistant' && (incomplete === 'length' || incomplete === 'stopped' || incomplete === 'interrupted') && !running && <button type='button'
              className='continue-reply quiet-control' disabled={locked || !connected} onClick={() => void sendQuestion([{ type: 'text', text: '继续回答' }])}>继续回答</button>}
            {incomplete === 'filtered' && !running && <button type='button' className='continue-reply quiet-control'
              disabled={locked} onClick={editInNewChat}>带到新会话编辑</button>}
            {latest?.role === 'user' && latest.metadata?.createdAt && incomplete !== 'filtered' && !saveError && !errorText && !running && !saving && !sending.current && <button type='button' className='continue-reply quiet-control' disabled={locked || !connected} onClick={() => void retryQuestion()}>{unsentId ? '发送已保存的提问' : '重新发送提问'}</button>}
            {saveError && <div className='conversation-error' role='alert'>{saveError}
              <div className='conversation-error-actions'><button type='button' className='quiet-control' disabled={locked} onClick={() => void persist(chat.messages)}>重新保存</button>
                {lastQuestion && <button type='button' className='quiet-control' disabled={locked} onClick={editInNewChat}>带到新会话编辑</button>}</div>
            </div>}
      </Thread>
    </AssistantRuntimeProvider>
  );
}
