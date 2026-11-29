// [live preview] The Browser card shows the AI's tab live while it works and keeps the last frame when the run ends, on every engine: a CLI
// engine's MCP path (Claude Code, Codex: a fake engine run calling Lumen's tools as their MCP calls arrive, no real CLI) and Lumen's own API
// loop (a scripted fake model). The AI works in a tab of its own, behind the one the user looks at (a view that is not drawn: the frames come
// from the page itself), once with the AI's tabs hidden from the strip. Checks, per engine:
//  - while it works, the card's picture is a real frame of that tab (a data: JPEG, decoded, not one colour), with the tab's name on it
//  - when the run ends the card says Done and still shows a non-blank frame (the last one); the picture never blinks shut on the way (every frame)
//  - the card hugs what it shows: no empty room inside its border at the end (the room it gave up stays under it, not as a blank box)
//  - one card for the turn, and no copy of it anywhere else in the window (nothing floating over the answer or the composer)
// And a run on the tab the user is looking at: the page itself is the preview, so the card names the tab (one row) and draws no picture.
// Hidden window (LUMEN_TEST_BACKGROUND=1), throwaway profile, local pages only. Run it under the lock:
//   node scripts/test/e2e-lock.js run -- node test/e2e/live-preview.js
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 15000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(100); } return v; };
const J = (v) => JSON.stringify(v);

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 700)}`}`); };
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    if (req.url.startsWith('/live')) { res.end('<!doctype html><title>Moving page</title><body style="margin:0;background:#2a6;color:#fff;font:40px sans-serif"><div style="height:120px;background:#c33"></div><h1 style="margin:30px">Live</h1><p id="n"></p><script>let n=0;setInterval(()=>{document.getElementById("n").textContent="tick "+(++n);},120);</script></body>'); return; }
    if (req.url.startsWith('/still')) { res.end('<!doctype html><title>Still page</title><body style="margin:0;background:#23c;color:#fff;font:40px sans-serif"><div style="height:120px;background:#fc3"></div><h1 style="margin:30px">Still</h1></body>'); return; }
    res.end('<!doctype html><title>Home page</title><body style="margin:0;background:#eee;font:30px sans-serif"><h1 style="margin:30px">The user\'s page</h1></body>');
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-live-preview-'));
  const profile = path.join(root, 'profile'); fs.mkdirSync(profile);
  const fakeBin = path.join(root, 'fake-cli.js'); fs.writeFileSync(fakeBin, 'process.exit(0)\n'); // (only found, never run: the engine turns are replaced below)
  // Codex is listed once a Codex answers --version and says it is signed in (as test/e2e/codex-connect.js stands it in); its turns are replaced too.
  const win = process.platform === 'win32';
  const codexHome = path.join(root, 'codex-home'); fs.mkdirSync(codexHome);
  const codexBin = path.join(root, win ? 'codex.cmd' : 'codex');
  fs.writeFileSync(codexBin, win
    ? '@echo off\r\nif "%1"=="--version" (echo codex-cli 9.9.9 & exit /b 0)\r\nif "%1"=="login" (echo Logged in using ChatGPT & exit /b 0)\r\nexit /b 0\r\n'
    : '#!/bin/sh\ncase "$1" in\n  --version) echo "codex-cli 9.9.9"; exit 0;;\n  login) echo "Logged in using ChatGPT"; exit 0;;\nesac\nexit 0\n', { mode: 0o755 });
  const syntax = require('child_process').spawnSync(process.execPath, ['--check', path.join(__dirname, '..', '..', 'src', 'main.js')]);
  if (syntax.status !== 0) { console.error(String(syntax.stderr)); process.exit(1); }
  const app = await electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_CLAUDE_BIN: fakeBin, LUMEN_CODEX_BIN: codexBin, CODEX_HOME: codexHome, LUMEN_GROK_BIN: path.join(root, 'none'), LUMEN_AGY_BIN: path.join(root, 'none') },
  });
  const errors = [];
  try {
    const ui = await app.firstWindow({ timeout: 90000 });
    ui.on('pageerror', (e) => errors.push(e.message));
    await ui.waitForSelector('.tab');
    await app.evaluate(() => { global.__settings.backend.set('sidebarNewChat', false); global.__settings.backend.set('graphicsMode', 'full'); global.__settings.backend.set('closeAiTabs', 'off'); global.__settings.backend.set('groupAiTabs', false); global.__agent.browser.autoApprove = () => true; });
    await app.evaluate(({ webContents }, u) => { const t = global.__windows.list()[0].tabs[0]; webContents.fromId(t.contentsId).loadURL(u); }, `${base}/home`);
    await sleep(800);
    const homeTab = await app.evaluate(() => global.__agent.browser.activeTab()?.id);

    // ---- the engines: a CLI engine's turn calls Lumen's tools through mcpCallTool (as Claude Code's / Codex's MCP calls do); the API loop gets
    // the same steps from a scripted fake model. `steps` is set per run by the test.
    await app.evaluate((_e, b) => {
      const agent = global.__agent;
      global.__lpBase = b;
      const fill = (input) => JSON.parse(JSON.stringify(input).replace(/@(\w+)/g, (_m, p) => `${global.__lpBase}/${p}`).replace(/"#HOME"/g, String(global.__lpHome)));
      const engineTurn = (engine) => async (_m, _t, _i, signal, emit) => {
        const session = { engine, approvedHosts: new Set(['127.0.0.1']), clientName: engine === 'lp-codex' ? 'Codex' : 'Claude', controller: new AbortController() };
        global.__fakeEngine = { owns: (t) => t === engine, active: { emit, signal, scope: agent.runScope } };
        try {
          for (const s of global.__lpSteps) {
            if (s.pause) { await new Promise((r) => setTimeout(r, s.pause)); continue; }
            await global.__mcpCallTool(s.tool, fill(s.input), session);
          }
        } finally { global.__fakeEngine = null; }
        return { text: 'Looked at the pages.' };
      };
      agent.claudeCodeTurn = engineTurn('lp-claude');
      agent.codexTurn = engineTurn('lp-codex');
      agent.getClient = () => ({ beta: { messages: { stream: (params) => {
        const steps = global.__lpSteps.filter((s) => !s.pause);
        const users = params.messages.filter((m) => m.role === 'user');
        const lastAsk = [...users].reverse().find((m) => !(Array.isArray(m.content) && m.content.some((x) => x.type === 'tool_result')));
        const idx = users.length - 1 - users.indexOf(lastAsk);
        const step = steps[idx];
        const content = step ? [{ type: 'tool_use', id: `lp_${idx}_${Date.now()}`, name: step.tool, input: fill(step.input) }] : [{ type: 'text', text: 'Looked at the pages.' }];
        const message = { role: 'assistant', model: 'claude-opus-5', stop_reason: step ? 'tool_use' : 'end_turn', content, usage: { input_tokens: 10, output_tokens: 5 } };
        return { async *[Symbol.asyncIterator]() { if (!step) yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Looked at the pages.' } }; }, finalMessage: async () => message };
      } } } });
    }, base);
    await app.evaluate((_e, id) => { global.__lpHome = id; }, homeTab);

    await ui.evaluate(() => document.getElementById('toggle-sidebar').click());
    await sleep(600);
    let ids = [];
    for (let i = 0; i < 60 && !(ids.includes('claudecode:default') && ids.some((v) => /^codex:/.test(v))); i++) { await sleep(300); ids = await ui.$$eval('#model option', (os) => os.map((o) => o.value)); }
    const codexId = ids.find((v) => /^codex:/.test(v));
    const apiId = ids.find((v) => /^claude-/.test(v));
    check('the model list offers Claude Code, Codex and an API model (the engines under test)', ids.includes('claudecode:default') && Boolean(codexId) && Boolean(apiId), J(ids));

    // What the card shows: its picture's mode, whether its <img> holds a decoded frame and whether that frame is one colour (sampled on a canvas).
    const shotOf = () => ui.evaluate(() => {
      const cards = [...document.querySelectorAll('#messages .act-card[data-surface="browser"]')];
      const c = cards.at(-1);
      if (!c) return null;
      const sh = c.querySelector('.act-shot');
      const img = c.querySelector('.act-thumb');
      let spread = -1;
      if (img.complete && img.naturalWidth) {
        try {
          const cv = document.createElement('canvas'); cv.width = 40; cv.height = 25;
          const g = cv.getContext('2d'); g.drawImage(img, 0, 0, 40, 25);
          const d = g.getImageData(0, 0, 40, 25).data; const lo = [255, 255, 255]; const hi = [0, 0, 0];
          for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], d[i + k]); hi[k] = Math.max(hi[k], d[i + k]); }
          spread = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
        } catch { spread = -2; }
      }
      const r = sh.getBoundingClientRect();
      const cs = getComputedStyle(img);
      return { state: c.dataset.state, mode: sh.dataset.mode || '', hidden: sh.hidden, data: /^data:image\/jpeg;base64,/.test(img.getAttribute('src') || ''), w: img.naturalWidth, spread, drawn: cs.visibility !== 'hidden' && cs.display !== 'none' && r.height > 100, name: sh.querySelector('.act-site-name').textContent, cards: cards.length };
    });
    // Room inside the card under its last visible part (its padding aside), and any copy of a card outside the chat.
    const roomOf = () => ui.evaluate(() => {
      const c = [...document.querySelectorAll('#messages .act-card')].at(-1);
      const cs = getComputedStyle(c);
      let bottom = c.getBoundingClientRect().top;
      for (const k of c.children) { if (getComputedStyle(k).position === 'absolute') continue; const r = k.getBoundingClientRect(); if (r.height) bottom = Math.max(bottom, r.bottom); }
      const empty = c.getBoundingClientRect().bottom - parseFloat(cs.borderBottomWidth) - parseFloat(cs.paddingBottom) - bottom;
      const all = [...document.querySelectorAll('.act-card')];
      const stray = all.filter((n) => !n.closest('#messages') || ['fixed', 'absolute'].includes(getComputedStyle(n).position)).length;
      return { empty: Math.round(empty * 10) / 10, minH: c.style.minHeight, all: all.length, stray, popovers: [...document.querySelectorAll('[popover]:popover-open, dialog[open]')].filter((n) => n.querySelector('.act-card')).length };
    });

    const run = async (label, model, steps, prompt, { hideAiTabs = false } = {}) => {
      await app.evaluate((_e, s) => { global.__lpSteps = s; }, steps);
      await app.evaluate((_e, on) => global.__settings.backend.set('hideAiTabs', on), hideAiTabs);
      await ui.click('#new-chat');
      await sleep(400);
      await ui.evaluate(() => { if (document.getElementById('toggle-sidebar').getAttribute('aria-pressed') !== 'true') document.getElementById('toggle-sidebar').click(); });
      await ui.selectOption('#model', model);
      await ui.fill('#prompt', prompt);
      await ui.press('#prompt', 'Enter');
      const live = await waitFor(async () => { const s = await shotOf(); return s && s.state === 'working' && s.mode === 'frame' && s.data && s.w > 0 && s.spread > 30 && s.drawn ? s : null; }, 20000);
      check(`${label}: while the AI works in its own tab (behind the user's), the card shows a live, non-blank frame of it with the tab's name`, Boolean(live) && /Moving page|Still page/.test(live.name), J(live || await shotOf()));
      check(`${label}: the user's tab stayed in front the whole time`, (await app.evaluate(() => global.__agent.browser.activeTab()?.id)) === homeTab, 'front changed');
      await ui.evaluate(() => { // every frame from here: the picture's height, while working and as the card settles
        const out = window.__lpH = { on: true, s: [] };
        const f = () => { const c = [...document.querySelectorAll('#messages .act-card[data-surface="browser"]')].at(-1); const sh = c?.querySelector('.act-shot'); if (sh) out.s.push([c.dataset.state, sh.dataset.mode, Math.round(sh.getBoundingClientRect().height)]); if (out.on) requestAnimationFrame(f); };
        requestAnimationFrame(f);
      });
      await waitFor(() => ui.evaluate(() => !document.getElementById('send').classList.contains('stop')), 40000);
      await sleep(2000); // (the run's last frame lands after "done")
      const end = await shotOf();
      const hs = await ui.evaluate(() => { window.__lpH.on = false; return window.__lpH.s; });
      const pics = hs.filter(([, m]) => m === 'frame').map(([, , h]) => h);
      const tall = Math.max(0, ...pics);
      const full = pics.slice(Math.max(0, pics.findIndex((h) => h >= tall - 2))); // (from the moment it is fully open: the first picture glides open on purpose)
      check(`${label}: the picture never blinks shut or shrinks as the card goes from working to Done (every frame at its full height once it has opened)`, full.length > 10 && hs.some(([st]) => st === 'completed') && full.every((h) => h >= tall - 2), J({ n: full.length, tall, low: Math.min(...full), states: [...new Set(hs.map(([st]) => st))] }));
      check(`${label}: after the run the card says Done and keeps the last frame (non-blank, drawn), no blank box`, end && end.state === 'completed' && end.mode === 'frame' && end.data && end.spread > 30 && end.drawn, J(end));
      const room = await roomOf();
      check(`${label}: the finished card hugs what it shows (no empty room inside its border) and there is exactly one card, with no copy outside the chat`, room.empty <= 2 && !room.minH && end.cards === 1 && room.stray === 0 && room.popovers === 0, J(room));
    };

    const steps = [
      { tool: 'open_tab', input: { url: '@live' } },
      { tool: 'wait', input: { seconds: 2 } },
      { tool: 'navigate', input: { url: '@still' } },
      { tool: 'wait', input: { seconds: 1 } },
    ];
    await run('Claude Code', 'claudecode:default', steps, 'Watch the moving page for me');
    if (codexId) await run('Codex (the AI\'s tabs hidden from the strip)', codexId, steps, 'Watch the moving page please', { hideAiTabs: true });
    if (apiId) await run('Lumen\'s own API loop', apiId, steps, 'Watch the moving page now');
    await app.evaluate(() => global.__settings.backend.set('hideAiTabs', false));

    // ---- the tab the user is looking at: the page is right there, the card names it and draws no picture
    await app.evaluate((_e, s) => { global.__lpSteps = s; }, [{ tool: 'read_page', input: { tab_id: '#HOME' } }, { tool: 'wait', input: { seconds: 2, tab_id: '#HOME' } }]);
    await ui.click('#new-chat');
    await sleep(400);
    await ui.selectOption('#model', 'claudecode:default');
    await ui.fill('#prompt', 'Read this page');
    await ui.press('#prompt', 'Enter');
    await waitFor(async () => { const s = await shotOf(); return s && s.mode === 'site'; }, 15000);
    await sleep(1500); // (time for frames, were any sent)
    const mid = await shotOf();
    await waitFor(() => ui.evaluate(() => !document.getElementById('send').classList.contains('stop')), 30000);
    await sleep(1500);
    const after = await shotOf();
    check('a run on the tab in front of the user: the card names it ("Reading Home page") and draws no picture of it, during and after', mid && mid.mode === 'site' && !mid.data && /Home page/.test(mid.name) && after && after.mode === 'site' && !after.data && after.state === 'completed', J({ mid, after }));
    check('…and that card has no empty room inside it either, and no stray copy', await roomOf().then((r) => r.empty <= 2 && r.stray === 0), J(await roomOf()));
    check('no page errors', errors.length === 0, errors.join(' | '));
  } catch (err) {
    failures++;
    console.log('FAIL  threw: ' + (err && err.stack || err));
  } finally {
    await app.close().catch(() => {});
    server.close();
  }
  console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
})();
