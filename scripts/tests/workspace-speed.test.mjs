/**
 * @created 2026-12-08
 * @description 验证生成测速、历史回退和曲线的数学边界
 * @author yunhungo
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';
import { sourceAlias } from '../source-alias.mjs';

const server = await createServer({ configFile: false, resolve: { alias: sourceAlias },
  server: { middlewareMode: true, ws: false, hmr: false, watch: null } });
after(() => server.close());
const { createStreamSpeed, estimateStreamTokens, maxSpeedPoints, summarizeSpeedHistory } =
  await server.ssrLoadModule('/extension/workspace/stream-speed.ts');
const { monotoneSegments, plot, speedGeometry } =
  await server.ssrLoadModule('/extension/workspace/StreamSpeedPopover/stream-speed-curve.ts');
const { messageMetadata } = await server.ssrLoadModule('/extension/workspace/conversation-history.ts');

function fakeClock() {
  let now = 0;
  let id = 0;
  const pending = new Map();
  return {
    now: () => now,
    schedule(callback, ms) { pending.set(++id, { callback, at: now + ms }); return id; },
    cancel(timer) { pending.delete(timer); },
    count: () => pending.size,
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...pending].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        pending.delete(next[0]);
        now = next[1].at;
        next[1].callback();
      }
      now = end;
    },
  };
}

test('token estimates account for ASCII, punctuation, CJK and surrogate pairs', () => {
  assert.equal(estimateStreamTokens(''), 0);
  assert.equal(estimateStreamTokens('ab中 ，𠀀'), 2.46);
  assert.equal(estimateStreamTokens('😀'), 0.3);
  assert.equal(estimateStreamTokens('const'), 1.25);
});

test('real output calibrates every curve point and the exact average, and stops all timers', () => {
  const clock = fakeClock();
  const speed = createStreamSpeed([], clock);
  const initially = speed.getLabel();
  assert.equal(initially.visible, false);
  const run = speed.begin();
  assert.deepEqual(speed.getLabel(), { live: true, tps: undefined, visible: true });
  assert.equal(clock.count(), 0);
  clock.advance(420);
  run.delta('a'.repeat(100));
  clock.advance(140);
  run.delta('思考');
  clock.advance(140);
  const before = speed.getChart();
  assert.equal(before.ttftMs, 420);
  assert.equal(before.generationMs, 280);
  assert.equal(before.outputTokens, 26.36);
  assert.equal(before, speed.getChart());
  const timing = run.finish(56);
  assert.deepEqual(timing, { ttftMs: 420, generationMs: 280 });
  const after = speed.getChart();
  const scale = 56 / 26.36;
  assert.equal(after.outputTokens, 56);
  assert.equal(after.calibrated, true);
  assert.equal(after.average, 200);
  assert.equal(after.peak, before.peak * scale);
  assert.deepEqual(after.points, before.points.map(({ ms, tps }) => ({ ms, tps: tps * scale })));
  assert.equal(clock.count(), 0);
  assert.deepEqual(messageMetadata.parse({ ...timing, points: after.points }), timing);
});

test('a regular stream converges near 200tps, decays over a gap and resumes without idle timers', () => {
  const clock = fakeClock();
  const speed = createStreamSpeed([], clock);
  let labels = 0;
  const stop = speed.subscribeLabel(() => labels++);
  const run = speed.begin();
  for (let index = 0; index < 400; index++) {
    run.delta('abcdefghijklmnop');
    clock.advance(20);
  }
  assert.ok(Math.abs(speed.getLabel().tps - 200) <= 6);
  assert.ok(labels < 58, 'labels are coalesced to samples and unchanged integers are skipped');
  clock.advance(7_000);
  assert.equal(speed.getLabel().tps, 0);
  assert.equal(clock.count(), 0);
  const stalled = speed.getLabel();
  clock.advance(8_000);
  assert.equal(speed.getLabel(), stalled);
  run.delta('a'.repeat(80));
  clock.advance(141);
  assert.ok(speed.getLabel().tps > 0);
  run.finish();
  assert.equal(speed.getChart().calibrated, false);
  assert.equal(clock.count(), 0);
  stop();
});

test('no-delta completion restores history and real zero output is distinct from an estimate', () => {
  const clock = fakeClock();
  const speed = createStreamSpeed([{ outputTokens: 150, durationMs: 1000 }], clock);
  const cancelled = speed.begin();
  clock.advance(2000);
  assert.equal(cancelled.finish(), undefined);
  assert.equal(speed.getLabel().tps, 150);
  assert.equal(clock.count(), 0);
  const run = speed.begin();
  run.delta('reply');
  clock.advance(200);
  run.finish(0);
  const chart = speed.getChart();
  assert.equal(chart.calibrated, true);
  assert.equal(chart.average, 0);
  assert.equal(chart.peak, 0);
  assert.equal(clock.count(), 0);
});

test('a long stream combines sample pairs while retaining its chronological origin and final time', () => {
  const clock = fakeClock();
  const speed = createStreamSpeed([], clock);
  const first = speed.begin();
  first.delta('ignored');
  const run = speed.begin();
  assert.equal(first.finish(), undefined);
  let renders = 0;
  const unsubscribe = speed.subscribeChart(() => renders++);
  for (let index = 0; index < 4500; index++) {
    run.delta('abcd');
    clock.advance(140);
    if (index % 100 === 0) assert.ok(speed.getChart().points.length <= maxSpeedPoints);
  }
  const measured = run.finish(9000);
  const points = speed.getChart().points;
  assert.ok(points.length <= maxSpeedPoints);
  assert.ok(points.length > maxSpeedPoints / 2);
  assert.equal(points[0].ms, 0);
  assert.equal(points.at(-1).ms, measured.generationMs);
  assert.ok(points.slice(1).every((point, index) => point.ms > points[index].ms));
  const called = renders;
  unsubscribe();
  clock.advance(10_000);
  assert.equal(renders, called);
  assert.equal(clock.count(), 0);
});

test('history ignores incomplete attempts, uses duration fallback and keeps a weighted session average', () => {
  const replies = [{ outputTokens: 100, durationMs: 1000 }, { outputTokens: 600, generationMs: 2000, ttftMs: 370, durationMs: 2400 },
    { outputTokens: 30, generationMs: 0 }, { outputTokens: 1, durationMs: 3, outcome: 'stopped' }];
  const speed = createStreamSpeed(replies, fakeClock());
  const history = speed.getChart();
  assert.equal(history.state, 'history');
  assert.equal(history.sessionCount, 2);
  assert.equal(history.sessionAverage, 700_000 / 3000);
  assert.equal(history.ttftMs, 370);
  assert.equal(history.average, 300);
  assert.equal(history.peak, 300);
  assert.equal(speed.getLabel().tps, 300);
  const longer = summarizeSpeedHistory(Array.from({ length: 90_000 }, () => replies[0]));
  assert.equal(longer.count, 90_000);
  assert.ok(longer.points.length <= maxSpeedPoints);
  assert.equal(longer.points[0].ms, 1);
  assert.equal(longer.points.at(-1).ms, 90_000);
});

test('Bezier interpolation never overshoots endpoints, and scrubbing finds the closest displayed sample', () => {
  const data = [{ x: 0, y: 0 }, { x: 1, y: 70 }, { x: 25, y: 1 }, { x: 26, y: 0 }, { x: 28, y: 0 }, { x: 100, y: 8 }];
  for (const { start, c1, c2, end } of monotoneSegments(data)) {
    for (let index = 0; index <= 100; index++) {
      const t = index / 100;
      const s = 1 - t;
      const y = start.y * s ** 3 + 3 * c1.y * s ** 2 * t + 3 * c2.y * s * t ** 2 + end.y * t ** 3;
      assert.ok(y >= Math.min(start.y, end.y) - 1e-9 && y <= Math.max(start.y, end.y) + 1e-9);
    }
  }
  const chart = speedGeometry([{ ms: 0, tps: 3 }, { ms: 1, tps: 7 }, { ms: 55, tps: 0 }, { ms: 290, tps: 80 }], 18);
  assert.ok(chart.line.includes('C') && chart.area.endsWith('Z'));
  for (let x = 0; x <= plot.width; x += 0.1) {
    const nearest = chart.points.reduce((best, point) => Math.abs(point.x - x) < Math.abs(best.x - x) ? point : best);
    assert.equal(chart.points[chart.indexAt(x)], nearest);
  }
});
