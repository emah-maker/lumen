// Esc on an empty new tab closes it, driven with real key events (PR #1238).
// Closes only the new tab in front, never the window's last tab, never with text typed or focus in a field, never when Esc was for
// something else on the page (Edit layout, the Add widget picker, a tile menu), and never from the address bar. A background new tab
// asking main directly is refused, and a web page has no bridge. Offline; a throwaway profile; LUMEN_TEST_BACKGROUND keeps it off-screen.
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

let failures = 0;
const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const server = http.createServer((q, r) => { r.setHeader('Content-Type', 'text/html'); r.end('<!doctype html><title>Page</title><p>page</p>'); }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-ntesc-'));
  const app = await electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, LUMEN_TEST_BACKGROUND: '1' } });
  const ev = (fn, arg) => app.evaluate(fn, arg);
  const page = (js) => ev((_e, js) => global.__agent.browser.activeTab().webContents.executeJavaScript(js), js);
  const key = (k, modifiers = []) => ev((_e, { k, modifiers }) => { const wc = global.__agent.browser.activeTab().webContents; wc.sendInputEvent({ type: 'keyDown', keyCode: k, modifiers }); wc.sendInputEvent({ type: 'keyUp', keyCode: k, modifiers }); }, { k, modifiers });
  const clickBlank = () => ev(() => { const wc = global.__agent.browser.activeTab().webContents; wc.focus(); for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, x: 60, y: 500, button: 'left', clickCount: 1 }); });
  const count = () => ev(() => global.__tabsArray().length);
  const front = () => ev(() => global.__agent.browser.activeTab()?.webContents.getURL() || '');
  const esc = async () => { await key('Escape'); await sleep(900); };
  const openNew = async () => { await ev(() => new Promise((res) => { const t = global.__agent.browser.openTab(); t.webContents.once('did-finish-load', res); setTimeout(res, 4000); })); await sleep(800); await clickBlank(); };
  try {
    const ui = await app.firstWindow();
    await ui.waitForSelector('.tab');
    await ui.evaluate(() => window.assistant.setAutoGroup(false));
    await sleep(1500);
    await clickBlank(); await esc();
    check('Esc on the window\'s only tab keeps it', (await count()) === 1, await count());
    await ev((_e, u) => global.__agent.browser.activeTab().webContents.loadURL(u), base + '/one'); await sleep(1200);
    await openNew();
    check('setup: a new tab in front of a web page', (await count()) === 2 && (await front()).includes('newtab.html'), await front());
    await ui.focus('#address'); await ui.keyboard.press('Escape'); await sleep(900);
    check('Esc in the address bar keeps the new tab', (await count()) === 2, await count());
    await clickBlank();
    await page(`document.getElementById('q').focus()`);
    for (const ch of 'abc') await ev((_e, ch) => { const wc = global.__agent.browser.activeTab().webContents; for (const type of ['keyDown', 'char', 'keyUp']) wc.sendInputEvent({ type, keyCode: ch }); }, ch);
    await esc();
    check('Esc with text typed in the box keeps the tab', (await count()) === 2, await count());
    await page(`document.getElementById('q').blur()`); await esc();
    check('Esc with focus on the page but text in the box keeps the tab', (await count()) === 2, await count());
    await page(`document.getElementById('q').value = ''; document.getElementById('q').focus()`); await esc();
    check('Esc in the empty box keeps the tab', (await count()) === 2, await count());
    await page(`document.getElementById('q').blur()`);
    await key('Escape', ['shift']); await sleep(700);
    check('Shift+Esc keeps the tab', (await count()) === 2, await count());
    await page(`document.querySelector('.w-edit-btn').click(); document.activeElement && document.activeElement.blur()`); await sleep(500);
    await esc();
    check('Esc in Edit layout (focus on the page) only leaves Edit layout', (await count()) === 2 && (await page(`document.body.classList.contains('w-editing')`)) === false, await count());
    if ((await count()) < 2) await openNew();
    await page(`document.querySelector('.w-tb-add').click()`); await sleep(700); await esc();
    check('Esc with the Add widget picker open only closes the picker', (await count()) === 2 && !(await page(`Boolean(document.querySelector('.w-picker'))`)), await count());
    if ((await count()) < 2) await openNew();
    await page(`(() => { const c = document.querySelector('.cell'); const r = c.getBoundingClientRect(); c.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10 })); })()`); await sleep(300);
    await esc();
    check('Esc with a tile menu open only closes the menu', (await count()) === 2 && !(await page(`Boolean(document.querySelector('.tile-menu'))`)), await count());
    if ((await count()) < 2) await openNew();
    const bg = await ev(async () => { const t = global.__agent.browser.openTab(undefined, { background: true }); await new Promise((r) => { t.webContents.once('did-finish-load', r); setTimeout(r, 4000); }); const n = global.__tabsArray().length; const res = await t.webContents.executeJavaScript('window.lumenNewtab.closeEmpty()'); await new Promise((r) => setTimeout(r, 600)); const after = global.__tabsArray().length; global.__closeTabInteractive(t.id); return { res, n, after }; });
    check('a background new tab asking main is refused and nothing closes', bg.res === false && bg.after === bg.n, JSON.stringify(bg));
    await sleep(800);
    const web = await ev(async ({ webContents }) => webContents.getAllWebContents().find((x) => x.getURL().endsWith('/one'))?.executeJavaScript('typeof window.lumenNewtab'));
    check('a web page has no lumenNewtab bridge', web === 'undefined', web);
    await clickBlank(); await esc();
    check('Esc on an empty new tab (focus on the page) closes it and shows the other tab', (await count()) === 1 && (await front()).endsWith('/one'), `${await count()} ${await front()}`);
    await esc();
    check('Esc on a web page keeps it', (await count()) === 1, await count());
  } catch (e) { failures++; console.log('FAIL  crashed: ' + e.stack); }
  finally { await app.close().catch(() => {}); server.close(); }
  console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
  process.exit(failures ? 1 : 0);
})();
