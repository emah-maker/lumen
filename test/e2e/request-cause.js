// get_network says why a request ended without an answer (ai/page-debug.js endCause), in the app, hidden (LUMEN_TEST_BACKGROUND=1), against a
// local stand-in for a web app with a long startup call (Muse, 2026-12-14: its agent's startup call "aborted" four times and the AI could not
// tell who canceled it). A page with a held-open streamed POST, an event stream and a framed panel with its own held call:
//   - none of Lumen's own steps cancel them: the AI watching and reading the page, the sidebar opening and closing (its snapshot hides the page)
//   - the page aborting its own call: "canceled by the page itself ... Lumen did not block it"
//   - the AI's navigate to the address the tab is already on (it reloads) mid-startup: "cut off when the page reloaded (the AI's own ...)"
//   - a script the ad blocker swaps for a stand-in (Chromium ends it as ERR_ABORTED too): the blocker and its filter are named
//   - a sendBeacon report: Lumen's tracking-ping setting is named
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const path = require('path'); const fs = require('fs'); const os = require('os'); const http = require('http');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HOLD = 6000; // how long the server holds the startup calls open
const APP = `<!doctype html><title>Startup app</title><body><h1 id=s>starting</h1><iframe id=f src="http://panel.test:PORT/panel"></iframe><script>
async function startup(tag, signal) {
  try { const r = await fetch('/startup?' + tag, { method: 'POST', body: '{}', signal }); const rd = r.body.getReader(); for (;;) { const { done, value } = await rd.read(); if (done) break; document.getElementById('s').textContent = new TextDecoder().decode(value).trim(); } } catch (e) { document.title = 'failed ' + e.name; }
}
startup('first');
new EventSource('/events');
window.abortOwn = () => { const c = new AbortController(); fetch('/slow?own-abort', { method: 'POST', body: '{}', signal: c.signal }).catch(() => {}); setTimeout(() => c.abort(), 800); };
window.abortMidAnswer = () => { const c = new AbortController(); startup('mid-abort', c.signal); setTimeout(() => c.abort(), 800); };
window.standIn = () => { const s = document.createElement('script'); s.src = '/_vercel/speed-insights/script.js'; document.head.appendChild(s); };
window.beacon = () => navigator.sendBeacon('/beacon', 'x');
</script></body>`;
const PANEL = `<!doctype html><body><p id=p>panel</p><script>fetch('/panel-startup').then((r) => r.text()).then(() => { document.getElementById('p').textContent = 'panel ready'; }).catch(() => {});</script></body>`;

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 1500)}`}`); };
  const closedEarly = []; // held calls the browser closed before the server answered
  const hold = (req, res, first) => {
    if (first) res.write(first);
    let ended = false;
    const tm = setTimeout(() => { ended = true; res.end('ready\n'); }, HOLD);
    req.on('close', () => { if (!ended) { clearTimeout(tm); closedEarly.push(req.url); } });
  };
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/app')) { res.setHeader('Content-Type', 'text/html'); return res.end(APP.replace('PORT', server.address().port)); }
    if (req.url.startsWith('/panel-startup')) return hold(req, res);
    if (req.url.startsWith('/panel')) { res.setHeader('Content-Type', 'text/html'); return res.end(PANEL); }
    if (req.url.startsWith('/slow')) return hold(req, res); // (no answer at all until HOLD: an abort ends it before its headers)
    if (req.url.startsWith('/startup')) { res.writeHead(200, { 'Content-Type': 'application/x-ndjson' }); return hold(req, res, 'warming up\n'); }
    if (req.url.startsWith('/events')) { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write('data: hi\n\n'); return; }
    if (req.url.startsWith('/_vercel/')) { res.setHeader('Content-Type', 'text/javascript'); return res.end('window.realScript = true;'); }
    res.statusCode = 204; res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const appUrl = `http://app.test:${port}/app`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-request-cause-'));
  const missing = path.join(profile, 'no-such-cli.exe');
  const app = await electron.launch({
    args: [path.join(__dirname, '..', '..'), '--host-resolver-rules=MAP *.test 127.0.0.1'],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing },
  });
  try {
    const ui = await app.firstWindow();
    await ui.waitForSelector('.tab');
    const started = Date.now();
    while (!(await app.evaluate(() => global.__adblock.ready())) && Date.now() - started < 60000) await sleep(500);
    check('the ad blocker is ready', await app.evaluate(() => global.__adblock.ready()), 'not ready after 60 s');
    const [tabId, contentsId] = await app.evaluate(() => { const t = global.__windows.list()[0].tabs[0]; return [t.id, t.contentsId]; });
    const tool = (name, args = {}) => app.evaluate(async (_e, [n, a]) => { const r = await global.__agent.execute(n, a); const blocks = Array.isArray(r) ? r : r?.content || [r]; return typeof r === 'string' ? r : blocks.filter((b) => b?.type === 'text').map((b) => b.text).join('\n'); }, [name, { tab_id: tabId, ...args }]);
    const js = (code) => app.evaluate(({ webContents }, [id, c]) => webContents.fromId(id).executeJavaScript(c), [contentsId, code]);
    const lines = async () => (await tool('get_network', { include_query: true })).split('\n').filter((l) => /^(GET|POST) /.test(l));

    await tool('get_network'); // (the AI's capture starts with its first look)
    await tool('navigate', { url: appUrl });
    await tool('read_page');
    await ui.click('#toggle-sidebar'); await sleep(1200); await ui.click('#toggle-sidebar');
    await sleep(HOLD + 800);
    check('Lumen\'s own steps (the AI reading, the sidebar\'s snapshot) leave a held startup call, its stream and a framed panel\'s call alone', closedEarly.length === 0 && /ready/.test(await js("document.getElementById('s').textContent")), JSON.stringify(closedEarly));

    await js('window.abortOwn(); window.abortMidAnswer()');
    await sleep(1500);
    const own = (await lines()).find((l) => /slow\?own-abort/.test(l)) || '';
    check('the page\'s own abort: "canceled by the page itself", and Lumen says it did not block it', /ERR_ABORTED .*\[canceled by the page itself .*Lumen did not block it\]/.test(own), own);
    const mid = (await lines()).find((l) => /startup\?mid-abort/.test(l)) || '';
    check('an abort in the middle of a streamed answer (ERR_FAILED): not blamed on Lumen either', /\[(failed or canceled mid-answer .*|canceled by the page itself .*)Lumen did not block it\]/.test(mid), mid);

    await tool('navigate', { url: appUrl }); // a fresh load, so a startup call is in flight
    await sleep(1500);
    const said = await tool('navigate', { url: appUrl }); // the same address: Lumen reloads the tab
    await sleep(500);
    const after = await lines();
    const cut = after.filter((l) => /\/startup\?first|\/panel-startup|\/events/.test(l) && /ERR/.test(l));
    check('the AI\'s navigate to the same address says it reloaded', /reloaded/i.test(said), said.slice(0, 200));
    check('...and the calls it cut off say so in get_network', cut.length >= 2 && cut.every((l) => /\[cut off when the page reloaded \(the AI's own navigate\/reload\)\]/.test(l)), cut.join('\n') || after.join('\n'));

    await sleep(HOLD + 500);
    await js('window.standIn()');
    await js('window.beacon()');
    await sleep(1500);
    const net = await lines();
    const stand = net.find((l) => /speed-insights\/script\.js/.test(l)) || '';
    check('a script swapped for a stand-in names the blocker and its filter (it ends as ERR_ABORTED, like a page abort)', /\[blocked by Lumen's ad blocker \(filter [^)]*speed-insights[^)]*\); the page got an empty stand-in instead\]/.test(stand), stand || net.join('\n'));
    const ping = net.find((l) => /\/beacon/.test(l)) || '';
    check('a sendBeacon report names the tracking-ping setting', /ERR_BLOCKED_BY_CLIENT .*\[blocked by Lumen: a tracking ping \(Settings > Privacy and security > Block tracking pings\)\]/.test(ping), ping || net.join('\n'));
  } finally {
    await app.close().catch(() => {});
    server.close();
  }
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
