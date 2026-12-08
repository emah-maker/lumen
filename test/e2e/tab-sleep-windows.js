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
    // in the second window: a new tab in front, so the torn-off tab is a background tab there
    const front2 = (await T((_e, a) => global.__windows.open(a.w, a.u), { w: w2, u: `${A}/front2` })).id;
    await waitFor(async () => (await wins()).find((w) => w.windowId === w2)?.activeId === front2);
    // the first window is the one in front (current)
    await T(({ BrowserWindow }, w) => { BrowserWindow.fromId(w)?.focus(); }, w1);
    const front1 = (await wins()).find((w) => w.windowId === w1).activeId;
    check('(set up) the idle tab is in the window that is not in front', (await wins()).find((w) => w.windowId === w2).tabs.some((t) => t.id === torn) && front1 !== front2, JSON.stringify({ torn, front1, front2, wins: (await wins()).map((w) => [w.windowId, w.activeId, w.current, w.tabs.map((t) => t.id)]) }));
    await T((_e, a) => global.__windows.inWindow(a.w, () => global.__tabSleep.age(a.id, 30 * 60e3)), { w: w2, id: torn });
    await T(() => global.__tabSleep.sweep());
    check('an idle background tab in another window unloads', await waitFor(async () => (await loaded(torn)) === false, 8000), JSON.stringify((await wins()).map((w) => w.tabs.map((t) => [t.id, t.contentsId != null]))));
    check('the tab in front of that window stays loaded', (await loaded(front2)) === true);
    check('the front window\'s own tab stays loaded', (await loaded(front1)) === true);
  } catch (e) {
    failures++;
    console.log('FAIL  threw', e && e.stack || e);
  }
  await app.close();
  server.close();
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
