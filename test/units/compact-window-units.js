// [compact window] With Usage saver on, every AI's long chats compact once they pass ~100k tokens (cli-utils COMPACT_TOKENS). Plain Node, no CLI, no Electron.
//  - Claude Code: CLAUDE_CODE_AUTO_COMPACT_WINDOW in the child's environment (claude-code.js compactEnv), never over the user's own
//  - Codex: -c model_auto_compact_token_limit on the process's command line (codex.js compactArgs), headless and kept alike
//  - Grok Build: GROK_AUTO_COMPACT_THRESHOLD_PERCENT in each process's environment, that share of the largest catalog window
//    (grok-build.js compactEnv / compactPercent); the config.toml every chat shares has no [session] line
//  - API models: Lumen's own auto-compact budget is capped (chat-compact.js autoCompactBudget)
// [usage saver] With it off (the default: long chats) a chat gets none of these: each AI's own, later point. Background tasks always get them.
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
  check('Claude Code: a long chat sets no window (the CLI\'s own)', !Object.keys(cc.compactEnv({}, false, true)).length, JSON.stringify(cc.compactEnv({}, false, true)));

  // Codex
  const limit = `model_auto_compact_token_limit=${COMPACT_TOKENS}`;
  const flag = (argv) => argv.some((a, i) => a === limit && argv[i - 1] === '-c');
  check('Codex: the limit rides on the process\'s command line (-c), as the others\' environment', flag(codex.buildArgs({})) && flag(codex.buildArgs({ fullAccess: true, effort: 'high' })) && codex.buildArgs({}).at(-1) === '-', JSON.stringify(codex.buildArgs({})));
  check('Codex: the kept process gets the same flag', codex.compactArgs().join(' ') === `-c ${limit}`, JSON.stringify(codex.compactArgs()));
  check('Codex: a long chat sets no limit (Codex\'s own)', !codex.buildArgs({ longMemory: true }).includes(limit) && codex.compactArgs(true).length === 0, JSON.stringify(codex.buildArgs({ longMemory: true })));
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
    check('Grok: a long chat or the user\'s own variable: none of Lumen\'s', !Object.keys(grok.compactEnv({}, home, true)).length && !Object.keys(grok.compactEnv({ GROK_AUTO_COMPACT_THRESHOLD_PERCENT: '70' }, home)).length, '');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
  check('Grok: a kept process of a long chat is a process of its own kind', grokWarm.modeOf(false, '', true) !== grokWarm.modeOf(false, '') && grokWarm.modeOf(true, 'high') === 'full:high', `${grokWarm.modeOf(false, '', true)} / ${grokWarm.modeOf(true, 'high')}`);

  // API models (Lumen's own auto-compact)
  const at = (budget) => compact.autoCompactBudget(budget, COMPACT_TOKENS);
  check('API: a 1M-window model (1.2M chars) compacts near 100k tokens, not ~240k', at(1200000) === 375000 && compact.shouldAutoCompact(310000, at(1200000)) && !compact.shouldAutoCompact(290000, at(1200000)), String(at(1200000)));
  check('API: a smaller window keeps its own, earlier point', at(320000) === 320000, String(at(320000)));
  check('API: no cap given leaves the budget as it was', compact.autoCompactBudget(1200000, 0) === 1200000, '');

  // [usage saver] The setting, and what each engine is handed. main.js gives the sidebar's agent longChats(); a background task's has none.
  const fakeBrowser = (extra = {}) => ({ activeTab: () => null, tabById: () => null, listTabs: () => [], effectiveModel: (x) => x, aiOff: () => false, noTabReason: () => 'No tab open.', maxSteps: () => 0, effort: () => '', ...extra });
  const newAgent = (extra) => { const a = new Agent(fakeBrowser(extra), () => null, () => ({ model: 'codex:default' })); a.reportUsage = () => null; return a; };
  const saver = { longChats: () => false };
  const longChats = { longChats: () => true };
  const chat = (model, extra = {}) => { const m = [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }]; m.settings = { model, ...extra }; return m; };
  {
    const src = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
    check('Usage saver: off by default, so chats are long', require('../../src/settings/settings-backend').DEFAULTS.usageSaver === false && /longChats: \(\) => readSettings\(\)\.usageSaver !== true,/.test(src('src/main.js')), '');
    check('Usage saver: a background task has no say in it: always the limit', !/longChats/.test(src('src/features/background-runner.js')) && newAgent().longChats() === false && newAgent(longChats).longChats() === true, '');
  }
  {
    const plan = (extra, own) => newAgent(extra).claudeCodePlan(chat('claudecode:default', own), 'hi', 0, 0).spawn.longMemory;
    check('Claude Code: the plan follows Usage saver', plan(saver) === false && plan(longChats) === true, `${plan(saver)} / ${plan(longChats)}`);
    check('a chat saved with the old Long memory switch follows it too', plan(saver, { longMemory: true }) === false, String(plan(saver, { longMemory: true })));
    const key = (o) => cc.procKey ? cc.procKey({ bin: 'c', sessionId: 's', systemPrompt: 'p', ...o }) : null;
    if (cc.procKey) check('Claude Code: a long chat never reuses a kept process started with the limit', key({ longMemory: true }) !== key({}), '');
  }
  for (const [kind, method] of [['grokbuild', 'grokBuildTurn'], ['codex', 'codexTurn']]) {
    const calls = [];
    const engine = { statusCache: null, run: async (o) => { calls.push(o); return { text: 'ok', sessionId: 's-1', usage: null }; } };
    for (const extra of [saver, longChats]) {
      const agent = newAgent(extra);
      agent.engines = { [kind]: engine };
      agent.engineFor = () => engine;
      agent.engineImages = () => [];
      agent.engineFiles = async () => [];
      await agent[method](chat(`${kind}:default`), 'hi', [], new AbortController().signal, () => {});
    }
    check(`${kind}: the run follows Usage saver`, calls[0]?.longMemory === false && calls[1]?.longMemory === true, `${calls[0]?.longMemory} / ${calls[1]?.longMemory}`);
  }
  {
    const compacts = async (extra, chars) => {
      const a = newAgent(extra);
      let asked = false;
      a.contextBudget = () => 1200000;
      a.compactApi = async () => { asked = true; return true; };
      const m = chat('claude-sonnet-5-5');
      m.push({ role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(chars) }] });
      await a.autoCompact(m, new AbortController().signal, () => {});
      return asked;
    };
    const got = [await compacts(saver, 400000), await compacts(longChats, 400000), await compacts(longChats, 1000000)];
    check('API: a ~130k-token chat compacts with Usage saver on; a long chat waits for the model\'s own budget, and compacts there', got.join() === 'true,false,true', got.join());
  }

  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
