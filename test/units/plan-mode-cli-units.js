// [plan mode] [engine parity] Plan first on the CLI engines (Claude Code, Codex, Grok Build, Antigravity): plain Node, fake engines and
// fake gates only (no real CLI, no network). For each engine: nothing that acts runs before the plan is approved. Lumen's own gate
// (agent.js planCheck) refuses every acting tool of a planning run, whoever calls it; propose_plan is offered to the run (readOnlyHint) and
// draws the card; and the CLI itself runs read-only for that message whatever its access (each engine's run reads scope.planMode).
require('../helpers/_tmp-cleanup');
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('../../src/ai/plan-mode');
const { Agent } = require('../../src/ai/agent');
const cc = require('../../src/ai/claude-code');
const codex = require('../../src/ai/codex');
const grok = require('../../src/ai/grok-build');
const agy = require('../../src/ai/antigravity');
const mcp = require('../../src/automation/mcp');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };
const J = JSON.stringify;
const src = (p) => fs.readFileSync(path.join(__dirname, '..', '..', p), 'utf8');
const tmp = (name) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `plan-cli-${name}-`)));
const valueOf = (argv, flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
const ACTING = [['click', { text: 'Buy' }], ['type_text', { text: 'hi' }], ['navigate', { url: 'https://shop.example.com/' }], ['open_tab', { url: 'https://shop.example.com/' }], ['run_script', { code: '1' }], ['fill_form', { fields: [] }], ['upload_file', { paths: [] }], ['press_key', { key: 'Enter' }], ['sign_in', {}]];

(async () => {
  // ---- Lumen's gate, for each engine's MCP calls (features/ai-agents.js mcpCallToolFor: ensureAllowed with the run's own scope and who)
  {
    const wc = { id: 50, on() {}, off() {}, removeListener() {}, isDestroyed: () => false, getTitle: () => 'shop', getURL: () => 'https://shop.example.com/cart' };
    const browser = {
      activeTab: () => ({ id: 5, webContents: wc }), tabById: (id) => (id === 5 ? { id, webContents: wc } : null), listTabs: () => [{ id: 5, url: wc.getURL(), title: 'shop' }],
      effectiveModel: (m) => m, aiOff: () => false, noTabReason: () => 'none', maxSteps: () => 0, autoApprove: () => false, bypassPermissions: () => false,
      handsOff: () => false, isAiTab: () => false, tabOff: () => false, typingText: () => '', deviceAccess: () => true, profileDir: () => '',
    };
    const agent = new Agent(browser, () => null, () => ({ model: 'codex:default' }));
    agent.closeSignedInTabs = () => {};
    const asked = [];
    agent.askApproval = async (host, emit, signal, opts = {}) => { asked.push(`${opts.action || 'interact'}:${host}`); return true; };
    const signal = new AbortController().signal;
    for (const who of ['Claude', 'Codex', 'Grok', 'Antigravity']) {
      const events = [];
      const emit = (e) => events.push(e);
      const chat = Object.assign([], { settings: { model: 'x' }, planMode: true });
      const scope = { hosts: new Set(), planMode: true, chat };
      const run = (fn) => agent.inTask(5, signal, fn, [], null, scope);
      const refusals = [];
      for (const [name, input] of ACTING) {
        try { await run(() => agent.ensureAllowed(name, emit, signal, { who, input, run: scope })); refusals.push(`${name}: ran`); } catch (err) { if (err.message !== P.PLAN_REFUSAL) refusals.push(`${name}: ${err.message}`); }
      }
      check(`gate (${who}): every acting tool is refused while planning, before any card`, refusals.length === 0 && asked.length === 0, J([refusals, asked]));
      let readOk = true;
      for (const name of ['read_page', 'list_tabs', 'screenshot', 'find', 'propose_plan', 'ask_user']) {
        try { await run(() => agent.ensureAllowed(name, emit, signal, { who, input: {}, run: scope })); } catch (err) { readOk = false; console.log(name, err.message); }
      }
      check(`gate (${who}): reading tools and propose_plan go through`, readOk);
      const answer = await run(async () => { await agent.ensureAllowed('propose_plan', emit, signal, { who, input: {}, run: scope }); return agent.execute('propose_plan', { title: 'Buy socks', steps: ['Open the shop', 'Pay'], sites: ['shop.example.com'], risky_steps: [2] }); });
      const card = events.find((e) => e.type === 'plan');
      check(`gate (${who}): propose_plan draws the plan card and tells the CLI to stop`, card?.plan?.title === 'Buy socks' && J(card.plan.sites) === '["shop.example.com"]' && /Stop here/.test(String(answer)), J([card, answer]));
      let after = '';
      try { await agent.inTask(5, signal, () => agent.execute('propose_plan', { title: 'x', steps: ['y'], sites: [] }), [], null, { hosts: new Set(), chat }); } catch (err) { after = err.message; }
      check(`gate (${who}): once the plan is approved (not planning), propose_plan is refused`, /only for plan mode/.test(after), after);
    }
    const offered = agent.cliPlanToolDefs(Object.assign([], { planMode: true }));
    check('cliPlanToolDefs: propose_plan with readOnlyHint for a planning chat', offered.length === 1 && offered[0].name === 'propose_plan' && offered[0].annotations?.readOnlyHint === true && J(Object.keys(offered[0].input_schema.properties)) === J(Object.keys(P.PLAN_TOOL.input_schema.properties)) && J(offered[0].input_schema.required) === J(P.PLAN_TOOL.input_schema.required), J(offered));
    check('cliPlanToolDefs: nothing for a chat that is not planning, or none', agent.cliPlanToolDefs(Object.assign([], { planMode: false })).length === 0 && agent.cliPlanToolDefs(null).length === 0);
    check('cliAskToolDefs: ask_user is marked read-only (Claude Code\'s plan mode lets it through)', agent.cliAskToolDefs()[0]?.annotations?.readOnlyHint === true);
  }

  // ---- the MCP session serves an extra tool's own annotations (Claude Code's plan mode refuses an MCP tool without readOnlyHint)
  {
    const sent = [];
    const plan = { name: 'propose_plan', description: 'p', input_schema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } };
    const session = mcp.createSession({ tools: [{ name: 'click', description: 'c', input_schema: { type: 'object', properties: {} } }, { name: 'read_page', description: 'r', input_schema: { type: 'object', properties: {} } }], callTool: async () => ({ content: [] }), enabled: () => true, send: (m) => sent.push(m), engine: 'tag', extraTools: () => [plan] });
    await session.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'claude-code' } } });
    await session.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const tools = sent.find((m) => m.id === 2)?.result?.tools || [];
    const by = Object.fromEntries(tools.map((t) => [t.name, t]));
    check('tools/list: propose_plan and read_page carry readOnlyHint, click does not', by.propose_plan?.annotations?.readOnlyHint === true && by.read_page?.annotations?.readOnlyHint === true && !by.click?.annotations, J(tools));
    const unmarked = [...P.PLAN_TOOLS].filter((n) => !mcp.annotationsFor(n) && !['propose_plan', 'ask_user', 'batch', 'delegate', 'research_board'].includes(n));
    check('every page-reading tool a plan may use is served read-only', unmarked.length === 0, J(unmarked));
    check('no acting tool is served read-only', ACTING.every(([n]) => !mcp.annotationsFor(n)), J(ACTING.filter(([n]) => mcp.annotationsFor(n)).map(([n]) => n)));
  }

  // ---- Claude Code: its own plan mode, a process of its own
  {
    const base = { mcpConfig: 'm.json', sessionId: 's', resume: false, systemPrompt: 'p' };
    for (const [label, extra] of [['default', {}], ['work folder', { workDir: tmp('cc-work') }], ['full access', { fullAccess: true }], ['full access + own settings', { fullAccess: true, userSettings: true }]]) {
      const off = cc.buildArgs({ ...base, ...extra });
      const on = cc.buildArgs({ ...base, ...extra, plan: true });
      check(`claude code (${label}): planning runs --permission-mode plan, with ExitPlanMode off`, valueOf(on, '--permission-mode') === 'plan' && on.filter((a) => a === '--permission-mode').length === 1 && /(^|,)ExitPlanMode$/.test(valueOf(on, '--disallowedTools')), J(on));
      check(`claude code (${label}): not planning is unchanged`, valueOf(off, '--permission-mode') !== 'plan' && !off.join(' ').includes('ExitPlanMode'), J(off));
      // the same argv apart from the mode and ExitPlanMode (nothing else is added or dropped)
      const norm = (argv) => {
        const out = argv.map((a, i) => (argv[i - 1] === '--permission-mode' ? 'MODE' : argv[i - 1] === '--disallowedTools' ? a.replace(/,?ExitPlanMode$/, '') : a));
        const i = out.indexOf('--disallowedTools');
        if (i >= 0 && out[i + 1] === '') out.splice(i, 2);
        return J(out);
      };
      check(`claude code (${label}): planning changes nothing else`, norm(on) === norm(off), J([on, off]));
    }
    const full = cc.buildArgs({ ...base, fullAccess: true, plan: true });
    check('claude code (full access): the web tools stay off as well', /^WebFetch,WebSearch,ExitPlanMode$/.test(valueOf(full, '--disallowedTools')), valueOf(full, '--disallowedTools'));
    check('claude code: the full access flags are not changed by planning', valueOf(cc.buildArgs({ ...base, fullAccess: true }), '--permission-mode') === 'bypassPermissions');
    // turn(): a message whose scope is planning takes a process with plan in its key (a kept one without it is not reused)
    const userData = tmp('cc');
    const engine = new cc.ClaudeCodeEngine({ userData, mcpCommand: () => ({ command: 'node', args: [] }), ensureServer: () => {} });
    engine.ensureBin = async () => 'claude';
    const took = [];
    engine.take = async (opts) => { took.push(opts); return null; };
    const emit = () => {};
    const signal = new AbortController().signal;
    await engine.turn({ prompt: 'x', sessionId: 's1', resume: false, systemPrompt: 'p', signal, emit, scope: { planMode: true, chat: [] } });
    await engine.turn({ prompt: 'x', sessionId: 's1', resume: false, systemPrompt: 'p', signal, emit, scope: { planMode: false, chat: [] } });
    check('claude code: a planning message asks for a plan process; the next one does not', took[0]?.plan === true && !took[1]?.plan, J(took));
    check('claude code: plan is part of the kept process\'s key (a planning message never reuses a normal process)', /Boolean\(longMemory\), Boolean\(plan\)\]\)/.test(src('src/ai/claude-code.js')));
    check('agent.js: claudeCodePlan carries plan into the spawn (the warm start matches)', /spawn: \{ \.\.\.\(taskScope\.getStore\(\)\?\.planMode \? \{ plan: true \} : \{\}\)/.test(src('src/ai/agent.js')));
  }

  // ---- Codex: read-only sandbox, its own tools off, never the kept app-server
  {
    const userData = tmp('cx');
    const userHome = tmp('cx-home');
    const engine = new codex.CodexEngine({ userData, gate: async () => null, userHome: () => userHome });
    let warmCalls = 0;
    engine.keepWarm = { run: async () => { warmCalls++; return { text: 'warm' }; }, quiet: async () => {} };
    engine.prepare = async () => ({ spec: { file: 'codex', args: [] }, gate: { open: () => ({ mcpUrl: 'http://127.0.0.1:9/mcp', token: 't' }), close() {} } });
    const attempts = [];
    engine.attempt = async (o) => { attempts.push({ ...o, config: fs.readFileSync(path.join(o.home, 'config.toml'), 'utf8') }); return { text: '' }; };
    const work = tmp('cx-work');
    const signal = new AbortController().signal;
    await engine.run({ prompt: 'x', systemPrompt: 'p', signal, emit: () => {}, scope: { planMode: true, chatId: 7 }, fullAccess: true, workDir: work });
    const a = attempts[0] || {};
    check('codex: a planning message never goes to the kept app-server', warmCalls === 0 && attempts.length === 1, J({ warmCalls, n: attempts.length }));
    check('codex: planning runs the read-only sandbox, even with full access and a work folder', valueOf(a.argv || [], '--sandbox') === 'read-only' && !(a.argv || []).includes('--add-dir') && /sandbox_mode = "read-only"/.test(a.config) && a.fullAccess === false && a.cwd !== work, J({ argv: a.argv, cwd: a.cwd }));
    check('codex: its shell, patch and web search are off for that message', /web_search = "disabled"/.test(a.config) && codex.FULL_ON.length > 0 && codex.FULL_ON.every((k) => new RegExp(`^${k} = false\r?$`, 'm').test(a.config)), a.config);
    await engine.run({ prompt: 'x', systemPrompt: 'p', signal, emit: () => {}, scope: { planMode: false, chatId: 7 }, fullAccess: true });
    check('codex: the approved plan\'s message has the chat\'s usual access again', warmCalls === 1, warmCalls);
  }

  // ---- Grok Build: the lockdown with the terminal denied, never the kept process
  {
    const userData = tmp('gb');
    const engine = new grok.GrokBuildEngine({ userData, gate: async () => null });
    let warmCalls = 0;
    engine.keepWarm = { run: async () => { warmCalls++; return { text: 'warm' }; }, drop: () => {} };
    const preps = [];
    engine.prepare = (o) => { preps.push(o); return Promise.resolve({ bin: null }); };
    const signal = new AbortController().signal;
    await engine.run({ prompt: 'x', sessionId: 's', resume: false, systemPrompt: 'p', signal, emit: () => {}, scope: { planMode: true }, fullAccess: true, workFolder: tmp('gb-work') });
    check('grok build: a planning message never goes to the kept process, and is prepared without full access', warmCalls === 0 && preps[0]?.fullAccess === false, J({ warmCalls, preps }));
    const argv = grok.buildArgs({ promptFile: 'p.json', sessionId: 's', systemPrompt: 'p', cwd: 'c', fullAccess: true, plan: true });
    const denied = argv.flatMap((a, i) => (argv[i - 1] === '--deny' ? [a] : []));
    const allowed = argv.flatMap((a, i) => (argv[i - 1] === '--allow' ? [a] : []));
    check('grok build: planning denies run_terminal_command and allows only Lumen\'s tools, under dontAsk', denied.includes('run_terminal_command') && !allowed.includes('run_terminal_command') && J(allowed) === '["lumen__*","search_tool"]' && valueOf(argv, '--permission-mode') === 'dontAsk' && !argv.includes('--always-approve'), J(argv));
    check('grok build: not planning keeps the user\'s full access', grok.buildArgs({ promptFile: 'p.json', sessionId: 's', systemPrompt: 'p', cwd: 'c', fullAccess: true }).includes('--always-approve'));
    check('grok build: the run passes the scope\'s plan to its argv', /background: this\.background, fullAccess, effort, plan: scope\?\.planMode === true \}/.test(src('src/ai/grok-build.js')));
    await engine.run({ prompt: 'x', sessionId: 's', resume: true, systemPrompt: 'p', signal, emit: () => {}, scope: { planMode: false }, fullAccess: true });
    check('grok build: the approved plan\'s message has the chat\'s usual access again', warmCalls === 1, warmCalls);
  }

  // ---- Antigravity: --sandbox and the deny rules, never the kept process
  {
    const userData = tmp('agy');
    const engine = new agy.AntigravityEngine({ userData, gate: async () => null });
    let warmCalls = 0;
    let dropped = 0;
    engine.keepWarm = { run: async () => { warmCalls++; return { text: 'warm' }; }, dropChat: async () => { dropped++; } };
    const home = tmp('agy-home');
    fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
    const preps = [];
    const opened = [];
    engine.prepare = (o) => { preps.push(o); return Promise.resolve({ bin: 'agy', gate: { open: (tag, id, opts) => { opened.push(opts); return { url: 'http://127.0.0.1:9/mcp', token: 't' }; }, close() {} }, home, folder: home }); };
    const attempts = [];
    engine.attempt = async (o) => { attempts.push(o); return { text: '' }; };
    const signal = new AbortController().signal;
    await engine.run({ prompt: 'x', systemPrompt: 'p', signal, emit: () => {}, scope: { planMode: true }, fullAccess: true, workDir: tmp('agy-work') });
    const a = attempts[0] || {};
    check('antigravity: a planning message never goes to the kept process', warmCalls === 0 && attempts.length === 1, J({ warmCalls, n: attempts.length }));
    check('antigravity: planning runs --sandbox with the deny rules and the hook\'s lockdown, even with full access', (a.argv || []).includes('--sandbox') && !(a.argv || []).includes('--dangerously-skip-permissions') && !(a.argv || []).includes('--add-dir') && preps[0]?.fullAccess === false && opened[0]?.fullAccess === false && a.fullAccess === false, J({ argv: a.argv, preps, opened }));
    await engine.run({ prompt: 'x', systemPrompt: 'p', signal, emit: () => {}, scope: { planMode: false, chatId: 3 }, fullAccess: true });
    check('antigravity: the approved plan\'s message has the chat\'s usual access again', warmCalls === 1 && attempts[1] === undefined, J({ warmCalls, n: attempts.length }));
  }

  // ---- wiring
  {
    const agentSrc = src('src/ai/agent.js');
    check('agent.js: no "plan mode works with API models" refusal is left', !/PLAN_CLI_NOTICE|works with API models/.test(agentSrc));
    check('agent.js: the chat knows it is planning (cliPlanToolDefs reads it)', /messages\.planMode = planning;/.test(agentSrc));
    check('main.js: a CLI run is offered propose_plan with its other extras', /askTools: \(chat\) => \[[^\]]*\.\.\.agent\.cliPlanToolDefs\(chat\)\]/.test(src('src/main.js')));
    const ui = src('src/renderer/plan-mode.js');
    check('the Plan chip and /plan work on every model', !/onCli|plan\.chip\.cli/.test(ui) && /forSend: \(\) => on,/.test(ui));
    check('en.json: the "works with API models" chip text is gone', !/plan\.chip\.cli/.test(src('src/locales/en.json')) && !/Works with API models, not Claude Code/.test(src('src/locales/en.json')));
  }

  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
