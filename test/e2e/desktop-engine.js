// [desktop apps] A command-line engine's desktop calls while the user has the app, through Lumen's own MCP path (features/ai-agents.js
// mcpCallToolFor) with a stand-in engine: the call is answered before the engine's limit and kept, the same call written with its keys in
// another order joins it, a changed one is refused (so Resume cannot run two), and a kept call dies with its reply. No real CLI, model or
// program. Hidden Lumen, throwaway profile. Windows and macOS.
// Run: node scripts/test/e2e-lock.js run -- node test/e2e/desktop-engine.js
require('../helpers/_tmp-cleanup');
if (process.platform !== 'win32' && process.platform !== 'darwin') { console.log('SKIP  desktop apps run on Windows and macOS only'); process.exit(0); }
const { _electron: electron } = require('playwright-core');
const fs = require('fs');
const os = require('os');
const path = require('path');

const J = JSON.stringify;

(async () => {
  let failures = 0;
  const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 600)}`}`); };
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'de-profile-'));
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
      global.__approvalWaitMs = 1500; // (stands in for the engine's time limit)
      const w = global.__desktop.wired();
      w.settings.setMaster(true);
      const exe = process.platform === 'darwin' ? '/Applications/Fake.app/Contents/MacOS/Fake' : 'C:\\Fake\\Fake.exe';
      w.settings.allow(exe, 'Fake CAD');
      const sent = [];
      w.controller.client().call = async (cmd) => { sent.push(cmd); return cmd === 'apps' ? { apps: [{ hwnd: 1, pid: 999999, start: 1, proc: 'Fake', title: 'Part1', exe, description: 'Fake CAD' }] } : { tree: { t: 'ControlType.Window', n: 'F', i: 'e1' }, foreground: true }; };
      const agent = global.__agent;
      agent.askApproval = async () => true; // (the cards an acting call may ask for are not what is tested here)
      const engine = { kind: 'antigravity', active: null, owns: (id) => id === 'fake-engine', claimStep: () => null, callBegin() {}, callEnd() {} };
      global.__fakeEngine = engine;
      const session = { engine: 'fake-engine', approvedHosts: new Set(), clientName: 'Antigravity', controller: new AbortController() };
      global.__de = {
        sent, w, agent,
        keys: () => sent.filter((c) => c === 'keys').length,
        takeOver: () => { input.under = 999999; input.pressed = true; w.controller._poll(); input.pressed = false; input.under = 0; return w.controller.paused(); },
        // A reply of a chat, running: a real agent.run(), its model turn stood in for by a wait, so its task scope is the one the engine's
        // MCP calls get.
        async reply() {
          const messages = Object.assign([], { settings: { model: 'antigravity:default' } });
          let began;
          const ready = new Promise((r) => { began = r; });
          agent.runTask = async (_m, _t, _text, _i, controller) => {
            engine.active = { signal: controller.signal, scope: [...agent.scopes].pop(), emit: () => {} };
            began();
            await new Promise((r) => controller.signal.addEventListener('abort', r, { once: true }));
          };
          agent.run('use the app', () => {}, [], { messages }).catch(() => {});
          await ready;
          return true;
        },
        async call(input) {
          const r = await global.__mcpCallTool('desktop', input, session);
          return { isError: Boolean(r.isError), text: (r.content || []).map((c) => c.text || '').join('\n') };
        },
      };
    }, path.join(__dirname, '..', '..', 'src'));

    const de = (body, arg) => app.evaluate((_e, [b, a]) => Object.getPrototypeOf(async () => {}).constructor('arg', `const d = global.__de; ${b}`)(a), [body, arg]); // (this test's own code strings)
    const call = (input) => de('return d.call(arg);', input);
    const keys = () => de('return d.keys();');
    const enter = { action: 'press_keys', args: { id: 'w1', keys: 'enter' } };
    const reordered = { args: { keys: 'enter', id: 'w1' }, action: 'press_keys' };
    const PAUSED = /^Paused: the user took over/;

    await de('return d.reply();');
    let r = await call({ action: 'read_app', args: { id: 'w1' } });
    check('the engine\'s call reaches the app', !r.isError && /Fake CAD/.test(r.text), J(r));
    check('taken over', await de('return d.takeOver();'));
    r = await call(enter);
    check('before the engine\'s limit the waiting call says to call again', r.isError && PAUSED.test(r.text), J(r));
    r = await call(reordered);
    check('the same call with its keys in another order joins the waiting one', r.isError && PAUSED.test(r.text), J(r));
    r = await call({ action: 'press_keys', args: { id: 'w1', keys: 'tab' } });
    check('a changed action is refused while one waits', r.isError && /another desktop action in this reply has not answered yet/.test(r.text), J(r));
    await de('return d.w.controller.resume();');
    r = await call(enter);
    check('after Resume the waiting call says to read again, and nothing was sent', r.isError && /Read the app again/.test(r.text) && (await keys()) === 0, J([r, await keys()]));
    r = await call(enter);
    check('the call made after that runs, once', !r.isError && (await keys()) === 1, J([r, await keys()]));

    // a kept call belongs to its reply
    await de('return d.takeOver();');
    r = await call(enter);
    check('waiting again', r.isError && PAUSED.test(r.text), J(r));
    await de('return d.w.controller.stop("banner");');
    await de('return d.reply();'); // the next message, the same MCP session
    r = await call(enter);
    check('after that reply was stopped, the same call in the next one really runs', !r.isError && (await keys()) === 2, J([r, await keys()]));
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
