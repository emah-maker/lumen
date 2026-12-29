// [desktop apps] Where the approval cards land. In a hidden Lumen with a throwaway profile a stubbed model asks for desktop actions (a stand-in
// helper: no program is read or touched), and the card is measured as it arrives, in the 300 and 360 px sidebars and in lumen://chat: its
// buttons are inside the chat's visible area with nothing over them, "Jump to latest" and the floating bars never cover a button or a card on
// screen, and a reader who scrolled away is not pulled down.
// Run: node scripts/test/e2e-lock.js run -- node test/e2e/desktop-card-layout.js
require('../helpers/_tmp-cleanup');
if (process.platform !== 'win32' && process.platform !== 'darwin') { console.log('SKIP  desktop apps run on Windows and macOS only'); process.exit(0); }
const { _electron: electron } = require('playwright-core');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const waitFor = async (fn, ms = 30000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(150); } return v; };

(async () => {
  let failures = 0;
  const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 900)}`}`); };
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dcl-profile-'));
  const missing = path.join(profile, 'no-such-cli');
  const root = path.join(__dirname, '..', '..');
  let app = null;
  try {
    app = await electron.launch({ args: [root], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing } });
    const ui = await app.firstWindow({ timeout: 90000 });
    await ui.waitForSelector('.tab');
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().sort((a, b) => b.getBounds().width - a.getBounds().width)[0].setContentSize(1280, 800); });

    await app.evaluate((_e, src) => {
      const load = process.mainModule.require.bind(process.mainModule);
      load(`${src}/desktop/platforms`).backendFor(process.platform).probe = () => ({ ok: true, cursor: () => ({ x: -9999, y: -9999 }), pidUnderCursor: () => 0, foregroundPid: () => 0, escapeDown: () => false, mouseDown: () => false, typing: () => false });
      const w = global.__desktop.wired();
      w.settings.setMaster(true);
      const cad = 'C:\\Program Files\\Fake CAD Corporation\\Fake CAD 2026\\bin\\FakeCad.exe';
      const notes = 'C:\\Fake\\Notes.exe';
      const other = 'C:\\Program Files\\Fake CAD Corporation\\Fake Draw\\FakeDraw.exe';
      w.settings.allow(cad, 'Fake CAD');
      w.settings.allow(notes, 'Fake Notes');
      const apps = [
        { hwnd: 1, pid: 999991, start: 1, proc: 'FakeCad', title: 'Bracket-rev-C.SLDPRT - Fake CAD', exe: cad, description: 'Fake CAD' },
        { hwnd: 2, pid: 999992, start: 1, proc: 'Notes', title: 'Notes', exe: notes, description: 'Fake Notes' },
        { hwnd: 3, pid: 999993, start: 1, proc: 'FakeDraw', title: 'Drawing1 - Fake Draw', exe: other, description: 'Fake Draw' },
      ];
      const el = (t, n, i) => ({ t: `ControlType.${t}`, n, i, p: t === 'Edit' ? 'v' : 'i' });
      w.controller.client().call = async (cmd, a) => {
        if (cmd === 'apps') return { apps };
        const win = apps.find((x) => x.hwnd === a.hwnd) || apps[0];
        if (cmd === 'tree') return { tree: { t: 'ControlType.Window', n: win.title, i: 'e1', c: [el('Edit', 'Part description', 'e2'), el('Edit', 'Search commands', 'e3'), el('Button', 'Rebuild all', 'e4'), el('Button', 'OK', 'e5')] } };
        if (cmd === 'probe') return { title: win.title, size: '800x600', windows: [win.hwnd], responds: true, dialogs: [] };
        if (cmd === 'shot') return { image: 'QUJD', w: 800, h: 600, rw: 800, rh: 600 };
        if (cmd === 'frame') return { image: 'QUJD', w: 640, h: 400, ms: 5 };
        return {};
      };
      const long = 'Mounting bracket, 6061-T6 aluminium, black anodised per MIL-A-8625 Type III. Break all sharp edges 0.2 to 0.5 mm. '.repeat(4) + 'END OF TEXT';
      const ten = [
        { action: 'click_at', x: 412, y: 233, real_mouse: true },
        { action: 'type', element: 'e2', text: long },
        { action: 'type', element: 'e3', text: 'Mass Properties', submit: true },
        { action: 'click', element: 'e4' },
        { action: 'press_keys', keys: 'ctrl+s' },
        { action: 'wait', ms: 1500 },
        { action: 'type', element: 'e2', text: 'Rev C' },
        { action: 'press_keys', keys: 'tab' },
        { action: 'click', element: 'e5' },
        { action: 'press_keys', keys: 'ctrl+shift+s' },
      ];
      const first = [
        { action: 'type', text: 'Mounting bracket, 6061-T6, black anodised. '.repeat(10) + 'END OF TEXT' },
        { action: 'press_keys', keys: 'ctrl+a' }, { action: 'press_keys', keys: 'ctrl+c' }, { action: 'wait', ms: 500 },
        { action: 'type', text: 'Mass Properties', submit: true },
        { action: 'press_keys', keys: 'tab' }, { action: 'press_keys', keys: 'tab' }, { action: 'press_keys', keys: 'ctrl+v' }, { action: 'press_keys', keys: 'ctrl+s' }, { action: 'press_keys', keys: 'ctrl+shift+s' },
      ];
      const reads = [{ action: 'read_app', args: { id: 'w2' } }, { action: 'read_app', args: { id: 'w1' } }, { action: 'screenshot_app', args: { id: 'w1' } }];
      let n = 0;
      global.__agent.getClient = () => ({ beta: { messages: { stream: (params) => {
        const msgs = params.messages;
        const textOf = (m) => (typeof m.content === 'string' ? m.content : (m.content || []).filter((b) => b.type === 'text').map((b) => b.text).join(' '));
        let at = -1;
        for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === 'user' && !(Array.isArray(msgs[i].content) && msgs[i].content.some((b) => b.type === 'tool_result'))) { at = i; break; }
        const done = msgs.slice(at + 1).filter((m) => m.role === 'assistant').length;
        const said = textOf(msgs[at]);
        const script = /FIRSTUSE/.test(said) ? [{ action: 'steps', args: { id: 'w3', steps: first } }]
          : /SINGLE/.test(said) ? [...reads, { action: 'click', args: { element: 'e4' } }]
            : [...reads, { action: 'steps', args: { id: 'w1', steps: ten } }];
        const usage = { input_tokens: 100, output_tokens: 20 };
        const call = script[done];
        const text = call ? `Step ${done + 1}.` : 'Stopped there.';
        const content = call ? [{ type: 'text', text }, { type: 'tool_use', id: `tu-${++n}`, name: 'desktop', input: call }] : [{ type: 'text', text }];
        return { async *[Symbol.asyncIterator]() { if (global.__slow && done === script.length - 1) await new Promise((r) => setTimeout(r, global.__slow)); yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }; }, finalMessage: async () => ({ role: 'assistant', model: 'claude-opus-5', stop_reason: call ? 'tool_use' : 'end_turn', content, usage }) };
      } } } });
      global.__settings.backend.set('sidebarNewChat', false);
      global.__settings.backend.set('oneChatPerTab', true);
    }, path.join(root, 'src'));

    const PENDING = `[...document.querySelectorAll('#messages .approval:not(.answered):not(.resolved)')].pop()`;
    // What is really on screen: the card against the chat's box, and what is painted at points across each button.
    const MEASURE = `(() => {
      const c = ${PENDING}; if (!c) return null;
      const m = document.getElementById('messages');
      const rect = (e) => { const r = e.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) }; };
      const shown = (e) => Boolean(e) && !e.hidden && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden' && e.getBoundingClientRect().height > 0;
      const over = [['composer', document.getElementById('composer')], ['working-in', document.getElementById('working-in')], ['jump', document.querySelector('.jump-latest')], ['run-pill', document.querySelector('.run-pill')]]
        .filter(([, e]) => shown(e)).map(([name, e]) => ({ name, ...rect(e) }));
      const view = { ...rect(m), bottom: Math.min(rect(m).bottom, innerHeight) };
      const hit = (a, b) => a.top < b.bottom && b.top < a.bottom && a.left < b.right && b.left < a.right;
      const buttons = [...c.querySelectorAll('.approval-actions .btn')].map((b) => {
        const r = b.getBoundingClientRect();
        const painted = [0.15, 0.5, 0.85].every((fx) => [0.2, 0.5, 0.8].every((fy) => b.contains(document.elementFromPoint(r.x + r.width * fx, r.y + r.height * fy))));
        const box = rect(b);
        return { text: b.textContent, box, painted, inside: box.top >= view.top && box.bottom <= view.bottom, under: over.filter((o) => hit(o, box)).map((o) => o.name) };
      });
      const card = rect(c);
      const title = rect(c.querySelector('.approval-title'));
      const pre = c.querySelector('.approval-args');
      return { view, card, title, buttons, over, onCard: over.filter((o) => o.name !== 'composer' && hit(o, title)).map((o) => o.name), pre: pre && { ...rect(pre), client: pre.clientHeight, scroll: pre.scrollHeight }, fromBottom: Math.round(m.scrollHeight - m.scrollTop - m.clientHeight), scrollTop: Math.round(m.scrollTop) };
    })()`;
    const clear = (m) => Boolean(m) && m.buttons.length >= 2 && m.buttons.every((b) => b.inside && b.painted && !b.under.length);
    const brief = (m) => J(m && { view: [m.view.top, m.view.bottom], card: [m.card.top, m.card.bottom], fromBottom: m.fromBottom, buttons: m.buttons.map((b) => [b.text, b.box.top, b.box.bottom, b.painted, b.under]), over: m.over.map((o) => [o.name, o.top, o.bottom]) });

    const surface = async (name, inPage, kinds) => {
      for (const [kind, msg] of kinds) {
        await inPage(`(() => { const p = document.getElementById('prompt'); p.value = ${J(msg)}; p.dispatchEvent(new Event('input')); document.getElementById('composer').requestSubmit(); return true; })()`);
        const came = await waitFor(() => inPage(`Boolean(${PENDING})`));
        await sleep(1500); // (the card's entry, the live card above it and its picture)
        const m = came ? await inPage(MEASURE) : null;
        check(`${name}, ${kind} card, as it arrives: every button is in view with nothing over it`, clear(m), brief(m));
        check(`${name}, ${kind} card, as it arrives: the whole card is on screen, its title too`, Boolean(m) && m.title.top >= m.view.top && m.card.bottom <= m.view.bottom, brief(m));
        check(`${name}, ${kind} card: no floating bar covers its title`, Boolean(m) && !m.onCard.length, J(m && m.onCard));
        if (process.env.DCL_SHOTS) await shot(name, `${kind}-as-arrived`);
        // scrolled up a little, "Jump to latest" shows: it covers no button
        const bad = [];
        for (const up of [60, 90, 130, 180]) {
          await inPage(`(() => { const x = document.getElementById('messages'); x.dispatchEvent(new WheelEvent('wheel')); x.scrollTop = x.scrollHeight - x.clientHeight - ${up}; return true; })()`);
          await sleep(350);
          const u = await inPage(MEASURE);
          const covered = u.buttons.filter((b) => b.under.includes('jump') || b.under.includes('run-pill'));
          if (covered.length) bad.push([up, covered.map((b) => [b.text, b.under])]);
        }
        check(`${name}, ${kind} card, scrolled slightly up: "Jump to latest" and the bars cover no button`, !bad.length, J(bad));
        await inPage(`(() => { ${PENDING}.querySelector('.approval-actions .btn').click(); return true; })()`);
        await waitFor(() => inPage(`!(${PENDING})`));
        await sleep(1200);
      }
      // a reader who scrolled far up is not pulled down by an arriving card
      await app.evaluate(() => { global.__slow = 2500; }); // (the card comes well after the reader has left the end)
      await inPage(`(() => { const p = document.getElementById('prompt'); p.value = 'finish the part again'; p.dispatchEvent(new Event('input')); document.getElementById('composer').requestSubmit(); return true; })()`);
      await sleep(1200);
      const early = await inPage(`(() => { const x = document.getElementById('messages'); x.dispatchEvent(new WheelEvent('wheel')); x.scrollTop = 0; return Boolean(${PENDING}); })()`);
      check(`${name}: the reader left the end before the card came`, early === false, J(early));
      await waitFor(() => inPage(`Boolean(${PENDING})`));
      await sleep(1500);
      const away = await inPage(MEASURE);
      await app.evaluate(() => { global.__slow = 0; });
      return { away, inPage };
    };
    let shot = async () => {};

    // ---- the sidebar, at both widths
    await ui.evaluate(() => document.getElementById('toggle-sidebar').click());
    await waitFor(() => ui.evaluate(() => Boolean(document.getElementById('prompt')?.offsetParent)));
    const uiEval = (code) => ui.evaluate(code);
    const width = async (w) => { await ui.evaluate((x) => { document.documentElement.style.setProperty('--sidebar-width', `${x}px`); window.dispatchEvent(new Event('resize')); }, w); await sleep(600); };
    shot = async (name, tag) => { if (process.env.DCL_SHOTS) await ui.screenshot({ path: path.join(process.env.DCL_SHOTS, `${name.replace(/\W+/g, '-')}-${tag}.png`), timeout: 15000 }); };
    const KINDS = [['steps', 'finish the part'], ['first-use', 'FIRSTUSE export the drawing'], ['single action', 'SINGLE click it']];
    for (const w of [360, 300]) {
      await width(w);
      await ui.evaluate(() => document.getElementById('new-chat')?.click());
      await sleep(800);
      const { away, inPage } = await surface(`sidebar ${w}`, uiEval, KINDS);
      check(`sidebar ${w}: a reader who scrolled to the top is not pulled down when a card arrives`, Boolean(away) && away.scrollTop < 40, brief(away));
      await inPage(`(() => { ${PENDING}.querySelector('.approval-actions .btn').click(); return true; })()`);
      await sleep(1500);
    }

    // ---- lumen://chat
    await width(360);
    await ui.evaluate(() => document.getElementById('open-chat-page').click());
    const chatEval = (code) => app.evaluate(async (_e, c) => { const t = global.__chatPage.tabs().find((x) => x.chat); if (!t) return 'NO CHAT TAB'; return global.__chatPage.contents(t.id).executeJavaScript(c, true); }, code);
    await waitFor(async () => (await chatEval('Boolean(window.assistant && document.getElementById("prompt"))')) === true);
    shot = async (name, tag) => {
      const b64 = await app.evaluate(async () => (await global.__chatPage.contents(global.__chatPage.tabs().find((x) => x.chat).id).capturePage()).toPNG().toString('base64'));
      fs.writeFileSync(path.join(process.env.DCL_SHOTS, `${name.replace(/\W+/g, '-')}-${tag}.png`), Buffer.from(b64, 'base64'));
    };
    await chatEval('document.getElementById("new-chat").click(), true');
    await sleep(800);
    const { away } = await surface('lumen://chat', chatEval, KINDS);
    check('lumen://chat: a reader who scrolled to the top is not pulled down when a card arrives', Boolean(away) && away.scrollTop < 40, brief(away));
  } catch (err) {
    failures++;
    console.log('FAIL', err && err.stack);
  } finally {
    if (app) await app.close().catch(() => {});
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* busy */ }
  }
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
