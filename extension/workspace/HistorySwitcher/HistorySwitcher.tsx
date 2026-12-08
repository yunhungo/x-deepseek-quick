/**
 * @created 2026-11-27
 * @description 在当前 API 聊天内按住快捷键预览历史会话，松手或点击确认
 * @author yunhungo
 */
import { nativeHistoryModifiers } from '@/extension/chat-host.js';
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isMacShortcutPlatform as mac } from '@/extension/workspace/shortcut-platform';
import { WorkspaceDialog } from '@/extension/workspace/WorkspaceDialog/WorkspaceDialog';
import './HistorySwitcher.scss';

type Row = { id: string; title: string };
type Cycle = { rows: Row[]; index: number };
type Props = {
  current: string;
  history: Row[];
  locked: boolean;
  toolbar: Element | null;
  onSelect: (id: string) => void;
  onNew: () => void;
};

export const HistorySwitcher = memo(function HistorySwitcher({ current, history, locked, toolbar, onSelect, onNew }: Props) {
  const [cycle, setCycle] = useState<Cycle | null>(null);
  const active = useRef<Cycle | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const state = useRef({ current, history, locked, onSelect, onNew });
  useLayoutEffect(() => { state.current = { current, history, locked, onSelect, onNew }; });

  function update(next: Cycle | null) {
    active.current = next;
    setCycle(next);
  }
  function finish(id?: string) {
    if (!active.current) return;
    update(null);
    const latest = state.current;
    if (id && !latest.locked && latest.history.some((row) => row.id === id) && id !== latest.current) {
      latest.onSelect(id);
    }
  }

  useEffect(() => {
    const parentWindow = toolbar?.ownerDocument.defaultView;
    const windows = parentWindow && parentWindow !== window ? [window, parentWindow] : [window];
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey ||
          (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)) return;
      if (window.frameElement?.closest('[hidden]') || toolbar?.closest('[hidden]') ||
          toolbar?.ownerDocument.querySelector('dialog[open]') ||
          (!active.current && document.querySelector('dialog[open], [role="dialog"][data-state="open"], [role="menu"][data-state="open"]'))) return;
      const key = event.key.toLowerCase();
      const start = key === 'j' && !event.shiftKey;
      if (!start && !(key === 'l' && event.shiftKey === mac)) return;
      event.preventDefault();
      event.stopPropagation();
      const latest = state.current;
      if (latest.locked) return;
      if (start) {
        if (!event.repeat) { finish(); latest.onNew(); }
        return;
      }
      const previous = active.current;
      const rows = previous?.rows ?? [
        latest.history.find((row) => row.id === latest.current) ?? { id: latest.current, title: '新对话' },
        ...latest.history.filter((row) => row.id !== latest.current),
      ];
      update({ rows, index: ((previous?.index ?? 0) + 1) % rows.length });
    }
    function keyup(event: KeyboardEvent) {
      const selected = active.current;
      if (selected && (mac ? ['Meta', 'Shift'].includes(event.key) : event.key === 'Control')) {
        event.preventDefault();
        finish(selected.rows[selected.index].id);
      }
    }
    function cancel() { finish(); }
    function visibility() { if (document.hidden) cancel(); }
    for (const target of windows) {
      target.addEventListener('keydown', keydown, true);
      target.addEventListener('keyup', keyup, true);
    }
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      for (const target of windows) {
        target.removeEventListener('keydown', keydown, true);
        target.removeEventListener('keyup', keyup, true);
      }
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [toolbar]);

  const open = Boolean(cycle);
  useEffect(() => {
    const held = nativeHistoryModifiers();
    if (!open || !held) return;
    let cancelled = false;
    let timer: number;
    async function check(read: () => Promise<boolean>) {
      const down = await read().catch(() => null);
      if (cancelled || !active.current || down === null) return;
      if (down) timer = window.setTimeout(() => { void check(read); }, 65);
      else if (document.hasFocus()) finish(active.current.rows[active.current.index].id);
      else finish();
    }
    void check(held);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [open]);

  useLayoutEffect(() => {
    list.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
  }, [cycle]);

  return cycle && <WorkspaceDialog className='history-switch' label='切换会话' onDismiss={() => finish()}>
    <h2>切换会话</h2>
    <div className='history-switch-list' ref={list}>
      {cycle.rows.map((row, index) => <button key={row.id} type='button' title={row.title}
        aria-pressed={index === cycle.index} onClick={() => finish(row.id)}>
        <span>{row.title}</span>{row.id === current && <small>当前</small>}
      </button>)}
    </div>
  </WorkspaceDialog>;
});
