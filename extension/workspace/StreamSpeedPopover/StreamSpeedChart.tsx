/**
 * @created 2026-12-08
 * @description 用纯 SVG 显示生成速度曲线及指针和键盘选点
 * @author yunhungo
 */
import { memo, useId, useMemo } from 'react';
import type { SpeedPoint } from '@/extension/workspace/stream-speed';
import { plot, speedGeometry } from './stream-speed-curve';

type Props = { points: readonly SpeedPoint[]; average?: number; live: boolean; inspected?: SpeedPoint;
  onInspect: (point?: SpeedPoint) => void };

export default memo(function StreamSpeedChart({ points, average, live, inspected, onInspect }: Props) {
  const gradient = useId();
  const { width, height, left, right, top, bottom } = plot;
  const graph = useMemo(() => speedGeometry(points, average), [points, average]);
  const marker = inspected && points.length ? { x: graph.xFor(inspected.ms), y: graph.yFor(inspected.tps) } : undefined;
  return <svg className='stream-speed-chart' viewBox={`0 0 ${width} ${height}`} role='img' tabIndex={0}
    aria-label='生成速度折线图，可用左右方向键查看采样点'
    onPointerMove={(event) => {
      const bounds = event.currentTarget.getBoundingClientRect();
      const point = graph.points[graph.indexAt((event.clientX - bounds.left) * width / bounds.width)];
      if (point && (inspected?.ms !== point.ms || inspected.tps !== point.tps)) onInspect(point);
    }} onPointerLeave={() => onInspect(undefined)} onBlur={() => onInspect(undefined)}
    onKeyDown={(event) => {
      if (!graph.points.length || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const index = inspected ? graph.indexAt(graph.xFor(inspected.ms)) : graph.points.length - 1;
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? graph.points.length - 1 :
        Math.max(0, Math.min(graph.points.length - 1, index + (event.key === 'ArrowLeft' ? -1 : 1)));
      onInspect(graph.points[next]);
    }}>
    <defs><linearGradient id={gradient} x1='0' x2='0' y1='0' y2='1'>
      <stop className='speed-gradient-start' offset='0%' /><stop className='speed-gradient-end' offset='100%' />
    </linearGradient></defs>
    {graph.ticks.map((tick) => <g key={tick}>
      <line className='speed-grid' x1={left} x2={right} y1={graph.yFor(tick)} y2={graph.yFor(tick)} />
      <text className='speed-tick' x={right + 7} y={graph.yFor(tick)}>{tick >= 1000 ? `${tick / 1000}k` : tick}</text>
    </g>)}
    {average !== undefined && <line className='speed-average' x1={left} x2={right} y1={graph.yFor(average)} y2={graph.yFor(average)} />}
    {graph.area && <path d={graph.area} fill={`url(#${gradient})`} />}
    {graph.line && <path className='speed-line' d={graph.line} />}
    {graph.end && <>
      {live && <circle className='speed-halo' cx={graph.end.x} cy={graph.end.y} r={7} />}
      <circle className='speed-end' cx={graph.end.x} cy={graph.end.y} r={3} />
    </>}
    {marker && <g className='speed-inspection'>
      <line x1={marker.x} x2={marker.x} y1={top} y2={bottom} /><circle cx={marker.x} cy={marker.y} r={4} />
    </g>}
  </svg>;
});
