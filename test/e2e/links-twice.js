// Hidden run: another app asks for the same sign-in page twice, as two launches (the Claude desktop app's single sign-on does).
// Lumen shows it in one tab. The page is served from this computer.
require('../helpers/_tmp-cleanup'); // removes the temp folders this suite makes when it exits, pass or fail
const { _electron: electron } = require('playwright-core');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 15000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(100); } return v; };

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-links-'));
  const missing = path.join(profile, 'no-such-cli');
  const server = http.createServer((_q, res) => { res.setHeader('content-type', 'text/html'); res.end('<title>Sign in to your account</title><p>Sign in'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
  const app = await electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, LUMEN_TEST_BACKGROUND: '1', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing } });
  try {
    const ui = await app.firstWindow();
    await ui.waitForSelector('.tab');
    const launch = (url) => app.evaluate((_e, u) => global.__taskbar.secondInstance(['Lumen.exe', u]), url);
    const pages = () => app.evaluate(({ webContents }, b) => webContents.getAllWebContents().filter((w) => !w.isDestroyed() && w.getURL().startsWith(b)).map((w) => w.getURL()), base);
    const strip = () => ui.evaluate(() => document.querySelectorAll('.tab').length);
    const sso = (state) => `${base}/sso/authorize?org=1&state=${state.repeat(32)}`;
    const before = await strip();

    await launch(sso('a'));
    await sleep(1000); // (the gap seen in the Claude app's log)
    await launch(sso('a'));
    await waitFor(async () => (await pages()).length > 0);
    await sleep(500);
    check('the same page asked for twice is one tab', (await pages()).length === 1 && await strip() === before + 1, JSON.stringify([await pages(), before, await strip()]));

    await launch(sso('b'));
    check('a new one-time value loads in that tab', Boolean(await waitFor(async () => { const p = await pages(); return p.length === 1 && p[0] === sso('b'); })), JSON.stringify(await pages()));
    check('and adds no tab', await strip() === before + 1, await strip());

    await launch(`${base}/other`);
    check('another page opens in its own tab', Boolean(await waitFor(async () => (await pages()).length === 2 && await strip() === before + 2)), JSON.stringify(await pages()));
    await launch(sso('b'));
    check('asked for again, the first tab comes to the front', Boolean(await waitFor(() => ui.evaluate(() => /Sign in/.test(document.querySelector('.tab.active')?.textContent || '')))) && (await pages()).length === 2, JSON.stringify(await pages()));

    await sleep(5500);
    await launch(sso('b'));
    check('the same link later opens a new tab', Boolean(await waitFor(async () => (await pages()).length === 3)), JSON.stringify(await pages()));
  } finally {
    await app.close().catch(() => {});
    server.close();
  }
  console.log(failures ? `${failures} FAILED` : 'ALL PASS');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
