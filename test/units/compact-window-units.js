// [compact window] Every AI's long chats compact once they pass ~100k tokens (cli-utils COMPACT_TOKENS). Plain Node, no CLI, no Electron.
//  - Claude Code: CLAUDE_CODE_AUTO_COMPACT_WINDOW in the child's environment (claude-code.js compactEnv), never over the user's own
//  - Codex: -c model_auto_compact_token_limit on the process's command line (codex.js compactArgs), headless and kept alike
//  - Grok Build: GROK_AUTO_COMPACT_THRESHOLD_PERCENT in each process's environment, that share of the largest catalog window
//    (grok-build.js compactEnv / compactPercent); the config.toml every chat shares has no [session] line
//  - API models: Lumen's own auto-compact budget is capped (chat-compact.js autoCompactBudget)
// [long memory] A chat with Long memory on (messages.settings.longMemory) gets none of these: each AI's own, later point.
require('../helpers/_tmp-cleanup');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { COMPACT_TOKENS } = require('../../src/ai/cli-utils');
const cc = require('../../src/ai/claude-code');
const codex = require('../../src/ai/codex');
const grok = require('../../src/ai/grok-build');
const grokWarm = require('../../src/features/grok-warm');
const compact = require('../../src/features/chat-compact');
const { Agent } = require('../../src/ai/agent');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };

(async () => {
  check('one number for every AI: 100k tokens (Claude Code\'s minimum)', COMPACT_TOKENS === 100000 && cc.COMPACT_WINDOW === COMPACT_TOKENS, String(COMPACT_TOKENS));

  // Claude Code
  check('Claude Code: the window rides in the environment', cc.compactEnv({}, false).CLAUDE_CODE_AUTO_COMPACT_WINDOW === String(COMPACT_TOKENS), JSON.stringify(cc.compactEnv({}, false)));
  check('Claude Code: the user\'s variable or own settings win', !Object.keys(cc.compactEnv({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '300000' }, false)).length && !Object.keys(cc.compactEnv({}, true)).length, '');
  check('Claude Code: Long memory sets no window (the CLI\'s own)', !Object.keys(cc.compactEnv({}, false, true)).length, JSON.stringify(cc.compactEnv({}, false, true)));

  // Codex
  const limit = `model_auto_compact_token_limit=${COMPACT_TOKENS}`;
  const flag = (argv) => argv.some((a, i) => a === limit && argv[i - 1] === '-c');
  check('Codex: the limit rides on the process\'s command line (-c), as the others\' environment', flag(codex.buildArgs({})) && flag(codex.buildArgs({ fullAccess: true, effort: 'high' })) && codex.buildArgs({}).at(-1) === '-', JSON.stringify(codex.buildArgs({})));
  check('Codex: the kept process gets the same flag', codex.compactArgs().join(' ') === `-c ${limit}`, JSON.stringify(codex.compactArgs()));
  check('Codex: Long memory sets no limit (Codex\'s own)', !codex.buildArgs({ longMemory: true }).includes(limit) && codex.compactArgs(true).length === 0, JSON.stringify(codex.buildArgs({ longMemory: true })));
  check('Codex: the config.toml every message writes has no limit (it is per process)', !/model_auto_compact_token_limit/.test(codex.configFor({ mcp: false })), '');

  // Grok Build
  check('Grok: 39% of grok-4.7\'s 256k window (~100k tokens)', grok.compactPercent([256000]) === 39, String(grok.compactPercent([256000])));
  check('Grok: the largest window decides, so no model passes 100k (up to 1M)', grok.compactPercent([256000, 1000000]) === 10, String(grok.compactPercent([256000, 1000000])));
  check('Grok: never above its own default (85) or below 10; no catalog: 256k', grok.compactPercent([100000]) === 85 && grok.compactPercent([4000000]) === 10 && grok.compactPercent([]) === 39 && grok.compactPercent([null, 'x']) === 39, '');
  const gc = grok.grokConfig({ gate: 'g' });
  check('Grok: the shared config.toml has no compact line (it is per process)', !/\[session\]|auto_compact_threshold_percent/.test(gc), gc);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-compact-'));
  try {
    check('Grok: a process gets the share in its environment (no catalog: 39)', grok.compactEnv({}, home)[grok.COMPACT_ENV] === '39' && grok.COMPACT_ENV === 'GROK_AUTO_COMPACT_THRESHOLD_PERCENT', JSON.stringify(grok.compactEnv({}, home)));
    fs.writeFileSync(path.join(home, 'models_cache.json'), JSON.stringify({ models: { a: { info: { context_window: 256000 } }, b: { info: { context_window: 1000000 } } } }));
    check('Grok: the catalog in its home decides the share', grok.compactEnv({}, home)[grok.COMPACT_ENV] === '10', JSON.stringify(grok.compactEnv({}, home)));
    check('Grok: Long memory or the user\'s own variable: none of Lumen\'s', !Object.keys(grok.compactEnv({}, home, true)).length && !Object.keys(grok.compactEnv({ GROK_AUTO_COMPACT_THRESHOLD_PERCENT: '70' }, home)).length, '');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
  check('Grok: a kept process with Long memory is a process of its own kind', grokWarm.modeOf(false, '', true) !== grokWarm.modeOf(false, '') && grokWarm.modeOf(true, 'high') === 'full:high', `${grokWarm.modeOf(false, '', true)} / ${grokWarm.modeOf(true, 'high')}`);

  // API models (Lumen's own auto-compact)
  const at = (budget) => compact.autoCompactBudget(budget, COMPACT_TOKENS);
  check('API: a 1M-window model (1.2M chars) compacts near 100k tokens, not ~240k', at(1200000) === 375000 && compact.shouldAutoCompact(310000, at(1200000)) && !compact.shouldAutoCompact(290000, at(1200000)), String(at(1200000)));
  check('API: a smaller window keeps its own, earlier point', at(320000) === 320000, String(at(320000)));
  check('API: no cap given leaves the budget as it was', compact.autoCompactBudget(1200000, 0) === 1200000, '');

  // [long memory] The chat's setting, and what each engine is handed
  const fakeBrowser = (extra = {}) => ({ activeTab: () => null, tabById: () => null, listTabs: () => [], effectiveModel: (x) => x, aiOff: () => false, noTabReason: () => 'No tab open.', maxSteps: () => 0, effort: () => '', ...extra });
  const newAgent = () => { const a = new Agent(fakeBrowser(), () => null, () => ({ model: 'codex:default' })); a.reportUsage = () => null; return a; };
  const chat = (model, extra = {}) => { const m = [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }]; m.settings = { model, ...extra }; return m; };
  {
    const a = newAgent();
    check('Long memory: off by default', a.openLongMemory() === false);
    a.setLongMemory(true, 'claudecode:default');
    check('Long memory: a chat with no message yet starts its settings on the shown model', a.messages.settings.longMemory === true && a.messages.settings.model === 'claudecode:default' && a.openLongMemory() === true, JSON.stringify(a.messages.settings));
    a.setLongMemory(false);
    check('Long memory: off removes it (nothing saved for the default)', !('longMemory' in a.messages.settings) && a.openLongMemory() === false, JSON.stringify(a.messages.settings));
  }
  {
    const off = newAgent().claudeCodePlan(chat('claudecode:default'), 'hi', 0, 0).spawn;
    const on = newAgent().claudeCodePlan(chat('claudecode:default', { longMemory: true }), 'hi', 0, 0).spawn;
    check('Claude Code: the plan carries the chat\'s Long memory', off.longMemory === false && on.longMemory === true, `${off.longMemory} / ${on.longMemory}`);
    const key = (o) => cc.procKey ? cc.procKey({ bin: 'c', sessionId: 's', systemPrompt: 'p', ...o }) : null;
    if (cc.procKey) check('Claude Code: a Long memory chat never reuses a kept process started without it', key({ longMemory: true }) !== key({}), '');
  }
  for (const [kind, method] of [['grokbuild', 'grokBuildTurn'], ['codex', 'codexTurn']]) {
    const calls = [];
    const agent = newAgent();
    const engine = { statusCache: null, run: async (o) => { calls.push(o); return { text: 'ok', sessionId: 's-1', usage: null }; } };
    agent.engines = { [kind]: engine };
    agent.engineFor = () => engine;
    agent.engineImages = () => [];
    agent.engineFiles = async () => [];
    await agent[method](chat(`${kind}:default`), 'hi', [], new AbortController().signal, () => {});
    await agent[method](chat(`${kind}:default`, { longMemory: true }), 'hi', [], new AbortController().signal, () => {});
    check(`${kind}: the run is handed the chat's Long memory`, calls[0]?.longMemory === false && calls[1]?.longMemory === true, `${calls[0]?.longMemory} / ${calls[1]?.longMemory}`);
  }
  {
    const a = newAgent();
    let asked = false;
    a.contextBudget = () => 1200000;
    a.compactApi = async () => { asked = true; return true; };
    const long = (extra) => { const m = chat('claude-sonnet-5-5', extra); m.push({ role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(400000) }] }); return m; };
    await a.autoCompact(long({}), new AbortController().signal, () => {});
    const capped = asked;
    asked = false; await a.autoCompact(long({ longMemory: true }), new AbortController().signal, () => {});
    check('API: a ~130k-token chat compacts, unless it has Long memory (the model\'s own budget)', capped === true && asked === false, `${capped} / ${asked}`);
  }

  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
