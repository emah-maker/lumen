// Link hints (features/link-hints.js), in the real app, hidden (LUMEN_TEST_BACKGROUND=1), on a local fixture page.
//   - Ctrl+Shift+. (Cmd+Shift+. on a Mac) shows a label on every visible clickable and none on hidden or covered ones
//   - typing a label clicks that link; Shift on the last letter opens it in a background tab; a button is clicked; a field is focused
//   - Esc, a stray key and a page change put the labels away (the page keeps no host element)
//   - F starts them only with the setting on, and never while typing in a field
// Keys arrive the way a user's do (webContents.sendInputEvent). The platform is pinned for the chord's modifier.
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const MAC = process.platform === 'darwin';
const PAGE = `<!doctype html><title>Hints</title><style>body{font:16px sans-serif;padding-left:120px} a,button,input{display:block;margin:14px}#cover{position:fixed;left:0;top:0;width:100%;height:60px;background:#fff;z-index:5}</style>
<div id="cover"></div><div style="height:70px"></div>
<a id="l1" href="/page/1">One</a><a id="l2" href="/page/2">Two</a><a id="l3" href="/page/3">Three</a>
<a id="hidden" href="/page/9" style="display:none">Hidden</a>
<button id="b" onclick="window.__n=(window.__n||0)+1">Press</button><input id="in">
<a id="covered" href="/page/8" style="position:absolute;left:10px;top:10px">Covered</a>`;

(async () => {
  let failures = 0;
  const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, ms = 5000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(100); } return v; };

  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(req.url.startsWith('/page/') ? '<!doctype html><title>P</title><p>a page</p>' : PAGE); }); // (the request is never echoed into the page)
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-hints-'));
  const app = await electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile } });
  const ui = await app.firstWindow();
  await ui.waitForSelector('.tab');
  await ui.evaluate(() => window.assistant.setAutoGroup(false));

  const go = async (url) => { await app.evaluate(({ ipcMain }, t) => ipcMain.emit('nav:go', {}, t), url); await sleep(1500); };
  const tabJs = (code) => app.evaluate((_e, c) => global.__agent.browser.activeTab().webContents.executeJavaScript(c), code);
  const url = () => tabJs('location.href');
  const press = (keyCode, modifiers = []) => app.evaluate(async (_e, [k, m]) => {
    const wc = global.__agent.browser.activeTab().webContents;
    wc.focus();
    wc.sendInputEvent({ type: 'keyDown', keyCode: k, modifiers: m });
    if (k.length === 1 && /[a-z]/.test(k) && !m.length) wc.sendInputEvent({ type: 'char', keyCode: k, modifiers: m }); // (what types the letter into a field)
    wc.sendInputEvent({ type: 'keyUp', keyCode: k, modifiers: m });
    await new Promise((r) => setTimeout(r, 120));
  }, [keyCode, modifiers]);
  const chord = () => press('.', MAC ? ['meta', 'shift'] : ['control', 'shift']);
  const active = () => app.evaluate(() => global.__linkHints.active(global.__agent.browser.activeTab().webContents));
  const labels = () => app.evaluate(() => global.__linkHints.labelsOf(global.__agent.browser.activeTab().webContents));
  const typeLabel = async (label, shiftLast = false) => { for (let i = 0; i < label.length; i++) await press(label[i], shiftLast && i === label.length - 1 ? ['shift'] : []); };
  const hostGone = () => app.evaluate(async () => { const wc = global.__agent.browser.activeTab().webContents; return wc.executeJavaScriptInIsolatedWorld(1091, [{ code: 'window.__lumenHints === null || window.__lumenHints === undefined || !window.__lumenHints.host' }]); });
  const tabCount = () => app.evaluate(() => global.__agent.browser.listTabs().length);

  await go(`${base}/`);
  await chord();
  check('the chord shows hints', await waitFor(active), 'not active');
  const ls = await labels();
  check('a label on the 3 links, the button and the field (not the hidden or the covered link)', ls.length === 5, JSON.stringify(ls));
  check('labels are unique and none starts another', new Set(ls).size === ls.length && ls.every((a, i) => ls.every((b, j) => i === j || !b.startsWith(a))));
  // No label covers the first line of its own element, none sits on another label (the links have room on their left)
  const geo = await app.evaluate(() => global.__agent.browser.activeTab().webContents.executeJavaScriptInIsolatedWorld(1091, [{ code: `(() => { const s = window.__lumenHints; const hit = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const nodes = s.nodes.map((n) => n.getBoundingClientRect());
    const covers = s.items.map((f, i) => hit(nodes[i], { left: f.fr.l, top: f.fr.t, right: f.fr.l + f.fr.w, bottom: f.fr.t + f.fr.h }));
    const overlap = nodes.some((a, i) => nodes.some((b, j) => i < j && hit(a, b)));
    return { covers, overlap, modes: s.pos.map((p) => p.mode) }; })()` }]));
  check('no label covers the first line of its element', geo.covers.every((c) => !c), JSON.stringify(geo));
  check('no label sits on another', geo.overlap === false, JSON.stringify(geo));
  check('the three links and the button have their label on the left', geo.modes.slice(0, 4).every((m) => m === 'left'), JSON.stringify(geo.modes));
  await sleep(300);
  await press('Escape');
  check('Esc puts them away', !(await active()) && (await waitFor(hostGone)), '');

  await chord(); await waitFor(active);
  await press('z');
  check('a letter on no label changes nothing', await active());
  await press('Backspace');
  check('Backspace with nothing typed cancels', !(await active()));

  // click a link by its label (the second link in page order)
  await chord(); await waitFor(active);
  const l = await labels();
  await typeLabel(l[1]);
  check('typing the second link\'s label opens it', await waitFor(async () => (await url()).endsWith('/page/2')), await url());
  check('the hints are gone after the click', !(await active()));

  // Shift: a background tab
  await go(`${base}/`);
  const n0 = await tabCount();
  const front = await app.evaluate(() => global.__agent.browser.activeTab().id);
  await chord(); await waitFor(active);
  const l2 = await labels();
  await typeLabel(l2[2], true);
  check('Shift on the last letter opens a new tab', await waitFor(async () => (await tabCount()) === n0 + 1), `${n0} -> ${await tabCount()}`);
  check('it opens in the background (same tab still in front, same page)', (await app.evaluate(() => global.__agent.browser.activeTab().id)) === front && (await url()).startsWith(base + '/') && !(await url()).includes('/page/'), await url());
  // (a background tab has no address until its page starts loading: wait for it rather than read it once)
  const tabUrls = () => app.evaluate(() => global.__agent.browser.listTabs().map((t) => t.url));
  const third = await waitFor(async () => (await tabUrls()).some((u) => u.endsWith('/page/3')));
  check('the new tab is the third link', third, JSON.stringify(await tabUrls()));

  // button and field
  await chord(); await waitFor(active);
  const l3 = await labels();
  await typeLabel(l3[3]);
  check('a button is clicked', await waitFor(async () => (await tabJs('window.__n || 0')) === 1), await tabJs('window.__n || 0'));
  await chord(); await waitFor(active);
  const l4 = await labels();
  await typeLabel(l4[4]);
  check('a field gets the focus', await waitFor(async () => (await tabJs('document.activeElement && document.activeElement.id')) === 'in'), await tabJs('document.activeElement && document.activeElement.id'));

  // cancelled by a navigation and a stray key that scrolls
  await tabJs('document.activeElement.blur()');
  await chord(); await waitFor(active);
  await go(`${base}/`);
  check('a page change puts them away', !(await active()));
  await chord(); await waitFor(active);
  await press('Space');
  check('Space (scrolling) cancels', !(await active()));

  // F: off by default, on with the setting, never in a field
  await go(`${base}/`);
  await tabJs('document.body.focus()');
  await press('f');
  await sleep(600);
  check('F does nothing with the setting off', !(await active()));
  await app.evaluate(() => global.__settings.backend.set('linkHintsKey', true));
  await press('f');
  check('F shows hints with the setting on', await waitFor(active, 3000), 'not active');
  await press('Escape');
  await tabJs('document.getElementById("in").focus()');
  await press('f');
  await sleep(600);
  check('F typed in a field is typing: no hints, the letter is in the field', !(await active()) && (await tabJs('document.getElementById("in").value')) === 'f', await tabJs('document.getElementById("in").value'));

  await app.close();
  server.close();
  if (failures) { console.log(`${failures} failed`); process.exit(1); }
  console.log('all passed');
})().catch((e) => { console.error(e); process.exit(1); });
