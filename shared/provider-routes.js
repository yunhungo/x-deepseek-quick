/**
 * @created 2026-11-18
 * @description 校验可恢复的官网路由并移除登录与追踪参数
 * @author yunhungo
 */
export const providerName = (provider) =>
  provider.region ? `${provider.name} · ${provider.region}` : provider.name;

const privatePath = /(?:^|\/)(?:auth|api|accounts?|oauth2?|sso|callback|log-?in|log-?out|sign-?in|sign-?up|sign-?out)(?:\/|$)/i;
const conversationParams = new Set([
  'chatid', 'conversationid', 'sessionid', 'chat_id', 'conversation_id', 'session_id',
]);
const googleParams = new Set(['udm', 'q', 'aep', 'ntc', 'mtid', 'mstk']);

export function restorableUrl(provider, value) {
  if (typeof value !== 'string' || value.length > 8192) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== 'https:' || url.port || url.username || url.password ||
    !provider.hosts.includes(url.hostname) ||
    url.pathname.includes('%') || privatePath.test(url.pathname)
  ) return null;

  const google = provider.id === 'google-ai';
  if (google &&
      !['/ai', '/aimode'].includes(url.pathname) &&
      !(url.pathname === '/search' && url.searchParams.get('udm') === '50'))
    return null;

  const params = google ? googleParams : conversationParams;
  for (const key of new Set(url.searchParams.keys())) {
    if (!params.has(key.toLowerCase())) url.searchParams.delete(key);
  }
  if (!/^#\/[a-z\d/_-]+$/i.test(url.hash) || privatePath.test(url.hash.slice(1)))
    url.hash = '';
  return url.href;
}
