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
      if (cmd === 'probe') return store.windows.includes(args.hwnd) ? { title: store.title, size: store.size, windows: [...store.windows], responds: store.responds, userTyping: store.userTyping } : { gone: true, windows: [...store.windows] };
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
    check('a pixel outside the picture', /outside the screenshot/.test(await bad([CLICK, { action: 'click_at', x: 900, y: 1 }])));
    check('a pixel step cannot follow a scroll or a right / middle drag', /scrolled or turned/.test(await bad([{ action: 'scroll', x: 1, y: 1, dy: 2 }, { action: 'click_at', x: 1, y: 1 }])) && /scrolled or turned/.test(await bad([{ action: 'drag', x: 1, y: 1, to_x: 9, to_y: 9, button: 'middle' }, { action: 'click_at', x: 1, y: 1 }])));
    check('none of those ran anything or asked anything', r.sent().length === 0 && r.asked.length === 0, J([r.sent(), r.asked]));
    const cad = await r.steps([{ action: 'press_keys', keys: 'l' }, { action: 'click_at', x: 10, y: 10 }, { action: 'click_at', x: 90, y: 90 }]);
    check('a key then clicks on the canvas is one list; a posted click is reported as sent, not done', /Ran 3 of 3/.test(cad.text) && /2\. click_at 10, 10: sent \(the app does not confirm it\)/.test(cad.text), cad.text);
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
    check('the card names every step in order: items as they were read, all typed text, the keys', /1\. type "Ada" into item e2 \(Edit "Your name"\)\n2\. type "line one\\nline two" into item e2 \(Edit "Your name"\), then press Enter\n3\. press enter\n4\. click item e3 \(Button "Greet"\)/.test(card.args) && /Program: C:\\Windows\\notepad\.exe/.test(card.args) && card.noAlways === true && /4 actions/.test(card.title), J(card));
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
    check('posted text goes only to a verified non-password control', /Test-PostSafe \$f\)\) \{ return \$false \}[\s\S]*PostText/.test(body('Try-PostText')));
    check('posted keys too, checked again before each one', /\(\$faked -or \(Test-PostSafe \$f\)\)/.test(body('Cmd-Keys')) && /if \(\$n -and -not \$faked\) \{[^}]*Test-PostSafe/.test(body('Cmd-Keys')) && /\$faked = \[bool\]\(-not \$f -and \$TEST\)/.test(body('Cmd-Keys')));
  }

  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
