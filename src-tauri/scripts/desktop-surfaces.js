/**
 * @created 2026-11-18
 * @description 让官网外层露出系统背板并保留顶部空白拖拽
 * @author yunhungo
 */
(() => {
  if (window !== window.top || location.protocol !== 'https:') return;
  const host = location.hostname;
  const deepSeek = host === 'chat.deepseek.com';
  const doubao = host === 'www.doubao.com' || host === 'doubao.com';
  if (!deepSeek && !doubao) return;

  const isChatPage = () => /^\/chat(?:\/|$)/.test(location.pathname);
  const control = 'a, button, input, textarea, select, label, summary, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [contenteditable], [tabindex]:not([tabindex="-1"])';
  const protectedSurface = 'form, dialog, [popover], [role="dialog"], [role="menu"], [aria-modal="true"], [data-message-author-role], [contenteditable]';
  const dragHeight = 28;
  window.addEventListener('mousedown', (event) => {
    if (!event.isTrusted || event.defaultPrevented || event.button !== 0 ||
        event.clientY < 0 || event.clientY >= dragHeight ||
        event.target.closest?.(control) || window.getSelection()?.type === 'Range') return;
    const invoke = window.__TAURI_INTERNALS__?.invoke;
    if (!invoke) return;
    event.preventDefault();
    void invoke('plugin:window|start_dragging', { label: 'main' }).catch(() => {});
  }, { capture: true });

  const config = window.__DEEPSEEK_GLASS__;
  const glass = config?.enabled === true && !matchMedia('(prefers-reduced-transparency: reduce)').matches;
  if (deepSeek || !glass) return;

  const shellMarker = 'data-dsq-provider-shell';
  let watched = new Set();
  let softened = new Set();
  let frame;
  const selectors = '#app, #root, #app-root, main, [role="main"], #chat-container';
  const backgrounds = [
    'body',
    `[${shellMarker}]`,
    '#chat-route-layout',
    '#chat-route-layout > #chat-route-main',
    '#chat-route-main > main[data-container-name="main"]',
    '#chat-route-layout [data-presentation="inline"] > [data-testid="chat_route_layout_leftside_nav"] #flow_chat_sidebar',
  ];

  function isShell(element, header = false) {
    if (element.closest(protectedSurface)) return false;
    const box = element.getBoundingClientRect();
    if (box.width < innerWidth * .67 || box.top > innerHeight * .24) return false;
    if (header && box.top <= 8 && box.height <= 92) return true;
    if (box.height < innerHeight * .68 || box.bottom < innerHeight * .72) return false;
    const css = getComputedStyle(element);
    return css.position !== 'fixed' && css.borderTopLeftRadius === '0px';
  }

  function refresh() {
    frame = undefined;
    const active = isChatPage();
    const root = document.documentElement;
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
    style.textContent = `
      html[data-dsq-provider-glass]{--dsq-provider-tint:#ffffff96;background:var(--dsq-provider-tint)!important}
      html[data-dsq-provider-glass]:is(.dark,[data-theme="dark"],[data-theme-actual="dark"]){--dsq-provider-tint:#161616ad}
      @media(prefers-color-scheme:dark){
        html[data-dsq-provider-glass]:not(.light,[data-theme="light"],[data-theme-actual="light"]){--dsq-provider-tint:#161616ad}
      }
      html[data-dsq-provider-glass] :is(${backgrounds.join(', ')}){
        background-color:transparent!important;background-image:none!important;
      }
    `;
    (document.head || document.documentElement).append(style);
    const observer = new MutationObserver((records) => {
      if (records.some(({ target }) => watched.has(target))) schedule();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', schedule, { passive: true });
    window.addEventListener('pageshow', schedule);
    window.addEventListener('popstate', schedule);
    refresh();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
