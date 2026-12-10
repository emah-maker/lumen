// [link peek] Shift+click, the link menu's Peek and a link in an AI reply open the page in a card over the tab (features/link-peek.js).
// In the app, hidden (LUMEN_TEST_BACKGROUND=1), on a local page with links:
//   - nothing of Link Peek is loaded at start-up; the setting ships on
//   - Shift+click peeks (no new tab), the card sits inside the page area above the tab views, and Esc closes it
//   - right-click → Peek peeks; a link in the sidebar (window.browser.peekLink) peeks with no new tab
//   - "Open in tab" moves the same page into the tab list (same webContents, what was typed is still there: nothing reloaded)
//   - "Open in split view" opens it beside the tab; "Ask AI about it" opens it in front with the sidebar and a question ready
//   - switching tabs closes a peek; with the setting off Shift+click and sidebar links open tabs as before
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const path = require('path'); const fs = require('fs'); const os = require('os'); const http = require('http');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await Promise.resolve(fn()).catch(() => null); if (v) return v; await sleep(80); } return v; };

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
  const loads = {};
  const server = http.createServer((req, res) => {
    loads[req.url] = (loads[req.url] || 0) + 1;
    res.setHeader('Content-Type', 'text/html');
    const target = { '/target-a': 'Target A', '/target-b': 'Target B' }[req.url.split('?')[0]]; // a fixed title: the request path is never echoed into the page
    if (target) return res.end(`<!doctype html><title>${target}</title><body><input id=box><p>The peeked page.</p></body>`);
    res.end('<!doctype html><title>Links</title><body style="margin:0"><a id=a href="/target-a" style="position:absolute;left:20px;top:20px;width:300px;height:60px;background:#ccc">A</a><a id=b href="/target-b" style="position:absolute;left:20px;top:120px;width:300px;height:60px;background:#ccc">B</a></body>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const missing = path.join(os.tmpdir(), 'no-such-cli.exe');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-peek-'));
  const app = await electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, LUMEN_TEST_BACKGROUND: '1', ANTHROPIC_API_KEY: '', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing } });
  try {
    const ui = await app.firstWindow();
    await ui.waitForSelector('.tab');
    const tabCount = () => app.evaluate(() => global.__windows.list()[0].tabs.length);
    const state = () => app.evaluate(() => global.__peek.state());
    const front = () => app.evaluate(() => global.__peek.front());
    const loadFront = async () => {
      await app.evaluate(({ webContents }, u) => { webContents.fromId(global.__peek.front().contentsId).loadURL(u).catch(() => {}); }, `${base}/`);
      await waitFor(() => app.evaluate(({ webContents }) => webContents.fromId(global.__peek.front().contentsId).getTitle() === 'Links'));
    };
    // A click on link #a or #b, as the page sees it (sendInputEvent does not reach a page in a hidden window): with Shift, Chromium asks for
    // a new window, as for a person's Shift+click.
    const clickLink = (id, shift = true) => app.evaluate(({ webContents }, p) => webContents.fromId(global.__peek.front().contentsId)
      .executeJavaScript(`document.getElementById('${p.id}').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: ${p.shift} })); 1`, true), { id, shift }); // (true: a user gesture, as a real click is, or the popup blocker refuses it)
    // The page's right-click on a link (the context-menu event Electron sends; as test/e2e/basics.js does).
    const menuOn = (href) => app.evaluate(({ webContents }, url) => {
      const wc = webContents.fromId(global.__peek.front().contentsId);
      wc.emit('context-menu', { preventDefault() {} }, { x: 60, y: 150, selectionText: '', isEditable: false, mediaType: 'none', srcURL: '', linkURL: url, linkText: 'B', mediaFlags: {}, editFlags: {}, dictionarySuggestions: [], misspelledWord: '', frame: null });
    }, href);

    check('Link Peek is not loaded at start-up', await app.evaluate(() => global.__peek.loaded()) === false);
    check('the setting ships on', await app.evaluate(() => global.__settings.backend.prefs().linkPeek) === true);
    await loadFront();
    const tabs0 = await tabCount();

    // ---- Shift+click
    await clickLink('a');
    const s1 = await waitFor(async () => { const s = await state(); return s && /target-a/.test(s.url) ? s : null; });
    check('Shift+click opens a peek of the link', Boolean(s1), JSON.stringify(s1));
    check('...and no new tab', await tabCount() === tabs0, await tabCount());
    if (s1) {
      const inside = s1.bounds.x >= s1.area.x && s1.bounds.y >= s1.area.y && s1.bounds.x + s1.bounds.width <= s1.area.x + s1.area.width && s1.bounds.y + s1.bounds.height <= s1.area.y + s1.area.height;
      check('the card is inside the page area and about 80% of its width', inside && s1.card.width / s1.area.width > 0.7 && s1.card.width / s1.area.width < 0.92, JSON.stringify(s1));
      await waitFor(async () => JSON.stringify((await state())?.bounds) === JSON.stringify(s1.card), 2000);
      check('...the open animation ends on the card', JSON.stringify((await state())?.bounds) === JSON.stringify(s1.card), JSON.stringify(await state()));
      check('...in the tab\'s own session (the main one here)', s1.partition === null, s1.partition);
    }
    const order = await app.evaluate(() => global.__peek.order());
    const lastTab = order.lastIndexOf('tab');
    check('the frame and the page are above every tab view, frame first', order.indexOf('frame') > lastTab && order.indexOf('page') === order.indexOf('frame') + 1, order.join(','));
    const frameOk = await waitFor(() => app.evaluate(({ webContents }) => { const f = global.__peek.frame(); return f && !f.isLoading() && f.executeJavaScript("document.body.classList.contains('on') && document.getElementById('host').textContent"); }), 4000);
    const refused = await app.evaluate(() => global.__ipcGate.refused.filter((r) => /link-peek|^peek:/.test(`${r.from} ${r.channel}`) || (r.channel === 'pages:strings' && !r.from)));
    check('the frame\'s calls are all allowed by the IPC gate', refused.length === 0, JSON.stringify(refused));
    check('the frame shows the bar with the page\'s site', typeof frameOk === 'string' && frameOk.startsWith('127.0.0.1'), frameOk);

    // ---- Esc closes it
    await app.evaluate(({ webContents }, id) => { const wc = webContents.fromId(id); wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' }); }, s1?.webContentsId);
    check('Esc closes the peek', await waitFor(async () => (await state()) === null, 3000) === true);
    check('...the peeked page is gone', await app.evaluate(({ webContents }, id) => !webContents.fromId(id) || webContents.fromId(id).isDestroyed(), s1?.webContentsId));

    // ---- right-click → Peek
    await app.evaluate(() => { global.__captureContextMenu = (items) => { global.__lastMenu = items; }; });
    await menuOn(`${base}/target-b`);
    const labels = await waitFor(() => app.evaluate(() => global.__lastMenu && global.__lastMenu.map((i) => i.label)), 3000);
    check('the link menu has Peek right after Open link in new tab', Array.isArray(labels) && labels.indexOf('Peek') === labels.indexOf('Open link in new tab') + 1, JSON.stringify(labels));
    await app.evaluate(() => global.__lastMenu.find((i) => i.label === 'Peek').click());
    const s2 = await waitFor(async () => { const s = await state(); return s && /target-b/.test(s.url) ? s : null; });
    check('Peek in the link menu opens a peek', Boolean(s2));

    // ---- Open in tab: the same page, nothing reloaded
    await waitFor(() => app.evaluate(({ webContents }, id) => !webContents.fromId(id).isLoading(), s2?.webContentsId), 4000);
    await app.evaluate(({ webContents }, id) => webContents.fromId(id).executeJavaScript("document.getElementById('box').value = 'typed in the peek'"), s2?.webContentsId);
    const loadsBefore = loads['/target-b'];
    await app.evaluate(() => global.__peek.act('tab'));
    const f1 = await waitFor(async () => { const f = await front(); return f && /target-b/.test(f.url) ? f : null; });
    check('Open in tab: the peeked page is the tab in front', Boolean(f1));
    check('...the same webContents (moved, not reopened)', f1?.contentsId === s2?.webContentsId, `${f1?.contentsId} vs ${s2?.webContentsId}`);
    check('...what was typed is still there and the page was not loaded again', await app.evaluate(({ webContents }, id) => webContents.fromId(id).executeJavaScript("document.getElementById('box').value"), f1?.contentsId) === 'typed in the peek' && loads['/target-b'] === loadsBefore, loads['/target-b']);
    check('...one more tab, and the peek is closed', await tabCount() === tabs0 + 1 && (await state()) === null);

    // ---- a sidebar link (an AI reply's): a peek over the tab in front, no new tab
    const tabs1 = await tabCount();
    await ui.evaluate((u) => window.browser.peekLink(u, { x: 900, y: 300 }), `${base}/target-a?from=chat`);
    const s3 = await waitFor(async () => { const s = await state(); return s && /from=chat/.test(s.url) ? s : null; });
    check('a link in an AI reply opens a peek', Boolean(s3));
    check('...and no new tab', await tabCount() === tabs1);

    // ---- switching tabs closes it
    const other = await app.evaluate(() => global.__windows.list()[0].tabs.find((x) => x.id !== global.__peek.front().id).id);
    await ui.evaluate((id) => window.browser.switchTab(id, true), other);
    check('switching tabs closes the peek', await waitFor(async () => (await state()) === null, 3000) === true);

    // ---- Open in split view
    await loadFront();
    await clickLink('a');
    const s4 = await waitFor(async () => { const s = await state(); return s && /target-a/.test(s.url) ? s : null; });
    const source = (await front())?.id;
    await app.evaluate(() => global.__peek.act('split'));
    const f2 = await waitFor(async () => { const f = await front(); return f && f.split && /target-a/.test(f.url) ? f : null; });
    check('Open in split view: the page is beside the tab it was opened over', Boolean(f2) && f2.contentsId === s4?.webContentsId && f2.id !== source, JSON.stringify(f2));
    await app.evaluate(() => global.__split.close());

    // ---- Ask AI about it
    await loadFront();
    await clickLink('b');
    await waitFor(async () => { const s = await state(); return s && /target-b/.test(s.url); });
    await app.evaluate(() => global.__peek.act('ask'));
    const asked = await waitFor(() => ui.evaluate(() => { const p = document.getElementById('prompt'); const side = document.getElementById('sidebar'); return p && side && side.offsetWidth > 0 && p.value ? p.value : null; }), 5000);
    check('Ask AI about it: the sidebar opens with a question ready', asked === 'What is this page about?', asked);
    check('...on the page, now the tab in front', /target-b/.test((await front())?.url || ''));
    await ui.evaluate(() => { const p = document.getElementById('prompt'); p.value = ''; p.dispatchEvent(new Event('input', { bubbles: true })); });

    // ---- off: tabs as before
    await app.evaluate(() => global.__settings.backend.set('linkPeek', false));
    await loadFront();
    const tabs2 = await tabCount();
    await clickLink('a');
    // (as before Link Peek: a tab, or a window when Chromium made the page with window.opener kept: popupWindow in main.js)
    const opened = await waitFor(async () => (await tabCount()) === tabs2 + 1 || app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => /target-a/.test(w.webContents.getURL()))), 4000);
    check('off: Shift+click opens the page outside a peek, as before (a tab, or a window when the page keeps its opener)', opened === true, await tabCount());
    check('...and no peek', (await state()) === null);
    const tabs3 = await tabCount();
    await ui.evaluate((u) => window.browser.peekLink(u, null), `${base}/target-a?off=1`);
    check('off: a link in an AI reply opens a tab', await waitFor(async () => (await tabCount()) === tabs3 + 1, 4000) === true);
  } catch (err) {
    failures++; console.log(`FAIL  threw  -> ${String(err && err.stack || err).slice(0, 600)}`);
  } finally {
    await app.close().catch(() => {});
    server.close();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* temp */ }
  }
  process.exit(failures ? 1 : 0);
})();
