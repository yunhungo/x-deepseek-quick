/**
 * @created 2026-12-10
 * @description 校验窗口布局配置并计算跨平台的整数窗口位置
 * @author yunhungo
 */
export const ANCHOR_LABELS = Object.freeze({
  'top-left': '左上',
  'top-center': '上中',
  'top-right': '右上',
  'center-left': '左中',
  center: '居中',
  'center-right': '右中',
  'bottom-left': '左下',
  'bottom-center': '下中',
  'bottom-right': '右下',
});
export const ANCHORS = Object.freeze(Object.keys(ANCHOR_LABELS));
export const COMPACT_ANCHORS = Object.freeze([
  'bottom-left', 'bottom-right', 'center-left', 'center-right', 'top-right', 'center',
]);
export const MAX_LAYOUT_PRESETS = 24;
export const DIMENSION_LIMITS = Object.freeze({
  ratio: Object.freeze({ min: 0.15, max: 1 }),
  px: Object.freeze({ min: 240, max: 4000 }),
});
export const MAX_LAYOUT_MARGIN = 48;

const ratio = (value) => ({ mode: 'ratio', value });
const defaults = [
  { id: 'center', name: '居中', width: ratio(0.6), height: ratio(0.8), anchor: 'center' },
  { id: 'fill', name: '填满', width: ratio(1), height: ratio(1), anchor: 'center' },
  { id: 'full-height', name: '高度填满', width: { mode: 'keep' }, height: ratio(1), anchor: 'top-left', keepHorizontal: true },
  { id: 'left-third', name: '左 1/3', width: ratio(1 / 3), height: ratio(1), anchor: 'top-left' },
  { id: 'right-third', name: '右 1/3', width: ratio(1 / 3), height: ratio(1), anchor: 'top-right', visible: false },
  { id: 'left-half', name: '左半屏', width: ratio(0.5), height: ratio(1), anchor: 'top-left' },
  { id: 'right-half', name: '右半屏', width: ratio(0.5), height: ratio(1), anchor: 'top-right' },
  { id: 'compact-quarter', name: '小窗 1/4', width: ratio(0.25), height: { mode: 'px', value: 520 }, anchor: 'bottom-right', margin: 16, quickAnchors: COMPACT_ANCHORS },
].map((preset) => ({ builtin: true, visible: true, margin: 0, ...preset }));
const builtinPresets = new Map(defaults.map((preset) => [preset.id, preset]));

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isAnchor = (value) => typeof value === 'string' && Object.hasOwn(ANCHOR_LABELS, value);

function snapZone(id, label, preset) {
  return Object.freeze({ id, label, preset: Object.freeze({
    ...preset,
    width: Object.freeze({ ...preset.width }),
    height: Object.freeze({ ...preset.height }),
  }) });
}

function topSnap(side, position, size, width) {
  const id = `snap-top-${side}-${size}`;
  const label = `${position} ${size === 'third' ? '1/3' : '1/2'}`;
  return snapZone(id, label, {
    id, name: label, visible: true, width: ratio(width), height: ratio(0.5), anchor: `top-${side}`, margin: 0,
  });
}

const compactSnap = (side, label) => snapZone(`snap-bottom-${side}-compact`, label, {
  ...builtinPresets.get('compact-quarter'), anchor: `bottom-${side}`,
});
const topLeftThird = topSnap('left', '左上', 'third', 1 / 3);
const topLeftHalf = topSnap('left', '左上', 'half', 0.5);
const topRightThird = topSnap('right', '右上', 'third', 1 / 3);
const topRightHalf = topSnap('right', '右上', 'half', 0.5);
const fillSnap = snapZone('fill', '填满', builtinPresets.get('fill'));
const leftSnap = snapZone('left-third', '左 1/3', builtinPresets.get('left-third'));
const rightSnap = snapZone('right-third', '右 1/3', builtinPresets.get('right-third'));
const bottomLeft = compactSnap('left', '左下小窗');
const bottomRight = compactSnap('right', '右下小窗');

function hitSnapZone(x, y, width, height, edge) {
  const cornerY = Math.min(140, height * 0.22);
  const tightX = Math.min(width * 0.14, 180);
  const thirdX = width / 3;
  const bottomX = Math.min(width * 0.22, 240);
  const left = x <= edge;
  const right = x >= width - edge;
  const top = y <= edge;
  if ((top && x <= tightX) || (left && y <= cornerY)) return topLeftThird;
  if ((top && x >= width - tightX) || (right && y <= cornerY)) return topRightThird;
  if (top && x <= thirdX) return topLeftHalf;
  if (top && x >= width - thirdX) return topRightHalf;
  if (top) return fillSnap;
  const bottom = y >= height - edge;
  const lowerCorner = y >= height - cornerY;
  if ((left && lowerCorner) || (bottom && x <= bottomX)) return bottomLeft;
  if ((right && lowerCorner) || (bottom && x >= width - bottomX)) return bottomRight;
  if (y > cornerY && !lowerCorner) {
    if (left) return leftSnap;
    if (right) return rightSnap;
  }
  return null;
}

export function detectEdgeSnapZone(workArea, pointer, currentZoneId) {
  if (!normalizeLayoutRect(workArea) || !Number.isFinite(pointer?.x) || !Number.isFinite(pointer?.y)) return null;
  const { width, height } = workArea;
  const rx = pointer.x - workArea.left;
  const ry = pointer.y - workArea.top;
  const tolerance = 8;
  if (rx < -tolerance || rx > width + tolerance || ry < -tolerance || ry > height + tolerance) return null;
  const x = clamp(rx, 0, width);
  const y = clamp(ry, 0, height);
  return hitSnapZone(x, y, width, height, currentZoneId ? 38 : 24);
}

export function resizeFloatingRect(start, viewport, direction, dx, dy, { minWidth, minHeight }) {
  let { left, top } = start;
  let right = left + start.width;
  let bottom = top + start.height;
  const viewRight = viewport.left + viewport.width;
  const viewBottom = viewport.top + viewport.height;
  // The starting rectangle already fits the viewport. Clamp only the moving edges.
  if (direction.includes('w')) left = clamp(left + dx, viewport.left, right - Math.min(minWidth, right - viewport.left));
  if (direction.includes('e')) right = clamp(right + dx, left + Math.min(minWidth, viewRight - left), viewRight);
  if (direction.includes('n')) top = clamp(top + dy, viewport.top, bottom - Math.min(minHeight, bottom - viewport.top));
  if (direction.includes('s')) bottom = clamp(bottom + dy, top + Math.min(minHeight, viewBottom - top), viewBottom);
  return { left, top, width: right - left, height: bottom - top };
}

function normalizeDimension(raw) {
  if (!isRecord(raw)) return null;
  if (raw.mode === 'keep') return { mode: 'keep' };
  if ((raw.mode !== 'ratio' && raw.mode !== 'px') || !Number.isFinite(raw.value)) return null;
  const { min, max } = DIMENSION_LIMITS[raw.mode];
  const value = raw.mode === 'px' ? Math.round(raw.value) : raw.value;
  return { mode: raw.mode, value: clamp(value, min, max) };
}

export function normalizeLayoutPreset(raw) {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id.trim() || typeof raw.name !== 'string' ||
      typeof raw.visible !== 'boolean' || !isAnchor(raw.anchor) || !Number.isFinite(raw.margin) ||
      (raw.builtin !== undefined && typeof raw.builtin !== 'boolean') ||
      (raw.keepHorizontal !== undefined && typeof raw.keepHorizontal !== 'boolean')) return null;
  const name = raw.name.trim();
  const width = normalizeDimension(raw.width);
  const height = normalizeDimension(raw.height);
  if (!name || [...name].length > 24 || !width || !height) return null;
  if (raw.quickAnchors !== undefined &&
      (!Array.isArray(raw.quickAnchors) || raw.quickAnchors.length > ANCHORS.length ||
        !Array.from(raw.quickAnchors).every(isAnchor))) return null;

  const builtin = builtinPresets.get(raw.id);
  const quickAnchors = builtin?.quickAnchors ?? raw.quickAnchors;
  return {
    id: raw.id,
    name,
    ...(builtin ? { builtin: true } : {}),
    visible: raw.visible,
    width,
    height,
    anchor: raw.anchor,
    ...(raw.keepHorizontal === true && width.mode === 'keep' ? { keepHorizontal: true } : {}),
    margin: clamp(Math.round(raw.margin), 0, MAX_LAYOUT_MARGIN),
    ...(quickAnchors?.length ? { quickAnchors: [...new Set(quickAnchors)] } : {}),
  };
}

export function defaultLayoutConfig() {
  return { version: 1, presets: defaults.map(normalizeLayoutPreset) };
}

export function normalizeLayoutConfig(raw) {
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.presets)) return defaultLayoutConfig();
  const presets = [];
  const seen = new Set();
  let customCount = 0;
  for (const entry of raw.presets) {
    const preset = normalizeLayoutPreset(entry);
    if (!preset || seen.has(preset.id)) continue;
    if (!preset.builtin && customCount >= MAX_LAYOUT_PRESETS - defaults.length) continue;
    if (!preset.builtin) customCount++;
    seen.add(preset.id);
    presets.push(preset);
    if (presets.length === MAX_LAYOUT_PRESETS) break;
  }
  for (const preset of defaults) {
    if (!seen.has(preset.id)) presets.push(normalizeLayoutPreset(preset));
  }
  return { version: 1, presets };
}

function resolveDimension(spec, available, current, minimum) {
  let size = current;
  if (spec.mode === 'ratio') size = available * spec.value;
  if (spec.mode === 'px') size = spec.value;
  return clamp(Math.round(size), minimum, available);
}

function anchorOffset(position, available) {
  if (position === 'center') return Math.round(available / 2);
  return position === 'right' || position === 'bottom' ? available : 0;
}

export function resolveLayoutRect(preset, workArea, currentRect, { minWidth, minHeight }) {
  // Round edges inward before sizing so the integer rectangle fits a fractional viewport.
  const areaLeft = Math.ceil(workArea.left);
  const areaTop = Math.ceil(workArea.top);
  const areaWidth = Math.max(1, Math.floor(workArea.left + workArea.width) - areaLeft);
  const areaHeight = Math.max(1, Math.floor(workArea.top + workArea.height) - areaTop);
  const minimumWidth = Math.min(Math.max(1, Math.ceil(minWidth)), areaWidth);
  const minimumHeight = Math.min(Math.max(1, Math.ceil(minHeight)), areaHeight);
  // Reduce the uniform inset when either axis needs the space for its minimum.
  const margin = clamp(Math.round(preset.margin), 0, Math.floor(Math.min(
    areaWidth - minimumWidth, areaHeight - minimumHeight,
  ) / 2));
  const usableWidth = Math.max(1, areaWidth - margin * 2);
  const usableHeight = Math.max(1, areaHeight - margin * 2);
  const width = resolveDimension(preset.width, usableWidth, currentRect.width, minimumWidth);
  const height = resolveDimension(preset.height, usableHeight, currentRect.height, minimumHeight);
  const [vertical, horizontal = 'center'] = preset.anchor.split('-');
  const left = preset.keepHorizontal
    ? Math.round(currentRect.left)
    : areaLeft + margin + anchorOffset(horizontal, usableWidth - width);
  const top = areaTop + margin + anchorOffset(vertical, usableHeight - height);

  return {
    left: clamp(left, areaLeft + margin, areaLeft + areaWidth - margin - width),
    top: clamp(top, areaTop + margin, areaTop + areaHeight - margin - height),
    width,
    height,
  };
}

export function layoutPreviewRect(preset, canvas = { width: 72, height: 46 }, reference = { width: 1440, height: 900 }) {
  const keepHorizontal = preset.keepHorizontal || preset.width.mode === 'keep';
  const previewWidth = 460;
  const { left, top, width, height } = resolveLayoutRect(
    { ...preset, keepHorizontal },
    { left: 0, top: 0, ...reference },
    { left: (reference.width - previewWidth) / 2, top: 0, width: previewWidth, height: 640 },
    { minWidth: 1, minHeight: 1 },
  );
  const scale = (size, extent, total) => Math.round(size * extent / total * 100) / 100;
  return {
    x: scale(left, canvas.width, reference.width),
    y: scale(top, canvas.height, reference.height),
    width: scale(width, canvas.width, reference.width),
    height: scale(height, canvas.height, reference.height),
  };
}

export function normalizeLayoutRect(raw) {
  if (!isRecord(raw) || !['left', 'top', 'width', 'height'].every((key) => Number.isFinite(raw[key])) ||
      raw.width <= 0 || raw.height <= 0 ||
      !Number.isFinite(raw.left + raw.width) || !Number.isFinite(raw.top + raw.height)) return null;
  return { left: raw.left, top: raw.top, width: raw.width, height: raw.height };
}

export function rectsMatch(a, b, tolerance = 3) {
  return Boolean(a && b && ['left', 'top', 'width', 'height'].every(
    (key) => Math.abs(a[key] - b[key]) <= tolerance,
  ));
}

export function formatLayoutDimension(spec, axis) {
  if (spec.mode === 'keep') return '保持当前';
  if (spec.mode === 'px') return `${spec.value}px`;
  if (spec.value === 1) return axis === 'height' ? '全高' : '全宽';
  if (spec.value === 1 / 3) return '1/3';
  if (spec.value === 2 / 3) return '2/3';
  return `${Math.round(spec.value * 10000) / 100}%`;
}

export function formatLayoutSummary(preset) {
  const width = formatLayoutDimension(preset.width, 'width');
  const height = formatLayoutDimension(preset.height, 'height');
  return `${width} × ${height} · ${preset.keepHorizontal ? '水平位置不变' : ANCHOR_LABELS[preset.anchor]}`;
}
