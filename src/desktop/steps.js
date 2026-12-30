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
const quote = (text, max) => JSON.stringify(treeLib.clip(treeLib.visible(text), max));
const SUMMARY = 56; // one step on one line of the card; a longer one is written out in full below the list

// d: what index.js lends (see createSteps' caller).
function createSteps(d) {
  const budgetMs = d.budgetMs ?? BUDGET_MS;
  const capMs = d.settleCapMs ?? SETTLE_CAP_MS;

  // The window as it is now, without reading every window on the computer again. macOS has no such command: the list, cut to the program.
  // dialogs: also count the dialog-like elements drawn inside the window (they open no window and change no title). macOS: not available.
  async function probe(win, dialogs = false) {
    if (d.platform === 'win32') return d.client().call('probe', { ...d.targetOf(win), ...(dialogs ? { dialogs: true } : {}) }, { timeoutMs: 6000 });
    const all = await d.apps(true);
    const hit = all.find((w) => w.hwnd === win.hwnd && w.pid === win.pid && (w.start || 0) === (win.start || 0));
    const windows = all.filter((w) => w.pid === win.pid).map((w) => w.hwnd);
    return hit ? { title: hit.title, size: '', windows, responds: true } : { gone: true, windows };
  }

  // What the model has not seen: '' when nothing changed.
  function changed(before, now) {
    if (now.gone) return 'the window closed';
    if (now.responds === false) return 'the program is not answering';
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
    let moved = false; // an earlier step may have moved the view: the screenshot's pixels may no longer say where things are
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
      let pointer = null; // what the helper will be told, which is what the card describes
      if (action === 'press_keys') { try { shown = d.parseKeys(args.keys).shown; } catch (err) { fail(err.message); } }
      if (PIXEL.has(action)) {
        if (d.platform !== 'win32') fail(`${action} works on Windows only for now.`);
        if (moved) fail('it uses screenshot pixels after a step that may have moved the view. A pixel step can only be the first action of a list (waits may come before it): end the list, look again with screenshot_app, then carry on.');
        if (!s?.shot || s.shot.hwnd !== win.hwnd) fail(`take a screenshot_app of this window first: ${action} takes x, y in that picture's pixels.`);
        try { pointer = d.pointerRequest(action, args, s.shot); } catch (err) { fail(err.message); }
      }
      if (action === 'wait') {
        const ms = d.num(args.ms);
        if (!(ms > 0) || ms > WAIT_MAX_MS) fail(`wait takes ms from 1 to ${WAIT_MAX_MS}.`);
        waited += ms;
        if (waited > WAIT_TOTAL_MS) fail(`waits in one list add up to at most ${WAIT_TOTAL_MS} ms.`);
        args.ms = ms;
      }
      if (action !== 'wait') moved = true;
      return { action, args, shown, pointer };
    });
  }

  // What one step does, for the approval card: item ids named as they were read, all typed text as it will be typed. What it acts on comes
  // before what is typed, so a cut line still says it (and Enter); `max` cuts the typed text to fit the list's one line.
  function describe(step, labels, max = Infinity) {
    const { action, args, pointer } = step;
    const twin = (name) => [...(labels?.values() || [])].filter((o) => o.n && quote(o.n, 24) === quote(name, 24)).length > 1;
    const item = () => { const l = labels?.get(args.element); return `item ${args.element}${l ? ` (${l.t}${l.n ? ` ${quote(l.n, 60)}` : ''})` : ''}`; };
    if (action === 'click') return `click ${item()}`;
    if (action === 'type') {
      const l = args.element ? labels?.get(args.element) : null;
      // (in the one-line list the item's name stands for it, with its id and kind when another item reads the same; in full it keeps both)
      const target = !args.element ? 'where the keyboard focus is' : max < Infinity && l?.n ? `into ${quote(l.n, 24)}${twin(l.n) ? ` (${l.t} ${args.element})` : ''}` : `into ${item()}`;
      const head = `type ${target}${args.append === true && args.element ? ', after what is there' : ''}${args.submit === true ? ', then press Enter' : ''}: `;
      const typed = treeLib.visible(JSON.stringify(String(args.text)));
      const keep = Math.max(8, max - head.length - 2); // (the opening quote and that many characters; the ellipsis says more was left out)
      return head.length + typed.length > max && typed.length - 1 > keep ? `${head}${typed.slice(0, keep)}\u2026"` : head + typed;
    }
    if (action === 'press_keys') return `press ${treeLib.visible(step.shown)}`;
    if (action === 'wait') return `wait ${args.ms} ms`;
    const { req, points } = pointer;
    const [at, to] = points.map((p) => p.join(', '));
    const real = args.real_mouse === true ? 'with your real mouse pointer, ' : '';
    const button = req.button === 'left' ? '' : `${req.button}-button `;
    if (action === 'click_at') return `${real}${req.double ? 'double-' : ''}${button}click at ${at} of the screenshot`;
    if (action === 'drag') return `${real}${button}drag from ${at} to ${to} of the screenshot`;
    const notches = [req.dy ? `${Math.abs(req.dy)} notches ${req.dy > 0 ? 'down' : 'up'}` : '', req.dx ? `${Math.abs(req.dx)} notches ${req.dx > 0 ? 'right' : 'left'}` : ''].filter(Boolean).join(' and ');
    return `${real}scroll ${notches} at ${at} of the screenshot`;
  }

  // The card's text: every step on a line of its own first, so a long one cannot push the later ones out of sight; long ones in full below.
  function cardList(list, labels, shot) {
    const full = list.map((step) => describe(step, labels));
    const short = list.map((step) => describe(step, labels, SUMMARY));
    const long = full.map((text, i) => (text.length > SUMMARY ? `${i + 1}. ${text}` : '')).filter(Boolean);
    return [
      `${list.length} step${list.length === 1 ? '' : 's'}:`,
      ...short.map((text, i) => `${i + 1}. ${full[i].length > SUMMARY && list[i].action !== 'type' ? `${text.slice(0, SUMMARY - 1)}\u2026` : text}`),
      ...(shot ? ['Then a picture of the window is taken.'] : []),
      ...(long.length ? ['', 'In full:', ...long] : []),
    ].join('\n');
  }

  // The result's line: what was asked, never the typed text.
  const brief = ({ action, args, shown }) => `${action}${args.element ? ` ${args.element}` : ''}${action === 'type' ? ` (${String(args.text).length} characters)` : ''}${action === 'press_keys' ? ` ${shown}` : ''}${PIXEL.has(action) ? ` ${args.x}, ${args.y}` : ''}`;

  async function pause(ms, halted) {
    const end = Date.now() + ms;
    while (Date.now() < end && !halted()) await sleep(Math.min(100, Math.max(1, end - Date.now())));
  }

  async function perform(step, win, ctx, out, { labels, still }) {
    const { action, args } = step;
    const stepCtx = { ...ctx, pinned: win, out, still, expect: (args.element && labels?.get(args.element)) || null };
    const id = `w${win.hwnd}`;
    if (action === 'click') await d.click(args, stepCtx);
    else if (action === 'type' && args.element === undefined) await d.typeFocused({ ...args, id }, stepCtx);
    else if (action === 'type') await d.type(args, stepCtx);
    else if (action === 'press_keys') await d.pressKeys({ ...args, id }, stepCtx);
    else await d.pointer(action, args, stepCtx);
  }

  return async function steps(args, ctx) {
    // ---- before anything runs
    let carded = false; // an approval card was shown: a stop before the first step then says it happened while the card was up
    const asking = { ...ctx, onCard: () => { carded = true; } };
    let win = await d.windowFor(args.name || args.app || args.id || args.window ? args : {});
    const list = check(args.steps, win, d.session());
    // What the list was checked against, and what the card names: another read or screenshot (a parallel call, another chat) replaces it.
    const first = d.session();
    const seen = { labels: new Map(first?.labels || []), readNo: first?.readNo, shot: first?.shot };
    const byId = list.some((st) => st.args.element !== undefined);
    const byPixel = list.some((st) => PIXEL.has(st.action));
    const acting = list.some((st) => st.action !== 'wait');
    d.refuseAdmin(win, ctx);
    const opts = d.policyOpts(ctx);
    const decided = policy.decide(win, opts);
    if (decided.status === 'blocked') throw new Error(`${decided.name}: ${decided.reason}`);
    if (decided.status === 'off') await d.offerSwitch(asking);
    let before = await probe(win, acting); // (the window as it was before any card: what the model and the person are answering about)
    if (before.gone) throw new Error('That window is not open any more. Call list_apps.');
    win = { ...win, title: before.title || win.title };
    // Windows: the dialog-like items drawn inside the window now, by their runtime ids. A search that did not finish never counts as "none".
    const dialogCheck = d.platform === 'win32';
    const unchecked = 'the window could not be checked for a dialog drawn inside it (it has too many items, the program is slow, or a dialog in it has no id)';
    const known = (ids) => Array.isArray(ids) && ids.every(Boolean); // (a dialog without an id cannot be told from the one before)
    if (acting && dialogCheck && !known(before.dialogs)) throw new Error(`${unchecked[0].toUpperCase()}${unchecked.slice(1)}, so no list is run in it. Nothing was run. Do the actions one at a time.`);
    let dialogs = before.dialogs;
    const n = list.length;
    const listed = cardList(list, seen.labels, args.shot === true);
    const scroll = `The box lists all ${n} step${n === 1 ? '' : 's'}.`;
    // The app's own card first (once, unless it is already allowed), showing the list: a list card never stands in for it.
    await d.authorize(win, asking, { list: listed, listNote: `It asks to do ${n === 1 ? 'the step' : `the ${n} steps`} shown below now. Always allows the app, not this list. ${scroll}` });
    let covered = '';
    if (Boolean(ctx.tainted?.()) || d.readElsewhere(ctx, win)) {
      const ok = await d.ask(asking, {
        title: `The AI read content earlier in this chat. Allow these ${n} action${n === 1 ? '' : 's'} in ${treeLib.visible(decided.name)}?`,
        detail: `Text it read (a web page, an email, a connector, or another app) could have been written to make it do this. Allow only if you asked for all of it. This answer covers exactly this list, in this window, once. The AI reads the window afterwards. ${scroll}`,
        args: `${listed}\n\n${treeLib.visible(decided.name)}\nProgram: ${treeLib.visible(win.exe || '(unknown)')}\nWindow: ${quote(win.title, 120)}`,
        noAlways: true, allowLabel: n === 1 ? 'Allow this action' : `Allow these ${n} actions`,
      });
      if (!ok) throw new Error(`The user did not allow these actions in ${decided.name}. Ask them what to do instead.`);
      covered = d.sourceKey(win);
    }
    const runCtx = { ...ctx, covered };

    const waited = acting && await d.waitResume(ctx); // (taken over already: wait like any action, then send nothing)
    let s = await d.useWindow(win, runCtx, policy.stepLabel('steps', { steps: list.map((st) => ({ action: st.action, ...st.args })) }, win.name));
    const takeovers = d.stats.takeovers;
    const halted = () => Boolean(d.stoppedRun(ctx) || s.stopped);
    const took = () => waited || s.paused || d.stats.takeovers !== takeovers;
    const TOOK = 'you took over the app, so nothing more of the list is run, also after Resume: read the app again, then carry on.';
    // Why the list may not go on with what it has: asked before every step, and again at the last moment before anything is sent.
    const why = () => {
      if (halted()) return 'stopped by the user.';
      if (took()) return TOOK;
      const now = d.session();
      if (byId && now?.readNo !== seen.readNo) return 'the app was read again since this list was made, so its item ids may mean other things now.';
      if (byPixel && now?.shot !== seen.shot) return 'a new screenshot replaced the one this list\'s pixels are from.';
      return '';
    };
    const still = () => { const no = why(); if (no) throw Object.assign(new Error(no), { notSent: true }); };
    const status = list.map(() => 'not run');
    let stopped = null; // { at, why }
    let worked = 0;
    let ran = 0;

    const release = d.holdList(s, ctx);
    try {
      for (let i = 0; i < list.length && !stopped; i++) {
        const step = list[i];
        const stop = (why) => { stopped = { at: i + 1, why }; };
        // Only for a change seen before the step is sent: after that, something may have happened, and saying otherwise invites a repeat.
        const changedFirst = (why) => stop(i === 0 && carded && !halted() ? `${why} It happened while the approval card was up, so nothing of the list was run: look at the app, then send the list again.` : why);
        const public_ = { action: step.action, args: { ...step.args } };
        if (ctx.beforeStep) {
          let no;
          try { no = await ctx.beforeStep(public_, i); } catch (err) { no = err?.message || String(err); }
          if (typeof no === 'string' && no) { stop(no); break; }
        }
        if (why()) { changedFirst(why()); break; }
        if (worked >= budgetMs) { stop(`the ${Math.round(budgetMs / 1000)} seconds for one step list are used up; ${list.length - i} step${list.length - i === 1 ? '' : 's'} remain. Send them in a new call.`); break; }
        const started = Date.now();
        let ok = false;
        let message = '';
        try {
          const now = await probe(win, step.action !== 'wait');
          const diff = changed(before, now);
          let appeared = ''; // (a dialog is new when its id was not there at the probe before: closing one and opening another counts)
          if (step.action !== 'wait' && dialogCheck && !now.gone) {
            if (!known(now.dialogs)) appeared = `${unchecked} before this step.`;
            else {
              if (now.dialogs.some((id) => !dialogs.includes(id))) appeared = 'a dialog appeared inside the window before this step.';
              dialogs = now.dialogs;
            }
          }
          if (diff) changedFirst(`${diff} before this step.`);
          else if (appeared) changedFirst(appeared);
          else if (why()) changedFirst(why()); // (the person, Stop, or a new read while the probe was on its way)
          else {
            win = { ...win, title: now.title || win.title };
            const out = {};
            if (step.action === 'wait') await pause(step.args.ms, () => halted() || took());
            else {
              await perform(step, win, runCtx, out, { labels: seen.labels, still });
              if (d.session()) s = d.session(); // (a session that had gone idle during a long card starts again)
            }
            if (out.cut) { // (the text went in only partly, or its Enter did not go: nothing after it may run)
              status[i] = 'partly done';
              message = out.cut;
              stop(out.cut);
            } else {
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
          }
        } catch (err) {
          message = err?.message || String(err);
          if (status[i] === 'not run' && !err?.notSent) status[i] = 'failed (it may have partly happened)';
          stop(halted() ? 'stopped by the user.' : took() ? TOOK : message);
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
          if (s.paused) await d.gate(s, ctx.signal || null, { acting: true }); // (as a single call does: the run waits for Resume, so there is something to resume)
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
    } finally { release(); }
  };
}

module.exports = { createSteps, MAX_STEPS, MAX_TEXT, ACTIONS, BUDGET_MS };
