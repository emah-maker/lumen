// [desktop steps] The AI-facing and chat half of desktop({ action: 'steps' }) (agent.js, features/ai-agents.js, step labels), plain Node:
// a stand-in controller and a scripted model, no real app, AI, window or profile. The controller itself (src/desktop) has its own tests.
require('../helpers/_tmp-cleanup');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Agent, requestFor, validateInput, DEFAULT_MODEL } = require('../../src/ai/agent');
const planMode = require('../../src/ai/plan-mode');
const policy = require('../../src/desktop/policy');
const stepLabels = require('../../src/renderer/step-labels');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 600)}`}`); };
const J = JSON.stringify;

// The label is the controller's (policy.stepLabel): here only that the step row and the saved chat carry what it says.
const realLabel = policy.stepLabel;
policy.stepLabel = (action, args, name) => (action === 'steps' ? `${Array.isArray(args.steps) ? args.steps.length : 0} steps in an app` : realLabel(action, args, name));

const STEPS = [{ action: 'click', element: 'e2' }, { action: 'type', element: 'e3', text: 'hunter2 secret words' }, { action: 'press_keys', keys: 'Enter' }];
const call = (steps = STEPS, extra = {}) => ({ action: 'steps', args: { name: 'notepad', steps, ...extra } });

// A stand-in controller keeping the agreed interface. Its work runs on a queue made before any call, as a real one may, so nothing here
// depends on the caller's async context reaching beforeStep / afterStep by itself.
const jobs = [];
let wake = null;
(async () => { for (;;) { if (!jobs.length) await new Promise((r) => { wake = r; }); const job = jobs.shift(); if (job) await job(); } })();
const queued = (fn) => new Promise((resolve, reject) => { jobs.push(() => fn().then(resolve, reject)); wake?.(); });
function standIn({ fail = -1, between = () => {} } = {}) {
  const ran = [];
  const ctxs = [];
  const run = (input, ctx) => queued(async () => {
    ctxs.push(ctx);
    const steps = input.args.steps;
    let done = 0;
    let stopped = '';
    for (const [i, raw] of steps.entries()) {
      const { action, ...args } = raw;
      const step = { action, args };
      const no = await Promise.resolve().then(() => ctx.beforeStep(step, i)).catch((err) => err.message);
      if (no) { stopped = `Stopped at step ${i + 1}: ${no}`; break; }
      if (i === fail) { await ctx.afterStep(step, false, 'That item is gone.'); stopped = `Stopped at step ${i + 1}: That item is gone.`; break; }
      ran.push(action);
      done++;
      await ctx.afterStep(step, true);
      await between(i);
    }
    const text = `Ran ${done} of ${steps.length}.${stopped ? ` ${stopped}` : ''}`;
    return input.args.shot ? [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } }, { type: 'text', text }] : [{ type: 'text', text }];
  });
  return { ran, ctxs, controller: { run, finishRun() {} } };
}

const browserWith = (rig, state = {}) => ({
  activeTab: () => null, tabById: () => null, listTabs: () => [], effectiveModel: (m) => m, aiOff: () => false, noTabReason: () => 'No tab open.', maxSteps: () => 0,
  autoApprove: () => true, bypassPermissions: () => false, handsOff: () => Boolean(state.handsOff), desktopAccess: () => true, desktop: () => rig.controller,
});
const newAgent = (rig, state, getClient = () => null) => {
  const agent = new Agent(browserWith(rig, state), getClient, () => ({ model: 'claude-opus-5' }));
  agent.closeSignedInTabs = () => {};
  agent.newActionLog = () => ({});
  agent.undoSummary = () => null;
  return agent;
};
// A scripted Claude: one desktop call with `input`, then an answer.
const scripted = (input) => {
  const requests = [];
  const client = { beta: { messages: { stream: (params) => {
    const n = requests.length;
    requests.push(JSON.parse(JSON.stringify(params.messages)));
    const content = n === 0 ? [{ type: 'tool_use', id: 'tu-0', name: 'desktop', input: JSON.parse(J(input)) }] : [{ type: 'text', text: 'Done.' }];
    const message = { role: 'assistant', model: 'claude-opus-5', stop_reason: n === 0 ? 'tool_use' : 'end_turn', content, usage: { input_tokens: 10, output_tokens: 5 } };
    return { async *[Symbol.asyncIterator]() {}, finalMessage: async () => message };
  } } } };
  return { client, requests };
};
async function chatRun(input, { rig = standIn(), state = {}, stop = null } = {}) {
  const { client, requests } = scripted(input);
  const agent = newAgent(rig, state, () => client);
  const counted = [];
  const real = agent.stepResults.bind(agent);
  agent.stepResults = (...a) => { const r = real(...a); counted.push(r); return r; };
  if (stop) stop.now = () => agent.stopFor(agent.messages);
  const events = await new Promise((resolve) => { const seen = []; agent.run('use notepad to type a line', (e) => { seen.push(e); if (e.type === 'done') resolve(seen); }); });
  const result = agent.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((b) => b.type === 'tool_result');
  return { agent, rig, requests, events, counted: counted[0] || [], result };
}
const textOf = (result) => (Array.isArray(result?.content) ? result.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : String(result?.content || ''));

(async () => {
  // ---- the definition
  {
    const chat = Object.assign([{ role: 'user', content: 'hi' }], { settings: { model: DEFAULT_MODEL } });
    const def = requestFor(chat.settings, chat, undefined, { desktop: true }).tools.find((t) => t.name === 'desktop');
    check('definition: steps is an action, the description gives its shape and the limit of 10', def.input_schema.properties.action.enum.includes('steps') && /up to 10: args\.steps \[\{action,\.\.\.\}\]/.test(def.description) && /shot: picture/.test(def.description), def.description);
    check('definition: description at most 370 characters, the whole definition under 700', def.description.length <= 370 && J(def).length < 700, `${def.description.length} ${J(def).length}`);
    check('input: steps with args passes; a different spelling or args that is not an object does not', validateInput('desktop', call()) === null && validateInput('desktop', { action: 'Steps', args: {} }) !== null && validateInput('desktop', { action: 'steps', args: '[]' }) !== null, validateInput('desktop', { action: 'Steps', args: {} }));
  }

  // ---- the gates, well formed and not
  const SHAPES = [
    ['well formed', call()],
    ['no args', { action: 'steps' }],
    ['steps not a list', call('click e2')],
    ['an unknown action', call([{ action: 'run_shell' }])],
    ['nested steps', call([{ action: 'steps', steps: STEPS }])],
    ['only waits', call([{ action: 'wait' }])],
  ];
  for (const [label, input] of SHAPES) {
    const rig = standIn();
    const state = { handsOff: false };
    const agent = newAgent(rig, state);
    const signal = new AbortController().signal;
    const gate = async (scope) => { try { await agent.inTask(null, signal, () => agent.ensureAllowed('desktop', () => {}, signal, { input, run: scope }), scope.chat, null, scope); return ''; } catch (err) { return err.message; } };
    const plain = { hosts: new Set(), chat: [] };
    const allowed = await gate(plain);
    check(`gate (${label}): taints the run, app text only`, allowed === '' && plain.chat.tainted === true && plain.chat.appOnly === true, J([allowed, plain.chat.tainted, plain.chat.appOnly]));
    state.handsOff = true;
    const off = { hosts: new Set(), chat: [] };
    const refused = await gate(off);
    check(`gate (${label}): hands-off refuses it before anything runs`, /Hands-off mode is on/.test(refused) && !off.chat.tainted, refused);
    state.handsOff = false;
    const planning = await gate({ hosts: new Set(), chat: [], planMode: true });
    check(`gate (${label}): plan mode refuses it`, planning === planMode.PLAN_REFUSAL && planMode.planToolError('desktop', input) === planMode.PLAN_REFUSAL, planning);
  }

  // ---- a chat: the call, its result, its label, the saved and reopened chat
  {
    const r = await chatRun(call(STEPS, { shot: true }));
    check('run: every step ran, and the result says so', J(r.rig.ran) === J(['click', 'type', 'press_keys']) && /^Ran 3 of 3\./.test(textOf(r.result)), textOf(r.result));
    check('run: the picture and the text reach the model\'s next request', r.requests[1].at(-1).content[0].content.map((b) => b.type).join() === 'image,text', J(r.requests[1].at(-1)));
    check('run: the chat is tainted afterwards (app text)', r.agent.messages.tainted === true && r.agent.messages.appOnly === true, J([r.agent.messages.tainted, r.agent.messages.appOnly]));
    check('failure count: each step counted as done, then the call', r.counted.length === 4 && r.counted.every((c) => c.ok), J(r.counted));
    const row = r.events.find((e) => e.type === 'tool');
    check('label: the step row carries the controller\'s line for steps', row?.label === '3 steps in an app' && r.events.some((e) => e.type === 'tool_done' && e.ok), J(row));
    // main.js keeps { label, input: compactInput(...) } with the reply; step-ui.js restoreNodes shows label(name, input) || saved label.
    const saved = stepLabels.compactInput(row.name, row.input);
    const L = stepLabels.create((key) => key);
    check('saved chat: keeps the action, never the steps or the text typed in them', J(saved) === J({ action: 'steps' }) && !J(saved).includes('hunter2'), J(saved));
    check('reopened chat: shows the saved label, live and for a CLI chat\'s name too', L.label('desktop', saved) === '' && L.label('mcp__lumen__desktop', saved) === '', L.label('desktop', saved));
  }
  {
    const r = await chatRun(call(), { rig: standIn({ fail: 1 }) });
    check('failed step: the run stops there and the result says where', J(r.rig.ran) === J(['click']) && /^Ran 1 of 3\. Stopped at step 2: That item is gone\./.test(textOf(r.result)), textOf(r.result));
    check('failed step: reaches noteStep (not counted as a success of the call)', r.counted.length === 2 && r.counted[0].ok === true && r.counted[1].ok === false && /"desktop"/.test(r.counted[1].key) && r.counted[1].excused === false, J(r.counted));
  }
  {
    const stop = {};
    const rig = standIn({ between: (i) => { if (i === 0) stop.now(); } });
    const r = await chatRun(call(), { rig, stop });
    await new Promise((res) => setTimeout(res, 20)); // (the stand-in's own loop ends after the call was given up)
    check('Stop between steps: no later step runs', J(rig.ran) === J(['click']) && r.events.some((e) => e.type === 'tool_done' && e.stopped), J([rig.ran, r.events.map((e) => e.type)]));
  }
  {
    const state = {};
    const r = await chatRun(call(), { state, rig: standIn({ between: (i) => { if (i === 0) state.handsOff = true; } }) });
    check('hands-off switched on mid-run: stops before the next step with the reason', J(r.rig.ran) === J(['click']) && /Stopped at step 2: Hands-off mode is on/.test(textOf(r.result)), textOf(r.result));
  }
  {
    const r = await chatRun(call([{ action: 'click', element: 'e2' }, { action: 'open_app', name: 'calc' }, { action: 'click', element: 'e3' }]));
    check('a step that is not allowed: nothing from it on runs, even if the controller would', J(r.rig.ran) === J(['click']) && /Stopped at step 2: "open_app" cannot be a step/.test(textOf(r.result)), textOf(r.result));
    const ctx = r.rig.ctxs[0];
    for (const action of ['steps', 'read_app', 'screenshot_app', 'focus_app', '', undefined]) check(`beforeStep refuses "${action}"`, /cannot be a step/.test(String(ctx.beforeStep({ action, args: {} }, 0))), String(ctx.beforeStep({ action, args: {} }, 0)));
    check('beforeStep lets the seven step actions through', ['click', 'type', 'press_keys', 'click_at', 'drag', 'scroll', 'wait'].every((action) => ctx.beforeStep({ action, args: {} }, 0) === null));
  }

  // ---- the CLI engines: the same call over Lumen's MCP entry (features/ai-agents.js mcpCallTool), text and picture
  {
    const mcp = require('../../src/automation/mcp');
    const { setupAiAgents } = require('../../src/features/ai-agents');
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-steps-cli-')));
    const rig = standIn();
    const state = {};
    const agent = newAgent(rig, state);
    const controller = new AbortController();
    const chat = [];
    // (as in the app: the chat's run is on the list, and the engine run's scope names it)
    const ownRun = { controller };
    agent.runs.set(chat, ownRun);
    const scope = { hosts: new Set(), chat, tabId: null, signal: controller.signal, ownRun };
    agent.engineScope = () => scope;
    let callTool = null;
    const realStart = mcp.startServer;
    mcp.startServer = (o) => { callTool = o.callTool; return { disconnectAll() {}, close() {} }; };
    const handlers = {};
    const on = (ch, fn) => { handlers[ch] = fn; };
    setupAiAgents({
      app: { getPath: () => tmp, on() {} }, ipcMain: { handle: on, on }, agent, tools: [], validateToolInput: validateInput,
      readSettings: () => ({ mcpEnabled: true }), writeSettings: () => {}, ui: () => ({ send() {} }),
    });
    try { await handlers['mcp:set-enabled']({}, true); } finally { mcp.startServer = realStart; }
    const events = [];
    const tag = 'b'.repeat(36);
    agent.engines.claudecode.active = { tag, emit: (e) => events.push(e), signal: controller.signal, agent: null, tools: 0, inflight: 0, dog: null, arm: () => {} };
    const session = { engine: tag, clientName: 'claude', controller };
    const out = await callTool('desktop', call(STEPS, { shot: true }), session);
    check('CLI: the result is MCP text and an image', out.isError === false && J(out.content) === J([{ type: 'image', data: 'QUJD', mimeType: 'image/jpeg' }, { type: 'text', text: 'Ran 3 of 3.' }]), J(out));
    check('CLI: the chat is tainted (app text), and the row is named', chat.tainted === true && chat.appOnly === true && events.some((e) => (e.type === 'tool' || e.type === 'tool_update') && e.label === '3 steps in an app'), J([chat.tainted, events]));
    state.handsOff = true;
    const ranBefore = rig.ran.length;
    const refused = await callTool('desktop', call(), session);
    check('CLI: hands-off refuses the call and nothing runs', refused.isError === true && /Hands-off mode is on/.test(refused.content[0].text) && rig.ran.length === ranBefore, J(refused));
    state.handsOff = false;
    scope.planMode = true;
    const planned = await callTool('desktop', call(), session);
    check('CLI: plan mode refuses the call and nothing runs', planned.isError === true && planned.content[0].text === planMode.PLAN_REFUSAL && rig.ran.length === ranBefore, J(planned));
  }

  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
