// [desktop steps] The two halves together: the real agent (src/ai/agent.js, features/ai-agents.js for the CLI engines) calling the real
// desktop controller (src/desktop), with only the helper process and the model stood in for. Plain Node: no app, AI, window or profile.
// Run: node test/units/desktop-steps-joined-units.js
require('../helpers/_tmp-cleanup');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Agent, validateInput } = require('../../src/ai/agent');
const planMode = require('../../src/ai/plan-mode');
const policy = require('../../src/desktop/policy');
const { createDesktop } = require('../../src/desktop');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 900)}`}`); };
const J = JSON.stringify;

const APP = 'C:\\Windows\\notepad.exe';
const WIN = { hwnd: 100, pid: 10, hpid: 0, start: 1010, proc: 'notepad', title: 'My Form', exe: APP, description: 'Notepad' };
const TREE = { t: 'ControlType.Window', n: 'My Form', i: 'e1', c: [{ t: 'ControlType.Edit', n: 'Your name', i: 'e2' }, { t: 'ControlType.Button', n: 'Greet', i: 'e3' }] };
const SECRET = 'hunter2 secret words';
const STEPS = [{ action: 'click', element: 'e3' }, { action: 'type', element: 'e2', text: SECRET }, { action: 'press_keys', keys: 'enter' }];
const call = (steps = STEPS, extra = {}) => ({ action: 'steps', args: { id: 'w100', steps, ...extra } });
const READ = { action: 'read_app', args: { id: 'w100' } };

// The real controller over a stand-in helper; `on.<cmd>` may throw or change the computer.
function rig({ allowed = [{ app: policy.exeKey(APP) }] } = {}) {
  const calls = [];
  const on = {};
  const client = {
    call: async (cmd, args = {}) => {
      calls.push(cmd);
      const own = on[cmd] ? await on[cmd](args) : undefined;
      if (own !== undefined) return own;
      if (cmd === 'apps') return { apps: [{ ...WIN }] };
      if (cmd === 'probe') return { title: WIN.title, size: '800x600', windows: [WIN.hwnd], responds: true, userTyping: false, ...(args.dialogs ? { dialogs: [] } : {}) };
      if (cmd === 'tree') return { tree: TREE };
      if (cmd === 'invoke') return { method: 'invoke' };
      if (cmd === 'settext') return { method: 'value' };
      if (cmd === 'keys') return { sent: 1 };
      if (cmd === 'shot') return { image: 'QUJD', w: 800, h: 600, rw: 800, rh: 600 };
      return {};
    },
    abort() {}, destroy() {},
  };
  const controller = createDesktop({ client, platform: 'win32', icon: async () => null,
    winapi: { ok: true, cursor: () => ({ x: 0, y: 0 }), pidUnderCursor: () => 0, foregroundPid: () => 0, escapeDown: () => false, mouseDown: () => false, typing: () => false },
    banner: { async show() {}, async update() {}, hide() {} }, shortcut: { register() {}, unregister() {} },
    settings: { master: () => true, terminals: () => false, allowed: () => allowed, allow() {}, setMaster() {} }, lumen: { pid: 4242, exe: 'C:\\Lumen\\Lumen.exe' }, settleCapMs: 40 });
  const acted = () => calls.filter((c) => ['invoke', 'settext', 'keys', 'typefocus', 'mouse'].includes(c));
  return { controller, calls, on, acted };
}

const browserWith = (r, state) => ({
  activeTab: () => null, tabById: () => null, listTabs: () => [], effectiveModel: (m) => m, aiOff: () => false, noTabReason: () => 'No tab open.', maxSteps: () => 0,
  autoApprove: () => true, bypassPermissions: () => false, handsOff: () => Boolean(state.handsOff), desktopAccess: () => true, desktop: () => r.controller,
});
const newAgent = (r, state = {}, getClient = () => null, cards = []) => {
  const agent = new Agent(browserWith(r, state), getClient, () => ({ model: 'claude-opus-5' }));
  agent.closeSignedInTabs = () => {};
  agent.newActionLog = () => ({});
  agent.undoSummary = () => null;
  agent.askApproval = async (title, emit, signal, opts) => { cards.push({ title, ...opts }); return state.answer !== false; };
  return agent;
};
// A scripted Claude: one desktop call per entry of `inputs`, then an answer.
const scripted = (inputs) => {
  const client = { beta: { messages: { stream: () => {
    const input = inputs.shift();
    const content = input ? [{ type: 'tool_use', id: `tu-${inputs.length}`, name: 'desktop', input: JSON.parse(J(input)) }] : [{ type: 'text', text: 'Done.' }];
    const message = { role: 'assistant', model: 'claude-opus-5', stop_reason: input ? 'tool_use' : 'end_turn', content, usage: { input_tokens: 10, output_tokens: 5 } };
    return { async *[Symbol.asyncIterator]() {}, finalMessage: async () => message };
  } } } };
  return client;
};
async function chat(list, { r = rig(), state = {}, before = null, stop = null } = {}) {
  const cards = [];
  const inputs = [...list];
  const agent = newAgent(r, state, () => scripted.client, cards);
  const client = scripted(inputs);
  scripted.client = client;
  if (before) before(agent);
  if (stop) stop.now = () => agent.stopFor(agent.messages);
  const events = await new Promise((resolve) => { const seen = []; agent.run('use notepad to type a line', (e) => { seen.push(e); if (e.type === 'done') resolve(seen); }); });
  const results = agent.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_result');
  const textOf = (b) => (Array.isArray(b?.content) ? b.content.filter((x) => x.type === 'text').map((x) => x.text).join('\n') : String(b?.content || ''));
  return { agent, r, cards, events, results, last: textOf(results.at(-1)) };
}

(async () => {
  {
    const c = await chat([READ, call(STEPS, { shot: true })]);
    check('the whole list runs through the agent: three helper actions in order, "Ran 3 of 3", a picture and text back', J(c.r.acted()) === J(['invoke', 'settext', 'keys']) && /^Ran 3 of 3\./.test(c.last) && c.results.at(-1).content.map((b) => b.type).join() === 'image,text', c.last);
    check('taint: app text only', c.agent.messages.tainted === true && c.agent.messages.appOnly === true, J([c.agent.messages.tainted, c.agent.messages.appOnly]));
    check('an allowed program: no card', c.cards.length === 0, J(c.cards));
    check('the step row says what is done, never the text', c.events.some((e) => (e.type === 'tool' || e.type === 'tool_update') && /3 steps in an app: clicking, typing, pressing enter/.test(e.label)) && !J(c.events.filter((e) => e.type === 'tool' || e.type === 'tool_update').map((e) => e.label)).includes('hunter2'), J(c.events.filter((e) => e.label).map((e) => e.label)));
  }
  {
    const c = await chat([READ, call()], { r: rig({ allowed: [] }) });
    check('a program not yet allowed: the read asks once, and the list after it asks nothing more', c.cards.length === 1 && /^Ran 3 of 3\./.test(c.last), J([c.cards.map((x) => x.title), c.last]));
  }
  {
    const c = await chat([call([{ action: 'press_keys', keys: 'tab' }, { action: 'press_keys', keys: 'enter' }])], { r: rig({ allowed: [] }) });
    check('a program not yet allowed, the list first: one card for both steps', c.cards.length === 1 && /^Ran 2 of 2\./.test(c.last), J([c.cards, c.last]));
  }
  {
    // the run has read a web page: every list asks, once, naming every step
    const c = await chat([READ, call()], { before: (agent) => { agent.messages.tainted = true; } });
    check('after web content: exactly one card for the list, with no Always, naming each step and the text', c.cards.length === 1 && c.cards[0].noAlways === true && /3 actions/.test(c.cards[0].title) && /1\. click/.test(c.cards[0].args) && c.cards[0].args.includes(SECRET) && /^Ran 3 of 3\./.test(c.last), J([c.cards, c.last]));
    const no = await chat([READ, call()], { before: (agent) => { agent.messages.tainted = true; }, state: { answer: false } });
    check('No on that card: nothing is done', no.r.acted().length === 0, J([no.r.acted(), no.last]));
  }
  {
    const r = rig();
    r.on.settext = () => { throw new Error('That item is gone.'); };
    const c = await chat([READ, call()], { r });
    check('a failed step: the rest is not run and the result says where and why', J(r.acted()) === J(['invoke', 'settext']) && /^Ran 1 of 3\.\nStopped at step 2: /.test(c.last) && /That item is gone\./.test(c.last) && /3\. press_keys enter: not run/.test(c.last), c.last);
  }
  {
    const r = rig();
    const stop = {};
    r.on.invoke = () => { stop.now(); };
    const c = await chat([READ, call()], { r, stop });
    await new Promise((res) => setTimeout(res, 100));
    check('Stop during step 1: no later step runs', J(r.acted()) === J(['invoke']), J([r.acted(), c.events.map((e) => e.type)]));
  }
  {
    const r = rig();
    const state = {};
    r.on.invoke = () => { state.handsOff = true; };
    const c = await chat([READ, call()], { r, state });
    check('hands-off switched on during step 1: stops before step 2 with the reason', J(r.acted()) === J(['invoke']) && /Stopped at step 2: Hands-off mode is on/.test(c.last), c.last);
    const off = await chat([call()], { state: { handsOff: true } });
    check('hands-off from the start: nothing runs', off.r.acted().length === 0 && /Hands-off mode is on/.test(off.last), off.last);
  }
  // ---- the CLI engines: the same call over Lumen's MCP entry (features/ai-agents.js mcpCallTool)
  {
    const mcp = require('../../src/automation/mcp');
    const { setupAiAgents } = require('../../src/features/ai-agents');
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-joined-cli-')));
    const r = rig();
    const state = {};
    const agent = newAgent(r, state);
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
    await callTool('desktop', READ, session);
    const read = await callTool('desktop', call(STEPS, { shot: true }), session);
    check('CLI: the real result is MCP text and an image', read.isError === false && read.content.map((b) => b.type).join() === 'image,text' && /^Ran 3 of 3\./.test(read.content[1].text) && read.content[0].mimeType === 'image/jpeg', J(read).slice(0, 900));
    check('CLI: the chat is tainted (app text only)', chat.tainted === true && chat.appOnly === true, J([chat.tainted, chat.appOnly]));
    const count = r.acted().length;
    state.handsOff = true;
    const refused = await callTool('desktop', call(), session);
    check('CLI: hands-off refuses and nothing runs', refused.isError === true && /Hands-off mode is on/.test(refused.content[0].text) && r.acted().length === count, J(refused));
    state.handsOff = false;
    scope.planMode = true;
    const planned = await callTool('desktop', call(), session);
    check('CLI: plan mode refuses and nothing runs', planned.isError === true && planned.content[0].text === planMode.PLAN_REFUSAL && r.acted().length === count, J(planned));
  }

  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
