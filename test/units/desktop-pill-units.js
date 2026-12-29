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
    }, other);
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
    const out = await opening;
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
    check('paused: after Resume the kept call runs, once', got.result?.v.ok === true && r.calls.filter((c) => c === 'keys').length === 1 && watch.cards.size === 0, J([got, r.calls]));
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
    await next;
    check('between calls: Resume and the run carries on', done?.ok === true && r.calls.includes('keys') && a.last().status === 'working', J(done));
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

  console.log(failures ? `${failures} failed` : 'all passed');
  process.exit(failures ? 1 : 0);
})();
