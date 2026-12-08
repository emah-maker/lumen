// chrome.commands keyboard shortcuts (src/browser/extension-commands.js), with no network. A tiny MV3 fixture (test/fixtures/extensions/
// commands-ext) declares two commands: Alt+Shift+9 ("mark-page"), whose onCommand handler tells the page's content script, which marks the
// page; and Ctrl+T ("steal-new-tab"), Lumen's own New tab key. Keys are real input events on the tab (webContents.sendInputEvent).
//  - the extension's key reaches onCommand and marks the page; getAll in the extension's page reports the key
//  - Lumen's key wins: Ctrl+T opens a tab and the extension's command does not fire
// Run alone: LUMEN_TEST_BACKGROUND=1 CLAUDE_BROWSER_TEST=1 node test/e2e/extension-commands.js (a throwaway profile; no window shows)
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn().catch(() => null); if (v) return v; await sleep(100); } return v; };

  const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>Commands test page</title><body><p>hello</p></body>'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;

  // The fixture is copied first: loading an extension writes into its folder.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-ext-commands-'));
  const dir = path.join(tmp, 'commands-ext');
  fs.cpSync(path.join(__dirname, '..', 'fixtures', 'extensions', 'commands-ext'), dir, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-ext-commands-profile-'));
  const app = await electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile } });
  const ui = await app.firstWindow();
  const errors = [];
  ui.on('pageerror', (e) => errors.push(e.message));
  const tabCount = () => ui.locator('.tab').count();
  const pageAttr = () => app.evaluate(() => global.__agent.browser.activeTab().webContents.executeJavaScript("document.documentElement.getAttribute('data-lumen-command')"));
  const press = (keyCode, modifiers) => app.evaluate((_e, { keyCode, modifiers }) => {
    const wc = global.__agent.browser.activeTab().webContents;
    for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode, modifiers });
  }, { keyCode, modifiers });
  try {
    await ui.waitForSelector('.tab');
    const id = await app.evaluate(async ({ session }, folder) => {
      const ext = await session.defaultSession.extensions.loadExtension(folder);
      session.defaultSession.serviceWorkers.startWorkerForScope(`chrome-extension://${ext.id}/`).catch(() => {});
      return ext.id;
    }, dir);
    check('the fixture extension loads', typeof id === 'string' && id.length > 10, id);
    await app.evaluate((_e, url) => global.__agent.execute('navigate', { url }), `${origin}/`);
    await waitFor(() => app.evaluate(() => global.__agent.browser.activeTab().webContents.getURL()).then((u) => u.startsWith('http://127.0.0.1')), 10000);

    const pageId = await app.evaluate(() => global.__agent.browser.activeTab().webContents.id);
    // ---- the extension's own key (repeated until its worker has registered its listener: it starts a moment after the load)
    const fired = await waitFor(async () => { await press('9', ['alt', 'shift']); await sleep(400); return (await pageAttr()) === 'mark-page'; }, 20000);
    check('Alt+Shift+9 fires the extension\'s onCommand (the page is marked "mark-page")', Boolean(fired), await pageAttr().catch((e) => e.message));

    // ---- chrome.commands.getAll sees the key (from the extension's own page)
    const all = await app.evaluate(async ({ session, BrowserWindow }, extId) => {
      const w = new BrowserWindow({ show: false, webPreferences: { session: session.defaultSession } });
      try {
        await w.loadURL(`chrome-extension://${extId}/page.html`);
        for (let i = 0; i < 40 && !w.webContents.getTitle().startsWith('['); i++) await new Promise((r) => setTimeout(r, 100));
        return JSON.parse(w.webContents.getTitle());
      } catch (err) { return { error: err.message }; } finally { w.destroy(); }
    }, id).catch((e) => ({ error: e.message }));
    check('chrome.commands.getAll reports the real shortcut', Array.isArray(all) && all.some((c) => c.name === 'mark-page' && c.shortcut === 'Alt+Shift+9'), JSON.stringify(all));

    // ---- Lumen's key wins: Ctrl+T opens a new tab, the extension's "steal-new-tab" never fires
    await app.evaluate(() => global.__agent.browser.activeTab().webContents.executeJavaScript("document.documentElement.removeAttribute('data-lumen-command')"));
    const before = await tabCount();
    await press('T', ['control']);
    check('Ctrl+T is still Lumen\'s New tab', Boolean(await waitFor(async () => (await tabCount()) === before + 1)), `tabs ${before} -> ${await tabCount()}`);
    await sleep(800);
    const stolen = await app.evaluate(({ webContents }, wcId) => webContents.fromId(wcId).executeJavaScript("document.documentElement.getAttribute('data-lumen-command')"), pageId);
    check('the extension asking for Ctrl+T did not get it', stolen !== 'steal-new-tab', 'onCommand "steal-new-tab" fired');

    check('no page errors in the UI', errors.length === 0, errors.join(' | '));
  } catch (err) {
    check('the suite ran to the end', false, err.stack || err.message);
  } finally {
    await app.close().catch(() => {});
    server.close();
  }
  process.exit(failures ? 1 : 0);
})();
