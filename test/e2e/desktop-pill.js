// [desktop apps] The banner's real buttons, clicked. In a hidden Lumen with a throwaway profile the banner page is loaded into its window
// (never shown) and Resume, Stop and "–" are pressed with webContents.sendInputEvent, which does not move the pointer: full size and small
// pill, a press that wobbles, a drag that starts on a button, and a banner window made again. Then the chat card's buttons (both kinds, in
// the sidebar and in lumen://chat). Everything from the click to the desktop controller is the app's own (preload, ipc gate, wire.js); only
// the helper process (no real program is read or touched) and the takeover checks are stand-ins. Windows and macOS.
// Run: node scripts/test/e2e-lock.js run -- node test/e2e/desktop-pill.js
require('../helpers/_tmp-cleanup');
if (process.platform !== 'win32' && process.platform !== 'darwin') { console.log('SKIP  desktop apps run on Windows and macOS only'); process.exit(0); }
const { _electron: electron } = require('playwright-core');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

(async () => {
  let failures = 0;
  const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-profile-'));
  const missing = path.join(profile, 'no-such-cli');
  let app = null;
  try {
    app = await electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing } });
    const ui = await app.firstWindow();
    await ui.waitForSelector('.tab');

    await app.evaluate((_e, root) => {
      const load = process.mainModule.require.bind(process.mainModule); // (the modules the app itself runs on: the same instances)
      // The checks behind Esc and "you took over", answering from `input`: what the person at this computer does is not looked at.
      const input = { pressed: false, under: 0 };
      load(`${root}/desktop/platforms`).backendFor(process.platform).probe = () => ({ ok: true, cursor: () => ({ x: -9999, y: -9999 }), pidUnderCursor: () => input.under, foregroundPid: () => 0, escapeDown: () => false, mouseDown: () => input.pressed, typing: () => false });
      const w = global.__desktop.wired();
      w.settings.setMaster(true);
      const exe = process.platform === 'darwin' ? '/Applications/Fake.app/Contents/MacOS/Fake' : 'C:\\Fake\\Fake.exe';
      w.controller.client().call = async (cmd) => (cmd === 'apps' ? { apps: [{ hwnd: 1, pid: 999999, start: 1, proc: 'Fake', title: 'Part1', exe, description: 'Fake CAD' }] } : { tree: { t: 'ControlType.Window', n: 'F', i: 'e1' }, foreground: true });
      const d = global.__dp = { w, input, events: [] };
      // A new run using the app, as the agent makes one: its own signal and its own way to be stopped.
      d.start = async () => {
        d.w.controller.stop('test');
        const ctrl = new AbortController();
        d.run = { ctrl, stops: 0 };
        d.ctx = { emit: (e) => d.events.push(e), signal: ctrl.signal, once: new Set(), tainted: () => false, ask: async () => true, stopRun: () => { d.run.stops++; ctrl.abort(); } };
        await w.controller.run({ action: 'read_app', args: { id: 'w1' } }, d.ctx);
      };
      d.takeOver = () => { input.under = 999999; input.pressed = true; w.controller._poll(); input.pressed = false; input.under = 0; return w.controller.paused(); };
      // A call of the run that is waiting on Resume: 'waiting', then 'ran' or why not.
      d.call = () => { d.outcome = 'waiting'; w.controller.run({ action: 'read_app', args: { id: 'w1' } }, d.ctx).then(() => { d.outcome = 'ran'; }, (e) => { d.outcome = e.message; }); };
      d.state = () => ({ active: w.controller.active(), paused: w.controller.paused(), stops: d.run.stops, aborted: d.run.ctrl.signal.aborted, outcome: d.outcome, banner: w.controller.banner.state(), refused: global.__ipcGate.refused.filter((r) => /desktop/.test(r.channel)) });
      // The banner page's own element, clicked: where it is comes from the page, the press goes in as input to that window.
      d.click = async (id, { wobble = 0, away = null } = {}) => {
        const win = await w.controller.banner.load();
        await new Promise((r) => setTimeout(r, 150)); // (the state sent to the page, and its layout)
        const wc = win.webContents;
        const at = await wc.executeJavaScript(`(() => { const e = document.getElementById(${JSON.stringify(id)}); const r = e.getBoundingClientRect(); return r.width ? { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: r.width, h: r.height } : null; })()`);
        if (!at) return { missing: id };
        const send = (type, x, y, extra = {}) => wc.sendInputEvent({ type, x, y, globalX: x + 600, globalY: y + 300, ...extra });
        const before = win.getPosition();
        send('mouseMove', at.x, at.y);
        send('mouseDown', at.x, at.y, { button: 'left', clickCount: 1 });
        const to = away || { x: at.x + wobble, y: at.y + Math.ceil(wobble / 2) };
        if (wobble || away) send('mouseMove', to.x, to.y, { button: 'left', modifiers: ['leftButtonDown'] });
        await new Promise((r) => setTimeout(r, 60));
        send('mouseUp', to.x, to.y, { button: 'left', clickCount: 1 });
        await new Promise((r) => setTimeout(r, 250));
        return { at, shown: win.isVisible(), moved: win.getPosition().join() !== before.join(), text: await wc.executeJavaScript('document.getElementById("bar").textContent') };
      };
    }, path.join(__dirname, '..', '..', 'src'));
    const main = (code) => app.evaluate((_e, c) => (0, eval)(c), code);  // (a test's own strings)
    const d = (body) => main(`(async () => { const d = global.__dp; ${body} })()`);
    const state = () => d('return d.state();');
    const start = () => d('await d.start(); return d.state();');
    const click = (id, opts = {}) => d(`return d.click(${J(id)}, ${J(opts)});`);
    const paused = () => d('const p = d.takeOver(); d.call(); await new Promise((r) => setTimeout(r, 60)); return { p, ...d.state() };');

    for (const size of ['full', 'small']) {
      await start();
      if (size === 'small') {
        const c = await click('small');
        check('"–" clicked: the bar becomes the small pill', !c.missing && (await state()).banner.small === true, J([c, await state()]));
      }
      const p = await paused();
      check(`${size}: taken over, the call waits and the bar offers Resume`, p.p && p.outcome === 'waiting' && p.banner.paused, J(p));
      const resumed = await click('resume', { wobble: 6 }); // (6 px of movement while pressed: it used to start a drag and swallow the click)
      let s = await state();
      check(`${size}: Resume clicked (a press that wobbles) carries the call on`, !s.paused && s.outcome === 'ran' && s.stops === 0 && !resumed.moved && resumed.shown === false, J([resumed, s]));
      const stopped = await click('stop', { wobble: 6 });
      s = await state();
      check(`${size}: Stop clicked stops the run and takes the bar away`, !s.active && s.stops === 1 && s.aborted && !s.banner.visible, J([stopped, s]));
      await start();
      await paused();
      await click('stop');
      s = await state();
      check(`${size}: Stop clicked while paused stops the run too`, !s.active && s.stops === 1 && /Stopped by the user/.test(s.outcome), J(s));
    }

    // a drag that starts on a button and leaves it is a drag, not a press
    await start();
    const dragged = await click('stop', { away: { x: 5, y: 40 } });
    let s = await state();
    check('a drag from Stop that leaves the button moves the bar and stops nothing', dragged.moved && s.active && s.stops === 0, J([dragged, s]));

    // the window made again (closed, or its page crashed): its buttons still reach the run
    await d('d.w.controller.banner.destroy(); return true;');
    await start();
    await paused();
    await click('resume');
    s = await state();
    check('a banner window made again: Resume works', !s.paused && s.outcome === 'ran', J(s));
    await click('stop');
    s = await state();
    check('a banner window made again: Stop works', !s.active && s.stops === 1, J(s));
    check('the banner page\'s messages all passed the ipc gate', s.refused.length === 0, J(s.refused));

    // ---- the chat cards: both card renderers, in the sidebar and in lumen://chat
    const cards = `(() => {
      const event = (status, word, id) => ({ type: 'desktop_card', surface: 'app', id: word ? 'w1' : id, app: word ? 'Word' : 'Fake CAD', status, word, title: 'x', task: 'x' });
      window.__dpCard = (kind, button, word = false, id = 'none') => {
        document.getElementById('dp-host')?.remove();
        const host = Object.assign(document.createElement('div'), { id: 'dp-host' });
        document.body.append(host);
        if (kind === 'step') window.stepUI.desktop({ cards: [], card: null, plain: null, working: null }, event('paused', word, id), { append: (n) => host.append(n) });
        else host.append(window.desktopCard.update(event('paused', word, id)).card);
        const b = host.querySelector((kind === 'step' ? '.act-' : '.dc-') + button);
        if (!b || b.hidden) return 'hidden';
        b.click();
        return 'clicked';
      };
      return true;
    })()`;
    const both = async (where, inPage) => {
      await inPage(cards);
      for (const kind of ['step', 'plain']) {
        await start();
        await paused();
        const id = await d('return d.events.at(-1).id;'); // (the run's own card: a card's Stop names it)
        const a = await inPage(`window.__dpCard(${J(kind)}, 'resume', false, ${J(id)})`);
        await sleep(200);
        let st = await state();
        check(`${where}, ${kind} card: Resume carries the call on`, a === 'clicked' && !st.paused && st.outcome === 'ran', J([a, st]));
        const b = await inPage(`window.__dpCard(${J(kind)}, 'stop', false, ${J(id)})`);
        await sleep(200);
        st = await state();
        check(`${where}, ${kind} card: Stop stops the run`, b === 'clicked' && !st.active && st.stops === 1 && st.refused.length === 0, J([b, st]));
        check(`${where}, ${kind} card: a Word card offers neither (no other program's session is behind it)`, (await inPage(`window.__dpCard(${J(kind)}, 'stop', true)`)) === 'hidden' && (await inPage(`window.__dpCard(${J(kind)}, 'resume', true)`)) === 'hidden');
      }
    };
    // eslint-disable-next-line no-undef -- the page's own loader: the card code comes with a chat's first step
    await ui.evaluate(() => loadStepUI());
    await both('sidebar', (code) => ui.evaluate(code));
    await ui.evaluate(() => document.getElementById('open-chat-page').click());
    const chatEval = (code) => app.evaluate(async (_e, c) => { const t = global.__chatPage.tabs().find((x) => x.chat); if (!t) return 'NO CHAT TAB'; return global.__chatPage.contents(t.id).executeJavaScript(c, true); }, code);
    for (let i = 0; i < 100; i++) { if ((await chatEval('Boolean(window.stepUI && window.desktopCard && window.assistant)').catch(() => false)) === true) break; await sleep(200); }
    await both('lumen://chat', chatEval);
    check('the banner window was never shown', await app.evaluate(async () => !(await global.__dp.w.controller.banner.load()).isVisible()));
  } finally {
    if (app) await app.close().catch(() => {});
    fs.rmSync(profile, { recursive: true, force: true });
  }
  console.log(failures ? `${failures} failed` : 'all passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
