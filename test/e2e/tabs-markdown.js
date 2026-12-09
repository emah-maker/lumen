// Copy tabs as Markdown, in a real window (hidden: LUMEN_TEST_BACKGROUND=1; local pages only): "Copy as Markdown" on a tab's menu,
// "Copy group as Markdown" on a group's menu, and the command bar's "Copy this window's tabs" / "Copy all windows' tabs". The clipboard is
// replaced by a recorder so the machine's own clipboard is left alone. The text itself is checked in test/units/tabs-markdown-units.js.
require('../helpers/_tmp-cleanup'); // removes the temp folders this suite makes when it exits, pass or fail
const { _electron: electron } = require('playwright-core');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

const TITLES = { '/alpha': 'Alpha [one] (x)', '/beta': 'Beta Notes', '/gamma': 'Gamma' };

(async () => {
  let failures = 0;
  const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, ms = 6000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn().catch(() => false); if (v) return v; await sleep(100); } return v; };

  const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(`<!doctype html><title>${TITLES[req.url] || req.url}</title><p>${req.url}</p>`); }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-tabsmd-'));
  const app = await electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile } });
  const ui = await app.firstWindow();
  const errors = [];
  ui.on('pageerror', (e) => errors.push(e.message));
  await ui.waitForSelector('.tab');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 860));
  await ui.evaluate(() => window.assistant.setAutoGroup(false));
  await app.evaluate(({ clipboard }) => { global.__copied = null; clipboard.writeText = (text) => { global.__copied = text; }; });

  const open = (url) => app.evaluate(async (_e, url) => {
    const t = global.__agent.browser.openTab(url, { background: true });
    await new Promise((r) => { t.webContents.once('did-stop-loading', r); setTimeout(r, 5000); });
    return t.id;
  }, url);
  const copied = () => app.evaluate(() => global.__copied);
  const reset = () => app.evaluate(() => { global.__copied = null; });
  const note = () => ui.evaluate(() => [...document.querySelectorAll('.organize-note')].map((e) => e.textContent).join('|'));
  const tabMenu = (id, label) => app.evaluate((_e, a) => global.__tabMenu(a.id, a.label), { id, label });
  const groupMenu = (id, label) => app.evaluate((_e, a) => global.__groupMenu(a.id, a.label), { id, label });
  const pressK = () => app.evaluate(async ({ BrowserWindow }) => {
    const wc = BrowserWindow.fromId(global.__windows.list()[0].windowId).webContents;
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'K', modifiers: ['control'] });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'K', modifiers: ['control'] });
    await new Promise((r) => setTimeout(r, 400));
  });
  const runBar = async (query) => {
    await pressK();
    await waitFor(() => ui.evaluate(() => { const p = document.getElementById('cmdbar'); return Boolean(p && !p.hidden); }));
    await ui.fill('#cmdbar-input', query);
    await sleep(200);
    await ui.click('.cmdbar-item[data-group="action"]');
    return waitFor(copied, 4000);
  };

  const a = await open(`${base}/alpha`);
  const b = await open(`${base}/beta`);
  const c = await open(`${base}/gamma`);
  const group = await app.evaluate((_e, ids) => global.__agent.execute('group_tabs', { name: 'Pair [x]', tab_ids: ids }), [a, c]);
  const groupId = await waitFor(() => app.evaluate(() => global.__tabGroups.state().find((g) => g.name === 'Pair [x]')?.id));
  check('two of the three tabs are grouped', Boolean(groupId), JSON.stringify(group));

  const order = (await app.evaluate(() => global.__tabsArray())).map((t) => t.id);
  const pos = (id) => order.indexOf(id);
  const first = pos(a) < pos(c) ? [a, c] : [c, a];
  const line = (id) => ({ [a]: `- [Alpha \\[one\\] (x\\)](${base}/alpha)`, [b]: `- [Beta Notes](${base}/beta)`, [c]: `- [Gamma](${base}/gamma)` })[id];
  const grouped = `### Pair \\[x\\]\n${first.map(line).join('\n')}`;

  // The tab's own menu: one tab, then the same on a grouped tab (a flat line, no heading)
  await tabMenu(b, 'Copy as Markdown');
  check('tab menu: Copy as Markdown copies the one tab', (await copied()) === `${line(b)}\n`, await copied());
  check('toast: "Copied 1 tab"', Boolean(await waitFor(async () => /Copied 1 tab/.test(await note()))), await note());
  await reset();
  await tabMenu(a, 'Copy as Markdown');
  check('tab menu: a grouped tab is copied as a plain line', (await copied()) === `${line(a)}\n`, await copied());
  check('tab menu: Copy as Markdown is in the menu', (await app.evaluate((_e, id) => global.__tabMenu(id), b)).some((i) => i.label === 'Copy as Markdown' && i.enabled), '');

  // The group chip's menu
  await reset();
  check('group menu: lists Copy group as Markdown', (await groupMenu(groupId)).includes('Copy group as Markdown'), '');
  await groupMenu(groupId, 'Copy group as Markdown');
  check('group menu: the group under its heading, nothing else', (await copied()) === `${grouped}\n`, await copied());
  check('toast: "Copied 2 tabs"', Boolean(await waitFor(async () => /Copied 2 tabs/.test(await note()))), await note());

  // The command bar
  await reset();
  const want = `${line(b)}\n\n${grouped}\n`;
  check('command bar: Copy this window\'s tabs as Markdown (loose tab first, then the group)', (await runBar('copy this window')) === want, await copied());
  await reset();
  check('command bar: Copy all windows\' tabs as Markdown (a Window 1 heading)', (await runBar('copy all windows')) === `## Window 1\n\n${want}`, await copied());

  check('no errors in the browser UI', errors.length === 0, errors.join(' | '));
  await app.close();
  server.close();
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
