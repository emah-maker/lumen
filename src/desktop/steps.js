// [desktop steps] desktop({ action: 'steps' }): a short list of actions on one window in one call, so a model turn is not spent on each.
// It is a loop over the same functions single actions use (index.js), so every check, card and abort is the one a single action has. What
// this file adds: the whole list is checked before anything runs, one approval card names every step when a card is needed, and between
// steps it stops at anything the model has not seen (another window, a new title, a busy program, the person, Stop).
'use strict';

const policy = require('./policy');
const treeLib = require('./tree');

const MAX_STEPS = 10;
const MAX_TEXT = 2000; // typed characters in one list: all of them are shown on the approval card
const WAIT_MAX_MS = 3000;
const WAIT_TOTAL_MS = 6000;
const BUDGET_MS = 30e3; // working time; a card or a pause is not counted
const SETTLE_FLOOR_MS = 100;
const SETTLE_EVERY_MS = 80;
const SETTLE_CAP_MS = 2000;
const ACTIONS = ['click', 'type', 'press_keys', 'click_at', 'drag', 'scroll', 'wait'];
const PIXEL = new Set(['click_at', 'drag', 'scroll']);
const WINDOW_KEYS = ['name', 'app', 'window', 'app_id'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const steadyTitle = (t) => String(t ?? '').replace(/[*●•]/g, '').replace(/\s+/g, ' ').trim(); // (an editor marking its title "changed" is not a new screen)
const quote = (text, max) => JSON.stringify(treeLib.clip(text, max));

// d: what index.js lends (see createSteps' caller).
function createSteps(d) {
  const budgetMs = d.budgetMs ?? BUDGET_MS;
  const capMs = d.settleCapMs ?? SETTLE_CAP_MS;

  // The window as it is now, without reading every window on the computer again. macOS has no such command: the list, cut to the program.
  async function probe(win) {
    if (d.platform === 'win32') return d.client().call('probe', d.targetOf(win), { timeoutMs: 6000 });
    const all = await d.apps(true);
    const hit = all.find((w) => w.hwnd === win.hwnd && w.pid === win.pid && (w.start || 0) === (win.start || 0));
    const windows = all.filter((w) => w.pid === win.pid).map((w) => w.hwnd);
    return hit ? { title: hit.title, size: '', windows, responds: true } : { gone: true, windows };
  }

  // What the model has not seen: '' when nothing changed.
  function changed(before, now) {
    if (now.gone) return 'the window closed';
    const had = new Set((before.windows || []).map(Number));
    const has = new Set((now.windows || []).map(Number));
    const opened = [...has].filter((h) => !had.has(h));
    if (opened.length) return `the program opened another window or pop-up (${opened.slice(0, 3).map((h) => `w${h}`).join(', ')})`;
    if ([...had].some((h) => !has.has(h))) return 'one of the program\'s windows or pop-ups closed';
    if (steadyTitle(now.title) !== steadyTitle(before.title)) return 'the window\'s title changed';
    if (now.userTyping) return 'you are using the keyboard or mouse in the app';
    return '';
  }

  // Until the window looks the same twice in a row and the program answers, at most SETTLE_CAP_MS.
  async function settle(win) {
    await sleep(SETTLE_FLOOR_MS);
    const end = Date.now() + capMs;
    let last = '';
    for (;;) {
      const p = await probe(win);
      if (p.gone) return p;
      const sig = JSON.stringify([p.title, p.size, [...(p.windows || [])].sort(), p.responds]);
      if (p.responds !== false && sig === last) return p;
      if (Date.now() >= end) return p;
      last = sig;
      await sleep(SETTLE_EVERY_MS);
    }
  }

  // Everything that can be known before anything runs. A bad step 5 means step 1 does not run either.
  function check(list, win, s) {
    if (!Array.isArray(list) || !list.length) throw new Error('Pass steps: a list of up to 10 actions, such as [{"action":"click","element":"e3"}].');
    if (list.length > MAX_STEPS) throw new Error(`At most ${MAX_STEPS} steps in one call (you passed ${list.length}). Send the first ${MAX_STEPS}, then the rest.`);
    let chars = 0;
    let waited = 0;
    let moved = false; // an earlier step scrolled or turned the view: the screenshot's pixels no longer say where things are
    return list.map((raw, i) => {
      const fail = (why) => { throw new Error(`Step ${i + 1}: ${why} Nothing was run.`); };
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('each step is an object with an action.');
      const action = String(raw.action ?? '');
      if (!ACTIONS.includes(action)) fail(`"${action}" cannot be a step. Steps are ${ACTIONS.join(', ')}.`);
      const args = { ...raw };
      delete args.action;
      if (args.args !== undefined) fail('put the action\'s arguments beside "action", not inside "args".');
      if (WINDOW_KEYS.some((k) => args[k] !== undefined) || (args.id !== undefined && !/^e\d+$/.test(String(args.id)))) fail('a step list works on one window: name it once, outside the steps.');
      if (action === 'click' || (action === 'type' && !(args.element == null && args.id == null && d.platform === 'win32'))) {
        const el = String(args.element ?? args.id ?? '').trim();
        if (!/^e\d+$/.test(el)) fail('pass element: an id like e3 from read_app.');
        if (!s || s.readHwnd !== win.hwnd || !s.ids?.has(el)) fail(`there is no item ${el} in the latest read of this window. Read the app again (read_app).`);
        args.element = el;
        delete args.id;
      }
      if (action === 'type') {
        const text = String(args.text ?? '');
        if (!text) fail('pass text to type.');
        if (args.element === undefined && text.length > 500) fail('typing without an item id is limited to 500 characters.');
        chars += text.length;
        if (chars > MAX_TEXT) fail(`one step list types at most ${MAX_TEXT} characters.`);
      }
      let shown = '';
      if (action === 'press_keys') { try { shown = d.parseKeys(args.keys).shown; } catch (err) { fail(err.message); } }
      if (PIXEL.has(action)) {
        if (d.platform !== 'win32') fail(`${action} works on Windows only for now.`);
        if (moved) fail('it uses screenshot pixels after a step that scrolled or turned the view. End the list there, take a new screenshot_app, then carry on.');
        if (!s?.shot || s.shot.hwnd !== win.hwnd) fail(`take a screenshot_app of this window first: ${action} takes x, y in that picture's pixels.`);
        try { d.pointerRequest(action, args, s.shot); } catch (err) { fail(err.message); }
        if (action === 'scroll' || (action === 'drag' && ['middle', 'right'].includes(args.button))) moved = true;
      }
      if (action === 'wait') {
        const ms = d.num(args.ms);
        if (!(ms > 0) || ms > WAIT_MAX_MS) fail(`wait takes ms from 1 to ${WAIT_MAX_MS}.`);
        waited += ms;
        if (waited > WAIT_TOTAL_MS) fail(`waits in one list add up to at most ${WAIT_TOTAL_MS} ms.`);
        args.ms = ms;
      }
      return { action, args, shown };
    });
  }

  // One line a step, for the approval card: item ids named as they were read, all typed text as it will be typed.
  function describe(step, s) {
    const { action, args } = step;
    const item = () => { const l = s?.labels?.get(args.element); return `item ${args.element}${l ? ` (${l.t}${l.n ? ` ${quote(l.n, 60)}` : ''})` : ''}`; };
    if (action === 'click') return `click ${item()}`;
    if (action === 'type') return `type ${JSON.stringify(String(args.text))} ${args.element ? `into ${item()}${args.append === true ? ', after what is there' : ''}` : 'where the keyboard focus is'}${args.submit === true ? ', then press Enter' : ''}`;
    if (action === 'press_keys') return `press ${step.shown}`;
    if (action === 'wait') return `wait ${args.ms} ms`;
    const at = `${args.x}, ${args.y}`;
    if (action === 'click_at') return `${args.double === true ? 'double-' : ''}click ${args.button && args.button !== 'left' ? `the ${args.button} button ` : ''}at ${at} of the screenshot`;
    if (action === 'drag') return `drag from ${at} to ${args.to_x}, ${args.to_y} of the screenshot`;
    return `scroll ${args.dy ? `${args.dy} notches down` : `${args.dx} notches right`} at ${at} of the screenshot`;
  }

  // The result's line: what was asked, never the typed text.
  const brief = ({ action, args, shown }) => `${action}${args.element ? ` ${args.element}` : ''}${action === 'type' ? ` (${String(args.text).length} characters)` : ''}${action === 'press_keys' ? ` ${shown}` : ''}${PIXEL.has(action) ? ` ${args.x}, ${args.y}` : ''}`;

  async function pause(ms, halted) {
    const end = Date.now() + ms;
    while (Date.now() < end && !halted()) await sleep(Math.min(100, Math.max(1, end - Date.now())));
  }

  async function perform(step, win, ctx, out) {
    const { action, args } = step;
    const label = args.element ? d.session()?.labels?.get(args.element) : null;
    const stepCtx = { ...ctx, pinned: win, out, expect: label || null };
    const id = `w${win.hwnd}`;
    if (action === 'click') await d.click(args, stepCtx);
    else if (action === 'type' && args.element === undefined) await d.typeFocused({ ...args, id }, stepCtx);
    else if (action === 'type') await d.type(args, stepCtx);
    else if (action === 'press_keys') await d.pressKeys({ ...args, id }, stepCtx);
    else await d.pointer(action, args, stepCtx);
  }

  return async function steps(args, ctx) {
    // ---- before anything runs
    let win = await d.windowFor(args.name || args.app || args.id || args.window ? args : {});
    const list = check(args.steps, win, d.session());
    d.refuseAdmin(win, ctx);
    const opts = d.policyOpts(ctx);
    const decided = policy.decide(win, opts);
    if (decided.status === 'blocked') throw new Error(`${decided.name}: ${decided.reason}`);
    if (decided.status === 'off') await d.offerSwitch(ctx);
    let before = await probe(win); // (the window as it was before any card: what the model and the person are answering about)
    if (before.gone) throw new Error('That window is not open any more. Call list_apps.');
    win = { ...win, title: before.title || win.title };
    const tainted = Boolean(ctx.tainted?.()) || d.readElsewhere(ctx, win);
    let covered = '';
    if (tainted) {
      const n = list.length;
      const ok = await ctx.ask({
        title: `The AI read content earlier in this chat. Allow these ${n} action${n === 1 ? '' : 's'} in ${decided.name}?`,
        detail: 'Text it read (a web page, an email, a connector, or another app) could have been written to make it do this. Allow only if you asked for all of it. This answer covers exactly this list, in this window, once. The AI reads the window afterwards.',
        args: `${decided.name}\nProgram: ${win.exe || '(unknown)'}\nWindow: ${quote(win.title, 120)}\n\n${list.map((st, i) => `${i + 1}. ${describe(st, d.session())}`).join('\n')}`,
        noAlways: true, allowLabel: n === 1 ? 'Allow this action' : `Allow these ${n} actions`,
      });
      if (!ok) throw new Error(`The user did not allow these actions in ${decided.name}. Ask them what to do instead.`);
      covered = d.sourceKey(win);
    } else await d.authorize(win, ctx); // (the app's own card, once)
    const runCtx = { ...ctx, covered };

    let s = await d.useWindow(win, runCtx, policy.stepLabel('steps', { steps: list.map((st) => ({ action: st.action, ...st.args })) }, win.name));
    const takeovers = d.stats.takeovers;
    const halted = () => Boolean(ctx.signal?.aborted || s.stopped);
    const took = () => s.paused || d.stats.takeovers !== takeovers;
    const status = list.map(() => 'not run');
    let stopped = null; // { at, why }
    let worked = 0;
    let ran = 0;

    for (let i = 0; i < list.length && !stopped; i++) {
      const step = list[i];
      const stop = (why) => { stopped = { at: i + 1, why }; };
      const public_ = { action: step.action, args: { ...step.args } };
      if (ctx.beforeStep) {
        let no;
        try { no = await ctx.beforeStep(public_, i); } catch (err) { no = err?.message || String(err); }
        if (typeof no === 'string' && no) { stop(no); break; }
      }
      if (halted()) { stop('stopped by the user.'); break; }
      if (took()) { stop('you took over the app.'); break; }
      if (worked >= budgetMs) { stop(`the ${Math.round(budgetMs / 1000)} seconds for one step list are used up; ${list.length - i} step${list.length - i === 1 ? '' : 's'} remain. Send them in a new call.`); break; }
      const started = Date.now();
      let ok = false;
      let message = '';
      try {
        const now = await probe(win);
        const diff = changed(before, now);
        if (diff) stop(`${diff} before this step.`);
        else {
          win = { ...win, title: now.title || win.title };
          const out = {};
          if (step.action === 'wait') await pause(step.args.ms, () => halted() || took());
          else {
            await perform(step, win, runCtx, out);
            if (d.session()) s = d.session(); // (a session that had gone idle during a long card starts again)
          }
          ok = true;
          ran++;
          status[i] = out.sent === 'post' || out.pending ? 'sent (the app does not confirm it)' : 'done';
          const after = await settle(win);
          const rest = list.length - i - 1;
          if (rest) {
            if (after.gone) stopped = { at: i + 2, why: `the window closed after step ${i + 1}.` };
            else {
              const why = out.pending ? 'the app is still working or a dialog is waiting for an answer'
                : out.busy || after.responds === false ? 'the program is not answering yet'
                  : changed(before, after);
              if (why) stopped = { at: i + 2, why: `${why} after step ${i + 1}.` };
            }
          }
          before = { ...after, title: after.gone ? before.title : after.title, userTyping: false };
        }
      } catch (err) {
        message = err?.message || String(err);
        if (status[i] === 'not run') status[i] = 'failed (it may have partly happened)';
        stop(halted() ? 'stopped by the user.' : took() ? 'you took over the app.' : message);
      }
      worked += Date.now() - started;
      if (ctx.afterStep && (ok || message)) { try { await ctx.afterStep(public_, ok, ok ? undefined : message); } catch { /* the chat's own bookkeeping never changes what ran */ } }
    }

    // ---- what the window looks like now
    const head = [`Ran ${ran} of ${list.length}.`, ...(stopped ? [`Stopped at step ${stopped.at}: ${stopped.why}`] : []), ...list.map((st, i) => `${i + 1}. ${brief(st)}: ${status[i]}`)].join('\n');
    const content = [];
    let state = '';
    if (!halted()) {
      try {
        if (s.paused) await d.gate(s); // (as a single call does: the run waits for Resume, so there is something to resume)
        const id = `w${win.hwnd}`;
        state = await d.readApp({ id }, runCtx);
        if (args.shot === true) {
          const [image, caption] = await d.screenshot({ id }, runCtx);
          content.push(image);
          state = `${state}\n${caption.text}`;
        }
      } catch (err) { state = `The window could not be read afterwards: ${err?.message || String(err)} Call list_apps to see what is open.`; }
    }
    content.push({ type: 'text', text: state ? `${head}\n\n${state}` : head });
    return content;
  };
}

module.exports = { createSteps, MAX_STEPS, MAX_TEXT, ACTIONS, BUDGET_MS };
