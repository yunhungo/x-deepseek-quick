/**
 * @created 2026-11-27
 * @description 在桌面本地窗口之间同步会话并通过原生客户端发送模型请求
 * @author yunhungo
 */
import { invoke } from '@tauri-apps/api/core';
import { fetch as nativeFetch } from '@tauri-apps/plugin-http';
import { createStore, del, entries, getMany, setMany } from 'idb-keyval';
import { useDesktopHost } from '../extension/chat-host.js';
import type { ChangeListener, StorageChange } from '../extension/chat-host.js';

const store = createStore('dsquick-workspace', 'history');
const channel = new BroadcastChannel('dsquick-workspace-changes');
const listeners = new Set<ChangeListener>();

function notify(changes: Record<string, StorageChange>) {
  for (const listener of listeners) listener(changes, 'local');
}
channel.onmessage = ({ data }) => notify(data);

function publish(changes: Record<string, StorageChange>) {
  notify(changes);
  channel.postMessage(changes);
}

useDesktopHost({
  storage: {
    // IndexedDB enforces the WebView's disk quota at transaction commit.
    QUOTA_BYTES: Infinity,
    async get(keys) {
      if (keys === null) return Object.fromEntries(await entries(store));
      const names = typeof keys === 'string' ? [keys] : keys;
      const values = await getMany(names, store);
      return Object.fromEntries(names.map((name, i) => [name, values[i]]));
    },
    async set(items) {
      const pairs = Object.entries(items);
      await setMany(pairs, store);
      publish(Object.fromEntries(pairs.map(([name, newValue]) => [name, { newValue }])));
    },
    async remove(key) {
      await del(key, store);
      publish({ [key]: {} });
    },
  },
  subscribe(listener) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  historyModifiersHeld: /Mac/.test(navigator.platform) ? () => invoke<boolean>('history_modifiers_held') : undefined,
  fetch: (input, init) => nativeFetch(input, { ...init, maxRedirections: 0 }),
});
