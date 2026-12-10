/**
 * @created 2026-12-10
 * @description 将桌面设置页的布局编辑器连接到原生配置和窗口尺寸
 * @author yunhungo
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { mountLayoutSettings } from '@/shared/layout-ui.js';
import type { ANCHOR_LABELS } from '@/shared/window-layout.js';
import '@/shared/layout-ui.scss';

type Anchor = keyof typeof ANCHOR_LABELS;
type Dimension = { mode: 'keep' } | { mode: 'ratio' | 'px'; value: number };
export type LayoutPreset = {
  id: string;
  name: string;
  builtin?: true;
  visible: boolean;
  width: Dimension;
  height: Dimension;
  anchor: Anchor;
  margin: number;
  keepHorizontal?: true;
  quickAnchors?: Anchor[];
};
type Config = { version: 1; presets: LayoutPreset[] };
export type WindowLayoutsSnapshot = {
  config: Config;
  state: {
    activePresetId: string | null;
    lastAnchor: Anchor | null;
    hasRemembered: boolean;
    drifted: boolean;
    rememberedPreset: LayoutPreset | null;
  };
};

type Capture = {
  width: number;
  height: number;
  workWidth: number;
  workHeight: number;
  anchor: Anchor;
  margin: number;
};

export async function initLayoutSettings(section: HTMLElement, focusOnLoad: boolean) {
  let layouts: ReturnType<typeof mountLayoutSettings> | undefined;
  let pendingFocus = focusOnLoad;
  let revision = 0;
  function focus() {
    if (!layouts) {
      pendingFocus = true;
      return;
    }
    const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
    section.scrollIntoView({ block: 'start', behavior });
    section.focus({ preventScroll: true });
    pendingFocus = false;
  }
  async function refresh() {
    const request = ++revision;
    const { config } = await invoke<WindowLayoutsSnapshot>('get_window_layouts');
    if (request !== revision) return;
    if (layouts) {
      layouts.setConfig(config);
    } else {
      layouts = mountLayoutSettings(section, {
        config,
        async save(_next: Config, update: (raw: Config) => Config) {
          const { config: current } = await invoke<WindowLayoutsSnapshot>('get_window_layouts');
          return invoke<Config>('save_window_layouts', { config: update(current) });
        },
        captureCurrent: () => invoke<Capture>('capture_current_window_layout'),
      });
      if (pendingFocus) focus();
    }
  }
  await Promise.all([
    listen('window-layouts-changed', () => void refresh().catch(() => {}), { target: 'settings' }),
    listen('focus-layout-settings', focus, { target: 'settings' }),
  ]);
  await refresh();
}
