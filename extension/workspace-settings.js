/**
 * @created 2026-11-25
 * @description 在扩展设置内统一新增和编辑聊天入口及凭据
 * @author yunhungo
 */
import { defaultChatIcon } from './workspace-service.js';
import { apiProviders, discoverModels, sameKeyEndpoint, saveChat, sharesApiKey } from './api-keys.js';
import { mergeModelCatalog, modelIdPattern } from './model-catalog.js';
import { normalizeModelPricing, presetPricing } from './model-pricing.js';

const apiChoices = Object.entries(apiProviders).map(([value, { label }]) => ({ value, label }));

async function readIcon(file) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
    throw new Error('请选择 PNG、JPG 或 WebP 图片。');
  if (file.size > 5 * 1024 * 1024) throw new Error('图片不能超过 5 MB。');
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('无法读取这张图片，请换一张。');
  }
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 128;
    const scale = Math.min(128 / bitmap.width, 128 / bitmap.height);
    const width = bitmap.width * scale, height = bitmap.height * scale;
    canvas.getContext('2d').drawImage(bitmap, (128 - width) / 2, (128 - height) / 2, width, height);
    return canvas.toDataURL('image/png');
  } finally {
    bitmap.close();
  }
}

/** @param {HTMLSelectElement} select @param {string} selected @param {{value: string, label: string}[]} choices */
function updateOptions(select, selected, choices) {
  const options = choices.map(({ value, label }) => new Option(label, value, false, value === selected));
  if (!selected) {
    const placeholder = new Option('选择模型', '', false, true);
    placeholder.disabled = true;
    options.unshift(placeholder);
  }
  select.replaceChildren(...options);
}

export function mountWorkspaceSettings(root, refresh) {
  const dialog = root.querySelector('#chat-settings');
  const title = dialog.querySelector('#chat-settings-title');
  const form = dialog.querySelector('form');
  const fields = form.querySelector('fieldset');
  const { baseURL, secret, model, inputRate, outputRate, cacheRate } = form.elements;
  const addressField = dialog.querySelector('#chat-api-address-field');
  const optionalKey = dialog.querySelector('#chat-key-optional');
  const keyless = dialog.querySelector('#chat-keyless');
  const upload = dialog.querySelector('#workspace-icon-file');
  const iconButton = dialog.querySelector('#workspace-icon-button');
  const preview = iconButton.querySelector('img');
  const reset = dialog.querySelector('#workspace-icon-reset');
  const fetchButton = dialog.querySelector('#get-models');
  const toggle = dialog.querySelector('#toggle-manual-model');
  const pickLabel = dialog.querySelector('#pick-model-label');
  const providerPicker = dialog.querySelector('#chat-api-provider');
  const modelPicker = dialog.querySelector('#chat-model-picker');
  const modelSelect = dialog.querySelector('#chat-model-select');
  const manualLabel = dialog.querySelector('#manual-model-label');
  const addModelInput = dialog.querySelector('#chat-add-model-id');
  const addModelButton = dialog.querySelector('#chat-add-model');
  const manualModelsList = dialog.querySelector('#chat-manual-models');
  const pricePanel = dialog.querySelector('#chat-model-pricing');
  const priceReference = dialog.querySelector('#chat-price-reference');
  const add = root.querySelector('#add-chat');
  const error = dialog.querySelector('[role="alert"]');
  const submit = form.querySelector('[type=submit]');
  let profile;
  let savedId;
  let iconSrc;
  let revision = 0;
  let saving = false;
  let iconLoading = false;
  let opener;
  let catalog = [];
  let manualModels = new Set();
  let prices = new Map();
  let priceModel = '';
  let fetchController;
  let provider = 'custom';
  let pickedModel = '';
  let modelChoices = [];
  providerPicker.onchange = () => changeProvider(providerPicker.value);
  modelPicker.onchange = () => {
    pickedModel = modelPicker.value;
    showPriceFields();
    error.textContent = '';
  };

  function setIcon(icon = defaultChatIcon) {
    iconSrc = icon;
    preview.src = icon;
    reset.hidden = icon === defaultChatIcon;
  }

  function keptKey() {
    return profile?.hasKey && sameKeyEndpoint(profile, provider, baseURL.value);
  }

  function updateActions() {
    const { fixedBaseURL, keyRequired } = apiProviders[provider];
    const missingAddress = !fixedBaseURL && !baseURL.value.trim();
    const missingKey = keyRequired && !secret.value.trim() && !keptKey();
    fetchButton.disabled = Boolean(fetchController) || missingAddress || missingKey;
    fetchButton.textContent = fetchController ? '获取中…' : '获取模型';
    submit.disabled = iconLoading || Boolean(fetchController);
  }

  function cancelFetch() {
    fetchController?.abort();
    fetchController = undefined;
    updateActions();
  }

  function selectedModel() {
    return (model.disabled ? pickedModel : model.value).trim();
  }

  function renderModels(selected = '') {
    const choices = mergeModelCatalog(provider, catalog, [...manualModels]);
    const labels = new Map();
    for (const { label } of choices) labels.set(label, (labels.get(label) ?? 0) + 1);
    modelChoices = choices.map(({ id, label }) => ({ value: id, label: labels.get(label) > 1 ? id : label }));
    if (selected && !choices.some(({ id }) => id === selected)) modelChoices.push({ value: selected, label: selected });
    pickedModel = selected;
    updateOptions(modelPicker, pickedModel, modelChoices);
    toggle.hidden = !choices.length;
  }

  function setManual(manual) {
    manualLabel.hidden = !manual;
    pickLabel.hidden = manual;
    model.hidden = !manual;
    model.disabled = !manual;
    model.required = manual;
    modelSelect.hidden = manual;
    toggle.textContent = manual ? '从列表选择' : '手动输入';
    showPriceFields();
  }

  function showPriceFields() {
    const selected = selectedModel();
    pricePanel.hidden = !modelIdPattern.test(selected);
    if (selected === priceModel) return;
    priceModel = selected;
    const configured = prices.get(selected);
    const preset = presetPricing(selected);
    inputRate.value = configured?.inputPerMillion ?? '';
    outputRate.value = configured?.outputPerMillion ?? '';
    cacheRate.value = configured?.cacheReadPerMillion ?? '';
    inputRate.placeholder = preset?.inputPerMillion ?? '';
    outputRate.placeholder = preset?.outputPerMillion ?? '';
    cacheRate.placeholder = preset?.cacheReadPerMillion ?? '';
    priceReference.hidden = !preset;
    priceReference.textContent = preset ? '预设参考价（人民币）' : '';
  }

  function editPrice() {
    if (pricePanel.hidden) return;
    if (!inputRate.value && !outputRate.value && !cacheRate.value) prices.delete(priceModel);
    else prices.set(priceModel, {
      currency: 'CNY',
      inputPerMillion: inputRate.value === '' ? undefined : inputRate.valueAsNumber,
      outputPerMillion: outputRate.value === '' ? undefined : outputRate.valueAsNumber,
      cacheReadPerMillion: cacheRate.value === '' ? undefined : cacheRate.valueAsNumber,
    });
  }

  function renderManualModels() {
    manualModelsList.replaceChildren();
    for (const id of manualModels) {
      const item = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = id;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'settings-text-button';
      remove.textContent = '移除';
      remove.setAttribute('aria-label', `移除模型 ${id}`);
      remove.onclick = () => {
        const current = selectedModel();
        manualModels.delete(id);
        if (prices.has(id) && !normalizeModelPricing(prices.get(id))) {
          const saved = profile?.pricing?.[id];
          if (saved) prices.set(id, saved);
          else prices.delete(id);
        }
        const remaining = mergeModelCatalog(provider, catalog, [...manualModels]);
        const selected = current === id && !remaining.some((entry) => entry.id === id) ? remaining[0]?.id ?? '' : current;
        model.value = selected;
        renderModels(selected);
        setManual(!remaining.length);
        renderManualModels();
        addModelInput.focus();
      };
      item.append(label, remove);
      manualModelsList.append(item);
    }
    manualModelsList.hidden = manualModels.size === 0;
  }

  function addModel() {
    const id = addModelInput.value.trim();
    if (!modelIdPattern.test(id)) {
      error.textContent = '请输入有效的模型 ID。';
      addModelInput.focus();
      return;
    }
    if (!mergeModelCatalog(provider, catalog, [...manualModels]).some((entry) => entry.id === id)) manualModels.add(id);
    renderModels(id);
    setManual(false);
    renderManualModels();
    addModelInput.value = '';
    error.textContent = '';
    addModelInput.focus();
  }

  function updateProvider() {
    const { fixedBaseURL, keyRequired, modelPlaceholder } = apiProviders[provider];
    addressField.hidden = fixedBaseURL;
    baseURL.disabled = fixedBaseURL;
    baseURL.required = !fixedBaseURL;
    const keep = keptKey();
    const needsNewKey = profile?.hasKey && !keep;
    keyless.parentElement.hidden = !needsNewKey || keyRequired || Boolean(secret.value);
    if (keyless.parentElement.hidden) keyless.checked = false;
    optionalKey.hidden = !keep && (keyRequired || needsNewKey);
    optionalKey.textContent = keep ? '已保存' : '选填';
    secret.required = !keep && (keyRequired || (needsNewKey && !keyless.checked));
    secret.placeholder = keep ? '输入新 Key 可替换' : needsNewKey ? '输入新接口的 API Key' : '';
    model.placeholder = modelPlaceholder;
    updateActions();
  }

  function open(chat, focusBack = add) {
    if (saving || dialog.open) return;
    profile = chat;
    savedId = chat?.id;
    opener = focusBack;
    ++revision;
    form.reset();
    iconLoading = false;
    provider = chat?.provider ?? 'custom';
    updateOptions(providerPicker, provider, apiChoices);
    baseURL.value = chat?.baseURL ?? apiProviders[provider].baseURL;
    catalog = chat?.discoveredModels ?? [];
    manualModels = new Set(chat?.manualModels ?? []);
    prices = new Map(Object.entries(chat?.pricing ?? {}));
    priceModel = '';
    model.value = chat?.model || mergeModelCatalog(provider, catalog, [...manualModels])[0]?.id || '';
    renderModels(model.value);
    setManual(!modelChoices.length);
    renderManualModels();
    title.textContent = chat ? `编辑「${chat.name}」` : '添加聊天';
    setIcon(chat?.iconSrc);
    updateProvider();
    error.textContent = '';
    dialog.showModal();
    providerPicker.focus();
  }

  function close(id = profile?.id) {
    ++revision;
    cancelFetch();
    form.reset();
    dialog.close();
    const row = id && root.querySelector(`[data-edit-chat="${CSS.escape(id)}"]`);
    (row || (opener?.isConnected ? opener : add)).focus({ preventScroll: true });
    profile = undefined;
    opener = undefined;
  }

  add.onclick = () => open();
  form.querySelector('.api-key-cancel').onclick = () => { if (!saving) close(); };
  dialog.oncancel = (event) => {
    event.preventDefault();
    if (!saving) close();
  };

  fetchButton.onclick = async () => {
    const current = new AbortController();
    fetchController = current;
    error.textContent = '';
    updateActions();
    try {
      const found = await discoverModels({
        id: keptKey() ? profile.id : undefined, provider, baseURL: baseURL.value, secret: secret.value,
      }, current.signal);
      if (fetchController !== current) return;
      catalog = found;
      const choices = mergeModelCatalog(provider, catalog, [...manualModels]);
      const selected = selectedModel() || (choices.length === 1 ? choices[0].id : '');
      renderModels(selected);
      if (choices.length) {
        setManual(false);
        modelPicker.focus();
      } else {
        model.value = selected;
        setManual(true);
      }
      if (!found.length) error.textContent = '服务未返回模型列表。';
    } catch (cause) {
      if (fetchController === current) {
        error.textContent = cause.name === 'TimeoutError' ? '获取模型超时，请重试。' :
          cause instanceof TypeError ? '无法连接模型服务，请重试或手动输入。' :
          cause.message || '获取模型失败，请重试。';
      }
    } finally {
      if (fetchController === current) {
        fetchController = undefined;
        updateActions();
      }
    }
  };

  toggle.onclick = () => {
    cancelFetch();
    const selected = selectedModel();
    const manual = model.disabled;
    if (manual) model.value = selected;
    else renderModels(selected);
    setManual(manual);
    (manual ? model : modelPicker).focus();
  };
  addModelButton.onclick = addModel;
  addModelInput.onkeydown = (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    addModel();
  };
  model.oninput = showPriceFields;
  pricePanel.oninput = editPrice;
  reset.onclick = () => {
    ++revision;
    setIcon();
    iconLoading = false;
    updateActions();
    error.textContent = '';
  };
  function changeProvider(value) {
    const previous = provider;
    const keepGatewaySettings = profile?.hasXRouterKey &&
      sameKeyEndpoint(profile, value, baseURL.value) && !sharesApiKey(previous, value);
    const selected = selectedModel();
    provider = value;
    cancelFetch();
    if (sharesApiKey(previous, value) && baseURL.value.trim()) {
      updateProvider();
      error.textContent = '';
      return;
    }
    if (keepGatewaySettings) {
      catalog = [];
      model.value = selected;
      secret.value = '';
      renderModels(selected);
      setManual(!modelChoices.length);
      updateProvider();
      error.textContent = '';
      return;
    }
    const restoreProfile = profile && sharesApiKey(profile.provider, value);
    baseURL.value = restoreProfile ? profile.baseURL : apiProviders[provider].baseURL;
    catalog = restoreProfile ? profile.discoveredModels : [];
    model.value = restoreProfile ? profile.model : mergeModelCatalog(provider, catalog, [...manualModels])[0]?.id ?? '';
    secret.value = '';
    renderModels(model.value);
    setManual(!modelChoices.length);
    updateProvider();
    error.textContent = '';
  }
  function connectionEdited() {
    const selected = selectedModel();
    cancelFetch();
    const originalEndpoint = sameKeyEndpoint(profile, provider, baseURL.value);
    catalog = !secret.value.trim() && originalEndpoint ? profile.discoveredModels : [];
    renderModels(selected);
    if (!mergeModelCatalog(provider, catalog, [...manualModels]).length) {
      model.value = selected;
      setManual(true);
    }
    updateProvider();
  }
  baseURL.oninput = () => { keyless.checked = false; connectionEdited(); };
  keyless.onchange = updateProvider;
  secret.oninput = connectionEdited;
  form.oninput = () => { error.textContent = ''; };
  iconButton.onclick = () => upload.click();
  upload.onchange = async () => {
    const file = upload.files[0];
    upload.value = '';
    if (!file) return;
    const current = ++revision;
    iconLoading = true;
    updateActions();
    try {
      const icon = await readIcon(file);
      if (current === revision) setIcon(icon);
    } catch (cause) {
      if (current === revision) error.textContent = cause.message;
    } finally {
      if (current === revision) {
        iconLoading = false;
        updateActions();
      }
    }
  };

  form.onsubmit = async (event) => {
    event.preventDefault();
    if (saving || submit.disabled) return;
    const selected = selectedModel();
    if (!selected) {
      error.textContent = '请选择模型。';
      modelPicker.focus();
      return;
    }
    for (const [id, value] of prices) {
      if (normalizeModelPricing(value)) continue;
      error.textContent = `请为「${id}」填写有效的输入和输出单价，或清空全部单价。`;
      if (id === selected) inputRate.focus();
      return;
    }
    saving = true;
    const values = { id: savedId, provider, baseURL: baseURL.value, model: selected,
      catalog, manualModels: [...manualModels], pricing: Object.fromEntries(prices),
      iconSrc, secret: secret.value, keyless: keyless.checked };
    fields.disabled = true;
    submit.textContent = '保存中…';
    error.textContent = '';
    try {
      const id = await saveChat(values);
      savedId = id;
      secret.value = '';
      await refresh();
      close(id);
    } catch (cause) {
      error.textContent = cause.message || '保存失败，请重试。';
    } finally {
      fields.disabled = false;
      submit.textContent = '保存聊天';
      saving = false;
    }
  };
  return open;
}
