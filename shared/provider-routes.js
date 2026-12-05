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
const maxRouteLength = 8192;

// Built-in shared providers use this contract. Desktop-only Google AI Mode has its own route policy.
export function restorableUrl(provider, value) {
  if (typeof value !== 'string' || value.length > maxRouteLength) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.href.length > maxRouteLength || url.protocol !== 'https:' || url.port || url.username || url.password ||
    !provider.hosts.includes(url.hostname) ||
    url.pathname.includes('%') || privatePath.test(url.pathname)
  ) return null;

  const params = new URLSearchParams();
  for (const [key, value] of url.searchParams) {
    if (conversationParams.has(key.toLowerCase())) params.append(key, value);
  }
  url.search = params.toString();
  if (!/^#\/[a-z\d/_-]+$/i.test(url.hash) || privatePath.test(url.hash.slice(1)))
    url.hash = '';
  return url.href.length <= maxRouteLength ? url.href : null;
}
