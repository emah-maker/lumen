// Plain Node: what keeps a long AI task going while nobody watches ([unattended runs]).
//  - features/keep-awake.js: the computer does not sleep while a run or a background task works, and lets go when the last one ends;
//  - agent.js run(): every sidebar run holds it for exactly as long as it runs;
//  - agent.js claudeCodeTurn: Claude Code that its watchdog ended for going quiet is resumed in the same session (twice at most), instead of
//    the message ending with "Press Retry";
//  - agent.js loop(): a request that is still too long at half the room gets a quarter before the run gives up;
//  - unlimited Max steps is unlimited: no 1000-step ceiling on the API loop, no 100-turn cap on Grok Build, no 60-step cap on background tasks.
// No Electron, no network, no model.
const keepAwake = require('../../src/features/keep-awake');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${detail}`}`); };
const J = (v) => JSON.stringify(v);

function keepAwakeUnits() {
  const log = [];
  let next = 1;
  const started = new Set();
  const blocker = {
    start: (type) => { const id = next++; started.add(id); log.push(`start:${type}`); return id; },
    isStarted: (id) => started.has(id),
    stop: (id) => { started.delete(id); log.push(`stop:${id}`); },
  };
  const timers = [];
  const k = keepAwake.create({ powerSaveBlocker: blocker, setTimer: (fn, ms) => { const t = { fn, ms, unref() {} }; timers.push(t); return t; }, clearTimer: (t) => { t.cleared = true; } });
  const a = k.hold('AI run');
  check('keep-awake: the first holder starts one blocker, against system sleep only (the screen still sleeps)', J(log) === '["start:prevent-app-suspension"]' && k.state().blocking, J(log));
  const b = k.hold('Background task: report');
  check('keep-awake: a second holder adds no second blocker', log.length === 1 && k.state().held === 2, J(k.state()));
  a();
  check('keep-awake: one holder letting go keeps the block for the other', log.length === 1 && k.state().blocking && J(k.state().reasons) === '["Background task: report"]', J(k.state()));
  a();
  check('keep-awake: letting go twice is harmless', k.state().held === 1, J(k.state()));
  b();
  check('keep-awake: the last holder letting go stops the blocker', J(log) === '["start:prevent-app-suspension","stop:1"]' && !k.state().blocking, J(log));
  const c = k.hold('stuck');
  const t = timers.at(-1);
  check(`keep-awake: a holder that never lets go is dropped after ${keepAwake.MAX_HOLD_MS / 3600000} h`, t.ms === keepAwake.MAX_HOLD_MS, String(t.ms));
  t.fn();
  check('keep-awake: ...and the block ends then', !k.state().blocking && k.state().held === 0, J(k.state()));
  c();
}

async function runHolds() {
  const { Agent } = require('../../src/ai/agent');
  const holds = [];
  const browser = { activeTab: () => null, tabById: () => null, listTabs: () => [], keepAwake: (reason) => { const h = { reason, released: 0 }; holds.push(h); return () => { h.released++; }; } };
  const agent = new Agent(browser, () => null);
  let during = null;
  agent.runOnce = async () => { during = J(holds.map((h) => h.released)); await new Promise((r) => setTimeout(r, 10)); };
  await agent.run('hi', () => {});
  check('run: a sidebar run holds the computer awake while it works', during === '[0]' && holds[0].reason === 'AI run', during);
  check('run: ...and lets go once when it ends', holds.length === 1 && holds[0].released === 1, J(holds));
  agent.runOnce = async () => { throw new Error('boom'); };
  await agent.run('again', () => {}).catch(() => {});
  check('run: a run that fails lets go too', holds.length === 2 && holds[1].released === 1, J(holds));
}

async function stallResume() {
  const { Agent } = require('../../src/ai/agent');
  const agent = new Agent({ activeTab: () => null, tabById: () => null, listTabs: () => [] }, () => null);
  const calls = [];
  let stalls = 2;
  const engine = {
    async run(o) {
      calls.push({ resume: o.resume, sessionId: o.sessionId, prompt: o.prompt });
      if (stalls-- > 0) {
        o.emit({ type: 'error', noFallback: true, text: 'Claude Code stopped responding for 90 seconds, so Lumen ended it. Press Retry to pick up where it left off.', summary: 'Claude Code stopped responding' });
        return { text: calls.length === 1 ? 'Working on it.' : '', sessionId: 'sess-1', failed: true };
      }
      return { text: 'All done.', sessionId: 'sess-1', cost: 0 };
    },
  };
  agent.engineFor = () => engine;
  let finished = null;
  agent.finishClaudeCodeTurn = async (_m, out) => { finished = out; };
  const messages = [{ role: 'user', content: 'do the long task' }];
  messages.settings = { model: 'claudecode:default' };
  const events = [];
  const plan = { routed: { model: 'default', auto: false }, spawn: { sessionId: 'sess-1', resume: false, model: 'default', maxTurns: 0 } };
  await agent.claudeCodeTurn(messages, 'do the long task', [], new AbortController().signal, (e) => events.push(e), { plan, userText: 'do the long task' });
  check('stall: Claude Code that went quiet is resumed in the same session, twice', calls.length === 3 && calls[1].resume === true && calls[1].sessionId === 'sess-1' && calls[2].resume === true, J(calls));
  check('stall: the resume tells it to check what is done before repeating anything', /check what is already done/.test(calls[1].prompt || '') && /do not redo/.test(calls[1].prompt || ''), calls[1]?.prompt);
  check('stall: the user sees a notice per resume, never the "Press Retry" error', events.filter((e) => e.type === 'notice' && /restarted it in the same session/.test(e.text)).length === 2 && !events.some((e) => e.type === 'error'), J(events.map((e) => e.type)));
  check('stall: the reply keeps what it said before the stall', finished && /Working on it\./.test(finished.text) && /All done\./.test(finished.text), J(finished));

  // Three stalls: two resumes, then the error as before.
  const agent2 = new Agent({ activeTab: () => null, tabById: () => null, listTabs: () => [] }, () => null);
  let n = 0;
  agent2.engineFor = () => ({ async run(o) { n++; o.emit({ type: 'error', noFallback: true, text: 'Claude Code stopped responding for 90 seconds, so Lumen ended it.', summary: 'Claude Code stopped responding' }); return { text: '', sessionId: 'sess-2', failed: true }; } });
  agent2.finishClaudeCodeTurn = async () => {};
  const ev2 = [];
  const m2 = [{ role: 'user', content: 'x' }]; m2.settings = { model: 'claudecode:default' };
  await agent2.claudeCodeTurn(m2, 'x', [], new AbortController().signal, (e) => ev2.push(e), { plan: { routed: { model: 'default' }, spawn: { sessionId: 'sess-2', resume: false } }, userText: 'x' });
  check('stall: after two resumes a third stall ends the message with the error, once', n === 3 && ev2.filter((e) => e.type === 'error').length === 1, `${n} runs, ${J(ev2.map((e) => e.type))}`);

  // Stopped by the user: never resumed.
  const agent3 = new Agent({ activeTab: () => null, tabById: () => null, listTabs: () => [] }, () => null);
  let n3 = 0;
  const ctl = new AbortController();
  agent3.engineFor = () => ({ async run(o) { n3++; ctl.abort(); o.emit({ type: 'error', summary: 'Claude Code stopped responding', text: 'x' }); return { text: '', sessionId: 's3', failed: true }; } });
  agent3.finishClaudeCodeTurn = async () => {};
  const m3 = [{ role: 'user', content: 'x' }]; m3.settings = { model: 'claudecode:default' };
  await agent3.claudeCodeTurn(m3, 'x', [], ctl.signal, () => {}, { plan: { routed: { model: 'default' }, spawn: { sessionId: 's3', resume: false } }, userText: 'x' });
  check('stall: a stopped message is never resumed', n3 === 1, String(n3));
}

async function contextScales() {
  const { Agent } = require('../../src/ai/agent');
  const budgets = [];
  const agent = new Agent({ activeTab: () => null, tabById: () => null, listTabs: () => [] }, () => null);
  let fails = 2;
  agent.claudeTurn = async (_m, _s, _e, budget) => {
    budgets.push(budget);
    if (fails-- > 0) { const err = new Error('prompt is too long: 250000 tokens > 200000 maximum'); err.status = 400; throw err; }
    return { role: 'assistant', model: 'claude-opus-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Finished.' }], usage: { input_tokens: 10, output_tokens: 2 } };
  };
  agent.escalateFor = () => null;
  agent.failoverFor = () => null;
  const messages = [{ role: 'user', content: [{ type: 'text', text: 'long task' }] }];
  messages.settings = { model: 'claude-opus-5' };
  const events = [];
  let error = null;
  try { await agent.loop(messages, new AbortController().signal, (e) => events.push(e)); } catch (err) { error = err; }
  const full = budgets[0];
  check('context: too long twice: retried at half, then a quarter of the room, and the task goes on', !error && budgets.length === 3 && Math.abs(budgets[1] - full / 2) <= 1 && Math.abs(budgets[2] - full / 4) <= 1, `${error?.message} ${J(budgets)}`);
  check('context: each cut says so', events.filter((e) => e.type === 'notice' && /oldest messages were left out|most recent steps are kept/.test(e.text)).length === 2, J(events.filter((e) => e.type === 'notice')));
  fails = 3; budgets.length = 0;
  let error2 = null;
  try { await agent.loop(messages, new AbortController().signal, () => {}); } catch (err) { error2 = err; }
  check('context: still too long at a quarter: the run ends with the error (no endless retry)', error2 && budgets.length === 3, `${J(budgets)} ${error2?.message}`);
}

function noCeilings() {
  const gb = require('../../src/ai/grok-build');
  const { RunBudget } = require('../../src/ai/loop-guard');
  const bg = require('../../src/features/background-agents');
  const argv = gb.buildArgs({ promptFile: 'f', sessionId: 's', resume: false, systemPrompt: 'p', cwd: 'c', maxTurns: 0 });
  check('no ceiling: unlimited Max steps gives Grok Build a cap it never reaches (was 100 turns)', argv[argv.indexOf('--max-turns') + 1] === '1000000', argv.join(' '));
  const free = new RunBudget();
  check('no ceiling: an unlimited API run has no last step, at 1000 steps or 100000 (it used to wrap up at 1000)', !free.isFinal(999) && !free.isFinal(100000) && free.stepNote(998) === null, String(free.max));
  check('no ceiling: an unlimited background task has no step cap (was 60), a chosen one is kept as chosen', bg.backgroundStepLimit(0) === 0 && bg.cliMaxTurns(0) === 0 && bg.backgroundStepLimit(500) === 500, '');
}


(async () => {
  keepAwakeUnits();
  await runHolds();
  await stallResume();
  await contextScales();
  noCeilings();
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
