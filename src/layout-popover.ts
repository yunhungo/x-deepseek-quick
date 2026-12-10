/**
 * @created 2026-12-10
 * @description 将窗口布局弹窗的共享界面连接到原生窗口命令
 * @author yunhungo
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { mountLayoutPopover } from '@/shared/layout-ui.js';
import type { LayoutPreset, WindowLayoutsSnapshot } from './layout-settings';
import '@/shared/provider-ui.scss';
import '@/shared/layout-ui.scss';
import './layout-popover.scss';

const container = document.querySelector<HTMLElement>('#layout-popover');
const status = document.querySelector('output');

if (container && status) {
  let busy = false;
  const run = async (action: () => Promise<unknown>, error: string) => {
    if (busy) return;
    busy = true;
    status.textContent = '';
    try {
      await action();
    } catch {
      status.textContent = error;
    } finally {
      busy = false;
    }
  };

  const close = () => void invoke('close_layout_popover').catch(() => {
    status.textContent = '无法关闭窗口布局。';
  });
  const popover = mountLayoutPopover(container, {
    config: undefined,
    restoreDefault: true,
    onApply: (preset: LayoutPreset) =>
      void run(() => invoke('apply_window_layout', { preset }), '无法应用此布局，请重试。'),
    onRestore: () => void run(() => invoke('restore_window_layout'), '无法恢复窗口布局，请重试。'),
    onManage: () => void run(() => invoke('open_layout_settings'), '无法打开窗口布局设置。'),
    onClose: close,
  });

  let revision = 0;
  let focusOnRefresh = true;
  const refresh = async (focus = false) => {
    const request = ++revision;
    focusOnRefresh ||= focus;
    const { config, state } = await invoke<WindowLayoutsSnapshot>('get_window_layouts');
    if (request !== revision) return;
    status.textContent = '';
    popover.setConfig(config);
    popover.setState(state);
    if (focusOnRefresh) {
      focusOnRefresh = false;
      popover.focus();
    }
  };
  const reportReadError = () => { status.textContent = '无法读取窗口布局。'; };
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });
  void (async () => {
    await Promise.all([
      listen('window-layouts-changed', () => void refresh().catch(reportReadError), { target: 'layout-popover' }),
      listen('layout-popover-opened', () => void refresh(true).catch(reportReadError), { target: 'layout-popover' }),
    ]);
    await refresh();
  })().catch(reportReadError);
}
