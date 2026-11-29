// The chat's own reasoning effort (the Effort row of the composer's model menu): which levels each model offers, how a chat's
// level (messages.settings.effort) is resolved against Settings → AI → AI providers, and what each engine is given. Plain Node.
const effort = require('../../src/ai/effort');
const { Agent, MODELS } = require('../../src/ai/agent');
const claudeCode = require('../../src/ai/claude-code');
const codex = require('../../src/ai/codex');
const grok = require('../../src/ai/grok-build');
const agy = require('../../src/ai/antigravity');
const providers = require('../../src/ai/providers');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 300)}`}`); };
const has = (xs, ys) => JSON.stringify(xs) === JSON.stringify(ys);

(async () => {
  // ---- which levels each model offers (none: the row is hidden)
  check('Claude Code, Codex and Antigravity offer low to max', ['claudecode:default', 'codex:default', 'antigravity:default'].every((id) => has(effort.offered(id), ['low', 'medium', 'high', 'xhigh', 'max'])));
  check('Grok Build offers low, medium, high', has(effort.offered('grokbuild:default'), ['low', 'medium', 'high']));
  check('Claude API: only a model that already takes an effort (Opus 5.5) offers it', has(effort.offered('claude-opus-5-5', { anthropicHasEffort: true }), ['low', 'medium', 'high']) && has(effort.offered('claude-haiku-4-5'), []) && Boolean(MODELS['claude-opus-5-5']?.effort));
  check('OpenAI: reasoning models offer minimal..high, others none', has(effort.offered('openai:gpt-5'), ['minimal', 'low', 'medium', 'high']) && has(effort.offered('openai:o3'), ['minimal', 'low', 'medium', 'high']) && has(effort.offered('openai:gpt-4o'), []));
  check('xAI: only Grok 3 Mini (low, high)', has(effort.offered('xai:grok-3-mini'), ['low', 'high']) && has(effort.offered('xai:grok-4'), []));
  check('Gemini 2.5 and newer offer low..high; older do not', has(effort.offered('gemini:gemini-2.5-pro'), ['low', 'medium', 'high']) && has(effort.offered('gemini:gemini-3-pro'), ['low', 'medium', 'high']) && has(effort.offered('gemini:gemini-1.5-pro'), []));
  check('OpenRouter offers low..high for any model', has(effort.offered('openrouter:anthropic/claude-sonnet-4'), ['low', 'medium', 'high']));
  check('Auto, a provider’s own Auto, local models and unknown ids offer nothing', ['auto', 'auto:openai', 'local:llama3', 'weird:thing', '', undefined].every((id) => effort.offered(id).length === 0));
  check('only levels the engine takes are offered (never "minimal" for a CLI)', !effort.offered('claudecode:default').includes('minimal'));

  // ---- a chat's level against Settings
  check('Auto (no chat level): Settings decides, as before', effort.pick('openai', '', 'low') === 'low' && effort.pick('codex', undefined, '') === '' && effort.pick('claudecode', '', 'bogus') === '');
  check('a chat level wins over Settings', effort.pick('claudecode', 'high', 'low') === 'high' && effort.pick('openai', 'minimal', 'high') === 'minimal');
  check('a level the AI does not take is the nearest it does (High stays High, Max becomes High)', effort.pick('openai', 'max', '') === 'high' && effort.pick('xai', 'medium', '') === 'low' && effort.pick('grokbuild', 'xhigh', '') === 'high' && effort.pick('codex', 'minimal', '') === 'low');
  check('junk is not a chat level', effort.cleanChat('turbo') === '' && effort.cleanChat('HIGH') === 'high' && effort.cleanChat(null) === '');
  check('the model id decides the AI', effort.keyOfModel('claude-opus-5-5') === 'anthropic' && effort.keyOfModel('codex:gpt-5') === 'codex' && effort.keyOfModel('local:x') === '' && effort.keyOfModel('auto') === '');
  check('short labels cover every level', effort.ORDER.every((l) => effort.SHORT[l] && effort.LABELS[l]));

  // ---- what each engine is given (the chat's level through the same mapping as Settings)
  const eff = (key, chat, settings = '') => effort.pick(key, chat, settings);
  const ccArgs = claudeCode.buildArgs({ mcpConfig: 'm', sessionId: 's', effort: eff('claudecode', 'xhigh') });
  check('Claude Code: --effort <level>; Auto passes nothing', ccArgs[ccArgs.indexOf('--effort') + 1] === 'xhigh' && !claudeCode.buildArgs({ mcpConfig: 'm', sessionId: 's', effort: eff('claudecode', '') }).includes('--effort'));
  check('Codex: -c model_reasoning_effort=<level>', codex.buildArgs({ effort: eff('codex', 'max') }).includes('model_reasoning_effort=max') && !codex.buildArgs({ effort: eff('codex', '') }).some((a) => String(a).includes('model_reasoning_effort')));
  const gArgs = grok.buildArgs({ promptFile: 'p', sessionId: 's', cwd: '.', effort: eff('grokbuild', 'high') });
  check('Grok Build: --reasoning-effort <level>', gArgs[gArgs.indexOf('--reasoning-effort') + 1] === 'high' && !grok.buildArgs({ promptFile: 'p', sessionId: 's', cwd: '.', effort: eff('grokbuild', '') }).includes('--reasoning-effort'));
  const aArgs = agy.buildArgs({ prompt: 'x', effort: eff('antigravity', 'low') });
  check('Antigravity: --effort <level>', aArgs[aArgs.indexOf('--effort') + 1] === 'low' && !agy.buildArgs({ prompt: 'x', effort: '' }).includes('--effort'));
  check('API providers: reasoning_effort for reasoning models only, reasoning.effort for OpenRouter', effort.chatParams('openai', 'gpt-5', eff('openai', 'high')).reasoning_effort === 'high' && Object.keys(effort.chatParams('openai', 'gpt-4o', eff('openai', 'high'))).length === 0 && effort.chatParams('openrouter', 'x/y', eff('openrouter', 'medium')).reasoning.effort === 'medium' && effort.chatParams('gemini', 'gemini-2.5-pro', eff('gemini', 'low')).reasoning_effort === 'low');
  check('Claude API: a chat’s Max is High (the API’s top), and only for a model that carries an effort', effort.anthropicEffort(eff('anthropic', 'max'), true) === 'high' && effort.anthropicEffort(eff('anthropic', 'high'), false) === null);

  // ---- the Agent: chat level over Settings, ignored for Auto, saved with the chat, waits for the next message mid-reply
  const agent = (settings, global = {}) => ({ browser: { effort: (k) => global[k] || '' }, messages: settings === undefined ? [] : Object.assign([], { settings }), getOptions: () => ({}), effortFor: Agent.prototype.effortFor, setEffort: Agent.prototype.setEffort, openEffort: Agent.prototype.openEffort });
  const a1 = agent({ model: 'claudecode:default', effort: 'high' }, { claudecode: 'low' });
  check('Agent.effortFor: the chat’s level beats Settings', a1.effortFor('claudecode', a1.messages.settings) === 'high');
  const a2 = agent({ model: 'claudecode:default' }, { claudecode: 'low' });
  check('Agent.effortFor: a chat on Auto effort keeps today’s Settings value', a2.effortFor('claudecode', a2.messages.settings) === 'low' && a2.effortFor('codex', a2.messages.settings) === '');
  const a3 = agent({ model: 'auto', autoFrom: 'auto', effort: 'high' }, { openai: 'low' });
  check('Agent.effortFor: a chat on the Auto model ignores its own level (no single model to apply it to)', a3.effortFor('openai', a3.messages.settings) === 'low' && a3.effortFor('openai', { model: 'openai:gpt-5', autoFrom: 'auto', effort: 'high' }) === 'low');
  const a4 = agent(undefined);
  a4.running = false;
  check('setEffort on a chat with no message yet starts its settings on the shown model', a4.setEffort('medium', 'openai:gpt-5') === false && a4.messages.settings.effort === 'medium' && a4.messages.settings.model === 'openai:gpt-5');
  a4.setEffort('');
  check('Auto removes the chat’s level', !('effort' in a4.messages.settings) && a4.openEffort() === '');
  a4.setEffort('turbo');
  check('an unknown level is Auto', a4.openEffort() === '');
  a4.running = true;
  check('mid-reply the pick waits for the next message', a4.setEffort('max') === true && a4.messages.settings.effort === undefined && a4.openEffort() === 'max');

  // ---- the request really carries it (a stand-in client)
  let body = null;
  const client = { chat: { completions: { create: (b) => { body = b; return Promise.resolve((async function* () { yield { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }; })()); } } } };
  await providers.streamTurn({ provider: 'openai', model: 'gpt-5', apiKey: 'k', system: 's', messages: [{ role: 'user', text: 'hi' }], tools: [], signal: new AbortController().signal, emit: () => {}, client, effort: a1.effortFor('openai', { model: 'openai:gpt-5', effort: 'high' }) });
  check('a chat’s High reaches an OpenAI request as reasoning_effort', body?.reasoning_effort === 'high', JSON.stringify(body));

  // ---- [antigravity variants] agy lists each level as a model of its own: one picker row per base model, the Effort row picks the level
  // (the list from the user's screenshot, 2026-11-28; the parsing is generic, so other names work the same way)
  const AM = ['gemini-4-hydrogen-high', 'gemini-4-hydrogen-xhigh', 'gemini-4-hydrogen-medium', 'gemini-4-hydrogen-low', 'gemini-3.8-flash-high', 'gemini-3.8-flash-medium', 'gemini-3.8-flash-low', 'claude-sonnet-4-6', 'claude-opus-4-6', 'gpt-oss-120b-medium'];
  const AN = { 'gemini-4-hydrogen-high': 'Gemini 4 Hydrogen (High)', 'gemini-4-hydrogen-xhigh': 'Gemini 4 Hydrogen (XHigh)', 'gemini-4-hydrogen-medium': 'Gemini 4 Hydrogen (Medium)', 'gemini-4-hydrogen-low': 'Gemini 4 Hydrogen (Low)', 'gemini-3.8-flash-high': 'Gemini 3.8 Flash (High)', 'gemini-3.8-flash-medium': 'Gemini 3.8 Flash (Medium)', 'gemini-3.8-flash-low': 'Gemini 3.8 Flash (Low)', 'claude-sonnet-4-6': 'Claude Sonnet 4.6 (Thinking)', 'claude-opus-4-6': 'Claude Opus 4.6 (Thinking)', 'gpt-oss-120b-medium': 'GPT-OSS 120B (Medium)' };
  check('variant: the level from the slug ("-xhigh") or the name ("(XHigh)"), the base without it', has(effort.agyVariant('gemini-4-hydrogen-xhigh', 'Gemini 4 Hydrogen (XHigh)'), { base: 'gemini-4-hydrogen', level: 'xhigh', baseName: 'Gemini 4 Hydrogen' }) && effort.agyVariant('gemini-3.8-flash-low').level === 'low' && effort.agyVariant('x-1-x-high').base === 'x-1' && effort.agyVariant('x-1-x-high').level === 'xhigh');
  check('variant: no level, "(Thinking)", or a slug ending -max whose name has no "(Max)" is not one', effort.agyVariant('claude-sonnet-4-6', 'Claude Sonnet 4.6 (Thinking)') === null && effort.agyVariant('gemini-3-pro-max', 'Gemini 3 Pro Max') === null && effort.agyVariant('') === null);
  check('variant: a level only in the name ("Nova (Extra high)") makes a base from the name', has(effort.agyVariant('nova-x', 'Nova (Extra high)'), { base: 'nova', level: 'xhigh', baseName: 'Nova' }));
  const rows = effort.agyPickerRows(AM, AN);
  check('picker rows: each model once, in agy’s order, the -low/-high variants folded into their base', has(rows.map((r) => r.id), ['gemini-4-hydrogen', 'gemini-3.8-flash', 'claude-sonnet-4-6', 'claude-opus-4-6', 'gpt-oss-120b-medium']), JSON.stringify(rows.map((r) => r.id)));
  check('picker rows: a grouped row is named without the level and offers only the levels agy has for it, lowest first', rows[0].name === 'Gemini 4 Hydrogen' && has(rows[0].levels, ['low', 'medium', 'high', 'xhigh']) && rows[1].name === 'Gemini 3.8 Flash' && has(rows[1].levels, ['low', 'medium', 'high']), JSON.stringify(rows.slice(0, 2)));
  check('picker rows: a model with one level or none ("(Thinking)", "GPT-OSS 120B (Medium)") keeps its name and slug, with no Effort row', rows[2].name === 'Claude Sonnet 4.6 (Thinking)' && rows[4].id === 'gpt-oss-120b-medium' && rows[4].name === 'GPT-OSS 120B (Medium)' && rows.slice(2).every((r) => r.levels.length === 0), JSON.stringify(rows.slice(2)));
  check('picker rows: a level agy lists twice keeps the first; an unordered list still sorts low..xhigh', has(effort.agyPickerRows(['m-high', 'm-low', 'm-high'], {})[0].levels, ['low', 'high']));
  const R = (id, lv) => effort.agyResolve(id, lv, AM, AN);
  check('run: base + level is that exact variant, with no --effort (the slug carries it)', has(R('gemini-4-hydrogen', 'high'), { model: 'gemini-4-hydrogen-high', effort: '' }) && R('gemini-4-hydrogen', 'xhigh').model === 'gemini-4-hydrogen-xhigh' && R('gemini-3.8-flash', 'low').model === 'gemini-3.8-flash-low');
  check('run: a level the model lacks is its nearest (Max on Hydrogen = XHigh, XHigh on Flash = High, Minimal = Low)', R('gemini-4-hydrogen', 'max').model === 'gemini-4-hydrogen-xhigh' && R('gemini-3.8-flash', 'xhigh').model === 'gemini-3.8-flash-high' && R('gemini-3.8-flash', 'minimal').model === 'gemini-3.8-flash-low');
  check('run: Auto (no level) is the Medium variant, or the level nearest it', R('gemini-4-hydrogen', '').model === 'gemini-4-hydrogen-medium' && effort.agyResolve('m', '', ['m-low', 'm-high'], {}).model === 'm-high');
  check('run: a model without levels runs as listed and ignores the level; agy’s default keeps --effort', has(R('claude-sonnet-4-6', 'high'), { model: 'claude-sonnet-4-6', effort: '' }) && has(R('gpt-oss-120b-medium', 'low'), { model: 'gpt-oss-120b-medium', effort: '' }) && has(R('default', 'high'), { model: 'default', effort: 'high' }) && has(R('', ''), { model: 'default', effort: '' }));
  check('run: an exact old variant slug agy still lists runs as it is', R('gemini-4-hydrogen-low', 'high').model === 'gemini-4-hydrogen-low');
  check('run: a variant agy dropped is its model’s nearest level; with no list known a pick runs as it is', R('gemini-3.8-flash-xhigh', '').model === 'gemini-3.8-flash-high' && effort.agyResolve('gemini-4-hydrogen', 'high', null, {}).model === 'gemini-4-hydrogen' && effort.agyResolve('gemini-4-hydrogen-high', '', [], {}).model === 'gemini-4-hydrogen-high');
  check('run: a base agy lists bare as well as with levels runs bare on Auto, the variant with a level', effort.agyResolve('m', '', ['m', 'm-low', 'm-high'], {}).model === 'm' && effort.agyResolve('m', 'low', ['m', 'm-low', 'm-high'], {}).model === 'm-low');
  check('run: the args agy gets', (() => { const a = agy.buildArgs({ prompt: 'x', ...R('gemini-4-hydrogen', 'high') }); return a[a.indexOf('--model') + 1] === 'gemini-4-hydrogen-high' && !a.includes('--effort'); })());
  // the old picks
  check('old pick: a variant moves to its base model and level', has(effort.agyLegacy('antigravity:gemini-4-hydrogen-high', AM, AN), { model: 'antigravity:gemini-4-hydrogen', level: 'high' }) && has(effort.agyLegacy('antigravity:gemini-3.8-flash-xhigh', AM, AN), { model: 'antigravity:gemini-3.8-flash', level: 'xhigh' }));
  check('old pick: nothing else moves (a grouped base, a one-level model, a plain model, the default, other engines, no list known)', ['antigravity:gemini-4-hydrogen', 'antigravity:gpt-oss-120b-medium', 'antigravity:claude-sonnet-4-6', 'antigravity:default', 'antigravity:auto', 'codex:gpt-5-high', 'claude-opus-5-5', '', null].every((id) => effort.agyLegacy(id, AM, AN) === null) && effort.agyLegacy('antigravity:gemini-4-hydrogen-high', null, {}) === null);
  const old = { model: 'antigravity:gemini-4-hydrogen-high', agySession: 'conv-1', agyModel: 'antigravity:gemini-4-hydrogen-high' };
  check('old chat: base model, the variant’s level as the chat’s own effort, its conversation kept on the same slug', effort.agyMigrateChat(old, AM, AN) === true && old.model === 'antigravity:gemini-4-hydrogen' && old.effort === 'high' && old.agyModel === 'antigravity:gemini-4-hydrogen' && old.agyVariant === 'gemini-4-hydrogen-high' && old.agySession === 'conv-1', JSON.stringify(old));
  check('old chat: the same variant runs after the move', effort.agyResolve('gemini-4-hydrogen', effort.pick('antigravity', old.effort, ''), AM, AN).model === 'gemini-4-hydrogen-high');
  check('old chat: moving again changes nothing; a chat on another model is left alone', effort.agyMigrateChat(old, AM, AN) === false && (() => { const s = { model: 'claudecode:default', effort: 'low' }; return effort.agyMigrateChat(s, AM, AN) === false && s.effort === 'low'; })());
  const fb = { model: 'claude-haiku-5-5', fallbackFrom: 'antigravity:gemini-3.8-flash-low' };
  check('old chat: a pick waiting behind a stand-in (fallbackFrom) moves too', effort.agyMigrateChat(fb, AM, AN) && fb.fallbackFrom === 'antigravity:gemini-3.8-flash' && fb.effort === 'low', JSON.stringify(fb));
  check('old chat: with no list given, the list agy last gave is used', (() => { effort.agyRemember(AM, AN); const s = { model: 'antigravity:gemini-3.8-flash-medium' }; return effort.agyMigrateChat(s) && s.model === 'antigravity:gemini-3.8-flash' && s.effort === 'medium'; })());
  // the Agent: the chat's level picks the variant
  const ag = { browser: { effort: () => '' }, effortFor: Agent.prototype.effortFor, agyPick: Agent.prototype.agyPick };
  const eng = { modelList: async () => ({ models: AM, names: AN }) };
  check('Agent.agyPick: the chat’s level and pick as the agy slug', has(await ag.agyPick({ model: 'antigravity:gemini-4-hydrogen', effort: 'low' }, eng), { model: 'gemini-4-hydrogen-low', effort: '' }) && has(await ag.agyPick({ model: 'antigravity:default', effort: 'max' }, eng), { model: 'default', effort: 'max' }));
  const agS = { browser: { effort: (k) => (k === 'antigravity' ? 'high' : '') }, effortFor: Agent.prototype.effortFor, agyPick: Agent.prototype.agyPick };
  check('Agent.agyPick: on Auto, Settings’ Antigravity level picks the variant', (await agS.agyPick({ model: 'antigravity:gemini-3.8-flash' }, eng)).model === 'gemini-3.8-flash-high');
  const { antigravityOptions } = require('../../src/features/ai-agents');
  const opts = antigravityOptions({ signedIn: true, models: AM, names: AN, saved: 'antigravity:gemini-4-hydrogen-high' });
  check('picker: default, then each model once (a saved old variant shows as its base, not as an extra row)', has(opts.map((o) => o.id), ['antigravity:default', 'antigravity:gemini-4-hydrogen', 'antigravity:gemini-3.8-flash', 'antigravity:claude-sonnet-4-6', 'antigravity:claude-opus-4-6', 'antigravity:gpt-oss-120b-medium']), JSON.stringify(opts.map((o) => o.id)));
  check('picker: grouped rows carry their levels for the Effort row, single models none, the default takes main’s list', opts[1].name === 'Gemini 4 Hydrogen' && has(opts[1].efforts, ['low', 'medium', 'high', 'xhigh']) && has(opts[2].efforts, ['low', 'medium', 'high']) && opts.slice(3).every((o) => Array.isArray(o.efforts) && o.efforts.length === 0) && !('efforts' in opts[0]), JSON.stringify(opts.map((o) => [o.id, o.efforts])));
  console.log(failures ? `${failures} failed` : 'all passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
