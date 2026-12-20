// AI engine start and run-loop robustness (plain Node, fake spawn, no real CLI, no account):
//  - Grok Build, Antigravity and Codex say a thrown spawn failure in words (never "spawn UNKNOWN [lumen-start:...]") and free the run's gate entry
//  - Claude Code closes a built-in tool's row under the id it was opened with
//  - a late approval request after Stop shows no card
//  - a Claude Code follow-up does not take the slot of a newer run
//  - an OpenAI-style call cut off by the output limit is a max_tokens turn
//  - a helper that is stopped while it waits for a read slot never reads
//  - a throwing handler in Antigravity's / Claude Code's stdout reader is not an uncaught exception
require('../helpers/_tmp-cleanup');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { PassThrough, Writable } = require('stream');
const cc = require('../../src/ai/claude-code');
const cx = require('../../src/ai/codex');
const gb = require('../../src/ai/grok-build');
const ag = require('../../src/ai/antigravity');
const providers = require('../../src/ai/providers');
const S = require('../../src/ai/subagents');
const { Agent } = require('../../src/ai/agent');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const coded = (message, code) => Object.assign(new Error(message), { code });
const noWait = async () => {};

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-robust-'));
  const exe = path.join(tmp, 'cli.exe');
  fs.writeFileSync(exe, 'x');
  fs.utimesSync(exe, new Date(Date.now() - 3600e3), new Date(Date.now() - 3600e3));

  // ---- 1) a spawn Node throws (UNKNOWN while the CLI updates), still failing after the retries
  const throwing = () => { throw coded('spawn UNKNOWN', 'UNKNOWN'); };
  const gateOf = () => { const g = { opened: 0, closed: [], open() { g.opened++; return { mcpUrl: 'http://127.0.0.1:1/mcp', mcpToken: 't', hookUrl: 'x' }; }, close(tag) { g.closed.push(tag); }, armed: () => true, listed: () => true }; return g; };
  const plain = (events) => {
    const err = events.find((e) => e.type === 'error');
    return { err, ok: Boolean(err) && /didn.t start \(it may have just updated\)/.test(err.text) && !/spawn UNKNOWN|lumen-start/.test(err.text) };
  };
  {
    const gate = gateOf();
    const eng = new gb.GrokBuildEngine({ userData: tmp, gate: async () => gate, spawn: throwing, startWait: noWait, argsFor: () => [] });
    const events = [];
    let out;
    try { out = await eng.attempt({ bin: exe, gate, home: tmp, dir: tmp, promptFile: path.join(tmp, 'p.md'), sessionId: 's1', resume: false, systemPrompt: '', model: 'm', maxTurns: 3, signal: new AbortController().signal, emit: (e) => events.push(e) }); } catch (err) { out = { threw: err.message }; }
    const p = plain(events);
    check('Grok Build: a thrown start failure is said in words, as a failed turn', !out.threw && out.failed === true && p.ok, JSON.stringify({ out, events }));
    check('Grok Build: the failed start frees the run\'s gate entry', gate.opened === 1 && gate.closed.length === 1, JSON.stringify(gate.closed));
  }
  {
    const gate = gateOf();
    const eng = new ag.AntigravityEngine({ userData: tmp, gate: async () => gate, spawn: throwing, startWait: noWait, argsFor: () => [] });
    const events = [];
    let out;
    const tag = 'tag-agy';
    gate.open();
    try { out = await eng.attempt({ bin: exe, gate, gateRun: {}, tag, home: tmp, argv: [], folder: tmp, sessionId: 's1', resume: false, model: 'm', signal: new AbortController().signal, emit: (e) => events.push(e) }); } catch (err) { out = { threw: err.message }; }
    const p = plain(events);
    check('Antigravity: a thrown start failure is said in words, as a failed turn', !out.threw && out.failed === true && p.ok, JSON.stringify({ out, events }));
    check('Antigravity: the failed start frees the run\'s gate entry', gate.closed.includes(tag), JSON.stringify(gate.closed));
  }
  {
    const gate = gateOf();
    const eng = new cx.CodexEngine({ userData: tmp, gate: async () => gate, spawn: throwing, startWait: noWait });
    const events = [];
    let out;
    try { out = await eng.attempt({ spec: { command: exe, args: [] }, gate, gateRun: {}, tag: 'tag-cx', home: tmp, userHome: tmp, dir: tmp, argv: [], input: '', sessionId: 's1', resume: false, model: 'm', signal: new AbortController().signal, emit: (e) => events.push(e) }); } catch (err) { out = { threw: err.message }; }
    const p = plain(events);
    check('Codex: a thrown start failure is said in words, as a failed turn', !out.threw && out.failed === true && p.ok, JSON.stringify({ out, events }));
  }

  // ---- 2) Claude Code: a built-in tool whose result never came is closed under the id it was opened with
  {
    const gate = { open: () => ({ mcpUrl: 'http://127.0.0.1:5555/mcp', mcpToken: 'tok', hookUrl: 'x' }), close: () => {} };
    const spawn = (_file, argv) => {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.exitCode = null;
      child.pid = 4242;
      const session = argv.includes('--session-id') ? argv[argv.indexOf('--session-id') + 1] : 'sess';
      const out = (obj) => child.stdout.write(`${JSON.stringify(obj)}\n`);
      child.stdin = new Writable({
        write(_c, _e, cb) {
          setImmediate(() => {
            out({ type: 'system', subtype: 'init', session_id: session, mcp_servers: [{ name: 'lumen', status: 'connected' }] });
            out({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_01Abc', name: 'Bash', input: { command: 'ls' } }], usage: { input_tokens: 1, output_tokens: 1 } } });
            out({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }], usage: { input_tokens: 1, output_tokens: 1 } } });
            out({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: session, total_cost_usd: 0.01, usage: { input_tokens: 1, output_tokens: 1 } });
          });
          cb();
        },
      });
      return child;
    };
    const eng = new cc.ClaudeCodeEngine({ userData: tmp, mcpCommand: () => ({ command: 'b', args: [], env: {} }), ensureServer: () => {}, gate: async () => gate, spawn, kill: (c) => { c.exitCode = 0; setImmediate(() => c.emit('close', 0)); }, retryDelayMs: 10, startWait: noWait });
    eng.bin = exe;
    const prev = process.env.LUMEN_CLAUDE_BIN;
    process.env.LUMEN_CLAUDE_BIN = exe;
    const events = [];
    await eng.run({ prompt: 'ls', sessionId: '00000000-0000-4000-8000-000000000002', resume: false, systemPrompt: 'SYS', fullAccess: true, signal: new AbortController().signal, emit: (e) => events.push(e) });
    if (prev === undefined) delete process.env.LUMEN_CLAUDE_BIN; else process.env.LUMEN_CLAUDE_BIN = prev;
    eng.dispose();
    const opened = events.find((e) => e.type === 'tool' && e.name === 'Bash');
    const closed = events.find((e) => e.type === 'tool_done' && opened && e.id === opened.id);
    check('Claude Code: the row closed when the reply ends has the id it was opened with', Boolean(opened) && Boolean(closed), JSON.stringify(events.filter((e) => /^tool/.test(e.type))));
  }

  // ---- 3) a late approval request after Stop: no card, no registered entry, a rejection
  {
    const agent = new Agent({ activeTab: () => null, listTabs: () => [], noTabReason: () => '' }, () => null, () => ({}));
    const ctrl = new AbortController();
    ctrl.abort();
    const events = [];
    let rejected = null;
    await Promise.race([agent.askApproval('example.com', (e) => events.push(e), ctrl.signal).catch((err) => { rejected = err; }), sleep(300)]); // (a promise that never settles is the bug)
    check('askApproval after Stop: rejects as an abort, shows no card, registers nothing', Boolean(rejected) && !events.length && agent.pendingApprovals.size === 0, JSON.stringify({ rejected: String(rejected), events, size: agent.pendingApprovals.size }));
  }

  // ---- 4) a follow-up waiting on the last run does not replace a newer run's slot
  {
    const agent = new Agent({ activeTab: () => null, listTabs: () => [], noTabReason: () => '' }, () => null, () => ({}));
    const messages = [];
    messages.settings = { model: 'claude-opus-5-5' };
    let release;
    const previous = { promise: new Promise((r) => { release = r; }), controller: new AbortController() };
    agent.runs.set(messages, previous);
    const newer = { promise: Promise.resolve(), controller: new AbortController() };
    let ran = false;
    const follow = agent.claudeFollowUp(messages, { engine: { run: async () => { ran = true; return {}; } }, proc: { exited: false }, spawn: {}, emit: () => {}, scope: null });
    agent.runs.set(messages, newer); // the user's message registered its run while the follow-up waited
    release();
    await follow;
    check('follow-up: a newer run keeps the chat\'s slot and the follow-up does not start', agent.runs.get(messages) === newer && !ran, JSON.stringify({ ran }));
  }

  // ---- 5) an OpenAI-style call cut off by the output limit is a max_tokens turn, not a tool call with empty input
  {
    const client = (finish) => ({ chat: { completions: { create: async () => (async function* () {
      yield { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'find', arguments: '{"query":"half' } }] } }] };
      yield { choices: [{ delta: {}, finish_reason: finish }] };
    })() } } });
    const turn = (finish) => providers.streamTurn({ provider: 'openai', model: 'gpt-x', apiKey: 'k', system: 's', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], tools: [], signal: new AbortController().signal, emit: () => {}, client: client(finish) });
    const cut = await turn('length');
    check('a tool call cut off by the length limit ends the turn as max_tokens', cut.stop_reason === 'max_tokens', JSON.stringify(cut));
    const bad = await turn('tool_calls');
    check('a malformed call that was not cut off stays a tool call', bad.stop_reason === 'tool_use', JSON.stringify(bad));
  }

  // ---- 6) a helper stopped while it waits for a read slot never reads
  {
    const limited = S.createLimiter(1);
    const first = limited(1, () => sleep(60));
    const ctrl = new AbortController();
    let ran = false;
    const waiter = limited(1, async () => { ran = true; }, ctrl.signal).catch((err) => err);
    ctrl.abort();
    const err = await waiter;
    await first;
    await sleep(10);
    check('limiter: a waiter that is aborted leaves the queue and never runs', err instanceof Error && !ran, String(err));
    let later = false;
    await limited(1, async () => { later = true; });
    check('limiter: the slot still frees for the next caller', later);
    // a helper whose time limit passes during a slow tool call is reported on time
    const t0 = Date.now();
    const result = await S.runHelper({ n: 1, task: 't', tools: [], timeMs: 80, turn: async () => ({ content: [{ type: 'tool_use', id: 'u1', name: 'read_urls', input: { urls: ['https://a.test'] } }], stop_reason: 'tool_use', usage: {} }), exec: () => sleep(1500).then(() => 'late') });
    check('runHelper: the time limit is reported when it passes, not when the slow read ends', result.status === 'timeout' && Date.now() - t0 < 1000, JSON.stringify({ result, ms: Date.now() - t0 }));
  }

  // ---- 7) a throwing handler in the stdout reader is not an uncaught exception
  {
    const stream = new PassThrough();
    let seen = 0;
    ag.readLines(stream, () => { seen++; throw new Error('handler blew up'); });
    let uncaught = null;
    const onUncaught = (err) => { uncaught = err; };
    process.once('uncaughtException', onUncaught);
    stream.write('{"a":1}\n{"b":2}\n');
    await sleep(20);
    process.removeListener('uncaughtException', onUncaught);
    check('Antigravity reader: a handler that throws is contained (no uncaught exception) and the stream is then ignored', !uncaught && seen === 1, String(uncaught));
  }

  // ---- 8) Stop during the "updating, waiting a moment" retries: stopped, not "didn't start"
  {
    const mk = () => { const ctrl = new AbortController(); return { ctrl, wait: async () => { ctrl.abort(); } }; };
    const sayless = (events, out, name, gate) => {
      check(name + ': Stop during the start retries is a stop, with no start-failure error', out.stopped === true && !out.failed && !events.some((e) => e.type === 'error'), JSON.stringify({ out, events }));
    };
    {
      const gate = gateOf(); const { ctrl, wait } = mk(); const events = [];
      const eng = new gb.GrokBuildEngine({ userData: tmp, gate: async () => gate, spawn: throwing, startWait: wait, argsFor: () => [] });
      const out = await eng.attempt({ bin: exe, gate, home: tmp, dir: tmp, promptFile: path.join(tmp, 'p.md'), sessionId: 's1', resume: false, systemPrompt: '', model: 'm', maxTurns: 3, signal: ctrl.signal, emit: (e) => events.push(e) }).catch((err) => ({ threw: err.message }));
      sayless(events, out, 'Grok Build');
      check('Grok Build: the gate entry is freed after that stop', gate.closed.length === 1, JSON.stringify(gate.closed));
    }
    {
      const gate = gateOf(); const { ctrl, wait } = mk(); const events = [];
      const eng = new ag.AntigravityEngine({ userData: tmp, gate: async () => gate, spawn: throwing, startWait: wait, argsFor: () => [] });
      const out = await eng.attempt({ bin: exe, gate, gateRun: {}, tag: 'tag-agy2', home: tmp, argv: [], folder: tmp, sessionId: 's1', resume: false, model: 'm', signal: ctrl.signal, emit: (e) => events.push(e) }).catch((err) => ({ threw: err.message }));
      sayless(events, out, 'Antigravity');
      check('Antigravity: the gate entry is freed after that stop', gate.closed.includes('tag-agy2'), JSON.stringify(gate.closed));
    }
    {
      const gate = gateOf(); const { ctrl, wait } = mk(); const events = [];
      const eng = new cx.CodexEngine({ userData: tmp, gate: async () => gate, spawn: throwing, startWait: wait });
      const out = await eng.attempt({ spec: { command: exe, args: [] }, gate, gateRun: {}, tag: 'tag-cx2', home: tmp, userHome: tmp, dir: tmp, argv: [], input: '', sessionId: 's1', resume: false, model: 'm', signal: ctrl.signal, emit: (e) => events.push(e) }).catch((err) => ({ threw: err.message }));
      sayless(events, out, 'Codex');
    }
  }

  // ---- 9) Claude Code: a handler that throws inside the stdout reader ends the run as a failure quickly (not at the watchdog)
  {
    const gate = { open: () => ({ mcpUrl: 'http://127.0.0.1:5555/mcp', mcpToken: 'tok', hookUrl: 'x' }), close: () => {} };
    const spawn = () => {
      const child = new EventEmitter();
      child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.exitCode = null; child.pid = 4343;
      child.stdin = new Writable({ write(_c, _e, cb) { setImmediate(() => { const line = JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } } }) + String.fromCharCode(10); child.stdout.write(line.repeat(5)); }); cb(); } });
      return child;
    };
    let kills = 0;
    const eng = new cc.ClaudeCodeEngine({ userData: tmp, mcpCommand: () => ({ command: 'b', args: [], env: {} }), ensureServer: () => {}, gate: async () => gate, spawn, kill: (c) => { kills++; c.exitCode = 1; setImmediate(() => c.emit('close', 1)); }, retryDelayMs: 10, startWait: noWait, watchdogMs: 60000 });
    eng.bin = exe;
    const prev = process.env.LUMEN_CLAUDE_BIN;
    process.env.LUMEN_CLAUDE_BIN = exe;
    const events = [];
    const t0 = Date.now();
    const out = await Promise.race([eng.run({ prompt: 'x', sessionId: '00000000-0000-4000-8000-000000000003', resume: false, systemPrompt: 'SYS', signal: new AbortController().signal, emit: (e) => { if (e.type === 'text') throw new Error('emit blew up'); events.push(e); } }), sleep(5000).then(() => ({ hung: true }))]);
    if (prev === undefined) delete process.env.LUMEN_CLAUDE_BIN; else process.env.LUMEN_CLAUDE_BIN = prev;
    eng.dispose();
    check('Claude Code reader: five throwing lines end the child once, and the message is plain', kills === 1 && /Lumen lost track of this reply/.test(events.find((e) => e.type === 'error')?.text || ''), JSON.stringify({ kills, events }).slice(0, 300));
    check('Claude Code reader: a handler that throws ends the run as a failure within seconds', !out.hung && out.failed === true && Date.now() - t0 < 4000, JSON.stringify({ out, ms: Date.now() - t0 }).slice(0, 300));
  }

  {
    const stream = new PassThrough();
    let reports = 0;
    let seen = 0;
    ag.readLines(stream, () => { seen++; throw new Error('x'); }, null, () => { reports++; });
    stream.write(('{"a":1}' + String.fromCharCode(10)).repeat(5));
    await sleep(20);
    stream.write('{"a":1}' + String.fromCharCode(10));
    await sleep(20);
    check('Antigravity reader: many throwing lines give one report and the rest are ignored', reports === 1 && seen === 1, JSON.stringify({ reports, seen }));
  }

  console.log(failures ? `${failures} FAILED` : 'ALL PASS');
  process.exit(failures ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
