export const MOD_BUNDLE_FORMAT = 'web-to-mcp-ui-mods-v1';

export function normalizePattern(pattern) {
  const text = typeof pattern === 'string' ? pattern.trim() : '';
  if (!text) return '';
  if (text === '*') return '*';
  try {
    if (/^https?:\/\//i.test(text)) {
      const url = new URL(text);
      return url.pathname && url.pathname !== '/' ? url.origin + url.pathname.replace(/\/+$/, '') : url.hostname.toLowerCase();
    }
  } catch {
    // Fall back to hostname/wildcard normalization.
  }
  return text.toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
}

export function matchesModPattern(urlString, pattern) {
  if (!urlString || !/^https?:\/\//i.test(urlString)) return false;
  const normalized = normalizePattern(pattern);
  if (!normalized) return false;
  if (normalized === '*') return true;
  let url;
  try { url = new URL(urlString); } catch { return false; }
  const host = url.hostname.toLowerCase();
  if (normalized.startsWith('*.')) {
    const base = normalized.slice(2);
    return host === base || host.endsWith('.' + base);
  }
  if (/^https?:\/\//i.test(normalized)) {
    return url.href.toLowerCase().startsWith(normalized);
  }
  if (normalized.includes('/')) {
    const hostAndPath = (host + url.pathname).toLowerCase();
    return hostAndPath === normalized || hostAndPath.startsWith(normalized + '/') || hostAndPath.startsWith(normalized);
  }
  return host === normalized;
}

export function toChromeMatchPatterns(pattern) {
  const normalized = normalizePattern(pattern);
  if (!normalized) return [];
  if (normalized === '*') return ['http://*/*', 'https://*/*'];
  try {
    if (/^https?:\/\//i.test(normalized)) {
      const u = new URL(normalized);
      const scheme = u.protocol.replace(':', '').toLowerCase();
      return [`${scheme}://${u.hostname.toLowerCase()}/*`];
    }
  } catch {
    // Fall back to host extraction.
  }
  const hostPart = normalized.split('/')[0].replace(/:\d+$/, '');
  if (!hostPart) return [];
  return [`http://${hostPart}/*`, `https://${hostPart}/*`];
}

export function createModId() {
  return 'mod_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
}

export function sanitizeMod(raw, defaultMatch = '') {
  if (!raw || typeof raw !== 'object') throw new Error('Dữ liệu mod không hợp lệ.');
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 120) : 'Giao diện tùy chỉnh';
  const description = typeof raw.description === 'string' ? raw.description.trim().slice(0, 400) : '';
  const match = normalizePattern(typeof raw.match === 'string' && raw.match.trim() ? raw.match : defaultMatch);
  if (!match) throw new Error('Cần domain hoặc mẫu URL áp dụng (match).');
  const css = typeof raw.css === 'string' ? raw.css : '';
  const js = typeof raw.js === 'string' ? raw.js : '';
  if (!css.trim() && !js.trim()) throw new Error('Mod cần có ít nhất CSS hoặc JS.');
  const now = new Date().toISOString();
  return {
    id: typeof raw.id === 'string' && /^[a-zA-Z0-9_-]{3,64}$/.test(raw.id) ? raw.id : createModId(),
    name,
    description,
    match,
    css,
    js,
    enabled: raw.enabled !== false,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now,
    updatedAt: now
  };
}

export function exportModsBundle(mods) {
  return {
    format: MOD_BUNDLE_FORMAT,
    exportedAt: new Date().toISOString(),
    mods: mods.map(m => ({
      id: m.id,
      name: m.name,
      description: m.description || '',
      match: m.match,
      css: m.css || '',
      js: m.js || '',
      enabled: m.enabled !== false
    }))
  };
}

export function parseModImport(input, options = {}) {
  const { defaultMatch = '', filename = '' } = options;
  const text = typeof input === 'string' ? input.trim() : '';
  if (!text) throw new Error('Nội dung import đang trống.');

  const lowerName = filename.toLowerCase();
  if (lowerName.endsWith('.css')) {
    return [sanitizeMod({ name: filename.replace(/\.css$/i, '') || 'CSS nhập vào', match: defaultMatch, css: text, js: '', enabled: true }, defaultMatch)];
  }
  if (lowerName.endsWith('.js')) {
    return [sanitizeMod({ name: filename.replace(/\.js$/i, '') || 'JS nhập vào', match: defaultMatch, css: '', js: text, enabled: true }, defaultMatch)];
  }

  if (text.startsWith('{') || text.startsWith('[')) {
    let parsed;
    try { parsed = JSON.parse(text); }
    catch { throw new Error('JSON không hợp lệ.'); }
    if (Array.isArray(parsed)) return parsed.map(item => sanitizeMod(item, defaultMatch));
    if (parsed?.format === MOD_BUNDLE_FORMAT && Array.isArray(parsed.mods)) {
      if (!parsed.mods.length) throw new Error('File bundle không có mod nào.');
      return parsed.mods.map(item => sanitizeMod(item, defaultMatch));
    }
    if (Array.isArray(parsed?.mods)) {
      return parsed.mods.map(item => sanitizeMod(item, defaultMatch));
    }
    return [sanitizeMod(parsed, defaultMatch)];
  }

  throw new Error('Định dạng không hỗ trợ. Dùng file .json (bundle/mod), .css hoặc .js.');
}
