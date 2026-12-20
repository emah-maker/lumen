// Auto-sleep covers every window, not only the one in front: an idle background tab in another window unloads on the sweep,
// the tab in front of that window and the front window's tabs are left alone. Hidden Lumen (LUMEN_TEST_BACKGROUND).
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(80); } return false; };
  const hardStop = setTimeout(() => { console.error('hard timeout'); process.exit(2); }, 200000);
  hardStop.unref();

  const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(`<!doctype html><title>Page ${req.url.slice(1)}</title><body><h1>${req.url}</h1></body>`); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const A = `http://127.0.0.1:${server.address().port}`;

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-browser-test-sleepwin-'));
  const app = await electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, LUMEN_TEST_BACKGROUND: '1' },
  });
  const ui = await app.firstWindow();
  try {
    await ui.waitForSelector('.tab');
    const T = (fn, arg) => app.evaluate(fn, arg);
    await T(() => { global.__tabSleep.fakePressure(false); });
    await T(() => global.__patchSettings({ performanceMode: 'off', tabSleepMinutes: 5, tabSleepPressure: 'off', tabSleepFreezeFirstMinutes: 0, tabSleepKeepRecent: 0 }));
    const wins = () => T(() => global.__windows.list());
    const loaded = async (id) => { for (const w of await wins()) { const t = w.tabs.find((x) => x.id === id); if (t) return t.contentsId != null; } return null; };

    // a second window made by tearing a tab off the first
    const w1 = (await wins())[0].windowId;
    const torn = (await T(async (_e, a) => { const t = global.__agent.browser.openTab(a.u, { background: true }); await new Promise((r) => { t.webContents.once('did-stop-loading', r); setTimeout(r, 5000); }); return t.id; }, { u: `${A}/torn` }));
    await T((_e, a) => global.__windows.tearOff(a.w, a.id, { x: 300, y: 300 }), { w: w1, id: torn });
    const w2 = await waitFor(async () => (await wins()).length === 2) ? (await wins()).find((w) => w.windowId !== w1).windowId : null;
    check('(set up) a second window exists', Boolean(w2));
    check('(set up) the torn-off tab has arrived in it', await waitFor(async () => (await wins()).find((w) => w.windowId === w2)?.tabs.some((t) => t.id === torn), 10000), JSON.stringify((await wins()).map((w) => w.tabs.map((t) => t.id))));
    // in the second window: a tab to be moved later, then a new tab in front, so the torn-off tab and the mover are background tabs there
    const idOf = (r) => r.id;
    const mover = idOf(await T((_e, a) => global.__windows.open(a.w, a.u), { w: w2, u: `${A}/mover` }));
    const front2 = idOf(await T((_e, a) => global.__windows.open(a.w, a.u), { w: w2, u: `${A}/front2` }));
    await waitFor(async () => (await wins()).find((w) => w.windowId === w2)?.activeId === front2);
    // the first window is the one in front: its 'focus' makes it the current window (the sweep used to read only that one)
    await T(({ BrowserWindow }, w) => { BrowserWindow.fromId(w)?.emit('focus'); }, w1);
    check('(set up) window 1 really is the current window, window 2 is not', await waitFor(async () => { const l = await wins(); return l.find((w) => w.windowId === w1)?.current === true && l.find((w) => w.windowId === w2)?.current === false; }), JSON.stringify((await wins()).map((w) => [w.windowId, w.current])));
    const front1 = (await wins()).find((w) => w.windowId === w1).activeId;
    const age = (id) => T((_e, a) => global.__windows.inWindow(a.w, () => global.__tabSleep.age(a.id, 30 * 60e3)), { w: w2, id });

    // 1. an idle background tab in the window that is not in front unloads
    await age(torn);
    // (the focus, the read of the current window and the start of the sweep in ONE evaluate: a message from window 2's page or UI between them
    // makes window 2 current again (inSenderWindow), and the old sweep, which reads only the current window, would then unload the tab anyway)
    const curAtSweep = await T(({ BrowserWindow }, w) => {
      BrowserWindow.fromId(w)?.emit('focus');
      const cur = global.__windows.list().find((x) => x.current)?.windowId;
      return global.__tabSleep.sweep().then(() => cur);
    }, w1);
    check('(set up) window 1 is current when the sweep starts', curAtSweep === w1, String(curAtSweep));
    check('an idle background tab in another window unloads', await waitFor(async () => (await loaded(torn)) === false, 8000), JSON.stringify((await wins()).map((w) => w.tabs.map((t) => [t.id, t.contentsId != null]))));
    check('the tab in front of that window stays loaded', (await loaded(front2)) === true);
    check('the front windows own tab stays loaded', (await loaded(front1)) === true);

    // 2. the tab moves to the front window while the sweep checks its page (about 1.2 s): it is not put to sleep in the window it left
    await age(mover);
    const sweeping = T(() => global.__tabSleep.sweep());
    await sleep(450);
    const moved = await T((_e, a) => global.__windows.moveTo(a.src, a.id, a.dst, 0), { src: w2, id: mover, dst: w1 });
    await sweeping;
    await sleep(300);
    const after = await wins();
    const inW1 = after.find((w) => w.windowId === w1);
    check('(set up) the tab moved to window 1 during the check', moved !== false && inW1.tabs.some((t) => t.id === mover), JSON.stringify(after.map((w) => [w.windowId, w.tabs.map((t) => t.id)])));
    check('a tab moved to another window during the check keeps its page', inW1.tabs.find((t) => t.id === mover)?.contentsId != null, JSON.stringify(inW1.tabs));
  } catch (e) {
    failures++;
    console.log('FAIL  threw', e && e.stack || e);
  }
  await app.close();
  server.close();
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
