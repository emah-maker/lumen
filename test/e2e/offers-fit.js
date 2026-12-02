// [offers fit] The sidebar's "New in Lumen" card on a short window (renderer/offer-card.js, offer-card.css, styles.css .sidebar::after).
// At 125% and 150% display scale a 1280x720 or 1366x768 screen leaves a window about 500 px tall, and the floating composer
// (about 140 px) covers most of the sidebar's chat: the card, about 700 px open, came in under it, arriving after the sidebar had
// drawn and pushing the empty chat's starters down by its full height, with its lines showing in the strip under the composer.
// In the app, hidden (LUMEN_TEST_BACKGROUND=1), at each scale factor and size, with the sidebar open before the card arrives:
//   - a short window (under 700 px): the card arrives folded (its heading and Show), pushing the chat down by 90 px at most,
//     its heading wholly above the composer; then nothing moves
//   - the 16 px under the composer is the sidebar's background in a capture of the window (no chat showing at the edge)
//   - Show unfolds it in place: its lines show, and the first one is above the composer; Hide folds it again
//   - folded, it is not counted as seen (it comes back next time); unfolded and on screen, it is
//   - a tall window: the card arrives open, as before, with no Show
require('../helpers/_app-reaper');
const { _electron: electron } = require('playwright-core');
const path = require('path'); const fs = require('fs'); const os = require('os');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = process.env.LUMEN_OFFERS_FIT_SHOTS || ''; // (a folder: each case's capture is saved there, for a pull request's before/after)
const SIX = ['aiMemory', 'planModeDefault', 'skillsFromClaudeCode', 'telegramChannel', 'dictation', 'actingHelpers']; // seen: the card lists the lines since
let failures = 0;
const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };

async function run(scale, [w, h], tall) {
  const label = `${scale}x ${w}x${h}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-offersfit-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ lastSeenVersion: '0.5.87', featureOffersSeen: SIX }));
  const env = { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, LUMEN_FEATURE_OFFERS_TEST: '1', ANTHROPIC_API_KEY: 'sk-ant-test' };
  const app = await electron.launch({ args: [`--force-device-scale-factor=${scale}`, path.join(__dirname, '..', '..')], env, timeout: 60000 });
  const errors = [];
  try {
    const ui = await app.firstWindow({ timeout: 60000 });
    ui.on('pageerror', (e) => errors.push(e.message));
    await app.evaluate(({ BrowserWindow }, [W, H]) => [...BrowserWindow.getAllWindows()].sort((a, b) => a.id - b.id)[0].setContentSize(W, H), [w, h]);
    await ui.waitForSelector('.tab');
    // Every frame from here: where the card, the empty chat's starters and the composer are.
    await ui.evaluate(() => {
      window.__frames = [];
      const R = (e) => { if (!e || !e.getClientRects().length) return null; const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; };
      const tick = () => { window.__frames.push({ t: performance.now(), card: R(document.querySelector('.offer-card')), chips: R(document.querySelector('#empty .chips')), composer: R(document.getElementById('composer')) }); if (window.__frames.length < 2000) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    if (await ui.evaluate(() => document.getElementById('toggle-sidebar').getAttribute('aria-pressed') !== 'true')) await ui.evaluate(() => document.getElementById('toggle-sidebar').click());
    let shown = false;
    for (let i = 0; i < 80 && !shown; i++) { await sleep(100); shown = await ui.evaluate(() => Boolean(document.querySelector('.offer-card')?.offsetParent)); }
    check(`${label}: the New in Lumen card shows`, shown, 'no card');
    if (!shown) return;
    await sleep(1500);
    const frames = await ui.evaluate(() => window.__frames);
    const first = frames.findIndex((f) => f.card);
    const before = frames.slice(0, first).reverse().find((f) => f.chips);
    const settledAt = frames[first].t + 600; // (the card's rise animation is over by then)
    const after = frames.filter((f) => f.t >= settledAt && f.card);
    const push = before && after[0]?.chips ? after[0].chips.top - before.chips.top : 0;
    const still = after.every((f) => Math.abs(f.card.top - after[0].card.top) < 0.5 && Math.abs(f.card.bottom - after[0].card.bottom) < 0.5 && Math.abs(f.composer.top - after[0].composer.top) < 0.5);
    const state = await ui.evaluate(() => {
      const c = document.querySelector('.offer-card'); const comp = document.getElementById('composer').getBoundingClientRect();
      const head = c.querySelector('.offer-head').getBoundingClientRect(); const t = c.querySelector('.offer-toggle');
      const rows = [...c.querySelectorAll('.offer-row')];
      return { vh: innerHeight, headBottom: head.bottom, composerTop: comp.top, composerBottom: comp.bottom, toggle: t && !t.hidden && t.offsetParent ? { text: t.textContent, expanded: t.getAttribute('aria-expanded') } : null, rowsShown: rows.filter((r) => r.offsetParent).length, rows: rows.length, height: c.getBoundingClientRect().height };
    });
    // The lines recorded as seen since launch (settings.json featureOffersSeen, past the six this profile started with).
    const seen = async () => { try { return (JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8')).featureOffersSeen || []).filter((k) => !SIX.includes(k)); } catch { return []; } };
    if (SHOTS) {
      const png = await app.evaluate(async ({ BrowserWindow }) => (await [...BrowserWindow.getAllWindows()].sort((a, b) => a.id - b.id)[0].webContents.capturePage()).toPNG().toString('base64'));
      fs.writeFileSync(path.join(SHOTS, `${scale}-${w}x${h}.png`), Buffer.from(png, 'base64'));
    }
    if (!tall) {
      check(`${label}: on a short window (${state.vh} px) the card arrives folded: its heading and Show, no lines`, state.toggle && state.toggle.expanded === 'false' && state.rowsShown === 0 && state.rows > 0, JSON.stringify(state));
      check(`${label}: its arrival pushes the chat down by 90 px at most (it pushed ${Math.round(push)})`, push <= 90, JSON.stringify({ push, before: before?.chips, after: after[0]?.chips }));
      check(`${label}: its heading is wholly above the composer`, state.headBottom <= state.composerTop, JSON.stringify(state));
    } else {
      check(`${label}: on a tall window (${state.vh} px) the card arrives open, as before, with no Show`, !state.toggle && state.rowsShown === state.rows && state.rows > 0, JSON.stringify(state));
    }
    check(`${label}: once it is in, nothing moves`, after.length > 10 && still, JSON.stringify(after.slice(0, 3)));
    // The strip under the composer, in captures of the window: the same with the chat's contents hidden as with them shown (the
    // chat adds nothing there; the composer's own shadow is in both). Scrolled so the card's lines run past the composer.
    const stripCheck = async () => {
    const strip = await app.evaluate(async ({ BrowserWindow }) => {
      const win = [...BrowserWindow.getAllWindows()].sort((a, b) => a.id - b.id)[0];
      const js = (c) => win.webContents.executeJavaScript(c);
      const geo = await js(`(() => { const sb = document.getElementById('sidebar').getBoundingClientRect(); const c = document.getElementById('composer').getBoundingClientRect(); return { x0: sb.left + 2, x1: c.right - 2, y0: c.bottom + 1, y1: innerHeight - 1, vw: innerWidth }; })()`);
      const frame = () => js('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
      // (some of the chat's lines must run under the strip, or there is nothing to see: scroll the chat until one does)
      const under = await js(`(() => { try { const m = document.getElementById('messages'); const y0 = ${geo.y0}; const y1 = ${geo.y1}; const hit = () => [...m.querySelectorAll('.offer-row, .offer-release, .chips, .empty-title')].some((e) => { const r = e.getBoundingClientRect(); return r.top < y1 && r.bottom > y0; }); for (let t = 0; t <= m.scrollHeight && !hit(); t += 8) m.scrollTop = t; return hit(); } catch (e) { return 'ERR ' + e.message; } })()`);
      await frame();
      if (under !== true) return { under };
      const shown = await win.webContents.capturePage();
      await js("document.getElementById('messages').style.visibility = 'hidden'");
      await frame();
      const bare = await win.webContents.capturePage();
      await js("document.getElementById('messages').style.visibility = ''");
      const { width, height } = shown.getSize(); const k = width / geo.vw;
      const a = shown.toBitmap(); const b = bare.toBitmap();
      let off = 0; let n = 0; let worst = 0;
      for (let y = Math.ceil(geo.y0 * k); y < Math.floor(geo.y1 * k) && y < height; y++) for (let x = Math.ceil(geo.x0 * k); x < Math.floor(geo.x1 * k) && x < width; x += 2) {
        const i = (y * width + x) * 4; const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
        n++; if (d > 2) off++; worst = Math.max(worst, d);
      }
      return { n, off, worst, under };
    });
    check(`${label}: the strip under the composer shows none of the chat scrolling under it`, strip.under && strip.n > 50 && strip.off === 0, JSON.stringify(strip));
    };
    if (tall) await stripCheck();
    if (!tall && !state.toggle) check(`${label}: a Show to unfold it`, false, 'no .offer-toggle');
    else if (!tall) {
      check(`${label}: folded, it is not counted as seen`, (await seen()).length === 0, JSON.stringify(await seen()));
      await ui.evaluate(() => document.querySelector('.offer-card .offer-toggle').click());
      await sleep(500);
      const open = await ui.evaluate(() => { const c = document.querySelector('.offer-card'); const t = c.querySelector('.offer-toggle'); const rows = [...c.querySelectorAll('.offer-row')]; const comp = document.getElementById('composer').getBoundingClientRect(); const r0 = rows[0].getBoundingClientRect(); return { expanded: t.getAttribute('aria-expanded'), text: t.textContent, shown: rows.filter((r) => r.offsetParent).length, rows: rows.length, firstBottom: r0.bottom, firstTop: r0.top, composerTop: comp.top, cardTop: c.getBoundingClientRect().top, listTop: document.getElementById('messages').getBoundingClientRect().top }; });
      await stripCheck();
      check(`${label}: Show unfolds it: every line shows, the first one above the composer and the card's top in view`, open.expanded === 'true' && open.shown === open.rows && open.firstBottom <= open.composerTop && open.cardTop >= open.listTop - 0.5, JSON.stringify(open));
      let counted = [];
      for (let i = 0; i < 30 && !counted.length; i++) { await sleep(100); counted = await seen(); }
      check(`${label}: unfolded on screen, it is counted as seen`, counted.length > 0, JSON.stringify(counted));
      await ui.evaluate(() => document.querySelector('.offer-card .offer-toggle').click());
      await sleep(300);
      const folded = await ui.evaluate(() => ({ expanded: document.querySelector('.offer-card .offer-toggle').getAttribute('aria-expanded'), shown: [...document.querySelectorAll('.offer-card .offer-row')].filter((r) => r.offsetParent).length }));
      check(`${label}: Hide folds it again`, folded.expanded === 'false' && folded.shown === 0, JSON.stringify(folded));
    }
    check(`${label}: no UI errors`, errors.length === 0, errors.join('; '));
  } finally {
    await app.close().catch(() => {});
  }
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  for (const scale of [1.25, 1.5]) {
    // 1280x720 and 1366x768 screens at this scale (less the taskbar): the window's own minimum (800x500) clamps.
    for (const size of [[Math.round(1280 / scale), Math.round(720 / scale) - 48], [Math.round(1366 / scale), Math.round(768 / scale) - 48]]) await run(scale, size, false);
  }
  await run(1.25, [1100, 820], true); // a tall window: the card as it always was
  console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
