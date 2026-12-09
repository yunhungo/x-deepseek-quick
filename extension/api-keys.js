/**
 * @created 2026-11-26
 * @description 将聊天入口和对应 API Key 一并保存在扩展自己的 IndexedDB
 * @author yunhungo
 */
import { apiAccess, apiFetch, chatStore, watchApiAccess, watchStorage } from './chat-host.js';
import { chatIcon, isChatId, legacyChatId } from './workspace-service.js';
import { mergeModelCatalog, modelIdPattern, modelListProtocols, normalizeManualModels, readModelPage } from './model-catalog.js';
import { normalizePricing } from './model-pricing.js';
import { apiProviders, isProvider } from './api-providers.js';

export { apiProviders, isProvider };

/** @typedef {import('./api-providers.js').ProviderId} ProviderId */
/** @typedef {import('./model-catalog.js').DiscoveredModel} DiscoveredModel */
/** @typedef {import('./model-pricing.js').ModelPricing} ModelPricing */
/** @typedef {{id: string, name?: string, iconSrc: string, model: string, catalog?: DiscoveredModel[],
 * manualModels?: string[], pricing?: Record<string, ModelPricing>, provider: ProviderId, baseURL?: string,
 * secret: string, created: number}} ChatRecord */
const storeName = 'chats';
const revisionKey = 'workspaceChatRevision';
const validSecret = /^[\x21-\x7e]{1,512}$/;
const xrouterVirtualKey = /^xr_[A-Za-z0-9_-]{43}$/;
/** @type {Promise<IDBDatabase> | undefined} */
let database;

/** @param {ProviderId} left @param {ProviderId} right */
export function sharesApiKey(left, right) {
  return left === right || (isProvider(left) && isProvider(right) && apiProviders[left].keyFamily === apiProviders[right].keyFamily);
}

/**
 * @param {unknown} provider
 * @param {string} [value]
 */
export function resolveApiBaseURL(provider, value) {
  if (!isProvider(provider)) return '';
  if (apiProviders[provider].fixedBaseURL) return apiProviders[provider].baseURL;
  if (!value || value.length > 1024) return '';
  try {
    const url = new URL(value.trim());
    const local = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
    if ((!local && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) return '';
    return url.origin + url.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

/** @param {{provider: ProviderId, baseURL?: string, secret?: string, hasXRouterKey?: boolean} | undefined} saved
 * @param {ProviderId} provider @param {string} address */
export function sameKeyEndpoint(saved, provider, address) {
  const target = resolveApiBaseURL(provider, address);
  if (!target || !saved || resolveApiBaseURL(saved.provider, saved.baseURL) !== target) return false;
  if (sharesApiKey(saved.provider, provider)) return true;
  const changesGatewayProtocol = (saved.provider === 'custom' && provider === 'anthropic') ||
    (saved.provider === 'anthropic' && provider === 'custom');
  return changesGatewayProtocol && (saved.hasXRouterKey === true || xrouterVirtualKey.test(saved.secret ?? ''));
}

/** @param {ProviderId} provider @param {string} [value] */
function requireApiBaseURL(provider, value) {
  if (!isProvider(provider)) throw new Error('请选择 API 服务。');
  const baseURL = resolveApiBaseURL(provider, value);
  if (!baseURL) throw new Error('请输入有效的 API Base URL。远程地址须使用 HTTPS。');
  return baseURL;
}

function upgrade(request, event, preferences) {
  const db = request.result;
  const target = db.createObjectStore(storeName, { keyPath: 'id' });
  const previous = [];
  let hadLegacyState = false;
  const storedConnection = preferences.workspaceConnection;
  const provider = isProvider(storedConnection?.provider) ? storedConnection.provider : 'deepseek';

  function migrate() {
    const primary = previous.find((key) => key.provider === provider && key.active) ??
      (!storedConnection ? previous.find((key) => key.active) ?? previous[0] : undefined);
    const rememberedName = typeof preferences.workspaceName === 'string' && preferences.workspaceName.trim().slice(0, 32);
    const rememberedOrder = Array.isArray(preferences.providerOrder) && preferences.providerOrder.includes(legacyChatId);
    for (const [index, key] of previous.entries()) {
      target.put({
        id: key === primary ? legacyChatId : `workspace:${key.id}`,
        provider: key.provider,
        name: (key === primary && rememberedName) || key.name,
        iconSrc: chatIcon(key === primary ? preferences.workspaceIcon : undefined),
        secret: key.secret,
        created: index,
        model: key.model || (key === primary && modelIdPattern.test(storedConnection?.model ?? '') ? storedConnection.model : ''),
      });
    }
    if (!primary && (hadLegacyState || storedConnection || rememberedName || preferences.workspaceIcon ||
        preferences.defaultProvider === legacyChatId || rememberedOrder)) {
      target.put({ id: legacyChatId, name: rememberedName || '聊天', iconSrc: chatIcon(preferences.workspaceIcon),
        provider, model: modelIdPattern.test(storedConnection?.model ?? '') ? storedConnection.model : '', secret: '', created: 0 });
    }
  }

  if (event.oldVersion === 0) {
    migrate();
    return;
  }
  const old = request.transaction.objectStore('keys').openCursor();
  old.onsuccess = () => {
    const cursor = old.result;
    if (!cursor) {
      migrate();
      db.deleteObjectStore('keys');
      return;
    }
    const service = cursor.key;
    if (isProvider(service)) {
      hadLegacyState = true;
      for (const key of cursor.value?.keys ?? []) {
        previous.push({ ...key, provider: service, active: key.id === cursor.value.activeId });
      }
    }
    cursor.continue();
  };
}

/** @returns {Promise<IDBDatabase>} */
function openDatabase() {
  database ??= chatStore().get(['workspaceConnection', 'workspaceName', 'workspaceIcon', 'defaultProvider', 'providerOrder'])
    .then((preferences) => new Promise((resolve, reject) => {
      const request = indexedDB.open('dsquick-api-keys', 2);
      request.onupgradeneeded = (event) => upgrade(request, event, preferences);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); database = undefined; };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    })).catch((error) => {
      database = undefined;
      throw error;
    });
  return database;
}

/**
 * @template T
 * @param {IDBTransactionMode} mode
 * @param {(store: IDBObjectStore, done: (result: T) => void) => void} get
 * @returns {Promise<T>}
 */
async function inStore(mode, get) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, mode);
    let result;
    get(transaction.objectStore(storeName), (value) => { result = value; });
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () => reject(transaction.error ?? new Error('无法保存聊天，请重试。'));
  });
}

/** @param {ChatRecord} record */
function publicProfile(record) {
  const { id, provider, iconSrc, secret } = record;
  const discoveredModels = record.catalog ?? [];
  const manualModels = normalizeManualModels(record.manualModels);
  const pricing = normalizePricing(record.pricing);
  const catalog = mergeModelCatalog(provider, discoveredModels, manualModels);
  const model = record.model || (secret && apiProviders[provider].legacyModel) || '';
  const title = catalog.find((item) => item.id === model)?.label || model || apiProviders[provider].label;
  return { id, provider, iconSrc, model, catalog, discoveredModels, manualModels, pricing, name: title, hasKey: Boolean(secret),
    hasXRouterKey: xrouterVirtualKey.test(secret),
    baseURL: resolveApiBaseURL(provider, record.baseURL) };
}

/** @returns {Promise<ChatRecord[]>} */
function records() {
  return inStore('readonly', (store, done) => {
    const request = store.getAll();
    request.onsuccess = () => done(request.result);
  });
}

export async function listChats() {
  const seen = new Map();
  return (await records()).sort((left, right) => left.created - right.created).map((record) => {
    const profile = publicProfile(record);
    const count = (seen.get(profile.name) ?? 0) + 1;
    seen.set(profile.name, count);
    return count === 1 ? profile : { ...profile, name: `${profile.name} · ${count}` };
  });
}

/** @param {string} id @returns {Promise<ChatRecord | undefined>} */
function recordById(id) {
  if (!isChatId(id)) return Promise.resolve(undefined);
  return inStore('readonly', (store, done) => {
    const request = store.get(id);
    request.onsuccess = () => done(request.result);
  });
}

/** @param {string} id */
export async function getChat(id) {
  const record = await recordById(id);
  if (!record) return null;
  const profile = publicProfile(record);
  return { ...profile, permitted: Boolean(profile.baseURL && await apiAccess(profile.baseURL, false)) };
}

/** @param {ProviderId} provider @param {string} id @param {string} expectedBaseURL */
export async function loadApiConnection(provider, id, expectedBaseURL) {
  const record = await recordById(id);
  if (!record || record.provider !== provider || (!record.secret && apiProviders[provider].keyRequired)) return null;
  const baseURL = resolveApiBaseURL(provider, record.baseURL);
  if (!baseURL || baseURL !== expectedBaseURL || !await apiAccess(baseURL, false)) return null;
  return { baseURL, apiKey: record.secret };
}

/** @param {string} baseURL */
async function authorize(baseURL) {
  if (!await apiAccess(baseURL, true)) throw new Error('请允许扩展访问该 API 地址。');
}

/**
 * @param {{id?: string, provider: ProviderId, baseURL?: string, secret: string}} values
 * @param {AbortSignal} signal
 */
export async function discoverModels({ id, provider, baseURL: address, secret }, signal) {
  const baseURL = requireApiBaseURL(provider, address);
  const { keyRequired, modelList } = apiProviders[provider];
  const discovery = modelListProtocols[modelList];
  const typedKey = secret.trim();
  if ((typedKey || (!id && keyRequired)) && !validSecret.test(typedKey))
    throw new Error('请输入有效的 API Key。');
  await authorize(baseURL);
  signal.throwIfAborted();
  const saved = !typedKey && id ? await recordById(id) : undefined;
  const sameEndpoint = sameKeyEndpoint(saved, provider, baseURL);
  const key = typedKey || (sameEndpoint ? saved.secret : '');
  if (!key && (keyRequired || (id && saved?.secret))) throw new Error('请输入此服务的 API Key。');

  const url = new URL(`${baseURL}/models`);
  const options = {
    headers: discovery.headers(key),
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
  };
  const models = new Map();
  const cursors = new Set();
  for (let page = 0; page < 10 && models.size < 500; page++) {
    const response = await apiFetch(url.href, options);
    if (response.status === 401 || response.status === 403) throw new Error('API Key 无效或没有查询模型的权限。');
    if (response.status === 404) throw new Error('这个地址未提供模型列表，可手动输入模型 ID。');
    if (!response.ok) throw new Error(`获取模型失败（HTTP ${response.status}）。`);
    /** @type {unknown} */
    let payload;
    try {
      payload = await response.json();
    } catch (cause) {
      if (cause instanceof SyntaxError) throw new Error('服务返回的模型列表格式不正确。');
      throw cause;
    }
    const { entries, cursor } = readModelPage(provider, payload);
    for (const entry of entries) if (!models.has(entry.id)) models.set(entry.id, entry);
    if (!discovery.cursorParameter || !cursor || cursors.has(cursor)) break;
    cursors.add(cursor);
    url.searchParams.set(discovery.cursorParameter, cursor);
  }
  return Array.from(models.values()).slice(0, 500);
}

/** @param {{id?: string, provider: ProviderId, baseURL?: string, model: string, catalog: DiscoveredModel[],
 * manualModels?: string[], pricing?: Record<string, ModelPricing>, iconSrc: string, secret: string, keyless?: boolean}} values */
export async function saveChat({ id, provider, baseURL: address, model, catalog, manualModels, pricing, iconSrc, secret, keyless = false }) {
  const baseURL = requireApiBaseURL(provider, address);
  const { keyRequired } = apiProviders[provider];
  model = model.trim();
  secret = secret.trim();
  if (!modelIdPattern.test(model)) throw new Error('请选择模型或输入有效的模型 ID。');
  if ((secret || (!id && keyRequired)) && !validSecret.test(secret))
    throw new Error('请输入有效的 API Key。');
  const prices = pricing === undefined ? undefined : normalizePricing(pricing, true);
  await authorize(baseURL);
  const chatId = id ?? `workspace:${crypto.randomUUID()}`;
  const saved = await inStore('readwrite', (store, done) => {
    const request = store.get(chatId);
    request.onsuccess = () => {
      const previous = request.result;
      if (id && !previous) { done(false); return; }
      const sameConnection = sameKeyEndpoint(previous, provider, baseURL);
      const key = secret || (sameConnection ? previous.secret : '');
      if (!key && (keyRequired || (previous?.secret && !keyless))) { done(false); return; }
      store.put({ id: chatId, provider, baseURL, model, catalog, iconSrc: chatIcon(iconSrc), secret: key,
        manualModels: normalizeManualModels(manualModels ?? previous?.manualModels),
        pricing: prices ?? normalizePricing(previous?.pricing),
        created: previous?.created ?? Date.now() });
      done(true);
    };
  });
  if (!saved) throw new Error('请输入此服务的 API Key。');
  await chatStore().set({ [revisionKey]: crypto.randomUUID() }).catch(() => {});
  return chatId;
}

/** @param {() => void} refresh */
export function watchChats(refresh) {
  const changed = (changes, area) => {
    if (area === 'local' && changes[revisionKey]) refresh();
  };
  const stopStorage = watchStorage(changed);
  const stopPermissions = watchApiAccess(refresh);
  return () => { stopStorage(); stopPermissions(); };
}
