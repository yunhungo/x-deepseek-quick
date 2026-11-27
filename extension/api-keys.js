/**
 * @created 2026-11-26
 * @description 将聊天入口和对应 API Key 一并保存在扩展自己的 IndexedDB
 * @author yunhungo
 */
import { apiAccess, apiFetch, chatStore, watchApiAccess, watchStorage } from './chat-host.js';
import { chatIcon, isChatId, legacyChatId } from './workspace-service.js';
import { modelIdPattern, readModelPage } from './model-catalog.js';

export const apiProviders = {
  custom: { label: 'OpenAI Chat Completions', baseURL: '', preset: false, keyRequired: false },
  openai: { label: 'OpenAI Responses', baseURL: 'https://api.openai.com/v1', preset: false, keyRequired: true },
  anthropic: { label: 'Anthropic Messages', baseURL: 'https://api.anthropic.com/v1', preset: false, keyRequired: true },
  google: { label: 'Gemini API', baseURL: 'https://generativelanguage.googleapis.com/v1beta', preset: false, keyRequired: true },
  deepseek: { label: 'DeepSeek', baseURL: 'https://api.deepseek.com', preset: true, keyRequired: true },
  doubao: { label: '火山方舟', baseURL: 'https://ark.cn-beijing.volces.com/api/v3', preset: true, keyRequired: true },
};

/** @typedef {keyof typeof apiProviders} ProviderId */
/** @typedef {import('./model-catalog.js').DiscoveredModel} DiscoveredModel */
/** @typedef {{id: string, name?: string, iconSrc: string, model: string, catalog?: DiscoveredModel[], provider: ProviderId, baseURL?: string, secret: string, created: number}} ChatRecord */
// Older saved chats could omit the model and used these implicit defaults.
/** @type {Partial<Record<ProviderId, string>>} */
const legacyDefaults = { deepseek: 'deepseek-flash', doubao: 'doubao-seed-2-1-pro-260915' };
const storeName = 'chats';
const revisionKey = 'workspaceChatRevision';
const validSecret = /^[\x21-\x7e]{1,512}$/;
/** @type {Promise<IDBDatabase> | undefined} */
let database;

/** @param {unknown} value @returns {value is ProviderId} */
export function isProvider(value) {
  return typeof value === 'string' && Object.hasOwn(apiProviders, value);
}

/** @param {ProviderId} left @param {ProviderId} right */
export function sharesApiKey(left, right) {
  return left === right || ([left, right].every((provider) => provider === 'custom' || provider === 'openai'));
}

/**
 * @param {unknown} provider
 * @param {string} [value]
 */
export function resolveApiBaseURL(provider, value) {
  if (!isProvider(provider)) return '';
  if (apiProviders[provider].preset) return apiProviders[provider].baseURL;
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

/** @param {{provider: ProviderId, baseURL?: string} | undefined} saved @param {ProviderId} provider @param {string} address */
export function sameKeyEndpoint(saved, provider, address) {
  const target = resolveApiBaseURL(provider, address);
  return Boolean(target && saved && sharesApiKey(saved.provider, provider) &&
    resolveApiBaseURL(saved.provider, saved.baseURL) === target);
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
  const catalog = record.catalog ?? [];
  const model = record.model || (secret && legacyDefaults[provider]) || '';
  const title = catalog.find((item) => item.id === model)?.label || model || apiProviders[provider].label;
  return { id, provider, iconSrc, model, catalog, name: title, hasKey: Boolean(secret),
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

/** @param {ProviderId} provider @param {string} [key] */
function modelHeaders(provider, key) {
  if (provider === 'anthropic') return { 'x-api-key': key, 'anthropic-version': '2023-06-01' };
  if (provider === 'google') return { 'x-goog-api-key': key };
  return key ? { Authorization: `Bearer ${key}` } : undefined;
}

/**
 * @param {{id?: string, provider: ProviderId, baseURL?: string, secret: string}} values
 * @param {AbortSignal} signal
 */
export async function discoverModels({ id, provider, baseURL: address, secret }, signal) {
  const baseURL = requireApiBaseURL(provider, address);
  const { keyRequired } = apiProviders[provider];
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
    headers: modelHeaders(provider, key),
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
    let payload;
    try {
      payload = await response.json();
    } catch (cause) {
      if (cause instanceof SyntaxError) throw new Error('服务返回的模型列表格式不正确。');
      throw cause;
    }
    const { entries, cursor } = readModelPage(provider, payload);
    for (const entry of entries) if (!models.has(entry.id)) models.set(entry.id, entry);
    if (!cursor || cursors.has(cursor)) break;
    cursors.add(cursor);
    url.searchParams.set(provider === 'google' ? 'pageToken' : 'after_id', cursor);
  }
  return Array.from(models.values()).slice(0, 500);
}

/** @param {{id?: string, provider: ProviderId, baseURL?: string, model: string, catalog: DiscoveredModel[], iconSrc: string, secret: string, keyless?: boolean}} values */
export async function saveChat({ id, provider, baseURL: address, model, catalog, iconSrc, secret, keyless = false }) {
  const baseURL = requireApiBaseURL(provider, address);
  const { keyRequired } = apiProviders[provider];
  model = model.trim();
  secret = secret.trim();
  if (!modelIdPattern.test(model)) throw new Error('请选择模型或输入有效的模型 ID。');
  if ((secret || (!id && keyRequired)) && !validSecret.test(secret))
    throw new Error('请输入有效的 API Key。');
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
