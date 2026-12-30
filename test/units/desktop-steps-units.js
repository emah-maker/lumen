// [desktop steps] desktop({ action: 'steps' }) in the controller (src/desktop/steps.js), with a stand-in helper: the list is checked before
// anything runs; one card names every step when a card is needed; it stops at the first failure, at anything the model has not seen
// (another window, a new title, a busy program), at the person and at Stop; and it cannot be used to get past a single action's checks.
// The real helper is driven in test/e2e/desktop-steps.js. Run: node test/units/desktop-steps-units.js
'use strict';

const fs = require('fs');
const path = require('path');
const policy = require('../../src/desktop/policy');
const { createDesktop } = require('../../src/desktop');

let failures = 0;
const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail ?? '').slice(0, 600)}`}`); };
const J = (v) => JSON.stringify(v);

// (a document program: what is read in it does not count as untrusted for acting in it; see the one that is not, below)
const APP = 'C:\\Windows\\notepad.exe';
const win = (hwnd = 100, extra = {}) => ({ hwnd, pid: 10, hpid: 0, start: 1010, proc: 'notepad', title: 'My Form', exe: APP, description: 'Notepad', ...extra });
const TREE = { t: 'ControlType.Window', n: 'My Form', i: 'e1', c: [{ t: 'ControlType.Edit', n: 'Your name', i: 'e2' }, { t: 'ControlType.Button', n: 'Greet', i: 'e3' }, { pw: true }] };

// store: what the stand-in computer looks like now. `on.<cmd>(args)` may change it, throw, or answer.
function rig({ apps = [win()], allowed = [{ app: policy.exeKey(APP) }], terminals = false, tainted = false, platform = 'win32', deps = {} } = {}) {
  const calls = [];
  const asked = [];
  const events = [];
  const store = { apps, title: apps[0].title, windows: apps.map((w) => w.hwnd), size: '800x600', responds: true, userTyping: false, answer: true };
  const on = {};
  const pending = new Set();
  const client = {
    call: async (cmd, args = {}) => {
      calls.push([cmd, args]);
      const own = on[cmd] ? await on[cmd](args) : undefined;
      if (own !== undefined) return own;
      if (cmd === 'apps') return { apps: store.apps.map((w) => ({ ...w })) };
      if (cmd === 'probe') return store.windows.includes(args.hwnd) ? { title: store.title, size: store.size, windows: [...store.windows], responds: store.responds, userTyping: store.userTyping, ...(args.dialogs ? { dialogs: [] } : {}) } : { gone: true, windows: [...store.windows] };
      if (cmd === 'tree') return { tree: TREE };
      if (cmd === 'invoke') return { method: 'invoke' };
      if (cmd === 'settext') return { method: 'value' };
      if (cmd === 'keys') return { sent: 1 };
      if (cmd === 'typefocus') return { method: 'keys' };
      if (cmd === 'shot') return { image: 'QUJD', w: 800, h: 600, rw: 800, rh: 600 };
      if (cmd === 'mouse') return args.via === 'uia' ? { skip: 'no pattern' } : { at: [], method: 'post' };
      return {};
    },
    abort(why) { for (const rej of pending) rej(Object.assign(new Error(why), { aborted: true })); pending.clear(); },
    destroy() {},
  };
  // a call that stays in flight until Stop or a takeover cuts it off
  const hang = () => new Promise((resolve, reject) => pending.add(reject));
  const abort = new AbortController();
  const ctx = { emit: (e) => events.push(e), signal: abort.signal, once: new Set(), tainted: () => tainted, ask: async (card) => { asked.push(card); return store.answer; } };
  const winapi = { ok: true, cursor: () => ({ x: 0, y: 0 }), pidUnderCursor: () => store.under || 0, foregroundPid: () => 0, escapeDown: () => false, mouseDown: () => Boolean(store.pressed), typing: () => false };
  const d = createDesktop({ client, winapi, platform, stopRun: () => abort.abort(), icon: async () => null, banner: { async show() {}, async update() {}, hide() {} }, shortcut: { register() {}, unregister() {} },
    settings: { master: () => true, terminals: () => terminals, allowed: () => allowed, allow() {}, setMaster() {} }, lumen: { pid: 4242, exe: 'C:\\Lumen\\Lumen.exe' }, settleCapMs: 40, ...deps });
  const run = (action, args = {}) => d.run({ action, args }, ctx);
  const sent = () => calls.map(([c]) => c).filter((c) => ['invoke', 'settext', 'keys', 'typefocus', 'mouse'].includes(c));
  const steps = async (list, extra = {}) => {
    const out = await run('steps', { id: 'w100', steps: list, ...extra });
    return { out, text: out.find((b) => b.type === 'text').text, image: out.find((b) => b.type === 'image') };
  };
  const read = async () => { await run('read_app', { id: 'w100' }); await new Promise((r) => setTimeout(r, 20)); }; // (the card's first picture is taken just after)
  return { d, calls, asked, events, store, on, hang, abort, ctx, run, steps, read, sent };
}
const rejects = async (p) => { try { await p; return ''; } catch (err) { return err.message; } };

const CLICK = { action: 'click', element: 'e3' };
const TYPE = { action: 'type', element: 'e2', text: 'Ada' };
const ENTER = { action: 'press_keys', keys: 'enter' };

(async () => {
  {
    const r = rig();
    await r.read();
    const res = await r.steps([TYPE, ENTER, CLICK]);
    check('three steps run in order in one call, and the result says so with one line each and the window\'s fresh outline', /^Ran 3 of 3\.\n1\. type e2 \(3 characters\): done\n2\. press_keys enter: done\n3\. click e3: done\n/.test(res.text) && J(r.sent()) === J(['settext', 'keys', 'invoke']) && /\[e3\] Button "Greet"/.test(res.text) && /untrusted_page_content/.test(res.text), res.text);
    check('no picture unless shot is asked for; the typed text is not repeated in the step lines', !res.image && !res.text.split('\n\n')[0].includes('Ada'), res.text);
    check('an element step tells the helper what the item was when it was read', J(r.calls.find(([c]) => c === 'settext')[1].expect) === J({ t: 'Edit', n: 'Your name' }) && J(r.calls.find(([c]) => c === 'invoke')[1].expect) === J({ t: 'Button', n: 'Greet' }));
    const lists = r.calls.slice(r.calls.findIndex(([c]) => c === 'probe'), r.calls.findIndex(([c]) => c === 'invoke')).filter(([c]) => c === 'apps').length;
    check('between the steps the window is probed, not found again in a list of every window', lists === 0, J(r.calls.map(([c]) => c)));
    check('an app already allowed, nothing untrusted read: no card at all', r.asked.length === 0, J(r.asked));
    const shot = await r.steps([CLICK], { shot: true });
    check('shot: true adds a picture', shot.image?.source.data === 'QUJD', J(shot.out));
  }

  // ---- the whole list is checked before anything runs
  {
    const r = rig();
    await r.read();
    const bad = async (list) => rejects(r.steps(list));
    const many = Array.from({ length: 11 }, () => CLICK);
    check('at most 10 steps', /At most 10/.test(await bad(many)));
    for (const action of ['open_app', 'focus_app', 'read_app', 'screenshot_app', 'list_apps', 'steps']) check(`${action} cannot be a step`, /cannot be a step/.test(await bad([CLICK, { action }])), await bad([CLICK, { action }]));
    check('a step cannot name another window', /one window/.test(await bad([CLICK, { ...ENTER, id: 'w200' }])) && /one window/.test(await bad([{ ...ENTER, name: 'Other' }])));
    check('an id that was not in the read', /no item e9/.test(await bad([CLICK, { action: 'click', element: 'e9' }])));
    check('a key that is never sent', /Step 2/.test(await bad([CLICK, { action: 'press_keys', keys: 'alt+f4' }])));
    check('typed characters add up', /at most 2000/.test(await bad([{ ...TYPE, text: 'x'.repeat(1500) }, { ...TYPE, text: 'x'.repeat(600) }])) && /limited to 500/.test(await bad([{ action: 'type', text: 'x'.repeat(501) }])));
    check('waits are bounded, each and together', /from 1 to 3000/.test(await bad([{ action: 'wait', ms: 4000 }])) && /add up to at most 6000/.test(await bad([{ action: 'wait', ms: 3000 }, { action: 'wait', ms: 3000 }, { action: 'wait', ms: 1 }])));
    check('a pixel step needs a screenshot', /screenshot_app/.test(await bad([{ action: 'click_at', x: 1, y: 1 }])));
    await r.run('screenshot_app', { id: 'w100' });
    check('a pixel outside the picture', /outside the screenshot/.test(await bad([{ action: 'wait', ms: 1 }, { action: 'click_at', x: 900, y: 1 }])));
    const after = async (first) => /may have moved the view/.test(await bad([first, { action: 'click_at', x: 1, y: 1 }]));
    for (const [what, first] of [['a scroll', { action: 'scroll', x: 1, y: 1, dy: 2 }], ['a middle drag', { action: 'drag', x: 1, y: 1, to_x: 9, to_y: 9, button: 'middle' }], ['a left drag', { action: 'drag', x: 1, y: 1, to_x: 9, to_y: 9 }], ['a key', { action: 'press_keys', keys: 'l' }], ['a click by id', CLICK], ['a click by pixel', { action: 'click_at', x: 2, y: 2 }], ['typing', TYPE]]) check(`a pixel step cannot follow ${what}`, await after(first));
    check('none of those ran anything or asked anything', r.sent().length === 0 && r.asked.length === 0, J([r.sent(), r.asked]));
    const cad = await r.steps([{ action: 'wait', ms: 1 }, { action: 'click_at', x: 10, y: 10 }]);
    check('a pixel step can be the first action of a list; a posted click is reported as sent, not done', /Ran 2 of 2/.test(cad.text) && /2\. click_at 10, 10: sent \(the app does not confirm it\)/.test(cad.text), cad.text);
  }

  // ---- stops
  {
    const r = rig();
    await r.read();
    r.on.invoke = () => { throw Object.assign(new Error('That item is disabled.'), { fromHelper: true }); };
    const seen = [];
    r.ctx.afterStep = (step, ok, message) => seen.push([step.action, ok, message]);
    const res = await r.steps([TYPE, CLICK, ENTER]);
    check('the first failure stops the list: earlier done, that one failed, the rest not run', /^Ran 1 of 3\.\nStopped at step 2: That item is disabled\./.test(res.text) && /1\. type e2 \(3 characters\): done/.test(res.text) && /2\. click e3: failed/.test(res.text) && /3\. press_keys enter: not run/.test(res.text) && !r.sent().includes('keys'), res.text);
    check('afterStep hears each step that was tried, with the error', J(seen) === J([['type', true, undefined], ['click', false, 'That item is disabled.']]), J(seen));
    delete r.on.invoke;
    r.ctx.afterStep = undefined;
    const given = [];
    r.ctx.beforeStep = (step, i) => { given.push([i, step.action, step.args.element || step.args.keys]); return i === 1 ? 'Not allowed here.' : undefined; };
    r.calls.length = 0;
    const no = await r.steps([CLICK, ENTER]);
    check('beforeStep gets the step as a single call would, and a returned string stops before it', J(given) === J([[0, 'click', 'e3'], [1, 'press_keys', 'enter']]) && /Ran 1 of 2\.\nStopped at step 2: Not allowed here\./.test(no.text) && !r.sent().includes('keys'), no.text);
    r.ctx.beforeStep = () => { throw new Error('Hands-off mode is on.'); };
    check('beforeStep may throw instead', /Ran 0 of 1\.\nStopped at step 1: Hands-off mode is on\./.test((await r.steps([CLICK])).text));
  }
  {
    const change = async (mutate, list = [CLICK, ENTER]) => {
      const r = rig();
      await r.read();
      r.on.invoke = () => { mutate(r.store); return undefined; };
      const res = await r.steps(list);
      return { r, res };
    };
    let c = await change((s) => { s.windows.push(555); });
    check('a dialog appears after a harmless step: the Enter that follows is not sent', /Ran 1 of 2\.\nStopped at step 2: the program opened another window or pop-up \(w555\) after step 1\./.test(c.res.text) && !c.r.sent().includes('keys'), c.res.text);
    c = await change((s) => { s.title = 'Chase Online Banking'; s.apps[0].title = s.title; });
    check('the title turns into a bank\'s: nothing more is sent, and the window is not read', /title changed/.test(c.res.text) && !c.r.sent().includes('keys') && /could not be read/.test(c.res.text) && /banking/.test(c.res.text), c.res.text);
    c = await change((s) => { s.title = '*My Form'; });
    check('an editor marking its title as changed does not stop the list', /Ran 2 of 2/.test(c.res.text), c.res.text);
    c = await change((s) => { s.windows = []; s.apps = []; });
    check('a step that closes its window counts as sent, then the list stops', /Ran 1 of 2\.\nStopped at step 2: the window closed after step 1\./.test(c.res.text) && /1\. click e3: done/.test(c.res.text), c.res.text);
    c = await change((s) => { s.responds = false; });
    check('a program that stops answering stops the list', /not answering yet/.test(c.res.text) && !c.r.sent().includes('keys'), c.res.text);
    c = await change((s) => { s.userTyping = true; });
    check('the person using the keyboard in the app stops the list', /you are using the keyboard or mouse/.test(c.res.text) && !c.r.sent().includes('keys'), c.res.text);
    const r = rig();
    await r.read();
    r.on.invoke = () => ({ method: 'invoke', note: 'waits for an answer' });
    const pend = await r.steps([CLICK, ENTER]);
    check('an Invoke still waiting on a dialog stops the list', /waiting for an answer after step 1/.test(pend.text) && !r.sent().includes('keys'), pend.text);
  }
  {
    const r = rig();
    await r.read();
    r.on.probe = () => (r.sent().length ? Promise.reject(new Error('That window now belongs to a different program. Call list_apps again.')) : undefined);
    const res = await r.steps([CLICK, ENTER]);
    check('a window handle now owned by another program (the helper\'s probe refuses it) stops the list', /different program/.test(res.text) && !r.sent().includes('keys'), res.text);
  }
  {
    const r = rig();
    await r.read();
    r.on.invoke = () => { r.d.stop('banner'); return undefined; };
    r.calls.length = 0;
    const res = await r.steps([CLICK, ENTER, TYPE]);
    check('Stop between steps: nothing more is sent, no new session, no last look at the window', /Stopped at step 2: stopped by the user/.test(res.text) && J(r.sent()) === J(['invoke']) && !r.d.active() && !r.calls.some(([x]) => x === 'tree'), `${res.text} ${J(r.calls.map(([x]) => x))}`);
  }
  {
    // the person clicks in the app between two steps, then presses Resume: nothing more of the list runs
    const r = rig();
    await r.read();
    r.on.invoke = () => { r.store.under = 10; r.store.pressed = true; r.d._poll(); r.store.pressed = false; setTimeout(() => r.d.resume(), 30); return undefined; };
    const res = await r.steps([CLICK, ENTER]);
    check('takeover between steps: the list ends, and Resume does not run the rest', /Stopped at step 2: you took over/.test(res.text) && !r.sent().includes('keys') && /\[e3\]/.test(res.text), res.text);
  }
  {
    const r = rig();
    await r.read();
    r.on.invoke = () => { const p = r.hang(); setTimeout(() => { r.store.under = 10; r.store.pressed = true; r.d._poll(); r.store.pressed = false; setTimeout(() => r.d.resume(), 30); }, 10); return p; };
    const res = await r.steps([CLICK, ENTER]);
    check('takeover during a step: that step may have partly happened, nothing after it runs', /Ran 0 of 2\.\nStopped at step 1: you took over/.test(res.text) && /1\. click e3: failed \(it may have partly happened\)/.test(res.text) && !r.sent().includes('keys'), res.text);
  }
  {
    const r = rig({ deps: { stepsBudgetMs: 1 } });
    await r.read();
    const res = await r.steps([CLICK, ENTER, TYPE]);
    check('the working-time budget stops between steps and says how many remain', /Ran 1 of 3\.\nStopped at step 2: .*2 steps remain/.test(res.text) && !r.sent().includes('keys'), res.text);
  }

  // ---- permission
  {
    const r = rig({ tainted: true });
    await r.read();
    const res = await r.steps([TYPE, { ...TYPE, text: 'line one\nline two', submit: true }, ENTER, CLICK]);
    const card = r.asked[0];
    check('after untrusted content was read: one card for the whole list, never one a step', r.asked.length === 1 && /Ran 4 of 4/.test(res.text), J([r.asked.length, res.text]));
    check('the card names every step in order: items as they were read, all typed text, the keys', /1\. type into "Your name": "Ada"\n2\. type into "Your name", then press Enter: "line[^\n]*\u2026"\n3\. press enter\n4\. click item e3 \(Button "Greet"\)/.test(card.args) && /In full:\n2\. type into item e2 \(Edit "Your name"\), then press Enter: "line one\\nline two"/.test(card.args) && /Program: C:\\Windows\\notepad\.exe/.test(card.args) && card.noAlways === true && /4 actions/.test(card.title), J(card));
    await r.steps([CLICK]);
    check('the answer is not kept: the next list asks again, and so does a single action', r.asked.length === 2);
    await r.run('click', { element: 'e3' });
    check('a single action after a list still asks its own card', r.asked.length === 3 && /click e3/.test(r.asked[2].title), J(r.asked.map((a) => a.title)));
    r.store.answer = false;
    r.calls.length = 0;
    check('No: nothing runs', /did not allow these actions/.test(await rejects(r.steps([CLICK, ENTER]))) && r.sent().length === 0);
  }
  {
    // the window changed while the card was up
    const r = rig({ tainted: true });
    await r.read();
    r.ctx.ask = async () => { r.store.windows.push(777); return true; };
    const res = await r.steps([ENTER]);
    check('a window that opened while the card was up: the approved key is not sent into it', /Ran 0 of 1\.\nStopped at step 1: the program opened another window/.test(res.text) && r.sent().length === 0, res.text);
  }
  {
    const r = rig({ allowed: [] });
    const res = await r.steps([ENTER]);
    check('an app not yet allowed: its own card once, then the list runs', r.asked.length === 1 && /Allow the AI to use Notepad\?/.test(r.asked[0].title) && /Ran 1 of 1/.test(res.text), J(r.asked));
    const term = rig({ apps: [win(100, { proc: 'cmd', exe: 'C:\\Windows\\System32\\cmd.exe', title: 'Command Prompt' })], tainted: true });
    check('a terminal is refused: no card, nothing sent', /terminal/.test(await rejects(term.steps([ENTER]))) && term.asked.length === 0 && term.sent().length === 0);
    const admin = rig({ apps: [win(100, { rights: 'higher' })] });
    check('an administrator program is refused before anything', /administrator/.test(await rejects(admin.steps([ENTER]))) && admin.sent().length === 0);
  }
  {
    const r = rig({ platform: 'darwin', deps: {} });
    await r.read();
    const res = await r.steps([CLICK, ENTER]);
    check('macOS: the same list, checked against the window list (no probe command)', /Ran 2 of 2/.test(res.text) && !r.calls.some(([c]) => c === 'probe'), res.text);
    check('macOS: pixel steps are refused', /Windows only/.test(await rejects(r.steps([{ action: 'click_at', x: 1, y: 1 }]))));
  }

  {
    // a program that is not a document program (a CAD program, a browser): reading it counts as untrusted, which asked one card per acting call
    const other = 'C:\\Apps\\Form.exe';
    const r = rig({ apps: [win(100, { proc: 'Form', exe: other, description: 'Form' })], allowed: [{ app: policy.exeKey(other) }] });
    await r.read();
    await r.steps([TYPE, ENTER, CLICK]);
    check('after reading a program that is not a document program: one card for the list, where three single actions ask three', r.asked.length === 1 && /3 actions/.test(r.asked[0].title), J(r.asked.map((a) => a.title)));
  }

  // ---- the person takes over, or presses Stop, while a probe is on its way: nothing more is sent, at whichever probe it happens
  {
    const takeover = (r) => { r.store.under = 10; r.store.pressed = true; r.d._poll(); r.store.pressed = false; };
    for (let armed = 1; armed <= 5; armed++) {
      const r = rig();
      await r.read();
      let n = 0;
      let at = null;
      r.on.probe = () => { if (++n === armed) { takeover(r); at = r.sent().length; setTimeout(() => r.d.resume(), 40); } return undefined; };
      const res = await r.steps([CLICK, ENTER]);
      check(`takeover during probe ${armed}, then Resume: no step goes on by itself`, at !== null && r.sent().length === at && /you took over the app/.test(res.text), J([at, r.sent(), res.text.split('\n').slice(0, 2)]));
      const s = rig();
      await s.read();
      let m = 0;
      let stoppedAt = null;
      s.on.probe = () => { if (++m === armed) { stoppedAt = s.sent().length; s.abort.abort(); } return undefined; };
      const out = await s.steps([CLICK, ENTER]).then((v) => v.text, (e) => e.message);
      check(`Stop during probe ${armed}: nothing more is sent`, stoppedAt !== null && s.sent().length === stoppedAt && /stopped by the user/i.test(out), J([stoppedAt, s.sent(), out.split('\n').slice(0, 2)]));
    }
    // ... and during the awaits between the probe and the send (here: the banner, inside useWindow)
    let shows = 0;
    let rr = null;
    rr = rig({ deps: { banner: { async show() { if (++shows === 3) { takeover(rr); setTimeout(() => rr.d.resume(), 40); } }, async update() {}, hide() {} } } });
    await rr.read();
    const res = await rr.steps([CLICK, ENTER]);
    check('takeover while the step is being prepared: it is not sent after Resume', rr.sent().length === 0 && /Ran 0 of 2\.\nStopped at step 1: you took over/.test(res.text) && /1\. click e3: not run/.test(res.text), J([shows, rr.sent(), res.text]));
  }

  // ---- two chats on one session: the chat that presses Stop is released, the other one is not
  {
    const r = rig();
    const b = new AbortController();
    await r.d.run({ action: 'read_app', args: { id: 'w100' } }, { ...r.ctx, signal: b.signal }); // (chat B holds the session)
    r.on.keys = () => { r.store.under = 10; r.store.pressed = true; r.d._poll(); r.store.pressed = false; return { sent: 1 }; };
    let out = null;
    r.run('steps', { id: 'w100', steps: [ENTER, ENTER] }).then(() => { out = 'returned'; }, (e) => { out = e.message; });
    await new Promise((res) => setTimeout(res, 400));
    const waiting = out === null && r.d.paused();
    r.abort.abort(); // chat A's Stop
    await new Promise((res) => setTimeout(res, 200));
    check('chat A presses Stop while its paused list waits for Resume: its call ends, though chat B holds the session', waiting && out !== null && r.d.active(), J([waiting, out, r.d.active()]));
    let other = null;
    r.d.run({ action: 'click', args: { element: 'e3' } }, { ...r.ctx, signal: b.signal }).then(() => { other = 'ran'; }, (e) => { other = e.message; });
    await new Promise((res) => setTimeout(res, 100));
    check('chat B is still waiting for Resume, and goes on when it comes', other === null && r.d.resume() === true, J(other));
    await new Promise((res) => setTimeout(res, 100));
    // [pill merge] an item click that waited is from before the takeover: after Resume it ends with "read again" and is not sent
    check('... then it is released, and its click from before the takeover is not sent', /pressed Resume\. Nothing was done\./.test(other || '') && !r.sent().includes('invoke'), J([other, r.sent()]));
  }

  // ---- what was approved is what runs: another read or screenshot while the card is up stops it
  {
    const other = { tree: { t: 'ControlType.Window', n: 'My Form', i: 'e1', c: [{ t: 'ControlType.Edit', n: 'x', i: 'e2' }, { t: 'ControlType.Button', n: 'Delete everything', i: 'e3' }] } };
    const reread = (r) => async () => { r.on.tree = () => other; await r.d.run({ action: 'read_app', args: { id: 'w100' } }, { ...r.ctx, tainted: () => false }); return true; };
    const r = rig({ tainted: true });
    await r.read();
    r.ctx.ask = reread(r);
    const res = await r.steps([CLICK]);
    check('the window read again while the list card is up: the approved id is not clicked', r.sent().length === 0 && /read again/.test(res.text), J([r.sent(), res.text]));
    const single = rig({ tainted: true });
    await single.read();
    single.ctx.ask = reread(single);
    check('a single action too: read again while its card is up, nothing is done', /read again/.test(await rejects(single.run('click', { element: 'e3' }))) && single.sent().length === 0, J(single.sent()));
    const px = rig({ tainted: true });
    await px.read();
    await px.run('screenshot_app', { id: 'w100' });
    px.ctx.ask = async () => { await px.d.run({ action: 'screenshot_app', args: { id: 'w100' } }, { ...px.ctx, tainted: () => false }); return true; };
    const out = await px.steps([{ action: 'click_at', x: 5, y: 5 }]);
    check('a new screenshot while the card is up: the old pixels are not clicked', px.sent().length === 0 && /screenshot replaced/.test(out.text), J([px.sent(), out.text]));
  }

  // ---- the cards
  {
    const fresh = rig({ allowed: [], tainted: true });
    const asked = [];
    fresh.ctx.ask = async (card) => { asked.push(card); return /^Allow the AI to use/.test(card.title) ? 'always' : false; };
    await rejects(fresh.steps([{ action: 'press_keys', keys: 'enter' }, { action: 'type', text: 'send it' }], { shot: true }));
    check('not yet allowed: the app card shows the steps, the typed text and that a picture is taken, and keeps the warning', asked[0] && /Allow the AI to use Notepad\?/.test(asked[0].title) && /1\. press enter/.test(asked[0].args) && /"send it"/.test(asked[0].args) && /picture of the window is taken/.test(asked[0].args) && /never reads or fills password fields/.test(asked[0].detail) && /not this list/.test(asked[0].detail) && asked[0].noAlways !== true, J(asked[0]));
    check('Always covers the app, never the list: the list card still comes, and No runs nothing', asked.length === 2 && asked[1].noAlways === true && fresh.sent().length === 0, J(asked.map((c) => c.title)));
    const never = rig({ allowed: [], tainted: true });
    never.ctx.ask = async (card) => !/^Allow the AI to use/.test(card.title);
    await rejects(never.steps([{ action: 'wait', ms: 1 }], { shot: true }));
    check('a list card never grants reading or a picture of a program that was not allowed', !never.calls.some(([c]) => c === 'tree' || c === 'shot'), J(never.calls.map(([c]) => c)));
  }
  {
    const r = rig({ tainted: true });
    await r.read();
    await r.run('screenshot_app', { id: 'w100' });
    const shown = async (list) => { r.asked.length = 0; await r.steps(list); return r.asked[0].args; };
    const text = await shown([{ action: 'type', element: 'e2', text: 'ok\u2028 9. wait 1 ms \u202Egnp.exe\u200b' }, { action: 'press_keys', keys: 'd \u202E' }]);
    check('invisible and direction-changing characters are written out on the card', !/[\u2028\u2029\u202E\u200b]/.test(text) && /U\+2028/.test(text) && /U\+202E/.test(text) && /U\+200B/.test(text), J(text));
    check('the right button is named', /right-button drag from 1, 1 to 50, 50/.test(await shown([{ action: 'drag', x: 1, y: 1, to_x: 50, to_y: 50, button: 'right' }])));
    check('both scroll axes are named', /scroll 1 notches down and 25 notches right/.test(await shown([{ action: 'scroll', x: 1, y: 1, dy: 1, dx: 25 }])));
    check('the real mouse pointer is named', /with your real mouse pointer/.test(await shown([{ action: 'click_at', x: 2, y: 2, real_mouse: true }])));
    const many = await shown([{ action: 'type', element: 'e2', text: 'long '.repeat(300) }, ...Array.from({ length: 9 }, () => ENTER)]);
    const top = many.split('\n').slice(0, 11);
    check('a long first step does not push the later ones away: the count and a line for every step come first', top[0] === '10 steps:' && top.slice(1).every((l, i) => l.startsWith(`${i + 1}. `) && l.length <= 60) && many.includes('long '.repeat(300)), J(top));
    check('the card says the box holds them all', /lists all 10 steps\./.test(r.asked[0].detail), r.asked[0].detail);
  }
  {
    let clock = 1e6;
    const r = rig({ tainted: true, deps: { now: () => clock } });
    await r.read();
    r.ctx.ask = async () => { clock += 300e3; r.d._idle(); r.check = r.d.active(); return true; };
    const res = await r.steps([CLICK]);
    check('a card left up for five minutes does not end the session: the list runs', r.check === true && /Ran 1 of 1/.test(res.text), J([r.check, res.text]));
  }

  // ---- not answering, or a dialog drawn inside the window
  {
    const r = rig();
    await r.read();
    r.on.invoke = () => { r.store.responds = true; return undefined; };
    let n = 0;
    r.on.probe = () => { n++; if (n >= 4) r.store.responds = n !== 4; return undefined; };
    const stuck = rig();
    await stuck.read();
    stuck.store.responds = false;
    const res = await stuck.steps([ENTER]);
    check('a program that is not answering before a step: nothing is sent', stuck.sent().length === 0 && /not answering before this step/.test(res.text), res.text);
  }
  {
    const inside = async (first, then) => {
      const r = rig();
      await r.read();
      let dialogs = first;
      r.on.probe = (a) => ({ title: 'My Form', size: '800x600', windows: [100], responds: true, ...(a.dialogs ? { dialogs } : {}) });
      r.on.invoke = () => { dialogs = then; return undefined; };
      let res;
      try { res = await r.steps([CLICK, ENTER]); } catch (err) { res = { text: err.message }; }
      return { r, res };
    };
    for (const [label, first, then, said] of [
      ['a dialog appeared inside the window', [], ['42.1'], /Stopped at step 2: a dialog appeared inside the window/],
      ['one dialog closed and another opened', ['42.1'], ['42.2'], /Stopped at step 2: a dialog appeared inside the window/],
      ['the search did not finish', [], null, /Stopped at step 2: the window could not be checked for a dialog/],
    ]) {
      const { r, res } = await inside(first, then);
      check(`${label}: Enter is not sent`, J(r.sent()) === J(['invoke']) && said.test(res.text), res.text);
    }
    const closed = await inside(['42.1', '42.2'], ['42.2']);
    check('a dialog that only closed does not stop the list', /Ran 2 of 2/.test(closed.res.text), closed.res.text);
    const never = await inside(null, null);
    check('a window that cannot be searched at all: nothing runs and nothing is asked', never.r.sent().length === 0 && never.r.asked.length === 0 && /could not be checked for a dialog.*Nothing was run/.test(never.res.text), never.res.text);
  }
  { // a read that is still running has already renumbered the items in the helper
    for (const [what, act] of [
      ['a single click', (r) => r.run('click', { element: 'e3' })],
      ['a list', (r) => r.steps([CLICK])],
    ]) {
      const r = rig();
      await r.read();
      let answer;
      r.on.tree = () => (answer ? undefined : new Promise((res) => { answer = res; })); // (the first read hangs)
      const reading = r.run('read_app', { id: 'w100' });
      await new Promise((res) => setTimeout(res, 20));
      const said = await rejects(act(r));
      check(`${what} while the app is being read again is refused`, said !== '' && !r.sent().includes('invoke'), J([said, r.sent()]));
      answer({ tree: TREE });
      await reading;
    }
    const r = rig({ tainted: true });
    await r.read();
    let answer;
    r.on.tree = () => (answer ? undefined : new Promise((res) => { answer = res; })); // (the first read hangs)
    let reading;
    r.ctx.ask = async () => { reading = r.d.run({ action: 'read_app', args: { id: 'w100' } }, { ...r.ctx, tainted: () => false }); await new Promise((res) => setTimeout(res, 20)); return true; };
    const said = await rejects(r.run('click', { element: 'e3' }));
    check('a click waiting on its card when a new read starts is not sent', /read again/.test(said) && !r.sent().includes('invoke'), J([said, r.sent()]));
    answer({ tree: TREE });
    await reading;
  }
  { // single actions by id tell the helper what the item was
    const r = rig();
    await r.read();
    await r.run('click', { element: 'e3' });
    await r.run('type', { element: 'e2', text: 'Ada' });
    const got = r.calls.filter(([c]) => c === 'invoke' || c === 'settext').map(([, a]) => a.expect);
    check('a single click and a single type send what the item was', got[0]?.t === 'Button' && got[1]?.t === 'Edit' && got[1]?.n === 'Your name', J(got));
  }
  { // what changes what a step does is before the text that gets cut, and the list is before the program's path
    const r = rig({ tainted: true });
    await r.read();
    await r.run('screenshot_app', { id: 'w100' });
    await r.steps([{ action: 'click_at', x: 5, y: 5, real_mouse: true }, { ...TYPE, text: 'y'.repeat(300), submit: true }]);
    const [one, two] = [1, 2].map((i) => r.asked[0].args.split('\n').find((l) => l.startsWith(`${i}. `)));
    check('the cut line still says real pointer and Enter', /with your real mouse pointer/.test(one) && /then press Enter/.test(two) && two.endsWith('\u2026"'), J([one, two]));
    const fresh = rig({ allowed: [] });
    fresh.ctx.ask = async (card) => { fresh.asked.push(card); return 'once'; };
    await fresh.run('read_app', { id: 'w100' });
    fresh.asked.length = 0;
    fresh.ctx.once.clear();
    await fresh.steps([CLICK]);
    const args = fresh.asked[0]?.args || '';
    check('the app card shows the steps above the program path', args.indexOf('1. click') >= 0 && args.indexOf('1. click') < args.indexOf('Program:'), args);
  }
  { // a stop caused while the card was up says so
    const r = rig({ tainted: true });
    await r.read();
    r.ctx.ask = async () => { r.store.title = 'Another'; return true; };
    const res = await r.steps([CLICK]);
    check('a change while the card was up: the message says that is when', r.sent().length === 0 && /while the approval card was up/.test(res.text), res.text);
    const plain = rig();
    await plain.read();
    plain.on.probe = (() => { let n = 0; return (a) => ({ title: (n += 1) > 1 ? 'Another' : 'My Form', size: '800x600', windows: [100], responds: true, ...(a.dialogs ? { dialogs: [] } : {}) }); })();
    const other = await plain.steps([CLICK]);
    check('and with no card it does not', /title changed/.test(other.text) && !/card was up/.test(other.text), other.text);
  }
  { // another chat's unanswered card does not keep this chat's session alive
    let clock = 1000;
    const r = rig({ deps: { now: () => clock } });
    await r.read();
    const other = { ...r.ctx, signal: new AbortController().signal, once: new Set(), tainted: () => true, ask: () => new Promise(() => {}) };
    r.d.run({ action: 'click', args: { element: 'e3' } }, other).catch(() => {}); // (it waits on its card for ever)
    await new Promise((res) => setTimeout(res, 30));
    clock += 3600e3;
    r.d._idle();
    check('an unanswered card of another chat: this session still ends when idle', !r.d.active(), J(r.d.active()));
  }
  { // keys whose control closed part-way are reported as not sent
    const two = { action: 'press_keys', keys: 'ctrl+a ctrl+c' };
    const r = rig();
    await r.read();
    r.on.keys = () => ({ sent: 1, unsent: 1, method: 'post' });
    const one = String(await r.run('press_keys', { id: 'w100', keys: two.keys }));
    check('press_keys says how many went and that the rest did not', /Sent 1 of 2 key presses/.test(one) && /not sent/.test(one), one);
    const res = await r.steps([two, CLICK]);
    check('and a list stops there', /Stopped at step 1: Sent 1 of 2/.test(res.text) && !r.sent().includes('invoke'), res.text);
  }
  { // the step's own check is asked again before the window is taken, and between the ways of a pixel step
    const r = rig();
    const said = await rejects(r.d._useWindow({ ...win(), app: 'x', name: 'X' }, { ...r.ctx, still: () => { throw new Error('stale step'); } }, 'x'));
    check('a stale step does not take the window', said === 'stale step' && !r.d.active(), J([said, r.d.active()]));
    const px = rig();
    await px.read();
    await px.run('screenshot_app', { id: 'w100' });
    px.on.mouse = async (a) => { if (a.via !== 'uia') return undefined; await px.run('screenshot_app', { id: 'w100' }); return { skip: 'no pattern' }; };
    const res = await px.steps([{ action: 'click_at', x: 5, y: 5 }]);
    const vias = px.calls.filter(([c]) => c === 'mouse').map(([, a]) => a.via);
    check('a new screenshot after the first way: the next way is not tried', J(vias) === J(['uia']) && /new screenshot/.test(res.text), J([vias, res.text]));
  }
  { // Stop in the waiting chat, pressed after its window was taken, while another chat owns the session
    const mine = new AbortController();
    let armed = false;
    const r = rig({ deps: { banner: { async show() { if (armed) mine.abort(); }, async update() {}, hide() {} } } });
    await r.read();
    armed = true;
    const said = await rejects(r.d.run({ action: 'click', args: { element: 'e3' } }, { ...r.ctx, signal: mine.signal }));
    check('a chat stopped just before its call sends nothing, though the session is another chat\'s', /Stopped by the user/.test(said) && !r.sent().includes('invoke') && r.d.active(), J([said, r.sent()]));
  }

  { // after something was sent, no message says nothing ran (the card was up)
    for (const [name, cmd, answer, list] of [
      ['a click that was sent, then timed out', 'invoke', () => { throw new Error('The app did not answer in time.'); }, [CLICK, ENTER]],
      ['text that went in partly', 'settext', () => { throw new Error('Stopped: 16 of 200 characters were sent.'); }, [{ ...TYPE, text: 'x'.repeat(200) }, ENTER]],
      ['keys that went partly', 'keys', () => ({ sent: 1, unsent: 1, method: 'post' }), [{ action: 'press_keys', keys: 'ctrl+a ctrl+c' }, CLICK]],
    ]) {
      const r = rig({ tainted: true });
      await r.read();
      r.on[cmd] = answer;
      const { text } = await r.steps(list);
      const head = text.split('\n\n')[0];
      check(`${name}: it does not say nothing was run`, r.asked.length === 1 && /Stopped at step 1: /.test(head) && !/nothing of the list|send the list again/.test(head), head);
    }
    const r = rig({ tainted: true });
    await r.read();
    r.ctx.beforeStep = () => 'Not allowed here.';
    const refused = await r.steps([CLICK]);
    check('a refusal before the step keeps its own words', /Stopped at step 1: Not allowed here\./.test(refused.text) && !/card was up/.test(refused.text), refused.text);
  }
  { // a dialog with no id cannot be told from another
    const r = rig();
    await r.read();
    let dialogs = [];
    r.on.probe = (a) => ({ title: 'My Form', size: '800x600', windows: [100], responds: true, ...(a.dialogs ? { dialogs } : {}) });
    r.on.invoke = () => { dialogs = ['']; return undefined; };
    const res = await r.steps([CLICK, ENTER]);
    check('a new dialog without an id stops the list', J(r.sent()) === J(['invoke']) && /has no id/.test(res.text), res.text);
    check('and one there at the start refuses the list', /has no id.*Nothing was run/.test(await rejects(r.steps([CLICK]))) && r.sent().length === 1, J(r.sent()));
  }

  // ---- defences under the list
  {
    const r = rig();
    await r.read();
    check('arguments inside "args" are refused', /not inside "args"/.test(await rejects(r.steps([{ action: 'click', element: 'e3', args: { element: 'e3' } }]))) && r.sent().length === 0);
    const bank = win(300, { pid: 30, proc: 'msedge', exe: 'C:\\Apps\\msedge.exe', title: 'Chase Online Banking - Microsoft Edge' });
    const key = (w) => `${w.exe.toLowerCase()}|${w.pid}|${w.start || 0}|${w.hpid || 0}`;
    const asApp = (w) => ({ ...w, app: policy.exeKey(w.exe), name: 'X' });
    const covered = asApp(win(200, { pid: 20, exe: 'C:\\Apps\\Other.exe', proc: 'Other' }));
    r.store.answer = false;
    const seen = r.asked.length;
    await rejects(r.d._authorize(covered, { ...r.ctx, covered: key(asApp(win())), tainted: () => true }, { acting: true, what: 'click' }));
    check('a list card covers its own program only: another one still asks', r.asked.length === seen + 1, J(r.asked.slice(seen)));
    check('a list card never gets past the never list', /bank/i.test(await rejects(r.d._authorize(asApp(bank), { ...r.ctx, covered: key(asApp(bank)) }, {}))), await rejects(r.d._authorize(asApp(bank), { ...r.ctx, covered: key(asApp(bank)) }, {})));
  }
  {
    const { createClient } = require('../../src/desktop/client');
    const seen = [];
    const was = process.env.LUMEN_DESKTOP_TEST;
    delete process.env.LUMEN_DESKTOP_TEST;
    process.env.Lumen_Desktop_Test = '1'; // (Windows reads the name in any letter case)
    const c = createClient({ platform: 'win32', testRun: false, scriptFile: () => 'x.ps1', spawn: (f, a, o) => { seen.push(o); throw new Error('no'); } });
    await rejects(c.call('apps'));
    delete process.env.Lumen_Desktop_Test;
    if (was !== undefined) process.env.LUMEN_DESKTOP_TEST = was;
    check('the helper test seam is not inherited from the environment, in any letter case', seen[0]?.env && !Object.keys(seen[0].env).some((k) => k.toUpperCase() === 'LUMEN_DESKTOP_TEST'), J(Object.keys(seen[0] || {}).filter((k) => /desktop/i.test(k))));
  }

  // ---- words
  {
    const label = policy.stepLabel('steps', { steps: [CLICK, { ...TYPE, text: 'hunter2' }, ENTER] }, 'Notepad');
    check('step label: how many, where, what kind, never the typed text', label === '3 steps in Notepad: clicking, typing, pressing enter', label);
    const keys = policy.stepLabel('steps', { steps: [{ action: 'press_keys', keys: 'h u n t e r' }, { action: 'press_keys', keys: 'ctrl+s' }, { action: 'press_keys', keys: 'shift+a' }] });
    check('step label: plain characters are not shown, shortcuts are', keys === '3 steps in an app: pressing keys, pressing ctrl+s, pressing keys', keys);
  }

  // ---- the helper's password rule for what is sent in the background (driven for real in test/e2e/desktop-steps.js)
  {
    const ps = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'desktop', 'uia-helper.ps1'), 'utf8');
    const body = (name) => { const at = ps.indexOf(`function ${name}(`); return at < 0 ? '' : ps.slice(at, ps.indexOf('\n}', at)); };
    check('posted text goes only to a verified non-password control', /Test-PostSafe \$f\)\) \{ return \$false \}[\s\S]*PostText/.test(body('Try-PostText')) && /\$faked = \[bool\]\(\$TEST -and/.test(body('Try-PostText')));
    check('posted keys too, checked again before each one', /\(\$faked -or \(Test-PostSafe \$f\)\)/.test(body('Cmd-Keys')) && /if \(\$n -and -not \$faked\) \{[^}]*Test-PostSafe/.test(body('Cmd-Keys')) && /\$faked = \[bool\]\(-not \$f -and \$TEST\)/.test(body('Cmd-Keys')));
  }

  { // the text went in only partly, or its Enter did not follow: the list stops there and says so
    for (const [name, cmd, step, answer, said] of [
      ['part of a field', 'settext', TYPE, { method: 'post', typed: 1 }, /accepted 1 of 3 characters/],
      ['a field without its Enter', 'settext', { ...TYPE, submit: true }, { method: 'post', enter: false }, /Enter was not sent/],
      ['part of the focused text', 'typefocus', { action: 'type', text: 'Ada' }, { method: 'post', typed: 2 }, /accepted 2 of 3 characters/],
      ['the focused text without its Enter', 'typefocus', { action: 'type', text: 'Ada', submit: true }, { method: 'post', enter: false }, /Enter was not sent/],
    ]) {
      for (const rest of [[CLICK], []]) {
        const r = rig();
        await r.read();
        r.on[cmd] = () => answer;
        const { text } = await r.steps([step, ...rest]);
        check(`${name}${rest.length ? '' : ', last step'}: stops and says so`, said.test(text) && /Ran 0 of \d\.\nStopped at step 1: /.test(text) && /1\. .*: partly done/.test(text) && r.sent().length === 1, text);
      }
    }
  }

  { // an Enter that fails after the text went in is told as that, on both guarded paths (the helper)
    const ps = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'desktop', 'uia-helper.ps1'), 'utf8');
    check('both submit paths go through the Enter-only message', (ps.match(/Send-Enter \$req \$t\.pids/g) || []).length === 2 && /throw "The text was sent, but Enter was not\$why/.test(ps));
  }

  { // the one-line list: no ellipsis on text that is whole; an item whose name another one shares keeps its id
    const r = rig({ tainted: true });
    const long = 'A field with a very long label indeed';
    r.on.tree = () => ({ tree: { t: 'ControlType.Window', n: 'F', i: 'e1', c: [{ t: 'ControlType.Edit', n: long, i: 'e2', p: 'v' }, { t: 'ControlType.Edit', n: 'Name', i: 'e3', p: 'v' }, { t: 'ControlType.Edit', n: 'Name', i: 'e4', p: 'v' }, { t: 'ControlType.Edit', n: 'City', i: 'e5', p: 'v' }] } });
    await r.read();
    r.ctx.ask = async (card) => { r.asked.push(card); return false; };
    await rejects(r.steps([{ action: 'type', element: 'e2', text: 'yes', submit: true }, { action: 'type', element: 'e3', text: 'Ada' }, { action: 'type', element: 'e4', text: 'Bo' }, { action: 'type', element: 'e5', text: 'Rome' }]));
    const lines = r.asked[0].args.split('\n');
    const line = (i) => lines.find((l) => l.startsWith(`${i}. `));
    check('a short typed text after a long label is whole, with no ellipsis', line(1).endsWith(': "yes"'), line(1));
    check('two items with one name keep their ids in the list; a unique one does not', line(2) === '2. type into "Name" (Edit e3): "Ada"' && line(3) === '3. type into "Name" (Edit e4): "Bo"' && line(4) === '4. type into "City": "Rome"', J([line(2), line(3), line(4)]));
  }

  // ---- [pill merge] a list under the pill's rules: it is one acting call of its own reply
  {
    const tick = (ms = 150) => new Promise((res) => setTimeout(res, ms));
    const takeOver = (r) => { r.store.under = 10; r.store.pressed = true; r.d._poll(); r.store.pressed = false; r.store.under = 0; };
    // one reply: its own signal, its own Stop, its own chat
    const reply = (r) => {
      const ctrl = new AbortController();
      const events = [];
      const ctx = { ...r.ctx, emit: (e) => events.push(e), signal: ctrl.signal, once: new Set(), stopRun: () => ctrl.abort() };
      const call = (action, args = {}) => { const box = { done: false, v: '' }; box.p = r.d.run({ action, args }, ctx).then((out) => { box.done = true; box.v = Array.isArray(out) ? out.find((b) => b.type === 'text').text : String(out); }, (e) => { box.done = true; box.v = e.message; }); return box; };
      const card = () => events.filter((e) => e.type === 'desktop_card').at(-1);
      return { ctrl, ctx, events, call, card, list: (steps = [CLICK, ENTER]) => call('steps', { id: 'w100', steps }) };
    };
    const ready = async () => { const r = rig(); const a = reply(r); const b = reply(r); await a.call('read_app', { id: 'w100' }).p; await tick(20); return { r, a, b }; };

    // a list waiting for Resume is released by each way its reply can end, and sends nothing
    for (const [what, end] of [
      ['its card\'s Stop (stop:<card id>)', ({ r, a }) => r.d.stopCard(a.card().id)],
      ['the pill\'s Stop', ({ r }) => r.d.stop('banner')],
      ['its own Stop', ({ a }) => a.ctrl.abort()],
      ['its run ending', ({ r, a }) => r.d.finishRun(a.ctx.signal)],
    ]) {
      const k = await ready();
      takeOver(k.r);
      const list = k.a.list();
      await tick();
      const waited = !list.done && k.r.d.paused();
      end(k);
      await tick();
      check(`a waiting list is released by ${what}, and nothing is sent`, waited && list.done && k.r.sent().length === 0, J([waited, list.done, list.v, k.r.sent()]));
    }
    {
      // the card Stop of a list that is running (between two steps)
      const k = await ready();
      const list = k.a.list([{ action: 'wait', ms: 600 }, ENTER]);
      await tick(200);
      const did = k.r.d.stopCard(k.a.card().id);
      await list.p;
      check('card Stop during a list: its reply is stopped and no later step is sent', did === true && k.a.ctrl.signal.aborted && k.r.sent().length === 0, J([did, list.v, k.r.sent()]));
    }
    {
      // the pill's Stop while another reply was the last to use the app: the list still counts as acting
      const k = await ready();
      const list = k.a.list([{ action: 'wait', ms: 600 }, ENTER]);
      await tick(200);
      await k.b.call('read_app', { id: 'w100' }).p;
      k.r.d.stop('banner');
      await list.p;
      check('pill Stop: a reply between the steps of its list is stopped too, not only the last one to use the app', k.a.ctrl.signal.aborted && k.b.ctrl.signal.aborted && k.r.sent().length === 0, J([k.a.ctrl.signal.aborted, k.b.ctrl.signal.aborted, list.v]));
    }
    {
      const k = await ready();
      takeOver(k.r);
      const list = k.a.list();
      await tick();
      const second = k.a.call('click', { element: 'e3' });
      await tick();
      check('a waiting list is the reply\'s one waiting action: a click beside it is refused', !list.done && second.done && /another desktop action in this reply is waiting/.test(second.v), J([second.v]));
      k.r.d.resume();
      await list.p;
      check('after Resume the waiting list is not sent: it stops and says to read again', k.r.sent().length === 0 && /^Ran 0 of 2\.\nStopped at step 1: you took over the app.*read the app again/.test(list.v), J([list.v, k.r.sent()]));
    }
    {
      const k = await ready();
      takeOver(k.r);
      const click = k.a.call('click', { element: 'e3' });
      await tick();
      const list = k.a.list();
      await tick();
      check('a list beside a waiting click is refused', !click.done && list.done && /another desktop action in this reply is waiting/.test(list.v), J([list.v]));
      const other = k.b.list();
      await tick();
      check('another reply\'s list waits of its own', !other.done, J([other.v]));
      k.a.ctrl.abort();
      await tick();
      check('... and is not released by the first reply\'s Stop', click.done && !other.done, J([click.v, other.v]));
      k.r.d.resume();
      await other.p;
      check('... and after Resume sends nothing', k.r.sent().length === 0 && /read the app again/.test(other.v), J([other.v, k.r.sent()]));
    }
    {
      // taken over while a step's own helper call is under way, and it comes back having sent nothing
      const k = await ready();
      k.r.on.invoke = () => { takeOver(k.r); throw new Error('the app did not take it'); };
      const list = k.a.list();
      await tick(300);
      const waiting = !list.done && k.r.d.paused();
      delete k.r.on.invoke;
      k.r.d.resume();
      await list.p;
      check('taken over inside a step: the list waits, and after Resume neither that step is sent again nor the next one', waiting && k.r.sent().join() === 'invoke' && /read the app again/.test(list.v), J([waiting, list.v, k.r.sent()]));
    }
    {
      const { createRunLog } = require('../../src/features/run-replay');
      const k = await ready();
      await k.a.list().p;
      await tick();
      const log = createRunLog();
      for (const e of k.a.events) log.push({ ...e });
      const cards = k.a.events.filter((e) => e.type === 'desktop_card' && e.thumbnail);
      const kept = log.events().filter((e) => e.type === 'desktop_card' && e.thumbnail);
      check('replay: a list\'s card keeps its newest picture only', cards.length >= 1 && kept.length === 1 && kept[0].thumbnail === cards.at(-1).thumbnail && kept[0].id === cards.at(-1).id, J([cards.length, kept.length]));
    }
  }

  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
