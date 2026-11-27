/**
 * @created 2026-11-18
 * @description 将直接点击的站外链接转交原生新窗口处理器
 * @author yunhungo
 */
((sites, signInHosts) => {
  if (window !== window.top || location.protocol !== 'https:') return;
  const site = Object.values(sites).find((origins) => origins.includes(location.origin));
  if (!site) return;

  function routeExternalLink(event) {
    if (!event.isTrusted || event.defaultPrevented ||
        event.button !== (event.type === 'click' ? 0 : 1)) return;
    const anchor = event.composedPath().find((node) =>
      node instanceof HTMLAnchorElement && node.hasAttribute('href'));
    if (!anchor || anchor.hasAttribute('download')) return;

    let url;
    try {
      url = new URL(anchor.href, document.baseURI);
    } catch {
      return;
    }
    if (!['http:', 'https:'].includes(url.protocol)) return;
    const secure = url.protocol === 'https:' && !url.port;
    if (secure && signInHosts.includes(url.hostname)) return;
    const searchRedirect = sites['google-ai'].includes(url.origin) && url.pathname === '/url';
    if (site.includes(url.origin) && !searchRedirect) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    window.open(url.href, '_blank', 'noopener');
  }

  window.addEventListener('click', routeExternalLink, { capture: true });
  window.addEventListener('auxclick', routeExternalLink, { capture: true });
})
