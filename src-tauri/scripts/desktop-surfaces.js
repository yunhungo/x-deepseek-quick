/**
 * @created 2026-11-18
 * @description 让官网外层露出系统背板并保留顶部空白拖拽
 * @author yunhungo
 */
(() => {
  if (window !== window.top || location.protocol !== 'https:') return;
  const host = location.hostname;
  const deepSeek = host === 'chat.deepseek.com';
  const google = ['www.google.com', 'google.com', 'www.google.com.hk', 'www.google.com.sg'].includes(host);
  const gemini = host === 'gemini.google.com' && !location.port;
  const chatGpt = host === 'chatgpt.com' || host === 'www.chatgpt.com';
  const qwen = ['www.qianwen.com', 'qianwen.com', 'chat.qwen.ai'].includes(host);
  const doubao = host === 'www.doubao.com' || host === 'doubao.com';
  if (!deepSeek && !google && !gemini && !chatGpt && !qwen && !doubao) return;

  const isChatPage = () => {
    if (google) return ['/ai', '/aimode'].includes(location.pathname) ||
      (location.pathname === '/search' && new URLSearchParams(location.search).get('udm') === '50');
    if (gemini) return /^\/(?:u\/\d+\/)?app(?:\/[a-fA-F0-9]{16})?$/.test(location.pathname);
    if (doubao) return /^\/chat(?:\/|$)/.test(location.pathname);
    return !/^\/(?:auth|login|sign-in|sign-up|oauth|account)(?:\/|$)/.test(location.pathname);
  };
  const control = 'a, button, input, textarea, select, label, summary, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [contenteditable], [tabindex]:not([tabindex="-1"])';
  const protectedSurface = 'form, dialog, [popover], [role="dialog"], [role="menu"], [aria-modal="true"], [data-message-author-role], [contenteditable]';
  const dragExclusions = gemini ? `${control}, ${protectedSurface}` : control;
  const dragHeight = google ? 16 : 28;
  const capture = { capture: true };
  const inTitleArea = (event) => event.isTrusted && !event.defaultPrevented && event.button === 0 &&
    event.clientY >= 0 && event.clientY < dragHeight &&
    !event.target.closest?.(dragExclusions) && window.getSelection()?.type !== 'Range';
  let press;
  window.addEventListener('mousedown', (event) => {
    press = undefined;
    if (!inTitleArea(event) || !window.__TAURI_INTERNALS__?.invoke) return;
    event.preventDefault();
    press = { x: event.clientX, y: event.clientY };
  }, capture);
  // Starting native drag on press can consume the mouseup before the webview sees a double-click.
  window.addEventListener('mousemove', (event) => {
    if (!event.isTrusted || !press) return;
    if (!(event.buttons & 1)) {
      press = undefined;
      return;
    }
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < 4) return;
    press = undefined;
    void window.__TAURI_INTERNALS__?.invoke('plugin:window|start_dragging', { label: 'main' }).catch(() => {});
  }, capture);
  window.addEventListener('mouseup', () => { press = undefined; }, capture);
  window.addEventListener('blur', () => { press = undefined; }, capture);
  window.addEventListener('dblclick', (event) => {
    if (!inTitleArea(event)) return;
    const invoke = window.__TAURI_INTERNALS__?.invoke;
    if (!invoke) return;
    event.preventDefault();
    void invoke('restore_window_layout').catch(() => {});
  }, capture);

  const config = window.__DEEPSEEK_GLASS__;
  if (deepSeek) return;
  const siteCanvas = google || gemini;
  if (!google && config?.enabled !== true) return;
  if (!siteCanvas && matchMedia('(prefers-reduced-transparency: reduce)').matches) return;

  const shellMarker = 'data-dsq-provider-shell';
  let watched = new Set();
  let softened = new Set();
  let frame;
  let canvasRoute;
  const selectors = chatGpt
    ? '#root, #thread, #main, main, #page-header, [data-testid="conversation-panel"]'
    : '#app, #root, #app-root, main, [role="main"], #chat-container';
  const backgrounds = gemini ? ['body'] : ['body', `[${shellMarker}]`];
  if (google) {
    backgrounds.push('#main', '#cnt', '#cnt [jsname="NlVIob"]', '#cnt .WzWwpc',
      '#cnt .WzWwpc :is(.I6JwNc, .KuLlC, .OkHxFe.oJ8Mnb, .y4VEUd)', '#cnt .y4VEUd .Zze5V');
  } else if (host === 'chat.qwen.ai') {
    backgrounds.push(
      '.desktop-layout .splitter-container',
      '.desktop-layout .splitter-container-left-panel',
    );
  } else if (qwen) {
    backgrounds.push(
      '#new-nav-tab-wrapper',
      '#new-nav-tab-wrapper .bg-pc-sidebar.h-full',
      '#qianwen-left-panel',
      '#qw-chat-content',
      '#qw-chat-content :is([class^="guideComp-"], [class^="guideContainer-"], .text-area-slot-container)',
    );
  } else if (doubao) {
    backgrounds.push(
      '#chat-route-layout',
      '#chat-route-layout > #chat-route-main',
      '#chat-route-main > main[data-container-name="main"]',
      '#chat-route-layout [data-presentation="inline"] > [data-testid="chat_route_layout_leftside_nav"] #flow_chat_sidebar',
    );
  }

  function isShell(element, header = false) {
    if (element.closest(protectedSurface)) return false;
    const box = element.getBoundingClientRect();
    if (box.width < innerWidth * .67 || box.top > innerHeight * .24) return false;
    if (header && box.top <= 8 && box.height <= 92) return true;
    if (box.height < innerHeight * .68 || box.bottom < innerHeight * .72) return false;
    const css = getComputedStyle(element);
    return css.position !== 'fixed' && css.borderTopLeftRadius === '0px';
  }

  // Read the site's painted canvas before clearing any layers. Its theme can differ from macOS.
  function refreshSiteCanvas(root, active) {
    root.removeAttribute('data-dsq-provider-glass');
    watched.clear();
    if (!active || !config?.enabled || matchMedia('(prefers-reduced-transparency: reduce)').matches) return;
    const canvas = google
      ? document.querySelector('#cnt .y4VEUd') || document.querySelector('#cnt .WzWwpc') ||
        document.querySelector('#cnt') || document.body
      : document.body;
    let tint;
    for (let node = canvas; node; node = node.parentElement) {
      watched.add(node);
      if (tint) continue;
      const color = getComputedStyle(node).backgroundColor;
      if (color.startsWith('rgb(')) tint = color.replace('rgb(', 'rgba(').replace(')', ', 0.72)');
      else if (/^(?:color|oklch|oklab|lch|lab)\([^/]+\)$/.test(color) &&
        CSS.supports('color', 'color-mix(in srgb, black, transparent)')) {
        tint = `color-mix(in srgb, ${color} 72%, transparent)`;
      }
    }
    if (!tint) return;
    if (root.style.getPropertyValue('--dsq-site-tint') !== tint) root.style.setProperty('--dsq-site-tint', tint);
    root.setAttribute('data-dsq-provider-glass', '');
  }

  function refresh() {
    frame = undefined;
    const active = isChatPage();
    const root = document.documentElement;
    if (siteCanvas) {
      canvasRoute = location.href;
      if (google) root.toggleAttribute('data-dsq-google-ai', active);
      refreshSiteCanvas(root, active);
      return;
    }
    root.toggleAttribute('data-dsq-provider-glass', active);
    if (!active) return;
    const candidates = new Set();
    const nextWatched = new Set([document.body]);
    for (const element of [...document.querySelectorAll(selectors)].slice(0, 16)) {
      if (element.closest(protectedSurface)) continue;
      for (let node = element, depth = 0; node && node !== document.body && depth < 7; node = node.parentElement, depth++) {
        nextWatched.add(node);
        if (isShell(node, node.id === 'page-header')) candidates.add(node);
      }
    }
    // Some clients render a chain of full-window wrappers below their mount node.
    let parent = document.body;
    for (let depth = 0; parent && depth < 7; depth++) {
      nextWatched.add(parent);
      const children = [...parent.children].slice(0, 20).filter((node) => isShell(node));
      if (children.length !== 1) break;
      parent = children[0];
      candidates.add(parent);
    }
    for (const element of softened) {
      if (!candidates.has(element)) element.removeAttribute(shellMarker);
    }
    for (const element of candidates) {
      if (!softened.has(element)) element.setAttribute(shellMarker, '');
    }
    watched = nextWatched;
    softened = candidates;
  }

  function schedule() {
    if (frame === undefined) frame = requestAnimationFrame(refresh);
  }

  function start() {
    const style = document.createElement('style');
    const googleLayout = google ? `
      html[data-dsq-google-ai]{
        --dsq-google-top:${dragHeight}px;
        --dsq-google-rail-start:64px;
      }
      html[data-dsq-google-ai] #cnt > [jsname="oEQ3x"]{display:none!important}
      html[data-dsq-google-ai] #cnt .WzWwpc{
        --sticky-header-height:var(--dsq-google-top)!important;
      }
      html[data-dsq-google-ai] #cnt [jsname="NlVIob"] > .Dc33vc{
        inset-block-start:var(--dsq-google-rail-start)!important;
        margin-block-start:var(--dsq-google-rail-start)!important;
      }
    ` : '';
    const tintRules = siteCanvas ? `
      html[data-dsq-provider-glass]{background:var(--dsq-site-tint)!important}
    ` : `
      html[data-dsq-provider-glass]{--dsq-provider-tint:#ffffff96;background:var(--dsq-provider-tint)!important}
      html[data-dsq-provider-glass]:is(.dark,[data-theme="dark"],[data-theme-actual="dark"]){--dsq-provider-tint:#161616ad}
      @media(prefers-color-scheme:dark){
        html[data-dsq-provider-glass]:not(.light,[data-theme="light"],[data-theme-actual="light"]){--dsq-provider-tint:#161616ad}
      }
    `;
    style.textContent = googleLayout + tintRules + `
      html[data-dsq-provider-glass] :is(${backgrounds.join(', ')}){
        background-color:transparent!important;${gemini ? '' : 'background-image:none!important;'}
      }
    `;
    (document.head || document.documentElement).append(style);
    const observer = new MutationObserver((records) => {
      const routeChanged = siteCanvas && location.href !== canvasRoute;
      if (routeChanged || records.some(({ target }) => watched.has(target) || (siteCanvas && document.head.contains(target)))) {
        schedule();
      }
    });
    if (siteCanvas) {
      observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true,
        attributeFilter: ['class', 'style', 'data-theme', 'data-darkmode', 'color-scheme'] });
      for (const query of ['(prefers-color-scheme: dark)', '(prefers-reduced-transparency: reduce)']) {
        const media = matchMedia(query);
        if (media.addEventListener) media.addEventListener('change', schedule);
        else media.addListener(schedule);
      }
      document.addEventListener('load', (event) => {
        if (event.target.tagName === 'LINK') schedule();
      }, true);
    } else {
      observer.observe(document.body, { childList: true, subtree: true });
    }
    window.addEventListener('resize', schedule, { passive: true });
    window.addEventListener('pageshow', schedule);
    window.addEventListener('popstate', schedule);
    refresh();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
