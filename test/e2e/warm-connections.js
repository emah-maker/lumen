// [warm connections] A link under the pointer gets a connection to its server before any click (features/warm-connections.js).
// In the app, hidden (LUMEN_TEST_BACKGROUND=1): a page on one local port links to two servers on other ports. With "Connect to links
// before you click" off, resting on a link opens no connection; on, it opens one (counted as 'connection' events on a node http
// server) and sends no request (no page body is fetched); a link to the page's own site opens nothing new.
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const path = require('path'); const fs = require('fs'); const os = require('os'); const http = require('http');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await Promise.resolve(fn()).catch(() => null); if (v) return v; await sleep(80); } return v; };

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
  const listen = (handler) => new Promise((resolve) => { const s = http.createServer(handler); const c = { connections: 0, requests: 0, server: s }; s.on('connection', () => { c.connections++; }); s.listen(0, '127.0.0.1', () => { c.port = s.address().port; resolve(c); }); });
  const bumpRequest = (c) => (req, res) => { c.requests++; res.end('x'); };
  const B = await listen(() => {}); B.server.removeAllListeners('request'); B.server.on('request', bumpRequest(B));
  const C = await listen(() => {}); C.server.removeAllListeners('request'); C.server.on('request', bumpRequest(C));
  const page = await listen((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<!doctype html><title>Links</title><body style="margin:0"><a id=b href="http://127.0.0.1:${B.port}/p" style="position:absolute;left:20px;top:20px;width:300px;height:80px;background:#ccc">B</a><a id=c href="http://127.0.0.1:${C.port}/p" style="position:absolute;left:20px;top:140px;width:300px;height:80px;background:#ccc">C</a><a id=same href="/other" style="position:absolute;left:20px;top:260px;width:300px;height:80px;background:#ccc">same</a></body>`);
  });
  const missing = path.join(os.tmpdir(), 'no-such-cli.exe');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-warm-'));
  const app = await electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, LUMEN_TEST_BACKGROUND: '1', ANTHROPIC_API_KEY: '', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing } });
  try {
    const ui = await app.firstWindow();
    await ui.waitForSelector('.tab');
    await app.evaluate(({ webContents }, u) => { const t = global.__windows.list()[0].tabs[0]; webContents.fromId(t.contentsId).loadURL(u); }, `http://127.0.0.1:${page.port}/`);
    await waitFor(() => app.evaluate(({ webContents }) => { const t = global.__windows.list()[0].tabs[0]; return /Links/.test(webContents.fromId(t.contentsId).getTitle()); }));
    const moveTo = (x, y) => app.evaluate(({ webContents }, p) => { const t = global.__windows.list()[0].tabs[0]; const wc = webContents.fromId(t.contentsId); wc.sendInputEvent({ type: 'mouseMove', x: p.x, y: p.y }); }, { x, y });
    const rest = async (x, y, ms = 700) => { await moveTo(500, 600); await sleep(150); await moveTo(x - 5, y - 5); await moveTo(x, y); await sleep(ms); };
    const setOn = (v) => app.evaluate((_e, val) => global.__settings.backend.set('warmConnections', val), v);

    check('the setting ships on', await app.evaluate(() => global.__settings.backend.prefs().warmConnections) === true);

    await setOn(false);
    await rest(100, 180); // link C
    check('off: resting on a link opens no connection', C.connections === 0, C.connections);

    await setOn(true);
    await rest(100, 60); // link B
    check('on: resting on a link opens a connection to its server before any click', await waitFor(() => B.connections >= 1, 4000), B.connections);
    check('...and sends no request (no page is fetched)', B.requests === 0, B.requests);

    await rest(100, 180); // link C, now on
    check('on: the other link is warmed too (so the off result above was the setting, not the pointer)', await waitFor(() => C.connections >= 1, 4000), C.connections);

    const before = page.connections;
    await rest(100, 300); // link to the page's own site
    await sleep(500);
    check('a link to the page\'s own site opens no extra connection', page.connections === before, `${before} -> ${page.connections}`);
  } catch (err) {
    failures++; console.log(`FAIL  threw  -> ${String(err && err.stack || err).slice(0, 600)}`);
  } finally {
    await app.close().catch(() => {});
    for (const x of [B, C, page]) x.server.close();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* temp */ }
  }
  process.exit(failures ? 1 : 0);
})();
