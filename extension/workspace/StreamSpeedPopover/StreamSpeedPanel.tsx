/**
 * @created 2026-12-08
 * @description 在无内联样式的弹层中显示实时测速指标和历史趋势
 * @author yunhungo
 */
import { lazy, memo, Suspense, useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { RefObject } from 'react';
import type { SpeedChartSnapshot, SpeedPoint, StreamSpeed } from '@/extension/workspace/stream-speed';

const StreamSpeedChart = lazy(() => import('./StreamSpeedChart'));
const numbers = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const seconds = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const labels = { live: '实时', calibrated: '实测', estimated: '估算', history: '历史趋势' };
const rateText = (rate?: number) => rate === undefined ? '—' : numbers.format(rate);
const timeText = (ms: number) => seconds.format(ms / 1000);

type Props = { id: string; speed: StreamSpeed; trigger: RefObject<HTMLButtonElement | null>;
  onOpenChange: (open: boolean) => void };

export const StreamSpeedPanel = memo(function StreamSpeedPanel({ id, speed, trigger, onOpenChange }: Props) {
  const summary = useSyncExternalStore(speed.subscribeChart, speed.getChart);
  const { state } = summary;
  const [inspection, setInspection] = useState<{ point: SpeedPoint; state: SpeedChartSnapshot['state'] }>();
  const inspect = useCallback((point?: SpeedPoint) => setInspection(point ? { point, state } : undefined), [state]);
  const card = useRef<HTMLDivElement>(null);
  const live = state === 'live';
  const trend = state === 'history' && summary.sessionCount > 1;
  const selected = summary.points.length && inspection?.state === state ? inspection.point : undefined;
  const rate = selected?.tps ?? summary.tps ?? summary.average;
  const latency = summary.ttftMs ?? summary.generationMs;
  const caption = selected ? (trend ? `第 ${selected.ms} 轮` : `${timeText(selected.ms)}s`) : live ? '当前' : '平均';

  // Radix owns trigger/portal semantics. CSS and the native top layer replace Popper's inline positioning.
  useLayoutEffect(() => {
    const panel = card.current;
    if (!panel) return;
    panel.showPopover?.();
    panel.focus({ preventScroll: true });
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !panel.contains(event.target) && !trigger.current?.contains(event.target)) {
        onOpenChange(false);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      onOpenChange(false);
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
      if (panel.isConnected) panel.hidePopover?.();
    };
  }, [onOpenChange, trigger]);

  return <div ref={card} id={id} className='stream-speed-panel' popover='manual' role='dialog'
    aria-labelledby={`${id}-title`} tabIndex={-1}>
    <header>
      <h3 id={`${id}-title`}>生成速度</h3>
      <span className='stream-speed-badge' data-live={live || undefined}>
        {live && <i className='stream-speed-pulse' aria-hidden='true' />}
        {state === 'history' && !trend ? labels.calibrated : labels[state]}
      </span>
    </header>
    <dl className='stream-speed-kpis'>
      <div><dt>{caption}</dt><dd>{rateText(rate)} <small>tps</small></dd></div>
      <div><dt>峰值</dt><dd>{rateText(summary.peak)} <small>tps</small></dd></div>
      <div><dt>{summary.ttftMs === undefined ? '耗时' : '首字'}</dt>
        <dd>{latency === undefined ? '—' : timeText(latency)} <small>s</small></dd></div>
    </dl>
    {summary.points.length ? <Suspense fallback={<div className='stream-speed-chart-space' />}>
      <StreamSpeedChart points={summary.points} average={trend ? summary.sessionAverage : summary.average}
        live={live} inspected={selected} onInspect={inspect} />
    </Suspense> : <p className='stream-speed-chart-space'>等待首字…</p>}
    <footer>
      {summary.outputTokens !== undefined && <span>{numbers.format(summary.outputTokens)} tokens
        {summary.generationMs !== undefined && ` · ${timeText(summary.generationMs)} 秒`}</span>}
      {summary.sessionCount > 1 && <span>会话均速 {rateText(summary.sessionAverage)} tps · {summary.sessionCount} 轮</span>}
    </footer>
  </div>;
});
