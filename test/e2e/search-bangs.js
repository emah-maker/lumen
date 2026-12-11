// Bangs and search keywords in the address bar (src/browser/bangs.js): typing "!lc lumen" (a keyword pointed at a local server, so
// nothing leaves the machine) and Enter opens that server's search page, at the start or the end of the text, with or without the "!"
// for the user's keyword; the first row of the list reads "Search <site> for “…”"; "!l" offers the bangs it could become; an unknown
// "!foo" and "hello!" are ordinary searches; the use count is saved.
require('../helpers/_tmp-cleanup'); // removes the temp folders this suite makes when it exits, pass or fail
const { _electron: electron } = require('playwright-core');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, ms = 5000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(40); } return v; };

  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(`<title>Found ${esc(decodeURIComponent(req.url))}</title><p>${esc(req.url)}</p>`); }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const port = server.address().port;
  const site = `http://127.0.0.1:${port}`;
  const profile = fs.mkdtempSync(path.join(process.env.CLAUDE_BROWSER_PROFILE ? path.dirname(process.env.CLAUDE_BROWSER_PROFILE) : os.tmpdir(), 'lumen-bangs-'));
  // (the keyword is saved straight into the profile: the Settings row only takes https, a local test server is http)
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ searchKeywords: [{ name: 'Local', keyword: 'lc', url: `${site}/find?q=%s` }] }));
  const app = await electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile } });
  const ui = await app.firstWindow();
  const errors = [];
  ui.on('pageerror', (e) => errors.push(e.message));
  await ui.waitForSelector('.tab');
  await app.evaluate(({ BrowserWindow }) => { [...BrowserWindow.getAllWindows()].sort((a, b) => a.id - b.id)[0].setContentSize(1100, 700); });

  const tabId = await app.evaluate(async (_e, u) => { const t = global.__agent.browser.openTab(u); await new Promise((r) => { t.webContents.once('did-stop-loading', r); setTimeout(r, 5000); }); return t.id; }, `${site}/start`);
  await app.evaluate((_e, id) => global.__agent.browser.switchTab(id), tabId);
  const currentUrl = () => app.evaluate(() => global.__agent.browser.activeTab().webContents.getURL());
  const field = () => ui.evaluate(() => { const a = document.getElementById('address'); const suggest = globalThis.eval('suggest'); return { value: a.value, typed: suggest.typed, items: suggest.items.map((i) => ({ kind: i.kind, title: i.title, detail: i.detail, go: i.go })) }; });
  const typeIn = async (text) => {
    await ui.evaluate(() => document.getElementById('address').focus());
    await ui.keyboard.press('Control+A');
    await ui.keyboard.type(text, { delay: 15 });
  };
  const listFor = (typed) => waitFor(async () => { const f = await field(); return f.typed === typed && f.items.length > 0 && f; });
  const saved = async () => { await app.evaluate(() => global.__settingsFlush()); try { return JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8')); } catch { return {}; } };
  const go = async (text, expect) => {
    await typeIn(text);
    await listFor(text);
    await ui.keyboard.press('Enter');
    return waitFor(async () => (await currentUrl()) === expect, 6000);
  };

  // ---- the first row names the site and the words
  await typeIn('!w lumen');
  const wiki = await listFor('!w lumen');
  check('"!w lumen": the top row reads Search Wikipedia for “lumen”, with the bang as its detail', wiki && wiki.items[0].kind === 'bang' && wiki.items[0].title === 'Search Wikipedia for “lumen”' && wiki.items[0].detail === '!w', JSON.stringify(wiki?.items));
  check('and Enter would go to Wikipedia\'s search for it', wiki && wiki.items[0].go === 'https://en.wikipedia.org/w/index.php?search=lumen', JSON.stringify(wiki?.items[0]));
  await typeIn('cats !yt');
  const yt = await listFor('cats !yt');
  check('"cats !yt" reads the same way for YouTube', yt && yt.items[0].title === 'Search YouTube for “cats”', JSON.stringify(yt?.items));
  await typeIn('!gh');
  const bare = await listFor('!gh');
  check('a bare "!gh" says it opens the site', bare && bare.items[0].title === 'Open GitHub' && bare.items[0].go === 'https://github.com/', JSON.stringify(bare?.items));

  // ---- the bangs "!y" could become
  await typeIn('!l');
  const part = await listFor('!l');
  check('"!l" is searched as typed on the first row, then offers the keyword that starts with l', part && part.items[0].kind === 'search' && part.items.some((i) => i.kind === 'bang' && i.detail === '!lc'), JSON.stringify(part?.items));

  // ---- Enter goes to the user's keyword, in every position
  check('"!lc lumen" + Enter opens the keyword\'s search page', await go('!lc lumen', `${site}/find?q=lumen`), await currentUrl());
  check('"lc two words" works without the "!"', await go('lc two words', `${site}/find?q=two%20words`), await currentUrl());
  check('"cats !lc" works at the end', await go('cats !lc', `${site}/find?q=cats`), await currentUrl());
  check('a bare "!lc" opens the site\'s home page', await go('!lc', `${site}/`), await currentUrl());
  const counts = (await saved()).bangUsage || {};
  check('every use is counted on this computer', counts.lc === 4, JSON.stringify(counts));

  // ---- not a bang: a normal search (the engine's own address; nothing is loaded, only the row is read)
  for (const text of ['!nosuchbang cats', 'hello!', '!!!']) {
    await typeIn(text);
    const f = await listFor(text);
    check(`"${text}" stays a normal search`, f && f.items[0].kind === 'search' && !f.items.some((i) => i.kind === 'bang' && i.title.startsWith('Search ') && i.title.includes(' for ')), JSON.stringify(f?.items));
  }
  await ui.keyboard.press('Escape');

  check('no page errors in the window', errors.length === 0, errors.join(' | '));
  await app.close();
  server.close();
  console.log(failures ? `${failures} FAILED` : 'search-bangs: all passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
