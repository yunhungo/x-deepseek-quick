/**
 * @created 2026-12-08
 * @description 把速度样本转换为保持单调的贝塞尔曲线及指针查找表
 * @author yunhungo
 */
import type { SpeedPoint } from '@/extension/workspace/stream-speed';

type Point = { x: number; y: number };
export const plot = { width: 292, height: 116, left: 6, right: 252, top: 12, bottom: 104 };

export function monotoneSegments(points: readonly Point[]) {
  const slopes = points.slice(1).map(({ x, y }, index) => (y - points[index].y) / (x - points[index].x));
  const tangents = points.map((_, index) => {
    const before = slopes[index - 1];
    const after = slopes[index];
    if (before === undefined || after === undefined) return (before ?? after) ?? 0;
    return before * after > 0 ? 2 / (1 / before + 1 / after) : 0;
  });
  for (let index = 0; index < slopes.length; index++) {
    const slope = slopes[index];
    if (!slope) { tangents[index] = 0; tangents[index + 1] = 0; continue; }
    const magnitude = Math.hypot(tangents[index] / slope, tangents[index + 1] / slope);
    if (magnitude > 3) {
      tangents[index] *= 3 / magnitude;
      tangents[index + 1] *= 3 / magnitude;
    }
  }
  return points.slice(1).map((end, index) => {
    const start = points[index];
    const dx = (end.x - start.x) / 3;
    return { start, end, c1: { x: start.x + dx, y: start.y + dx * tangents[index] },
      c2: { x: end.x - dx, y: end.y - dx * tangents[index + 1] } };
  });
}

const coordinate = ({ x, y }: Point) => `${+x.toFixed(2)} ${+y.toFixed(2)}`;

export function speedGeometry(samples: readonly SpeedPoint[], average?: number) {
  const { top, bottom, left, right } = plot;
  const last = samples.at(-1)?.ms ?? 0;
  const start = samples[0]?.ms ?? 0;
  const maximum = samples.reduce((max, point) => Math.max(max, point.tps), Math.max(3, average ?? 0));
  const stepPower = 10 ** Math.floor(Math.log10(maximum / 3));
  const step = Math.ceil(maximum / (3 * stepPower)) * stepPower;
  const yFor = (tps: number) => bottom - (bottom - top) * Math.min(tps / (3 * step), 1);
  const xFor = (ms: number) => Math.round(last > start ? left + (right - left) * (ms - start) / (last - start) : right);
  const points: (Point & SpeedPoint)[] = [];
  for (const sample of samples) {
    const point = { ...sample, x: xFor(sample.ms), y: yFor(sample.tps) };
    const index = points.at(-1)?.x === point.x ? points.length - 1 : points.length;
    points[index] = point;
  }
  const first = points[0];
  const end = points.at(-1);
  const line = first ? `M${coordinate(first)}` + monotoneSegments(points).map(({ c1, c2, end }) =>
    `C${coordinate(c1)} ${coordinate(c2)} ${coordinate(end)}`).join('') : '';
  const area = first && end && points.length > 1 ? `${line}L${end.x} ${bottom}H${first.x}Z` : '';
  // The plotted X coordinates are integers. Each interval can have one midpoint between adjacent pixels.
  const nearest = new Uint8Array(plot.width + 1);
  for (let x = 0, index = 0; x <= plot.width; x++) {
    while (index + 1 < points.length && x > (points[index].x + points[index + 1].x) / 2) index++;
    nearest[x] = index;
  }
  function indexAt(x: number) {
    const index = nearest[Math.max(0, Math.min(plot.width, Math.floor(x)))];
    const next = points[index + 1];
    return next && x > (points[index].x + next.x) / 2 ? index + 1 : index;
  }
  return { points, end, line, area, xFor, yFor, indexAt, ticks: [step, step * 2, step * 3] };
}
