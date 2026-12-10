/**
 * @created 2026-11-24
 * @description 将现有 AI SDK 会话接入 assistant-ui 运行时和本地历史
 * @author yunhungo
 */
import { chatStore } from '@/extension/chat-host.js';
import { AssistantRuntimeProvider, useExternalStoreRuntime, CompositeAttachmentAdapter, SimpleImageAttachmentAdapter, SimpleTextAttachmentAdapter } from '@assistant-ui/react';
import { useChat } from '@ai-sdk/react';
import { isToolUIPart, lastAssistantMessageIsCompleteWithApprovalResponses } from 'ai';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createTransport } from '@/extension/workspace/agent';
import type { WorkspaceMessage } from '@/extension/workspace/agent';
import { supportsFastMode, supportsWebSearch, thinkingLevels } from '@/extension/workspace/config';
import type { Connection, ServiceTier, ThinkingLevel } from '@/extension/workspace/config';
import type { DiscoveredModel } from '@/extension/model-catalog.js';
import { messageQuotesSchema, saveHistory } from '@/extension/workspace/conversation-history';
import type { HistoryRecord, MessageQuote } from '@/extension/workspace/conversation-history';
import type { Draft } from '@/extension/workspace/Workspace/Workspace';
import type { PageSource } from '@/extension/workspace/page-source';
import { ChatComposer } from '@/extension/workspace/ChatComposer/ChatComposer';
import { Thread } from '@/extension/workspace/Thread/Thread';
import { HistorySwitcher } from '@/extension/workspace/HistorySwitcher/HistorySwitcher';
import { ConversationSidebar } from '@/extension/workspace/ConversationSidebar/ConversationSidebar';
import { ToolActivity } from '@/extension/workspace/ToolActivity/ToolActivity';
import { WorkspaceIcon } from '@/extension/workspace/WorkspaceIcon/WorkspaceIcon';
import { WorkspacePopover } from '@/extension/workspace/WorkspacePopover/WorkspacePopover';
import type { ModelPricing } from '@/extension/workspace/pricing';
import { createTranscript, outgoingParts, retryQuestionMessages, toThreadMessage, transcript } from '@/extension/workspace/chat-transcript';
import { lastUserIndex } from '@/extension/workspace/request-context';
import { appendQuote, maxQuotes } from '@/extension/workspace/quote-reply';
import type { ComposerQuote } from '@/extension/workspace/quote-reply';
import { clearQuoteJumpHighlight, jumpToQuotedSource } from '@/extension/workspace/quote-jump';
import { aggregateSessionUsage, completedReplyUsage } from '@/extension/workspace/session-usage';
import { failPendingSearchSteps, hasSearchActivity } from '@/extension/workspace/search-activity';
import { createStreamSpeed } from '@/extension/workspace/stream-speed';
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
  const [searchEnabled, setSearchEnabled] = useState(entry?.webSearch ?? true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [restoredDraft] = useState(initialDraft);
  const [quotes, setQuotes] = useState<ComposerQuote[]>(() => initialDraft?.quotes ?? []);
  const [quoteJump, setQuoteJump] = useState<{ quote: MessageQuote } | null>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const jumpToQuote = useCallback((quote: MessageQuote) => {
    setQuoteJump({ quote });
  }, []);
  useLayoutEffect(() => {
    const transcript = transcriptRef.current;
    if (!transcript || !quoteJump) return;
    // The viewport must stop following the bottom before opening a collapsed source changes its height.
    if (!jumpToQuotedSource(transcript, quoteJump.quote, () => setQuoteJump(null))) setQuoteJump(null);
    return clearQuoteJumpHighlight;
  }, [id, quoteJump]);
  const addQuote = useCallback((quote: MessageQuote) => {
    const candidate = { ...quote, id: crypto.randomUUID() };
    setQuotes((previous) => appendQuote(previous, candidate));
    composerInput.current?.focus({ preventScroll: true });
  }, []);
  const removeQuote = useCallback((id: string) => {
    setQuotes((previous) => previous.filter((quote) => quote.id !== id));
    composerInput.current?.focus({ preventScroll: true });
  }, []);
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
  const canSearch = supportsWebSearch(connection);
  const webSearch = canSearch && searchEnabled;
  const currentRequest = useMemo(() => ({
    connection, source, effort, serviceTier, webSearch, usePageSelection: false, keyId: profile.id, baseURL: profile.baseURL,
  }), [connection, source, effort, serviceTier, webSearch, profile.id, profile.baseURL]);
  const request = useRef(currentRequest);
  useLayoutEffect(() => { request.current = currentRequest; }, [currentRequest]);
  const [{ transport, speed }] = useState(() => {
    const telemetry = createStreamSpeed(completedReplies);
    return { transport: createTransport(() => request.current, telemetry), speed: telemetry };
  });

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
  function captureCompletedReplies(messages: WorkspaceMessage[], discardSpeed = false) {
    const next = completedReplyUsage(messages);
    speed.setHistory(next, discardSpeed);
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
      const steps = last?.metadata?.searchSteps;
      const searchSteps = failPendingSearchSteps(steps);
      let failure = isError ? requestFailure.current : '';
      if (!hasAnswer && !hasTools && !outcome) failure = '服务没有返回正文，可以重试或更换模型。';
      if (last?.role === 'assistant' && !hasAnswer && !hasReasoning && !hasSearchActivity(last.metadata) && (outcome || failure)) {
        messages = messages.slice(0, -1);
        last = messages.at(-1);
      }
      if (last && (outcome || failure || searchSteps !== steps)) {
        const updated: WorkspaceMessage = { ...last, metadata: { ...last.metadata,
          ...(searchSteps !== steps && { searchSteps }),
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
  // Background checkpoints can update stored history while navigation is locked.
  const [navigation, setNavigation] = useState(() => ({ history, onNew, onSelect, onDelete }));
  if (!running && (navigation.history !== history || navigation.onNew !== onNew ||
    navigation.onSelect !== onSelect || navigation.onDelete !== onDelete)) {
    setNavigation({ history, onNew, onSelect, onDelete });
  }
  const latest = chat.messages.at(-1);
  const receiving = latest?.role === 'assistant' && (hasSearchActivity(latest.metadata) || latest.parts.some((part) =>
    (part.type === 'text' || part.type === 'reasoning') && part.text.trim()));
  const messagesForActions = useRef(chat.messages);
  useLayoutEffect(() => { messagesForActions.current = chat.messages; }, [chat.messages]);
  // A hard close can pre-empt asynchronous storage. Checkpoint the visible response while it streams.
  useLayoutEffect(() => {
    activeSnapshot.current = () => {
      const last = chat.messages.at(-1);
      if (!running || !receiving || last?.role !== 'assistant') return;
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
  const [renderTranscript] = useState(createTranscript);
  const visible = useMemo(() => renderTranscript(chat.messages), [chat.messages, renderTranscript]);
  const changeSearch = useCallback((enabled: boolean) => {
    if (enabled) transport.resetSearchCapability();
    setSearchEnabled(enabled);
    void persist(messagesForActions.current, enabled);
  }, [persist, transport]);
  const openSettingsFromHistory = useCallback(() => {
    setHistoryOpen(false);
    onOpenSettings();
  }, [onOpenSettings]);
  async function sendQuestion(parts: WorkspaceMessage['parts'], pendingQuotes?: ComposerQuote[]) {
    if (!parts.length || !connected || locked || sending.current) return;
    sending.current = true;
    try {
      const attachedQuotes = messageQuotesSchema.parse(pendingQuotes);
      const submitted: WorkspaceMessage = { id: crypto.randomUUID(), role: 'user', parts,
        metadata: { createdAt: Date.now(), ...(attachedQuotes?.length && { quotes: attachedQuotes }) } };
      if (attachedQuotes?.length) setQuotes([]);
      const next = [...chat.messages, submitted];
      if (await persist(next)) await chat.sendMessage(submitted);
      else chat.setMessages(next);
    } finally { sending.current = false; }
  }
  const adapters = useMemo(() => ({
    attachments,
    threadList: {
      threadId: id,
      threads: navigation.history.map(({ id, title }) => ({ id, title, status: 'regular' as const })),
      onSwitchToThread: (threadId: string) => {
        setHistoryOpen(false);
        navigation.onSelect(threadId);
      },
      onSwitchToNewThread: () => {
        setHistoryOpen(false);
        navigation.onNew();
      },
      onDelete: navigation.onDelete,
    },
  }), [id, navigation]);
  const runtime = useExternalStoreRuntime({
    messages: visible,
    convertMessage: toThreadMessage,
    isRunning: running,
    isSendDisabled: !connected || locked,
    onNew: async (message) => {
      const text = message.content.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n').trim();
      await sendQuestion(outgoingParts(text, message.attachments ?? []), quotes);
    },
    onCancel: chat.stop,
    adapters,
  });
  const updatedTimes = useMemo(() => new Map(navigation.history.map((row) => [row.id, row.updated])), [navigation.history]);
  const sidebar = { updatedTimes, locked, error: historyError, onSettings: onOpenSettings };

  const lastQuestionIndex = lastUserIndex(chat.messages);
  const errorText = running ? '' : chat.error?.message || latest?.metadata?.failure ||
    (incomplete === 'interrupted' ? '回复中断了。' : incomplete === 'filtered' ? '服务过滤了本轮回复。' : '');
  async function retryQuestion() {
    if (lastQuestionIndex < 0 || locked || !connected || sending.current) return;
    sending.current = true;
    try {
      const next = retryQuestionMessages(chat.messages, lastQuestionIndex);
      if (!await persist(next)) return;
      chat.setMessages(next);
      captureCompletedReplies(next, true);
      await chat.regenerate();
    } finally { sending.current = false; }
  }

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <HistorySwitcher current={id} history={navigation.history} toolbar={toolbarActions}
        locked={locked || Boolean(saveError)} onSelect={navigation.onSelect} onNew={navigation.onNew} />
      <ConversationSidebar profile={profile} {...sidebar} />
      <Thread pricing={profile.pricing} onOpenSettings={onOpenSettings} onQuote={addQuote} onJumpQuote={jumpToQuote} transcriptRef={transcriptRef}
        quoteJumpActive={Boolean(quoteJump)} quoteDisabled={locked || !connected || quotes.length >= maxQuotes} toolbar={
        <header className='conversation-bar' data-tauri-drag-region>
          <WorkspacePopover open={historyOpen} onOpenChange={setHistoryOpen} className='history-popover' label='会话'
            side='bottom' trigger={{ className: 'history-open quiet-control', children: <><WorkspaceIcon name='open' />会话</> }}>
            <ConversationSidebar {...sidebar} onSettings={openSettingsFromHistory} />
          </WorkspacePopover>
        </header>
      } composer={
          <ChatComposer profileId={profile.id} toolbarActions={toolbarActions} connection={connection} preferred={preferred}
            catalog={profile.catalog} levels={levels} effort={effort} connected={connected}
            canAccelerate={canAccelerate} serviceTier={serviceTier} onServiceTierChange={setServiceTier}
            canSearch={canSearch} webSearch={webSearch} onSearchChange={changeSearch}
            locked={locked} running={running} onSettings={onOpenSettings}
            initialDraft={restoredDraft} onDraftChange={onDraftChange} quotes={quotes} onRemoveQuote={removeQuote} inputRef={composerInput}
            onJumpQuote={jumpToQuote}
            onModelChange={onModelChange} onEffortChange={setEffort} sessionUsage={sessionUsage} speed={speed} />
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
