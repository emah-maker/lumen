// [ask options] A question card on a CLI engine that takes nothing mid-reply (Grok Build here, a fake engine; Antigravity and a headless
// Codex run the same way). The AI's ask_user call goes through Lumen's MCP path.
//   A: a click on a chip reaches that waiting call as its result and the reply goes on (no new message).
//   B: the engine's client limit passes while the card waits: the engine is told "waiting" and its reply keeps running. The pick must stop
//      that reply and go as the next message at once, never sit queued ("sends when this reply ends") behind the reply that waits on it.
// Hidden window, throwaway profile, no network. Run under the lock:  node scripts/test/e2e-lock.js run --owner ask-cli -- node test/e2e/ask-cli.js
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const os = require('os');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 15000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(100); } return v; };

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 700)}`}`); };
  const profile = process.env.CLAUDE_BROWSER_PROFILE || fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-ask-cli-'));
  // The fake engine goes in a folder of its own, not in the profile: a release gives each suite a profile folder that does not exist yet.
  fs.mkdirSync(os.tmpdir(), { recursive: true });
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-ask-cli-bin-'));
  const fakeGrok = path.join(binDir, 'fake-grok.cmd'); // (found, never run: the turn below is replaced)
  fs.writeFileSync(fakeGrok, ['@exit /b 0', ''].join('\r\n'));
  const app = await electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_TEST_BACKGROUND: '1', LUMEN_GROK_BIN: fakeGrok, LUMEN_GROK_SIDEBAR: '1' },
  });
  try {
    await app.evaluate(() => global.__settings.backend.set('sidebarNewChat', false));
    const ui = await app.firstWindow({ timeout: 90000 });
    await ui.waitForSelector('.tab');
    // The fake Grok turn: asks through the real MCP path. mode 'pick': waits for the card's pick and says what it got. 'hold': after the engine
    // is told "waiting" it keeps the reply running until it is stopped. 'after': the next turn, which only records its prompt.
    await app.evaluate(() => {
      const agent = global.__agent;
      global.__cli = { result: null, mode: 'pick', modes: [], turns: [], stopped: 0 };
      agent.grokBuildTurn = async (_m, turnPrompt, _i, signal, emit) => {
        global.__cli.turns.push(String(turnPrompt));
        const mode = global.__cli.modes.length ? global.__cli.modes.shift() : global.__cli.mode;
        const hold = async () => { await new Promise((done) => { if (signal.aborted) done(); else signal.addEventListener('abort', done, { once: true }); }); global.__cli.stopped++; global.__fakeEngine = null; };
        if (mode === 'plain-hold') { emit({ type: 'text', text: 'Working on the other thing.' }); await hold(); return; }
        if (mode === 'after') { emit({ type: 'text', text: 'Thanks, noted.' }); return; }
        global.__fakeEngine = { owns: (t) => t === 'ask-cli-tag', kind: 'grokbuild', active: { emit, signal, scope: agent.runScope } };
        const mk = () => ({ engine: 'ask-cli-tag', approvedHosts: new Set(), clientName: 'Grok', controller: new AbortController() });
        const own = global.__keepSession ? (global.__own ||= mk()) : mk(); // (a kept process: one MCP session over several turns)
        const r = await global.__mcpCallTool('ask_user', { questions: [{ question: global.__cli.q || 'How did you hear about Generate?', options: ['Word of mouth', 'COE website', 'Instagram'] }] }, own);
        if (mode === 'recall') { global.__cli.recall = (r.content || []).map((b) => b.text).join(' ') || '(empty)'; global.__fakeEngine = null; emit({ type: 'text', text: 'ok' }); return; }
        global.__cli.result = (r.content || []).map((b) => b.text).join(' ');
        if (mode === 'hold') { await hold(); return; }
        emit({ type: 'text', text: `Got it: ${global.__cli.result.includes('Word of mouth') ? 'Word of mouth' : 'nothing'}.` });
        global.__fakeEngine = null;
      };
    });
    const picked = await waitFor(() => ui.evaluate(async () => {
      const sel = document.getElementById('model');
      if (![...sel.options].some((o) => o.value === 'grokbuild:default')) { await window.assistant.getModels?.(); return false; }
      sel.value = 'grokbuild:default';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }), 20000);
    check('Grok Build is picked', picked === true && (await waitFor(async () => (await ui.evaluate(() => window.assistant.getSettings())).model === 'grokbuild:default', 5000)), picked);
    await ui.evaluate(() => document.getElementById('toggle-sidebar').click());

    // ---- A
    await ui.fill('#prompt', 'fill in my form');
    await ui.press('#prompt', 'Enter');
    const card = await waitFor(() => ui.evaluate(() => !!document.querySelector('#messages .ask-card .ask-opt')));
    check('A: the card shows while the CLI reply waits on it', card === true, 'no card');
    await ui.evaluate(() => [...document.querySelectorAll('#messages .ask-card .ask-opt')].find((b) => b.textContent === 'Word of mouth').click());
    const got = await waitFor(() => app.evaluate(() => global.__cli.result), 8000);
    check('A: the pick reached the waiting ask_user call as its result', /Word of mouth/.test(got || ''), got);
    await sleep(500);
    const info = await ui.evaluate(() => ({
      queued: document.querySelectorAll('#messages .queued-bubble').length,
      users: [...document.querySelectorAll('#messages .msg.user')].map((m) => m.textContent),
    }));
    check('A: no queued message was made from the pick', info.queued === 0 && info.users.length === 1, JSON.stringify(info));
    check('A: the reply went on and finished', await waitFor(() => ui.evaluate(() => /Got it: Word of mouth/.test(document.getElementById('messages').textContent) && !document.getElementById('send').classList.contains('stop')), 8000), 'no');

    // ---- B
    await app.evaluate(() => { global.__cli.mode = 'hold'; global.__cli.result = null; global.__approvalWaitMs = 300; });
    await ui.fill('#prompt', 'and another form');
    await ui.press('#prompt', 'Enter');
    const told = await waitFor(() => app.evaluate(() => global.__cli.result), 15000);
    check('B: past the limit the engine is told the card is waiting', /Waiting for the user/.test(told || ''), told);
    await app.evaluate(() => { global.__cli.mode = 'after'; });
    await ui.evaluate(() => [...document.querySelectorAll('#messages .ask-card')].at(-1).querySelector('.ask-opt[data-label="COE website"]').click());
    const sent = await waitFor(() => ui.evaluate(() => [...document.querySelectorAll('#messages .msg.user')].some((m) => /COE website/.test(m.textContent))), 15000);
    const st = await ui.evaluate(() => ({ queued: document.querySelectorAll('#messages .queued-bubble').length, users: [...document.querySelectorAll('#messages .msg.user')].map((m) => m.textContent.slice(0, 80)) }));
    check('B: the pick stopped the held reply', Boolean(await waitFor(() => app.evaluate(() => global.__cli.stopped), 10000)), 'not stopped');
    check('B: the pick went out as the next message, not queued', sent === true && st.queued === 0, JSON.stringify(st));
    check('B: the next turn got the pick', Boolean(await waitFor(() => app.evaluate(() => global.__cli.turns.some((t) => /COE website/.test(t))), 10000)), 'no');

    // ---- D: the card's own wait runs out (the AI is told it has not answered) while that reply keeps running: the pick still stops it, as in B.
    await app.evaluate(() => { global.__approvalWaitMs = 0; global.__agent.askWaitMs = 600; global.__cli.modes = ['hold', 'after']; global.__cli.result = null; global.__cli.stopped = 0; global.__cli.turns = []; });
    await ui.fill('#prompt', 'a third form');
    await ui.press('#prompt', 'Enter');
    check('D: the wait ran out and the AI was told', /has not answered yet/.test((await waitFor(() => app.evaluate(() => global.__cli.result), 10000)) || ''), 'no');
    await ui.evaluate(() => [...document.querySelectorAll('#messages .ask-card')].at(-1).querySelector('.ask-opt[data-label="Instagram"]').click());
    check('D: the pick stopped that reply and went out as the next message', Boolean(await waitFor(() => app.evaluate(() => global.__cli.stopped === 1 && global.__cli.turns.some((t) => /Instagram/.test(t))), 10000)), JSON.stringify(await app.evaluate(() => global.__cli)));
    await waitFor(() => ui.evaluate(() => !document.getElementById('send').classList.contains('stop')), 10000);

    // ---- C: an OLD card (its wait ran out and its reply ended; still clickable). The user asks something else, that reply runs, and then the old
    // card is clicked: it is an ordinary message. It must queue behind the new reply and never stop it.
    await app.evaluate(() => { global.__cli.modes = ['pick', 'plain-hold', 'after']; global.__cli.result = null; global.__cli.stopped = 0; global.__cli.turns = []; });
    await ui.fill('#prompt', 'a fourth form');
    await ui.press('#prompt', 'Enter');
    await waitFor(() => app.evaluate(() => global.__cli.result), 10000);
    await waitFor(() => ui.evaluate(() => !document.getElementById('send').classList.contains('stop')), 10000);
    await ui.fill('#prompt', 'never mind, summarise this page instead');
    await ui.press('#prompt', 'Enter');
    await waitFor(() => app.evaluate(() => global.__cli.turns.length === 2), 10000);
    await ui.evaluate(() => [...document.querySelectorAll('#messages .ask-card')].at(-1).querySelector('.ask-opt[data-label="Instagram"]').click());
    await sleep(1500);
    const c = await ui.evaluate(() => ({ running: document.getElementById('send').classList.contains('stop'), queued: [...document.querySelectorAll('#messages .queued-bubble')].map((b) => b.textContent.slice(0, 60)) }));
    check('C: the pick of an old card did not stop the unrelated reply', c.running === true && (await app.evaluate(() => global.__cli.stopped)) === 0, JSON.stringify(c));
    check('C: it is queued like any typed message', c.queued.length === 1 && /Instagram/.test(c.queued[0]), JSON.stringify(c));
    await app.evaluate(() => global.__agent.stop());
    await waitFor(() => ui.evaluate(() => !document.getElementById('send').classList.contains('stop')), 10000);

    // ---- G-3: an abandoned card. The engine's limit passes (it is told "waiting") and that reply ends; the call stays parked in main. The user
    // sends something else, that reply runs, and then the old card is clicked: an ordinary message, it must not stop the unrelated reply.
    await app.evaluate(() => { global.__agent.askWaitMs = 0; global.__approvalWaitMs = 300; global.__cli.modes = ['pick', 'plain-hold', 'after']; global.__cli.result = null; global.__cli.stopped = 0; global.__cli.turns = []; });
    await ui.fill('#prompt', 'a fifth form');
    await ui.press('#prompt', 'Enter');
    await waitFor(() => app.evaluate(() => global.__cli.result), 10000);
    await waitFor(() => ui.evaluate(() => !document.getElementById('send').classList.contains('stop')), 10000);
    await ui.fill('#prompt', 'summarise this page instead');
    await ui.press('#prompt', 'Enter');
    await waitFor(() => app.evaluate(() => global.__cli.turns.length === 2), 10000);
    await ui.evaluate(() => [...document.querySelectorAll('#messages .ask-card')].at(-1).querySelector('.ask-opt[data-label="Instagram"]').click());
    await sleep(1500);
    const g3 = await ui.evaluate(() => ({ running: document.getElementById('send').classList.contains('stop'), queued: [...document.querySelectorAll('#messages .queued-bubble')].map((b) => b.textContent.slice(0, 60)) }));
    check('G-3: the pick of an abandoned card did not stop the unrelated reply', g3.running === true && (await app.evaluate(() => global.__cli.stopped)) === 0, JSON.stringify(g3));
    check('G-3: it is queued like any typed message', g3.queued.some((q) => /→ Instagram/.test(q)), JSON.stringify(g3));
    await app.evaluate(() => global.__agent.stop());
    await waitFor(() => ui.evaluate(() => !document.getElementById('send').classList.contains('stop')), 10000);
    await sleep(1000);

    // ---- G-4: the AI gets the pick one way only. The limit passes, the reply ends, the pick is sent as a message; the next turn calls the same
    // ask_user again in the same MCP session (a kept process): it must not get the pick as the tool's result too.
    await app.evaluate(() => { global.__keepSession = true; global.__cli.q = 'Which campus are you on?'; global.__cli.modes = ['pick', 'recall']; global.__cli.result = null; global.__cli.recall = null; global.__cli.turns = []; });
    await ui.fill('#prompt', 'a sixth form');
    await ui.press('#prompt', 'Enter');
    await waitFor(() => app.evaluate(() => global.__cli.result), 10000);
    await waitFor(() => ui.evaluate(() => !document.getElementById('send').classList.contains('stop')), 10000);
    await sleep(300);
    await ui.evaluate(() => [...document.querySelectorAll('#messages .ask-card')].at(-1).querySelector('.ask-opt[data-label="COE website"]').click());
    const recall = await waitFor(() => app.evaluate(() => global.__cli.recall), 10000);
    check('G-4: the next turn got the pick as a message', Boolean(await app.evaluate(() => global.__cli.turns.some((t) => /COE website/.test(t)))), 'no');
    check('G-4: the same ask_user called again is not handed the pick as a tool result too', Boolean(recall) && !/COE website/.test(recall), recall);
  } catch (err) {
    failures++;
    failures++;
    console.log(`FAIL  the suite threw  -> ${err?.stack || err}`);
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(binDir, { recursive: true, force: true });
    if (!process.env.CLAUDE_BROWSER_PROFILE) fs.rmSync(profile, { recursive: true, force: true });
  }
  console.log(failures ? `\n${failures} failed` : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
