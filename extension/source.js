/**
 * @created 2026-11-10
 * @description 管理悬浮面板布局与页面语义采集，提供随滚动更新的元素高亮
 * @author yunhungo
 */
import {
  detectEdgeSnapZone,
  normalizeLayoutConfig,
  normalizeLayoutPreset,
  normalizeLayoutRect,
  rectsMatch,
  resizeFloatingRect,
  resolveLayoutRect,
} from '../shared/window-layout.js';

(() => {
  if (globalThis.__dsquickSource) return;
  globalThis.__dsquickSource = true;
  const panelURL = chrome.runtime.getURL('panel.html');
  // Reloading the extension invalidates the old script but leaves its DOM in the tab.
  for (const previous of document.documentElement.querySelectorAll(':scope > div[data-dsquick]')) {
    const oldFrame = chrome.dom.openOrClosedShadowRoot(previous)?.querySelector('.floating > iframe');
    if (oldFrame?.getAttribute('src')?.startsWith(`${panelURL}?`)) previous.remove();
  }
  const host = document.createElement('div');
  host.dataset.dsquick = '';
  const shadow = host.attachShadow({ mode: 'closed' });
  // A page's style-src policy can block an injected <style> even inside a shadow root.
  const style = new CSSStyleSheet();
  style.replaceSync('__DSQUICK_SOURCE_STYLE__');
  shadow.adoptedStyleSheets = [style];
  document.documentElement.append(host);
  const box = document.createElement('div');
  box.className = 'floating';
  box.hidden = true;
  const preview = document.createElement('div');
  preview.className = 'snap-preview';
  preview.setAttribute('aria-hidden', 'true');
  const previewLabel = document.createElement('span');
  previewLabel.className = 'snap-preview-label';
  preview.append(previewLabel);
  const frame = document.createElement('iframe');
  frame.title = 'DSQuick';
  // Keep media queries independent of the last explicit panel theme.
  frame.style.setProperty('color-scheme', 'light dark', 'important');
  let pinned = false;
  let frameFocusTimer;
  function syncInteraction() {
    box.dataset.picking = String(selecting);
    box.inert = selecting || box.hidden;
    // Chrome sends neither the outer pointer event nor a top-window blur when
    // focus moves straight between two cross-origin frames. Only watch while dismissible.
    const watchFrames = !pinned && !box.hidden && !selecting && !box.dataset.interacting && box.style.visibility !== 'hidden';
    if (watchFrames && frameFocusTimer === undefined) {
      frameFocusTimer = setInterval(() => {
        if (document.hasFocus() && document.activeElement?.tagName === 'IFRAME')
          dismissOnPagePress();
      }, 150);
    } else if (!watchFrames) {
      clearInterval(frameFocusTimer);
      frameFocusTimer = undefined;
    }
  }
  box.append(frame);
  shadow.append(preview, box);
  function insidePanel(event) {
    return (
      event.composedPath?.().includes(host) ||
      [host, box, frame].includes(event.target)
    );
  }
  function dismissOnPagePress() {
    if (pinned || box.hidden || selecting || box.style.visibility === 'hidden') return;
    if (drag || resize) return;
    box.hidden = true;
    syncInteraction();
  }
  const LAYOUT_VERSION = 2;
  const layoutConstraints = { minWidth: 300, minHeight: 280 };
  let saveBoundsTimer;
  let animationTimer;
  let layoutTarget;
  let layoutQueue = Promise.resolve();
  let defaultLayout = true;
  let boundsTouched = false;
  let resize;
  let drag;
  let lastViewport;
  function viewportBounds() {
    const viewport = window.visualViewport;
    return {
      left: Number.isFinite(viewport?.offsetLeft) ? viewport.offsetLeft : 0,
      top: Number.isFinite(viewport?.offsetTop) ? viewport.offsetTop : 0,
      width: viewport?.width > 0 ? viewport.width : innerWidth,
      height: viewport?.height > 0 ? viewport.height : innerHeight,
    };
  }
  function applyBounds(bounds, viewport = viewportBounds()) {
    const width = Math.max(
      Math.min(layoutConstraints.minWidth, viewport.width),
      Math.min(viewport.width, bounds.width),
    );
    const height = Math.max(
      Math.min(layoutConstraints.minHeight, viewport.height),
      Math.min(viewport.height, bounds.height),
    );
    setBounds({
      left: Math.max(viewport.left, Math.min(viewport.left + viewport.width - width, bounds.left)),
      top: Math.max(viewport.top, Math.min(viewport.top + viewport.height - height, bounds.top)),
      width,
      height,
    });
  }
  function setBounds(bounds) {
    for (const key of ['left', 'top', 'width', 'height']) box.style[key] = `${bounds[key]}px`;
    // Integer geometry can be a pixel smaller than the fractional CSS viewport.
    box.style.setProperty('--dsq-min-width', `${Math.min(layoutConstraints.minWidth, bounds.width)}px`);
    box.style.setProperty('--dsq-min-height', `${Math.min(layoutConstraints.minHeight, bounds.height)}px`);
  }
  function stopLayoutAnimation() {
    clearTimeout(animationTimer);
    delete box.dataset.layoutAnimating;
    layoutTarget = undefined;
  }
  function syncViewport() {
    const viewport = viewportBounds();
    if (lastViewport && Object.keys(viewport).every((key) => viewport[key] === lastViewport[key])) return;
    lastViewport = viewport;
    for (const key of ['left', 'top', 'width', 'height'])
      box.style.setProperty(`--dsq-viewport-${key}`, `${viewport[key]}px`);
    if (layoutTarget) {
      layoutTarget.rect = resolveLayoutRect(layoutTarget.preset, viewport, layoutTarget.seed, layoutConstraints);
      setBounds(layoutTarget.rect);
      scheduleLayoutEnd();
    } else if (!drag && !resize && !defaultLayout && !box.hidden) {
      applyBounds(box.getBoundingClientRect(), viewport);
    }
  }
  function scheduleLayoutEnd() {
    clearTimeout(animationTimer);
    animationTimer = setTimeout(() => {
      const { rect } = layoutTarget;
      stopLayoutAnimation();
      setBounds(rect);
      saveBounds();
    }, 240);
  }
  syncViewport();
  chrome.storage.local
    .get('floatingBounds')
    .then(({ floatingBounds: bounds }) => {
      if (boundsTouched || !bounds) return;
      // Legacy rectangles may be automatic viewport snapshots, not user resizing.
      // Migrate them once so the new full-height default actually takes effect.
      if (bounds.version !== LAYOUT_VERSION)
        return chrome.storage.local.set({ floatingBounds: null });
      if (!normalizeLayoutRect(bounds)) return;
      defaultLayout = false;
      applyBounds(bounds);
    })
    .catch(() => {});
  function saveBounds() {
    clearTimeout(saveBoundsTimer);
    if (layoutTarget || drag || resize) return;
    saveBoundsTimer = setTimeout(() => {
      if (box.hidden) return;
      const bounds = box.getBoundingClientRect();
      persistBounds(normalizeLayoutRect(bounds)).catch(() => {});
    }, 250);
  }
  function persistBounds(rect) {
    return chrome.storage.local.set({
      floatingBounds: defaultLayout || !rect ? null : { version: LAYOUT_VERSION, ...rect },
    });
  }
  function beginInteraction() {
    const rect = normalizeLayoutRect(box.getBoundingClientRect());
    if (!rect) return null;
    if (layoutTarget) {
      stopLayoutAnimation();
      setBounds(rect);
    }
    boundsTouched = true;
    clearTimeout(saveBoundsTimer);
    box.dataset.interacting = 'true';
    window.addEventListener('keydown', cancelOnEscape, true);
    syncInteraction();
    return { rect, viewport: viewportBounds() };
  }
  function endInteraction() {
    delete box.dataset.interacting;
    window.removeEventListener('keydown', cancelOnEscape, true);
    syncInteraction();
  }
  function resizeTo(event) {
    resize.next = resizeFloatingRect(resize.rect, resize.viewport, resize.handle.dataset.resize,
      event.clientX - resize.x, event.clientY - resize.y, layoutConstraints);
  }
  function finishResize(event) {
    if (!resize || (event && resize.pointerId !== event.pointerId)) return;
    if (event?.type === 'pointerup') resizeTo(event);
    const { handle, pointerId, next, raf } = resize;
    resize = undefined;
    cancelAnimationFrame(raf);
    if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
    endInteraction();
    if (next) {
      defaultLayout = false;
      applyBounds(next);
      persistBounds(normalizeLayoutRect(box.getBoundingClientRect())).catch(() => {});
    }
  }
  for (const direction of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
    const handle = document.createElement('div');
    handle.dataset.resize = direction;
    handle.setAttribute('aria-hidden', 'true');
    box.append(handle);
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || resize || drag || selecting) return;
      const start = beginInteraction();
      if (!start) return;
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      resize = { ...start, handle, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    });
    handle.addEventListener('pointermove', (event) => {
      if (resize?.pointerId !== event.pointerId) return;
      resizeTo(event);
      resize.raf ??= requestAnimationFrame(() => {
        resize.raf = undefined;
        setBounds(resize.next);
      });
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
      handle.addEventListener(type, finishResize);
  }
  function updateDrag(dx, dy) {
    const { rect, viewport } = drag;
    drag.drop = { ...rect, left: rect.left + dx, top: rect.top + dy };
    box.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    const zone = detectEdgeSnapZone(viewport, {
      x: rect.left + dx + drag.panelX,
      y: rect.top + dy + drag.panelY,
    }, drag.zone?.id);
    if (drag.zone === zone) return;
    preview.dataset.morphing = String(Boolean(drag.zone && zone));
    drag.zone = zone;
    if (!zone) {
      delete preview.dataset.zone;
      return;
    }
    const target = resolveLayoutRect(zone.preset, viewport, rect, layoutConstraints);
    for (const key of ['left', 'top', 'width', 'height']) preview.style[key] = `${target[key]}px`;
    previewLabel.textContent = zone.label;
    preview.dataset.zone = zone.id;
  }
  function finishDrag(snap = false) {
    if (!drag) return;
    const { drop, zone } = drag;
    drag = undefined;
    delete preview.dataset.zone;
    delete box.dataset.dragging;
    box.style.removeProperty('transform');
    endInteraction();
    if (drop) {
      defaultLayout = false;
      if (snap && zone) setBounds(drop);
      else applyBounds(drop);
    }
    if (snap && zone) return applyLayout(zone.preset, undefined, true);
    if (drop) return persistBounds(normalizeLayoutRect(box.getBoundingClientRect()));
  }
  function cancelInteraction() {
    finishResize();
    finishDrag()?.catch(() => {});
  }
  function handleDrag({ phase, dx, dy, panelX, panelY }) {
    if (phase === 'start') {
      if (box.hidden || selecting || resize || drag || !Number.isFinite(panelX) || !Number.isFinite(panelY)) return;
      const start = beginInteraction();
      if (!start) return;
      drag = { ...start, panelX: panelX + box.clientLeft, panelY: panelY + box.clientTop, zone: null };
      box.dataset.dragging = 'true';
    } else if (drag) {
      if ((phase === 'move' || phase === 'end') && Number.isFinite(dx) && Number.isFinite(dy)) updateDrag(dx, dy);
      if (phase === 'end' || phase === 'cancel') return finishDrag(phase === 'end');
    }
  }
  function resetBounds() {
    boundsTouched = true;
    defaultLayout = true;
    stopLayoutAnimation();
    clearTimeout(saveBoundsTimer);
    for (const property of ['left', 'top', 'width', 'height', '--dsq-min-width', '--dsq-min-height'])
      box.style.removeProperty(property);
    syncViewport();
    return chrome.storage.local.set({ floatingBounds: null });
  }
  async function rememberedLayout() {
    const { floatingLayoutState, windowLayouts } = await chrome.storage.local.get(['floatingLayoutState', 'windowLayouts']);
    if (floatingLayoutState?.version !== 1) return {};
    const stored = normalizeLayoutPreset(floatingLayoutState.preset);
    if (!stored) return {};
    const snapped = floatingLayoutState.snapped === true;
    const configured = !snapped && windowLayouts && normalizeLayoutConfig(windowLayouts).presets.find(({ id }) => id === stored.id);
    const preset = configured || stored;
    return { preset, rect: normalizeLayoutRect(floatingLayoutState.rect), snapped };
  }
  async function floatingLayoutState() {
    const { preset, rect } = await rememberedLayout();
    const currentRect = layoutTarget?.rect ?? normalizeLayoutRect(box.getBoundingClientRect());
    const viewport = viewportBounds();
    const target = preset && resolveLayoutRect(preset, viewport, rect ?? currentRect ?? viewport, layoutConstraints);
    const drifted = Boolean(preset && !rectsMatch(currentRect, target));
    return {
      currentRect, viewport, drifted,
      activePresetId: preset && !drifted ? preset.id : null,
      rememberedPreset: preset ?? null,
    };
  }
  function applyLayout(preset, rememberedRect, snapped = false) {
    const current = normalizeLayoutRect(box.getBoundingClientRect());
    const viewport = viewportBounds();
    const seed = rememberedRect ?? layoutTarget?.rect ?? current ?? viewport;
    const rect = resolveLayoutRect(preset, viewport, seed, layoutConstraints);
    boundsTouched = true;
    defaultLayout = false;
    clearTimeout(saveBoundsTimer);
    box.dataset.layoutAnimating = 'true';
    layoutTarget = { preset, seed, rect };
    setBounds(rect);
    scheduleLayoutEnd();
    return chrome.storage.local.set({
      floatingBounds: { version: LAYOUT_VERSION, ...rect },
      // Keep the original X and dimensions available after restoring in a smaller viewport.
      floatingLayoutState: { version: 1, preset, rect: rememberedRect ?? rect, ...(snapped ? { snapped } : {}) },
    });
  }
  function handleLayoutMessage(message) {
    if (message.type === 'floating-layout-state') return floatingLayoutState();
    cancelInteraction();
    if (message.type === 'apply-floating-layout') {
      const preset = normalizeLayoutPreset(message.preset);
      if (!preset) throw new Error('无效的窗口布局');
      return applyLayout(preset);
    }
    return rememberedLayout().then(({ preset, rect, snapped }) => {
      if (preset) return applyLayout(preset, rect, snapped);
      if (message.type === 'reset-floating') return resetBounds();
      return {};
    });
  }
  const boundsObserver = new ResizeObserver(saveBounds);
  boundsObserver.observe(box);
  window.addEventListener(
    'pointerdown',
    (event) => {
      if (
        box.hidden ||
        selecting ||
        (event.button ?? 0) !== 0
      )
        return;
      if (!insidePanel(event)) dismissOnPagePress();
    },
    true,
  );
  function cancelOnEscape(event) {
    if (event.key !== 'Escape' || (!drag && !resize)) return;
    event.preventDefault();
    cancelInteraction();
  }
  function viewportChanged() {
    cancelInteraction();
    syncViewport();
    saveBounds();
  }
  window.addEventListener('resize', viewportChanged);
  window.visualViewport?.addEventListener('resize', viewportChanged);
  window.visualViewport?.addEventListener('scroll', viewportChanged);
  let selecting = false,
    pointer,
    raf;
  const mark = document.createElement('div');
  mark.className = 'mark';
  const hint = document.createElement('div');
  hint.className = 'hint';
  hint.textContent = '点击添加此元素及其内容 · Esc 取消';
  const blocked =
    'script,style,noscript,template,input,textarea,select,[hidden],[aria-hidden="true"]';
  function visible(element) {
    return element.checkVisibility({ checkVisibilityCSS: true });
  }
  function snapshot(root) {
    const lines = [],
      images = [];
    let visited = 0,
      size = 0,
      truncated = false,
      exhausted = false;
    function emit(text) {
      if (!text) return;
      const remaining = 180000 - size;
      if (remaining <= 0) {
        truncated = true;
        return;
      }
      const part = text.slice(0, remaining);
      lines.push(part);
      size += part.length;
      if (part.length < text.length) truncated = true;
    }
    function walk(node, depth) {
      if (++visited > 12000 || size >= 180000) {
        truncated = true;
        exhausted = true;
        return;
      }
      if (depth > 60) {
        truncated = true;
        return;
      }
      if (node.nodeType === Node.TEXT_NODE) {
        emit(node.textContent.replace(/\s+/g, ' ').trim());
        return;
      }
      if (
        !(node instanceof Element) ||
        node === host ||
        node.matches(blocked) ||
        node.isContentEditable ||
        !visible(node)
      )
        return;
      const tag = node.tagName.toLowerCase();
      if (tag === 'img') {
        const url = node.currentSrc || node.src;
        if (images.length < 30 && /^https?:/.test(url))
          images.push({ url, alt: node.alt || '' });
        emit(`[图片: ${node.alt || '未命名'}] ${url}`);
        return;
      }
      if (tag === 'iframe') {
        emit(`[嵌入页面，未读取] ${node.getAttribute('src') || ''}`);
        return;
      }
      const role = node.getAttribute('role');
      if (/^h[1-6]$/.test(tag)) emit('\n' + '#'.repeat(Number(tag[1])));
      if (tag === 'li' || role === 'listitem') emit('\n-');
      if (tag === 'tr') emit('\n[表格行]');
      if (tag === 'pre') {
        emit('\n```\n' + node.innerText + '\n```');
        return;
      }
      if (['button', 'summary'].includes(tag) || role === 'button')
        emit(`[${role || tag}: ${node.getAttribute('aria-label') || ''}]`);
      if (
        node.getAttribute('aria-label') &&
        !['button', 'summary'].includes(tag)
      )
        emit(`[${role || tag}: ${node.getAttribute('aria-label')}]`);
      for (const child of node.shadowRoot?.childNodes || node.childNodes) {
        walk(child, depth + 1);
        if (exhausted) return;
      }
      if (tag === 'a' && /^https?:/.test(node.href || ''))
        emit(`(${node.href})`);
      if (['p', 'div', 'section', 'article', 'tr', 'li'].includes(tag))
        emit('\n');
    }
    walk(root, 0);
    const text = `标题: ${document.title}\n来源: ${location.href}\n范围: ${root === document.body ? '整页' : root.tagName.toLowerCase()}\n时间: ${new Date().toISOString()}\n\n${lines.join(' ').replace(/ *\n */g, '\n')}${truncated ? '\n[内容达到提取上限，已截断]' : ''}`;
    return { text, images, truncated };
  }
  function stop() {
    selecting = false;
    pointer = undefined;
    box.style.visibility = '';
    syncInteraction();
    cancelAnimationFrame(raf);
    mark.remove();
    hint.remove();
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('click', choose, true);
    window.removeEventListener('pointerdown', pickPointerDown, true);
    window.removeEventListener('keydown', key, true);
    window.removeEventListener('scroll', refresh, true);
    window.removeEventListener('resize', refresh);
  }
  function pickTarget(event) {
    if (event.clientX >= document.documentElement.clientWidth ||
        event.clientY >= document.documentElement.clientHeight) return null;
    const node = document.elementFromPoint(event.clientX, event.clientY);
    if (!node || node === host || node.closest(blocked) ||
        node.closest('button,[role="button"],[contenteditable]:not([contenteditable="false"])'))
      return null;
    // Prefer the nearest meaningful text block when the hit is a text wrapper.
    return ['SPAN', 'B', 'STRONG', 'EM'].includes(node.tagName)
      ? node.closest('p,li,td,th,article,section,div') || node
      : node;
  }
  function refresh() {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      if (!selecting || !pointer) return;
      const target = pickTarget(pointer);
      mark.hidden = !target;
      if (!target) return;
      const r = target.getBoundingClientRect();
      Object.assign(mark.style, {
        left: `${r.left}px`,
        top: `${r.top}px`,
        width: `${r.width}px`,
        height: `${r.height}px`,
      });
    });
  }
  function cancelPick() {
    stop();
    chrome.runtime.sendMessage({ type: 'capture-cancelled' }).catch(() => {});
  }
  function pickPointerDown(event) {
    if (event.button !== 0 || !pickTarget(event)) {
      cancelPick();
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  function move(event) {
    pointer = { clientX: event.clientX, clientY: event.clientY };
    refresh();
  }
  function key(event) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    cancelPick();
  }
  async function choose(event) {
    const selected = pickTarget(event);
    if (!selected) {
      cancelPick();
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    const rect = selected.tagName === 'IMG' ? selected.getBoundingClientRect() : null;
    const payload = snapshot(selected);
    stop();
    if (rect) {
      box.style.visibility = 'hidden';
      syncInteraction();
    }
    chrome.runtime
      .sendMessage({
        type: 'capture',
        payload,
        imageRect:
          rect
            ? {
                x: rect.x,
                y: rect.y,
                width: rect.width,
                height: rect.height,
                viewportWidth: innerWidth,
                viewportHeight: innerHeight,
              }
            : null,
      })
      .catch(() => {});
    // Restored after capture acknowledgement, not a timing assumption.
  }
  // A modifier can be released over the source page before the picker takes focus.
  const releasedModifiers = new Map();
  window.addEventListener('keyup', (event) => {
    if (event.isTrusted && ['Control', 'Meta', 'Alt', 'Shift'].includes(event.key)) {
      releasedModifiers.set(event.key, Date.now());
    }
  }, true);
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id) return;
    if (message.type === 'floating-pin') {
      if (typeof message.pinned === 'boolean') {
        pinned = message.pinned;
        syncInteraction();
      }
      reply({ pinned });
      return;
    }
    if (message.type === 'picker-modifiers') {
      reply({ released: message.held.some((key) => releasedModifiers.get(key) >= message.started) });
      return;
    }
    if (message.type === 'show-floating') {
      if (!frame.getAttribute('src'))
        frame.src = `${panelURL}?floating=1&source=${message.tabId}`;
      box.hidden = Boolean(message.toggle && !box.hidden);
      if (box.hidden) cancelInteraction();
      if (selecting) cancelPick();
      syncInteraction();
      if (!box.hidden) {
        lastViewport = undefined;
        syncViewport();
        if (document.activeElement?.tagName === 'IFRAME') frame.focus({ preventScroll: true });
      }
    }
    if (message.type === 'hide-floating') {
      cancelInteraction();
      box.hidden = true;
      stop();
    }
    if (
      message.type === 'frame-scheme' &&
      ['light', 'dark'].includes(message.scheme)
    )
      frame.style.setProperty('color-scheme', 'light dark', 'important');
    if (message.type === 'restore') {
      box.style.visibility = '';
      syncInteraction();
    }
    if (message.type === 'cancel-pick') stop();
    if (['apply-floating-layout', 'floating-layout-state', 'restore-floating-layout', 'reset-floating'].includes(message.type)) {
      const operation = layoutQueue.then(() => handleLayoutMessage(message));
      layoutQueue = operation.catch(() => {});
      operation.then(
        (result) => reply(result ?? {}),
        (error) => reply({ ok: false, error: error.message || '无法更新窗口布局，请重试' }),
      );
      return true;
    }
    if (message.type === 'floating-drag') {
      const operation = handleDrag(message);
      if (operation) {
        layoutQueue = Promise.allSettled([layoutQueue, operation]);
        operation.then(() => reply({}), () => reply({ ok: false, error: '无法保存悬浮窗位置' }));
        return true;
      }
    }
    if (message.type === 'pick') {
      cancelInteraction();
      stop();
      selecting = true;
      if (document.activeElement === host) frame.blur();
      syncInteraction();
      mark.hidden = true;
      shadow.append(mark, hint);
      window.addEventListener('pointermove', move, true);
      window.addEventListener('click', choose, true);
      window.addEventListener('pointerdown', pickPointerDown, true);
      window.addEventListener('keydown', key, true);
      window.addEventListener('scroll', refresh, true);
      window.addEventListener('resize', refresh);
    }
    if (message.type === 'page') {
      const root =
        document.querySelector('main,[role="main"],article') || document.body;
      reply({ payload: snapshot(root) });
      return;
    }
    reply({});
  });
  window.addEventListener('pagehide', () => {
    cancelInteraction();
    stop();
    stopLayoutAnimation();
    clearTimeout(saveBoundsTimer);
    clearInterval(frameFocusTimer);
    frameFocusTimer = undefined;
  });
  window.addEventListener('pageshow', syncInteraction);
})();
