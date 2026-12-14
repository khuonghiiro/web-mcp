import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { demoServer } from '../examples/site.js';
const run = promisify(execFile);
const root = resolve('artifacts', 'studio-test-' + Date.now());
await mkdir(root, { recursive: true });
const fixture = demoServer().listen(0, '127.0.0.1');
await once(fixture, 'listening');
const address = fixture.address(); assert.ok(address && typeof address !== 'string');
const url = `http://127.0.0.1:${address.port}/`;
const extension = resolve('extension');
const profile = join(root, 'profile');
const browserTarget = existsSync(chromium.executablePath()) ? { executablePath: chromium.executablePath() } : { channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' };
const context = await chromium.launchPersistentContext(profile, { ...browserTarget, headless: true, args: ['--remote-debugging-port=0', '--disable-extensions-except=' + extension, '--load-extension=' + extension] });
const client = new Client({ name: 'studio-test', version: '1' });
let generated: Client | undefined;
try {
  const page = await context.newPage(); await page.goto(url);
  await page.evaluate(() => localStorage.setItem('auth-proof', 'existing-session'));
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const popup = await context.newPage(); await popup.goto(`chrome-extension://${new URL(worker.url()).host}/popup.html`);
  await page.bringToFront();
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['--import', 'tsx', resolve('src/studio/index.ts')], env: { ...Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined)), STUDIO_ROOT: root } }));
  const call = async (c: Client, name: string, args = {}) => {
    const result = await c.callTool({ name, arguments: args });
    assert.ok(!result.isError, JSON.stringify(result));
    return JSON.parse((result.content as { text: string }[])[0].text);
  };
  const pairExtension = async (pairingUrl: string) => {
    await page.bringToFront();
    const reply = await popup.evaluate(async pairingUrl => (globalThis as any).chrome.runtime.sendMessage({ type: 'pair', pairingUrl }), pairingUrl);
    assert.equal(reply.ok, true, JSON.stringify(reply));
  };
  const discovery = 'http://127.0.0.1:43119/pairing';
  assert.equal((await fetch(discovery)).status, 403);
  assert.equal((await fetch(discovery, { headers: { 'X-Studio-Extension': 'a'.repeat(32), Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await fetch(discovery, { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } })).status, 403);
  const pairing = await (await fetch(discovery, { headers: { 'X-Studio-Extension': 'a'.repeat(32) } })).json() as { pairingUrl: string };
  assert.equal((await fetch(new URL(pairing.pairingUrl).origin + '/next')).status, 403);
  assert.equal((await fetch(new URL(pairing.pairingUrl).origin + '/next', { headers: { Authorization: 'Bearer ' + new URL(pairing.pairingUrl).hash.slice(1), Origin: 'https://evil.example' } })).status, 403);
  const armed = await popup.evaluate(async () => (globalThis as any).chrome.runtime.sendMessage({ type: 'auto', enabled: true }));
  assert.equal(armed.ok, true);
  await popup.waitForFunction(async () => (await (globalThis as any).chrome.runtime.sendMessage({ type: 'status' })).bridgeConnected);
  const autoState = await popup.evaluate(async () => (globalThis as any).chrome.runtime.sendMessage({ type: 'status' }));
  assert.equal(autoState.autoTarget.origin, new URL(url).origin);
  const disarmed = await popup.evaluate(async () => (globalThis as any).chrome.runtime.sendMessage({ type: 'auto', enabled: false }));
  assert.equal(disarmed.ok, true, JSON.stringify(disarmed));
  assert.equal((await popup.evaluate(async () => (globalThis as any).chrome.runtime.sendMessage({ type: 'status' }))).autoTarget, null);
  await pairExtension(''); // Discovery also works with the one-shot Connect button.
  const extStatus = await call(client, 'studio_extension_status');
  assert.equal(extStatus.connected, true);
  await call(client, 'studio_start', { name: 'site', url, endpoint: 'extension' });
  const snapshot = await call(client, 'studio_inspect');
  assert.ok(snapshot.controls.some((c: any) => c.selector === '#search'));
  // Test human-like hover & select on a dynamic dropdown, plus fast studio_batch.
  await page.evaluate(() => {
    const sel = document.createElement('select'); sel.id = 'mode-select';
    sel.innerHTML = '<option value="a">Alpha</option><option value="b">Beta</option>';
    document.body.append(sel);
  });
  await call(client, 'studio_hover', { selector: '#mode-select', mode: 'human' });
  await call(client, 'studio_select', { selector: '#mode-select', label: 'Beta' });
  assert.equal(await page.locator('#mode-select').inputValue(), 'b');
  await page.locator('#mode-select').evaluate(el => el.remove());

  const batchResult = await call(client, 'studio_batch', {
    mode: 'fast',
    steps: [
      { type: 'fill', selector: '#search', value: 'fast-batch-query', parameter: 'query' },
      { type: 'click', selector: '#go' },
      { type: 'wait', selector: '#result' }
    ]
  });
  assert.equal(batchResult.executed, 3);
  assert.match(JSON.stringify(await call(client, 'studio_extract', { selector: '#result' })), /fast-batch-query/);

  // Test UI inspection & live JS/CSS UI mod apply/toggle/reload/export/remove.
  const uiLayout = await call(client, 'studio_ui_inspect');
  assert.ok(uiLayout.viewport.width > 0 && uiLayout.theme);
  const appliedMod = await call(client, 'studio_ui_apply', {
    name: 'Test Dark Polish',
    description: 'Dark background and badge',
    css: 'body { background-color: rgb(18, 24, 38) !important; }',
    js: 'const b = document.createElement("div"); b.id = "mcp-ui-badge"; b.dataset.webMcpMod = "badge"; b.textContent = "MODDED"; document.body.append(b); return () => b.remove();'
  });
  assert.equal(appliedMod.saved, true);
  const modShot = await call(client, 'studio_screenshot', { selector: '#search', padding: 20, filename: 'mod-check' });
  assert.ok((await readFile(modShot.path)).length > 500, 'Screenshot PNG should be non-empty');
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(18, 24, 38)');
  assert.equal(await page.locator('#mcp-ui-badge').innerText(), 'MODDED');
  const modsList = await call(client, 'studio_ui_manage', { action: 'list' });
  assert.equal(modsList.length, 1);
  await call(client, 'studio_ui_manage', { action: 'toggle', id: appliedMod.mod.id, enabled: false });
  assert.notEqual(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(18, 24, 38)');
  assert.equal(await page.locator('#mcp-ui-badge').count(), 0);
  await call(client, 'studio_ui_manage', { action: 'toggle', id: appliedMod.mod.id, enabled: true });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(18, 24, 38)' && !!document.querySelector('#mcp-ui-badge'));
  const exportedMods = await call(client, 'studio_ui_manage', { action: 'export' });
  assert.equal(exportedMods.format, 'web-to-mcp-ui-mods-v1');
  assert.equal(exportedMods.mods.length, 1);
  await call(client, 'studio_ui_manage', { action: 'remove', id: appliedMod.mod.id });
  assert.equal(await page.locator('#mcp-ui-badge').count(), 0);
  await page.evaluate(() => {
    const editor = document.createElement('div'); editor.id = 'rich-editor'; editor.contentEditable = 'true';
    editor.setAttribute('aria-label', 'Prompt'); editor.textContent = 'Old content'; document.body.append(editor);
    editor.addEventListener('input', event => editor.dataset.trustedInput = String(event.isTrusted));
  });
  assert.ok((await call(client, 'studio_inspect')).controls.some((c: any) => c.selector === '#rich-editor' && c.editable));
  await call(client, 'studio_fill', { selector: '#rich-editor', value: 'A peaceful mountain lake', parameter: 'prompt' });
  assert.equal(await page.locator('#rich-editor').innerText(), 'A peaceful mountain lake');
  assert.equal(await page.locator('#rich-editor').getAttribute('data-trusted-input'), 'true');
  await page.locator('#rich-editor').evaluate(el => el.remove());
  await call(client, 'studio_workflow_begin');
  await call(client, 'studio_fill', { selector: '#search', value: 'first-agent-query', parameter: 'query' });
  await call(client, 'studio_click', { selector: '#go' });
  await call(client, 'studio_scroll', { pixels: 700 });
  await call(client, 'studio_wait', { selector: '#result' });
  assert.match(JSON.stringify(await call(client, 'studio_extract', { selector: '#result' })), /first-agent-query/);
  assert.ok((await call(client, 'studio_network')).some((e: any) => e.path === '/api/search'));
  assert.ok((await call(client, 'studio_api_preview')).paths['/api/search']);
  assert.ok((await call(client, 'studio_runtime')).scripts.length > 0);
  await call(client, 'studio_workflow_save', { name: 'search', description: 'Search the fixture and return matching items.', resultSelector: '#result' });
  const result = await call(client, 'studio_finish');
  assert.equal(result.artifacts, join(root, 'artifacts', '127.0.0.1', 'site'));
  assert.equal(result.site.domain, '127.0.0.1');
  const actionTrace = await readFile(join(result.artifacts, 'action-trace.json'), 'utf8');
  assert.ok(!actionTrace.includes('first-agent-query'), 'Action trace must not include typed values');
  assert.ok(JSON.parse(actionTrace).actions.some((a: any) => a.step.type === 'fill' && a.outcome === 'completed'));
  const firstAction = JSON.parse(actionTrace).actions[0];
  assert.ok(JSON.parse(await readFile(join(result.artifacts, firstAction.beforeSnapshot), 'utf8')).url);
  assert.ok(JSON.parse(await readFile(join(result.artifacts, firstAction.afterSnapshot), 'utf8')).url);
  const guide = await call(client, 'studio_site_guide', { url });
  assert.equal(guide.skillName, result.site.skillName);
  const route = await call(client, 'studio_site_route', { url, task: 'unreviewed-task' });
  assert.equal(route.mode, 'browser');
  assert.match(route.selectedSkill, /-browse\/SKILL.md$/);
  assert.match(await readFile(join(root, guide.skill), 'utf8'), /web-to-mcp:managed/);
  assert.ok(!page.isClosed());
  assert.equal(await page.evaluate(() => localStorage.getItem('auth-proof')), 'existing-session');
  assert.ok(!(await readFile(join(result.output, 'workflows.json'), 'utf8')).includes('first-agent-query'), 'Recorded input values must not enter generated workflows');
  const [port] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n');
  await call(client, 'studio_start', { name: 'cdp_site', url, endpoint: 'http://127.0.0.1:' + port });
  await call(client, 'studio_fill', { selector: '#search', value: 'direct-studio', parameter: 'query' });
  await call(client, 'studio_click', { selector: '#go' });
  assert.match(JSON.stringify(await call(client, 'studio_extract', { selector: '#result' })), /direct-studio/);
  assert.ok((await call(client, 'studio_api_preview')).paths['/api/search']);
  await call(client, 'studio_close');
  assert.ok(JSON.parse(await readFile(join(root, 'artifacts/127.0.0.1/cdp_site/traffic.har'), 'utf8')).log.entries.length);
  assert.ok(!page.isClosed());
  await run(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', join(result.output, 'tsconfig.json')]);
  generated = new Client({ name: 'generated-workflow-test', version: '1' });
  await generated.connect(new StdioClientTransport({ command: process.execPath, args: [join(result.output, 'dist/index.js')], env: { MCP_BROWSER_CDP: 'http://127.0.0.1:' + port } }));
  assert.match(JSON.stringify(await call(generated, 'browser_search', { query: 'replayed-over-cdp' })), /replayed-over-cdp/);
  // Wait for the previous extension connection to observe Studio shutdown.
  await popup.waitForFunction(async () => !(await (globalThis as any).chrome.runtime.sendMessage({ type: 'status' })).bridgeConnected);
  const nextPair = await call(generated, 'browser_connect_extension');
  await pairExtension(nextPair.pairingUrl);
  assert.match(JSON.stringify(await call(generated, 'browser_search', { query: 'replayed-over-extension' })), /replayed-over-extension/);
  assert.ok(!page.isClosed());
  await popup.reload(); await popup.setViewportSize({ width: 410, height: 640 });
  await popup.screenshot({ path: join(root, 'connected-extension.png') });
  await popup.locator('#tab-mods').click();
  await popup.screenshot({ path: join(root, 'ui-mods-tab.png') });
  console.log('PASS: real MCP tools over extension and CDP → inspect/fill/click/scroll/extract/network/API preview/runtime → generated MCP → parameterized replay over CDP and extension. Browser session preserved; unauthorized bridge requests rejected.');
  console.log('Artifacts: ' + root);
} finally {
  await generated?.close(); await client.close(); await context.close();
  fixture.closeAllConnections(); await new Promise<void>(done => fixture.close(() => done()));
}
