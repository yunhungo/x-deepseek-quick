/**
 * @created 2026-11-11
 * @description 验证悬浮窗默认布局、尺寸记忆和标题栏恢复操作
 * @author yunhungo
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import * as windowLayout from '../../shared/window-layout.js';

const source = (await readFile(
  new URL('../../extension/source.js', import.meta.url),
  'utf8',
)).replace(/^import \{[\s\S]*?\} from '\.\.\/shared\/window-layout\.js';\s*/m, '');
function layout({ saved, remembered, deferred = false, visual } = {}) {
  const viewport = { width: 1200, height: 800 };
  const listeners = new Map();
  const timers = new Map();
  const frames = new Map();
  const writes = [];
  const storage = { floatingBounds: saved, floatingLayoutState: remembered };
  let nextTimer = 0;
  let receive;
  let resize;
  let resolveSettings;
  const settings = deferred
    ? new Promise((resolve) => {
        resolveSettings = resolve;
      })
    : Promise.resolve({ floatingBounds: saved });
  class Element {
    clientLeft = 1;
    clientTop = 1;
    listeners = new Map();
    addEventListener(type, handler) { this.listeners.set(type, handler); }
    emit(type, values = {}) {
      this.listeners.get(type)?.({ type, button: 0, pointerId: 1, preventDefault() {}, ...values });
    }
    setPointerCapture(id) { this.captured = id; }
    hasPointerCapture(id) { return this.captured === id; }
    releasePointerCapture() { this.captured = undefined; }
    style = {
      setProperty(key, value) {
        this[key] = value;
      },
      removeProperty(key) {
        delete this[key];
      },
    };
    dataset = {};
    children = [];
    append(...nodes) {
      this.children.push(...nodes);
    }
    attachShadow() {
      return (this.shadow = new Element());
    }
    getAttribute(key) {
      return this[key] || null;
    }
    setAttribute(key, value) {
      this[key] = value;
    }
    remove() {}
    getBoundingClientRect() {
      return {
        left:
          Number.parseFloat(
            this.style.left ?? this.style['--dsq-viewport-left'],
          ) || 0,
        top:
          Number.parseFloat(
            this.style.top ?? this.style['--dsq-viewport-top'],
          ) || 0,
        width: Math.min(
          Number.parseFloat(this.style.width) || 460,
          Number.parseFloat(this.style['--dsq-viewport-width']) ||
            viewport.width,
        ),
        height: Math.min(
          Number.parseFloat(this.style.height) ||
            Number.parseFloat(this.style['--dsq-viewport-height']) ||
            viewport.height,
          Number.parseFloat(this.style['--dsq-viewport-height']) ||
            viewport.height,
        ),
      };
    }
  }
  const root = new Element();
  root.querySelectorAll = () => [];
  const context = {
    ...windowLayout,
    window: {
      addEventListener(type, handler) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(handler);
      },
      removeEventListener(type, handler) {
        listeners.get(type)?.delete(handler);
      },
    },
    document: {
      documentElement: root,
      createElement: () => new Element(),
      hasFocus: () => true,
    },
    innerWidth: viewport.width,
    innerHeight: viewport.height,
    CSSStyleSheet: class { replaceSync() {} },
    ResizeObserver: class {
      constructor(callback) {
        resize = callback;
      }
      observe() {}
    },
    chrome: {
      storage: {
        local: {
          get: (key) => key === 'floatingBounds' ? settings :
            Promise.resolve(Object.fromEntries([key].flat().map((name) => [name, storage[name]]))),
          set: async (value) => {
            writes.push(value);
            Object.assign(storage, value);
          },
        },
      },
      runtime: {
        id: 'test-id',
        getURL: (value) => `chrome-extension://test-id/${value}`,
        onMessage: {
          addListener: (handler) => {
            receive = handler;
          },
        },
      },
    },
    setTimeout(callback) {
      const id = ++nextTimer;
      timers.set(id, callback);
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    setInterval() { return ++nextTimer; },
    clearInterval() {},
    requestAnimationFrame(callback) {
      const id = ++nextTimer;
      frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame(id) { frames.delete(id); },
  };
  const visualListeners = new Map();
  if (visual)
    context.window.visualViewport = {
      ...visual,
      addEventListener(type, callback) {
        visualListeners.set(type, callback);
      },
    };
  vm.createContext(context);
  vm.runInContext(source, context);
  const box = root.children[0].shadow.children.find(
    (node) => node.className === 'floating',
  );
  const preview = root.children[0].shadow.children.find((node) => node.className === 'snap-preview');
  return {
    box,
    preview,
    writes,
    storage,
    handle(direction) {
      return box.children.find((node) => node.dataset.resize === direction);
    },
    event(type, extra) {
      for (const callback of listeners.get(type) || []) callback(extra);
    },
    flushFrame() {
      const callbacks = [...frames.values()];
      frames.clear();
      callbacks.forEach((callback) => callback());
    },
    resizeVisualViewport(values) {
      Object.assign(context.window.visualViewport, values);
      visualListeners.get('resize')();
      resize();
    },
    message(type, extra = {}) {
      return new Promise((reply) =>
        receive({ type, ...extra }, { id: 'test-id' }, reply),
      );
    },
    loadSettings() {
      resolveSettings({ floatingBounds: saved });
    },
    observeResize() {
      resize();
    },
    flush() {
      const callbacks = [...timers.values()];
      timers.clear();
      callbacks.forEach((callback) => callback());
    },
    resizeViewport(width, height) {
      viewport.width = context.innerWidth = width;
      viewport.height = context.innerHeight = height;
      for (const callback of listeners.get('resize') || []) callback();
      resize();
    },
  };
}

test('default layout remains full-height as the viewport changes instead of storing a frozen size', async () => {
  const state = layout();
  await state.message('show-floating');
  state.observeResize();
  state.flush();
  assert.equal(state.writes.at(-1).floatingBounds, null);
  state.resizeViewport(240, 200);
  state.flush();
  assert.deepEqual(state.box.getBoundingClientRect(), {
    left: 0,
    top: 0,
    width: 240,
    height: 200,
  });
  assert.equal(state.writes.at(-1).floatingBounds, null);
});

test('saved custom dimensions fit the current viewport without leaving the title bar offscreen', async () => {
  const state = layout({
    saved: { version: 2, left: 1100, top: 750, width: 600, height: 500 },
  });
  await state.message('show-floating');
  assert.deepEqual(state.box.getBoundingClientRect(), {
    left: 600,
    top: 300,
    width: 600,
    height: 500,
  });
  await state.message('hide-floating');
  state.resizeViewport(320, 240);
  state.flush();
  await state.message('show-floating');
  assert.deepEqual(state.box.getBoundingClientRect(), {
    left: 0,
    top: 0,
    width: 320,
    height: 240,
  });
});

test('reset clears custom geometry, persists default mode, and survives a late settings response', async () => {
  const state = layout({
    saved: { version: 2, left: 80, top: 90, width: 600, height: 500 },
    deferred: true,
  });
  await state.message('show-floating');
  Object.assign(state.box.style, {
    left: '80px',
    top: '90px',
    width: '600px',
    height: '500px',
  });
  await state.message('reset-floating');
  state.loadSettings();
  await Promise.resolve();
  assert.deepEqual(state.box.getBoundingClientRect(), {
    left: 0,
    top: 0,
    width: 460,
    height: 800,
  });
  assert.equal(state.writes.at(-1).floatingBounds, null);
  state.resizeViewport(1500, 1000);
  state.flush();
  assert.equal(state.box.getBoundingClientRect().height, 1000);
  assert.equal(state.writes.at(-1).floatingBounds, null);
});

test('manual resize still saves custom dimensions after returning to default mode', async () => {
  const state = layout();
  await state.message('show-floating');
  await state.message('reset-floating');
  const handle = state.handle('se');
  handle.emit('pointerdown', { clientX: 458, clientY: 798 });
  handle.emit('pointerup', { clientX: 638, clientY: 498 });
  const saved = state.writes.at(-1).floatingBounds;
  assert.equal(saved.version, 2);
  assert.equal(saved.width, 640);
  assert.equal(saved.height, 500);
});

const resizeCases = [
  ['n', [200, 320, 700, 280], [200, 0, 700, 600]],
  ['s', [200, 100, 700, 280], [200, 100, 700, 700]],
  ['e', [200, 100, 300, 500], [200, 100, 1000, 500]],
  ['w', [600, 100, 300, 500], [0, 100, 900, 500]],
  ['ne', [200, 320, 300, 280], [200, 0, 1000, 600]],
  ['nw', [600, 320, 300, 280], [0, 0, 900, 600]],
  ['se', [200, 100, 300, 280], [200, 100, 1000, 700]],
  ['sw', [600, 100, 300, 280], [0, 100, 900, 700]],
];
for (const [direction, minimum, maximum] of resizeCases) {
  test(`the ${direction} handle coalesces moves and anchors the opposite edges`, async () => {
    const saved = { version: 2, left: 200, top: 100, width: 700, height: 500 };
    const state = layout({ saved });
    await state.message('show-floating');
    const handle = state.handle(direction);
    const x = direction.includes('w') ? 200 : 900;
    const y = direction.includes('n') ? 100 : 600;
    const dx = direction.includes('w') ? 1000 : -1000;
    const dy = direction.includes('n') ? 1000 : -1000;
    const rect = () => Object.values(state.box.getBoundingClientRect());
    handle.emit('pointerdown', { clientX: x, clientY: y });
    assert.equal(state.box.dataset.interacting, 'true');
    assert.equal(handle.captured, 1);
    handle.emit('pointermove', { clientX: x + dx / 2, clientY: y + dy / 2 });
    handle.emit('pointermove', { clientX: x + dx, clientY: y + dy });
    assert.deepEqual(rect(), [200, 100, 700, 500]);
    state.flushFrame();
    assert.deepEqual(rect(), minimum);
    handle.emit('pointerup', { clientX: x - dx, clientY: y - dy });
    assert.deepEqual(rect(), maximum);
    assert.deepEqual(Object.values(state.storage.floatingBounds), [2, ...maximum]);
    assert.equal(state.box.dataset.interacting, undefined);
    assert.equal(handle.captured, undefined);
  });
}

test('the direct drag channel moves by transform, morphs a single preview, and remembers the snap', async () => {
  const state = layout({ saved: { version: 2, left: 300, top: 100, width: 500, height: 500 } });
  await state.message('show-floating');
  const drag = (phase, extra) => state.message('floating-drag', { phase, ...extra });
  await drag('start', { panelX: 149, panelY: 19 });
  assert.equal(state.box.dataset.interacting, 'true');
  await drag('move', { dx: 150, dy: -110 });
  assert.equal(state.preview.dataset.zone, 'fill');
  assert.equal(state.box.style.left, '300px');
  assert.equal(state.box.style.transform, 'translate3d(150px, -110px, 0)');
  await drag('move', { dx: -200, dy: -110 });
  assert.equal(state.preview.dataset.zone, 'snap-top-left-half');
  assert.equal(state.preview.dataset.morphing, 'true');
  assert.equal(state.preview.children[0].textContent, '左上 1/2');
  assert.equal(state.preview.style.width, '600px');
  assert.equal(state.writes.length, 0);
  await drag('end', { dx: -200, dy: -110 });
  assert.equal(state.preview.dataset.zone, undefined);
  assert.equal(state.box.dataset.interacting, undefined);
  assert.equal(state.box.style.transform, undefined);
  assert.equal(state.storage.floatingLayoutState.preset.id, 'snap-top-left-half');
  assert.deepEqual(state.box.getBoundingClientRect(), { left: 0, top: 0, width: 600, height: 400 });
  const handle = state.handle('se');
  handle.emit('pointerdown', { clientX: 598, clientY: 398 });
  handle.emit('pointerup', { clientX: 998, clientY: 548 });
  assert.equal((await state.message('floating-layout-state')).drifted, true);
  await state.message('reset-floating');
  assert.deepEqual(state.box.getBoundingClientRect(), { left: 0, top: 0, width: 600, height: 400 });
});

test('cancel, Escape and pagehide clear the preview and persist the drop without replacing the last snap', async () => {
  for (const cancel of ['cancel', 'keydown', 'pagehide']) {
    const state = layout({ saved: { version: 2, left: 300, top: 100, width: 500, height: 500 } });
    await state.message('show-floating');
    await state.message('apply-floating-layout', { preset: windowLayout.defaultLayoutConfig().presets[0] });
    await state.message('floating-drag', { phase: 'start', panelX: 149, panelY: 19 });
    await state.message('floating-drag', { phase: 'move', dx: -380, dy: 300 });
    assert.equal(state.preview.dataset.zone, 'left-third');
    if (cancel === 'cancel') await state.message('floating-drag', { phase: 'cancel' });
    else state.event(cancel, { key: 'Escape', preventDefault() {} });
    assert.equal(state.preview.dataset.zone, undefined);
    assert.equal(state.box.dataset.interacting, undefined);
    assert.equal(state.storage.floatingBounds.left, 0);
    assert.equal(state.storage.floatingLayoutState.preset.id, 'center');
  }
});

const panel = await readFile(new URL('../../extension/panel.js', import.meta.url), 'utf8');

test('the toolbar batches cumulative drag updates and sends them directly to the source frame', () => {
  const start = panel.indexOf('let pointer;\nconst toolbar');
  const end = panel.indexOf('function deliver', start);
  const events = new Map();
  const frames = new Map();
  const messages = [];
  let captured;
  let nextFrame = 0;
  const toolbar = {
    addEventListener: (name, handler) => events.set(name, handler),
    setPointerCapture: (id) => { captured = id; },
    hasPointerCapture: (id) => id === captured,
    releasePointerCapture: () => { captured = undefined; },
  };
  vm.runInNewContext(panel.slice(start, end), {
    floating: true,
    sourceTab: 42,
    document: { querySelector: () => toolbar },
    window: { addEventListener: (name, handler) => events.set(name, handler) },
    requestAnimationFrame: (callback) => { frames.set(++nextFrame, callback); return nextFrame; },
    cancelAnimationFrame: (id) => frames.delete(id),
    chrome: { tabs: { sendMessage: async (tab, message, options) => {
      assert.equal(tab, 42);
      assert.equal(options.frameId, 0);
      assert.equal(message.type, 'floating-drag');
      messages.push({ ...message });
    } } },
  });
  const mouse = { pointerId: 9, button: 0, target: { closest: () => null },
    screenX: 200, screenY: 100, clientX: 66, clientY: 20 };
  events.get('pointerdown')(mouse);
  events.get('pointermove')({ ...mouse, screenX: 220 });
  events.get('pointermove')({ ...mouse, screenX: 240, screenY: 120 });
  assert.equal(frames.size, 1);
  assert.deepEqual(messages, [{ type: 'floating-drag', phase: 'start', panelX: 66, panelY: 20 }]);
  const [frame] = frames.values();
  frames.clear();
  frame();
  events.get('pointermove')({ ...mouse, screenX: 280 });
  events.get('pointerup')({ ...mouse, screenX: 300 });
  events.get('lostpointercapture')(mouse);
  assert.equal(frames.size, 0);
  assert.equal(captured, undefined);
  assert.deepEqual(messages.slice(1), [
    { type: 'floating-drag', phase: 'move', dx: 40, dy: 20 },
    { type: 'floating-drag', phase: 'end', dx: 100, dy: 0 },
  ]);
});

function toolbarDoubleClick(floating, request) {
  const start = panel.indexOf('toolbar.addEventListener(\'dblclick\'');
  const end = panel.indexOf('toolbar.addEventListener(\'pointerdown\'', start);
  const handlerSource = panel.slice(start, end);
  let handler;
  vm.runInNewContext(`let pointer; ${handlerSource}`, {
    floating,
    toolbar: {
      addEventListener(_type, callback) {
        handler = callback;
      },
    },
    act: (callback) => callback(),
    request,
  });
  return handler;
}

test('title-bar double-click restores only a floating panel and leaves toolbar buttons alone', () => {
  for (const floating of [true, false]) {
    const requests = [];
    const handler = toolbarDoubleClick(floating, (type) => requests.push(type));
    let prevented = false;
    handler({
      target: { closest: () => ({}) },
      preventDefault() {
        prevented = true;
      },
    });
    assert.equal(requests.length, 0);
    handler({
      target: { closest: () => null },
      preventDefault() {
        prevented = true;
      },
    });
    assert.equal(requests.length, floating ? 1 : 0);
    if (floating) assert.equal(requests[0], 'reset-floating');
    assert.equal(prevented, floating);
  }
});

const custom = {
  id: 'custom-reading', name: '阅读', visible: true, anchor: 'center-right', margin: 10,
  width: { mode: 'ratio', value: .5 }, height: { mode: 'px', value: 540 },
};
const expectedRects = [
  [240, 80, 720, 640], [0, 0, 1200, 800], [0, 0, 460, 800],
  [0, 0, 400, 800], [800, 0, 400, 800], [0, 0, 600, 800],
  [600, 0, 600, 800], [884, 264, 300, 520], [600, 130, 590, 540],
];
const presets = [...windowLayout.defaultLayoutConfig().presets, custom];
for (const [index, preset] of presets.entries()) {
  test(`applying ${preset.id} saves the preset and opens at the same bounds`, async () => {
    const state = layout();
    await state.message('show-floating');
    await state.message('apply-floating-layout', { preset });
    const [left, top, width, height] = expectedRects[index];
    const expected = { left, top, width, height };
    assert.deepEqual(state.box.getBoundingClientRect(), expected);
    assert.equal(state.box.dataset.layoutAnimating, 'true');
    const active = await state.message('floating-layout-state');
    assert.equal(active.activePresetId, preset.id);
    assert.equal(active.drifted, false);
    assert.deepEqual(active.rememberedPreset, preset);
    assert.deepEqual({ ...state.storage.floatingBounds }, { version: 2, ...expected });
    assert.equal(state.storage.floatingLayoutState.version, 1);
    state.observeResize();
    assert.equal(state.writes.length, 1);
    state.flush();
    assert.equal(state.box.dataset.layoutAnimating, undefined);
    const reopened = layout({
      saved: state.storage.floatingBounds,
      remembered: state.storage.floatingLayoutState,
    });
    await reopened.message('show-floating');
    assert.deepEqual(reopened.box.getBoundingClientRect(), expected);
    assert.equal((await reopened.message('floating-layout-state')).activePresetId, preset.id);
  });
}

test('title-bar double-click reapplies the remembered preset after manual resize and viewport shrink', async () => {
  const state = layout();
  let restore;
  const doubleClick = toolbarDoubleClick(true, (type) => { restore = state.message(type); });
  const blank = { target: { closest: () => null }, preventDefault() {} };
  await state.message('show-floating');
  await state.message('apply-floating-layout', { preset: custom });
  state.flush();
  const handle = state.handle('se');
  handle.emit('pointerdown', { clientX: 1188, clientY: 668 });
  handle.emit('pointerup', { clientX: 998, clientY: 448 });
  state.flush();
  assert.equal(state.storage.floatingBounds.width, 400);
  assert.equal((await state.message('floating-layout-state')).drifted, true);
  doubleClick(blank);
  await restore;
  assert.deepEqual(state.box.getBoundingClientRect(), { left: 600, top: 130, width: 590, height: 540 });
  state.flush();
  state.resizeViewport(700, 400);
  assert.equal((await state.message('floating-layout-state')).drifted, true);
  doubleClick(blank);
  await restore;
  assert.deepEqual(state.box.getBoundingClientRect(), { left: 350, top: 10, width: 340, height: 380 });
  assert.equal((await state.message('floating-layout-state')).activePresetId, custom.id);
});

test('restore retains remembered size and x for keep dimensions through a narrow viewport', async () => {
  const state = layout({
    saved: { version: 2, left: 220, top: 80, width: 550, height: 450 },
  });
  await state.message('show-floating');
  await state.message('apply-floating-layout', { preset: presets.find(({ id }) => id === 'full-height') });
  state.resizeViewport(420, 360);
  await state.message('restore-floating-layout');
  assert.deepEqual(state.box.getBoundingClientRect(), { left: 0, top: 0, width: 420, height: 360 });
  state.resizeViewport(1200, 800);
  await state.message('reset-floating');
  assert.deepEqual(state.box.getBoundingClientRect(), { left: 220, top: 0, width: 550, height: 800 });
});

test('resizing the visual viewport during a transition retargets the preset and persists the final bounds', async () => {
  const state = layout({ visual: { width: 1200, height: 800 } });
  await state.message('show-floating');
  const center = presets[0];
  await state.message('apply-floating-layout', { preset: center });
  state.resizeVisualViewport({ width: 900, height: 650, offsetLeft: 10, offsetTop: 20 });
  assert.equal(state.box.dataset.layoutAnimating, 'true');
  const target = { left: 190, top: 85, width: 540, height: 520 };
  assert.deepEqual(state.box.getBoundingClientRect(), target);
  assert.equal((await state.message('floating-layout-state')).activePresetId, 'center');
  state.flush();
  state.flush();
  assert.deepEqual({ ...state.storage.floatingBounds }, { version: 2, ...target });
});

test('restoring a preset uses the settings definition saved since it was applied', async () => {
  const state = layout();
  await state.message('show-floating');
  await state.message('apply-floating-layout', { preset: custom });
  state.storage.windowLayouts = windowLayout.normalizeLayoutConfig({ version: 1,
    presets: [{ ...custom, height: { mode: 'px', value: 600 } }],
  });
  assert.equal((await state.message('floating-layout-state')).drifted, true);
  await state.message('restore-floating-layout');
  assert.deepEqual(state.box.getBoundingClientRect(), { left: 600, top: 100, width: 590, height: 600 });
});

test('invalid input cannot apply a layout, and toolbar double-click retains the legacy reset', async () => {
  const state = layout({ remembered: { version: 1, preset: { id: 'invalid' } } });
  await state.message('show-floating');
  assert.equal((await state.message('apply-floating-layout', { preset: { ...custom, anchor: 'invalid' } })).ok, false);
  assert.equal(state.writes.length, 0);
  await state.message('floating-drag', { phase: 'start', panelX: 150, panelY: 16 });
  await state.message('floating-drag', { phase: 'end', dx: 80, dy: 80 });
  let restore;
  const doubleClick = toolbarDoubleClick(true, (type) => { restore = state.message(type); });
  doubleClick({ target: { closest: () => null }, preventDefault() {} });
  await restore;
  assert.deepEqual(state.box.getBoundingClientRect(), { left: 0, top: 0, width: 460, height: 800 });
  assert.equal(state.storage.floatingBounds, null);
});

test('legacy automatic rectangles cannot override the full-height default', async () => {
  const state = layout({
    saved: { left: 80, top: 72, width: 600, height: 700 },
  });
  await state.message('show-floating');
  assert.deepEqual(state.box.getBoundingClientRect(), {
    left: 0,
    top: 0,
    width: 460,
    height: 800,
  });
  assert.equal(state.writes.at(-1).floatingBounds, null);
});

test('default bottom follows visual viewport changes even when layout viewport is taller', async () => {
  const state = layout({
    visual: { width: 1100, height: 640, offsetLeft: 0, offsetTop: 20 },
  });
  await state.message('show-floating');
  let bounds = state.box.getBoundingClientRect();
  assert.equal(bounds.top + bounds.height, 660);
  state.resizeVisualViewport({ height: 550, offsetTop: 0 });
  state.flush();
  bounds = state.box.getBoundingClientRect();
  assert.equal(bounds.top + bounds.height, 550);
  assert.equal(state.writes.at(-1).floatingBounds, null);
});

test('automatic resize observations do not turn default mode into a frozen custom height', async () => {
  const state = layout();
  await state.message('show-floating');
  const original = state.box.getBoundingClientRect.bind(state.box);
  state.box.getBoundingClientRect = () => ({ ...original(), height: 780 });
  state.observeResize();
  state.flush();
  assert.equal(state.writes.at(-1).floatingBounds, null);
  state.box.getBoundingClientRect = original;
  state.resizeViewport(1200, 900);
  state.flush();
  assert.equal(state.box.getBoundingClientRect().height, 900);
  assert.equal(state.writes.at(-1).floatingBounds, null);
});
