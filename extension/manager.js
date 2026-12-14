import { confirmAction } from './confirm.js';

const $ = (sel) => document.querySelector(sel);

let mods = [];
let selectedId = null;
let activeHost = '';
let statusTimer;

async function send(type, args = {}) {
  const res = await chrome.runtime.sendMessage({ type, ...args });
  if (!res?.ok) throw new Error(res?.error || 'Lỗi kết nối tiện ích.');
  return res;
}

function notify(msg) {
  clearTimeout(statusTimer);
  const el = $('#status-bar');
  el.textContent = msg;
  el.hidden = false;
  statusTimer = setTimeout(() => { el.hidden = true; }, 3500);
}

async function downloadText(content, filename, mime = 'application/json') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  try {
    await chrome.downloads.download({ url, filename, saveAs: true });
    notify('Đang lưu ' + filename);
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
}

function renderList() {
  const q = $('#search').value.trim().toLowerCase();
  const list = $('#mod-list');
  list.textContent = '';
  const filtered = mods.filter(m => !q || m.name.toLowerCase().includes(q) || m.match.toLowerCase().includes(q));
  for (const mod of filtered) {
    const item = document.createElement('div');
    item.className = 'mod-item' + (mod.id === selectedId ? ' active' : '');
    item.addEventListener('click', (e) => {
      if (e.target.closest('input[type="checkbox"]')) return;
      selectMod(mod.id);
    });

    const info = document.createElement('div');
    const title = document.createElement('div');
    title.className = 'mod-item-title';
    title.textContent = mod.name;
    const match = document.createElement('div');
    match.className = 'mod-item-match';
    match.textContent = mod.match;
    info.append(title, match);

    const sw = document.createElement('input');
    sw.type = 'checkbox';
    sw.className = 'switch';
    sw.checked = !!mod.enabled;
    sw.addEventListener('change', async () => {
      try {
        const res = await send('mods:toggle', { id: mod.id, enabled: sw.checked });
        notify(res.warnings?.[0] || (sw.checked ? 'Đã bật ' + mod.name : 'Đã tắt ' + mod.name));
        await loadMods();
      } catch (err) {
        sw.checked = !sw.checked;
        notify('Lỗi: ' + err.message);
      }
    });

    item.append(info, sw);
    list.append(item);
  }
}

function selectMod(id) {
  selectedId = id;
  const mod = mods.find(m => m.id === id);
  $('#empty-editor').hidden = !!mod;
  $('#editor-form').hidden = !mod;
  if (mod) {
    $('#f-name').value = mod.name || '';
    $('#f-match').value = mod.match || '';
    $('#f-desc').value = mod.description || '';
    $('#f-css').value = mod.css || '';
    $('#f-js').value = mod.js || '';
    $('#f-enabled').checked = mod.enabled !== false;
  }
  renderList();
}

async function loadMods(selectFirstIfMissing = true) {
  const data = await send('mods:list');
  mods = data.mods || [];
  if (data.activeHost && !data.activeUrl.startsWith('chrome-extension://')) activeHost = data.activeHost;
  if (selectedId && !mods.some(m => m.id === selectedId)) selectedId = null;
  if (!selectedId && selectFirstIfMissing && mods.length) selectedId = mods[0].id;
  selectMod(selectedId);
}

async function importFiles(fileList) {
  for (const file of fileList) {
    const content = await file.text();
    const defaultMatch = activeHost || prompt(`Nhập domain áp dụng cho "${file.name}" (vd: example.com hoặc *):`, '*') || '*';
    const res = await send('mods:import', { content, filename: file.name, defaultMatch });
    selectedId = res.imported?.[0]?.id || selectedId;
    notify(res.warnings?.[0] || `Đã nhập ${res.imported.length} mod từ ${file.name}`);
  }
  await loadMods(false);
}

$('#btn-add').addEventListener('click', () => {
  selectedId = null;
  $('#empty-editor').hidden = true;
  $('#editor-form').hidden = false;
  $('#f-name').value = 'Giao diện mới';
  $('#f-match').value = activeHost || '*';
  $('#f-desc').value = '';
  $('#f-css').value = '';
  $('#f-js').value = '';
  $('#f-enabled').checked = true;
  renderList();
});

$('#search').addEventListener('input', renderList);

$('#editor-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await send('mods:save', {
      defaultMatch: activeHost || '*',
      mod: {
        id: selectedId || undefined,
        name: $('#f-name').value.trim(),
        match: $('#f-match').value.trim(),
        description: $('#f-desc').value.trim(),
        css: $('#f-css').value,
        js: $('#f-js').value,
        enabled: $('#f-enabled').checked
      }
    });
    selectedId = res.mod.id;
    notify(res.warnings?.[0] || 'Đã lưu và áp dụng lên các tab khớp domain.');
    await loadMods(false);
  } catch (err) {
    notify('Lỗi: ' + err.message);
  }
});

$('#btn-delete-one').addEventListener('click', async () => {
  if (!selectedId) return;
  const mod = mods.find(m => m.id === selectedId);
  const confirmed = await confirmAction({
    title: 'Xác nhận xoá mod',
    message: `Bạn có chắc muốn xoá "${mod?.name || selectedId}" không? Hành động này không thể hoàn tác.`
  });
  if (!confirmed) return;
  try {
    await send('mods:remove', { id: selectedId });
    selectedId = null;
    notify('Đã xoá mod.');
    await loadMods();
  } catch (err) {
    notify('Lỗi: ' + err.message);
  }
});

$('#btn-export-one').addEventListener('click', async () => {
  if (!selectedId) return;
  const { bundle } = await send('mods:export', { id: selectedId });
  const slug = ($('#f-name').value.trim() || 'mod').toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
  await downloadText(JSON.stringify(bundle, null, 2), `${slug}.web-mcp-mods.json`);
});

$('#btn-copy-one').addEventListener('click', async () => {
  if (!selectedId) return;
  const { bundle } = await send('mods:export', { id: selectedId });
  await navigator.clipboard.writeText(JSON.stringify(bundle, null, 2));
  notify('Đã sao chép JSON chia sẻ vào clipboard.');
});

$('#btn-export-css').addEventListener('click', async () => {
  const slug = ($('#f-name').value.trim() || 'style').toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
  await downloadText($('#f-css').value, `${slug}.css`, 'text/css');
});

$('#btn-export-js').addEventListener('click', async () => {
  const slug = ($('#f-name').value.trim() || 'script').toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
  await downloadText($('#f-js').value, `${slug}.js`, 'application/javascript');
});

$('#btn-export-all').addEventListener('click', async () => {
  try {
    const { bundle } = await send('mods:export', {});
    await downloadText(JSON.stringify(bundle, null, 2), `web-mcp-mods-all.json`);
  } catch (err) {
    notify('Lỗi: ' + err.message);
  }
});

$('#file-input').addEventListener('change', async (e) => {
  if (!e.target.files?.length) return;
  try { await importFiles(e.target.files); }
  catch (err) { notify('Lỗi import: ' + err.message); }
  e.target.value = '';
});

const dropZone = $('#drop-zone');
dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('dragover'); });
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
dropZone.addEventListener('drop', async (e) => {
  e.preventDefault();
  dropZone.classList.remove('dragover');
  if (!e.dataTransfer?.files?.length) return;
  try { await importFiles(e.dataTransfer.files); }
  catch (err) { notify('Lỗi import: ' + err.message); }
});

for (const ta of [$('#f-css'), $('#f-js')]) {
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const s = ta.selectionStart;
      ta.value = ta.value.slice(0, s) + '  ' + ta.value.slice(ta.selectionEnd);
      ta.selectionStart = ta.selectionEnd = s + 2;
    }
  });
}

loadMods().catch(err => notify('Lỗi: ' + err.message));
