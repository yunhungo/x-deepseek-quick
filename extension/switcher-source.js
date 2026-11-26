/**
 * @created 2026-11-18
 * @description 管理非模态服务选择器、跨帧握手及键盘焦点
 * @author yunhungo
 */
function attachServiceSwitcher(shadow, { onOpen, onClose }) {
  const origin = chrome.runtime.getURL('').slice(0, -1);
  let shell, frame, session;
  let ready = false;

  function post(type, extra = {}) {
    frame.contentWindow.postMessage({ type, ...extra }, origin);
  }

  function showPicker() {
    frame.hidden = false;
    frame.focus();
    post('dsquick-picker-begin', { id: session.id, steps: session.steps, held: session.held });
    if (session.released) post('dsquick-picker-release');
  }

  function close(restoreFocus = false) {
    if (!session) return;
    const { controller, priorFocus, timeout } = session;
    session = undefined;
    controller.abort();
    clearTimeout(timeout);
    shell.hidden = true;
    onClose(restoreFocus);
    if (restoreFocus && priorFocus?.isConnected) priorFocus.focus({ preventScroll: true });
  }

  function mount() {
    shell = document.createElement('div');
    shell.className = 'switcher-backdrop';
    shell.hidden = true;
    frame = document.createElement('iframe');
    frame.title = '切换服务';
    frame.src = chrome.runtime.getURL('switcher.html');
    frame.hidden = true;
    window.addEventListener('message', async (event) => {
      if (event.source !== frame.contentWindow || event.origin !== origin) return;
      const type = event.data?.type;
      if (type === 'dsquick-picker-ready') {
        const { rows } = event.data;
        if (!Number.isSafeInteger(rows) || rows < 1) return;
        frame.style.setProperty('--dsquick-picker-rows', rows);
        const firstReady = !ready;
        ready = true;
        if (session && firstReady) showPicker();
        return;
      }
      if (!session) return;
      if (type === 'dsquick-picker-close') {
        close(true);
        return;
      }
      if (type !== 'dsquick-picker-confirm' || session.committing) return;
      const selection = session;
      selection.committing = true;
      try {
        const response = await chrome.runtime.sendMessage({
          type: 'apply-provider-switch', service: event.data.id,
        });
        if (!response?.ok) throw new Error('切换失败');
        if (session === selection) close();
      } catch {
        if (session === selection) post('dsquick-picker-error');
      } finally {
        selection.committing = false;
      }
    });
    shell.append(frame);
    shadow.append(shell);
  }

  function open(id, held = []) {
    if (!shell) mount();
    if (session) {
      if (session.released || session.committing) return;
      session.steps++;
      if (ready) post('dsquick-picker-step');
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    session = { id, held, steps: 1, controller, priorFocus: shadow.activeElement ?? document.activeElement };
    onOpen();
    shell.hidden = false;
    if (ready) showPicker();
    else session.timeout = setTimeout(() => {
      // A blocked or unloaded frame must never leave a dead layer on the page.
      if (!ready) close(true);
    }, 2200);
    window.addEventListener('pointerdown', () => close(), { capture: true, signal });
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') close(true);
    }, { capture: true, signal });
    window.addEventListener('keyup', (event) => {
      if (!event.isTrusted || !session?.held.includes(event.key) || session.released) return;
      session.released = true;
      if (ready) post('dsquick-picker-release');
    }, { capture: true, signal });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) close();
    }, { signal });
  }

  return { open, close };
}
