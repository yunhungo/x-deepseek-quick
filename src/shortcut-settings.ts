/**
 * @created 2026-12-01
 * @description 管理桌面快捷键的录入、修改与清除
 * @author yunhungo
 */
import { invoke } from '@tauri-apps/api/core';
import editor from './shortcut-settings.html?raw';
import './shortcut-settings.scss';

type InitialShortcuts = { shortcut: string; launch: string; registered: boolean; isMac: boolean };
type ShortcutRow = { id: string; label: string; value: string; command: string };

const keyRequired = '请同时按住 Ctrl、Alt 或 Command / Win，再按字母、数字或空格。';

export function mountShortcutSettings({ shortcut, launch, registered, isMac }: InitialShortcuts) {
  document.body.insertAdjacentHTML('beforeend', editor);
  const dialog = document.querySelector<HTMLDialogElement>('#shortcut-editor');
  const form = dialog?.querySelector('form');
  const fields = form?.querySelector('fieldset');
  const title = form?.querySelector('h2');
  const capture = form?.querySelector<HTMLButtonElement>('.shortcut-capture');
  const cancel = form?.querySelector<HTMLButtonElement>('[data-cancel]');
  const save = form?.querySelector<HTMLButtonElement>('[type="submit"]');
  const key = form?.querySelector('select');
  const error = form?.querySelector('[role="alert"]');
  if (!dialog || !form || !fields || !title || !capture || !cancel || !save || !key || !error) return;

  const modifiers = [...form.querySelectorAll<HTMLInputElement>('input')];
  const names: Record<string, string> = isMac
    ? { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Super: '⌘' }
    : { Super: 'Win' };
  if (isMac) {
    form.querySelector('[data-alt]')?.replaceChildren('Option');
    form.querySelector('[data-super]')?.replaceChildren('Command');
  }
  for (const name of [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', 'Space']) {
    key.add(new Option(name === 'Space' ? '空格' : name, name));
  }

  const format = (value: string) => value.split('+').map((part) =>
    part === 'Space' ? '空格' : names[part] ?? part,
  ).join(isMac ? ' ' : '+');

  let apply: ((value: string) => Promise<void>) | undefined;
  let opener: HTMLButtonElement | undefined;
  let saving = false;

  const draft = () => {
    const selected = modifiers.filter((input) => input.checked).map((input) => input.value);
    if (!key.value || !selected.some((value) => value !== 'Shift')) return '';
    return [...selected, key.value].join('+');
  };

  const refreshDraft = () => {
    const value = draft();
    capture.textContent = value ? format(value) : '按下组合键';
    save.disabled = !value;
    error.textContent = '';
  };

  const showDraft = (value: string) => {
    const parts = value.split('+');
    for (const input of modifiers) input.checked = parts.includes(input.value);
    key.value = parts.at(-1) ?? '';
    refreshDraft();
  };

  form.onchange = refreshDraft;
  capture.onclick = () => capture.focus();
  capture.onkeydown = (event) => {
    if (event.key === 'Tab' || event.key === 'Escape' || event.isComposing || event.repeat ||
        ['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return;
    event.preventDefault();
    const pressed = event.code === 'Space' ? 'Space' : /^(Key[A-Z]|Digit[0-9])$/.test(event.code)
      ? event.code.slice(-1) : '';
    if (!pressed || !(event.ctrlKey || event.altKey || event.metaKey)) {
      error.textContent = keyRequired;
      save.disabled = true;
      return;
    }
    showDraft([
      event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift',
      event.metaKey && 'Super', pressed,
    ].filter(Boolean).join('+'));
  };

  cancel.onclick = () => dialog.close();
  dialog.oncancel = (event) => { if (saving) event.preventDefault(); };
  dialog.onclose = () => opener?.focus({ preventScroll: true });
  form.onsubmit = async (event) => {
    event.preventDefault();
    const value = draft();
    if (!apply || !value || save.disabled || saving) return;
    saving = fields.disabled = true;
    error.textContent = '';
    try {
      await apply(value);
      dialog.close();
    } catch (reason) {
      error.textContent = typeof reason === 'string' ? reason : '无法保存快捷键，请重试。';
    } finally {
      saving = fields.disabled = false;
      if (dialog.open) capture.focus();
    }
  };

  const rows: ShortcutRow[] = [
    { id: 'service-shortcut', label: '切换服务', value: shortcut, command: 'set_service_shortcut' },
    { id: 'open-shortcut', label: '显示／隐藏窗口', value: launch, command: 'set_open_shortcut' },
  ];
  for (const row of rows) {
    const trigger = document.querySelector<HTMLButtonElement>(`#${row.id}`);
    const clear = document.querySelector<HTMLButtonElement>(`#clear-${row.id}`);
    const issue = document.querySelector<HTMLElement>(`#${row.id}-error`);
    if (!trigger || !clear || !issue) continue;

    const render = () => {
      const value = row.value ? format(row.value) : '未设置';
      trigger.textContent = value;
      trigger.setAttribute('aria-label', `更改${row.label}快捷键，当前${value}`);
      clear.hidden = !row.value;
    };
    const update = async (value: string) => {
      await invoke(row.command, { shortcut: value });
      row.value = value;
      issue.textContent = '';
      render();
    };

    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.onclick = () => {
      if (clear.disabled) return;
      opener = trigger;
      apply = update;
      title.textContent = row.label;
      showDraft(row.value);
      dialog.showModal();
      capture.focus();
    };
    clear.onclick = async () => {
      trigger.focus();
      clear.disabled = true;
      try {
        await update('');
      } catch (reason) {
        issue.textContent = typeof reason === 'string' ? reason : '无法移除快捷键，请重试。';
      } finally {
        clear.disabled = false;
      }
    };
    render();
    if (row.id === 'open-shortcut' && row.value && !registered) {
      issue.textContent = `${format(row.value)} 未能注册，请更换或移除。`;
    }
  }
  document.querySelector('#open-shortcut-row')?.removeAttribute('hidden');
}
