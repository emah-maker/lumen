// [engine parity] In a real (invisible) window with fake engines and a fake MCP server (nothing real is run or visited): a Lumen-owned CLI run
// (Codex, Claude Code) is offered use_skill when the chat lists skills, and the tools of the MCP servers the user added; both calls go through
// Lumen's MCP path; an outside MCP client gets neither.
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const os = require('os');

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 600)}`}`); };
  const profile = process.env.CLAUDE_BROWSER_PROFILE || fs.mkdtempSync(path.join(os.tmpdir(), 'parity-e2e-profile-'));
  const app = await electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_TEST_BACKGROUND: '1' },
  });
  try {
    const ui = await app.firstWindow({ timeout: 90000 });
    await ui.waitForSelector('.tab');
    const errors = [];
    ui.on('pageerror', (e) => errors.push(e.message));
    // A fake MCP server the user "added": one running tool, always allowed, so its call needs no card.
    await app.evaluate(() => {
      const ext = global.__mcpClient;
      const def = { name: 'fakesrv__echo', description: '[Tool from the MCP server “fakesrv”, which the user added.] Echo', input_schema: { type: 'object', properties: { text: { type: 'string' } } } };
      Object.assign(ext, {
        readyDefs: () => [def],
        tools: async () => ({ defs: [def], failed: [] }),
        isExternal: (n) => n === 'fakesrv__echo',
        lookupTool: (n) => (n === 'fakesrv__echo' ? { id: 'x', server: 'fakesrv', tool: 'echo' } : null),
        isAlwaysAllowed: () => true,
        isReadOnlyPreset: () => false,
        call: async (_n, args) => `echo: ${args.text}`,
      });
    });
    const skills = '<skills>\nThe user saved these skills: ... call use_skill with its name first.\n- weekly-report: The Friday report\n</skills>';
    for (const [model, turn] of [['codex:default', 'codexTurn'], ['claudecode:default', 'claudeCodeTurn']]) {
      const out = await app.evaluate(async (_e, { model, turn, skills }) => {
        const agent = global.__agent;
        agent.messages.settings = { model, adhdMode: true, skillsList: skills };
        const res = {};
        agent[turn] = async (_m, _t, _i, signal, emit) => {
          global.__fakeEngine = { owns: (t) => t === 'parity-tag', active: { emit, signal, scope: agent.runScope } };
          const own = { engine: 'parity-tag', approvedHosts: new Set(), clientName: 'Codex', controller: new AbortController() };
          const outside = { approvedHosts: new Set(), clientName: 'Some other app', controller: new AbortController() };
          const mine = global.__mcpToolsFor(own);
          const theirs = global.__mcpToolsFor(outside);
          res.listed = { skill: mine.includes('use_skill'), server: mine.includes('fakesrv__echo'), outsideSkill: theirs.includes('use_skill'), outsideServer: theirs.includes('fakesrv__echo') };
          const s = await global.__mcpCallTool('use_skill', { name: 'not-a-skill' }, own);
          res.skill = (s.content || []).map((b) => b.text).join(' ');
          const e = await global.__mcpCallTool('fakesrv__echo', { text: 'hi' }, own);
          res.echo = { isError: e.isError, text: (e.content || []).map((b) => b.text).join(' ') };
          const o = await global.__mcpCallTool('fakesrv__echo', { text: 'hi' }, outside);
          res.outside = { isError: o.isError };
        };
        await new Promise((resolve) => agent.run('hello', (ev) => { if (ev.type === 'done') resolve(); }));
        global.__fakeEngine = null;
        return res;
      }, { model, turn, skills });
      const who = model.split(':')[0];
      check(`${who}: the run is offered use_skill and the added server's tool; an outside client neither`, out.listed?.skill && out.listed.server && !out.listed.outsideSkill && !out.listed.outsideServer, JSON.stringify(out.listed));
      check(`${who}: use_skill answers through Lumen's skills`, /No skill named/.test(out.skill || ''), out.skill);
      check(`${who}: the added server's tool runs; an outside client is refused`, out.echo?.isError !== true && /echo: hi/.test(out.echo?.text || '') && out.outside?.isError === true, JSON.stringify([out.echo, out.outside]));
    }
    // [plan mode] A message sent in plan mode on each CLI engine runs (no "works with API models" note), its run is offered propose_plan
    // with readOnlyHint, every acting tool is refused over Lumen's MCP path before it runs, a read goes through, and propose_plan draws the
    // plan card. The next message (not planning) is no longer offered propose_plan, and a call to it is refused.
    for (const [model, turn, kind] of [['claudecode:default', 'claudeCodeTurn', 'claudecode'], ['codex:default', 'codexTurn', 'codex'], ['grokbuild:default', 'grokBuildTurn', 'grokbuild'], ['antigravity:default', 'antigravityTurn', 'antigravity']]) {
      const out = await app.evaluate(async (_e, { model, turn, kind }) => {
        const agent = global.__agent;
        agent.messages.settings = { model };
        const res = { turns: 0, events: [], calls: {} };
        const real = agent[turn];
        agent[turn] = async (_m, _t, _i, signal, emit) => {
          res.turns++;
          global.__fakeEngine = { owns: (t) => t === 'plan-tag', kind, active: { emit, signal, scope: agent.runScope } };
          const own = { engine: 'plan-tag', approvedHosts: new Set(), clientName: kind, controller: new AbortController() };
          res.planning = agent.runScope?.planMode === true;
          res.listed = global.__mcpToolsFor(own).includes('propose_plan');
          for (const [name, args] of [['click', { text: 'Buy' }], ['navigate', { url: 'https://example.com/' }], ['run_script', { code: '1' }], ['list_tabs', {}], ['propose_plan', { title: 'Buy socks', steps: ['Open the shop', 'Add socks to the cart', 'Pay'], sites: ['shop.example.com'], risky_steps: [3] }]]) {
            const r = await global.__mcpCallTool(name, args, own);
            res.calls[name] = { isError: r.isError === true, text: (r.content || []).map((b) => b.text).join(' ').slice(0, 300) };
          }
          global.__fakeEngine = null;
        };
        await new Promise((resolve) => agent.run('buy me socks', (ev) => { res.events.push(ev.type === 'plan' ? { type: 'plan', title: ev.plan?.title } : { type: ev.type, text: ev.text }); if (ev.type === 'done') resolve(); }, [], { plan: true }));
        // the approved plan runs as a message that is not planning
        agent[turn] = async (_m, _t, _i, signal, emit) => {
          global.__fakeEngine = { owns: (t) => t === 'plan-tag', kind, active: { emit, signal, scope: agent.runScope } };
          const own = { engine: 'plan-tag', approvedHosts: new Set(), clientName: kind, controller: new AbortController() };
          res.afterListed = global.__mcpToolsFor(own).includes('propose_plan');
          const r = await global.__mcpCallTool('propose_plan', { title: 'x', steps: ['y'], sites: [] }, own);
          res.afterCall = r.isError === true;
          global.__fakeEngine = null;
        };
        await new Promise((resolve) => agent.run('Run this plan.', (ev) => { if (ev.type === 'done') resolve(); }));
        agent[turn] = real;
        const def = agent.cliPlanToolDefs({ planMode: true })[0];
        res.readOnly = def?.annotations?.readOnlyHint === true;
        return res;
      }, { model, turn, kind });
      const refusal = /Plan mode: propose a plan first/;
      check(`plan (${kind}): the message runs in plan mode, with no "API models only" note`, out.turns === 1 && out.planning && !out.events.some((e) => /works with API models/i.test(e.text || '')), JSON.stringify(out.events));
      check(`plan (${kind}): the run is offered propose_plan, marked read-only`, out.listed && out.readOnly, JSON.stringify(out));
      check(`plan (${kind}): click, navigate and run_script are refused over MCP before they run`, ['click', 'navigate', 'run_script'].every((n) => out.calls[n]?.isError && refusal.test(out.calls[n].text)), JSON.stringify(out.calls));
      check(`plan (${kind}): a read (list_tabs) goes through`, out.calls.list_tabs && !out.calls.list_tabs.isError, JSON.stringify(out.calls.list_tabs));
      check(`plan (${kind}): propose_plan draws the plan card`, !out.calls.propose_plan?.isError && out.events.some((e) => e.type === 'plan' && e.title === 'Buy socks'), JSON.stringify([out.calls.propose_plan, out.events]));
      check(`plan (${kind}): the approved plan's message is not offered propose_plan, and a call to it is refused`, out.afterListed === false && out.afterCall === true, JSON.stringify([out.afterListed, out.afterCall]));
    }
    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await app.close().catch(() => {});
    if (!process.env.CLAUDE_BROWSER_PROFILE) fs.rmSync(profile, { recursive: true, force: true });
  }
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
