/**
 * @created 2026-12-01
 * @description 管理桌面快捷键的行内录入、手动选择与解绑
 * @author yunhungo
 */
import { invoke } from '@tauri-apps/api/core';
import entryMarkup from './shortcut-settings.html?raw';
import './shortcut-settings.scss';

type InitialShortcuts = { shortcut: string; launch: string; registered: boolean; pin: string; pinRegistered: boolean; isMac: boolean };
type ActiveEntry = { container: HTMLElement; close: () => void };

export function mountShortcutSettings({ shortcut, launch, registered, pin, pinRegistered, isMac }: InitialShortcuts) {
  const names: Record<string, string> = isMac
    ? { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Super: '⌘' }
    : { Super: 'Win' };
  const macModifierLabels: Record<string, string> = { Ctrl: 'Control', Alt: 'Option', Shift: 'Shift', Super: 'Command' };
  const format = (value: string) => value.split('+').map((part) =>
    part === 'Space' ? '空格' : names[part] ?? part,
  ).join(isMac ? ' ' : '+');
  const rows = [
    { id: 'service-shortcut', label: '切换服务', value: shortcut, command: 'set_service_shortcut', registered: true },
    { id: 'open-shortcut', label: '显示／隐藏窗口', value: launch, command: 'set_open_shortcut', registered },
    { id: 'pin-shortcut', label: '窗口置顶', value: pin, command: 'set_pin_shortcut', registered: pinRegistered },
  ];
  let active: ActiveEntry | undefined;

  document.addEventListener('pointerdown', (event) => {
    if (active && event.target instanceof Node && !active.container.contains(event.target)) active.close();
  });

  for (const row of rows) {
    const trigger = document.querySelector<HTMLButtonElement>(`#${row.id}`);
    const container = trigger?.closest<HTMLElement>('.shortcut-setting');
    const clear = container?.querySelector<HTMLButtonElement>('.shortcut-remove');
    const manual = container?.querySelector<HTMLButtonElement>('.shortcut-more');
    const issue = container?.querySelector<HTMLElement>('[role="alert"]');
    if (!trigger || !container || !clear || !manual || !issue) continue;
    container.hidden = false;

    container.insertAdjacentHTML('beforeend', entryMarkup);
    const form = container.querySelector('form');
    const fields = form?.querySelector('fieldset');
    const key = form?.querySelector('select');
    const save = form?.querySelector<HTMLButtonElement>('[type="submit"]');
    if (!form || !fields || !key || !save) continue;

    form.id = `${row.id}-manual`;
    manual.setAttribute('aria-controls', form.id);
    const modifiers = [...form.querySelectorAll<HTMLButtonElement>('[aria-pressed]')];
    for (const modifier of modifiers) {
      if (isMac) {
        modifier.setAttribute('aria-label', macModifierLabels[modifier.value] ?? modifier.value);
        modifier.textContent = names[modifier.value] ?? modifier.value;
      }
      modifier.onclick = () => {
        modifier.setAttribute('aria-pressed', String(modifier.getAttribute('aria-pressed') !== 'true'));
        issue.textContent = '';
        render();
      };
    }
    for (const name of [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', 'Space']) {
      key.add(new Option(name === 'Space' ? '空格' : name, name));
    }

    let mode: 'idle' | 'capture' | 'manual' = 'idle';
    let saving = false;
    let unavailable = row.value && !row.registered ? `${format(row.value)} 未能注册，请更换或移除。` : '';
    const draft = () => {
      const selected = modifiers.filter((button) => button.getAttribute('aria-pressed') === 'true');
      if (!key.value || !selected.some((button) => button.value !== 'Shift')) return '';
      return [...selected.map((button) => button.value), key.value].join('+');
    };
    const render = () => {
      const value = row.value ? format(row.value) : '未设置';
      trigger.textContent = mode === 'capture' ? '按下组合键' : value;
      if (mode !== 'idle' && saving) trigger.textContent = '正在检查…';
      trigger.setAttribute('aria-label', mode === 'capture'
        ? `录入${row.label}快捷键，按下组合键`
        : `更改${row.label}快捷键，当前${value}`);
      container.dataset.shortcutMode = mode;
      container.setAttribute('aria-busy', String(saving));
      clear.hidden = mode !== 'idle' || !row.value;
      clear.disabled = saving;
      manual.hidden = mode === 'idle';
      manual.disabled = saving;
      form.hidden = mode !== 'manual';
      manual.setAttribute('aria-expanded', String(mode === 'manual'));
      fields.disabled = saving;
      save.disabled = !draft();
    };
    const close = () => {
      mode = 'idle';
      if (active?.container === container) active = undefined;
      issue.textContent = unavailable;
      render();
    };
    const apply = async (value: string) => {
      if (saving) return;
      saving = true;
      issue.textContent = '';
      render();
      try {
        await invoke(row.command, { shortcut: value });
        row.value = value;
        unavailable = '';
        close();
      } catch (error) {
        issue.textContent = typeof error === 'string' ? error : value
          ? '无法保存快捷键，请重试。' : '无法移除快捷键，请重试。';
      } finally {
        saving = false;
        render();
      }
    };

    trigger.onclick = () => {
      if (saving) return;
      if (mode === 'capture') {
        close();
        return;
      }
      if (active?.container !== container) active?.close();
      active = { container, close };
      mode = 'capture';
      issue.textContent = '';
      render();
      trigger.focus({ preventScroll: true });
    };
    trigger.onkeydown = (event) => {
      if (mode !== 'capture' || event.key === 'Tab' || event.key === 'Escape' || event.isComposing ||
          ['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return;
      event.preventDefault();
      if (saving || event.repeat) return;
      const pressed = event.code === 'Space' ? 'Space' : /^(Key[A-Z]|Digit[0-9])$/.test(event.code)
        ? event.code.slice(-1) : '';
      if (!pressed || !(event.ctrlKey || event.altKey || event.metaKey)) {
        const modifiers = isMac ? '⌃、⌥ 或 ⌘' : 'Ctrl、Alt 或 Win';
        issue.textContent = `请搭配 ${modifiers} 和字母、数字或空格。`;
        return;
      }
      void apply([
        event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift',
        event.metaKey && 'Super', pressed,
      ].filter(Boolean).join('+'));
    };
    container.onkeydown = (event) => {
      if (event.key !== 'Escape' || mode === 'idle') return;
      event.preventDefault();
      trigger.focus({ preventScroll: true });
      close();
    };
    container.addEventListener('focusout', (event) => {
      if (mode !== 'idle' && event.relatedTarget instanceof Node && !container.contains(event.relatedTarget)) close();
    });
    manual.addEventListener('click', () => {
      if (saving) return;
      if (mode === 'manual') {
        trigger.click();
        return;
      }
      const parts = row.value.split('+');
      for (const button of modifiers) button.setAttribute('aria-pressed', String(parts.includes(button.value)));
      key.value = parts.at(-1) ?? '';
      mode = 'manual';
      issue.textContent = '';
      render();
      modifiers[0]?.focus();
    });
    key.onchange = () => {
      issue.textContent = '';
      render();
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      const value = draft();
      if (!value || saving) return;
      trigger.focus({ preventScroll: true });
      void apply(value);
    };
    clear.onclick = () => {
      trigger.focus({ preventScroll: true });
      void apply('');
    };
    issue.textContent = unavailable;
    render();
  }
}
