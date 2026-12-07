/**
 * @created 2026-11-24
 * @description 将现有 AI SDK 会话接入 assistant-ui 运行时和本地历史
 * @author yunhungo
 */
import { chatStore } from '@/extension/chat-host.js';
import { AssistantRuntimeProvider, useExternalStoreRuntime, CompositeAttachmentAdapter, SimpleImageAttachmentAdapter, SimpleTextAttachmentAdapter } from '@assistant-ui/react';
import { useChat } from '@ai-sdk/react';
import * as Popover from '@radix-ui/react-popover';
import { isToolUIPart, lastAssistantMessageIsCompleteWithApprovalResponses } from 'ai';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { createTransport } from '@/extension/workspace/agent';
import type { WorkspaceMessage } from '@/extension/workspace/agent';
import { supportsFastMode, supportsWebSearch, thinkingLevels } from '@/extension/workspace/config';
import type { Connection, ServiceTier, ThinkingLevel } from '@/extension/workspace/config';
import { isThinking, supportsPageSelection } from '@/extension/workspace/provider-capabilities';
import type { DiscoveredModel } from '@/extension/model-catalog.js';
import { saveHistory } from '@/extension/workspace/conversation-history';
import type { HistoryRecord } from '@/extension/workspace/conversation-history';
import type { Draft } from '@/extension/workspace/Workspace/Workspace';
import type { PageSource } from '@/extension/workspace/page-source';
import { ChatComposer } from '@/extension/workspace/ChatComposer/ChatComposer';
import { Thread } from '@/extension/workspace/Thread/Thread';
import { HistorySwitcher } from '@/extension/workspace/HistorySwitcher/HistorySwitcher';
import { ConversationSidebar } from '@/extension/workspace/ConversationSidebar/ConversationSidebar';
import { ToolActivity } from '@/extension/workspace/ToolActivity/ToolActivity';
import { WorkspaceIcon } from '@/extension/workspace/WorkspaceIcon/WorkspaceIcon';
import type { ModelPricing } from '@/extension/workspace/pricing';
import { createTranscript, outgoingParts, toThreadMessage, transcript } from '@/extension/workspace/chat-transcript';
import { aggregateSessionUsage, completedReplyUsage } from '@/extension/workspace/session-usage';
import './Conversation.scss';

type Props = {
  id: string;
  entry?: HistoryRecord;
  connection: Connection;
  preferred: Connection;
  profile: { id: string; name: string; iconSrc: string; baseURL: string; catalog: DiscoveredModel[]; pricing: Record<string, ModelPricing> };
  connected: boolean;
  source: PageSource | null;
  toolbarActions: Element | null;
  history: Pick<HistoryRecord, 'id' | 'title' | 'updated'>[];
  historyError: string;
  initialDraft?: Draft;
  onDraftChange: (draft: Draft) => void;
  onModelChange: (connection: Connection) => void;
  onOpenSettings: () => void;
  onNew: () => void;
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
  const [restoredDraft] = useState(initialDraft);
  const [completedReplies, setCompletedReplies] = useState(() => completedReplyUsage(entry?.messages ?? []));
  const sessionUsage = useMemo(() => aggregateSessionUsage(completedReplies, profile.pricing), [completedReplies, profile.pricing]);
  const revision = useRef(entry?.revision);
  const stored = useRef<string | undefined | null>(null);
  if (stored.current === null) {
    stored.current = entry && JSON.stringify([entry.connection, entry.effort, entry.serviceTier, entry.webSearch, entry.messages]);
  }
  const levels = useMemo(() => thinkingLevels(connection, profile.catalog), [connection, profile.catalog]);
  const effort = levels.includes(chosenEffort) ? chosenEffort : 'off';
  const canAccelerate = supportsFastMode(connection);
  const serviceTier = canAccelerate ? chosenTier : 'auto';
  const thinking = isThinking(effort);
  const canSelectPage = supportsPageSelection(connection.provider, effort);
  const canSearch = supportsWebSearch(connection);
  const webSearch = canSearch && searchEnabled;
  const usePageSelection = canSelectPage && selectionEnabled;
  const currentRequest = useMemo(() => ({
    connection, source, effort, serviceTier, webSearch, usePageSelection, keyId: profile.id, baseURL: profile.baseURL,
  }), [connection, source, effort, serviceTier, webSearch, usePageSelection, profile.id, profile.baseURL]);
  const request = useRef(currentRequest);
  useLayoutEffect(() => { request.current = currentRequest; }, [currentRequest]);
  const [transport] = useState(() => createTransport(() => request.current));

  const sending = useRef(false);
  const saveQueue = useRef(Promise.resolve(true));
  const saveCount = useRef(0);
  const requestFailure = useRef('');
  const activeSnapshot = useRef(() => {});
  const writeSnapshot = useCallback(async (messages: WorkspaceMessage[], searchPreference: boolean) => {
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
  }, [connection, effort, id, profile.id, serviceTier]);
  const persist = useCallback((messages: WorkspaceMessage[], searchPreference = searchEnabled) => {
    saveCount.current++;
    setSaving(true);
    const save = saveQueue.current.then(() => writeSnapshot(messages, searchPreference)).finally(() => {
      if (--saveCount.current === 0) setSaving(false);
    });
    saveQueue.current = save;
    return save;
  }, [searchEnabled, writeSnapshot]);

  // Only replace the billing snapshot at transcript boundaries, never on token updates.
  function captureCompletedReplies(messages: WorkspaceMessage[]) {
    const next = completedReplyUsage(messages);
    setCompletedReplies((previous) => next.length === previous.length && next.every((info, index) => info === previous[index])
      ? previous : next);
  }

  const chat = useChat<WorkspaceMessage>({
    id, transport, messages: entry?.messages, experimental_throttle: 32,
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
    onError: (error) => { requestFailure.current = error.message; },
    onFinish: ({ messages, isAbort, isError, isDisconnect, finishReason }) => {
      activeSnapshot.current = () => {};
      const outcome = isAbort ? 'stopped' : isDisconnect || isError ? 'interrupted' :
        finishReason === 'length' ? 'length' : finishReason === 'content-filter' ? 'filtered' : undefined;
      let last = messages.at(-1);
      const hasAnswer = last?.role === 'assistant' && last.parts.some((part) => part.type === 'text' && part.text.trim());
      const hasReasoning = last?.parts.some((part) => part.type === 'reasoning' && part.text.trim());
      const hasTools = last?.parts.some((part) => part.type === 'tool-readPage');
      let failure = isError ? requestFailure.current : '';
      if (!hasAnswer && !hasTools && !outcome) failure = '服务没有返回正文，可以重试或更换模型。';
      if (last?.role === 'assistant' && !hasAnswer && !hasReasoning && (outcome || failure)) {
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
      captureCompletedReplies(messages);
      void persist(messages);
    },
  });
  const running = chat.status === 'submitted' || chat.status === 'streaming';
  const latest = chat.messages.at(-1);
  const answering = latest?.role === 'assistant' && latest.parts.some((part) => part.type === 'text' && part.text.trim());
  const receiving = latest?.role === 'assistant' && latest.parts.some((part) =>
    (part.type === 'text' || part.type === 'reasoning') && part.text.trim());
  const messagesForActions = useRef(chat.messages);
  useLayoutEffect(() => { messagesForActions.current = chat.messages; }, [chat.messages]);
  // A hard close can pre-empt asynchronous storage. Checkpoint the visible response while it streams.
  useLayoutEffect(() => {
    activeSnapshot.current = () => {
      const last = chat.messages.at(-1);
      if (!running || last?.role !== 'assistant' || !last.parts.some((part) => (part.type === 'text' || part.type === 'reasoning') && part.text.trim())) return;
      void persist([...chat.messages.slice(0, -1), { ...last, metadata: { ...last.metadata, outcome: 'interrupted' } }]);
    };
  });
  useEffect(() => {
    if (!running || !receiving) return;
    activeSnapshot.current();
    const onHide = () => { if (document.hidden) activeSnapshot.current(); };
    const timer = setInterval(() => activeSnapshot.current(), 5000);
    document.addEventListener('visibilitychange', onHide);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onHide); };
  }, [running, receiving, latest?.id]);
  const incomplete = latest?.metadata?.outcome;
  const pageTools = latest?.parts.filter((part) => part.type === 'tool-readPage') ?? [];
  const awaitingApproval = pageTools.some((part) => part.state === 'approval-requested');
  const locked = running || awaitingApproval || saving;
  const status = running ? (answering ? '正在回答' : thinking ? '思考中' : '等待回复')
    : awaitingApproval ? '待确认' : saving ? '保存中' : '';
  const [renderTranscript] = useState(createTranscript);
  const visible = useMemo(() => renderTranscript(chat.messages), [chat.messages, renderTranscript]);
  const changeSearch = useCallback((enabled: boolean) => {
    if (enabled) transport.resetSearchCapability();
    setSearchEnabled(enabled);
    void persist(messagesForActions.current, enabled);
  }, [persist, transport]);
  const changeEffort = useCallback((level: ThinkingLevel) => {
    setEffort(level);
    if (!supportsPageSelection(connection.provider, level)) setSelectionEnabled(false);
  }, [connection.provider]);
  const openSettingsFromHistory = useCallback(() => {
    setHistoryOpen(false);
    onOpenSettings();
  }, [onOpenSettings]);
  async function sendQuestion(parts: WorkspaceMessage['parts']) {
    if (!parts.length || !connected || locked || sending.current) return;
    sending.current = true;
    try {
      const submitted: WorkspaceMessage = { id: crypto.randomUUID(), role: 'user', parts, metadata: { createdAt: Date.now() } };
      const next = [...chat.messages, submitted];
      if (await persist(next)) await chat.sendMessage(submitted);
      else chat.setMessages(next);
    } finally { sending.current = false; }
  }
  const adapters = useMemo(() => ({
    attachments,
    threadList: {
      threadId: id,
      threads: history.map(({ id, title }) => ({ id, title, status: 'regular' as const })),
      onSwitchToThread: (threadId: string) => {
        setHistoryOpen(false);
        onSelect(threadId);
      },
      onSwitchToNewThread: () => {
        setHistoryOpen(false);
        onNew();
      },
      onDelete,
    },
  }), [history, id, onDelete, onNew, onSelect]);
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
    adapters,
  });
  const selectionAction = source && (
    <button type='button' className={toolbarActions ? 'icon-button workspace-page' : 'conversation-source quiet-control'}
      aria-label='引用网页选区' aria-pressed={usePageSelection}
      title={canSelectPage ? `分析 ${source.host} 中选中的文字` : '切换到默认或关闭思考后可使用网页选区'}
      disabled={locked || !canSelectPage} onClick={() => setSelectionEnabled((enabled) => !enabled)}>
      <WorkspaceIcon name='quote' />{!toolbarActions && <span>网页选区</span>}
    </button>
  );
  const updatedTimes = useMemo(() => new Map(history.map((row) => [row.id, row.updated])), [history]);
  const sidebar = { updatedTimes, locked, error: historyError, onSettings: onOpenSettings };

  let lastQuestionIndex = chat.messages.length - 1;
  while (lastQuestionIndex >= 0 && chat.messages[lastQuestionIndex].role !== 'user') lastQuestionIndex--;
  const errorText = running ? '' : chat.error?.message || latest?.metadata?.failure ||
    (incomplete === 'interrupted' ? '回复中断了。' : incomplete === 'filtered' ? '服务过滤了本轮回复。' : '');
  async function retryQuestion() {
    if (lastQuestionIndex < 0 || locked || !connected || sending.current) return;
    sending.current = true;
    try {
      const question = chat.messages[lastQuestionIndex];
      const next: WorkspaceMessage[] = [...chat.messages.slice(0, lastQuestionIndex), { ...question, metadata: {
        ...question.metadata, failure: undefined, outcome: undefined,
      } }];
      if (!await persist(next)) return;
      chat.setMessages(next);
      captureCompletedReplies(next);
      await chat.regenerate();
    } finally { sending.current = false; }
  }

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      {selectionAction && toolbarActions && createPortal(selectionAction, toolbarActions)}
      <HistorySwitcher current={id} history={history} toolbar={toolbarActions}
        locked={locked || Boolean(saveError)} onSelect={onSelect} onNew={onNew} />
      <ConversationSidebar profile={profile} {...sidebar} />
      <Thread pricing={profile.pricing} onOpenSettings={onOpenSettings} toolbar={
        <header className='conversation-bar' data-tauri-drag-region>
          <Popover.Root open={historyOpen} onOpenChange={setHistoryOpen}>
            <Popover.Trigger className='history-open quiet-control'>
              <WorkspaceIcon name='open' />会话
            </Popover.Trigger>
            <Popover.Content className='history-popover' aria-label='会话'
              sideOffset={5} collisionPadding={10} align='start'>
              <ConversationSidebar {...sidebar} onSettings={openSettingsFromHistory} />
            </Popover.Content>
          </Popover.Root>
          {!toolbarActions && selectionAction}
        </header>
      } composer={
          <ChatComposer profileId={profile.id} toolbarActions={toolbarActions} connection={connection} preferred={preferred}
            catalog={profile.catalog} levels={levels} effort={effort} connected={connected}
            canAccelerate={canAccelerate} serviceTier={serviceTier} onServiceTierChange={setServiceTier}
            canSearch={canSearch} webSearch={webSearch} onSearchChange={changeSearch}
            locked={locked} running={running} status={status} onSettings={onOpenSettings}
            initialDraft={restoredDraft} onDraftChange={onDraftChange}
            onModelChange={onModelChange} onEffortChange={changeEffort} sessionUsage={sessionUsage} />
      }>
            {pageTools.map((part) => <ToolActivity key={part.toolCallId} part={part} source={source} canRespond={!running && !saving}
              onApproval={(approvalId, approved) => { void chat.addToolApprovalResponse({ id: approvalId, approved }); }} />)}
            {errorText && <div className='conversation-error' role='alert'>
              <span>{errorText}</span>
              {lastQuestionIndex >= 0 && <div className='conversation-error-actions'>
                <button type='button' className='quiet-control' disabled={locked || !connected}
                  onClick={() => void retryQuestion()}>重试</button>
              </div>}
            </div>}
            {latest?.role === 'assistant' && (incomplete === 'length' || incomplete === 'stopped') && !errorText && !running && <button type='button'
              className='continue-reply quiet-control' disabled={locked || !connected} onClick={() => void sendQuestion([{ type: 'text', text: '继续回答' }])}>继续回答</button>}
            {latest?.role === 'user' && latest.metadata?.createdAt && !saveError && !errorText && !running && !saving && !sending.current && <button type='button' className='continue-reply quiet-control' disabled={locked || !connected} onClick={() => void retryQuestion()}>重试</button>}
            {saveError && <div className='conversation-error' role='alert'>{saveError}
              <div className='conversation-error-actions'><button type='button' className='quiet-control' disabled={locked} onClick={() => void persist(chat.messages)}>重新保存</button></div>
            </div>}
      </Thread>
    </AssistantRuntimeProvider>
  );
}
