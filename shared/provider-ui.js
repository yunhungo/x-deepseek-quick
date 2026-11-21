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
  icon.src = `/service-icons/${provider.icon}.png`;
  return [icon, copy];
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

export function mountServiceMenu(trigger, menu, providers, { onSelect, onSettings }) {
  let selected = providers[0].id;
  const items = providers.map((provider) => {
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
  });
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
    const provider = providers.find((entry) => entry.id === id) ?? providers[0];
    selected = provider.id;
    const chevron = element('span', 'service-chevron');
    chevron.setAttribute('aria-hidden', 'true');
    trigger.replaceChildren(...identity(provider), chevron);
    trigger.setAttribute('aria-label', `切换服务，当前 ${providerName(provider)}`);
    items.forEach((item) => item.button.setAttribute('aria-checked', String(item.id === selected)));
  }
  return { select, setOrder };
}

export function mountServiceSettings(root, providers, { value, save, order, saveOrder, open }) {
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
    handle.draggable = true;
    handle.title = '拖拽排序，或按 ↑ ↓';
    handle.setAttribute('aria-label', `调整 ${providerName(provider)} 的顺序`);
    handle.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
    button.append(...identity(provider, false), check);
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

  let dragged;
  let target;

  function showDrop(entry, side) {
    target?.row.removeAttribute('data-drop');
    target = entry;
    if (entry) entry.row.dataset.drop = side;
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
    handle.ondragstart = (event) => {
      if (saving) {
        event.preventDefault();
        return;
      }
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', id);
      dragged = entry;
      row.dataset.dragging = '';
    };
    handle.ondragend = () => {
      dragged = undefined;
      delete row.dataset.dragging;
      showDrop();
    };
    const sideAt = (event) => {
      const { top, height } = row.getBoundingClientRect();
      return event.clientY < top + height / 2 ? 'before' : 'after';
    };
    row.ondragover = (event) => {
      if (!dragged || dragged === entry) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      const side = sideAt(event);
      if (target !== entry || row.dataset.drop !== side) showDrop(entry, side);
    };
    row.ondragleave = (event) => {
      if (target === entry && !row.contains(event.relatedTarget)) showDrop();
    };
    row.ondrop = (event) => {
      if (!dragged) return;
      event.preventDefault();
      const source = dragged;
      dragged = undefined;
      delete source.row.dataset.dragging;
      showDrop();
      void move(source, entry, sideAt(event));
    };
  }
  render();
}

/** @param {{ onConfirm: (id: string) => unknown, onClose: () => unknown, onHighlight?: (id: string) => void }} actions */
export function mountServicePicker(root, providers, { onConfirm, onClose, onHighlight }) {
  const list = root.querySelector('.picker-services');
  const status = root.querySelector('[role="status"]');
  let current = 0;
  let working = false;
  const entries = providers.map((provider) => {
    const button = element('button', 'service-option');
    button.type = 'button';
    const selected = element('span', 'service-check', '↵');
    selected.setAttribute('aria-hidden', 'true');
    button.append(...identity(provider), selected);
    button.onfocus = () => highlight(ordered.findIndex(({ id }) => id === provider.id), false);
    button.onclick = () => confirm(provider.id);
    return { id: provider.id, button };
  });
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
