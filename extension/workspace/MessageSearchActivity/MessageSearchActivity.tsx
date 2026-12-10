/**
 * @created 2026-12-08
 * @description 折叠展示当前助手消息的联网进度、查询词和来源
 * @author yunhungo
 */
import { useAuiState } from '@assistant-ui/react';
import { memo, useMemo, useState } from 'react';
import { WorkspaceIcon } from '@/extension/workspace/WorkspaceIcon/WorkspaceIcon';
import { mergeSearchSources, searchHostname, validatedSearchSteps } from '@/extension/workspace/search-activity';
import type { SearchActivityStep } from '@/extension/workspace/search-activity';
import './MessageSearchActivity.scss';

const emptySteps: readonly SearchActivityStep[] = [];
const names = { search: '联网检索', open_page: '打开网页', find_in_page: '页内查找', read_link: '阅读网页' };
const icons = { search: 'search', open_page: 'page', find_in_page: 'search', read_link: 'link' } as const;

function activeLabel(step: SearchActivityStep) {
  if (step.kind === 'search' && step.queries?.length) {
    const { queries } = step;
    return `正在搜索「${queries[0]}」${queries.length > 1 ? `等 ${queries.length} 项` : ''}`;
  }
  if (step.kind === 'find_in_page') return step.pattern ? `正在页内查找「${step.pattern}」` : '正在页内查找';
  if (step.url) return `正在阅读 ${searchHostname(step.url)}`;
  return '正在联网检索';
}

export const MessageSearchActivity = memo(function MessageSearchActivity() {
  const steps = useAuiState((s) => validatedSearchSteps(s.message.metadata.custom.searchSteps)) ?? emptySteps;
  const reportedSearch = useAuiState((s) => s.message.metadata.custom.searchRequested === true);
  const running = useAuiState((s) => s.message.status?.type === 'running');
  const hasAnswer = useAuiState((s) => s.message.content.some((part) => part.type === 'text' && Boolean(part.text.trim())));
  const [manualOpen, setManualOpen] = useState<boolean>();
  const { sources, summary, current } = useMemo(() => {
    const sources = mergeSearchSources(steps.flatMap((step) => step.sources ?? []), Number.POSITIVE_INFINITY);
    const completed = steps.filter((step) => step.status === 'completed');
    const searches = completed.filter((step) => step.kind === 'search').length;
    const pages = new Set(completed.filter((step) => step.kind === 'read_link' || step.kind === 'open_page')
      .map((step) => step.url ?? step.id)).size;
    const finds = completed.filter((step) => step.kind === 'find_in_page').length;
    const failed = steps.filter((step) => step.status === 'failed').length;
    const summary = [searches && `已搜索 ${searches} 次`, pages && `${searches ? '阅读' : '已阅读'} ${pages} 个网页`,
      sources.length && `${sources.length} 个来源`, !searches && !pages && finds && `已查找 ${finds} 次`,
      failed && `${failed} 步未完成`].filter(Boolean).join(' · ') || '联网过程';
    let current: SearchActivityStep | undefined;
    for (const step of steps) if (step.status === 'running') current = step;
    return { sources, summary, current };
  }, [steps]);
  if (!reportedSearch && !steps.length) return null;
  const active = running && current !== undefined;
  const open = manualOpen ?? (running && steps.length > 0 && (active || !hasAnswer));
  const label = running && current ? activeLabel(current) : summary;
  return <details className='message-search-activity' open={open} data-live={active || undefined}>
    <summary title={label} onClick={(event) => { event.preventDefault(); setManualOpen(!open); }}>
      <WorkspaceIcon name='globe' />
      <span role={active ? 'status' : undefined}>{label}</span>
      <WorkspaceIcon name='chevron-down' />
    </summary>
    <div className='search-activity-body'>
      {steps.length ? <ol className='search-activity-steps' aria-label='联网步骤'>
        {steps.map((step) => <li key={step.id} data-status={step.status}>
          <WorkspaceIcon name={icons[step.kind]} />
          <div className='search-step-content'>
            {step.kind === 'search' && step.queries?.length ? <div className='search-step-queries' aria-label='搜索词'>
              {step.queries.map((query) => <span key={query}>{query}</span>)}
            </div> : step.url ? <a className='search-step-page' href={step.url} target='_blank' rel='noopener noreferrer'
              title={step.title ?? step.url}>
              <span>{searchHostname(step.url)}</span>
              {step.title && <span>{step.title}</span>}
            </a> : <span>{names[step.kind]}</span>}
            {step.pattern && <span className='search-step-pattern'>查找「{step.pattern}」</span>}
          </div>
          {step.status !== 'completed' || Boolean(step.sources?.length) ? <span className='search-step-count'>
            {step.status === 'running' ? '进行中' : step.status === 'failed' ? '未完成' : `${step.sources?.length} 条`}
          </span> : null}
        </li>)}
      </ol> : <span>服务未提供步骤详情</span>}
      {sources.length > 0 && <div className='search-activity-sources'>
        <p>检索来源 · {sources.length}</p>
        <ul aria-label='检索来源'>
          {sources.map(({ url, title, siteName }) => <li key={url}>
            <a href={url} target='_blank' rel='noopener noreferrer' title={title ?? url}>
              <span>{siteName || searchHostname(url)}</span>
              {title && <span>{title}</span>}
            </a>
          </li>)}
        </ul>
      </div>}
    </div>
  </details>;
});
