/**
 * @created 2026-11-24
 * @description 绑定工作台来源标签页并限制 Agent 只能读取其选区
 * @author yunhungo
 */
import { readPageSelection } from '@/extension/page-selection.js';

export type PageSource = { id: number; url: string; host: string };

export function getWorkspacePanel(id: string): URL | null {
  try {
    const panel = new URL(window.parent.location.href);
    return panel.href.split('?')[0] === chrome.runtime.getURL('panel.html') &&
      window.frameElement?.getAttribute('data-chat-profile') === id ? panel : null;
  } catch {
    return null;
  }
}

export async function getPageSource(panel: URL | null): Promise<PageSource | null> {
  const current = await chrome.tabs.getCurrent();
  let sourceId = current?.openerTabId;
  if (panel) {
    const configured = Number(panel.searchParams.get('source'));
    if (!Number.isSafeInteger(configured) || configured <= 0 ||
        (current?.id !== undefined && current.id !== configured)) return null;
    sourceId = configured;
  }
  if (sourceId === undefined) return null;
  const page = await chrome.tabs.get(sourceId).catch(() => null);
  if (page?.id === undefined || !page.url || !/^https?:/.test(page.url)) return null;
  return { id: page.id, url: page.url, host: new URL(page.url).hostname };
}

export async function readSelection(source: PageSource | null) {
  if (!source) return { error: '请先在目标网页打开 DSQuick 工作台。' };
  const tab = await chrome.tabs.get(source.id).catch(() => null);
  if (tab?.url !== source.url)
    return { error: '来源网页已变化或无法读取，请从该网页重新打开工作台。' };
  const results = await chrome.scripting.executeScript({
    target: { tabId: source.id },
    func: readPageSelection,
    args: [source.url, 12000],
  }).catch(() => []);
  const text = results[0]?.result;
  if (results.length === 0) return { error: '无法读取选区。请确认网页权限并将选区缩小到 12000 字符以内。' };
  if (typeof text !== 'string' || !text.trim()) return { error: '请先在来源网页选中文字。' };
  return { text };
}
