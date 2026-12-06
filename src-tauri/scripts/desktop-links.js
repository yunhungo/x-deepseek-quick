/**
 * @created 2026-11-18
 * @description 根据可信的点击事件将桌面外链交给原生处理器
 * @author yunhungo
 */
((sites, signInHosts, workspaceUrl) => {
  if (window !== window.top) return;
  const site = location.protocol === 'https:' &&
    Object.values(sites).find((origins) => origins.includes(location.origin));
  const workspace = workspaceUrl && location.href.split(/[?#]/, 1)[0] === workspaceUrl;
  if (!site && !workspace) return;

  function routeExternalLink(event) {
    if (!event.isTrusted || event.defaultPrevented ||
        event.button !== (event.type === 'click' ? 0 : 1)) return;
    const anchor = event.composedPath().find((node) =>
      node instanceof HTMLAnchorElement && node.hasAttribute('href'));
    if (!anchor || anchor.hasAttribute('download')) return;

    if (workspace && anchor.target.toLowerCase() !== '_blank') return;

    let url;
    try {
      url = new URL(anchor.href, document.baseURI);
    } catch {
      return;
    }
    if (!['http:', 'https:'].includes(url.protocol)) return;
    const secure = url.protocol === 'https:' && !url.port;
    if (site) {
      if (secure && signInHosts.includes(url.hostname)) return;
      const searchRedirect = sites['google-ai'].includes(url.origin) && url.pathname === '/url';
      if (site.includes(url.origin) && !searchRedirect) return;
    }

    event.preventDefault();
    event.stopImmediatePropagation();
    if (workspaceUrl) {
      const mode = event.type === 'click' && event.detail > 0 && event.metaKey ? 'background' : 'foreground';
      window.webkit.messageHandlers.dsqOpenExternalLink.postMessage(JSON.stringify({ href: url.href, mode }));
    } else {
      window.open(url.href, '_blank', 'noopener');
    }
  }

  window.addEventListener('click', routeExternalLink, { capture: true });
  window.addEventListener('auxclick', routeExternalLink, { capture: true });
})
