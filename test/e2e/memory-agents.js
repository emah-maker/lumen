// [memory] Lumen's saved memory in the command-line engines and background tasks, in a real (invisible) window with stand-in engines (no real CLI is
// ever run: the LUMEN_*_BIN paths name a missing file, and the background task's CLI is test/fixtures/fake-cli.js):
//  - a sidebar run on Claude Code, Codex, Grok Build and Antigravity lists the memory tool, and search returns a saved note;
//  - a save from such a run shows an approval card (no Always): Don't allow saves nothing, Allow saves it;
//  - a background task (an API model, and a Claude Code run through the real MCP bridge) lists the tool with search only, finds the note, can't save;
//  - an outside MCP client neither sees the tool nor can call it;
//  - with Memory off, none of them has it.
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const os = require('os');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 10000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(100); } return v; };

const NOTE = 'My favorite tea is oolong from Taiwan';
const ENGINES = [['claudecode', 'claudeCodeTurn'], ['codex', 'codexTurn'], ['grokbuild', 'grokBuildTurn'], ['antigravity', 'antigravityTurn']];

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 700)}`}`); };
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-e2e-profile-'));
  const cliDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-fakecli-'));
  const fakeCli = path.join(__dirname, '..', 'fixtures', 'fake-cli.js');
  const missing = path.join(cliDir, 'no-such-cli.exe');
  const app = await electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: {
      ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test',
      LUMEN_GROK_SIDEBAR: '1', LUMEN_AGY_SIDEBAR: '1',
      LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing,
      LUMEN_TEST_CLI_SPAWN: fakeCli, LUMEN_TEST_CLI_DIR: cliDir, // (whatever an engine starts is this fixture)
    },
  });
  try {
    const ui = await app.firstWindow({ timeout: 90000 });
    await ui.waitForSelector('.tab');
    const errors = [];
    ui.on('pageerror', (e) => errors.push(e.message));
    const setMemory = (on) => app.evaluate((_e, v) => global.__settings.backend.set('aiMemory', v), on);
    const entries = () => app.evaluate(() => global.__projectWorkspace.memoryEntries().map((e) => e.text));
    await app.evaluate(() => global.__settings.backend.set('sidebarNewChat', false));
    await setMemory(true);

    // One sidebar run on a stand-in engine: it lists its tools, then makes `calls` over Lumen's MCP path. answer: what the card gets.
    const cliRun = (model, turn, calls, answer) => app.evaluate(async (_e, a) => {
      const agent = global.__agent;
      const res = { calls: [], cards: [] };
      const real = agent[a.turn];
      agent.messages.settings = { model: a.model };
      const effective = agent.browser.effectiveModel;
      agent.browser.effectiveModel = (m) => m; // (no CLI is installed here: the pick is not swapped for a model that is)
      agent[a.turn] = async (_m, _t, _i, signal, emit) => {
        global.__fakeEngine = { owns: (t) => t === 'memory-tag', kind: a.model.split(':')[0], active: { emit, signal, scope: agent.runScope } };
        const own = { engine: 'memory-tag', approvedHosts: new Set(), clientName: 'CLI', controller: new AbortController() };
        const outside = { approvedHosts: new Set(), clientName: 'Some other app', controller: new AbortController() };
        const forged = { engine: 'not-a-run', approvedHosts: new Set(), clientName: 'Some other app', controller: new AbortController() };
        res.listed = { own: global.__mcpToolsFor(own).filter((n) => n === 'memory').length, outside: global.__mcpToolsFor(outside).includes('memory'), forged: global.__mcpToolsFor(forged).includes('memory') };
        const call = async (args, s) => { const r = await global.__mcpCallTool('memory', args, s); return { isError: r.isError === true, text: (r.content || []).map((b) => b.text).join(' ') }; };
        for (const args of a.calls) res.calls.push(await call(args, own));
        res.outside = [await call({ action: 'search', query: 'tea' }, outside), await call({ action: 'add', text: 'Saved from outside' }, outside)];
      };
      try {
        await new Promise((resolve) => agent.run('hello', (ev) => {
          if (ev.type === 'approval') { res.cards.push({ title: ev.title, noAlways: ev.noAlways === true }); setTimeout(() => agent.resolveApproval(ev.approvalId, a.answer), 20); }
          if (ev.type === 'done') resolve();
        }));
      } finally { global.__fakeEngine = null; agent[a.turn] = real; agent.browser.effectiveModel = effective; }
      return res;
    }, { model, turn, calls, answer });

    // The first note is the user's own, saved in the store directly.
    await app.evaluate((_e, text) => global.__agent.browser.memory.store().add({ text, kind: 'about-you' }), NOTE);
    check('a note is saved to look up', (await entries()).includes(NOTE), JSON.stringify(await entries()));

    // ---- 1. The four engines, in a sidebar chat
    for (const [kind, turn] of ENGINES) {
      const no = await cliRun(`${kind}:default`, turn, [{ action: 'search', query: 'tea' }, { action: 'add', text: `Refused by ${kind}` }], false);
      check(`${kind}: the run's tool list has memory, once`, no.listed?.own === 1, JSON.stringify(no));
      check(`${kind}: search returns the saved note, with no card`, no.calls[0]?.isError === false && no.calls[0].text.includes(NOTE) && no.cards.length === 1, JSON.stringify(no));
      check(`${kind}: a save asks on a card that shows the text, with no Always`, no.cards[0]?.title.includes(`Refused by ${kind}`) && no.cards[0].noAlways, JSON.stringify(no.cards));
      check(`${kind}: refused on the card, nothing is saved and the engine is told`, no.calls[1]?.isError && /did not allow/.test(no.calls[1].text) && !(await entries()).some((t) => /Refused by/.test(t)), JSON.stringify([no.calls, await entries()]));
      check(`${kind}: an outside client doesn't see the tool, nor does an unknown tag`, no.listed?.outside === false && no.listed.forged === false, JSON.stringify(no.listed));
      check(`${kind}: an outside client's search and save are refused, and show it nothing`, no.outside?.every((r) => r.isError && !r.text.includes(NOTE)) && !(await entries()).includes('Saved from outside'), JSON.stringify(no.outside));
    }

    // ---- 2. The same save in the real sidebar: the card is on screen, nothing is saved before the click
    const memoryModel = 'claudecode:default';
    await app.evaluate((_e, bin) => { // Claude Code "found and signed in", without a real one: the stand-in is what an engine would start
      const cc = global.__claudeCode;
      cc.bin = bin;
      cc.detect = async () => bin;
      cc.status = async () => ({ installed: true, signedIn: true, accountType: 'subscription', detail: null });
    }, fakeCli);
    await ui.evaluate(() => window.lumenExtras.claudeCodeStatus(true));
    await app.evaluate(() => {
      const agent = global.__agent;
      global.__realClaudeCodeTurn = agent.claudeCodeTurn;
      agent.claudeCodeTurn = async (_m, _t, _i, signal, emit) => {
        global.__fakeEngine = { owns: (t) => t === 'ui-tag', kind: 'claudecode', active: { emit, signal, scope: agent.runScope } };
        const own = { engine: 'ui-tag', approvedHosts: new Set(), clientName: 'Claude', controller: new AbortController() };
        const r = await global.__mcpCallTool('memory', { action: 'add', text: 'Prefers aisle seats on trains' }, own);
        global.__uiSave = { isError: r.isError === true, text: (r.content || []).map((b) => b.text).join(' ') };
        emit({ type: 'text', text: 'All done.' });
        global.__fakeEngine = null;
      };
    });
    if (await ui.evaluate(() => document.body.classList.contains('sidebar-hidden'))) await ui.evaluate(() => document.getElementById('toggle-sidebar').click());
    await ui.evaluate(() => document.getElementById('new-chat').click());
    const picked = await waitFor(() => ui.evaluate((id) => {
      const sel = document.getElementById('model');
      if (![...sel.options].some((o) => o.value === id)) return false;
      sel.value = id;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }, memoryModel), 15000);
    check('sidebar: Claude Code is picked', picked === true && await waitFor(async () => (await ui.evaluate(() => window.assistant.getSettings())).model === memoryModel, 5000), picked);
    const cards = () => ui.evaluate(() => [...document.querySelectorAll('#messages .approval-tool')].map((c) => ({ title: c.querySelector('.approval-title')?.textContent || '', always: Boolean(c.querySelector('.approval-always')), open: !c.classList.contains('answered') && !c.classList.contains('resolved') })));
    const ask = async (which) => {
      await app.evaluate(() => { global.__uiSave = null; });
      await ui.fill('#prompt', 'remember my seat');
      await ui.press('#prompt', 'Enter');
      const card = await waitFor(async () => (await cards()).find((c) => c.open));
      const before = { saved: (await entries()).includes('Prefers aisle seats on trains'), answered: await app.evaluate(() => global.__uiSave) };
      if (card) await ui.locator(`#messages .approval-tool:not(.answered):not(.resolved) .approval-actions button${which === 'allow' ? '.primary' : ':not(.primary)'}`).last().click();
      const out = await waitFor(() => app.evaluate(() => global.__uiSave));
      await waitFor(() => ui.evaluate(() => !document.getElementById('send').classList.contains('stop')));
      return { card, before, out };
    };
    const denied = await ask('deny');
    check('sidebar: the card names what would be saved and has no Always', /Prefers aisle seats on trains/.test(denied.card?.title || '') && denied.card.always === false, JSON.stringify(denied));
    check('sidebar: nothing is saved while the card waits', denied.before.saved === false && denied.before.answered === null, JSON.stringify(denied.before));
    check('sidebar: Don\'t allow saves nothing', denied.out?.isError === true && !(await entries()).includes('Prefers aisle seats on trains'), JSON.stringify([denied.out, await entries()]));
    const allowed = await ask('allow');
    check('sidebar: Allow saves it', allowed.card && allowed.before.saved === false && allowed.out?.isError === false && (await entries()).includes('Prefers aisle seats on trains'), JSON.stringify([allowed, await entries()]));
    await app.evaluate(() => { global.__agent.claudeCodeTurn = global.__realClaudeCodeTurn; });

    // ---- 3. Background tasks
    const create = (spec) => ui.evaluate((s) => window.assistant.tasks.create({ confirmed: true, schedule: { type: 'now' }, ...s }), spec);
    const taskBy = (marker) => app.evaluate((_e, m) => { const t = global.__bg.tasks().find((x) => x.prompt.includes(m)); return t ? { status: t.status, result: t.result, error: t.error, steps: t.steps.map((s) => `${s.name}:${s.ok}`), pending: [...(global.__bg.runtimes().get(t.id)?.pending.values() || [])].length } : null; }, marker);
    const ended = (marker) => waitFor(async () => { const t = await taskBy(marker); return t && ['done', 'failed', 'stopped', 'waiting-approval'].includes(t.status) ? t : null; }, 40000);

    // an API model: what it is sent, and what its calls get back
    await app.evaluate(() => {
      global.__sent = {};
      global.__agent.getClient = () => ({ beta: { messages: { stream: (params) => {
        const marker = /TASK-[A-Z0-9]+/.exec(JSON.stringify(params.messages[0].content))?.[0] || 'NONE';
        const turn = params.messages.filter((m) => m.role === 'assistant').length;
        const tool = params.tools?.find((t) => t.name === 'memory');
        const rec = (global.__sent[marker] ||= { actions: null, listed: 0, results: [], system: '' });
        rec.listed = (params.tools || []).filter((t) => t.name === 'memory').length;
        rec.actions = tool?.input_schema?.properties?.action?.enum || null;
        rec.system = JSON.stringify(params.system || '');
        rec.results = params.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_result').map((b) => ({ isError: b.is_error === true, text: JSON.stringify(b.content) }));
        const calls = [{ action: 'search', query: 'tea' }, { action: 'add', text: 'Saved by a task' }];
        const content = calls[turn] ? [{ type: 'tool_use', id: `tu_${marker}_${turn}`, name: 'memory', input: calls[turn] }] : [{ type: 'text', text: 'RESULT finished' }];
        const message = { role: 'assistant', model: 'claude-opus-5', stop_reason: calls[turn] ? 'tool_use' : 'end_turn', content, usage: { input_tokens: 10, output_tokens: 5 } };
        return { async *[Symbol.asyncIterator]() { if (content[0].type === 'text') yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: content[0].text } }; }, finalMessage: async () => message };
      } } } });
    });
    const apiModel = await ui.evaluate(async () => (await window.assistant.tasks.preview({})).models.find((m) => m.engine === 'api' && /^claude-/.test(m.id))?.id);
    const sent = (marker) => app.evaluate((_e, m) => global.__sent[m] || null, marker);
    const apiMade = await create({ prompt: 'TASK-MA what tea do I like?', model: apiModel });
    const apiTask = await ended('TASK-MA');
    const apiSent = await sent('TASK-MA');
    check('task (API model): it runs to the end without asking anything', apiMade.ok && apiTask?.status === 'done', JSON.stringify([apiMade, apiTask]));
    check('task (API model): memory is listed with search only', apiSent?.listed === 1 && JSON.stringify(apiSent.actions) === '["search"]', JSON.stringify(apiSent));
    check('task (API model): the note is not given up front, search finds it', apiSent && !apiSent.system.includes(NOTE) && apiSent.results[0]?.isError === false && apiSent.results[0].text.includes(NOTE), JSON.stringify(apiSent));
    check('task (API model): a save is refused and saves nothing', apiSent?.results[1]?.isError === true && !(await entries()).includes('Saved by a task'), JSON.stringify([apiSent?.results, await entries()]));

    // a Claude Code run: the stand-in process, over the real MCP bridge
    const scriptsFile = path.join(cliDir, 'scripts.json');
    const cliLog = () => { try { return fs.readFileSync(path.join(cliDir, 'log.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
    const logOf = (marker, event) => { const pid = cliLog().find((e) => e.event === 'start' && e.marker === marker)?.pid; return cliLog().filter((e) => e.pid === pid && e.event === event); };
    const steps = [{ tool: 'memory', input: { action: 'search', query: 'tea' } }, { tool: 'memory', input: { action: 'add', text: 'Saved by a CLI task' } }, { say: 'RESULT finished' }];
    fs.writeFileSync(scriptsFile, JSON.stringify({ 'TASK-MC': steps, 'TASK-MD': steps }));
    const ccMade = await create({ prompt: 'TASK-MC what tea do I like?', model: 'claudecode:sonnet' });
    const ccTask = await ended('TASK-MC');
    const ccTools = logOf('TASK-MC', 'tools')[0];
    const ccCalls = logOf('TASK-MC', 'tool');
    check('task (Claude Code): it runs to the end without asking anything', ccMade.ok && ccTask?.status === 'done', JSON.stringify([ccMade, ccTask]));
    check('task (Claude Code): memory is listed with search only', JSON.stringify(ccTools?.memoryActions) === '["search"]', JSON.stringify(ccTools));
    check('task (Claude Code): search finds the note', ccCalls[0]?.isError === false && ccCalls[0].text.includes(NOTE), JSON.stringify(ccCalls));
    check('task (Claude Code): a save is refused and saves nothing', ccCalls[1]?.isError === true && /read only/i.test(ccCalls[1].text) && !(await entries()).includes('Saved by a CLI task'), JSON.stringify([ccCalls, await entries()]));

    // ---- 3b. A helper on a CLI, started by an API chat that read nothing (its own saves would go through with no card): search only
    const helperRun = () => app.evaluate(async () => {
      const agent = global.__agent;
      const out = { listed: null, calls: {}, cards: 0, error: '' };
      const lease = agent.engines.lease;
      const client = agent.getClient;
      const text = (r) => ({ isError: r.isError === true, text: (r.content || []).map((b) => b.text).join(' ') });
      agent.messages.length = 0;
      agent.messages.tainted = false;
      agent.messages.settings = { model: 'claude-opus-5-5' };
      agent.engines.lease = () => {
        const engine = { kind: 'codex', owns: (t) => t === 'helper-tag', active: null, run: async ({ emit, signal, scope }) => {
          engine.active = { emit, signal, scope };
          global.__fakeEngine = engine;
          const own = { engine: 'helper-tag', approvedHosts: new Set(), clientName: 'Codex', controller: new AbortController() };
          const names = global.__mcpToolsFor(own);
          out.listed = { memory: names.filter((n) => n === 'memory').length, actions: global.__agent.cliMemoryToolDefs(scope.chat, { helper: true })[0]?.input_schema?.properties?.action?.enum || null, delegate: names.includes('delegate') };
          const id = agent.browser.memory.store().list()[0].id;
          for (const input of [{ action: 'search', query: 'tea' }, { action: 'add', text: 'Saved by a helper' }, { action: 'update', id, text: 'Changed by a helper' }, { action: 'forget', id }, { action: 'search_chats', query: 'tea' }]) out.calls[input.action] = text(await global.__mcpCallTool('memory', input, own));
          return { text: 'helper done' };
        } };
        return { engine, release: () => {} };
      };
      agent.getClient = () => ({ beta: { messages: { stream: () => ({ async *[Symbol.asyncIterator]() {}, finalMessage: async () => {
        try { await agent.cliHelperOnce('codex', { prompt: 'look it up', signal: new AbortController().signal, emit: () => {}, own: false, settings: agent.messages.settings, scope: agent.runScope }); } catch (err) { out.error = String(err?.stack || err); }
        return { role: 'assistant', model: 'claude-opus-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } };
      } }) } } });
      try { await new Promise((resolve) => agent.run('hello', (ev) => { if (ev.type === 'approval') { out.cards++; setTimeout(() => agent.resolveApproval(ev.approvalId, true), 20); } if (ev.type === 'done') resolve(); })); } finally { agent.engines.lease = lease; agent.getClient = client; global.__fakeEngine = null; }
      return out;
    });
    const kept = JSON.stringify((await entries()).sort());
    const helper = await helperRun();
    check('helper: memory is listed with search only, and no delegate', helper.listed?.memory === 1 && JSON.stringify(helper.listed.actions) === '["search"]' && !helper.listed.delegate, JSON.stringify(helper));
    check('helper: search finds the note', helper.calls.search?.isError === false && helper.calls.search.text.includes(NOTE), JSON.stringify(helper));
    check('helper: add, update, forget and search_chats are refused with no card, and change nothing', ['add', 'update', 'forget', 'search_chats'].every((a) => helper.calls[a]?.isError && /read only/i.test(helper.calls[a].text)) && helper.cards === 0 && JSON.stringify((await entries()).sort()) === kept, JSON.stringify([helper, await entries()]));

    // ---- 4. Memory off: nobody has it
    await setMemory(false);
    for (const [kind, turn] of ENGINES) {
      const off = await cliRun(`${kind}:default`, turn, [{ action: 'search', query: 'tea' }, { action: 'add', text: 'Saved while off' }], true);
      check(`${kind}, Memory off: not listed, and a call gets nothing and saves nothing`, off.listed?.own === 0 && off.calls.length === 2 && off.calls.every((c) => c.isError && !c.text.includes(NOTE)) && !(await entries()).includes('Saved while off'), JSON.stringify(off));
    }
    await create({ prompt: 'TASK-MB what tea do I like?', model: apiModel });
    await ended('TASK-MB');
    const offSent = await sent('TASK-MB');
    check('task (API model), Memory off: not listed, search refused', offSent?.listed === 0 && offSent.results.length === 2 && offSent.results.every((r) => r.isError && !r.text.includes(NOTE)), JSON.stringify(offSent));
    await create({ prompt: 'TASK-MD what tea do I like?', model: 'claudecode:sonnet' });
    await ended('TASK-MD');
    const offCalls = logOf('TASK-MD', 'tool');
    check('task (Claude Code), Memory off: not listed, search refused', logOf('TASK-MD', 'tools')[0]?.memoryActions === null && offCalls.length === 2 && offCalls.every((c) => (c.isError || /^Unknown tool/.test(c.text)) && !c.text.includes(NOTE)), JSON.stringify([logOf('TASK-MD', 'tools'), offCalls]));
    check('the saved memory is what the user allowed, nothing else', JSON.stringify((await entries()).sort()) === JSON.stringify([NOTE, 'Prefers aisle seats on trains'].sort()), JSON.stringify(await entries()));

    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(profile, { recursive: true, force: true });
    fs.rmSync(cliDir, { recursive: true, force: true });
  }
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
