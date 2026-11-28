// A page's video going full screen (its fullscreen button, YouTube's `f`) fills the screen quickly, and leaving puts everything back.
// Timed from the page's requestFullscreen() call to the first frame drawn with the player filling the screen (the page's own clock:
// fullscreenchange, the resize to the screen size, then two animation frames). Main's side is recorded too (when Electron says
// enter-html-full-screen, every setBounds on the tab's view), so a slow run says where the time went.
//   - entering: median of the runs under ENTER_BUDGET_MS, the slowest under ENTER_WORST_MS; every other run with one of Lumen's own captures of the
//     page in flight (the page-size check's 2x2 corner read, a thumbnail): a visible capturer made Chromium go full screen within the tab at the
//     capture's size, the video drawn 2x2 px until the capture let go (features/tab-capture.js capturePage);
//   - leaving (document.exitFullscreen and Esc): the window and the tab's view go back to their old bounds, the strip shows again;
//   - a maximized window stays maximized after a round trip;
//   - a split pair: the side going full screen fills the window, and the pair is side by side again after.
// Hidden window (LUMEN_TEST_BACKGROUND=1), a temporary profile.
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ENTER_BUDGET_MS = 250; // Chrome on this machine: ~100-150 ms for the same page
const ENTER_WORST_MS = 400;
const RUNS = 6;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 800)}`}`); };
const waitFor = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await Promise.resolve(fn()).catch(() => null); if (v) return v; await sleep(40); } return v; };

// A video page: a player box with a fullscreen button, and a script that times going full screen.
const PAGE = (name) => `<!doctype html><title>Player ${name}</title><body style="margin:0;font:15px Arial">
<h1>PLAYER-${name}</h1>
<div id="player" style="width:640px;height:360px;background:#111;position:relative"><video id="v" muted style="width:100%;height:100%;background:#000"></video>
<button id="fs" style="position:absolute;right:8px;bottom:8px">Full screen</button></div>
<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:10px">${Array.from({ length: 40 }, (_, i) => `<div style="height:90px;background:hsl(${i * 9},60%,70%)"></div>`).join('')}</div>
<script>
  const player = document.getElementById('player');
  document.getElementById('fs').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : player.requestFullscreen());
  // Resolves with the times (ms from the request) once a frame has been drawn with the player filling the screen.
  window.__timeEnter = () => new Promise((resolve) => {
    const t0 = performance.now();
    const at = () => Math.round(performance.now() - t0);
    const marks = { resizes: [] };
    const filled = () => document.fullscreenElement === player && innerWidth === screen.width && innerHeight === screen.height
      && Math.round(player.getBoundingClientRect().width) === innerWidth;
    let done = false;
    const finish = () => { if (done) return; done = true; requestAnimationFrame(() => requestAnimationFrame(() => { marks.drawn = at(); marks.epoch0 = performance.timeOrigin + t0; resolve(marks); })); };
    const look = () => { if (!done && filled()) { marks.filled = at(); finish(); } };
    document.addEventListener('fullscreenchange', () => { marks.change = at(); look(); }, { once: true });
    addEventListener('resize', function onResize() { marks.resizes.push([at(), innerWidth, innerHeight]); look(); if (done) removeEventListener('resize', onResize); });
    player.requestFullscreen().then(() => { marks.promise = at(); look(); }, (e) => resolve({ error: String(e) }));
    setTimeout(() => { if (!done) resolve({ ...marks, timeout: true, epoch0: performance.timeOrigin + t0, inner: [innerWidth, innerHeight], screen: [screen.width, screen.height] }); }, 4000);
  });
</script></body>`;

(async () => {
  const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(PAGE((req.url || '/').slice(1) || 'home')); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-fullscreen-speed-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ sidebarNewChat: false, performanceMode: 'off' }));
  const app = await electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, LUMEN_TEST_BACKGROUND: '1', ANTHROPIC_API_KEY: 'sk-ant-test' } });
  const errors = [];
  try {
    const ui = await app.firstWindow();
    ui.on('pageerror', (e) => errors.push(e.message));
    await ui.waitForSelector('.tab');
    await ui.evaluate(() => window.assistant.setAutoGroup?.(false));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 800));
    const open = (u) => app.evaluate(async (_e, url) => { const t = global.__agent.browser.openTab(url); await new Promise((r) => t.webContents.once('did-finish-load', r)); return global.__windows.list()[0].activeId; }, u);
    const pageEval = (code) => app.evaluate((_e, c) => global.__agent.browser.activeTab().webContents.executeJavaScript(c, true), code);
    // The window, its content size, and the visible tab views' bounds (by contents id).
    const shape = () => app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((w) => /renderer[/\\]index\.html/.test(w.webContents.getURL()));
      const views = win.contentView.children.filter((v) => v.getVisible() && v.webContents && v.webContents !== win.webContents && /^http:/.test(v.webContents.getURL()));
      return { full: win.isFullScreen(), max: win.isMaximized(), bounds: win.getBounds(), content: win.getContentSize(), views: views.map((v) => ({ id: v.webContents.id, ...v.getBounds() })) };
    });
    const uiFull = () => ui.evaluate(() => document.body.classList.contains('window-fullscreen'));
    // Main side: when Electron said enter-html-full-screen and each setBounds on the active tab's view (epoch ms).
    const watchMain = () => app.evaluate(({ BrowserWindow }) => {
      const wc = global.__agent.browser.activeTab().webContents;
      const win = BrowserWindow.getAllWindows().find((w) => /renderer[/\\]index\.html/.test(w.webContents.getURL()));
      const view = win.contentView.children.find((v) => v.webContents === wc);
      const log = global.__fsLog = [];
      if (!view.__fsWrapped) {
        view.__fsWrapped = true;
        const setBounds = view.setBounds.bind(view);
        view.setBounds = (b) => { global.__fsLog?.push(['setBounds', Date.now(), `${b.x},${b.y},${b.width}x${b.height}`]); return setBounds(b); };
        wc.on('enter-html-full-screen', () => global.__fsLog?.push(['enter-html', Date.now()]));
        win.on('enter-full-screen', () => global.__fsLog?.push(['enter-full-screen', Date.now()]));
        win.on('resize', () => global.__fsLog?.push(['resize', Date.now(), win.getContentSize().join('x')]));
      }
      return log.length;
    });
    const mainLog = (epoch0) => app.evaluate((_e, t0) => (global.__fsLog || []).map(([what, at, more]) => `${what}@${Math.round(at - t0)}${more ? `(${more})` : ''}`).join(' '), epoch0);
    const leave = async (how) => {
      if (how === 'esc') await app.evaluate(() => { const wc = global.__agent.browser.activeTab().webContents; wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' }); });
      else await pageEval('document.exitFullscreen()');
      return waitFor(async () => { const s = await shape(); return !s.full && (await pageEval('!document.fullscreenElement')) && s; }, 6000);
    };

    await open(`${base}/one`);
    await sleep(800);
    const before = await shape();
    check('the page shows below the strip before', before.views.length === 1 && before.views[0].y > 0 && !before.full, JSON.stringify(before));

    // Entering, timed, RUNS times (leaving each time by the page or Esc in turn).
    const times = [];
    for (let i = 0; i < RUNS; i++) {
      await watchMain();
      // Odd runs: Lumen's own capture of the page's corner (what the page-size check reads) is in flight when the page asks.
      const capturing = i % 2 === 1 && await app.evaluate(() => {
        const wc = global.__agent.browser.activeTab().webContents;
        global.__tabCapture.captureTab(wc, { x: 0, y: 0, width: 2, height: 2 }).catch(() => {});
        return wc.isBeingCaptured();
      });
      const m = await pageEval('window.__timeEnter()');
      const s = await shape();
      const detail = `${JSON.stringify(m)} main: ${await mainLog(m.epoch0)} shape: ${JSON.stringify(s)}`;
      if (m.error || m.timeout) { check(`run ${i + 1}${capturing ? ' (a capture in flight)' : ''}: the player fills the screen`, false, detail); await leave('page'); break; }
      times.push(m.drawn);
      console.log(`  run ${i + 1}${capturing ? ' (capture in flight)' : ''}: filled ${m.filled} ms, drawn ${m.drawn} ms (change ${m.change}, promise ${m.promise}, resizes ${JSON.stringify(m.resizes)}) | main: ${await mainLog(m.epoch0)}`);
      if (i === 0) {
        check('full screen: the window is full screen and the tab view fills it', s.full && s.views.length === 1 && s.views[0].x === 0 && s.views[0].y === 0 && s.views[0].width === s.content[0] && s.views[0].height === s.content[1], JSON.stringify(s));
        check('full screen: the strip drops its caption reserve', await uiFull(), 'no window-fullscreen class');
      }
      const how = i % 2 ? 'esc' : 'page';
      const after = await leave(how);
      if (i < 2) {
        check(`leaving by ${how === 'esc' ? 'Esc' : 'the page'}: the window and the tab view are back where they were`, after && JSON.stringify(after.bounds) === JSON.stringify(before.bounds)
          && JSON.stringify(after.views) === JSON.stringify(before.views), `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
        check(`leaving by ${how === 'esc' ? 'Esc' : 'the page'}: the strip shows its caption reserve again`, await waitFor(async () => !(await uiFull()), 2000), 'still window-fullscreen');
      }
      await sleep(500);
    }
    const sorted = [...times].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    console.log(`  entering full screen: ${times.join(', ')} ms (median ${median})`);
    check(`entering full screen: median under ${ENTER_BUDGET_MS} ms`, times.length === RUNS && median < ENTER_BUDGET_MS, `${times.join(', ')} ms`);
    check(`entering full screen: slowest under ${ENTER_WORST_MS} ms`, times.length === RUNS && sorted[sorted.length - 1] < ENTER_WORST_MS, `${times.join(', ')} ms`);

    // A maximized window: full screen and back keeps it maximized, at its maximized bounds.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].maximize());
    await waitFor(async () => (await shape()).max, 3000);
    await sleep(500);
    const maxBefore = await shape();
    const mm = await pageEval('window.__timeEnter()');
    console.log(`  maximized: drawn ${mm.drawn} ms`);
    check('maximized: entering fills the screen', !mm.error && !mm.timeout && (await shape()).full, JSON.stringify(mm));
    const maxAfter = await leave('esc');
    await sleep(300);
    const maxSettled = await shape();
    check('maximized: leaving keeps the window maximized at its bounds, the page below the strip', maxAfter && maxSettled.max && JSON.stringify(maxSettled.bounds) === JSON.stringify(maxBefore.bounds)
      && JSON.stringify(maxSettled.views) === JSON.stringify(maxBefore.views), `${JSON.stringify(maxBefore)} -> ${JSON.stringify(maxSettled)}`);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].unmaximize());
    await waitFor(async () => !(await shape()).max, 3000);
    await sleep(500);

    // A split pair: the side going full screen fills the window; after, both sides are back side by side.
    const left = await app.evaluate(() => global.__windows.list()[0].activeId);
    const right = await open(`${base}/two`);
    const paired = await app.evaluate((_e, [a, b]) => (global.__split?.open ? (global.__split.open(a, b), true) : null), [right, left]);
    if (paired === null) console.log('SKIP  split pair (no global.__split test hook)');
    else {
      await waitFor(async () => (await shape()).views.length === 2, 3000);
      await sleep(400);
      const pairBefore = await shape();
      const sm = await pageEval('window.__timeEnter()');
      const sFull = await shape();
      console.log(`  split side: drawn ${sm.drawn} ms`);
      check('split: the side going full screen fills the window alone', !sm.error && !sm.timeout && sFull.full && sFull.views.length === 1 && sFull.views[0].y === 0 && sFull.views[0].width === sFull.content[0], JSON.stringify(sFull));
      await leave('page');
      const pairAfter = await waitFor(async () => { const s = await shape(); return s.views.length === 2 && s; }, 3000);
      check('split: leaving puts the pair back side by side', pairAfter && JSON.stringify(pairAfter.views) === JSON.stringify(pairBefore.views), `${JSON.stringify(pairBefore)} -> ${JSON.stringify(pairAfter)}`);
    }

    check('no page errors in the UI', errors.length === 0, errors.join(' | '));
  } catch (err) {
    check('the run finished', false, err.stack || err);
  } finally {
    await app.close().catch(() => {});
    server.close();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
  console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
  process.exit(failures ? 1 : 0);
})();
