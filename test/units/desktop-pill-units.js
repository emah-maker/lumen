// [desktop apps] The banner's Resume and Stop, and the card's, in plain Node: one test for each way they did nothing or did the wrong thing.
// Stop reaches the run that is using the app (not the open chat), two chats share the app without ending each other's session, a paused
// call survives a command-line engine's time limit, a takeover between two calls is waited on, a stopped run cannot bring the banner back,
// and the banner window itself (recreated, hidden while loading, macOS). The clicks on the real page are in test/e2e/desktop-pill.js.
require('../helpers/_tmp-cleanup');
const { createDesktop } = require('../../src/desktop');
const { createBanner, HTML } = require('../../src/desktop/banner');
const { wire } = require('../../src/desktop/wire');
const approvalWait = require('../../src/ai/approval-wait');
const { Agent } = require('../../src/ai/agent');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A wait that may never end on broken code fails by its own check instead of hanging the suite.
const inTime = (p, ms = 4000) => Promise.race([p, new Promise((r) => { const t = setTimeout(r, ms, { hung: true, ok: false, v: 'still waiting' }); t.unref?.(); })]);
const settle = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, v: e.message }));

const word = { hwnd: 1, pid: 10, start: 1, proc: 'WINWORD', title: 'Report - Word', exe: 'C:\\Office\\WINWORD.EXE', description: 'Microsoft Word' };
const cad = { hwnd: 2, pid: 20, start: 1, proc: 'SLDWORKS', title: 'Part1 - SOLIDWORKS', exe: 'C:\\SW\\SLDWORKS.exe', description: 'SOLIDWORKS' };

function rig({ platform = 'win32', deps = {} } = {}) {
  const input = { pressed: false, under: 0, fg: 0, typing: false, at: { x: 0, y: 0 } };
  const winapi = { ok: true, cursor: () => input.at, pidUnderCursor: () => input.under, foregroundPid: () => input.fg, escapeDown: () => false, mouseDown: () => input.pressed, typing: () => input.typing };
  const calls = [];
  const holds = []; // resolvers of helper calls a test keeps in flight
  const client = {
    async call(cmd) {
      calls.push(cmd);
      if (cmd === 'apps') return { apps: [word, cad] };
      if (cmd === 'tree' && client.hold) await new Promise((r) => holds.push(r));
      return { tree: { t: 'ControlType.Window', n: 'F', i: 'e1' }, foreground: true };
    },
    abort() {},
  };
  const banner = { shown: false, paused: false, async show(_a, o) { this.shown = true; this.paused = Boolean(o?.paused); }, async update(o) { if (o.paused !== undefined) this.paused = o.paused; }, hide() { this.shown = false; } };
  const d = createDesktop({ platform, client, winapi, banner, settings: { master: () => true, terminals: () => false, allowed: () => [], allow() {}, setMaster() {} }, icon: async () => null, shortcut: { register() {}, unregister() {} }, lumen: { pid: 4242, exe: 'C:\\Lumen\\Lumen.exe' }, ...deps });
  const run = () => {
    const events = [];
    const ctrl = new AbortController();
    const state = { stops: 0 };
    const ctx = { emit: (e) => events.push(e), signal: ctrl.signal, once: new Set(), tainted: () => false, ask: async () => true, stopRun: () => { state.stops++; ctrl.abort(); } };
    return { ctx, ctrl, events, state, last: () => events[events.length - 1], call: (action, args) => settle(d.run({ action, args }, ctx)) };
  };
  return { d, input, calls, banner, client, holds, run };
}
const takeOver = (r, app = word) => { r.input.under = app.pid; r.input.pressed = true; r.d._poll(); r.input.pressed = false; r.input.under = 0; };

(async () => {
  setInterval(() => {}, 1000); // the session's and the race's timers are unref'd
  // ---- two chats using apps at once
  {
    const r = rig();
    const a = r.run(); const b = r.run();
    await a.call('read_app', { id: 'w1' });
    await b.call('read_app', { id: 'w2' });
    check('two chats: each gets its own card, in its own chat', a.last().app === 'Microsoft Word' && b.last().app === 'SOLIDWORKS' && a.last().id !== b.last().id, J([a.last(), b.last()]));
    r.d.finishRun(a.ctx.signal);
    check('two chats: one chat\'s run ending leaves the other\'s session and banner', r.d.active() && r.banner.shown && a.last().status === 'completed' && b.last().status === 'working', J([a.last(), b.last()]));
    const c = r.run();
    await c.call('read_app', { id: 'w1' });
    c.ctrl.abort(); // that chat's own Stop button
    check('two chats: one chat\'s own Stop ends its part only', r.d.active() && c.last().status === 'stopped' && b.last().status === 'working' && b.state.stops === 0, J([c.last(), b.last()]));
    r.d.stop('banner');
    check('banner Stop: the run using the app is stopped, the ones already over are not', b.state.stops === 1 && b.ctrl.signal.aborted && a.state.stops === 0 && !r.d.active() && !r.banner.shown && b.last().status === 'stopped');
    const both = rig();
    const x = both.run(); const y = both.run();
    await x.call('read_app', { id: 'w1' }); await y.call('read_app', { id: 'w2' });
    both.d.stop('esc');
    check('Stop with two runs on apps stops both', x.state.stops === 1 && y.state.stops === 1 && x.last().status === 'stopped' && y.last().status === 'stopped', J([x.last(), y.last()]));
    const again = await y.call('read_app', { id: 'w2' });
    check('a call that was still on its way after Stop does not bring the banner back', !again.ok && /Stopped by the user/.test(again.v) && !both.d.active() && !both.banner.shown, J(again));
  }

  // ---- the agent: the chat that owns the app is stopped, not the chat that is open
  {
    let ctx = null;
    const agent = new Agent({ desktop: () => ({ run: async (_i, c) => { ctx = c; return 'ok'; }, finishRun() {} }) });
    const open = []; const other = [];
    const openRun = new AbortController(); const otherRun = new AbortController();
    agent.messages = open;
    agent.runs.set(open, { controller: openRun });
    agent.runs.set(other, { controller: otherRun });
    const helper = new AbortController(); // a helper of the other chat's run has a signal of its own
    await agent.inTask(null, helper.signal, async () => {
      await agent.ensureAllowed('desktop', () => {}, helper.signal, { hosts: new Set(), who: 'Claude' });
      await agent.desktopTool({ action: 'list_apps' });
    }, other, null, { ownRun: agent.runs.get(other) });
    check('agent: the call belongs to its chat\'s run (also a helper\'s call)', ctx?.signal === otherRun.signal && typeof ctx.stopRun === 'function', J(Object.keys(ctx || {})));
    ctx?.stopRun?.();
    check('agent: Stop from the banner aborts that run and leaves the open chat\'s reply going', otherRun.signal.aborted && !openRun.signal.aborted);
  }

  // ---- open_app while the user has the app: nothing starts until Resume, and nothing at all after Stop
  for (const end of ['resume', 'stop', 'own stop']) {
    const paint = { hwnd: 3, pid: 30, start: 1, proc: 'mspaint', title: 'Untitled - Paint', exe: 'C:\\Windows\\mspaint.exe', description: 'Paint' };
    const r = rig({ deps: { openWaitMs: 40 } });
    const plain = r.client.call.bind(r.client);
    let launched = 0;
    r.client.call = async (cmd, args, o) => (cmd === 'resolve' ? { found: [{ name: 'Paint', exe: paint.exe, key: 'paint', exact: true }] } : cmd === 'launch' ? (launched++, { ok: true }) : plain(cmd, args, o));
    const a = r.run(); const b = r.run();
    await a.call('read_app', { id: 'w1' });
    takeOver(r);
    const by = end === 'own stop' ? b : a; // (another chat's run may be the one opening; its own Stop ends only its wait)
    const opening = by.call('open_app', { name: 'Paint' });
    await sleep(60);
    check(`open_app while paused (${end}): nothing is started`, r.d.paused() && launched === 0, J([launched, r.d.paused()]));
    if (end === 'resume') r.d.resume(); else if (end === 'stop') r.d.stop('banner'); else b.ctrl.abort();
    const out = await inTime(opening);
    if (end === 'resume') check('open_app: after Resume it starts, once', launched === 1 && out.ok, J([launched, out]));
    else check(`open_app: after ${end === 'stop' ? 'Stop on the bar' : 'the chat\'s own Stop'} nothing is started`, launched === 0 && !out.ok && /Stopped by the user/.test(out.v), J([launched, out]));
    r.d.stop('test');
  }

  // ---- paused while a command-line engine waits: the call is answered before the engine's time limit, kept, and picked up again
  {
    const r = rig();
    const a = r.run();
    await a.call('read_app', { id: 'w2' });
    takeOver(r, cad);
    const watch = approvalWait.watch();
    const running = approvalWait.within(watch, () => a.call('press_keys', { keys: 'enter' }).then((v) => ({ v })));
    const first = await approvalWait.race(running, [{ w: watch, from: 0 }], 40);
    const text = first.waiting ? approvalWait.waitingText('desktop', first.waiting, 1000) : '';
    check('paused: before the engine\'s limit it is told to call again and not to end its reply', Boolean(first.waiting) && /took over SOLIDWORKS/.test(text) && /Call desktop again now with the same input/.test(text) && /Do not end your reply/.test(text), J([first, text]));
    check('paused: nothing was sent to the app', !r.calls.includes('keys'), J(r.calls));
    r.d.resume();
    const got = await approvalWait.race(running, [{ w: watch, from: Date.now() }], 1000);
    check('paused: after Resume the kept call answers once, sends nothing aimed at the old window, and says to read again', got.result?.v.ok === false && /Read the app again/.test(got.result.v.v) && !r.calls.includes('keys') && watch.cards.size === 0, J([got, r.calls]));
    check('paused: the call made after reading again runs', (await a.call('press_keys', { keys: 'enter' })).ok && r.calls.filter((c) => c === 'keys').length === 1, J(r.calls));
  }

  // ---- taken over between two calls; and once the run is over there is nothing to resume, so nothing is offered
  {
    const r = rig();
    const a = r.run();
    await a.call('read_app', { id: 'w1' });
    takeOver(r);
    check('between calls: the takeover pauses, banner and card offer Resume', r.d.paused() && r.banner.paused && a.last().status === 'paused');
    let done = null;
    const next = a.call('press_keys', { keys: 'enter' }).then((v) => { done = v; });
    await sleep(30);
    check('between calls: the next call waits', done === null && !r.calls.includes('keys'));
    r.d.resume();
    done = await inTime(next).then(() => done);
    check('between calls: Resume and the run carries on (the waiting keys are not sent; the next call is)', done?.ok === false && /Read the app again/.test(done.v) && !r.calls.includes('keys') && a.last().status === 'working' && (await a.call('press_keys', { keys: 'enter' })).ok && r.calls.includes('keys'), J(done));
    takeOver(r);
    r.d.finishRun(a.ctx.signal);
    check('the run ends while paused: the banner goes and the card stops offering Resume', !r.d.active() && !r.banner.shown && a.last().status === 'completed');
  }

  // ---- two calls at once: the first one to finish does not expose the other's own keys as the person's
  {
    const r = rig();
    const a = r.run(); const b = r.run();
    await a.call('read_app', { id: 'w1' });
    r.client.hold = true;
    const slow = a.call('read_app', { id: 'w1' });
    const quick = b.call('read_app', { id: 'w1' });
    await sleep(30);
    r.holds.pop()(); // the second finishes first
    await quick;
    await sleep(300); // past the short grace after a call
    r.input.fg = word.pid; r.input.typing = true; r.d._poll(); r.input.typing = false;
    check('a call still running: keys down are the AI\'s, not a takeover', !r.d.paused());
    r.holds.pop()();
    await slow;
    await sleep(300);
    r.input.typing = true; r.d._poll();
    check('no call running: typing in the app is a takeover', r.d.paused());
    r.d.stop('test');
  }

  // ---- macOS: the checks do not count the banner as under the pointer, so pressing it read as pressing in the app
  {
    let covered = true;
    const r = rig({ platform: 'darwin' });
    r.banner.covers = () => covered;
    const a = r.run();
    await a.call('read_app', { id: 'w1' });
    takeOver(r);
    check('macOS: a press on the banner (Resume, "–", a drag) is not a takeover', !r.d.paused());
    covered = false;
    takeOver(r);
    check('macOS: a press in the app still is', r.d.paused());
    r.d.stop('test');
  }

  // ---- the banner window
  {
    const windows = [];
    let finishLoad = null;
    const handlers = new Map();
    class Win {
      constructor(o) { this.o = o; this.shows = 0; this.dead = false; this.on_ = {}; this.sent = []; windows.push(this); this.webContents = { send: (_c, s) => this.sent.push(s), on: (k, f) => { this.on_[k] = f; } }; }
      setAlwaysOnTop() {} setIgnoreMouseEvents() {} setBounds() {} setPosition() {} getPosition() { return [0, 0]; } getBounds() { return { x: 100, y: 10, width: 480, height: 44 }; }
      on(k, f) { this.on_[k] = f; } loadURL() { return new Promise((r) => { finishLoad = r; if (windows.length > 1) r(); }); }
      isDestroyed() { return this.dead; } isVisible() { return this.shows > 0; } showInactive() { this.shows++; } hide() { this.shows = 0; } destroy() { this.dead = true; this.on_.closed?.(); }
    }
    const electron = { BrowserWindow: Win, ipcMain: { on: (c, f) => handlers.set(c, f) }, screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) } };
    const actions = [];
    const b = createBanner({ electron, onAction: (a) => actions.push(a) });
    const loading = b.show('SOLIDWORKS');
    b.hide(); // Stop pressed (or the run over) while the page was still loading
    finishLoad();
    await loading;
    check('banner: hidden while loading, it is not shown afterwards', windows[0].shows === 0, windows[0].shows);
    check('banner: a first click on it goes through on macOS (acceptFirstMouse), still never focusable', windows[0].o.acceptFirstMouse === true && windows[0].o.focusable === false);
    check('banner: page throttling is left on (off, Windows drops every press once the bar has been hidden and shown again)', windows[0].o.webPreferences.backgroundThrottling !== false);
    await b.show('SOLIDWORKS', { paused: true });
    check('banner: covers() knows where it is', b.covers({ x: 120, y: 20 }) && !b.covers({ x: 90, y: 20 }) && !b.covers({ x: 120, y: 60 }) && !b.covers(null));
    const press = (win, what) => handlers.get('desktop-banner:action')({ sender: win.webContents }, what);
    const before = windows[0].sent.length;
    press(windows[0], 'resume');
    check('banner: after a press the page is told how things are (its buttons come back)', J(actions) === J(['resume']) && windows[0].sent.length === before + 1);
    windows[0].destroy();
    await b.show('SOLIDWORKS');
    press(windows[1], 'stop');
    check('banner: a new window after the old one closed is listened to', windows.length === 2 && J(actions) === J(['resume', 'stop']), J([windows.length, actions]));
    windows[1].on_['render-process-gone']();
    await sleep(10);
    press(windows[2] || windows[1], 'stop');
    check('banner: a page that crashed is replaced while the bar is up', windows.length === 3 && windows[1].dead && windows[2].shows === 1 && actions.length === 3, J([windows.length, actions]));
    check('banner page: a press shows at once and the buttons wait for main', /Stopping/.test(HTML) && /Resuming/.test(HTML) && /button:active/.test(HTML));
  }

  // ---- wired: a button with nothing behind it takes the bar away
  {
    const { controller } = wire({ electron: { BrowserWindow: class {}, ipcMain: { on() {} }, screen: {}, app: { getPath: () => '' }, systemPreferences: {}, nativeImage: {}, shell: {}, globalShortcut: {} }, readSettings: () => ({}), writeSettings() {}, hidden: true });
    await controller.banner.show('SOLIDWORKS', { paused: true });
    controller.banner.press('resume');
    check('wire: Resume with no session hides the bar', !controller.banner.visible());
    controller.destroy();
  }

  // ---- [review] two chats: one chat's own Stop while its action is in the helper
  {
    const r = rig();
    let aborts = 0; let fail = [];
    const plain = r.client.call.bind(r.client);
    let hold = false;
    r.client.call = async (cmd, args, o) => (cmd === 'tree' && hold ? new Promise((_res, rej) => fail.push(rej)) : plain(cmd, args, o));
    r.client.abort = () => { aborts++; for (const f of fail.splice(0)) f(Object.assign(new Error('killed'), { aborted: true })); };
    const shown = [];
    r.banner.show = async function (app, o) { this.shown = true; this.paused = Boolean(o?.paused); shown.push(app); };
    const a = r.run(); const b = r.run();
    await b.call('read_app', { id: 'w2' });
    await a.call('read_app', { id: 'w1' });
    hold = true;
    const pending = a.call('read_app', { id: 'w1' });
    await sleep(30);
    a.ctrl.abort(); // that chat's own Stop
    const out = await inTime(pending, 1500);
    check('two chats: a chat\'s own Stop ends its action in the helper, and it says stopped, not taken over', aborts === 1 && /Stopped by the user/.test(out.v), J([aborts, out]));
    check('two chats: the banner and the takeover check move to the other chat\'s app', r.d.active() && r.d.session().app === 'SOLIDWORKS' && shown.at(-1) === 'SOLIDWORKS', J([r.d.session(), shown]));
    hold = false;
    takeOver(r, cad);
    check('two chats: taking over the remaining app pauses', r.d.paused());
    r.d.stop('test');
    // the other way round: B's action is in the helper when A stops: B's is not A's to end
    const s = rig();
    let n = 0; const waits = [];
    const plain2 = s.client.call.bind(s.client);
    let hold2 = false;
    s.client.call = async (cmd, args, o) => (cmd === 'tree' && hold2 ? new Promise((res) => waits.push(res)) : plain2(cmd, args, o));
    s.client.abort = () => { n++; };
    const c = s.run(); const e = s.run();
    await c.call('read_app', { id: 'w1' }); await e.call('read_app', { id: 'w2' });
    hold2 = true;
    const other = e.call('read_app', { id: 'w2' });
    await sleep(30);
    c.ctrl.abort();
    check('two chats: a Stop in one does not end the other\'s action', n === 0, n);
    waits.forEach((f) => f({ tree: { t: 'ControlType.Window', n: 'F', i: 'e1' } }));
    check('two chats: ...which finishes', (await inTime(other)).ok);
    s.d.stop('test');
  }

  // ---- [review] stopped while its banner was loading, another chat calls meanwhile: nothing is sent
  {
    const r = rig();
    const a = r.run(); const b = r.run();
    await a.call('read_app', { id: 'w2' }); await b.call('read_app', { id: 'w1' });
    let open; const gate = new Promise((x) => { open = x; });
    r.banner.show = async function () { this.shown = true; await gate; };
    const pa = a.call('press_keys', { id: 'w2', keys: 'enter' }); await sleep(20);
    const pb = b.call('read_app', { id: 'w1' }); await sleep(20);
    r.calls.length = 0;
    a.ctrl.abort(); open();
    const out = await inTime(pa);
    check('a call whose run was stopped while the banner loaded sends nothing, though another chat called since', /Stopped by the user/.test(out.v) && !r.calls.includes('keys'), J([out, r.calls]));
    await inTime(pb);
    r.d.stop('test');
  }

  // ---- [review 2] a call belongs to the reply it began in, through the real Agent.run() (nothing sets runs by hand)
  {
    let ctx = null; let finished = [];
    const agent = new Agent({ desktop: () => ({ run: async (_i, c) => { ctx = c; return 'ok'; }, finishRun: (s) => finished.push(s) }), activeTab: () => null, tabById: () => null });
    agent.getOptions = () => ({});
    const chat = agent.messages;
    const helpers = []; const inside = []; let turn = 0; let go = null;
    agent.routeAuto = () => {}; agent.standInFor = () => {}; agent.aboutCurrentPage = () => false;
    const desktop = async (signal) => {
      try {
        await agent.ensureAllowed('desktop', () => {}, signal, { hosts: new Set(), who: 'Claude' }); // (an approval awaited first, as a real call does)
        ctx = null; await agent.desktopTool({ action: 'list_apps' });
        return ctx.signal === signal ? 'own' : 'another reply';
      } catch (e) { return e.message; }
    };
    agent.runTask = async (_m, _t, _text, _i, controller) => {
      const scope = [...agent.scopes].pop(); turn++;
      helpers.push({ scope, signal: controller.signal }); // (a helper left working keeps this scope)
      inside.push(await desktop(controller.signal));
      // A parallel helper carries its parent's scope with a few things changed, as startHelpers does.
      inside.push(await agent.inScope({ ...scope, helper: true, gate: null }, () => desktop(controller.signal)));
      if (turn === 2) await new Promise((r) => { go = r; });
    };
    const late = () => agent.inScope(helpers[0].scope, () => desktop(helpers[0].signal));
    const ENDED = /has ended or was stopped/;
    await inTime(agent.run('one', () => {}));
    check('real run: its own call and its helper\'s use apps', inside.join() === 'own,own', inside.join());
    ctx = null;
    check('real run: a helper left working after its reply ended is refused', ENDED.test(await late()) && ctx === null, J(Boolean(ctx)));
    const second = agent.run('two', () => {});
    await sleep(30);
    check('real run: the follow-up message uses apps too', inside.join() === 'own,own,own,own', inside.join());
    ctx = null;
    const mid = await late();
    check('real run: during the newer reply the old helper is refused, not handed that reply', ENDED.test(mid) && ctx === null, mid);
    go?.(); await inTime(second);
    check('real run: each reply\'s end ends its use of apps', finished.length === 2 && finished[0] === helpers[0].signal, finished.length);
    const loose = await agent.inTask(null, new AbortController().signal, () => desktop(undefined), chat);
    check('a call whose reply Lumen cannot name is refused as an internal failure, never guessed', /could not tell which reply/.test(loose), loose);

    // a background run on a command-line engine (features/background-runner.js runCli): it has no agent.run(), and uses apps all the same
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'src', 'features', 'background-runner.js'), 'utf8');
    check('background command-line run: it names its reply to the tools and ends its use of apps', /agent\.runs\?\.set\(agent\.messages, rec\)/.test(src) && /agent\.messages, null, \{ ownRun: rec \}/.test(src) && /agent\.desktopFinish\?\.\(controller\.signal\)/.test(src));
    agent.runs.clear();

    // Claude Code's follow-up turn after a background helper: it may use apps, and its end takes the banner with it
    let during = '';
    const followChat = Object.assign([], { settings: { model: 'x' } });
    agent.runs.clear(); finished = [];
    agent.finishClaudeCodeTurn = async () => {};
    const engine = { run: async (o) => { await sleep(10); during = await agent.inScope(o.scope, async () => { await agent.ensureAllowed('desktop', () => {}, undefined, { hosts: new Set(), who: 'Claude' }); return agent.desktopTool({ action: 'list_apps' }); }).then(() => 'used', (e) => e.message); return {}; } };
    await inTime(agent.claudeFollowUp(followChat, { engine, proc: {}, spawn: {}, routed: {}, emit: () => {}, hosts: new Set(), scope: null }));
    check('follow-up turn: it may use apps', during === 'used', during);
    check('follow-up turn: when it ends, the use of the app ends with it', finished.length === 1 && finished[0] === ctx.signal, finished.length);
  }

  // ---- [review] a run that ended is not given the app again, and the wait at the pill cannot be entered without a way to stop it
  {
    const r = rig();
    const a = r.run(); const b = r.run();
    await a.call('read_app', { id: 'w1' });
    r.d.finishRun(a.ctx.signal);
    const late = await a.call('read_app', { id: 'w1' });
    check('after its run finished, a late call brings no banner back', !late.ok && !r.d.active(), J(late));
    await b.call('read_app', { id: 'w1' });
    takeOver(r);
    let why = '';
    await inTime(Promise.resolve().then(() => r.d._gate()).catch((e) => { why = e.message; }), 500);
    check('the wait for Resume refuses a caller that names no run', /signal/.test(why), why || 'it waited');
    r.d.stop('test');
  }

  // ---- [review] one waiting action per run
  {
    const r = rig();
    const a = r.run();
    await a.call('read_app', { id: 'w1' });
    takeOver(r);
    const first = a.call('press_keys', { keys: 'enter' });
    await sleep(30);
    const second = await inTime(a.call('press_keys', { keys: 'tab' }), 800);
    check('paused: a second, different action of the same run is refused while one waits', !second.hung && !second.ok && /another desktop action in this reply is waiting/.test(second.v), J(second));
    r.d.resume();
    await inTime(first);
    check('...and Resume sends neither', !r.calls.includes('keys'), J(r.calls));
    r.d.stop('test');
  }

  // ---- [review 2] the bar's Stop: the reply whose app it names, and any with an action in the app or waiting; a card's Stop: its own reply
  {
    const r = rig();
    const a = r.run(); const b = r.run();
    await a.call('read_app', { id: 'w1' }); await b.call('read_app', { id: 'w2' }); // (the bar names b's app; a read a web page since)
    r.d.stop('banner');
    check('bar Stop: the reply that owns the named app is stopped; an earlier one with nothing in an app keeps going, its card finished', b.ctrl.signal.aborted && b.last().status === 'stopped' && !a.ctrl.signal.aborted && a.last().status === 'completed' && !r.d.active(), J([a.last(), b.last()]));

    const w = rig();
    const c = w.run(); const e = w.run();
    await c.call('read_app', { id: 'w1' });
    w.client.hold = true;
    const waiting = c.call('read_app', { id: 'w1' }); // (still in the app when the other chat uses one)
    await sleep(30);
    w.client.hold = false;
    await e.call('read_app', { id: 'w2' });
    w.d.stop('banner');
    for (const release of w.holds) release();
    await inTime(waiting);
    check('bar Stop: a reply with an action still in an app is stopped too', c.ctrl.signal.aborted && e.ctrl.signal.aborted, J([c.ctrl.signal.aborted, e.ctrl.signal.aborted]));

    const all = rig();
    const f = all.run(); const g = all.run();
    await f.call('read_app', { id: 'w1' }); await g.call('read_app', { id: 'w2' });
    all.d.stop('esc');
    check('Esc held stops every reply that used an app', f.ctrl.signal.aborted && g.ctrl.signal.aborted);

    const k = rig();
    const h = k.run(); const i = k.run();
    await h.call('read_app', { id: 'w1' }); await i.call('read_app', { id: 'w2' });
    const did = k.d.stopCard?.(h.last().id);
    check('card Stop: that card\'s reply only, even when the other was the last to use an app', did === true && h.ctrl.signal.aborted && h.last().status === 'stopped' && !i.ctrl.signal.aborted && i.last().status === 'working' && k.d.active() && k.banner.shown, J([did, h.last(), i.last()]));
    check('card Stop: an unknown or finished card stops nothing', k.d.stopCard?.(h.last().id) === false && k.d.stopCard?.('nope') === false && !i.ctrl.signal.aborted);
    const late = await h.call('read_app', { id: 'w1' });
    check('card Stop: a late call of that reply is not given the app back', !late.ok && /Stopped by the user/.test(late.v), J(late));
    const firstCard = i.last().id;
    await i.call('read_app', { id: 'w1' }); // (the same reply moves to another program: a second card)
    check('card Stop: an earlier card of the reply still stops it', i.last().id !== firstCard && k.d.stopCard?.(firstCard) === true && i.ctrl.signal.aborted && !k.d.active(), J([firstCard, i.last()]));

    const p = rig();
    const m = p.run(); const n = p.run();
    await m.call('read_app', { id: 'w1' }); await n.call('read_app', { id: 'w2' });
    takeOver(p, cad);
    const nWait = n.call('press_keys', { keys: 'enter' });
    await sleep(30);
    p.d.stopCard?.(n.last().id);
    const out = await inTime(nWait);
    check('card Stop while paused: that reply\'s waiting call ends, the other stays paused with its Resume', !out.hung && !out.ok && /Stopped by the user/.test(out.v) && p.d.paused() && p.banner.shown && !m.ctrl.signal.aborted && m.last().status === 'paused', J([out, m.last()]));
    p.d.stop('test');

    const main = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'src', 'main.js'), 'utf8');
    check('main: a card\'s Stop names its card', /startsWith\('stop:'\)\) desktopWired\.controller\.stopCard\(/.test(main));
    for (const file of ['desktop-card.js', 'step-ui.js']) check(`${file}: Stop sends its card's id`, /desktopControl\?\.\(`stop:\$\{card\./.test(require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'src', 'renderer', file), 'utf8')));
  }

  // ---- [review 2] a paused use of an app always has a visible Resume
  {
    const paint = { hwnd: 3, pid: 30, start: 1, proc: 'mspaint', title: 'Untitled - Paint', exe: 'C:\\Windows\\mspaint.exe', description: 'Paint' };
    const r = rig({ deps: { openWaitMs: 40 } });
    const plain = r.client.call.bind(r.client);
    let launched = 0;
    r.client.call = async (cmd, args, o) => (cmd === 'resolve' ? { found: [{ name: 'Paint', exe: paint.exe, key: 'paint', exact: true }] } : cmd === 'launch' ? (launched++, { ok: true }) : plain(cmd, args, o));
    const a = r.run(); const b = r.run();
    await a.call('read_app', { id: 'w1' });
    takeOver(r);
    const opening = b.call('open_app', { name: 'Paint' }); // (b waits, with no window and no card)
    await sleep(60);
    a.ctrl.abort(); // a's own chat Stop
    await sleep(20);
    check('the bar stays while paused, though the only reply left has no window yet', r.d.paused() && r.banner.shown && r.banner.paused, J([r.d.paused(), r.banner]));
    r.d.resume();
    const out = await inTime(opening);
    check('...and Resume there lets it start the program', launched === 1 && out.ok, J([launched, out]));
    r.d.stop('test');
  }

  // ---- [review] engines' own time limits
  {
    const grok = require('../../src/ai/grok-build');
    check('grok: its config gives a tool call the long limit a paused call relies on', /\[mcp_servers\.lumen\][^[]*tool_timeout_sec = 1800/.test(grok.grokConfig({ gate: 'gate.cmd' })));
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'src', 'features', 'ai-agents.js'), 'utf8');
    check('a waiting call is parked just under each engine\'s limit where it has a known one (Claude Code and Grok 30 min, Codex 10 min)', /kind === 'claudecode' \|\| owner\?\.kind === 'grokbuild' \? aw\.ENGINE_TOOL_TIMEOUT_MS - 60000 : owner\?\.kind === 'codex' \? 550000 : aw\.OUTSIDE_WAIT_MS/.test(src));
  }

  console.log(failures ? `${failures} failed` : 'all passed');
  process.exit(failures ? 1 : 0);
})();
