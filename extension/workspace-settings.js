/**
 * @created 2026-11-25
 * @description 在扩展设置内统一新增和编辑聊天入口及凭据
 * @author yunhungo
 */
import { defaultChatIcon } from './workspace-service.js';
import { apiProviders, discoverModels, resolveApiBaseURL, saveChat } from './api-keys.js';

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

export function mountWorkspaceSettings(root, refresh) {
  const dialog = root.querySelector('#chat-settings');
  const title = dialog.querySelector('#chat-settings-title');
  const form = dialog.querySelector('form');
  const fields = form.querySelector('fieldset');
  const { provider, baseURL, secret, model, pickedModel } = form.elements;
  const addressField = dialog.querySelector('#chat-api-address-field');
  const optionalKey = dialog.querySelector('#chat-key-optional');
  const upload = dialog.querySelector('#workspace-icon-file');
  const iconButton = dialog.querySelector('#workspace-icon-button');
  const preview = iconButton.querySelector('img');
  const reset = dialog.querySelector('#workspace-icon-reset');
  const fetchButton = dialog.querySelector('#get-models');
  const toggle = dialog.querySelector('#toggle-manual-model');
  const pickLabel = dialog.querySelector('#pick-model-label');
  const manualLabel = dialog.querySelector('#manual-model-label');
  const add = root.querySelector('#add-chat');
  const error = dialog.querySelector('[role="alert"]');
  const submit = form.querySelector('[type=submit]');
  let profile;
  let iconSrc;
  let revision = 0;
  let saving = false;
  let iconLoading = false;
  let opener;
  let catalog = [];
  let fetchController;

  function setIcon(icon = defaultChatIcon) {
    iconSrc = icon;
    preview.src = icon;
    reset.hidden = icon === defaultChatIcon;
  }

  function keptKey() {
    return profile?.hasKey && provider.value === profile.provider &&
      profile.baseURL === resolveApiBaseURL(provider.value, baseURL.value);
  }

  function updateActions() {
    const { preset, keyRequired } = apiProviders[provider.value];
    const missingAddress = !preset && !baseURL.value.trim();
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
    return (model.disabled ? pickedModel.value : model.value).trim();
  }

  function renderModels(selected = '') {
    const options = [new Option('选择模型', '')];
    const labels = new Map();
    for (const { label } of catalog) labels.set(label, (labels.get(label) ?? 0) + 1);
    for (const { id, label } of catalog) {
      options.push(new Option(labels.get(label) > 1 ? id : label, id));
    }
    if (selected && !catalog.some(({ id }) => id === selected)) options.push(new Option(selected, selected));
    pickedModel.replaceChildren(...options);
    pickedModel.value = selected;
    toggle.hidden = !catalog.length;
  }

  function setManual(manual) {
    manualLabel.hidden = !manual;
    pickLabel.hidden = manual;
    model.hidden = !manual;
    model.disabled = !manual;
    model.required = manual;
    pickedModel.parentElement.hidden = manual;
    pickedModel.disabled = manual;
    toggle.textContent = manual ? '从列表选择' : '手动输入';
  }

  function updateProvider() {
    const { preset, keyRequired } = apiProviders[provider.value];
    addressField.hidden = preset;
    baseURL.disabled = preset;
    baseURL.required = !preset;
    optionalKey.hidden = keyRequired;
    secret.required = keyRequired && !keptKey();
    secret.placeholder = keptKey() ? '留空保留原 Key' : '';
    model.placeholder = provider.value === 'doubao' ? '模型 ID 或接入点 ID' : '输入模型 ID';
    updateActions();
  }

  function open(chat, focusBack = add) {
    if (saving || dialog.open) return;
    profile = chat;
    opener = focusBack;
    ++revision;
    form.reset();
    iconLoading = false;
    provider.value = chat?.provider ?? 'custom';
    baseURL.value = chat?.baseURL ?? apiProviders[provider.value].baseURL;
    catalog = chat?.catalog ?? [];
    model.value = chat?.model ?? '';
    renderModels(model.value);
    setManual(!catalog.length);
    title.textContent = chat ? `编辑「${chat.name}」` : '添加聊天';
    setIcon(chat?.iconSrc);
    updateProvider();
    error.textContent = '';
    dialog.showModal();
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
        id: keptKey() ? profile.id : undefined, provider: provider.value, baseURL: baseURL.value, secret: secret.value,
      }, current.signal);
      if (fetchController !== current) return;
      const selected = selectedModel() || (found.length === 1 ? found[0].id : '');
      catalog = found;
      renderModels(selected);
      if (found.length) {
        setManual(false);
        pickedModel.focus();
      } else {
        model.value = selected;
        setManual(true);
        error.textContent = '没有查到可选模型，可手动输入模型 ID。';
      }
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
    (manual ? model : pickedModel).focus();
  };
  reset.onclick = () => {
    ++revision;
    setIcon();
    iconLoading = false;
    updateActions();
    error.textContent = '';
  };
  provider.onchange = () => {
    cancelFetch();
    baseURL.value = apiProviders[provider.value].baseURL;
    catalog = [];
    model.value = '';
    secret.value = '';
    renderModels();
    setManual(true);
    updateProvider();
  };
  function connectionEdited() {
    const selected = selectedModel();
    cancelFetch();
    const originalEndpoint = profile?.provider === provider.value &&
      profile.baseURL === resolveApiBaseURL(provider.value, baseURL.value);
    catalog = !secret.value.trim() && originalEndpoint ? profile.catalog : [];
    renderModels(selected);
    if (!catalog.length) {
      model.value = selected;
      setManual(true);
    }
    updateProvider();
  }
  baseURL.oninput = connectionEdited;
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
    saving = true;
    const values = { id: profile?.id, provider: provider.value, baseURL: baseURL.value, model: selectedModel(),
      catalog, iconSrc, secret: secret.value };
    fields.disabled = true;
    submit.textContent = '保存中…';
    error.textContent = '';
    try {
      const id = await saveChat(values);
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
