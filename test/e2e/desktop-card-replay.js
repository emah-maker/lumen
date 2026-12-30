// [desktop apps] [run replay] The card of a run using another program, when its chat is left and opened again: it comes back with the run's
// real state and buttons that work, at once, in the sidebar and in lumen://chat; after the run ends it offers none. The live picture runs
// meanwhile, as it does for real (each picture is a desktop_card event of tens of KB). A stubbed provider and a stand-in helper: no network,
// no key, no real program. Hidden Lumen, throwaway profile. Windows and macOS.
// Run: node scripts/test/e2e-lock.js run -- node test/e2e/desktop-card-replay.js
require('../helpers/_tmp-cleanup');
if (process.platform !== 'win32' && process.platform !== 'darwin') { console.log('SKIP  desktop apps run on Windows and macOS only'); process.exit(0); }
const { _electron: electron } = require('playwright-core');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const waitFor = async (fn, ms = 20000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(150); } return v; };

(async () => {
  let failures = 0;
  const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 600)}`}`); };
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dcr-profile-'));
  const missing = path.join(profile, 'no-such-cli');
  let app = null;
  try {
    app = await electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing } });
    const ui = await app.firstWindow({ timeout: 90000 });
    await ui.waitForSelector('.tab');

    await app.evaluate((_e, root) => {
      const load = process.mainModule.require.bind(process.mainModule);
      const input = { pressed: false, under: 0 };
      load(`${root}/desktop/platforms`).backendFor(process.platform).probe = () => ({ ok: true, cursor: () => ({ x: -9999, y: -9999 }), pidUnderCursor: () => input.under, foregroundPid: () => 0, escapeDown: () => false, mouseDown: () => input.pressed, typing: () => false });
      global.__desktopLight = false; // (the live picture, at its normal pace)
      const w = global.__desktop.wired();
      w.settings.setMaster(true);
      const exe = process.platform === 'darwin' ? '/Applications/Fake.app/Contents/MacOS/Fake' : 'C:\\Fake\\Fake.exe';
      w.settings.allow(exe, 'Fake CAD');
      let frame = 0;
      w.controller.client().call = async (cmd) => {
        if (cmd === 'apps') return { apps: [{ hwnd: 1, pid: 999999, start: 1, proc: 'Fake', title: 'Part1', exe, description: 'Fake CAD' }] };
        if (cmd === 'frame') return { image: `${String(++frame).padStart(8, '0')}${'A'.repeat(90000)}`, w: 640, h: 400, ms: 5 };
        return { tree: { t: 'ControlType.Window', n: 'F', i: 'e1' }, foreground: true };
      };
      // (the run's own way of saying things to its chat, to say what Claude Code's follow-up turn says)
      const run = w.controller.run;
      w.controller.run = (i, ctx) => { global.__dp.emit = ctx.emit; return run(i, ctx); };
      global.__dp = { w, input, frames: () => frame, takeOver: () => { input.under = 999999; input.pressed = true; w.controller._poll(); input.pressed = false; input.under = 0; return w.controller.paused(); } };
      // Each reply uses the app once, then its answer waits while global.__hold is set.
      global.__newHold = () => { global.__hold = new Promise((r) => { global.__release = r; }); };
      global.__newHold();
      global.__agent.getClient = () => ({ beta: { messages: { stream: (params) => {
        const usage = { input_tokens: 100, output_tokens: 20 };
        const afterTool = params.messages[params.messages.length - 1]?.content?.some?.((b) => b.type === 'tool_result');
        if (!afterTool) {
          const text = 'Reading the part first.';
          return { async *[Symbol.asyncIterator]() { yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }; }, finalMessage: async () => ({ role: 'assistant', model: 'claude-opus-5', stop_reason: 'tool_use', content: [{ type: 'text', text }, { type: 'tool_use', id: `tu-${Date.now()}`, name: 'desktop', input: { action: 'read_app', args: { id: 'w1' } } }], usage }) };
        }
        const text = 'Here is the part.';
        return { async *[Symbol.asyncIterator]() { if (global.__hold) await global.__hold; yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }; }, finalMessage: async () => ({ role: 'assistant', model: 'claude-opus-5', stop_reason: 'end_turn', content: [{ type: 'text', text }], usage }) };
      } } } });
      global.__settings.backend.set('sidebarNewChat', false);
      global.__settings.backend.set('oneChatPerTab', true);
    }, path.join(__dirname, '..', '..', 'src'));

    // The buttons of the app card now in a view (the newest card that is a program's), and the card count.
    const cardState = `(() => {
      const shown = (b) => Boolean(b) && !b.hidden;
      const cards = [...document.querySelectorAll('#messages .act-card, #messages .desktop-card')];
      const steps = document.querySelectorAll('#messages .step').length;
      return { steps, cards: cards.length, stop: cards.filter((c) => shown(c.querySelector('.act-stop, .dc-stop'))).length, resume: cards.filter((c) => shown(c.querySelector('.act-resume, .dc-resume'))).length, working: Boolean(document.querySelector('#messages .working')), user: document.querySelector('#messages .msg.user')?.textContent.trim() || '', html: cards.map((c) => c.className + ':' + (c.dataset.surface || '')).join(' / ') };
    })()`;
    // Where a card's button is on screen, so it can be pressed with input events (not element.click()): nothing over it, really clickable.
    const where_ = (name) => `(() => { const b = [...document.querySelectorAll('#messages .act-${name}, #messages .dc-${name}')].find((x) => !x.hidden); if (!b) return null; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); const x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2); return r.width && b.contains(document.elementFromPoint(x, y)) ? { x, y } : null; })()`;
    const controller = () => app.evaluate(() => ({ active: global.__dp.w.controller.active(), paused: global.__dp.w.controller.paused(), frames: global.__dp.frames() }));
    const send = (inPage, text) => inPage(`(() => { const p = document.getElementById('prompt'); p.value = ${J(text)}; p.dispatchEvent(new Event('input')); document.getElementById('composer').requestSubmit(); return true; })()`);
    const live = async () => { const c = await controller(); return c.active ? c : null; };

    const scenario = async (where, inPage, click, leave, comeBack) => {
      const press = async (name) => { await sleep(200); const at = await inPage(where_(name)); if (!at) return false; await click(at); return true; };
      const state = () => inPage(cardState);
      const reopen = async () => {
        await leave();
        const away = await waitFor(async () => { const s = await state(); return s.cards === 0 ? s : null; }, 8000);
        check(`${where}: another chat is shown`, Boolean(away), J(await state()));
        await comeBack();
        await waitFor(async () => { const s = await state(); return s.cards && s.user ? s : null; }, 8000);
        await sleep(400); // (the replayed events; nothing new has to happen for the card to be right)
        return state();
      };
      await app.evaluate(() => global.__newHold());
      await send(inPage, `look at the part (${where})`);
      await waitFor(live);
      const first = await waitFor(async () => { const s = await state(); return s.stop === 1 ? s : null; });
      check(`${where}: the card of the live run offers Stop`, Boolean(first), J(await state()));
      // long enough for the live pictures to pass the replay log's size (4 million characters)
      await waitFor(async () => (await controller()).frames >= 60, 30000);

      const before = await state();
      let s = await reopen();
      check(`${where}: opened again after many live pictures, the reply's steps are still there`, before.steps >= 1 && s.steps === before.steps, J([before, s]));
      check(`${where}: opened again mid-run, one card with Stop and no Resume`, s.cards === 1 && s.stop === 1 && s.resume === 0, J(s));

      check(`${where}: taken over`, await app.evaluate(() => global.__dp.takeOver()));
      await sleep(300);
      s = await reopen();
      check(`${where}: opened again while paused, one card with Resume and Stop`, s.cards === 1 && s.stop === 1 && s.resume === 1, J(s));
      const resumed = await press('resume');
      await sleep(400);
      let c = await controller();
      check(`${where}: that Resume works`, resumed === true && c.active && !c.paused, J([resumed, c, await state()]));

      // A follow-up turn (Claude Code after a background helper) starts the replay log afresh. Taken over, no picture comes to say the card again.
      await app.evaluate(() => global.__dp.takeOver());
      await app.evaluate(() => global.__dp.emit({ type: 'followup_start' }));
      await sleep(300);
      s = await reopen();
      check(`${where}: opened again in a follow-up turn, paused: Resume and Stop at once`, s.stop === 1 && s.resume === 1, J(s));
      check(`${where}: ...and that Resume works`, (await press('resume')) === true && (await sleep(400), !(await controller()).paused), J([await controller(), await state()]));

      // Stop from a restored card ends the run
      s = await reopen();
      const stopped = await press('stop');
      await app.evaluate(() => { global.__release?.(); global.__hold = null; });
      const idle = await waitFor(async () => { c = await controller(); return !c.active ? c : null; }, 8000);
      check(`${where}: Stop on a restored card ends the use of the app`, stopped === true && Boolean(idle), J([stopped, c, s]));

      await sleep(800);
      s = await reopen();
      check(`${where}: a finished run's card, opened again, offers neither`, s.stop === 0 && s.resume === 0, J(s));
    };

    // ---- the sidebar: left and reopened by switching tabs (each tab has its own chat)
    await ui.evaluate(() => document.getElementById('toggle-sidebar').click());
    await waitFor(() => ui.evaluate(() => Boolean(document.getElementById('prompt')?.offsetParent)));
    const tabIds = () => ui.evaluate(() => [...document.querySelectorAll('.tab')].map((t) => Number(t.dataset.id)));
    const firstTab = (await tabIds())[0];
    const otherId = await app.evaluate(async () => global.__agent.browser.openTab('about:blank')?.id ?? null) ?? (await tabIds()).find((id) => id !== firstTab);
    const switchTo = (id) => app.evaluate((_e, t) => global.__chatPage.switchTab(t), id);
    await switchTo(firstTab);
    await scenario('sidebar', (code) => ui.evaluate(code), (at) => ui.mouse.click(at.x, at.y), () => switchTo(otherId), () => switchTo(firstTab));

    // ---- lumen://chat: left with New chat, reopened from its list
    await ui.evaluate(() => document.getElementById('open-chat-page').click());
    const chatEval = (code) => app.evaluate(async (_e, c) => { const t = global.__chatPage.tabs().find((x) => x.chat); if (!t) return 'NO CHAT TAB'; return global.__chatPage.contents(t.id).executeJavaScript(c, true); }, code);
    await waitFor(async () => (await chatEval('Boolean(window.assistant && document.getElementById("prompt"))')) === true);
    await chatEval('document.getElementById("new-chat").click(), true');
    await sleep(500);
    let openId = null;
    const chatClick = (at) => app.evaluate(async (_e, p) => { const wc = global.__chatPage.contents(global.__chatPage.tabs().find((x) => x.chat).id); for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) wc.sendInputEvent({ type, x: p.x, y: p.y, button: 'left', clickCount: 1 }); }, at);
    await scenario('lumen://chat', chatEval, chatClick,
      async () => { openId = await chatEval('window.assistant.state().then((s) => s.view.id)'); await chatEval('document.getElementById("new-chat").click(), true'); },
      () => chatEval(`(() => { const row = document.querySelector('[data-id=${J(openId || '')}]'); if (!row) return false; (row.querySelector('button, a') || row).click(); return true; })()`));
  } catch (err) {
    failures++;
    console.log('FAIL  threw', err && err.stack);
  } finally {
    if (app) await app.close().catch(() => {});
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* busy */ }
  }
  console.log(failures ? `${failures} failed` : 'all passed');
  process.exit(failures ? 1 : 0);
})();
