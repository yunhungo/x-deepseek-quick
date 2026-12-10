/**
 * @created 2026-12-10
 * @description 验证共享布局校验、跨平台几何基准与预览位置
 * @author yunhungo
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  ANCHORS,
  COMPACT_ANCHORS,
  MAX_LAYOUT_PRESETS,
  defaultLayoutConfig,
  detectEdgeSnapZone,
  formatLayoutSummary,
  layoutPreviewRect,
  normalizeLayoutConfig,
  normalizeLayoutPreset,
  normalizeLayoutRect,
  rectsMatch,
  resolveLayoutRect,
} from '../../shared/window-layout.js';

const fixtures = JSON.parse(await readFile(new URL('window-layout.fixtures.json', import.meta.url), 'utf8'));
const [center, fill, fullHeight, leftThird] = defaultLayoutConfig().presets;
const compact = defaultLayoutConfig().presets.at(-1);
const custom = {
  id: 'custom-layout', name: '  阅读  ', visible: false, builtin: true,
  width: { mode: 'ratio', value: 0.12 }, height: { mode: 'px', value: 4100.8 },
  anchor: 'bottom-center', margin: 50, keepHorizontal: true,
};

test('default configuration has the required order, labels, dimensions, and independent nested values', () => {
  const config = defaultLayoutConfig();
  assert.equal(config.version, 1);
  assert.deepEqual(config.presets.map(({ id, name }) => [id, name]), [
    ['center', '居中'], ['fill', '填满'], ['full-height', '高度填满'],
    ['left-third', '左 1/3'], ['right-third', '右 1/3'], ['left-half', '左半屏'],
    ['right-half', '右半屏'], ['compact-quarter', '小窗 1/4'],
  ]);
  assert.deepEqual(config.presets, fixtures.defaults);
  assert.deepEqual(config.presets[2].width, { mode: 'keep' });
  assert.equal(config.presets[2].keepHorizontal, true);
  assert.equal(config.presets[3].width.value, 1 / 3);
  assert.deepEqual(config.presets.filter(({ visible }) => !visible).map(({ id }) => id), ['right-third']);
  assert.deepEqual(config.presets.at(-1).quickAnchors, COMPACT_ANCHORS);
  config.presets[0].width.value = 1;
  config.presets.at(-1).quickAnchors.pop();
  assert.equal(defaultLayoutConfig().presets[0].width.value, 0.6);
  assert.deepEqual(defaultLayoutConfig().presets.at(-1).quickAnchors, COMPACT_ANCHORS);
});

test('valid custom and edited built-in presets retain order, visibility and preferred anchor', () => {
  const edited = { ...compact, name: '阅读小窗', anchor: 'center-left', quickAnchors: ['center'] };
  const config = normalizeLayoutConfig({
    version: 1,
    presets: [custom, edited, null, { ...custom, name: '重复项' }, { ...center, visible: false }],
  });
  assert.deepEqual(config.presets[0], {
    id: 'custom-layout', name: '阅读', visible: false,
    width: { mode: 'ratio', value: 0.15 }, height: { mode: 'px', value: 4000 },
    anchor: 'bottom-center', margin: 48,
  });
  assert.deepEqual(config.presets[1], { ...edited, quickAnchors: COMPACT_ANCHORS });
  assert.deepEqual(config.presets[2], { ...center, visible: false });
  assert.equal(config.presets.length, 9);
  assert.deepEqual(normalizeLayoutConfig(config), config);
});

test('malformed stored JSON falls back or drops entries, and custom entries reserve room for built-ins', () => {
  for (const raw of [null, [], { version: 2, presets: [] }, { version: 1, presets: '[]' }]) {
    assert.deepEqual(normalizeLayoutConfig(raw), defaultLayoutConfig());
  }
  for (const invalid of [
    { id: '  ' }, { id: 0 }, { name: ' ' }, { name: '字'.repeat(25) }, { visible: 'false' },
    { anchor: 'constructor' }, { margin: '12' }, { margin: NaN }, { keepHorizontal: 'true' },
    { width: { mode: 'ratio', value: '0.5' } }, { width: { mode: 'px', value: Infinity } },
    { height: { mode: 'fit' } }, { quickAnchors: ['invalid'] }, { quickAnchors: 'center' },
  ]) {
    assert.equal(normalizeLayoutPreset({ ...custom, ...invalid }), null);
  }
  const clamped = normalizeLayoutPreset({ ...custom, margin: -1, height: { mode: 'px', value: 499.7 } });
  assert.equal(clamped.margin, 0);
  assert.equal(clamped.height.value, 500);
  assert.equal(normalizeLayoutPreset({ ...custom, id: '自定义:阅读' }).id, '自定义:阅读');
  const entries = Array.from({ length: 30 }, (_, n) => ({ ...custom, id: `user-${n}` }));
  const config = normalizeLayoutConfig({ version: 1, presets: [...entries, { ...fill, visible: false }] });
  assert.equal(config.presets.length, MAX_LAYOUT_PRESETS);
  assert.equal(config.presets.filter(({ builtin }) => builtin).length, 8);
  assert.deepEqual(config.presets.find(({ id }) => id === 'fill'), { ...fill, visible: false });
});

assert.equal(fixtures.version, 1);
assert.deepEqual(fixtures.geometry.slice(0, 9).map(({ preset }) => preset.anchor), ANCHORS);
const snapZones = new Map(fixtures.snapZones.map((zone) => [zone.id, zone]));
for (const { name, workArea, pointer, currentZoneId, expected } of fixtures.snapCases) {
  test(`shared snap zone · ${name}`, () => {
    assert.deepEqual(detectEdgeSnapZone(workArea, pointer, currentZoneId),
      expected === null ? null : snapZones.get(expected));
  });
}
for (const { name, preset, workArea, currentRect, constraints, expected } of fixtures.geometry) {
  test(`shared geometry · ${name}`, () => {
    assert.deepEqual(resolveLayoutRect(preset, workArea, currentRect, constraints), expected);
    assert.ok(expected.left >= workArea.left && expected.top >= workArea.top);
    assert.ok(expected.left + expected.width <= workArea.left + workArea.width);
    assert.ok(expected.top + expected.height <= workArea.top + workArea.height);
  });
}

test('previews retain ratio, margins and kept dimensions in the drawing coordinates', () => {
  assert.deepEqual(layoutPreviewRect(fill), { x: 0, y: 0, width: 72, height: 46 });
  const centeredFullHeight = { x: 24.5, y: 0, width: 23, height: 46 };
  assert.deepEqual(layoutPreviewRect(fullHeight), centeredFullHeight);
  assert.deepEqual(layoutPreviewRect({ ...fullHeight, keepHorizontal: false }), centeredFullHeight);
  assert.deepEqual(layoutPreviewRect(leftThird), { x: 0, y: 0, width: 24, height: 46 });
  assert.deepEqual(layoutPreviewRect(compact), { x: 53.6, y: 18.6, width: 17.6, height: 26.58 });
  assert.deepEqual(layoutPreviewRect({ ...compact, anchor: 'top-right' }, { width: 144, height: 90 }),
    { x: 107.2, y: 1.6, width: 35.2, height: 52 });
  assert.equal(formatLayoutSummary(leftThird), '1/3 × 全高 · 左上');
  assert.equal(formatLayoutSummary(compact), '25% × 520px · 右下');
});

test('rectangle comparison tolerates three pixels on each axis and rejects malformed persisted bounds', () => {
  const rect = { left: -60, top: 12, width: 420, height: 480 };
  assert.deepEqual(normalizeLayoutRect({ ...rect, extra: true }), rect);
  assert.equal(normalizeLayoutRect({ ...rect, width: '420' }), null);
  assert.equal(normalizeLayoutRect({ ...rect, width: 0 }), null);
  assert.equal(rectsMatch(rect, { ...rect, left: -63, width: 423 }), true);
  assert.equal(rectsMatch(rect, { ...rect, height: 484 }), false);
  assert.equal(rectsMatch(rect, { ...rect, top: 14 }, 1), false);
  assert.equal(rectsMatch(rect, null), false);
});
