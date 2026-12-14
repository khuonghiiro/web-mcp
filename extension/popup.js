import { matchesModPattern } from './mods.js';
import { confirmAction } from './confirm.js';

const $ = (sel) => document.querySelector(sel);

const bridgeStatus = $('#bridge-status');
const statusPillLabel = $('#status-label');
const activeHostEl = $('#active-host');
const connectBtn = $('#connect');
const disconnectBtn = $('#disconnect');
const autoCheckbox = $('#auto-connect');
const pairingInput = $('#pairing');
const modsBadge = $('#mods-badge');
const modsListEl = $('#mods-list');
const toastEl = $('#toast');

let currentState = { activeUrl: '', activeHost: '', mods: [], filter: 'site', userScriptsAvailable: true };
let toastTimer;

async function send(type, args = {}) {
  const result = await chrome.runtime.sendMessage({ type, ...args });
  if (!result?.ok) throw new Error(result?.error ?? 'Không liên lạc được với tiện ích.');
  return result;
}

function showToast(message) {
  clearTimeout(toastTimer);
  toastEl.textContent = message;
  toastEl.hidden = false;
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, 3200);
}

async function downloadBundle(bundle, filename) {
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  try {
    await chrome.downloads.download({ url, filename, saveAs: true });
    showToast('Đang lưu file ' + filename);
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
}

function switchTab(tab) {
  const isAi = tab === 'ai';
  $('#tab-ai').classList.toggle('active', isAi);
  $('#tab-ai').setAttribute('aria-selected', String(isAi));
  $('#tab-mods').classList.toggle('active', !isAi);
  $('#tab-mods').setAttribute('aria-selected', String(!isAi));
  $('#panel-ai').hidden = !isAi;
  $('#panel-mods').hidden = isAi;
  if (!isAi) void refreshMods();
}

function renderAiMode(mode) {
  const isHuman = mode === 'human';
  $('#mode-human').classList.toggle('active', isHuman);
  $('#mode-fast').classList.toggle('active', !isHuman);
}

async function refresh(fromOpen = false) {
  const state = await send('status', { fromOpen });
  currentState.activeHost = state.activeTab?.host || '';
  currentState.activeUrl = state.activeTab?.url || '';

  const autoOn = Boolean(state.autoEnabled ?? state.autoTarget);
  document.body.classList.toggle('connected', state.bridgeConnected);
  autoCheckbox.checked = autoOn;
  connectBtn.hidden = state.bridgeConnected;
  disconnectBtn.hidden = !state.bridgeConnected;

  activeHostEl.textContent = state.host || state.activeTab?.host || 'Mở tab website HTTP(S)';
  statusPillLabel.textContent = state.bridgeConnected ? 'Đã kết nối' : autoOn ? 'Tự kết nối' : 'Chưa kết nối';
  bridgeStatus.textContent = state.bridgeConnected
    ? 'AI đang kết nối tới ' + state.host
    : state.bridgeError || (autoOn ? 'Đang chờ MCP Studio trên tab hiện tại…' : 'Sẵn sàng kết nối với AI client.');

  renderAiMode(state.aiMode);
  modsBadge.hidden = !state.activeModsCount;
  modsBadge.textContent = String(state.activeModsCount || 0);
  currentState.userScriptsAvailable = state.userScriptsAvailable !== false;
  const tipEl = $('#userscripts-tip');
  if (tipEl) {
    tipEl.hidden = currentState.userScriptsAvailable || !state.hasEnabledJsMods;
  }
}

function renderModsList() {
  const { mods, activeUrl, filter, userScriptsAvailable } = currentState;
  const visible = filter === 'site' && activeUrl
    ? mods.filter(m => matchesModPattern(activeUrl, m.match))
    : mods;

  const tipEl = $('#userscripts-tip');
  if (tipEl) {
    tipEl.hidden = userScriptsAvailable || !mods.some(m => m.enabled && m.js?.trim());
  }

  modsListEl.textContent = '';
  if (!visible.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = filter === 'site'
      ? 'Chưa có giao diện JS/CSS cho trang này. Yêu cầu AI làm đẹp giao diện web hoặc bấm + Thêm.'
      : 'Chưa có mod nào. Bấm + Thêm hoặc Import để bắt đầu.';
    modsListEl.append(empty);
    return;
  }

  for (const mod of visible) {
    const card = document.createElement('article');
    card.className = 'mod-card';

    const head = document.createElement('div');
    head.className = 'mod-head';

    const info = document.createElement('div');
    info.className = 'mod-info';

    const name = document.createElement('div');
    name.className = 'mod-name';
    name.textContent = mod.name;

    const meta = document.createElement('div');
    meta.className = 'mod-meta';
    const matchTag = document.createElement('span');
    matchTag.className = 'tag';
    matchTag.textContent = mod.match;
    meta.append(matchTag);
    if (mod.css?.trim()) {
      const t = document.createElement('span');
      t.className = 'tag css';
      t.textContent = 'CSS';
      meta.append(t);
    }
    if (mod.js?.trim()) {
      const t = document.createElement('span');
      t.className = 'tag js';
      t.textContent = 'JS';
      meta.append(t);
    }
    info.append(name, meta);

    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.className = 'switch';
    toggle.checked = !!mod.enabled;
    toggle.setAttribute('aria-label', 'Bật hoặc tắt ' + mod.name);
    toggle.addEventListener('change', async () => {
      try {
        const res = await send('mods:toggle', { id: mod.id, enabled: toggle.checked });
        if (res.warnings?.length) showToast(res.warnings[0]);
        else showToast(toggle.checked ? 'Đã bật: ' + mod.name : 'Đã tắt: ' + mod.name);
        await refreshMods();
        await refresh();
      } catch (err) {
        toggle.checked = !toggle.checked;
        showToast('Lỗi: ' + err.message);
      }
    });

    head.append(info, toggle);

    const actions = document.createElement('div');
    actions.className = 'mod-actions';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'mod-btn';
    editBtn.textContent = 'Sửa';
    editBtn.addEventListener('click', () => openEditor(mod));

    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'mod-btn';
    exportBtn.textContent = 'Export';
    exportBtn.addEventListener('click', async () => {
      try {
        const { bundle } = await send('mods:export', { id: mod.id });
        const safeName = mod.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'mod';
        await downloadBundle(bundle, `${safeName}.web-mcp-mods.json`);
      } catch (err) { showToast('Lỗi: ' + err.message); }
    });

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'mod-btn';
    copyBtn.textContent = 'Chép JSON';
    copyBtn.addEventListener('click', async () => {
      try {
        const { bundle } = await send('mods:export', { id: mod.id });
        await navigator.clipboard.writeText(JSON.stringify(bundle, null, 2));
        showToast('Đã sao chép JSON chia sẻ.');
      } catch (err) { showToast('Lỗi: ' + err.message); }
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'mod-btn danger';
    delBtn.textContent = 'Xoá';
    delBtn.addEventListener('click', async () => {
      const confirmed = await confirmAction({
        title: 'Xác nhận xoá giao diện',
        message: `Bạn có chắc muốn xoá "${mod.name}" không? CSS/JS đã lưu sẽ bị gỡ khỏi trang.`
      });
      if (!confirmed) return;
      try {
        await send('mods:remove', { id: mod.id });
        showToast('Đã xoá: ' + mod.name);
        await refreshMods();
        await refresh();
      } catch (err) { showToast('Lỗi: ' + err.message); }
    });

    actions.append(editBtn, exportBtn, copyBtn, delBtn);
    card.append(head, actions);
    modsListEl.append(card);
  }
}

async function refreshMods() {
  const data = await send('mods:list');
  currentState.mods = data.mods || [];
  currentState.activeUrl = data.activeUrl || '';
  currentState.activeHost = data.activeHost || '';
  currentState.userScriptsAvailable = data.userScriptsAvailable !== false;
  renderModsList();
}

function openEditor(mod = null) {
  $('#mod-import-drawer').hidden = true;
  $('#mod-editor-drawer').hidden = false;
  $('#editor-title').textContent = mod ? 'Chỉnh sửa giao diện' : 'Thêm giao diện JS/CSS';
  $('#mod-id').value = mod?.id || '';
  $('#mod-name').value = mod?.name || '';
  $('#mod-match').value = mod?.match || currentState.activeHost || '';
  $('#mod-css').value = mod?.css || '';
  $('#mod-js').value = mod?.js || '';
}

function openManagerTab() {
  void chrome.tabs.create({ url: chrome.runtime.getURL('manager.html') });
}

$('#tab-ai').addEventListener('click', () => switchTab('ai'));
$('#tab-mods').addEventListener('click', () => switchTab('mods'));

$('#mode-human').addEventListener('click', async () => {
  await send('setAiMode', { mode: 'human' });
  renderAiMode('human');
  showToast('Chế độ tự nhiên như người dùng.');
});

$('#mode-fast').addEventListener('click', async () => {
  await send('setAiMode', { mode: 'fast' });
  renderAiMode('fast');
  showToast('Chế độ thao tác nhanh.');
});

autoCheckbox.addEventListener('change', async (event) => {
  try {
    await send('auto', { enabled: event.target.checked });
    await refresh();
  } catch (error) {
    event.target.checked = false;
    bridgeStatus.textContent = error.message;
  }
});

connectBtn.addEventListener('click', async () => {
  bridgeStatus.textContent = 'Đang kết nối…';
  try {
    await send('pair', { pairingUrl: pairingInput.value.trim() });
    pairingInput.value = '';
    await refresh();
  } catch (error) {
    bridgeStatus.textContent = 'Lỗi: ' + error.message;
  }
});

disconnectBtn.addEventListener('click', async () => {
  try {
    await send('disconnect');
    await refresh();
  } catch (error) {
    bridgeStatus.textContent = 'Lỗi: ' + error.message;
  }
});

$('#filter-site').addEventListener('click', () => {
  currentState.filter = 'site';
  $('#filter-site').classList.add('active');
  $('#filter-all').classList.remove('active');
  renderModsList();
});

$('#filter-all').addEventListener('click', () => {
  currentState.filter = 'all';
  $('#filter-all').classList.add('active');
  $('#filter-site').classList.remove('active');
  renderModsList();
});

$('#btn-new-mod').addEventListener('click', () => openEditor(null));
$('#btn-close-editor').addEventListener('click', () => { $('#mod-editor-drawer').hidden = true; });

$('#btn-save-mod').addEventListener('click', async () => {
  try {
    const res = await send('mods:save', {
      defaultMatch: currentState.activeHost,
      mod: {
        id: $('#mod-id').value || undefined,
        name: $('#mod-name').value.trim() || 'Giao diện tùy chỉnh',
        match: $('#mod-match').value.trim() || currentState.activeHost,
        css: $('#mod-css').value,
        js: $('#mod-js').value,
        enabled: true
      }
    });
    $('#mod-editor-drawer').hidden = true;
    showToast(res.warnings?.[0] || 'Đã lưu & áp dụng lên trang.');
    await refreshMods();
    await refresh();
  } catch (err) {
    showToast('Lỗi: ' + err.message);
  }
});

$('#btn-import-mod').addEventListener('click', () => {
  $('#mod-editor-drawer').hidden = true;
  $('#mod-import-drawer').hidden = false;
  $('#import-match').value = currentState.activeHost || '';
  $('#import-text').value = '';
});
$('#btn-close-import').addEventListener('click', () => { $('#mod-import-drawer').hidden = true; });
$('#btn-import-file-tab').addEventListener('click', openManagerTab);
$('#btn-open-manager').addEventListener('click', openManagerTab);
$('#btn-open-ext-settings')?.addEventListener('click', () => {
  chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
});

$('#btn-confirm-import').addEventListener('click', async () => {
  try {
    const kind = $('#import-kind').value;
    const filename = kind === 'css' ? 'imported.css' : kind === 'js' ? 'imported.js' : 'imported.json';
    const res = await send('mods:import', {
      content: $('#import-text').value,
      filename,
      defaultMatch: $('#import-match').value.trim() || currentState.activeHost
    });
    $('#mod-import-drawer').hidden = true;
    showToast(res.warnings?.[0] || `Đã nhập ${res.imported.length} giao diện!`);
    await refreshMods();
    await refresh();
  } catch (err) {
    showToast('Lỗi: ' + err.message);
  }
});

$('#btn-export-mods').addEventListener('click', async () => {
  try {
    const url = currentState.filter === 'site' ? currentState.activeUrl : '';
    const { bundle } = await send('mods:export', { url });
    const hostSlug = (currentState.activeHost || 'all').replace(/[^a-zA-Z0-9_-]/g, '-');
    await downloadBundle(bundle, `web-mcp-mods-${hostSlug}.json`);
  } catch (err) {
    showToast('Lỗi: ' + err.message);
  }
});

setInterval(() => refresh(false).catch(() => {}), 2000);
refresh(true).catch(error => { bridgeStatus.textContent = 'Lỗi: ' + error.message; });
