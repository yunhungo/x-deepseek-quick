/**
 * @created 2026-12-08
 * @description 在流传输层估算、校准和发布生成速度及有界采样
 * @author yunhungo
 */
import type { MessageMetadata } from './conversation-history';

const bucketMs = 100;
const bucketCount = 10;
const slots = bucketCount + 1;
const publishMs = 140;
export const maxSpeedPoints = 96;

export type SpeedPoint = { ms: number; tps: number };
type SpeedSummary = { outputTokens: number; generationMs: number; ttftMs?: number; average: number };
type SpeedHistory = { latest?: SpeedSummary; points: SpeedPoint[]; average?: number; peak?: number; count: number };
type SpeedLabel = { visible: boolean; live: boolean; tps?: number };
export type SpeedChartSnapshot = {
  points: readonly SpeedPoint[]; state: 'live' | 'calibrated' | 'estimated' | 'history';
  tps?: number; average?: number; peak?: number; ttftMs?: number; generationMs?: number; outputTokens?: number;
  calibrated?: boolean;
  sessionAverage?: number; sessionCount: number;
};
type Listener = () => void;

// Keep the estimate additive across SSE deltas, in hundredths of a token.
function tokenHundredths(text: string) {
  let units = 0;
  for (let index = 0; index < text.length; index++) {
    let code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + next - 0xdc00;
        index++;
      }
    }
    if ((code >= 0x3040 && code <= 0x30ff) || (code >= 0x3400 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) || (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0x20000 && code <= 0x323af)) units += 68;
    else if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)) units += 25;
    else units += 30;
  }
  return units;
}

export function estimateStreamTokens(text: string) {
  return tokenHundredths(text) / 100;
}

// Retain the origin and tail. Each combined point represents two observations.
function combinePoints(points: SpeedPoint[]) {
  let write = 1;
  for (let read = 1; read + 1 < points.length; read += 2) {
    const left = points[read];
    const right = points[read + 1];
    points[write++] = { ms: right.ms, tps: (left.tps + right.tps) / 2 };
  }
  if (points.length % 2 === 0) points[write++] = points[points.length - 1];
  points.length = write;
}

export function summarizeSpeedHistory(replies: readonly (MessageMetadata | undefined)[]): SpeedHistory {
  let latest: SpeedSummary | undefined;
  let elapsed = 0;
  let tokens = 0;
  let count = 0;
  let peak: number | undefined;
  let interval = 1;
  const points: SpeedPoint[] = [];
  for (const reply of replies) {
    if (!reply || reply.outputTokens === undefined) continue;
    const generationMs = reply.generationMs ?? reply.durationMs;
    if (!generationMs || (reply.outcome && reply.outcome !== 'length') || reply.failure) continue;
    const { outputTokens, ttftMs } = reply;
    latest = { outputTokens, generationMs, ttftMs, average: outputTokens * 1000 / generationMs };
    peak = Math.max(peak ?? 0, latest.average);
    elapsed += generationMs;
    tokens += outputTokens;
    if (++count === 1 || count % interval === 0) {
      if (points.length === maxSpeedPoints) { combinePoints(points); interval *= 2; }
      points.push({ ms: count, tps: latest.average });
    }
  }
  if (latest && points.at(-1)?.ms !== count) {
    if (points.length === maxSpeedPoints) combinePoints(points);
    points.push({ ms: count, tps: latest.average });
  }
  return { latest, points, count, peak, average: elapsed ? tokens * 1000 / elapsed : undefined };
}

type ActiveSpeed = {
  started: number; first?: number; units: number; sampledUnits: number; rate?: number; peak: number;
  points: SpeedPoint[]; nextPoint: number; pointInterval: number; published: number;
  times: Float64Array; buckets: Float64Array;
};
type FinalSpeed = {
  points: SpeedPoint[]; scale: number; average?: number; peak: number; outputTokens: number;
  ttftMs: number; generationMs: number; calibrated: boolean;
};

type Clock = {
  now: () => number;
  schedule: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>;
  cancel: (timer: ReturnType<typeof setTimeout>) => void;
};
const browserClock: Clock = { now: () => performance.now(), schedule: (callback, ms) => setTimeout(callback, ms),
  cancel: (timer) => clearTimeout(timer) };

function appendPoint(stream: ActiveSpeed, ms: number, tps: number, final = false) {
  if (ms < stream.nextPoint && !final) return;
  if (stream.points.at(-1)?.ms === ms) {
    stream.points[stream.points.length - 1] = { ms, tps };
    return;
  }
  if (stream.points.length === maxSpeedPoints) {
    combinePoints(stream.points);
    stream.pointInterval *= 2;
  }
  stream.points.push({ ms, tps });
  stream.nextPoint = ms + stream.pointInterval;
}

export function createStreamSpeed(initial: readonly (MessageMetadata | undefined)[] = [], clock = browserClock) {
  const labels = new Set<Listener>();
  const charts = new Set<Listener>();
  let history = summarizeSpeedHistory(initial);
  let active: ActiveSpeed | undefined;
  let final: FinalSpeed | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let label: SpeedLabel = { visible: Boolean(history.latest), live: false,
    tps: history.latest && Math.round(history.latest.average) };
  let chart: SpeedChartSnapshot | undefined;

  function publish() {
    chart = undefined;
    const live = Boolean(active);
    const visible = Boolean(active || final || history.latest);
    const rate = active ? active.rate : (final?.average ?? history.latest?.average);
    const tps = rate === undefined ? undefined : Math.round(rate);
    if (visible !== label.visible || live !== label.live || tps !== label.tps) {
      label = { visible, live, tps };
      for (const listener of labels) listener();
    }
    for (const listener of charts) listener();
  }

  function stopTimer() {
    if (timer !== undefined) clock.cancel(timer);
    timer = undefined;
  }

  function tick(stream: ActiveSpeed) {
    timer = undefined;
    if (active !== stream || stream.first === undefined) return;
    const now = clock.now();
    const slot = Math.floor(now / bucketMs);
    let units = 0;
    for (let index = 0; index < slots; index++) {
      const age = slot - stream.times[index];
      if (age < bucketCount) units += stream.buckets[index];
      else if (age === bucketCount) units += stream.buckets[index] * (1 - (now % bucketMs) / bucketMs);
    }
    const elapsed = now - stream.first;
    const rate = units * 10 / Math.min(bucketMs * bucketCount, Math.max(bucketMs, elapsed));
    stream.rate = units ? (stream.rate === undefined || stream.rate === 0 ? rate : stream.rate + 0.48 * (rate - stream.rate))
      : stream.rate !== undefined && stream.rate > 1 ? stream.rate * 0.52 : 0;
    stream.peak = Math.max(stream.peak, stream.rate);
    stream.published = now;
    stream.sampledUnits = stream.units;
    appendPoint(stream, Math.round(elapsed), stream.rate);
    publish();
    if (active === stream && (units || stream.rate > 0)) schedule(stream);
  }

  function schedule(stream: ActiveSpeed) {
    if (timer === undefined) timer = clock.schedule(() => tick(stream), Math.max(0, stream.published + publishMs - clock.now()));
  }

  function begin() {
    stopTimer();
    const started = clock.now();
    const stream: ActiveSpeed = { started, units: 0, sampledUnits: 0, peak: 0, points: [], nextPoint: publishMs,
      pointInterval: publishMs, published: started, times: new Float64Array(slots).fill(-Infinity),
      buckets: new Float64Array(slots) };
    active = stream;
    publish();

    function finish(outputTokens?: number) {
      if (active !== stream) return;
      stopTimer();
      active = undefined;
      if (stream.first === undefined) { publish(); return; }
      const now = clock.now();
      const ttftMs = Math.round(stream.first - started);
      const generationMs = Math.round(now - stream.first);
      const estimate = stream.units / 100;
      const tokens = outputTokens ?? estimate;
      const average = generationMs > 0 ? tokens * 1000 / generationMs : undefined;
      const scale = outputTokens === undefined ? 1 : outputTokens / estimate;
      const endRate = stream.rate ?? (generationMs ? estimate * 1000 / generationMs : 0);
      if (stream.points.length === 1) stream.points[0] = { ms: 0, tps: endRate };
      appendPoint(stream, generationMs, endRate, true);
      final = { points: stream.points, scale, average, peak: Math.max(stream.peak, endRate) * scale,
        outputTokens: tokens, ttftMs, generationMs, calibrated: outputTokens !== undefined };
      publish();
      return { ttftMs, generationMs };
    }

    return {
      delta(text: string) {
        if (active !== stream || !text) return;
        const now = clock.now();
        if (stream.first === undefined) {
          stream.first = now;
          stream.published = now;
          stream.points.push({ ms: 0, tps: 0 });
        } else if (timer === undefined && stream.rate === 0) {
          appendPoint(stream, Math.round(now - stream.first), 0, true);
        }
        const slot = Math.floor(now / bucketMs);
        const index = slot % slots;
        if (stream.times[index] !== slot) {
          stream.times[index] = slot;
          stream.buckets[index] = 0;
        }
        const units = tokenHundredths(text);
        stream.buckets[index] += units;
        stream.units += units;
        schedule(stream);
      },
      finish,
    };
  }

  return {
    begin,
    setHistory(replies: readonly (MessageMetadata | undefined)[], discardCurrent = false) {
      history = summarizeSpeedHistory(replies);
      if (discardCurrent) final = undefined;
      publish();
    },
    getLabel: () => label,
    subscribeLabel(listener: Listener) { labels.add(listener); return () => { labels.delete(listener); }; },
    subscribeChart(listener: Listener) {
      charts.add(listener);
      return () => { charts.delete(listener); if (!charts.size) chart = undefined; };
    },
    getChart(): SpeedChartSnapshot {
      if (chart) return chart;
      const session = { sessionAverage: history.average, sessionCount: history.count };
      if (active) {
        const generationMs = active.first === undefined ? undefined : Math.round(active.published - active.first);
        const outputTokens = active.sampledUnits / 100;
        const points = active.points.slice();
        if (generationMs && points.at(-1)?.ms !== generationMs && active.rate !== undefined) {
          points[points.length === maxSpeedPoints ? points.length - 1 : points.length] = { ms: generationMs, tps: active.rate };
        }
        chart = { ...session, points, state: 'live', tps: active.rate, peak: active.rate === undefined ? undefined : active.peak,
          average: generationMs ? outputTokens * 1000 / generationMs : undefined, generationMs, outputTokens,
          ttftMs: active.first === undefined ? undefined : Math.round(active.first - active.started) };
      } else if (final) {
        const { scale } = final;
        chart = { ...session, points: final.points.map(({ ms, tps }) => ({ ms, tps: tps * scale })),
          state: final.calibrated ? 'calibrated' : 'estimated', calibrated: final.calibrated, average: final.average, peak: final.peak,
          ttftMs: final.ttftMs, generationMs: final.generationMs, outputTokens: final.outputTokens };
      } else {
        chart = { ...session, ...history.latest, state: 'history', points: history.points, peak: history.peak };
      }
      return chart;
    },
  };
}

export type StreamSpeed = ReturnType<typeof createStreamSpeed>;
