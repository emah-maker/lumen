// chrome.commands keyboard shortcuts (src/browser/extension-commands.js), with no network. A tiny MV3 fixture (test/fixtures/extensions/
// commands-ext) declares four commands: Alt+Shift+9 ("mark-page", whose onCommand handler tells the page's content script, which marks the
// page, and keeps the last command with the tab's address), Alt+Shift+8 (_execute_action, the popup), and two keys Lumen uses: Ctrl+T and
// Ctrl+Shift+9. Keys are real input events on the tab (webContents.sendInputEvent).
//  - the extension's key reaches onCommand and marks the page; getAll reports the key, and '' for the keys Lumen uses
//  - Lumen's keys win: Ctrl+T opens a tab, Ctrl+Shift+9 is tab 9, and the extension's commands do not fire
//  - a research tab runs no extension command (and the key reaches its page)
//  - _execute_action opens the popup where a click on the extension's toolbar button does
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
  const pressOn = (wcId, keyCode, modifiers) => app.evaluate(({ webContents }, a) => {
    const wc = webContents.fromId(a.wcId);
    wc.focus();
    for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: a.keyCode, modifiers: a.modifiers });
  }, { wcId, keyCode, modifiers });
  const press = (keyCode, modifiers) => app.evaluate(({ webContents }, a) => {
    const wc = global.__agent.browser.activeTab().webContents;
    for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: a.keyCode, modifiers: a.modifiers });
    void webContents;
  }, { keyCode, modifiers });
  try {
    await ui.waitForSelector('.tab');
    // No popup ever shows on screen (its bounds are still set).
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.prototype.showInactive = function () {}; BrowserWindow.prototype.show = function () {}; });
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

    // ---- the extension's own page: getAll (the real key, '' for the two keys Lumen uses) and the last command with its tab's address
    const pageInfo = () => app.evaluate(async ({ session, BrowserWindow }, extId) => {
      const w = new BrowserWindow({ show: false, webPreferences: { session: session.defaultSession } });
      try {
        await w.loadURL(`chrome-extension://${extId}/page.html`);
        for (let i = 0; i < 40 && !w.webContents.getTitle().startsWith('{'); i++) await new Promise((r) => setTimeout(r, 100));
        return JSON.parse(w.webContents.getTitle());
      } catch (err) { return { error: err.message }; } finally { w.destroy(); }
    }, id).catch((e) => ({ error: e.message }));
    const info = await pageInfo();
    const keyOf = (name) => (info.all || []).find((c) => c.name === name)?.shortcut;
    check('chrome.commands.getAll reports the real shortcut', keyOf('mark-page') === 'Alt+Shift+9' && keyOf('_execute_action') === 'Alt+Shift+8', JSON.stringify(info));
    check('...and nothing for the keys Lumen uses (Ctrl+T, Ctrl+Shift+9)', keyOf('steal-new-tab') === '' && keyOf('steal-tab-nine') === '', JSON.stringify(info));
    check('onCommand got the tab\'s address', info.last?.command === 'mark-page' && String(info.last?.url).startsWith(origin), JSON.stringify(info.last));

    // ---- Lumen's keys win: Ctrl+T opens a new tab; Ctrl+Shift+9 is Lumen's last tab; neither reaches the extension
    await app.evaluate(() => global.__agent.browser.activeTab().webContents.executeJavaScript("document.documentElement.removeAttribute('data-lumen-command')"));
    await press('9', ['control', 'shift']);
    await sleep(300);
    const before = await tabCount();
    await press('T', ['control']);
    check('Ctrl+T is still Lumen\'s New tab', Boolean(await waitFor(async () => (await tabCount()) === before + 1)), `tabs ${before} -> ${await tabCount()}`);
    await sleep(800);
    const stolen = await app.evaluate(({ webContents }, wcId) => webContents.fromId(wcId).executeJavaScript("document.documentElement.getAttribute('data-lumen-command')"), pageId);
    check('the extension asking for Ctrl+T or Ctrl+Shift+9 did not get them', stolen === null && (await pageInfo()).last?.command === 'mark-page', String(stolen));

    // ---- a research tab: no extension command runs there, and the key reaches the page
    const research = await app.evaluate(async (_e, u) => {
      const t = global.__agent.browser.openTab(u, { partition: 'lumen-research' });
      for (let i = 0; i < 100 && (t.webContents.isLoading() || !t.webContents.getURL().startsWith('http')); i++) await new Promise((r) => setTimeout(r, 100));
      await t.webContents.executeJavaScript("window.__keys = []; addEventListener('keydown', (e) => window.__keys.push(e.key + (e.altKey ? '+alt' : '')))");
      return t.webContents.id;
    }, `${origin}/research-secret`);
    await pressOn(research, '9', ['alt', 'shift']);
    await sleep(1200);
    const keys = await app.evaluate(({ webContents }, wcId) => webContents.fromId(wcId).executeJavaScript('window.__keys'), research);
    const after = await pageInfo();
    check('a research tab: no command runs (the extension never sees its address)', after.last?.command === 'mark-page' && !JSON.stringify(after.last).includes('research-secret'), JSON.stringify(after.last));
    check('...and the key reaches the research page', Array.isArray(keys) && keys.some((k) => /alt/.test(k)), JSON.stringify(keys));

    // ---- _execute_action: the popup opens where a click on the toolbar button opens it
    await app.evaluate(() => { const b = global.__agent.browser; const t = b.listTabs().find((x) => String(x.url).startsWith('http://127.0.0.1') && !String(x.url).includes('research')); if (t) b.switchTab(t.id); });
    await sleep(500);
    const popupRect = () => app.evaluate(({ BrowserWindow }, extId) => {
      const main = BrowserWindow.getAllWindows().find((w) => w.getContentBounds().width > 800);
      const p = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith(`chrome-extension://${extId}/popup.html`));
      if (!p || p.getBounds().width < 100 || !main) return null;
      const c = main.getContentBounds(); const b = p.getBounds();
      return { x: b.x - c.x, y: b.y - c.y, w: b.width, h: b.height };
    }, id);
    const closePopup = async () => { await app.evaluate(({ BrowserWindow }, extId) => { for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().startsWith(`chrome-extension://${extId}/popup.html`)) w.destroy(); }, id); await sleep(500); };
    await press('8', ['alt', 'shift']);
    const byKey = await waitFor(popupRect, 8000);
    await closePopup();
    await ui.evaluate((extId) => { const list = document.getElementById('extension-actions'); [...list.shadowRoot.querySelectorAll('.action')].find((n) => n.id === extId)?.click(); }, id);
    const byClick = await waitFor(popupRect, 8000);
    check('Alt+Shift+8 (_execute_action) opens the popup', Boolean(byKey), 'no popup');
    check('...where a click on the extension\'s toolbar button opens it', Boolean(byKey && byClick) && ['x', 'y', 'w', 'h'].every((k) => Math.abs(byKey[k] - byClick[k]) <= 4), `key ${JSON.stringify(byKey)} click ${JSON.stringify(byClick)}`);

    check('no page errors in the UI', errors.length === 0, errors.join(' | '));
  } catch (err) {
    check('the suite ran to the end', false, err.stack || err.message);
  } finally {
    await app.close().catch(() => {});
    server.close();
  }
  process.exit(failures ? 1 : 0);
})();
