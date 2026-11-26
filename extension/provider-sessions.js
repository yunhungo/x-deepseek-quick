/**
 * @created 2026-11-18
 * @description 按来源页复用豆包官网标签页和最近会话链接
 * @author yunhungo
 */
export const selectionKey = (source) => `service:${source}`;
const indexKey = 'providerTabs';
const routeKey = ({ source, service }) => `providerRoute:${source}:${service}`;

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

  async function findManaged(tabs, source, service) {
    for (const [id, entry] of Object.entries(tabs)) {
      if (entry.source !== source || entry.service !== service) continue;
      const tab = await api.tabs.get(Number(id)).catch(() => null);
      if (!tab) delete tabs[id];
      else if (entry.presentation !== 'split' && !(tab.splitViewId >= 0)) return tab;
    }
    return null;
  }

  async function focus(tab) {
    await api.tabs.update(tab.id, { active: true });
    await api.windows.update(tab.windowId, { focused: true });
  }

  return {
    async sourceFor(tabId) {
      const entry = (await index())[tabId];
      return providers.some(({ id }) => id === entry?.service) ? entry.source : tabId;
    },
    open(source, service) {
      return serialize(async () => {
        const provider = providers.find(({ id }) => id === service);
        if (!provider || service === 'deepseek') throw new Error('无效的服务');
        const tabs = await index();
        const entry = { source, service };
        const sourceTab = await api.tabs.get(source);
        const linkKey = routeKey(entry);
        const home = await restorableWithPermission(provider, (await storage.get(linkKey))[linkKey]);
        const url = home ?? provider.home;
        const tab = await findManaged(tabs, source, service);
        if (tab) {
          await remember(entry, tab.url);
          await focus(tab);
          return;
        }
        const opened = await api.tabs.create({ openerTabId: source, windowId: sourceTab.windowId, url });
        if (!Number.isInteger(opened?.id)) throw new Error('找不到已打开的官网标签页');
        tabs[opened.id] = entry;
        await storage.set({ [indexKey]: tabs });
      });
    },
  };
}
