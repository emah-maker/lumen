// Auto inside the agent (ai/agent.js routeAuto / escalateFor, runOnce's restore of the pick), plain Node: no Electron, no network,
// no CLI. A stand-in browser object gives the agent the router the way main.js does; the model turns are scripts.
const { Agent } = require('../../src/ai/agent');
const fallback = require('../../src/ai/fallback');
const A = require('../../src/ai/auto-model');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${detail}`}`); };
const J = JSON.stringify;
const api = (name, status, type, message) => Object.assign(new Error(message), { name, status, error: { type: 'error', error: { type, message } } });
const HEAVY = ['Refactor the checkout flow across the codebase and debug why the cart total is wrong after a coupon is applied.', '1. Investigate the root cause in cart.js and pricing.js', '2. Design a fix that handles concurrent updates', '3. Write tests, then migrate the old orders', '4. Also make sure the API docs stay accurate'].join('\n');

const OPTS = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5', name: 'Opus 5.5', group: 'Claude' },
  { id: 'claude-sonnet-5', label: 'Sonnet 5', name: 'Sonnet 5', group: 'Claude' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', name: 'Haiku 5.5', group: 'Claude' },
  { id: 'openai:gpt-5.6', label: 'GPT-5.6', name: 'GPT-5.6', group: 'OpenAI' },
  { id: 'openai:gpt-5.6-mini', label: 'GPT-5.6 mini', name: 'GPT-5.6 mini', group: 'OpenAI' },
  { id: 'claudecode:sonnet', label: 'Claude Code · Sonnet', name: 'Sonnet', group: 'Your Claude account', signedIn: true },
  { id: 'claudecode:haiku', label: 'Claude Code · Haiku', name: 'Haiku', group: 'Your Claude account', signedIn: true },
];

function makeAgent({ options = OPTS, scripts = {}, others = 0, home = null } = {}) {
  const log = { turns: [], events: [], ran: [], denied: [], routed: [], changed: 0 };
  const denied = A.createDenied();
  const browser = {
    fallbackOptions: () => options, autoFallback: () => true, maxSteps: () => 0, onFallback() {}, aiOff: () => false, noTabReason: () => 'x', effectiveModel: (m) => m, activeTab: () => null,
    autoRoute: ({ request, last, allowEngines }) => { const d = A.route({ options, request, last, prefer: A.preferFrom({ lastId: last, home }), denied: denied.set(), cooldowns: fallback.shared, allowEngines }); log.routed.push({ request, allowEngines, id: d.id }); return d; },
    autoEscalate: ({ current, failure, request, tried, allowEngines }) => A.escalate({ options, current, failure, request, tried, denied: denied.set(), cooldowns: fallback.shared, allowEngines }),
    autoDeny: (id) => { log.denied.push(id); denied.add(id); },
    onAuto: () => { log.changed++; },
  };
  const agent = Object.assign(Object.create(Agent.prototype), {
    scopes: new Set(), runs: new Map(), approvedHosts: new Set(), browser, engines: { claudecode: { warm() {}, release() {} } },
    isExternalTool: () => false, async describeStep() { return 'step'; }, async ensureAllowed() {}, closeSignedInTabs() {}, guardRedirects: () => null,
    async pageContextFor() { return ''; }, newActionLog: () => ({}), undoSummary: () => null,
    async claudeTurn(messages) { return this.scripted(messages.settings.model, messages); },
    async otherTurn(messages) { return this.scripted(messages.settings.model, messages); },
    async scripted(model, messages) {
      log.turns.push(model);
      const step = (scripts[model] || []).shift();
      if (step instanceof Error) throw step;
      if (step) return { ...step, model };
      return { content: [{ type: 'text', text: `${model} answers` }], stop_reason: 'end_turn', model };
    },
    async claudeCodeTurn(messages) { log.turns.push(messages.settings.model); },
  });
  // runOnce's own steps, with the task itself recorded: what the model was when the turn would start
  agent.inTask = async (_tab, _signal, fn) => fn();
  agent.runTask = async function (messages, tab, userText, images, controller, emit) { log.ran.push({ model: messages.settings.model, text: userText, autoFrom: messages.settings.autoFrom }); await Agent.prototype.runTask.call(this, messages, tab, userText, images, controller, emit, {}); };
  return { agent, log, denied };
}
const fresh = (model = 'auto') => { const m = []; m.settings = { model, adhdMode: false }; return m; };
const once = async (agent, messages, text, log, extra = {}, images = []) => { await agent.runOnce(text, (e) => log.events.push(e), images, extra, null, messages); return messages; };
const tier = (id) => A.tierOf(OPTS.find((o) => o.id === id) || id);
const notices = (log) => log.events.filter((e) => e.type === 'notice').map((e) => e.text);

(async () => {
  // 1) A turn on Auto: the model is concrete while it runs, the pick comes back for the next.
  {
    fallback.shared.clear();
    const { agent, log } = makeAgent({ home: 'claude-opus-5-5' });
    const messages = fresh();
    await once(agent, messages, 'hi', log);
    check('Auto: a quick message runs on a fast model, never "auto"', log.ran.length === 1 && tier(log.ran[0].model) === 'fast' && log.ran[0].model !== 'auto', J(log.ran));
    check('Auto: the turn is told the pick is Auto (autoFrom) and keeps the reason', messages.settings.autoFrom === 'auto' && /^Auto: /.test(messages.settings.autoLast.reason) && /^Auto · /.test(messages.settings.autoLast.label), J(messages.settings));
    check('Auto: an event names the model and why; done carries it too', log.events.some((e) => e.type === 'auto' && e.model === log.ran[0].model && /^Auto: /.test(e.reason)) && log.events.find((e) => e.type === 'done')?.auto?.reason, J(log.events.map((e) => e.type)));
    check('Auto: the model that answered is the one the history was built for (a Claude API turn ran)', log.turns[0] === log.ran[0].model, J(log.turns));
    check('Auto: the picker is told (so its row can say what Auto chose)', log.changed >= 1);
    await once(agent, messages, HEAVY, log);
    check('Auto: the next, harder message is routed afresh to a strong model', tier(log.ran[1].model) === 'strong' && messages.settings.autoFrom === 'auto', J(log.ran));
    await once(agent, messages, 'continue', log);
    check('Auto: a short follow-up after a hard task does not drop to the smallest model (hysteresis)', tier(log.ran[2].model) !== 'fast', J(log.ran.map((r) => r.model)));
    check('Auto: the stay-with-provider rule keeps the chat on one provider', log.ran.every((r) => (r.model.startsWith('openai:') ? 'o' : r.model.startsWith('claudecode:') ? 'c' : 'a') === (log.ran[0].model.startsWith('openai:') ? 'o' : log.ran[0].model.startsWith('claudecode:') ? 'c' : 'a')), J(log.ran.map((r) => r.model)));
  }

  // 2) /think, /deep, /fast: this message only, never sent as words
  {
    fallback.shared.clear();
    const { agent, log } = makeAgent();
    const messages = fresh();
    await once(agent, messages, '/think why is the sky blue', log);
    await once(agent, messages, 'hello', log);
    await once(agent, messages, '/fast ' + HEAVY, log);
    check('/think: the strongest model, the command stripped from the text', tier(log.ran[0].model) === 'strong' && log.ran[0].text === 'why is the sky blue', J(log.ran));
    check('the next message is back to the normal choice', tier(log.ran[1].model) !== undefined && log.ran[1].text === 'hello', J(log.ran));
    check('/fast: the quickest model even for a hard-looking brief', tier(log.ran[2].model) === 'fast' && !log.ran[2].text.startsWith('/fast'), J(log.ran.map((r) => r.model)));
  }

  // 3) a model picked by hand is never touched
  {
    fallback.shared.clear();
    const { agent, log } = makeAgent();
    const messages = fresh('claude-opus-5-5');
    await once(agent, messages, 'hi', log);
    check('a picked model is used as picked (Auto steps aside, no autoFrom, no routing)', log.ran[0].model === 'claude-opus-5-5' && !messages.settings.autoFrom && log.routed.length === 0, J(log.ran));
    const typed = fresh('claude-opus-5-5');
    await once(agent, typed, '/think hello', log);
    check('with a model picked, /think is not a hint: the text goes as typed', log.ran.pop().text === '/think hello');
    agent.messages = messages;
    messages.settings.model = 'auto';
    messages.settings.autoFrom = 'auto';
    messages.settings.autoLast = { id: 'x' };
    agent.setModel('claude-sonnet-5');
    check('picking a model by hand ends Auto in that chat', messages.settings.model === 'claude-sonnet-5' && !messages.settings.autoFrom && !messages.settings.autoLast);
  }

  // 4) nothing to choose from: a plain message, not a crash into a provider
  {
    fallback.shared.clear();
    const { agent, log } = makeAgent({ options: [] });
    const messages = fresh();
    await once(agent, messages, 'hi', log);
    const err = log.events.find((e) => e.type === 'error');
    check('no model available: the turn ends with a plain error, nothing ran', Boolean(err) && log.turns.length === 0 && log.ran.length === 0, J(log.events));
  }

  // 5) CLI engines run beside other chats (each run has its own MCP connection): Auto may pick one while another chat runs
  {
    fallback.shared.clear();
    const { agent, log } = makeAgent({ options: OPTS.filter((o) => o.id.startsWith('claudecode:')).concat([OPTS[1]]), home: 'claudecode:sonnet' });
    agent.runs.set(fresh(), { controller: new AbortController() });
    const messages = fresh();
    await once(agent, messages, 'hi', log);
    check('another chat is running: Auto may still hand this turn to a CLI engine', log.routed[0].allowEngines === true && log.ran[0].model.startsWith('claudecode:'), J(log.routed));
    agent.runs.clear();
    const m2 = fresh();
    await once(agent, m2, 'hi', log);
    check('...and when nothing else is running', log.routed[1].allowEngines === true && log.ran[1].model.startsWith('claudecode:'), J(log.ran));
  }

  // 6) escalation: too long for the cheap model -> the next one, once
  {
    fallback.shared.clear();
    const long = api('BadRequestError', 400, 'invalid_request_error', 'prompt is too long: 250000 tokens > 200000 maximum');
    const first = A.route({ options: OPTS, request: { prompt: 'hi' } }).id;
    const { agent, log } = makeAgent({ scripts: { [first]: [long] } });
    const messages = fresh();
    await once(agent, messages, 'hi', log);
    check('too long: the same turn goes on another model, once', log.turns.length === 2 && log.turns[0] === first && log.turns[1] !== first, J(log.turns));
    check('too long: a quiet note says which and why', notices(log).some((t) => /^Auto: .+ for a longer conversation/.test(t)), J(notices(log)));
    check('too long: the chat keeps Auto as its pick', messages.settings.autoFrom === 'auto', J(messages.settings));
  }

  // 7) escalation: not on this plan -> another model at the same tier, and the model is remembered as refused
  {
    fallback.shared.clear();
    const denied = api('NotFoundError', 404, 'not_found_error', 'The model `claude-opus-5-5` does not exist or you do not have access to it.');
    const { agent, log } = makeAgent({ scripts: { 'claude-opus-5-5': [denied] }, home: 'claude-opus-5-5' });
    const messages = fresh();
    await once(agent, messages, HEAVY, log);
    check('a model not on this plan: refused once, another takes the turn', log.turns[0] === 'claude-opus-5-5' && log.turns.length === 2 && log.turns[1] !== 'claude-opus-5-5', J(log.turns));
    check('...and Auto remembers it', log.denied.includes('claude-opus-5-5'), J(log.denied));
    await once(agent, messages, HEAVY, log);
    check('...so the next message does not try it again', log.ran[1].model !== 'claude-opus-5-5', J(log.ran));
  }

  // 8) escalation: a refusal from a cheap model is retried on a stronger one, once
  {
    fallback.shared.clear();
    const first = A.route({ options: OPTS, request: { prompt: 'hi' } }).id;
    const { agent, log } = makeAgent({ scripts: { [first]: [{ content: [{ type: 'text', text: '' }], stop_reason: 'refusal' }] } });
    const messages = fresh();
    await once(agent, messages, 'hi', log);
    check('a refusal: one more try on a stronger model', log.turns.length === 2 && tier(log.turns[1]) !== 'fast', J(log.turns));
    const { agent: a2, log: l2 } = makeAgent({ scripts: { [first]: [{ content: [{ type: 'text', text: '' }], stop_reason: 'refusal' }], [log.turns[1]]: [{ content: [{ type: 'text', text: '' }], stop_reason: 'refusal' }] } });
    await once(a2, fresh(), 'hi', l2);
    check('a second refusal stands (no loop of retries)', l2.turns.length === 2 && notices(l2).some((t) => /declined/.test(t)), J(l2.turns));
  }

  // 9) a usage limit is the fallback's business: it still works, and the pick is Auto again next turn
  {
    fallback.shared.clear();
    const first = A.route({ options: OPTS, request: { prompt: 'hi' } }).id;
    const rl = api('RateLimitError', 429, 'rate_limit_error', 'rate limited');
    const { agent, log } = makeAgent({ scripts: { [first]: [rl] } });
    const messages = fresh();
    await once(agent, messages, 'hi', log);
    check('a limit on the chosen model: the fallback takes the turn on another', log.turns[0] === first && log.turns.length === 2 && log.turns[1] !== first, J(log.turns));
    await once(agent, messages, 'hi again', log);
    check('the next message is Auto again, and the limited model is left alone', log.ran[1].model !== first && messages.settings.autoFrom === 'auto' && fallback.shared.cooling(first.replace(/^anthropic:/, '')), J(log.ran));
  }

  // 10) an ordinary error is not an escalation (the error stands)
  {
    fallback.shared.clear();
    const first = A.route({ options: OPTS, request: { prompt: 'hi' } }).id;
    const { agent, log } = makeAgent({ scripts: { [first]: [new Error('boom')] } });
    await once(agent, fresh(), 'hi', log);
    check('an ordinary error: no second model, the error shows', log.turns.length === 1 && log.events.some((e) => e.type === 'error'), J(log.events.map((e) => e.type)));
  }

  // 10b) the same step failing twice: Auto moves up one tier in the middle of the run, with every tool result kept
  {
    const CLAUDE = OPTS.filter((o) => /^claude-/.test(o.id));
    // The model repeats `ask(n)` (one turn's tool calls) for `turns` turns, then answers. `run(name, input, agent)`: what the tool does.
    const play = async ({ pick = 'auto', options = CLAUDE, ask = () => [['click', { text: 'Save' }]], turns = 3, run, browser = {}, text = 'hi' }) => {
      fallback.shared.clear();
      const { agent, log } = makeAgent({ options });
      Object.assign(agent.browser, browser);
      Object.assign(agent, { approvalSeq: 0, pendingApprovals: new Map(), pendingUploads: new Map(), interactAsks: new WeakMap(), openAsks: new WeakMap() });
      const ran = [];
      const seen = [];
      let turn = 0;
      agent.scripted = async (model, messages) => {
        log.turns.push(model);
        const lib = require('../../src/ai/agent');
        seen.push({ model, messages: structuredClone(lib.historyFor(messages, model)) });
        if (turn >= turns) return { content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn', model };
        const uses = ask(turn++).map(([name, input], i) => ({ type: 'tool_use', id: `t${turn}-${i}`, name, input }));
        return { content: [{ type: 'thinking', thinking: 'x', signature: 's' }, ...uses], stop_reason: 'tool_use', model };
      };
      agent.execute = async function (name, input) { ran.push(name); return run.call(this, name, input, ran.length); };
      const messages = fresh(pick);
      await agent.runOnce(text, (e) => { log.events.push(e); }, [], {}, null, messages);
      return { log, messages, ran, seen, tiers: log.turns.map(tier), ups: notices(log).filter((t) => /failed twice/.test(t)) };
    };
    const broken = () => { throw new Error('Nothing on the page matches "Save".'); };
    // (every tool call has exactly one result, in the message right after it)
    const paired = (messages) => messages.every((m, i) => { const ids = m.role === 'assistant' && Array.isArray(m.content) ? m.content.filter((b) => b.type === 'tool_use').map((b) => b.id) : []; return !ids.length || J(ids) === J((messages[i + 1]?.content || []).filter((b) => b.type === 'tool_result').map((b) => b.tool_use_id)); });

    let r = await play({ run: broken });
    check('the same step fails twice: the next request goes to a model one tier up', J(r.tiers) === J(['fast', 'fast', 'balanced', 'balanced']), J(r.log.turns));
    check('...said once, in plain words', r.ups.length === 1 && /^Auto: moved up to Sonnet 5 because the same step failed twice\.$/.test(r.ups[0]), J(r.ups));
    check('...no tool ran again by itself, and the new model gets the whole history', r.ran.length === 3 && r.seen[2].messages.length === r.seen[1].messages.length + 2, J(r.ran));
    check('...every tool call still has its result, and the other model\'s thinking is not sent on', paired(r.seen[2].messages) && !J(r.seen[2].messages).includes('"thinking"'));
    check('...the pick is still Auto and the label names the new model', r.messages.settings.autoFrom === 'auto' && r.messages.settings.autoLast.id === 'claude-sonnet-5' && r.log.events.filter((e) => e.type === 'auto').length === 2);
    r = await play({ run: broken, turns: 5 });
    check('the step goes on failing: one move only, no climb', J([...new Set(r.tiers)]) === J(['fast', 'balanced']) && r.ups.length === 1, J(r.log.turns));
    r = await play({ run: broken, turns: 6, ask: (n) => [['click', { text: n < 3 ? 'Save' : 'Send it' }]] });
    check('another step failing later in the same message: still one move', !r.tiers.includes('strong') && r.ups.length === 1, J(r.log.turns));
    r = await play({ run: broken, options: CLAUDE, text: `/think ${HEAVY}` });
    check('already the strongest: the run goes on as it was', new Set(r.log.turns).size === 1 && r.tiers[0] === 'strong' && r.ups.length === 0, J(r.log.turns));
    r = await play({ run: broken, pick: 'claude-haiku-5-5' });
    check('a model the user picked is never changed', r.log.turns.length === 4 && r.log.turns.every((m) => m === 'claude-haiku-5-5') && r.ups.length === 0, J(r.log.turns));

    // what is the same step, and what is not
    r = await play({ run: broken, turns: 2, ask: (n) => [['type_text', { element_id: 4, text: n ? '3/4/2026' : '2026-03-04' }]] });
    check('another text into the same field is the same step', r.tiers[2] === 'balanced', J(r.log.turns));
    r = await play({ run: broken, ask: (n) => [['click', { text: `Item ${n}` }]] });
    check('three different steps failing once each: no move', new Set(r.log.turns).size === 1, J(r.log.turns));
    r = await play({ turns: 3, run: (_n, _i, k) => { if (k !== 2) throw new Error('no'); return 'Clicked.'; } });
    check('it worked in between: the count starts again', new Set(r.log.turns).size === 1, J(r.log.turns));
    r = await play({ turns: 3, ask: (n) => (n === 1 ? [['find', { query: 'save' }]] : [['click', { text: n ? ' save ' : 'Save' }]]), run: (n) => { if (n === 'click') throw new Error('no'); return 'found'; } });
    check('another step that worked in between does not reset it, nor does spacing or case', r.tiers[3] === 'balanced', J(r.log.turns));
    r = await play({ turns: 1, ask: () => [['click', { text: 'Save' }], ['click', { text: 'Save' }]], run: broken });
    check('twice in one turn is one failure (the model had not seen the first)', new Set(r.log.turns).size === 1, J(r.log.turns));
    r = await play({ turns: 2, ask: () => [['click', { element_id: 'x'.repeat(3) }]], run: () => 'never' });
    check('the same call refused as invalid input twice counts', r.ran.length === 0 && r.tiers[2] === 'balanced', J(r.log.turns));

    // not the model's failure: never counted
    const no = (e, agent) => { if (e.type === 'approval') setImmediate(() => agent.resolveApproval(e.approvalId, false)); };
    r = await play({ run: async function () { if (!(await this.askApproval('shop.test', (e) => no(e, this), new AbortController().signal))) throw new Error('nope'); return 'ok'; } });
    check('the user said no to the card: not counted', r.ran.length === 3 && new Set(r.log.turns).size === 1, J(r.log.turns));
    r = await play({ run: function (name, input) { return Agent.prototype.executeRaw.call(this, name, input); }, browser: { aiOff: () => true, activeTab: () => ({ id: 1, webContents: { getURL: () => 'https://bank.test/', isDestroyed: () => false } }) } });
    check('a site with AI off: not counted', r.log.events.filter((e) => e.type === 'tool_done' && /turned off AI/.test(e.error)).length === 3 && new Set(r.log.turns).size === 1, J(r.log.events));
    {
      fallback.shared.clear();
      const { agent, log } = makeAgent({ options: CLAUDE });
      agent.ensureAllowed = async () => { throw new Error('refused before it ran'); };
      let n = 0;
      agent.scripted = async (model) => { log.turns.push(model); return n++ < 3 ? { content: [{ type: 'tool_use', id: `g${n}`, name: 'click', input: { text: 'Save' } }], stop_reason: 'tool_use', model } : { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', model }; };
      await once(agent, fresh(), 'hi', log);
      check('a call the approval step refused: not counted', log.turns.length === 4 && new Set(log.turns).size === 1, J(log.turns));
    }
    {
      r = await play({ run: async function (_n, _i, k) { await new Promise(setImmediate); if (k === 2) this.controller.abort(); throw new Error('no'); } });
      check('Stop: no move', r.ran.length === 2 && r.ups.length === 0 && new Set(r.log.turns).size === 1, J(r.log.turns));
    }

    // steps inside batch (it reports text) and fill_form are the loop's to count too
    const inner = (steps) => async function (name) { for (const s of steps) this.noteStep(...s); if (name === 'fill_form') throw new Error('1 of 2 fields failed'); return '1. FAILED'; };
    r = await play({ turns: 2, ask: (n) => (n ? [['click', { text: 'Save' }]] : [['batch', { steps: [{ do: 'click', text: 'Save' }] }]]), run: async function (name) { if (name === 'click') throw new Error('no'); return inner([['click', { text: 'Save' }, false]]).call(this, name); } });
    check('a click that failed in a batch, then by itself: the same step twice', r.tiers[2] === 'balanced', J(r.log.turns));
    r = await play({ turns: 2, ask: (n) => [['fill_form', { fields: n ? [{ label: 'Date', value: 'b' }] : [{ label: 'Name', value: 'x' }, { label: 'Date', value: 'a' }] }]], run: inner([['fill_form', { label: 'Name' }, true], ['fill_form', { label: 'Date' }, false]]) });
    check('one field of a form failing twice, whatever else was filled with it', r.tiers[2] === 'balanced', J(r.log.turns));

    // the new model is another provider's: the history it is sent is valid there
    const mixed = [{ id: 'openai:gpt-6.1-sol', label: 'GPT-6.1 Sol', name: 'GPT-6.1 Sol', group: 'OpenAI' }, CLAUDE[2]];
    r = await play({ options: mixed, run: broken, turns: 2 });
    const chat = require('../../src/ai/providers').toChatMessages('system', r.seen[2].messages, { provider: 'openai', model: 'gpt-6.1-sol' });
    check('Claude to OpenAI mid-run: the turn moves and each call keeps its result', r.log.turns[2] === 'openai:gpt-6.1-sol' && paired(r.seen[2].messages), J(r.log.turns));
    check('...as OpenAI\'s own tool messages too', chat.filter((m) => m.tool_calls).every((m) => { const i = chat.indexOf(m); return m.tool_calls.every((c, k) => chat[i + 1 + k]?.role === 'tool' && chat[i + 1 + k].tool_call_id === c.id); }) && chat.some((m) => m.tool_calls), J(chat).slice(0, 600));
    fallback.shared.clear();
  }

  // 11) a skill's own model, and images
  {
    fallback.shared.clear();
    const { agent, log } = makeAgent({ options: [{ id: 'openrouter:vendor/blind', label: 'Blind', vision: false, group: 'OpenRouter' }, OPTS[1]] });
    const messages = fresh();
    await once(agent, messages, 'what is in this picture', log, {}, [{ media_type: 'image/png', data: 'AAAA' }]);
    check('an image in the message: a model that can see it', log.ran[0].model === 'claude-sonnet-5', J(log.ran));
  }


  {
    const claudeOnly = OPTS.filter((o) => /^claude-/.test(o.id));
    const providerOf = (id) => fallback.providerOf(id);
    fallback.shared.clear();
    let { agent, log } = makeAgent({ options: claudeOnly });
    let messages = fresh();
    await once(agent, messages, 'hi', log);
    const before = Date.now();
    const next = agent.failoverFor(messages, new Error('terminated'), () => {}, { tried: new Set(), allowEngines: false });
    const left = fallback.shared.until(log.ran[0].model, before) - before;
    check('a blip (no HTTP status) with no other provider: no stand-in, and the provider is left alone only briefly', next === null && left > 0 && left <= fallback.COOLDOWN.brief + 50, J({ next, left }));
    await once(agent, messages, 'hi again', log);
    check('the next Auto turn still gets a model (not "no model is available")', log.ran.length === 2 && /^claude-/.test(log.ran[1].model), J(log.ran));
    fallback.shared.clear();
    ({ agent, log } = makeAgent({ options: claudeOnly }));
    messages = fresh('claude-sonnet-5');
    agent.failoverFor(messages, Object.assign(new Error('Service Unavailable'), { status: 503 }), () => {}, { tried: new Set(), allowEngines: false });
    check('a 5xx keeps the full outage cooldown', fallback.shared.until('claude-sonnet-5') - Date.now() > fallback.COOLDOWN.unreachable - 5e3);
    // every candidate cooling (a real limit): Auto uses the one that resets first instead of failing
    fallback.shared.clear();
    ({ agent, log } = makeAgent({ options: OPTS.filter((o) => /^(claude-|openai:)/.test(o.id)) }));
    fallback.shared.mark('claude-sonnet-5', { kind: 'limit', scope: 'provider', resetsAt: Date.now() + 3600e3, exact: true });
    fallback.shared.mark('openai:gpt-5.6', { kind: 'limit', scope: 'provider', resetsAt: Date.now() + 600e3, exact: true });
    await once(agent, fresh(), 'hi', log);
    check('every provider limited: Auto goes to the provider whose limit resets first', log.ran.length === 1 && providerOf(log.ran[0].model) === 'openai', J(log.ran));
    // a real 429 still cools for minutes; a plan usage limit cools the whole provider, and the next chat prefers the other one
    fallback.shared.clear();
    ({ agent, log } = makeAgent({ options: OPTS.filter((o) => /^(claude-|openai:)/.test(o.id)) }));
    const stand = agent.failoverFor(fresh('claude-sonnet-5'), api('RateLimitError', 429, 'rate_limit_error', 'rate limited'), () => {}, { tried: new Set(), allowEngines: false });
    check('a real 429: cooled for minutes (not the brief blip cooldown) and a stand-in answers', Boolean(stand) && fallback.shared.until('claude-sonnet-5') - Date.now() > fallback.COOLDOWN.rate - 5e3, String(stand));
    fallback.shared.clear();
    const limited = agent.failoverFor(fresh('claude-sonnet-5'), new Error('Claude usage limit reached'), () => {}, { tried: new Set(), allowEngines: false });
    check('a usage limit: the whole provider is cooled and the other provider answers', providerOf(limited || '') === 'openai' && fallback.shared.cooling('claude-haiku-5-5'), String(limited));
    await once(agent, fresh(), 'hi', log);
    check('another chat on Auto routes around the limited provider', providerOf(log.ran[0].model) === 'openai', J(log.ran));
    fallback.shared.clear();
  }

  if (failures) { console.log(`\n${failures} auto-agent check(s) failed`); process.exit(1); }
  console.log('\nAll auto-agent checks passed');
})().catch((err) => { console.error(err); process.exit(1); });
