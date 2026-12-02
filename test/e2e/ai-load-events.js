// The browser tells the AI when something loads, and acts the moment the page is ready (hidden windows, a throwaway profile,
// local fixtures with fixed server delays, no network, no key). Each step is timed; the summary at the end is the
// "time per action / total" table in the PR. It checks:
//  - a click that starts a fetch (a "Load more" button, a SPA route that pushState's then fetches) returns once that fetch is
//    answered and the page drew it: the result already carries the new text, so no wait_for is needed;
//  - a click on a target=_blank link returns with the new tab loaded ("loaded" with its title), ready to read;
//  - a load that outlasts the action (a slow page a click started) is pushed to the AI: the next tool result ends with
//    "Loaded: tab N …", once, and wait_for {loaded:true} returns the moment it finishes (no fixed polling);
//  - wait_for text returns within ~100 ms of the text appearing, and wait ends early when the tab finishes loading;
//  - a download still arrives in the click's own result.
// Run alone: node test/e2e/ai-load-events.js (LUMEN_TEST_BACKGROUND=1 keeps the windows hidden). LUMEN_BENCH_ONLY=1 prints the
// timings without failing (to measure an older build).
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

const BENCH_ONLY = process.env.LUMEN_BENCH_ONLY === '1';

const PAGE = (title, body) => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
const filler = '<p>' + 'Plenty of ordinary text so the page counts as readable early. '.repeat(6) + '</p>';
const HOME = PAGE('Home', `<h1>Home</h1>${filler}
<a id="next" href="/next">Next page</a>
<a id="pop" href="/popup" target="_blank">Open report</a>
<a id="slowlink" href="/slow?ms=2500">Slow page</a>
<a id="dl" href="/file.csv?ms=500" download="data.csv">Download data</a>
<button id="more">Load more</button>
<button id="route">Go to settings</button>
<button id="later">Load later</button>
<div id="list"></div>
<script>
document.getElementById('more').onclick = async () => {
  document.getElementById('list').setAttribute('aria-busy', 'true');
  const r = await fetch('/api?ms=900'); const j = await r.json();
  document.getElementById('list').removeAttribute('aria-busy');
  document.getElementById('list').innerHTML = j.items.map((t) => '<p>' + t + '</p>').join('');
};
document.getElementById('route').onclick = async () => {
  history.pushState({}, '', '/settings');
  document.querySelector('h1').textContent = 'Loading';
  const r = await fetch('/api?ms=700&kind=settings'); const j = await r.json();
  document.querySelector('h1').textContent = j.title; document.title = j.title;
};
document.getElementById('later').onclick = () => { setTimeout(() => { location.href = '/slow?ms=1500&t=late'; }, 1200); };
</script>`);

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok && !BENCH_ONLY) failures++; console.log(`${ok ? 'PASS' : BENCH_ONLY ? 'INFO' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const ms = Number(u.searchParams.get('ms') || 0);
    const later = (fn) => setTimeout(fn, ms);
    if (u.pathname === '/api') {
      return later(() => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(u.searchParams.get('kind') === 'settings' ? { title: 'Settings page ready' } : { items: ['Loaded item one', 'Loaded item two'] })); });
    }
    if (u.pathname === '/file.csv') {
      res.writeHead(200, { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="data.csv"' });
      res.write('a,b\n');
      return later(() => res.end('1,2\n'));
    }
    res.setHeader('Content-Type', 'text/html');
    if (u.pathname === '/slow') {
      res.write(`<!doctype html><html><head><title>Slow page</title></head><body><h1>Slow page start</h1>`);
      return later(() => res.end(`${filler}<p>Slow page done</p></body></html>`));
    }
    if (u.pathname === '/popup') return setTimeout(() => res.end(PAGE('Report', `<h1>Quarterly report</h1>${filler}`)), 400);
    if (u.pathname === '/next') return res.end(PAGE('Search', `<h1>Search</h1>${filler}<form action="/done"><label>Query <input id="q" name="q"></label><button>Go</button></form>`));
    if (u.pathname === '/done') return setTimeout(() => res.end(PAGE('Results', `<h1>Results for ${u.searchParams.get('q')}</h1>${filler}`)), 300);
    if (u.pathname === '/settings') return res.end(PAGE('Settings page ready', '<h1>Settings page ready</h1>'));
    res.end(HOME);
  }).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'aile-profile-'));
  const dlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aile-files-'));
  const missing = path.join(profile, 'no-such-cli');
  const app = await electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_TEST_BACKGROUND: '1', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing },
    colorScheme: null,
  });
  const times = []; // [task, step, ms]
  let task = '';
  try {
    const ui = await app.firstWindow();
    await ui.waitForSelector('.tab');
    await app.evaluate((_e, dir) => global.__patchSettings({ downloadDir: dir }), dlDir);
    const run = async (name, input, label = name) => {
      const t0 = Date.now();
      const out = await app.evaluate(async (_e, [n, i]) => {
        try { const r = await global.__agent.execute(n, i); return typeof r === 'string' ? r : JSON.stringify(r).slice(0, 4000); } catch (err) { return `ERROR: ${err.message}`; }
      }, [name, input]);
      times.push([task, label, Date.now() - t0]);
      return out;
    };
    const inPage = (code) => app.evaluate((_e, c) => global.__agent.browser.activeTab().webContents.executeJavaScript(c), code);
    // Warm-up (the first page load of a fresh profile pays for the renderer process)
    await run('navigate', { url: `${base}/` });

    // ---- 1. form: home -> next page -> type -> submit
    task = 'form';
    await run('navigate', { url: `${base}/` });
    let out = await run('click', { text: 'Next page' });
    check('form: the click lands on the next page', /\/next/.test(out), out);
    out = await run('type_text', { text: 'lumen', press_enter: true }, 'type_text+enter');
    if (!/Results for lumen/.test(out)) { await run('click', { text: 'Query' }, 'click field'); out = await run('type_text', { text: 'lumen', press_enter: true }, 'type_text+enter'); }
    check('form: submit lands on the results page', /done\?q=lumen/.test(out) || /Results for lumen/.test(out), out);

    // ---- 2. "Load more": a fetch of 900 ms after the click
    task = 'load-more';
    await run('navigate', { url: `${base}/` });
    out = await run('click', { text: 'Load more' });
    const moreInResult = /Loaded item one/.test(out);
    check('load more: the click result already carries the fetched text (no wait_for needed)', moreInResult, out);
    if (!moreInResult) await run('wait_for', { text: 'Loaded item one', seconds: 10 });
    check('load more: the items are on the page', /Loaded item one/.test(await inPage('document.body.innerText')));

    // ---- 3. SPA route: pushState, then a 700 ms fetch
    task = 'spa-route';
    await run('navigate', { url: `${base}/` });
    out = await run('click', { text: 'Go to settings' });
    const routeInResult = /Settings page ready/.test(out);
    check('spa route: the click result carries the routed page once its fetch is answered', routeInResult, out);
    if (!routeInResult) await run('wait_for', { text: 'Settings page ready', seconds: 10 });

    // ---- 4. a target=_blank link: the new tab is ready when the click returns
    task = 'popup';
    await run('navigate', { url: `${base}/` });
    out = await run('click', { text: 'Open report' });
    const popReady = /opened a new tab \d+/.test(out) && /loaded/i.test(out) && /Report/.test(out);
    check('popup: the click says the new tab loaded, with its title', popReady, out);
    if (!popReady) await run('wait_for', { text: 'Quarterly report', seconds: 10 });
    out = await run('read_page', { mode: 'compact' });
    check('popup: reading right after finds the report', /Quarterly report/.test(out), out);
    const popTab = await app.evaluate(() => global.__agent.browser.activeTab().id);
    await run('close_tab', { tab_id: popTab });

    // ---- 5. a click that starts a load only later (1.2 s), longer than the click waits: pushed to the AI
    task = 'late-load';
    await run('navigate', { url: `${base}/` });
    out = await run('click', { text: 'Load later' });
    const tab = await app.evaluate(() => global.__agent.browser.activeTab().id);
    out = await run('wait_for', { loaded: true, seconds: 10 }, 'wait_for loaded');
    check('late load: wait_for {loaded:true} reports the load that finished, with tab, title and address', new RegExp(`Loaded: tab ${tab} .*Slow page.*/slow`).test(out), out);
    out = await run('read_page', { mode: 'compact' });
    check('late load: told once (the next result does not repeat it)', !/^Loaded: /m.test(out), out);

    // ---- 6. the load arrives in the next tool result by itself (no wait_for)
    task = 'pushed';
    await run('navigate', { url: `${base}/` });
    await run('click', { text: 'Load later' });
    await new Promise((r) => setTimeout(r, 3200)); // (the model thinking: the load starts at 1.2 s and ends 1.5 s later)
    // (list_tabs answers JSON, which a macro's tabs() parses: it stays JSON, and the load waits for the next text result)
    out = await run('list_tabs', {});
    let parsed = null; try { parsed = JSON.parse(out); } catch { /* not JSON */ }
    check('pushed: a JSON result (list_tabs) stays JSON, with no load line added', Array.isArray(parsed) && !/Loaded: /.test(out), out);
    out = await run('read_page', { mode: 'compact' });
    check('pushed: the next text result carries the load that finished meanwhile', /Loaded: tab \d+ .*Slow page/.test(out), out);

    // ---- 7. reload and a slow navigate
    task = 'reload';
    out = await run('reload', {});
    check('reload: returns with the page reloaded', !/^ERROR/.test(out), out);
    task = 'slow-nav';
    out = await run('navigate', { url: `${base}/slow?ms=1200` });
    check('slow navigate: returns with the page', /slow/.test(out), out);

    // ---- 8. wait_for text latency and wait ending at a load
    task = 'wait_for-text';
    await run('navigate', { url: `${base}/` });
    await inPage("setTimeout(() => { const p = document.createElement('p'); p.textContent = 'Appeared now'; document.body.append(p); window.__appearedAt = performance.now() + performance.timeOrigin; }, 500)");
    const w0 = Date.now();
    out = await run('wait_for', { text: 'Appeared now', seconds: 5 });
    const lag = Date.now() - (await inPage('window.__appearedAt'));
    check('wait_for text: found', /Found/.test(out), out);
    check(`wait_for text: returns within 150 ms of the text appearing (took ${Math.round(lag)} ms after it, ${Date.now() - w0} ms in all)`, lag < 150, lag);
    task = 'wait-at-load';
    await run('navigate', { url: `${base}/` });
    await inPage("location.href = '/slow?ms=1000&t=w'");
    const wl = Date.now();
    out = await run('wait', { seconds: 8 });
    check(`wait: ends when the tab finishes loading (${Date.now() - wl} ms of 8000)`, Date.now() - wl < 4000 && /loaded|finished/i.test(out), out);

    // ---- 9. download in the click's result
    task = 'download';
    await run('navigate', { url: `${base}/` });
    out = await run('click', { text: 'Download data' });
    check('download: the click result carries the file', /Downloaded: data.*\.csv/.test(out), out);
  } finally {
    const byTask = new Map();
    for (const [t, s, ms] of times) { if (!t) continue; if (!byTask.has(t)) byTask.set(t, []); byTask.get(t).push(`${s} ${ms}`); }
    console.log('\nTIMINGS (ms)');
    let total = 0;
    for (const [t, steps] of byTask) {
      const sum = times.filter((x) => x[0] === t).reduce((a, x) => a + x[2], 0);
      total += sum;
      console.log(`  ${t.padEnd(14)} ${String(sum).padStart(6)}   ${steps.join(', ')}`);
    }
    console.log(`  ${'TOTAL'.padEnd(14)} ${String(total).padStart(6)}`);
    await app.close().catch(() => {});
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
  process.exit(failures && !BENCH_ONLY ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
