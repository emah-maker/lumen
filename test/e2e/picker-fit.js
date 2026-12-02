// [picker fit] The model picker's menu fits the window on small Windows screens (renderer/picker.js, picker-match.js place()).
// At 125% and 150% display scale a 1280x720 or 1366x768 screen leaves a window about 500 px tall: the menu used to open upward past
// the sidebar onto the tab strip and toolbar (window-drag areas, under the system's window buttons), under the sidebar's own header,
// so it showed but couldn't be used. In the app, hidden (LUMEN_TEST_BACKGROUND=1), at each scale factor, sizes and places:
//   - the sidebar's composer (default and narrow sidebar), the full-page chat, the chat page (lumen://chat) and Settings → AI
//   - the menu lies inside the window (and inside the sidebar for the sidebar's picker), its height capped to the room it has
//   - every model row, scrolled to in the list, lies inside the window and the list, and is the topmost element at its centre
//   - a real mouse click on a row picks that model; the keyboard (Down, Enter) picks one too
/* global enterFull, exitFull -- renderer/app.js globals (the full-page chat), called inside ui.evaluate() */
require('../helpers/_app-reaper');
const { _electron: electron } = require('playwright-core');
const path = require('path'); const fs = require('fs'); const os = require('os');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = process.env.LUMEN_PICKER_FIT_SHOTS || ''; // (a folder: each case's capture is saved there, for a pull request's before/after)
let failures = 0;
const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };

// In the page: open the picker's menu, then measure it and every model row. `inSidebar`: the menu must also stay inside #sidebar.
const MEASURE = (inSidebar) => `(async () => {
  const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  await frame();
  const m = [...document.querySelectorAll('.picker-menu')].find((x) => !x.hidden);
  if (!m) return { error: 'no open menu' };
  const vw = innerWidth; const vh = innerHeight;
  const inside = (r, b, slack = 0.5) => r.left >= b.left - slack && r.right <= b.right + slack && r.top >= b.top - slack && r.bottom <= b.bottom + slack;
  const R = (r) => [r.left, r.top, r.width, r.height].map((n) => Math.round(n));
  const win = { left: 0, top: 0, right: vw, bottom: vh };
  const mr = m.getBoundingClientRect();
  const sb = document.getElementById('sidebar')?.getBoundingClientRect();
  const out = { vw, vh, dpr: devicePixelRatio, menu: R(mr), bad: [] };
  if (!inside(mr, win)) out.bad.push('menu outside the window');
  if (${inSidebar} && sb && !inside(mr, sb)) out.bad.push('menu outside the sidebar ' + JSON.stringify(R(sb)));
  if (mr.height < 120) out.bad.push('menu too short to use: ' + Math.round(mr.height));
  const br = m.parentElement.querySelector('.picker-button').getBoundingClientRect();
  if (mr.bottom > br.top + 0.5 && mr.top < br.bottom - 0.5 && mr.right > br.left + 0.5 && mr.left < br.right - 0.5) out.bad.push('menu covers its own button ' + JSON.stringify(R(br)));
  const search = m.querySelector('.picker-search');
  if (search && !search.hidden) { const s = search.getBoundingClientRect(); const e = document.elementFromPoint(s.left + s.width / 2, s.top + s.height / 2); if (e !== search) out.bad.push('search field covered by ' + (e && (e.id || e.className))); }
  const list = m.querySelector('.picker-list');
  const rows = [...m.querySelectorAll('.picker-item[role=option]')];
  out.rows = rows.length;
  for (const el of rows) {
    const l0 = list.getBoundingClientRect(); const r0 = el.getBoundingClientRect();
    list.scrollTop += r0.top - l0.top - 34; // (the sticky provider heading keeps about 30 px at the top)
    await frame();
    const l = list.getBoundingClientRect(); const r = el.getBoundingClientRect();
    const name = el.querySelector('.picker-name')?.textContent;
    const cx = r.left + r.width / 2; const cy = r.top + Math.min(r.height / 2, 14);
    const hit = document.elementFromPoint(cx, cy);
    if (!inside({ left: r.left, right: r.right, top: r.top, bottom: r.top + 28 }, win)) out.bad.push(name + ' outside the window ' + JSON.stringify(R(r)));
    else if (r.top < l.top - 0.5 || r.top + 20 > l.bottom + 0.5) out.bad.push(name + ' not visible in the list ' + JSON.stringify([R(r), R(l)]));
    else if (!hit || !el.contains(hit)) out.bad.push(name + ' covered by ' + (hit && (hit.id || hit.className)));
  }
  list.scrollTop = 0;
  return out;
})()`;

// In the page: the row to click (the last model row that isn't the current one, so the list has to scroll to it), scrolled into
// view, with its centre and the option value it stands for.
const TARGET = `(async () => {
  const m = [...document.querySelectorAll('.picker-menu')].find((x) => !x.hidden);
  const select = m.parentElement.querySelector('select'); // (the menu is the select's sibling)
  const nameOf = (o) => (o.dataset.lastUsed ? o.textContent : o.dataset.name || o.textContent);
  const opts = [...select.options].filter((o) => !o.dataset.more && o.value !== select.value);
  const rows = [...m.querySelectorAll('.picker-item[role=option]')];
  let pick = null;
  for (const el of rows) { const n = el.querySelector('.picker-name')?.textContent; const o = opts.find((x) => nameOf(x) === n); if (o) pick = { el, value: o.value, name: n }; }
  if (!pick) return null;
  const list = m.querySelector('.picker-list');
  const l = list.getBoundingClientRect(); const r = pick.el.getBoundingClientRect();
  list.scrollTop += r.top - l.top - 40;
  await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
  const q = pick.el.getBoundingClientRect();
  return { x: q.left + q.width / 2, y: q.top + Math.min(q.height / 2, 14), value: pick.value, name: pick.name, before: select.value };
})()`;

// In the page: wait until the picker's button stops moving (a page still laying out moves it after the menu has opened).
const SETTLE = `(async () => {
  const pos = () => { const b = [...document.querySelectorAll('.picker-button')].find((x) => x.offsetParent); const r = b && b.getBoundingClientRect(); return r ? Math.round(r.left) + ',' + Math.round(r.top) : ''; };
  let last = pos(); let same = 0;
  for (let i = 0; i < 60 && same < 3; i++) { await new Promise((r) => setTimeout(r, 100)); const now = pos(); same = now === last ? same + 1 : 0; last = now; }
})()`;

async function runScale(scale) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-pickerfit-'));
  const noCli = path.join(os.tmpdir(), 'lumen-pickerfit-no-such-cli');
  const env = { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', OPENAI_API_KEY: 'sk-test', GEMINI_API_KEY: 'gm-test', LUMEN_CLAUDE_BIN: noCli, LUMEN_CODEX_BIN: noCli, LUMEN_GROK_BIN: noCli, LUMEN_AGY_BIN: noCli };
  const app = await electron.launch({ args: [`--force-device-scale-factor=${scale}`, path.join(__dirname, '..', '..')], env, timeout: 60000 });
  const errors = [];
  try {
    const ui = await app.firstWindow({ timeout: 60000 });
    ui.on('pageerror', (e) => errors.push(e.message));
    await ui.waitForSelector('.tab');
    await ui.evaluate(() => document.getElementById('toggle-sidebar').click());
    await sleep(600);
    const resize = (w, h) => app.evaluate(({ BrowserWindow }, [W, H]) => { const win = [...BrowserWindow.getAllWindows()].sort((a, b) => a.id - b.id)[0]; win.setContentSize(W, H); }, [w, h]);
    // A page by where it is: the window's own UI, the chat page's tab or the Settings tab.
    let settingsId = null;
    const where = { ui: "[...BrowserWindow.getAllWindows()].sort((a, b) => a.id - b.id)[0].webContents", chat: 'global.__chatPage.contents(global.__chatPage.tabs().find((t) => t.chat).id)', settings: 'global.__settings.contents(SID)' };
    const run = (at, code) => app.evaluate(async ({ BrowserWindow }, [w, c, sid]) => {
      const wc = new Function('BrowserWindow', 'global', 'SID', `return ${w};`)(BrowserWindow, global, sid);
      try { return await wc.executeJavaScript(c, true); } catch (err) { return { error: String(err?.message || err) }; }
    }, [where[at], code, settingsId]);
    // Real input through the DevTools protocol (a hidden window takes it; no focus needed).
    const input = (at, events) => app.evaluate(async ({ BrowserWindow }, [w, evs, sid]) => {
      const wc = new Function('BrowserWindow', 'global', 'SID', `return ${w};`)(BrowserWindow, global, sid);
      if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
      for (const [method, params] of evs) { await wc.debugger.sendCommand(method, params); await new Promise((r) => setTimeout(r, 40)); }
    }, [where[at], events, settingsId]);
    const click = (at, x, y) => input(at, [['Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }], ['Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }], ['Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }]]);
    const KEYS = { Down: ['ArrowDown', 40], Enter: ['Enter', 13] };
    const key = (at, name) => input(at, ['rawKeyDown', 'keyUp'].map((type) => ['Input.dispatchKeyEvent', { type, key: KEYS[name][0], code: KEYS[name][0], windowsVirtualKeyCode: KEYS[name][1], nativeVirtualKeyCode: KEYS[name][1] }]));
    const shot = async (at, name) => {
      if (!SHOTS) return;
      const png = await app.evaluate(async ({ BrowserWindow }, [w, sid]) => { const wc = new Function('BrowserWindow', 'global', 'SID', `return ${w};`)(BrowserWindow, global, sid); return (await wc.capturePage()).toPNG().toString('base64'); }, [where[at], settingsId]);
      fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(png, 'base64'));
    };

    // One case: open the menu, measure it, click a row, then pick one by keyboard. open/close: code run in the page.
    async function trial(label, at, { open, close, value, inSidebar }) {
      await run(at, SETTLE);
      await run(at, open);
      const g = await run(at, MEASURE(inSidebar));
      check(`${label}: the menu opens`, g && !g.error, JSON.stringify(g));
      if (!g || g.error) return;
      check(`${label}: menu and all ${g.rows} model rows inside the window, visible and clickable (window ${g.vw}x${g.vh} at ${g.dpr}x)`, g.rows > 3 && g.bad.length === 0, `${JSON.stringify(g.menu)} ${g.bad.join('; ')}`);
      await shot(at, `${scale}-${label.replace(/[^a-z0-9]+/gi, '-')}`);
      const t = await run(at, TARGET);
      if (!t || t.error) { check(`${label}: a row to click`, false, JSON.stringify(t)); return; }
      await click(at, Math.round(t.x), Math.round(t.y));
      let now = null;
      for (let i = 0; i < 20 && now !== t.value; i++) { await sleep(100); now = await run(at, value); }
      check(`${label}: a mouse click on ${t.name} picks it`, now === t.value, `${now} (wanted ${t.value})`);
      // The keyboard: open, one row down, Enter: the highlighted row's model is picked and the menu closes.
      await run(at, open);
      await sleep(150);
      await key(at, 'Down');
      const want = await run(at, `(() => { const m = [...document.querySelectorAll('.picker-menu')].find((x) => !x.hidden); const a = m && m.querySelector('.picker-item.active .picker-name')?.textContent; const s = m.parentElement.querySelector('select'); const o = [...s.options].find((x) => (x.dataset.lastUsed ? x.textContent : x.dataset.name || x.textContent) === a && !x.dataset.more); return o ? o.value : null; })()`);
      await key(at, 'Enter');
      let after = null;
      for (let i = 0; i < 20 && after !== want; i++) { await sleep(100); after = await run(at, value); }
      const closed = await run(at, "![...document.querySelectorAll('.picker-menu')].some((x) => !x.hidden)");
      check(`${label}: Down then Enter picks the highlighted model and closes the menu`, want && after === want && closed === true, JSON.stringify({ want, after, closed }));
      await run(at, close);
    }
    const sidebarPicker = { open: 'modelPicker.open()', close: 'modelPicker.close(false)', value: "document.getElementById('model').value" };

    // 1280x720 and 1366x768 screens at this scale (less the taskbar), and a short 900x600 window: the window's own minimum (800x500) clamps.
    const sizes = [[Math.round(1280 / scale), Math.round(720 / scale) - 48], [Math.round(1366 / scale), Math.round(768 / scale) - 48], [900, 600]];
    for (const [w, h] of sizes) {
      await resize(w, h);
      await sleep(400);
      for (const narrow of [false, true]) {
        await ui.evaluate((n) => document.documentElement.style.setProperty('--sidebar-width', n ? '300px' : ''), narrow);
        await sleep(200);
        await trial(`${scale}x ${w}x${h} sidebar${narrow ? ' (narrow)' : ''}`, 'ui', { ...sidebarPicker, inSidebar: true });
      }
    }
    await ui.evaluate(() => document.documentElement.style.setProperty('--sidebar-width', ''));
    const [sw, sh] = sizes[1];
    await resize(sw, sh);
    await sleep(400);

    // The full-page chat (Ask AI from the new-tab page): the composer is centred with a transform.
    await ui.evaluate(() => enterFull());
    await sleep(500);
    await trial(`${scale}x ${sw}x${sh} full-page chat`, 'ui', { ...sidebarPicker, inSidebar: false });
    await ui.evaluate(() => exitFull());
    await sleep(400);

    // The chat page (lumen://chat).
    await ui.evaluate(() => document.getElementById('open-chat-page').click());
    let ready = false;
    for (let i = 0; i < 80 && ready !== true; i++) { await sleep(150); ready = await run('chat', "typeof modelPicker !== 'undefined' && document.getElementById('model').options.length > 3").catch(() => false); }
    check(`${scale}x the chat page loads`, ready === true, String(ready));
    if (ready === true) await trial(`${scale}x ${sw}x${sh} chat page`, 'chat', { ...sidebarPicker, inSidebar: false });

    // Settings → AI → Model.
    settingsId = await app.evaluate(() => global.__settings.open('ai'));
    for (let i = 0; i < 80 && (await run('settings', 'document.body?.dataset.ready === "1" && Boolean(document.querySelector("#ai-model"))')) !== true; i++) await sleep(150);
    const btn = '.picker-host > .picker-button';
    // (the button scrolled to near the window's bottom edge: the menu has to open upward, in the room above it)
    await trial(`${scale}x ${sw}x${sh} Settings`, 'settings', {
      open: `(() => { const b = document.querySelector('${btn}'); const r = b.getBoundingClientRect(); document.scrollingElement.scrollTop += r.bottom - innerHeight + 40; b.click(); })()`,
      close: `(() => { const m = [...document.querySelectorAll('.picker-menu')].find((x) => !x.hidden); if (m) document.querySelector('${btn}').click(); })()`,
      value: "document.getElementById('ai-model').value", inSidebar: false,
    });
    check(`${scale}x no UI errors`, errors.length === 0, errors.join('; '));
  } finally {
    await app.close().catch(() => {});
  }
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  for (const scale of [1.25, 1.5]) await runScale(scale);
  console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
