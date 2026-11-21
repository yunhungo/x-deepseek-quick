/**
 * @created 2026-11-18
 * @description 按来源页复用官网会话并管理 DSQuick 创建的原生分屏
 * @author yunhungo
 */
export const selectionKey = (source) => `service:${source}`;
const indexKey = 'providerTabs';
const routeKey = ({ source, service }) => `providerRoute:${source}:${service}`;
const isSplit = (tab) => Number.isInteger(tab?.splitViewId) && tab.splitViewId >= 0;

export function createProviderSessions(api, providers, restorableUrl) {
  const storage = api.storage.session;
  let queue = Promise.resolve();
  function serialize(callback) {
    const operation = queue.then(callback);
    queue = operation.catch(() => {});
    return operation;
  }
  async function index() {
    return (await storage.get(indexKey))[indexKey] ?? {};
  }

  async function restorableWithPermission(provider, value) {
    const href = restorableUrl(provider, value);
    if (!href) return null;
    const { origin } = new URL(href);
    return await api.permissions.contains({ origins: [`${origin}/*`] }) ? href : null;
  }

  async function remember(entry, url) {
    const provider = providers.find(({ id }) => id === entry?.service);
    if (!provider) return;
    const href = await restorableWithPermission(provider, url);
    if (href) await storage.set({ [routeKey(entry)]: href });
  }

  api.tabs.onUpdated.addListener((id, change, tab) => {
    const url = change.url ?? (change.status === 'complete' ? tab.url : null);
    if (url && providers.some((provider) => restorableUrl(provider, url))) {
      serialize(async () => remember((await index())[id], url)).catch(() => {});
    }
  });
  api.tabs.onRemoved.addListener((id) => {
    serialize(async () => {
      const tabs = await index();
      const managed = Object.entries(tabs).filter(([key, entry]) =>
        Number(key) === id || entry.source === id);
      if (managed.length) {
        for (const [key] of managed) delete tabs[key];
        await storage.set({ [indexKey]: tabs });
      }
      await storage.remove([
        selectionKey(id),
        ...providers.map(({ id: service }) => routeKey({ source: id, service })),
      ]);
    }).catch(() => {});
  });

  async function findManaged(tabs, source, service, presentation) {
    for (const [id, entry] of Object.entries(tabs)) {
      if (entry.source !== source || entry.service !== service) continue;
      const mode = entry.presentation ?? 'tab';
      if (mode !== presentation) continue;
      const tab = await api.tabs.get(Number(id)).catch(() => null);
      if (tab) return tab;
      delete tabs[id];
    }
    return null;
  }

  async function ownedPartner(source, tabs) {
    if (!isSplit(source)) return null;
    const candidates = await api.tabs.query({ windowId: source.windowId });
    return candidates.find((tab) =>
      tab.id !== source.id && tab.splitViewId === source.splitViewId &&
      tabs[tab.id]?.source === source.id && tabs[tab.id]?.presentation === 'split');
  }

  async function focus(tab) {
    await api.tabs.update(tab.id, { active: true });
    await api.windows.update(tab.windowId, { focused: true });
  }

  async function openSplit(source, entry, url, tabs) {
    const partner = await ownedPartner(source, tabs);
    if (isSplit(source) && !partner) return null;
    if (partner && tabs[partner.id].service === entry.service) {
      if (!source.active) await focus(partner);
      return partner;
    }
    const candidate = await findManaged(tabs, entry.source, entry.service, 'split');
    if (partner) {
      await remember(tabs[partner.id], partner.url);
      await api.tabs.unsplit(source.splitViewId);
    }
    try {
      if (candidate && !isSplit(candidate) && candidate.windowId === source.windowId &&
          candidate.pinned === source.pinned && candidate.groupId === source.groupId) {
        const index = source.index - Number(candidate.index < source.index);
        if (candidate.index !== index) await api.tabs.move(candidate.id, { index });
        await api.tabs.createSplit([candidate.id, source.id]);
        if (!source.active) await focus(candidate);
        return candidate;
      }
      return await api.tabs.create({
        url,
        active: !source.active,
        index: source.index,
        windowId: source.windowId,
        pinned: source.pinned,
        splitWithTabId: source.id,
      });
    } catch (error) {
      // A failed replacement should leave the previous pane visible when possible.
      if (partner) await api.tabs.createSplit([partner.id, source.id]).catch(() => {});
      throw error;
    }
  }

  return {
    async sourceFor(tabId) {
      return (await index())[tabId]?.source ?? tabId;
    },
    closeSplit(source) {
      return serialize(async () => {
        if (typeof api.tabs.unsplit !== 'function') return;
        const tab = await api.tabs.get(source);
        if (await ownedPartner(tab, await index())) await api.tabs.unsplit(tab.splitViewId);
      });
    },
    open(source, service, presentation = 'tab') {
      return serialize(async () => {
        const provider = providers.find(({ id }) => id === service);
        if (!provider || service === 'deepseek') throw new Error('无效的服务');
        const tabs = await index();
        const entry = { source, service };
        const sourceTab = await api.tabs.get(source);
        const linkKey = routeKey(entry);
        const home = await restorableWithPermission(provider, (await storage.get(linkKey))[linkKey]);
        const url = home ?? provider.home;
        if (presentation === 'split') {
          if (typeof api.tabs.createSplit !== 'function') return { presentation: null };
          const splitTab = await openSplit(sourceTab, entry, url, tabs);
          if (!splitTab) return { presentation: null };
          await storage.set({ [indexKey]: { ...tabs, [splitTab.id]: { ...entry, presentation } } });
          return { presentation };
        }
        if (presentation !== 'tab') throw new Error('无效的打开方式');
        const tab = await findManaged(tabs, source, service, presentation);
        if (tab) {
          await remember(entry, tab.url);
          await focus(tab);
          return { presentation };
        }
        const opened = await api.tabs.create({ openerTabId: source, windowId: sourceTab.windowId, url });
        if (!Number.isInteger(opened?.id)) throw new Error('找不到已打开的官网标签页');
        await storage.set({ [indexKey]: { ...tabs, [opened.id]: { ...entry, presentation } } });
        return { presentation };
      });
    },
  };
}
