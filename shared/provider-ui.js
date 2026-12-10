/**
 * @created 2026-11-18
 * @description 渲染共享服务徽标、设置与键盘可操作的服务菜单
 * @author yunhungo
 */
import { providerName } from './provider-routes.js';

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function identity(provider, showIcon = true) {
  const copy = element('span', 'service-copy');
  copy.append(element('span', 'service-label', provider.name));
  if (provider.region) copy.append(element('span', 'service-meta', provider.region));
  if (!showIcon) return [copy];
  const icon = element('img', 'service-mark');
  icon.alt = '';
  icon.draggable = false;
  icon.addEventListener('error', () => { icon.hidden = true; }, { once: true });
  icon.src = provider.iconSrc ?? `/service-icons/${provider.icon}.png`;
  return [icon, copy];
}

function updateIdentity(button, provider, showIcon = true) {
  button.querySelectorAll('.service-mark, .service-copy').forEach((node) => node.remove());
  button.prepend(...identity(provider, showIcon));
}

export function orderById(entries, order) {
  if (!Array.isArray(order)) return [...entries];
  const remaining = new Map(entries.map((entry) => [entry.id, entry]));
  const sorted = [];
  for (const id of order) {
    if (remaining.has(id)) {
      sorted.push(remaining.get(id));
      remaining.delete(id);
    }
  }
  return [...sorted, ...remaining.values()];
}

export function mountServiceMenu(trigger, menu, providers, { onSelect, onSettings, onOpen }) {
  let catalog = new Map(providers.map((provider) => [provider.id, provider]));
  let selected = providers[0].id;
  function createItem(provider) {
    const button = element('button', 'service-option');
    button.type = 'button';
    button.setAttribute('role', 'menuitemradio');
    const check = element('span', 'service-check', '✓');
    check.setAttribute('aria-hidden', 'true');
    button.append(...identity(provider), check);
    button.addEventListener('click', () => {
      close(true);
      onSelect(provider.id);
    });
    return { id: provider.id, button };
  }
  let items = providers.map(createItem);
  const settings = element('button', 'service-option service-settings', '设置');
  settings.type = 'button';
  settings.setAttribute('role', 'menuitem');
  settings.addEventListener('click', () => {
    close(true);
    onSettings();
  });
  let focusable;
  function setOrder(order) {
    const focused = document.activeElement;
    focusable = [...orderById(items, order).map(({ button }) => button), settings];
    menu.append(...focusable);
    if (!menu.hidden && focusable.includes(focused)) focused.focus();
  }
  setOrder();

  function close(returnFocus = false) {
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (returnFocus) trigger.focus();
  }

  function open() {
    onOpen?.();
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    items.find(({ id }) => id === selected).button.focus();
  }

  trigger.onclick = () => menu.hidden ? open() : close();
  trigger.addEventListener('keydown', (event) => {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    open();
  });
  menu.addEventListener('keydown', (event) => {
    const index = focusable.indexOf(document.activeElement);
    const destinations = {
      ArrowDown: (index + 1) % focusable.length,
      ArrowUp: (index - 1 + focusable.length) % focusable.length,
      Home: 0,
      End: focusable.length - 1,
    };
    if (event.key in destinations) {
      event.preventDefault();
      focusable[destinations[event.key]].focus();
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      close(true);
    } else if (event.key === 'Tab') {
      close(true);
    }
  });
  document.addEventListener('pointerdown', (event) => {
    if (!menu.contains(event.target) && !trigger.contains(event.target)) close();
  });
  window.addEventListener('blur', () => close());

  function select(id) {
    const provider = catalog.get(id) ?? catalog.values().next().value;
    selected = provider.id;
    const chevron = element('span', 'service-chevron');
    chevron.setAttribute('aria-hidden', 'true');
    trigger.replaceChildren(...identity(provider), chevron);
    trigger.setAttribute('aria-label', `切换服务，当前 ${providerName(provider)}`);
    items.forEach((item) => item.button.setAttribute('aria-checked', String(item.id === selected)));
  }
  return {
    close,
    select,
    setOrder,
    setProviders(next, order) {
      const focused = items.find(({ button }) => button === document.activeElement);
      catalog = new Map(next.map((provider) => [provider.id, provider]));
      for (const item of items) if (!catalog.has(item.id)) item.button.remove();
      items = next.map((provider) => {
        const item = items.find(({ id }) => id === provider.id);
        if (!item) return createItem(provider);
        updateIdentity(item.button, provider);
        return item;
      });
      setOrder(order);
      select(selected);
      if (!menu.hidden && focused && !catalog.has(focused.id))
        items.find(({ id }) => id === selected).button.focus();
    },
  };
}

/**
 * @param {Document} root
 * @param {Array<{id: string, name: string, managed?: boolean}>} providers
 * @param {{value: string, order: string[], save: (id: string) => Promise<unknown>,
 *   saveOrder: (ids: string[]) => Promise<unknown>, open?: (id: string) => Promise<unknown>,
 *   edit?: (profile: any, button: HTMLButtonElement) => void, showIcons?: boolean}} actions
 */
export function mountServiceSettings(root, providers, { value, save, order, saveOrder, open, edit = undefined, showIcons = false }) {
  const status = root.querySelector('[role="status"]');
  const list = root.querySelector('#settings-services');
  const entries = providers.map((provider) => {
    const button = element('button', 'settings-service');
    button.type = 'button';
    button.setAttribute('role', 'radio');
    const check = element('span', 'settings-radio');
    check.setAttribute('aria-hidden', 'true');
    const row = element('div', 'settings-service-row');
    const handle = element('button', 'settings-reorder');
    handle.type = 'button';
    handle.title = '拖拽排序，或按 ↑ ↓';
    handle.setAttribute('aria-label', `调整 ${providerName(provider)} 的顺序`);
    handle.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
    button.append(...identity(provider, showIcons), check);
    row.append(handle, button);
    if (open) {
      const launch = element('button', 'settings-launch', '打开');
      launch.type = 'button';
      launch.setAttribute('aria-label', `打开 ${providerName(provider)}`);
      launch.onclick = async () => {
        status.textContent = '';
        try {
          await open(provider.id);
        } catch {
          status.textContent = '打开失败，请重试。';
        }
      };
      row.append(launch);
    }
    if (edit && provider.managed) {
      const editButton = element('button', 'settings-launch', '编辑');
      editButton.type = 'button';
      editButton.setAttribute('aria-label', `编辑 ${providerName(provider)}`);
      editButton.setAttribute('aria-haspopup', 'dialog');
      editButton.dataset.editChat = provider.id;
      editButton.onclick = () => edit(provider, editButton);
      row.append(editButton);
    }
    return { button, handle, row, id: provider.id };
  });
  let ordered = orderById(entries, order);
  list.append(...ordered.map(({ row }) => row));
  let current = value;
  let saving = false;

  function render() {
    for (const { button, id } of entries) {
      button.setAttribute('aria-checked', String(id === current));
      button.tabIndex = id === current ? 0 : -1;
    }
  }

  async function choose(id) {
    if (saving || id === current) return;
    saving = true;
    status.textContent = '';
    try {
      await save(id);
      current = id;
      render();
    } catch {
      status.textContent = '保存失败，请重试。';
      entries.find(({ id }) => id === current).button.focus();
    } finally {
      saving = false;
    }
  }

  let drag;

  function showDrop(entry, side) {
    if (drag.destination === entry && drag.side === side) return;
    drag.destination?.row.removeAttribute('data-drop');
    drag.destination = entry;
    drag.side = side;
    if (entry) entry.row.dataset.drop = side;
  }

  function updateDrop(event) {
    const { clientX: x, clientY: y } = event;
    const bounds = list.getBoundingClientRect();
    if (x < bounds.left || x >= bounds.right || y < bounds.top || y >= bounds.bottom) {
      showDrop();
      return;
    }
    for (const entry of ordered) {
      const rect = entry.row.getBoundingClientRect();
      if (y >= rect.bottom) continue;
      if (entry === drag.source) showDrop();
      else showDrop(entry, y < rect.top + rect.height / 2 ? 'before' : 'after');
      return;
    }
    showDrop();
  }

  async function move(entry, destination, side) {
    if (saving || entry === destination) return;
    const next = ordered.filter((item) => item !== entry);
    next.splice(next.indexOf(destination) + Number(side === 'after'), 0, entry);
    if (next.every((item, index) => item === ordered[index])) return;
    saving = true;
    status.textContent = '';
    try {
      await saveOrder(next.map(({ id }) => id));
      ordered = next;
      list.append(...ordered.map(({ row }) => row));
      entry.handle.focus();
    } catch {
      status.textContent = '顺序保存失败，请重试。';
    } finally {
      saving = false;
    }
  }

  for (const entry of entries) {
    const { button, handle, id, row } = entry;
    button.onclick = () => choose(id);
    button.onkeydown = (event) => {
      const step = ['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 :
        ['ArrowUp', 'ArrowLeft'].includes(event.key) ? -1 : 0;
      if (!step || saving) return;
      event.preventDefault();
      const next = ordered[(ordered.indexOf(entry) + step + ordered.length) % ordered.length];
      next.button.focus();
      choose(next.id);
    };
    handle.onkeydown = (event) => {
      const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
      if (!step) return;
      event.preventDefault();
      const destination = ordered[ordered.indexOf(entry) + step];
      if (destination) void move(entry, destination, step < 0 ? 'before' : 'after');
    };
    handle.onpointerdown = (event) => {
      if (saving || drag || event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      handle.focus({ preventScroll: true });
      handle.setPointerCapture(event.pointerId);
      drag = { source: entry, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    };
    handle.onpointermove = (event) => {
      if (event.pointerId !== drag?.pointerId) return;
      if (!drag.started) {
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 4) return;
        drag.started = true;
        row.dataset.dragging = '';
      }
      updateDrop(event);
    };
    const finish = (event) => {
      if (event.pointerId !== drag?.pointerId) return;
      const dropped = event.type === 'pointerup' && drag.started;
      if (dropped) updateDrop(event);
      const { destination, side } = drag;
      delete row.dataset.dragging;
      showDrop();
      drag = undefined;
      if (dropped && destination) void move(entry, destination, side);
    };
    handle.onpointerup = finish;
    handle.onpointercancel = finish;
    handle.onlostpointercapture = finish;
  }
  render();

}

/** @param {{ onConfirm: (id: string) => unknown, onClose: () => unknown, onHighlight?: (id: string) => void }} actions */
export function mountServicePicker(root, providers, { onConfirm, onClose, onHighlight }) {
  const list = root.querySelector('.picker-services');
  const status = root.querySelector('[role="status"]');
  let current = 0;
  let working = false;
  function createItem(provider) {
    const button = element('button', 'service-option');
    button.type = 'button';
    const selected = element('span', 'service-check', '↵');
    selected.setAttribute('aria-hidden', 'true');
    button.append(...identity(provider), selected);
    button.onfocus = () => highlight(ordered.findIndex(({ id }) => id === provider.id), false);
    button.onclick = () => confirm(provider.id);
    return { id: provider.id, button };
  }
  let entries = providers.map(createItem);
  let ordered = entries;
  list.append(...ordered.map(({ button }) => button));

  async function confirm(id) {
    if (working) return;
    working = true;
    try {
      await onConfirm(id);
    } catch {
      reportError();
    } finally {
      working = false;
    }
  }

  function highlight(index, focus = true) {
    current = (index + ordered.length) % ordered.length;
    ordered.forEach(({ button }, i) => {
      button.setAttribute('aria-current', String(i === current));
      button.tabIndex = i === current ? 0 : -1;
    });
    if (focus) ordered[current].button.focus();
  }

  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    } else if (['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft'].includes(event.key)) {
      event.preventDefault();
      highlight(current + (['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : -1));
      onHighlight?.(ordered[current].id);
    }
  });
  function reportError() {
    status.textContent = '切换失败，请重试。';
  }

  return {
    setProviders(next, order) {
      const selected = ordered[current]?.id;
      const focus = list.contains(document.activeElement);
      const ids = new Set(next.map(({ id }) => id));
      for (const entry of entries) if (!ids.has(entry.id)) entry.button.remove();
      entries = next.map((provider) => {
        const entry = entries.find(({ id }) => id === provider.id);
        if (!entry) return createItem(provider);
        updateIdentity(entry.button, provider);
        return entry;
      });
      ordered = orderById(entries, order);
      list.append(...ordered.map(({ button }) => button));
      highlight(Math.max(0, ordered.findIndex(({ id }) => id === selected)), focus);
    },
    setOrder(order) {
      const selected = ordered[current];
      const focus = list.contains(document.activeElement);
      const next = orderById(entries, order);
      if (next.every((entry, index) => entry === ordered[index])) return;
      ordered = next;
      list.append(...ordered.map(({ button }) => button));
      highlight(ordered.indexOf(selected), focus);
    },
    begin(id, steps = 1) {
      status.textContent = '';
      const index = ordered.findIndex((entry) => entry.id === id);
      highlight(Math.max(0, index) + steps % ordered.length);
    },
    advance() {
      highlight(current + 1);
    },
    confirm() {
      return confirm(ordered[current].id);
    },
    reportError,
  };
}
