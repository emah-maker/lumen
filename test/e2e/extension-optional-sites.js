// An extension asks for sites it declared as optional (chrome.permissions.request({ origins }), what Teleparty does before a party starts),
// the person allows, and the extension can then use them. The extension library used to answer "granted" while Electron kept the extension
// out of the site, so the next chrome.scripting.executeScript failed with "Cannot access contents of the page". Covers: the injection
// fails before, a request for a site it never declared is refused, an allowed request is saved and the extension loads again with the site
// among its host permissions (executeScript works, permissions.contains says so, permissions.onAdded reached its worker), the grant survives
// a reload, and removing the extension forgets it. Nothing is asked in a test run (LUMEN_TEST_EXT_GRANT=deny would refuse).
// Run alone: LUMEN_TEST_BACKGROUND=1 CLAUDE_BROWSER_TEST=1 node test/e2e/extension-optional-sites.js (a throwaway profile; no window shows)
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { buildCrx } = require('../fixtures/extensions/build-crx');

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, ms = 10000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn().catch(() => null); if (v) return v; await sleep(150); } return v; };

  const { id: extId, crx } = buildCrx(path.join(__dirname, '..', 'fixtures', 'extensions', 'optional-sites-ext'));
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/crx')) { res.setHeader('Content-Type', 'application/x-chrome-extension'); res.end(crx); return; }
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><title>Party page</title><body><video></video></body>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-optsites-'));
  const missing = path.join(profile, 'missing.exe');
  const app = await electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, LUMEN_TEST_WEBSTORE_ORIGIN: origin, LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing } });
  const ui = await app.firstWindow();
  const errors = [];
  ui.on('pageerror', (e) => errors.push(e.message));
  // Runs `expr` in a tab of the extension's own page (opened on demand; the page is what the extension's popup would be).
  const inExt = (expr) => app.evaluate(async (_e, { id, expr }) => {
    const wc = global.__agent.browser.openTab(`chrome-extension://${id}/page.html`).webContents;
    if (wc.isLoading()) await new Promise((r) => wc.once('did-finish-load', r));
    const out = await wc.executeJavaScript(expr);
    return out;
  }, { id: extId, expr });
  try {
    await ui.waitForSelector('.tab');
    const installed = await app.evaluate(async (_e, id) => { try { const ext = await global.__installExtension(id); return { ok: true, id: ext.id }; } catch (err) { return { ok: false, error: err.message }; } }, extId);
    check('install the fixture from the stand-in download', installed.ok && installed.id === extId, JSON.stringify(installed));
    await app.evaluate((_e, url) => global.__agent.execute('navigate', { url }), `${origin}/`);
    await sleep(1200);

    // chrome.tabs ids are the ones the library hands out, so ask the extension for the page's tab
    const tabIdScript = `chrome.tabs.query({}).then((t) => (t.find((x) => (x.url || '').startsWith(${JSON.stringify(origin)})) || {}).id)`;
    const tabId = await waitFor(async () => inExt(tabIdScript));
    check('the extension sees the page as a tab', Number.isInteger(tabId), String(tabId));

    const before = await inExt(`inject(${tabId})`);
    check('before it is allowed, the extension cannot run a script on the site', before.ok === false && /Cannot access contents/.test(before.error), JSON.stringify(before));
    const never = await inExt(`window.ask(['https://never-declared.example/*', 'bad'])`);
    check('a request for something that is no site is refused', never === false, String(never));

    const asked = await inExt(`window.ask(['*://*/*'])`);
    check('an allowed request answers true', asked === true, String(asked));
    const grantsFile = path.join(profile, 'extension-grants.json');
    check('the allowed site is saved for the extension', await waitFor(async () => JSON.parse(fs.readFileSync(grantsFile, 'utf8'))[extId]?.[0] === '*://*/*'), fs.existsSync(grantsFile) ? fs.readFileSync(grantsFile, 'utf8') : 'no file');

    // the extension is loaded again with the site among its host permissions
    const loaded = await waitFor(() => app.evaluate(({ session }, id) => (session.defaultSession.extensions.getExtension(id)?.manifest.host_permissions || []).includes('*://*/*'), extId), 12000);
    check('it loads again with the site among its host permissions', loaded === true, String(loaded));
    const tabId2 = await waitFor(async () => inExt(tabIdScript));
    const after = await waitFor(async () => { const r = await inExt(`inject(${tabId2})`); return r.ok ? r : null; }, 8000);
    check('after it is allowed, the extension can run a script on the site', after?.ok === true && after.title === 'Party page', JSON.stringify(after));
    check('permissions.contains says so', (await inExt(`window.has(['*://*/*'])`)) === true, '');
    const added = await waitFor(() => inExt(`chrome.storage.local.get('added').then((v) => v.added || null)`), 10000);
    check('permissions.onAdded reached the extension\'s restarted worker', Boolean(added) && JSON.stringify(added.origins) === '["*://*/*"]', JSON.stringify(added));

    // still allowed after another load (the manifest is rebuilt from the saved grant each time)
    await app.evaluate(async ({ session }, id) => { const s = session.defaultSession; const dir = s.extensions.getExtension(id).path; s.extensions.removeExtension(id); await s.extensions.loadExtension(dir); }, extId);
    const hasAfterReload = await app.evaluate(({ session }, id) => (session.defaultSession.extensions.getExtension(id)?.manifest.host_permissions || []).includes('*://*/*'), extId);
    check('the grant is still there after the extension loads again', hasAfterReload === true, String(hasAfterReload));

    // removed: the grant is forgotten
    await app.evaluate((_e, id) => global.__uninstallExtension(id), extId);
    check('removing the extension forgets what it was allowed', await waitFor(async () => !(extId in JSON.parse(fs.readFileSync(grantsFile, 'utf8')))), fs.readFileSync(grantsFile, 'utf8'));
    check('no UI errors', errors.length === 0, errors.join('; '));
  } finally {
    await app.close().catch(() => {});
    server.close();
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 }); } catch {}
  }
  console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
