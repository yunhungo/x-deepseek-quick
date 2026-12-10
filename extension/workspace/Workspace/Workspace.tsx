/**
 * @created 2026-11-24
 * @description 为工作台组织会话历史、当前模型和 API 凭据
 * @author yunhungo
 */
import { watchStorage } from '@/extension/chat-host.js';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Connection } from '@/extension/workspace/config';
import { apiProviders, getChat, watchChats } from '@/extension/api-keys.js';
import { legacyChatId } from '@/extension/workspace-service.js';
import { historyPrefix, parseHistory, removeHistory } from '@/extension/workspace/conversation-history';
import type { HistoryRecord } from '@/extension/workspace/conversation-history';
import type { PageSource } from '@/extension/workspace/page-source';
import type { ComposerQuote } from '@/extension/workspace/quote-reply';
import './Workspace.scss';

export type Draft = { text: string; files: File[]; quotes?: ComposerQuote[] };

const Conversation = lazy(() => import('@/extension/workspace/Conversation/Conversation'));
type Profile = NonNullable<Awaited<ReturnType<typeof getChat>>>;

type HistoryRow = Pick<HistoryRecord, 'id' | 'title' | 'updated' | 'connection'>;

type Props = {
  profile: Profile;
  source: PageSource | null;
  history: HistoryRecord[] | null;
  toolbarActions: Element | null;
  configureInTab: () => void;
};

export function Workspace({ profile: initialProfile, source, history: initialHistory, toolbarActions, configureInTab }: Props) {
  const [profile, setProfile] = useState(initialProfile);
  const { id: profileId, provider, baseURL, hasKey, permitted } = profile;
  const preferred = useMemo(() => ({ provider, model: profile.model }), [provider, profile.model]);
  const configVersion = `${provider}:${baseURL}:${preferred.model}`;
  const activeKey = profileId === legacyChatId ? 'dsquick:activeConversation' : `dsquick:activeConversation:${profileId}`;
  const [history, setHistory] = useState(initialHistory ?? []);
  const [session, setSession] = useState(() => {
    let activeId: string | null = null;
    try {
      activeId = sessionStorage.getItem(activeKey);
    } catch {
      // The host's storage policy can disable session storage in the panel.
    }
    const saved = initialHistory?.find(({ id }) => id === activeId);
    return { id: saved?.id ?? crypto.randomUUID(), configVersion,
      model: saved?.connection.provider === provider ? saved.connection.model : preferred.model };
  });
  const drafts = useRef(new Map<string, Draft>());
  const [draftRows, setDraftRows] = useState<HistoryRow[]>([]);
  const focusComposer = useRef(false);
  const [historyError, setHistoryError] = useState(initialHistory ? '' : '暂时无法读取会话历史。');
  const entry = history.find(({ id }) => id === session.id);
  const ordered = useMemo(() => {
    const rows = new Map(draftRows.map((row) => [row.id, row]));
    for (const row of history) rows.set(row.id, row);
    return [...rows.values()].sort((a, b) =>
      Number(b.id === session.id) - Number(a.id === session.id) || b.updated - a.updated);
  }, [history, draftRows, session.id]);
  const connection = useMemo(() => ({
    provider,
    model: session.configVersion === configVersion ? session.model : preferred.model,
  }), [provider, session.configVersion, session.model, configVersion, preferred.model]);

  useEffect(() => {
    let generation = 0;
    async function refresh() {
      const current = ++generation;
      const next = await getChat(profileId).catch(() => null);
      if (current === generation && next) setProfile(next);
    }
    const unsubscribe = watchChats(refresh);
    void refresh();
    return () => { generation++; unsubscribe(); };
  }, [profileId]);

  useEffect(() => { document.title = profile.name; }, [profile.name]);

  useEffect(() => {
    try {
      sessionStorage.setItem(activeKey, session.id);
    } catch {
      // Conversation history is still available through extension storage.
    }
  }, [activeKey, session.id]);

  useEffect(() => {
    function storageChanged(changes: Record<string, chrome.storage.StorageChange>, area: string) {
      if (area !== 'local') return;
      const entries = Object.entries(changes).filter(([key]) => key.startsWith(historyPrefix));
      if (!entries.length) return;
      setHistory((previous) => {
        const records = new Map(previous.map((item) => [item.id, item]));
        for (const [key, change] of entries) {
          const saved = parseHistory(key, change.newValue);
          if (saved?.profileId === profileId) records.set(saved.id, saved);
          else records.delete(key.slice(historyPrefix.length));
        }
        return [...records.values()];
      });
    }
    return watchStorage(storageChanged);
  }, [profileId]);

  useEffect(() => {
    if (!focusComposer.current) return;
    focusComposer.current = false;
    document.querySelector('textarea')?.focus({ preventScroll: true });
  }, [session.id]);

  const persistedSession = Boolean(entry);
  const leaveSession = useCallback(() => {
    focusComposer.current = true;
    if (persistedSession) return;
    const draft = drafts.current.get(session.id);
    setDraftRows((previous) => {
      const rows = previous.filter((row) => row.id !== session.id);
      if (draft) rows.push({ id: session.id, connection, updated: Date.now(),
        title: draft.text.trim().slice(0, 64) || draft.files[0]?.name || draft.quotes?.[0]?.text.slice(0, 64) || '草稿' });
      return rows;
    });
  }, [connection, persistedSession, session.id]);

  const startNew = useCallback(() => {
    leaveSession();
    setSession({ id: crypto.randomUUID(), model: connection.model, configVersion });
  }, [configVersion, connection.model, leaveSession]);

  const changeModel = useCallback((choice: Connection) => {
    if (choice.provider === provider) setSession((current) => ({ ...current, model: choice.model, configVersion }));
  }, [configVersion, provider]);
  const rememberDraft = useCallback((draft: Draft) => {
    if (draft.text || draft.files.length || draft.quotes?.length) drafts.current.set(session.id, draft);
    else drafts.current.delete(session.id);
  }, [session.id]);
  const selectSession = useCallback((id: string) => {
    if (id === session.id) return;
    const saved = ordered.find((item) => item.id === id);
    if (!saved) return;
    leaveSession();
    setSession({ id, configVersion, model: saved.connection.provider === provider ? saved.connection.model : preferred.model });
  }, [configVersion, leaveSession, ordered, preferred.model, provider, session.id]);
  const deleteSession = useCallback(async (id: string) => {
    setHistoryError('');
    try {
      await removeHistory(id);
      drafts.current.delete(id);
      setDraftRows((rows) => rows.filter((row) => row.id !== id));
      setHistory((current) => current.filter((item) => item.id !== id));
      if (id === session.id) startNew();
    } catch {
      setHistoryError('未能删除会话，请重试。');
    }
  }, [session.id, startNew]);

  return (
    <main className='workspace'>
      <Suspense fallback={<p className='workspace-loading muted' role='status'>正在打开对话…</p>}>
        <Conversation key={session.id} id={session.id} entry={entry} connection={connection}
          profile={profile} connected={Boolean(connection.model && permitted && (hasKey || !apiProviders[provider].keyRequired))}
          preferred={preferred} source={source} toolbarActions={toolbarActions} history={ordered} historyError={historyError}
          initialDraft={drafts.current.get(session.id)} onDraftChange={rememberDraft}
          onModelChange={changeModel} onOpenSettings={configureInTab}
          onNew={startNew} onSelect={selectSession} onDelete={deleteSession} />
      </Suspense>
    </main>
  );
}
