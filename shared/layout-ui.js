/**
 * @created 2026-12-10
 * @description 渲染可复用的窗口布局弹窗、设置列表与实时编辑器
 * @author yunhungo
 */
import {
  ANCHORS,
  ANCHOR_LABELS,
  DIMENSION_LIMITS,
  MAX_LAYOUT_MARGIN,
  MAX_LAYOUT_PRESETS,
  defaultLayoutConfig,
  formatLayoutDimension,
  formatLayoutSummary,
  layoutPreviewRect,
  normalizeLayoutConfig,
  normalizeLayoutPreset,
} from './window-layout.js';

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text, className, click) {
  const node = element('button', className, text);
  node.type = 'button';
  node.addEventListener('click', click);
  return node;
}

function svgElement(tag, attributes) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  return node;
}

const previewCanvas = { width: 72, height: 45 };

export function renderLayoutThumbnail(preset) {
  const svg = svgElement('svg', {
    class: 'layout-thumbnail', viewBox: '0 0 74 47', 'aria-hidden': 'true', focusable: 'false',
  });
  const bezel = svgElement('rect', { class: 'layout-bezel', x: .5, y: .5, width: 73, height: 46, rx: 5 });
  const guides = svgElement('path', { class: 'layout-guides', d: 'M37 1v45M1 23.5h72' });
  const { x, y, width, height } = layoutPreviewRect(preset, previewCanvas);
  // Inset the stroke so even a full-screen preview stays inside the bezel.
  const left = 1.75 + x * 70.5 / 72;
  const top = 1.75 + y * 43.5 / 45;
  const w = width * 70.5 / 72;
  const h = height * 43.5 / 45;
  const window = svgElement('rect', {
    class: 'layout-window', x: left, y: top, width: w, height: h, rx: 2.5,
  });
  svg.append(bezel, guides, window);
  if (w >= 8 && h >= 7) {
    svg.append(
      svgElement('path', { class: 'layout-window-bar', d: `M${left} ${top + 4.5}h${w}` }),
      svgElement('circle', { class: 'layout-window-dot', cx: left + 3.2, cy: top + 2.4, r: .7 }),
    );
  }
  if ((preset.keepHorizontal || preset.width.mode === 'keep') && preset.height.mode !== 'keep' && w >= 8 && h >= 20) {
    const center = left + w / 2;
    const start = top + 9;
    const end = top + h - 5;
    svg.append(svgElement('path', {
      class: 'layout-window-stretch',
      d: `M${center} ${start}V${end}m-2.5-2.5 2.5 2.5 2.5-2.5M${center - 2.5} ${start + 2.5}l2.5-2.5 2.5 2.5`,
    }));
  }
  return svg;
}

function presetCopy(preset, summary) {
  const copy = element('span', 'layout-copy');
  copy.append(element('span', 'layout-name', preset.name), element('span', 'layout-spec', summary));
  return copy;
}

export function mountLayoutPopover(container, options) {
  let config = normalizeLayoutConfig(options.config);
  let state = {};
  const heading = element('div', 'layout-popover-heading');
  const title = element('h2', 'layout-popover-title', '窗口布局');
  const actions = element('div', 'layout-actions');
  const restore = button('恢复上次', 'layout-action', options.onRestore);
  const manage = button('自定义', 'layout-action layout-manage', options.onManage);
  actions.append(restore, manage);
  heading.append(title, actions);
  const grid = element('div', 'layout-grid');
  const empty = element('p', 'layout-empty', '暂无显示的布局');
  container.classList.add('layout-popover');
  container.setAttribute('role', 'dialog');
  container.setAttribute('aria-label', title.textContent);
  container.replaceChildren(heading, grid, empty);

  function quickCard(preset) {
    const card = element('div', 'layout-card-quick');
    card.setAttribute('role', 'group');
    card.setAttribute('aria-label', preset.name);
    const heading = element('div', 'layout-quick-heading');
    heading.append(element('span', 'layout-name', preset.name), element('span', 'layout-quick-hint',
      preset.width.mode === 'ratio' && preset.width.value === .25 && preset.height.mode === 'px'
        ? '宽 1/4 · 固定高度'
        : `${formatLayoutDimension(preset.width, 'width')} × ${formatLayoutDimension(preset.height, 'height')}`));
    const positions = element('div', 'layout-quick-positions');
    // Include an edited default position even if it is outside the standard six.
    for (const anchor of ANCHORS.filter((anchor) => preset.quickAnchors.includes(anchor) || anchor === preset.anchor)) {
      const choice = { ...preset, anchor };
      const position = button(ANCHOR_LABELS[anchor], 'layout-position', () => options.onApply(choice));
      position.style.gridArea = anchor;
      position.dataset.layoutChoice = preset.id;
      position.dataset.layoutAnchor = anchor;
      position.setAttribute('aria-label', `${preset.name} · ${ANCHOR_LABELS[anchor]}`);
      position.title = formatLayoutSummary(choice);
      position.dataset.preferred = String(anchor === preset.anchor);
      positions.append(position);
    }
    card.append(heading, positions);
    return card;
  }

  function focus() {
    const target = grid.querySelector('[aria-pressed=true]') ?? grid.querySelector('button') ?? manage;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest' });
  }

  function updateSelection() {
    const restoreFocused = document.activeElement === restore;
    restore.hidden = !state.rememberedPreset && !options.restoreDefault;
    if (options.restoreDefault) restore.textContent = state.rememberedPreset ? '恢复上次' : '恢复默认';
    for (const choice of grid.querySelectorAll('button')) {
      const { layoutChoice, layoutAnchor } = choice.dataset;
      choice.setAttribute('aria-pressed', String(state.activePresetId === layoutChoice &&
        (!layoutAnchor || layoutAnchor === state.rememberedPreset?.anchor)));
    }
    if (restoreFocused && restore.hidden) focus();
  }

  function render() {
    const { layoutChoice: choice, layoutAnchor: anchor } = document.activeElement?.dataset ?? {};
    const presets = config.presets.filter(({ visible }) => visible);
    let unpaired;
    const cards = presets.map((preset) => {
      if (preset.quickAnchors) {
        unpaired?.classList.add('layout-card-wide');
        unpaired = undefined;
        return quickCard(preset);
      }
      const card = button(undefined, 'layout-card', () => options.onApply(preset));
      card.dataset.layoutChoice = preset.id;
      card.title = formatLayoutSummary(preset);
      card.append(renderLayoutThumbnail(preset), element('span', 'layout-name', preset.name));
      unpaired = unpaired ? undefined : card;
      return card;
    });
    unpaired?.classList.add('layout-card-wide');
    grid.replaceChildren(...cards);
    empty.hidden = presets.length !== 0;
    updateSelection();
    if (choice && !container.hidden) {
      const previous = [...grid.querySelectorAll('button')].find(({ dataset }) =>
        dataset.layoutChoice === choice && dataset.layoutAnchor === anchor);
      if (previous) previous.focus({ preventScroll: true });
      else focus();
    }
  }

  container.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    options.onClose();
  });
  render();
  return {
    focus,
    setConfig(raw) {
      const next = normalizeLayoutConfig(raw);
      if (JSON.stringify(next) === JSON.stringify(config)) return;
      config = next;
      render();
    },
    setState(next) {
      state = {
        activePresetId: typeof next?.activePresetId === 'string' ? next.activePresetId : null,
        rememberedPreset: normalizeLayoutPreset(next?.rememberedPreset),
      };
      updateSelection();
    },
  };
}

const dimensionChips = {
  width: [['1/4', .25], ['1/3', 1 / 3], ['1/2', .5], ['2/3', 2 / 3], ['3/4', .75], ['100%', 1]],
  height: [['50%', .5], ['65%', .65], ['80%', .8], ['100%', 1]],
};
const dimensionDefaults = { width: { ratio: .5, px: 600 }, height: { ratio: .8, px: 520 } };

function makeFieldset(label) {
  const field = element('fieldset', 'layout-field');
  field.append(element('legend', '', label));
  return field;
}

function numberInput(min, max, step) {
  const input = element('input', 'layout-input');
  input.type = 'number';
  input.min = String(min);
  input.max = String(max);
  input.step = step;
  input.required = true;
  return input;
}

function dimensionControl(axis, label, update) {
  const field = makeFieldset(label);
  const modes = element('div', 'layout-modes');
  const chips = element('div', 'layout-chips');
  const numeric = element('label', 'layout-number');
  const input = numberInput(15, 100, 'any');
  const unit = element('span', 'layout-unit');
  numeric.append(input, unit);
  const values = {};
  let mode;
  const modeButtons = Object.entries({ ratio: '比例', px: '像素', keep: '保持当前' }).map(([key, text]) => {
    const choice = button(text, 'layout-choice', () => {
      set({ mode: key, value: values[key] });
      update();
    });
    modes.append(choice);
    return [key, choice];
  });
  const chipButtons = dimensionChips[axis].map(([text, value]) => {
    const choice = button(text, 'layout-choice', () => {
      set({ mode: 'ratio', value });
      update();
    });
    chips.append(choice);
    return [value, choice];
  });

  function read() {
    if (mode === 'keep') return { mode };
    if (!input.validity.valid) return null;
    const value = mode === 'ratio' ? input.valueAsNumber / 100 : input.valueAsNumber;
    return { mode, value: values[mode] ?? value };
  }

  function updateChips() {
    const value = read()?.value;
    for (const [ratio, choice] of chipButtons) {
      choice.setAttribute('aria-pressed', String(mode === 'ratio' && value === ratio));
    }
  }

  function set(spec) {
    mode = spec.mode;
    for (const [key, node] of modeButtons) node.setAttribute('aria-pressed', String(key === mode));
    numeric.hidden = mode === 'keep';
    input.disabled = numeric.hidden;
    if (!numeric.hidden) {
      const scale = mode === 'ratio' ? 100 : 1;
      const { min, max } = DIMENSION_LIMITS[mode];
      input.min = String(min * scale);
      input.max = String(max * scale);
      input.step = mode === 'ratio' ? 'any' : '1';
      values[mode] = spec.value ?? dimensionDefaults[axis][mode];
      input.value = String(mode === 'ratio' ? Math.round(values[mode] * 10000) / 100 : values[mode]);
      unit.textContent = mode === 'ratio' ? '%' : 'px';
      input.setAttribute('aria-label', `${label}（${unit.textContent}）`);
    }
    updateChips();
  }

  input.addEventListener('input', () => {
    delete values[mode];
    const spec = read();
    if (spec) values[mode] = spec.value;
    updateChips();
    update();
  });
  const size = element('div', 'layout-size');
  size.append(chips, numeric);
  field.append(modes, size);
  return {
    field, input, read,
    reset(spec) {
      Object.assign(values, dimensionDefaults[axis]);
      set(spec);
    },
  };
}

function createLayoutEditor(root, { captureCurrent, onSave, onClose }) {
  const dialog = element('dialog', 'layout-editor');
  dialog.id = 'layout-editor';
  dialog.setAttribute('aria-labelledby', 'layout-editor-title');
  const form = element('form', 'layout-editor-form');
  form.noValidate = true;
  const title = element('h3', 'layout-editor-title');
  title.id = 'layout-editor-title';
  const stage = element('div', 'layout-stage');
  const screen = element('div', 'layout-stage-screen');
  const readout = element('p', 'layout-readout');
  stage.append(screen, readout);

  const nameField = element('label', 'layout-name-field', '名称');
  const name = element('input', 'layout-input');
  name.type = 'text';
  name.required = true;
  name.autofocus = true;
  nameField.append(name);

  let original;
  let anchor;
  let saving = false;
  const width = dimensionControl('width', '宽度', update);
  const height = dimensionControl('height', '高度', update);
  const position = makeFieldset('位置');
  const anchorGrid = element('div', 'layout-anchor-grid');
  const anchorButtons = ANCHORS.map((key) => {
    const choice = button(ANCHOR_LABELS[key], 'layout-choice', () => {
      anchor = key;
      update();
    });
    choice.dataset.anchor = key;
    anchorGrid.append(choice);
    return choice;
  });
  const keepField = element('label', 'layout-keep');
  const keep = document.createElement('input');
  keep.type = 'checkbox';
  keepField.append(keep, '保持当前水平位置');
  position.append(anchorGrid, keepField);

  const spacing = makeFieldset('边缘留白');
  const spacingControls = element('div', 'layout-size');
  const spacingChips = element('div', 'layout-chips');
  const numeric = element('label', 'layout-number');
  const margin = numberInput(0, MAX_LAYOUT_MARGIN, '1');
  margin.setAttribute('aria-label', '边缘留白（px）');
  numeric.append(margin, element('span', 'layout-unit', 'px'));
  const marginButtons = [0, 12, 16, 24].map((value) => {
    const choice = button(`${value}px`, 'layout-choice', () => {
      margin.value = String(value);
      update();
    });
    spacingChips.append(choice);
    return [value, choice];
  });
  spacingControls.append(spacingChips, numeric);
  spacing.append(spacingControls);

  const error = element('p', 'settings-field-error');
  error.id = 'layout-editor-error';
  error.setAttribute('role', 'alert');
  const footer = element('div', 'layout-editor-footer');
  const dismiss = button('取消', 'layout-action', () => dialog.close());
  const save = element('button', 'layout-action layout-primary', '保存');
  save.type = 'submit';
  let capture;
  if (captureCurrent) {
    capture = button('读取当前窗口', 'layout-action layout-capture', async () => {
      capture.disabled = true;
      const editing = original;
      try {
        const current = await captureCurrent();
        if (editing !== original || !dialog.open) return;
        if (!current || !Number.isFinite(current.width) || !Number.isFinite(current.height) ||
            current.width <= 0 || current.height <= 0 || !ANCHORS.includes(current.anchor) ||
            !Number.isInteger(current.margin) || current.margin < 0 || current.margin > MAX_LAYOUT_MARGIN) {
          throw new Error('无法读取当前窗口');
        }
        const pixels = (value) => ({
          mode: 'px',
          value: Math.max(DIMENSION_LIMITS.px.min, Math.min(DIMENSION_LIMITS.px.max, Math.round(value))),
        });
        width.reset(pixels(current.width));
        height.reset(pixels(current.height));
        anchor = current.anchor;
        margin.value = String(current.margin);
        update();
      } catch {
        if (editing === original && dialog.open) error.textContent = '无法读取当前窗口，请重试。';
      } finally {
        capture.disabled = false;
      }
    });
    footer.append(capture);
  }
  footer.append(dismiss, save);
  form.append(title, stage, nameField, width.field, height.field, position, spacing, error, footer);
  dialog.append(form);
  root.append(dialog);

  const fields = [name, width.input, height.input, margin];
  for (const field of fields) field.setAttribute('aria-describedby', error.id);
  function update() {
    error.textContent = '';
    for (const field of fields) field.removeAttribute('aria-invalid');
    keepField.hidden = width.read()?.mode !== 'keep';
    for (const choice of anchorButtons) {
      choice.setAttribute('aria-pressed', String(choice.dataset.anchor === anchor));
    }
    for (const [value, choice] of marginButtons) {
      choice.setAttribute('aria-pressed', String(margin.valueAsNumber === value));
    }
    const draft = {
      ...original,
      width: width.read() ?? original.width,
      height: height.read() ?? original.height,
      anchor,
      margin: margin.validity.valid ? margin.valueAsNumber : original.margin,
      keepHorizontal: !keepField.hidden && keep.checked,
    };
    screen.replaceChildren(renderLayoutThumbnail(draft));
    readout.textContent = `宽 ${formatLayoutDimension(draft.width, 'width')} · 高 ${formatLayoutDimension(draft.height, 'height')} · ${draft.keepHorizontal ? '水平位置不变' : ANCHOR_LABELS[anchor]} · 边距 ${draft.margin}px`;
  }

  name.addEventListener('input', () => {
    name.removeAttribute('aria-invalid');
    if (!fields.some((field) => field.hasAttribute('aria-invalid'))) error.textContent = '';
  });
  for (const field of [margin, keep]) field.addEventListener('input', update);
  dialog.addEventListener('cancel', (event) => { if (saving) event.preventDefault(); });
  dialog.addEventListener('close', onClose);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    const trimmed = name.value.trim();
    const errors = [
      [name, !trimmed || [...trimmed].length > 24, '请输入 1 至 24 个字符的名称。'],
      [width.input, !width.read(), '宽度比例须为 15% 至 100%，像素须为 240 至 4000 的整数。'],
      [height.input, !height.read(), '高度比例须为 15% 至 100%，像素须为 240 至 4000 的整数。'],
      [margin, !margin.validity.valid, '边缘留白须为 0 至 48 的整数。'],
    ];
    const invalid = errors.find(([, failed]) => failed);
    if (invalid) {
      const [field, , message] = invalid;
      field.setAttribute('aria-invalid', 'true');
      error.textContent = message;
      field.focus();
      return;
    }
    const preset = normalizeLayoutPreset({
      ...original, name: trimmed, width: width.read(), height: height.read(), anchor,
      margin: margin.valueAsNumber, keepHorizontal: !keepField.hidden && keep.checked,
    });
    saving = dismiss.disabled = save.disabled = true;
    try {
      await onSave(preset);
      dialog.close();
    } catch (failure) {
      error.textContent = failure instanceof Error ? failure.message : '无法保存布局，请重试。';
    } finally {
      saving = dismiss.disabled = save.disabled = false;
    }
  });

  return {
    open(preset, adding) {
      original = { ...preset };
      title.textContent = adding ? '添加布局' : '编辑布局';
      name.value = preset.name;
      width.reset(preset.width);
      height.reset(preset.height);
      anchor = preset.anchor;
      keep.checked = preset.keepHorizontal === true;
      margin.value = String(preset.margin);
      update();
      dialog.showModal();
    },
  };
}

// A host can apply save's update function to its latest stored config during a transaction.
// captureCurrent, when provided, returns logical window dimensions and the closest anchor.
export function mountLayoutSettings(root, options) {
  let config = normalizeLayoutConfig(options.config);
  let saving = false;
  let editorFocus;
  const heading = element('div', 'settings-heading');
  const title = element('h2', '', '窗口布局');
  title.id = 'layout-settings-title';
  const actions = element('div', 'layout-actions');
  const reset = button('恢复默认', 'settings-text-button', () => {
    void change(() => defaultLayoutConfig().presets);
  });
  const add = button('＋ 添加布局', 'settings-text-button layout-add', () => {
    editorFocus = { action: 'add' };
    editor.open({
      ...defaultLayoutConfig().presets[0],
      id: `custom-${crypto.randomUUID()}`,
      name: '',
    }, true);
  });
  add.setAttribute('aria-haspopup', 'dialog');
  add.setAttribute('aria-controls', 'layout-editor');
  actions.append(reset, add);
  heading.append(title, actions);
  const list = element('ul', 'layout-settings-list');
  const error = element('p', 'settings-field-error');
  error.setAttribute('role', 'alert');
  root.replaceChildren(heading, list, error);

  function focusedAction() {
    const { layoutId: id, layoutAction: action } = document.activeElement?.dataset ?? {};
    return id ? { id, action } : null;
  }

  function restoreFocus(focus) {
    if (!focus) return;
    const row = [...list.children].find(({ dataset }) => dataset.layoutId === focus.id);
    const preferred = row?.querySelector(`[data-layout-action="${focus.action}"]:not(:disabled)`);
    const target = preferred ?? row?.querySelector('[data-layout-action=edit]') ?? (add.disabled ? reset : add);
    target.focus({ preventScroll: true });
  }

  async function change(edit, fromEditor = false) {
    if (saving) return;
    saving = true;
    const focus = focusedAction();
    error.textContent = '';
    try {
      const update = (raw) => normalizeLayoutConfig({
        version: 1, presets: edit(normalizeLayoutConfig(raw).presets),
      });
      const next = update(config);
      const saved = await options.save(next, update);
      config = normalizeLayoutConfig(saved ?? next);
      render(focus);
    } catch (failure) {
      if (fromEditor) throw failure;
      error.textContent = '无法保存布局，请重试。';
    } finally {
      saving = false;
    }
  }

  const editor = createLayoutEditor(root, {
    captureCurrent: options.captureCurrent,
    onClose: () => restoreFocus(editorFocus),
    onSave: (preset) => change((presets) => {
      if (editorFocus.action === 'add') {
        if (presets.length >= MAX_LAYOUT_PRESETS) throw new Error('已达到布局数量上限。');
        return [...presets, preset];
      }
      if (!presets.some(({ id }) => id === preset.id)) throw new Error('此布局已删除。');
      return presets.map((entry) => entry.id === preset.id ? { ...preset, visible: entry.visible } : entry);
    }, true),
  });

  function render(focus = focusedAction()) {
    add.disabled = config.presets.length >= MAX_LAYOUT_PRESETS;
    list.replaceChildren(...config.presets.map((preset, index) => {
      const row = element('li', 'layout-settings-row');
      row.dataset.layoutId = preset.id;
      function rowAction(text, action, callback) {
        const control = button(text, `layout-action layout-row-${action}`, () => {
          if (!saving) callback();
        });
        control.dataset.layoutId = preset.id;
        control.dataset.layoutAction = action;
        return control;
      }
      const reorder = element('div', 'layout-reorder');
      for (const [text, action, offset, label] of [
        ['↑', 'up', -1, '上移'], ['↓', 'down', 1, '下移'],
      ]) {
        const control = rowAction(text, action, () => change((presets) => {
          const next = [...presets];
          const from = next.findIndex(({ id }) => id === preset.id);
          if (from < 0 || from + offset < 0 || from + offset >= next.length) return next;
          const [moving] = next.splice(from, 1);
          next.splice(from + offset, 0, moving);
          return next;
        }));
        control.setAttribute('aria-label', `${label} ${preset.name}`);
        control.disabled = index + offset < 0 || index + offset >= config.presets.length;
        reorder.append(control);
      }
      const meta = element('div', 'layout-row-meta');
      meta.append(renderLayoutThumbnail(preset), presetCopy(preset, formatLayoutSummary(preset)));
      const rowActions = element('div', 'layout-actions layout-row-actions');
      const visibility = rowAction(preset.visible ? '已显示' : '已隐藏', 'visibility', () =>
        change((presets) => presets.map((entry) => entry.id === preset.id ? { ...entry, visible: !entry.visible } : entry)));
      visibility.setAttribute('aria-label', `在弹窗显示 ${preset.name}`);
      visibility.setAttribute('aria-pressed', String(preset.visible));
      const edit = rowAction('编辑', 'edit', () => {
        editorFocus = { id: preset.id, action: 'edit' };
        editor.open(preset, false);
      });
      edit.setAttribute('aria-label', `编辑 ${preset.name}`);
      edit.setAttribute('aria-haspopup', 'dialog');
      rowActions.append(visibility, edit);
      if (!preset.builtin) {
        const remove = rowAction('删除', 'delete', () =>
          change((presets) => presets.filter(({ id }) => id !== preset.id)));
        remove.setAttribute('aria-label', `删除 ${preset.name}`);
        rowActions.append(remove);
      }
      row.append(reorder, meta, rowActions);
      return row;
    }));
    restoreFocus(focus);
  }

  render();
  root.hidden = false;
  return {
    setConfig(raw) {
      config = normalizeLayoutConfig(raw);
      render();
    },
  };
}
