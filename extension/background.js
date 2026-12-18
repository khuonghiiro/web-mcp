import { pageAction } from './remote.js';
import { parsePairingUrl } from './pairing.js';
import { exportModsBundle, matchesModPattern, normalizePattern, parseModImport, sanitizeMod, toChromeMatchPatterns } from './mods.js';

let session;
let busy = false;
let autoProbing = false;
let bridge;
let bridgeError = '';
let lastMouse = { x: 300, y: 300 };

// Tracks injected CSS strings per tab -> modId in session storage so toggles/edits work even after MV3 service worker sleep.
async function getAppliedCssMap() {
  const { appliedCssMap } = await chrome.storage.session.get('appliedCssMap');
  return appliedCssMap && typeof appliedCssMap === 'object' ? appliedCssMap : {};
}
async function setAppliedCssEntry(tabId, modId, css) {
  const map = await getAppliedCssMap();
  const key = String(tabId);
  if (!css) {
    if (map[key]) { delete map[key][modId]; if (!Object.keys(map[key]).length) delete map[key]; }
  } else {
    map[key] = map[key] || {};
    map[key][modId] = css;
  }
  await chrome.storage.session.set({ appliedCssMap: map });
}
async function clearAppliedCssTab(tabId) {
  const map = await getAppliedCssMap();
  const key = String(tabId);
  if (map[key]) { delete map[key]; await chrome.storage.session.set({ appliedCssMap: map }); }
}

const jitter = (base, spread = 0.35) => Math.round(base * (1 - spread / 2 + Math.random() * spread));
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const pairs = headers => Object.entries(headers ?? {}).map(([name, value]) => ({ name, value: String(value) }));
const command = (tabId, method, params = {}) => chrome.debugger.sendCommand({ tabId }, method, params);

const KEY_CODES = {
  Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46,
  ' ': 32, Space: 32, Home: 36, End: 35, PageUp: 33, PageDown: 34,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40
};

async function setBadge(text, color = '#2563eb') {
  await chrome.action.setBadgeText({ text }).catch(() => {});
  if (text) await chrome.action.setBadgeBackgroundColor({ color }).catch(() => {});
}

async function getAiMode() {
  const { aiMode } = await chrome.storage.local.get('aiMode');
  return aiMode === 'human' ? 'human' : 'fast';
}

async function getAutoEnabled() {
  const { autoEnabled } = await chrome.storage.local.get('autoEnabled');
  return autoEnabled === true;
}

async function getMods() {
  const { uiMods } = await chrome.storage.local.get('uiMods');
  return Array.isArray(uiMods) ? uiMods : [];
}

async function getModConfigs() {
  const { uiModConfigs } = await chrome.storage.local.get('uiModConfigs');
  return uiModConfigs && typeof uiModConfigs === 'object' && !Array.isArray(uiModConfigs) ? uiModConfigs : {};
}

async function setModConfig(key, value) {
  if (typeof key !== 'string' || !/^[a-zA-Z0-9_.-]{1,80}$/.test(key)) return;
  if (typeof value !== 'string' || value.length > 20000) return;
  const configs = await getModConfigs();
  configs[key] = value;
  await chrome.storage.local.set({ uiModConfigs: configs });
}

function installConfigBridgeInPage(configs) {
  try {
    if (configs && typeof configs === 'object') {
      for (const [k, v] of Object.entries(configs)) {
        if (typeof v === 'string') {
          try { localStorage.setItem(k, v); } catch {}
        }
      }
      window.dispatchEvent(new CustomEvent('__webMcpConfigLoaded', { detail: configs }));
    }
    if (window.__webMcpConfigBridgeReady) return;
    window.__webMcpConfigBridgeReady = true;
    window.addEventListener('__webMcpConfigSave', (ev) => {
      const detail = ev?.detail;
      if (!detail || typeof detail.key !== 'string' || typeof detail.value !== 'string') return;
      chrome.runtime.sendMessage({ type: 'modConfig:set', key: detail.key, value: detail.value }).catch(() => {});
    });
  } catch {}
}

function buildUserScriptCode(mod) {
  const matchCheck = `const __normalized = ${JSON.stringify(normalizePattern(mod.match))};
  const __matchesUrl = (() => {
    if (!__normalized) return false;
    if (__normalized === '*') return true;
    const __host = location.hostname.toLowerCase();
    if (__normalized.startsWith('*.')) {
      const __base = __normalized.slice(2);
      return __host === __base || __host.endsWith('.' + __base);
    }
    if (/^https?:\\/\\//i.test(__normalized)) return location.href.toLowerCase().startsWith(__normalized);
    if (__normalized.includes('/')) {
      const __hp = (__host + location.pathname).toLowerCase();
      return __hp === __normalized || __hp.startsWith(__normalized + '/') || __hp.startsWith(__normalized);
    }
    return __host === __normalized;
  })();
  if (!__matchesUrl) return;`;
  return `(() => {
  try {
    ${matchCheck}
    window.__webMcpMods = window.__webMcpMods || {};
    if (typeof window.__webMcpMods[${JSON.stringify(mod.id)}]?.cleanup === 'function') {
      try { window.__webMcpMods[${JSON.stringify(mod.id)}].cleanup(); } catch {}
    }
    const __modCleanup = (() => {\n${mod.js}\n})();
    window.__webMcpMods[${JSON.stringify(mod.id)}] = { cleanup: typeof __modCleanup === 'function' ? __modCleanup : null };
  } catch (e) { console.warn('[Web-to-MCP Mod]', ${JSON.stringify(mod.id)}, e); }
})();`;
}

let userScriptsError = '';

async function syncUserScripts(modsInput) {
  if (!chrome.userScripts?.register) {
    userScriptsError = 'Chưa bật quyền Allow user scripts trong chi tiết tiện ích.';
    return new Set();
  }
  try {
    const mods = modsInput ?? await getMods();
    const scripts = [];
    for (const mod of mods) {
      if (!mod.enabled || !mod.js?.trim()) continue;
      const matches = toChromeMatchPatterns(mod.match);
      if (!matches.length) continue;
      scripts.push({
        id: 'webmcp_' + mod.id,
        matches,
        js: [{ code: buildUserScriptCode(mod) }],
        world: 'MAIN',
        runAt: 'document_idle'
      });
    }
    await chrome.userScripts.unregister().catch(() => {});
    if (scripts.length) {
      await chrome.userScripts.register(scripts);
    }
    userScriptsError = '';
    return new Set(scripts.map(s => s.id.slice('webmcp_'.length)));
  } catch (err) {
    userScriptsError = err?.message || String(err);
    console.warn('[Web-to-MCP] syncUserScripts failed:', err);
    return new Set();
  }
}

async function ensureUserScriptsSynced(mods) {
  if (!await isUserScriptsAvailable()) return new Set();
  const registered = await getRegisteredUserScriptIds();
  const expectedIds = mods.filter(m => m.enabled && m.js?.trim() && toChromeMatchPatterns(m.match).length).map(m => m.id);
  const needsSync = expectedIds.some(id => !registered.has(id)) || registered.size !== expectedIds.length;
  if (needsSync) {
    await syncUserScripts(mods);
  }
  return registered;
}

async function isUserScriptsAvailable() {
  if (!chrome.userScripts?.register) return false;
  try {
    await chrome.userScripts.getScripts();
    return true;
  } catch {
    return false;
  }
}

async function getRegisteredUserScriptIds() {
  if (!chrome.userScripts?.getScripts) return new Set();
  try {
    const existing = await chrome.userScripts.getScripts();
    return new Set(existing.map(s => s.id).filter(id => id.startsWith('webmcp_')).map(id => id.slice('webmcp_'.length)));
  } catch {
    return new Set();
  }
}

async function saveMods(mods) {
  await chrome.storage.local.set({ uiMods: mods });
  await syncUserScripts(mods);
  return mods;
}

// Executed inside MAIN world via chrome.scripting.executeScript when debugger is not attached.
function injectModJsInPage(modId, code) {
  try {
    window.__webMcpMods = window.__webMcpMods || {};
    if (typeof window.__webMcpMods[modId]?.cleanup === 'function') {
      try { window.__webMcpMods[modId].cleanup(); } catch {}
    }
    document.querySelectorAll(`[data-web-mcp-mod="${modId}"]`).forEach(el => el.remove());
    let cspBlocked = false;
    const onCsp = (ev) => { if (ev.violatedDirective?.includes('script')) cspBlocked = true; };
    document.addEventListener('securitypolicyviolation', onCsp);
    const script = document.createElement('script');
    script.dataset.webMcpMod = modId;
    script.textContent = `(() => {\nconst __modCleanup = (() => {\n${code}\n})();\nwindow.__webMcpMods = window.__webMcpMods || {};\nwindow.__webMcpMods[${JSON.stringify(modId)}] = { cleanup: typeof __modCleanup === 'function' ? __modCleanup : null };\n})();`;
    (document.head || document.documentElement).appendChild(script);
    script.remove();
    document.removeEventListener('securitypolicyviolation', onCsp);
    if (cspBlocked) return { ok: false, cspBlocked: true, error: 'Trang chặn inline JS do CSP; CSS vẫn được áp dụng. Bật "Allow user scripts" trong chi tiết tiện ích (chrome://extensions) hoặc Kết nối AI để chạy JS vượt CSP.' };
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error?.message || String(error) };
  }
}

function cleanupModJsInPage(modId) {
  try {
    if (typeof window.__webMcpMods?.[modId]?.cleanup === 'function') {
      try { window.__webMcpMods[modId].cleanup(); } catch {}
    }
    if (window.__webMcpMods) delete window.__webMcpMods[modId];
    document.querySelectorAll(`[data-web-mcp-mod="${modId}"]`).forEach(el => el.remove());
  } catch {}
}

async function removeTabCss(tabId, modId) {
  const map = await getAppliedCssMap();
  const oldCss = map[String(tabId)]?.[modId];
  if (!oldCss) return;
  await chrome.scripting.removeCSS({ target: { tabId }, css: oldCss }).catch(() => {});
  await setAppliedCssEntry(tabId, modId, '');
}

async function runModJsOnTab(tabId, modId, jsCode) {
  if (!jsCode?.trim()) return { ok: true };
  if (session?.tabId === tabId) {
    const wrapped = `(() => {
      try {
        window.__webMcpMods = window.__webMcpMods || {};
        if (typeof window.__webMcpMods[${JSON.stringify(modId)}]?.cleanup === 'function') {
          try { window.__webMcpMods[${JSON.stringify(modId)}].cleanup(); } catch {}
        }
        document.querySelectorAll('[data-web-mcp-mod="' + ${JSON.stringify(modId)} + '"]').forEach(el => el.remove());
        const __modCleanup = (() => {\n${jsCode}\n})();
        window.__webMcpMods[${JSON.stringify(modId)}] = { cleanup: typeof __modCleanup === 'function' ? __modCleanup : null };
        return { ok: true };
      } catch (e) { return { ok: false, error: e?.message || String(e) }; }
    })()`;
    const evalRes = await command(tabId, 'Runtime.evaluate', { expression: wrapped, returnByValue: true });
    if (evalRes.exceptionDetails) {
      return { ok: false, error: evalRes.exceptionDetails.exception?.description || evalRes.exceptionDetails.text };
    }
    return evalRes.result?.value ?? { ok: true };
  }
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: injectModJsInPage,
    args: [modId, jsCode]
  });
  return res?.result ?? { ok: true };
}

const tabSyncQueues = new Map();

async function applyModToTab(tabId, mod, options = {}) {
  const { cssOnly = false, skipJsIfRegistered = false, registeredIds = null } = typeof options === 'boolean' ? { cssOnly: options } : options;
  const cssMap = await getAppliedCssMap();
  const currentAppliedCss = cssMap[String(tabId)]?.[mod.id] || '';

  if (!mod.enabled) {
    await removeTabCss(tabId, mod.id);
    if (!cssOnly) {
      if (session?.tabId === tabId) {
        await command(tabId, 'Runtime.evaluate', { expression: `(${cleanupModJsInPage.toString()})(${JSON.stringify(mod.id)})` }).catch(() => {});
      } else {
        await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: cleanupModJsInPage, args: [mod.id] }).catch(() => {});
      }
    }
    return { ok: true, enabled: false };
  }

  const nextCss = mod.css?.trim() ? mod.css : '';
  if (currentAppliedCss !== nextCss) {
    await removeTabCss(tabId, mod.id);
    if (nextCss) {
      await chrome.scripting.insertCSS({ target: { tabId }, css: nextCss });
      await setAppliedCssEntry(tabId, mod.id, nextCss);
    }
  }

  const handledByUserScripts = skipJsIfRegistered && registeredIds?.has(mod.id);
  if (!cssOnly && !handledByUserScripts && mod.js?.trim()) {
    const jsResult = await runModJsOnTab(tabId, mod.id, mod.js);
    if (!jsResult.ok) return { ok: true, enabled: true, jsWarning: jsResult.error };
  }
  return { ok: true, enabled: true };
}

function enqueueTabSync(tabId, task) {
  const prev = tabSyncQueues.get(tabId) || Promise.resolve();
  const next = prev.catch(() => {}).then(task).finally(() => {
    if (tabSyncQueues.get(tabId) === next) tabSyncQueues.delete(tabId);
  });
  tabSyncQueues.set(tabId, next);
  return next;
}

async function syncTabMods(tabId, url, phase = 'complete') {
  if (!url || !/^https?:\/\//i.test(url)) return;
  return enqueueTabSync(tabId, async () => {
    if (phase === 'loading') {
      await clearAppliedCssTab(tabId);
    }
    const mods = await getMods();
    const matching = mods.filter(m => m.enabled && matchesModPattern(url, m.match));
    if (!matching.length) return;
    const configs = await getModConfigs();
    await chrome.scripting.executeScript({
      target: { tabId },
      world: 'ISOLATED',
      func: installConfigBridgeInPage,
      args: [configs]
    }).catch(() => {});
    // Note: check scripts already registered BEFORE this page load; if newly synced now, still inject once on this load.
    const alreadyRegisteredIds = phase === 'complete' ? await ensureUserScriptsSynced(mods) : null;
    for (const mod of matching) {
      try {
        await applyModToTab(tabId, mod, {
          cssOnly: phase === 'loading',
          skipJsIfRegistered: phase === 'complete',
          registeredIds: alreadyRegisteredIds
        });
      } catch {}
    }
  });
}

async function syncMatchingOpenTabs(mod) {
  const tabs = await chrome.tabs.query({});
  const warnings = [];
  for (const tab of tabs) {
    if (!tab.id || !tab.url || !/^https?:\/\//i.test(tab.url)) continue;
    if (matchesModPattern(tab.url, mod.match)) {
      const configs = await getModConfigs();
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world: 'ISOLATED',
        func: installConfigBridgeInPage,
        args: [configs]
      }).catch(() => {});
      const res = await applyModToTab(tab.id, mod, false).catch(err => ({ ok: false, error: err.message }));
      if (res?.jsWarning) warnings.push(res.jsWarning);
    } else {
      await removeTabCss(tab.id, mod.id);
    }
  }
  return warnings;
}

async function moveMouseHumanLike(tabId, targetX, targetY) {
  const startX = lastMouse.x;
  const startY = lastMouse.y;
  const dist = Math.hypot(targetX - startX, targetY - startY);
  const steps = Math.min(8, Math.max(3, Math.floor(dist / 45)));
  const midX = (startX + targetX) / 2 + (Math.random() - 0.5) * Math.min(30, dist * 0.25);
  const midY = (startY + targetY) / 2 + (Math.random() - 0.5) * Math.min(30, dist * 0.25);

  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const curX = Math.round((1 - t) * (1 - t) * startX + 2 * (1 - t) * t * midX + t * t * targetX);
    const curY = Math.round((1 - t) * (1 - t) * startY + 2 * (1 - t) * t * midY + t * t * targetY);
    await command(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: curX, y: curY });
    await sleep(jitter(16, 0.4));
  }
  lastMouse = { x: targetX, y: targetY };
}

async function evaluateAction(type, args = {}) {
  if (!session) throw new Error('Tab chưa được kết nối hoặc debugger đã bị ngắt.');
  const result = await command(session.tabId, 'Runtime.evaluate', {
    expression: '(' + pageAction.toString() + ')(' + JSON.stringify(type) + ',' + JSON.stringify(args) + ')',
    returnByValue: true
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || 'Không thực hiện được thao tác DOM.');
  return result.result.value;
}

async function dispatchKeyPress(tabId, rawKey) {
  const parts = String(rawKey).split('+');
  const key = parts.pop();
  const modifiers = parts.reduce((acc, mod) => {
    const m = mod.trim().toLowerCase();
    if (m === 'alt') return acc | 1;
    if (m === 'ctrl' || m === 'control') return acc | 2;
    if (m === 'meta' || m === 'cmd' || m === 'command') return acc | 4;
    if (m === 'shift') return acc | 8;
    return acc;
  }, 0);
  const code = KEY_CODES[key] ?? (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
  if (!code) throw new Error('Phím chưa hỗ trợ qua tiện ích: ' + rawKey);
  const actualKey = key === 'Space' ? ' ' : key;
  await command(tabId, 'Input.dispatchKeyEvent', { type: 'keyDown', key: actualKey, modifiers, windowsVirtualKeyCode: code });
  if (actualKey.length === 1 && modifiers === 0) {
    await command(tabId, 'Input.dispatchKeyEvent', { type: 'char', text: actualKey, key: actualKey, windowsVirtualKeyCode: code });
  }
  return { actualKey, code, modifiers };
}

async function executeStep(step, args, mode) {
  const fast = mode === 'fast';
  if (step.type !== 'navigate') {
    const currentPage = await evaluateAction('runtime');
    if (new URL(currentPage.url).origin !== new URL(session.targetUrl).origin) {
      throw new Error('Tab đã chuyển website khác. Quay lại website đã ghép nối trước khi thao tác.');
    }
  }
  if (step.type === 'navigate') {
    if (new URL(step.url).origin !== new URL(session.targetUrl).origin) throw new Error('Chỉ điều hướng trong website đã ghép nối.');
    const result = await command(session.tabId, 'Page.navigate', { url: step.url });
    if (result.errorText) throw new Error(result.errorText);
    await sleep(fast ? 250 : 700);
  } else if (step.type === 'click') {
    const { x, y } = await evaluateAction('click', { ...step, mode });
    const button = step.button === 'right' ? 'right' : 'left';
    const clickCount = step.clickCount === 2 ? 2 : 1;
    if (fast) {
      await command(session.tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      lastMouse = { x, y };
    } else {
      await moveMouseHumanLike(session.tabId, x, y);
      await sleep(jitter(50, 0.4));
    }
    for (let c = 1; c <= clickCount; c++) {
      await command(session.tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: c });
      if (!fast) await sleep(jitter(55, 0.4));
      await command(session.tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: c });
      if (c < clickCount) await sleep(fast ? 30 : 70);
    }
  } else if (step.type === 'hover') {
    const { x, y } = await evaluateAction('hover', { ...step, mode });
    if (fast) {
      await command(session.tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      lastMouse = { x, y };
    } else {
      await moveMouseHumanLike(session.tabId, x, y);
      await sleep(jitter(120, 0.3));
    }
  } else if (step.type === 'select') {
    await evaluateAction('select', step);
  } else if (step.type === 'press') {
    await evaluateAction('press', step);
    const { actualKey, code, modifiers } = await dispatchKeyPress(session.tabId, step.key);
    if (!fast) await sleep(jitter(45, 0.4));
    await command(session.tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', key: actualKey, modifiers, windowsVirtualKeyCode: code });
  } else if (step.type === 'wait') {
    const deadline = Date.now() + (step.timeoutMs ?? 15000);
    while (!await evaluateAction('wait', step)) {
      if (Date.now() > deadline) throw new Error('Hết thời gian chờ selector.');
      await sleep(fast ? 80 : jitter(200, 0.3));
    }
  } else if (step.type === 'fill') {
    const value = String(args.value ?? step.value ?? '');
    const typeKeys = !fast && step.typeKeys === true;
    const result = await evaluateAction('fill', { ...step, value, typeKeys });
    if (!fast) await sleep(jitter(45, 0.4));
    if (result?.insertText) {
      await command(session.tabId, 'Input.insertText', { text: value });
      if (!fast) await sleep(jitter(55, 0.4));
    } else if (result?.typeKeys) {
      for (const ch of value) {
        await command(session.tabId, 'Input.insertText', { text: ch });
        await sleep(jitter(24, 0.5));
      }
    }
    if (step.pressEnter) {
      const { actualKey, code, modifiers } = await dispatchKeyPress(session.tabId, 'Enter');
      await command(session.tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', key: actualKey, modifiers, windowsVirtualKeyCode: code });
    }
  } else if (step.type === 'scroll') {
    await evaluateAction('scroll', { ...step, mode });
  } else {
    throw new Error('Bước không được hỗ trợ.');
  }
}

async function handleUiManage(args = {}) {
  const action = args.action;
  const mods = await getMods();
  const currentUrl = session ? (await evaluateAction('runtime').catch(() => ({ url: session.targetUrl }))).url : '';
  if (action === 'list') {
    return mods.map(m => ({
      id: m.id, name: m.name, description: m.description, match: m.match, enabled: m.enabled,
      matchesCurrent: currentUrl ? matchesModPattern(currentUrl, m.match) : false,
      hasCss: !!m.css?.trim(), hasJs: !!m.js?.trim(), updatedAt: m.updatedAt
    }));
  }
  if (action === 'export') {
    const filtered = args.id ? mods.filter(m => m.id === args.id) : currentUrl ? mods.filter(m => matchesModPattern(currentUrl, m.match)) : mods;
    return exportModsBundle(filtered);
  }
  if (action === 'toggle') {
    const target = mods.find(m => m.id === args.id);
    if (!target) throw new Error('Không tìm thấy mod với id: ' + args.id);
    target.enabled = args.enabled !== undefined ? Boolean(args.enabled) : !target.enabled;
    target.updatedAt = new Date().toISOString();
    await saveMods(mods);
    const warnings = await syncMatchingOpenTabs(target);
    return { id: target.id, enabled: target.enabled, warnings };
  }
  if (action === 'remove') {
    const idx = mods.findIndex(m => m.id === args.id);
    if (idx === -1) throw new Error('Không tìm thấy mod với id: ' + args.id);
    const [removed] = mods.splice(idx, 1);
    removed.enabled = false;
    await saveMods(mods);
    await syncMatchingOpenTabs(removed);
    return { removed: removed.id };
  }
  if (action === 'import') {
    const defaultHost = currentUrl ? new URL(currentUrl).hostname : '';
    const imported = parseModImport(args.bundleJson, { defaultMatch: defaultHost });
    for (const item of imported) {
      const existing = mods.findIndex(m => m.id === item.id);
      if (existing >= 0) mods[existing] = item;
      else mods.push(item);
      if (item.enabled) await syncMatchingOpenTabs(item);
    }
    await saveMods(mods);
    return { imported: imported.length, ids: imported.map(m => m.id) };
  }
  throw new Error('Hành động ui_manage không hợp lệ.');
}

async function remoteAction(type, args = {}) {
  if (!session) throw new Error('Phiên tab đã kết thúc. Kết nối lại tiện ích.');
  if (type === 'capture') return stopCapture();
  if (type === 'har') return { log: { entries: session.entries } };
  if (type === 'runtime') return { ...await evaluateAction('runtime'), errors: session.errors };
  if (type === 'network') {
    return session.entries.map(e => {
      const u = new URL(e.request.url);
      const rpc = u.searchParams.get('rpcids');
      return {
        method: e.request.method,
        origin: u.origin,
        path: u.pathname,
        status: e.response.status,
        ...(rpc && /^[a-zA-Z0-9]{1,16}$/.test(rpc) ? { rpcId: rpc } : {})
      };
    });
  }
  if (type === 'inspect' || type === 'extract') return evaluateAction(type, args);
  if (type === 'screenshot') {
    const clip = args.selector ? await evaluateAction('rect', { selector: args.selector, padding: args.padding ?? 24 }) : undefined;
    const shot = await command(session.tabId, 'Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) });
    return { format: 'png', base64: shot.data, clip: clip ?? null };
  }
  if (type === 'ui_inspect') {
    const layout = await evaluateAction('ui_inspect');
    const mods = (await getMods()).filter(m => matchesModPattern(layout.url, m.match));
    return {
      ...layout,
      activeMods: mods.map(m => ({ id: m.id, name: m.name, match: m.match, enabled: m.enabled, hasCss: !!m.css?.trim(), hasJs: !!m.js?.trim() }))
    };
  }
  if (type === 'ui_apply') {
    const current = await evaluateAction('runtime');
    const defaultMatch = new URL(current.url).hostname;
    const mods = await getMods();
    const existingIdx = args.id ? mods.findIndex(m => m.id === args.id) : -1;
    const mod = sanitizeMod({
      ...(existingIdx >= 0 ? mods[existingIdx] : {}),
      ...args,
      id: args.id || (existingIdx >= 0 ? mods[existingIdx].id : undefined),
      match: args.match || (existingIdx >= 0 ? mods[existingIdx].match : defaultMatch)
    }, defaultMatch);
    if (args.save !== false) {
      if (existingIdx >= 0) mods[existingIdx] = mod;
      else mods.push(mod);
      await saveMods(mods);
    }
    const configs = await getModConfigs();
    await chrome.scripting.executeScript({
      target: { tabId: session.tabId },
      world: 'ISOLATED',
      func: installConfigBridgeInPage,
      args: [configs]
    }).catch(() => {});
    const applyResult = await applyModToTab(session.tabId, mod, false);
    return {
      saved: args.save !== false,
      mod: { id: mod.id, name: mod.name, match: mod.match, enabled: mod.enabled, hasCss: !!mod.css?.trim(), hasJs: !!mod.js?.trim() },
      ...applyResult
    };
  }
  if (type === 'ui_manage') return handleUiManage(args);

  const mode = args.mode || await getAiMode();
  if (type === 'batch') {
    const steps = Array.isArray(args.steps) ? args.steps : [];
    const results = [];
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      await executeStep(s, { value: s.value }, s.mode || mode);
      results.push({ index: i, type: s.type, ok: true });
      if (i < steps.length - 1 && mode !== 'fast') await sleep(jitter(120, 0.3));
    }
    if (args.inspectAfter === false) return { executed: results.length, url: (await evaluateAction('runtime')).url, steps: results };
    await sleep(mode === 'fast' ? 80 : 250);
    return { executed: results.length, ...await evaluateAction('inspect') };
  }

  if (type !== 'step') throw new Error('Lệnh cầu nối không hợp lệ.');
  await executeStep(args.step, args, mode);
  if (args.skipInspect) return { ok: true, url: (await evaluateAction('runtime')).url };
  await sleep(mode === 'fast' ? 60 : jitter(280, 0.35));
  return evaluateAction('inspect');
}

async function bridgeFetch(connection, path, body) {
  const response = await fetch(connection.base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + connection.token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(25000)
  });
  if (!response.ok) throw new Error('Cầu nối từ chối kết nối (HTTP ' + response.status + '). Kiểm tra mã ghép nối.');
  return response.json();
}

async function detachSession() {
  if (!session) return;
  const id = session.tabId;
  session = undefined;
  await chrome.debugger.detach({ tabId: id }).catch(() => {});
  await setBadge('');
}

async function pairBridge(pairingUrl, selectedTab) {
  if (bridge) throw new Error('Đã kết nối AI. Hãy ngắt kết nối cũ trước.');
  if (!pairingUrl?.trim()) {
    let response;
    try {
      response = await fetch('http://127.0.0.1:43119/pairing', {
        headers: { 'X-Studio-Extension': chrome.runtime.id },
        signal: AbortSignal.timeout(2500),
        cache: 'no-store'
      });
    } catch {
      throw new Error('Chưa tìm thấy MCP Studio đang chạy. Mở AI client đã cấu hình web_to_mcp_studio rồi thử lại.');
    }
    if (response.status === 409) throw new Error('MCP Studio đã kết nối với một tab khác. Ngắt kết nối tab đó trước, hoặc dùng mã thủ công.');
    if (!response.ok) throw new Error('Không tìm được cầu nối tự động hợp lệ. Dùng mã thủ công từ studio_extension_pair.');
    pairingUrl = (await response.json()).pairingUrl;
  }
  const url = parsePairingUrl(pairingUrl);
  const startedHere = !session;
  if (!session) await startCapture(selectedTab, true);
  const connection = { base: url.origin, token: url.hash.slice(1) };
  try { await bridgeFetch(connection, '/hello', { url: session.targetUrl }); }
  catch (error) {
    if (startedHere) await detachSession();
    bridgeError = 'Không kết nối được AI: ' + error.message;
    throw new Error(bridgeError);
  }
  bridge = connection;
  bridgeError = '';
  await setBadge('AI', '#16a34a');
  void syncTabMods(session.tabId, session.targetUrl, 'complete');
  void pollBridge(connection);
}

async function pollBridge(connection) {
  try {
    while (bridge === connection) {
      const message = await bridgeFetch(connection, '/next');
      if (bridge !== connection) break;
      if (message.type === 'ping') continue;
      if (message.type === 'disconnect') break;
      let result;
      if (busy) result = { id: message.id, ok: false, error: 'Tiện ích đang xử lý thao tác khác.' };
      else {
        busy = true;
        try { result = { id: message.id, ok: true, result: await remoteAction(message.type, message.args) }; }
        catch (error) { result = { id: message.id, ok: false, error: error.message }; }
        finally { busy = false; }
      }
      await bridgeFetch(connection, '/result', result);
    }
  } catch (error) {
    bridgeError = 'Mất kết nối AI: ' + error.message;
  } finally {
    if (bridge === connection) {
      bridge = undefined;
      await detachSession();
    }
  }
}

async function disconnectBridge() {
  const connection = bridge;
  bridge = undefined;
  if (connection) await bridgeFetch(connection, '/disconnect', {}).catch(() => {});
  await detachSession();
}

async function startCapture(selectedTab, forBridge = false) {
  if (session) throw new Error('Đang kết nối một tab khác. Hãy dừng phiên hiện tại trước.');
  const tab = selectedTab ? await chrome.tabs.get(selectedTab.tabId) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  const tabUrl = tab?.url ?? (await chrome.debugger.getTargets()).find(target => target.tabId === tab?.id)?.url;
  if (!tab?.id || !/^https?:\/\//.test(tabUrl ?? '')) throw new Error('Chỉ kết nối được với tab website HTTP(S).');
  if (selectedTab && new URL(tabUrl).origin !== selectedTab.origin) throw new Error('Tab đã chuyển sang website khác. Bật lại trên website muốn điều khiển.');
  const next = { tabId: tab.id, targetUrl: tabUrl, requests: new Map(), entries: [], pending: new Set(), warnings: [], errors: [], bytes: 0, stopping: false };
  await chrome.debugger.attach({ tabId: tab.id }, '1.3');
  session = next;
  try {
    await chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
    await command(tab.id, 'Network.enable', { maxTotalBufferSize: 20_000_000, maxResourceBufferSize: 2_000_000 });
    await command(tab.id, 'Runtime.enable');
  } catch (error) {
    session = undefined;
    await chrome.debugger.detach({ tabId: tab.id }).catch(() => {});
    throw error;
  }
  await setBadge(forBridge ? 'AI' : 'REC', forBridge ? '#16a34a' : '#b91c1c');
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  const current = session;
  if (!current || source.tabId !== current.tabId || current.stopping) return;
  if (method === 'Runtime.exceptionThrown' && current.errors.length < 100) {
    current.errors.push(params.exceptionDetails.exception?.description || params.exceptionDetails.text);
  }
  if (method === 'Network.requestWillBeSent') {
    if (!/^https?:\/\//.test(params.request.url)) return;
    const reqOrigin = new URL(params.request.url).origin;
    const targetOrigin = new URL(current.targetUrl).origin;
    if (reqOrigin !== targetOrigin && params.documentURL && /^https?:/.test(params.documentURL) && new URL(params.documentURL).origin !== targetOrigin) return;
    if (current.entries.length + current.requests.size + current.pending.size >= 500) { current.warnings.push('Đạt giới hạn 500 yêu cầu.'); return; }
    current.requests.set(params.requestId, { request: params.request, startedDateTime: new Date(params.wallTime * 1000).toISOString() });
  } else if (method === 'Network.responseReceived') {
    const item = current.requests.get(params.requestId);
    if (item) item.response = params.response;
  } else if (method === 'Network.loadingFailed') {
    current.requests.delete(params.requestId);
  } else if (method === 'Network.loadingFinished') {
    const item = current.requests.get(params.requestId);
    current.requests.delete(params.requestId);
    if (!item?.response) return;
    const task = finishEntry(current, params.requestId, item, params.encodedDataLength)
      .catch(() => { current.warnings.push('Không ghi được một yêu cầu.'); })
      .finally(() => current.pending.delete(task));
    current.pending.add(task);
  }
});

async function finishEntry(current, requestId, item, size) {
  const request = item.request;
  const response = item.response;
  const entry = {
    startedDateTime: item.startedDateTime, time: 0,
    request: {
      url: request.url, method: request.method, headers: pairs(request.headers),
      queryString: [...new URL(request.url).searchParams].map(([name, value]) => ({ name, value })),
      ...(request.postData ? { postData: { mimeType: Object.entries(request.headers).find(([name]) => name.toLowerCase() === 'content-type')?.[1] || 'text/plain', text: request.postData } } : {})
    },
    response: { status: response.status, headers: pairs(response.headers), content: { mimeType: response.mimeType || '' } }
  };
  if (/json|text|javascript|xml/i.test(response.mimeType) && size <= 2_000_000 && current.bytes < 10_000_000) {
    try {
      const body = await command(current.tabId, 'Network.getResponseBody', { requestId });
      if (body.body.length <= 2_000_000) {
        entry.response.content.text = body.body;
        if (body.base64Encoded) entry.response.content.encoding = 'base64';
      }
    } catch { current.warnings.push('Một số response body không còn trong bộ đệm của trình duyệt.'); }
  }
  const bytes = new TextEncoder().encode(JSON.stringify(entry)).length;
  if (current.bytes + bytes > 15_000_000) { current.warnings.push('Đạt giới hạn 15 MB traffic; một số yêu cầu đã bị bỏ qua.'); return; }
  current.bytes += bytes;
  current.entries.push(entry);
}

function snapshotPage() {
  return {
    url: location.href, origin: location.origin, dom: document.documentElement.outerHTML.slice(0, 5_000_000),
    localStorage: Object.keys(localStorage).map(name => ({ name, value: localStorage.getItem(name) ?? '' })),
    auth: {
      url: location.origin + location.pathname,
      sitekeys: [...document.querySelectorAll('[data-sitekey]')].map(el => ({ sitekey: el.getAttribute('data-sitekey'), kind: el.classList.contains('cf-turnstile') ? 'turnstile' : 'recaptcha-or-other' })),
      tokenFields: [...document.querySelectorAll('input,textarea,meta')].map(el => el.getAttribute('name') || '').filter(name => /csrf|xsrf|recaptcha|turnstile/i.test(name)),
      runtime: { recaptcha: 'grecaptcha' in window, turnstile: 'turnstile' in window }
    }
  };
}

async function stopCapture() {
  const current = session;
  if (!current) throw new Error('Chưa có phiên ghi để xuất.');
  current.stopping = true;
  try {
    await Promise.all(current.pending);
    const result = await command(current.tabId, 'Runtime.evaluate', { expression: '(' + snapshotPage.toString() + ')()', returnByValue: true });
    if (result.exceptionDetails || !result.result?.value) throw new Error('Không đọc được trang. Hãy thử lại khi trang tải xong.');
    const snapshot = result.result.value;
    const target = new URL(current.targetUrl);
    if (snapshot.origin !== target.origin) throw new Error('Tab đã chuyển sang website khác.');
    const { cookies } = await command(current.tabId, 'Network.getCookies', { urls: [current.targetUrl, snapshot.url] });
    const capture = {
      format: 'web-to-mcp-capture-v1', targetUrl: current.targetUrl, capturedAt: new Date().toISOString(),
      har: { log: { version: '1.2', creator: { name: 'Web-to-MCP Extension', version: '0.3.0' }, entries: current.entries } },
      dom: snapshot.dom, auth: snapshot.auth,
      authState: {
        cookies: cookies.map(c => ({ name: c.name, value: c.value, domain: c.domain, path: c.path, expires: c.expires, httpOnly: c.httpOnly, secure: c.secure, sameSite: c.sameSite ?? 'Lax' })),
        origins: [{ origin: snapshot.origin, localStorage: snapshot.localStorage }]
      },
      warnings: [...new Set([...current.warnings, 'Chỉ ghi yêu cầu hoàn tất sau khi bắt đầu. Không ghi WebSocket, worker riêng hoặc tab khác. Cookie chỉ xuất cho URL đang ghi.'])]
    };
    session = undefined;
    await chrome.debugger.detach({ tabId: current.tabId }).catch(() => {});
    await setBadge(bridge ? 'AI' : '', bridge ? '#16a34a' : undefined);
    return capture;
  } catch (error) {
    if (session) session.stopping = false;
    throw error;
  }
}

async function stopAuto() {
  await chrome.storage.session.remove('autoTarget');
  await chrome.alarms.clear('studio-auto');
}

async function tryAutoConnect() {
  if (autoProbing || busy || bridge || session) return;
  if (!await getAutoEnabled()) return;
  autoProbing = true;
  try {
    const { autoTarget } = await chrome.storage.session.get('autoTarget');
    if (!autoTarget) return;
    const tab = await chrome.tabs.get(autoTarget.tabId).catch(() => null);
    if (!tab) { await chrome.storage.session.remove('autoTarget'); return; }
    let pairingResp;
    try {
      pairingResp = await fetch('http://127.0.0.1:43119/pairing', {
        headers: { 'X-Studio-Extension': chrome.runtime.id },
        signal: AbortSignal.timeout(1000),
        cache: 'no-store'
      });
    } catch {
      bridgeError = '';
      return;
    }
    if (!pairingResp.ok) return;
    const { pairingUrl } = await pairingResp.json();
    if (busy || bridge || session) return;
    busy = true;
    try {
      await pairBridge(pairingUrl, autoTarget);
    } finally {
      busy = false;
    }
  } catch (error) {
    const msg = error?.message || '';
    bridgeError = msg.includes('Chưa tìm thấy MCP Studio') ? '' : 'Đang chờ MCP Studio: ' + msg;
  } finally {
    autoProbing = false;
  }
}

async function armAuto() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = tab?.url ?? (await chrome.debugger.getTargets()).find(t => t.tabId === tab?.id)?.url;
  if (!tab?.id || !/^https?:\/\//.test(url ?? '')) throw new Error('Mở tab website HTTP(S) muốn AI điều khiển trước.');
  if (bridge || session) await disconnectBridge();
  await chrome.storage.local.set({ autoEnabled: true });
  await chrome.storage.session.set({ autoTarget: { tabId: tab.id, origin: new URL(url).origin } });
  await chrome.alarms.create('studio-auto', { periodInMinutes: 0.5 });
}

chrome.runtime.onInstalled.addListener(() => {
  void chrome.storage.local.set({ autoEnabled: false });
  void stopAuto();
  void syncUserScripts();
});
chrome.runtime.onStartup.addListener(() => {
  void chrome.storage.local.set({ autoEnabled: false });
  void stopAuto();
  void syncUserScripts();
});

chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === 'studio-auto') void tryAutoConnect(); });

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const url = changeInfo.url || tab?.url;
  if (changeInfo.status === 'loading' && url) {
    void syncTabMods(tabId, url, 'loading');
  } else if ((changeInfo.status === 'complete' || changeInfo.url) && url) {
    void syncTabMods(tabId, url, 'complete');
    void tryAutoConnect();
  }
});

chrome.tabs.onActivated.addListener(() => { void tryAutoConnect(); });

chrome.tabs.onRemoved.addListener(tabId => {
  void clearAppliedCssTab(tabId);
  void chrome.storage.session.get('autoTarget').then(({ autoTarget }) => {
    if (autoTarget?.tabId === tabId) {
      void chrome.storage.local.set({ autoEnabled: false });
      return stopAuto();
    }
  });
});

chrome.debugger.onDetach.addListener((source, reason) => {
  if (reason === 'canceled_by_user' && session?.tabId === source.tabId) {
    void chrome.storage.local.set({ autoEnabled: false });
    void stopAuto();
  }
  if (session?.tabId === source.tabId) {
    const oldBridge = bridge;
    session = undefined;
    bridge = undefined;
    if (oldBridge) void bridgeFetch(oldBridge, '/disconnect', {}).catch(() => {});
  }
  void setBadge('');
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return false;
  (async () => {
    if (message.type === 'status') {
      const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const activeUrl = activeTab?.url ?? '';
      const activeHost = /^https?:\/\//i.test(activeUrl) ? new URL(activeUrl).host : '';
      const { autoTarget } = await chrome.storage.session.get('autoTarget');
      const autoEnabled = await getAutoEnabled();
      if (autoEnabled && !bridge && !session && !busy && message.fromOpen) void tryAutoConnect();
      const mods = await getMods();
      const userScriptsAvailable = await isUserScriptsAvailable();
      if (userScriptsAvailable) await ensureUserScriptsSynced(mods);
      return {
        active: !!session,
        host: session ? new URL(session.targetUrl).host : activeHost,
        activeTab: activeTab?.id ? { id: activeTab.id, url: activeUrl, host: activeHost } : null,
        bridgeConnected: !!bridge,
        bridgeError,
        autoEnabled,
        autoTarget: autoTarget ?? null,
        aiMode: await getAiMode(),
        modsCount: mods.length,
        activeModsCount: activeUrl ? mods.filter(m => m.enabled && matchesModPattern(activeUrl, m.match)).length : 0,
        hasEnabledJsMods: mods.some(m => m.enabled && m.js?.trim()),
        userScriptsAvailable,
        userScriptsError
      };
    }

    if (message.type === 'setAiMode') {
      const mode = message.mode === 'fast' ? 'fast' : 'human';
      await chrome.storage.local.set({ aiMode: mode });
      return { aiMode: mode };
    }

    if (message.type === 'modConfig:set') {
      await setModConfig(message.key, message.value);
      return {};
    }

    if (message.type === 'mods:list') {
      const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const activeUrl = activeTab?.url ?? '';
      const activeHost = /^https?:\/\//i.test(activeUrl) ? new URL(activeUrl).hostname : '';
      const mods = await getMods();
      const userScriptsAvailable = await isUserScriptsAvailable();
      if (userScriptsAvailable) await ensureUserScriptsSynced(mods);
      return {
        mods,
        activeUrl,
        activeHost,
        userScriptsAvailable,
        userScriptsError
      };
    }

    if (message.type === 'mods:save') {
      const mods = await getMods();
      const idx = message.mod?.id ? mods.findIndex(m => m.id === message.mod.id) : -1;
      const mod = sanitizeMod({ ...(idx >= 0 ? mods[idx] : {}), ...message.mod }, message.defaultMatch || '');
      if (idx >= 0) mods[idx] = mod;
      else mods.unshift(mod);
      await saveMods(mods);
      const warnings = await syncMatchingOpenTabs(mod);
      return { mod, warnings };
    }

    if (message.type === 'mods:toggle') {
      const mods = await getMods();
      const mod = mods.find(m => m.id === message.id);
      if (!mod) throw new Error('Không tìm thấy mod.');
      mod.enabled = message.enabled !== undefined ? Boolean(message.enabled) : !mod.enabled;
      mod.updatedAt = new Date().toISOString();
      await saveMods(mods);
      const warnings = await syncMatchingOpenTabs(mod);
      return { mod, warnings };
    }

    if (message.type === 'mods:remove') {
      const mods = await getMods();
      const idx = mods.findIndex(m => m.id === message.id);
      if (idx === -1) throw new Error('Không tìm thấy mod.');
      const [removed] = mods.splice(idx, 1);
      removed.enabled = false;
      await saveMods(mods);
      await syncMatchingOpenTabs(removed);
      return { removedId: removed.id };
    }

    if (message.type === 'mods:import') {
      const mods = await getMods();
      const imported = parseModImport(message.content, { defaultMatch: message.defaultMatch || '', filename: message.filename || '' });
      const warnings = [];
      for (const item of imported) {
        const idx = mods.findIndex(m => m.id === item.id);
        if (idx >= 0) mods[idx] = item;
        else mods.unshift(item);
        if (item.enabled) warnings.push(...await syncMatchingOpenTabs(item));
      }
      await saveMods(mods);
      return { imported, warnings };
    }

    if (message.type === 'mods:export') {
      const mods = await getMods();
      const selected = message.id
        ? mods.filter(m => m.id === message.id)
        : message.url
          ? mods.filter(m => matchesModPattern(message.url, m.match))
          : mods;
      if (!selected.length) throw new Error('Không có mod nào để xuất.');
      return { bundle: exportModsBundle(selected) };
    }

    if (message.type === 'disconnect' || (message.type === 'auto' && !message.enabled)) {
      const deadline = Date.now() + 5000;
      while (busy && Date.now() < deadline) await sleep(50);
    }
    if (busy) throw new Error('Đang xử lý, vui lòng chờ.');
    busy = true;
    try {
      if (message.type === 'start') { await startCapture(); return {}; }
      if (message.type === 'pair') { await pairBridge(message.pairingUrl); return {}; }
      if (message.type === 'auto') {
        if (message.enabled) await armAuto();
        else { await chrome.storage.local.set({ autoEnabled: false }); await stopAuto(); await disconnectBridge(); }
        return {};
      }
      if (message.type === 'disconnect') { await chrome.storage.local.set({ autoEnabled: false }); await stopAuto(); await disconnectBridge(); return {}; }
      if (message.type === 'stop') return { capture: await stopCapture() };
      throw new Error('Yêu cầu không hợp lệ.');
    } finally {
      busy = false;
      if (message.type === 'auto' && message.enabled) void tryAutoConnect();
    }
  })().then(data => reply({ ok: true, ...data })).catch(error => reply({ ok: false, error: error.message }));
  return true;
});
