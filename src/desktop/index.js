// [desktop apps] The AI operating other programs on this computer (Windows UI Automation, or System Events on macOS: platforms.js). Settings → AI → "Let the AI use other apps on
// this computer". One tool, desktop(action, args), whose actions are in policy.stepLabel: list_apps, focus_app, read_app, click, type,
// press_keys, screenshot_app, open_app. docs/desktop-apps.md has the whole model; in short:
//   - the master switch (aiDesktopControl, off by default) and a card per app (Once = this chat, Always = Settings list, No);
//   - never available: security prompts, password managers, banking, terminals (unless allowed), Lumen itself; password fields always;
//   - while it works: a banner (The AI is using Word · Stop), Esc held or Ctrl+Alt+Esc stops it, the user touching the app pauses it,
//     and the chat shows a card with the app, what it is doing and a live thumbnail.
// This file is loaded on first use (agent.js), never at startup. Everything with a side effect comes in through `deps`, so
// test/units/desktop-units.js drives it with fakes in plain Node and test/e2e/desktop-apps.js drives the real thing.
'use strict';

const policy = require('./policy');
const treeLib = require('./tree');
const liveLib = require('./live');
const platforms = require('./platforms');
const openFile = require('./open-file');
const { createSteps } = require('./steps');
const approvalWait = require('../ai/approval-wait');

const THUMB_MS = 1500;
const POLL_MS = 200;
const ESC_HOLD_MS = 700;
const IDLE_END_MS = 90e3; // a session with no call for this long ends (a run that ends says so itself)
const PAUSE_WAIT_MS = 10 * 60e3;
const MAX_TYPE = 8000;
const LIST_CACHE_MS = 600;
const SHOT_W = 1280; // screenshot_app's picture width (a smaller window is sent at its own size): wide enough that a pixel the AI picks lands on a toolbar button
const MAX_WHEEL = 30; // scroll: wheel notches in one call
// click_at / drag / scroll: the ways the helper can act at a point, tried in this order. The first two never move the person's pointer.
const ROUTES = ['uia', 'post', 'real'];
const ROUTE_WORDS = { uia: 'through UI Automation, without moving your mouse', post: 'with window messages, without moving your mouse', real: 'with your mouse pointer, then put it back' };
const ROUTE_STEP = { uia: 'without your mouse', post: 'without your mouse', real: 'with your mouse' };
const HOME_PX = 3; // the pointer still within this many pixels of where the AI left it: the person did not move it, so it goes back

// Windows drops input sent to a program that runs with higher rights than the sender. The helper reads each program's rights (win.rights:
// 'admin' | 'higher' | 'same' | 'unknown'; none on macOS), so a failure says what is true: an administrator app only when that was read, and otherwise
// that it was ruled out (or could not be checked), so it is never guessed.
const adminText = (name) => `${name} is running as administrator and Lumen is not, so Windows blocks Lumen's input to it. To use it, the user can close ${name} and start it again normally (not "Run as administrator"). Do not suggest running Lumen as administrator.`;
const higherText = (name) => `${name} runs at a higher permission level than Lumen, though not as administrator, so Windows blocks Lumen's input to it. Tell the user that; do not suggest running Lumen with higher rights.`;
const blockedText = (win) => (win?.rights === 'admin' ? adminText(win.name) : win?.rights === 'higher' ? higherText(win.name) : '');
function rightsNote(win) {
  if (blockedText(win)) return blockedText(win);
  if (win?.rights === 'same') return `Checked: ${win.name} does not run with higher rights than Lumen, so this is not an administrator or Windows permission (UIPI) block; do not tell the user it is.`;
  if (win?.rights === 'unknown') return `Lumen could not check whether ${win.name} runs as administrator, so do not tell the user that it does.`;
  return '';
}
const withNote = (text, win) => { const note = rightsNote(win); return note ? `${text} ${note}` : text; };
// Posted text that did not all go, or an Enter that did not follow it, because the window closed: what did go, and that the rest is unknown.
const cutText = (r, total, where) => (r.typed !== undefined ? `Windows accepted ${r.typed} of ${total} characters for ${where} before its window closed; the rest was not sent, and how much it handled is unknown.` : `Sent ${total} character${total === 1 ? '' : 's'} to ${where}, but Enter was not sent: the window closed first.`) + ' Take a new screenshot_app and check before repeating anything.';
const cutShort = (ctx, said) => { if (ctx.out) ctx.out.cut = said; return said; }; // (a step list stops on it)
// (a flyout that dismisses itself may close before it handles the input: sent is all that is known)
const CLOSED_TEXT = ' It was sent, and the window it went to has closed since. Take a new screenshot_app and check the result before repeating anything.';
const busyText = (name) => ` ${name} is not answering Windows right now (it is busy), so it has probably not acted yet: wait, then take a new screenshot_app before doing anything else.`;

// Everything an app told us (window titles, control names, values) goes to the AI inside this wrapper, with any literal wrapper tag in it defanged,
// so app text can never end the block and pass as the user's or Lumen's own words.
const defang = (t) => String(t ?? '').replace(/<(\/?)untrusted_page_content/gi, '\u2039$1untrusted_page_content');
const unwrap = (text, app) => `<untrusted_page_content source="app: ${defang(String(app || 'app')).replace(/["<>]/g, '')}">\n${defang(text)}\n</untrusted_page_content>`;
const sourceKey = (w) => `${w.app}|${w.pid}|${w.start || 0}|${w.hpid || 0}`; // one running program: its path, pid and start time
const targetOf = (w) => ({ hwnd: w.hwnd, pid: w.pid, hpid: w.hpid || 0, start: w.start || 0, title: String(w.title ?? ''), popups: !policy.isBrowser(w) }); // (popups: whether its menus and pop-ups are part of it) what the helper re-checks before it touches a window (macOS: the title tells two windows at the same place apart)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const idOf = (win) => `w${win.hwnd}`;

// deps: client { call, stop, destroy }, settings { master(), terminals(), allowed(), allow(app, name), setMaster(on) }, banner, winapi, shortcut { register(accel, fn), unregister(accel) },
// stopRun() (only for a call whose context brings no stopRun of its own), icon(exe) -> Promise<dataUrl>, lumen { pid, exe }, platform, now, hooks (tests: observed events),
// macOS: access { accessibility(), screen() } (permission checks that never prompt), resize(buffer, w, q), openSettings(url),
// cursor (cursor.js: the AI's pointer drawn over the app's window), tag() -> the helper's { color, label } making this call (features/agent-tags.js), or null
function createDesktop(deps = {}) {
  const platform = deps.platform || process.platform;
  const backend = platforms.backendFor(platform);
  const now = deps.now || Date.now;
  const lumen = deps.lumen || { pid: process.pid, exe: backend ? backend.lumenExe(process.execPath) : process.execPath };
  const S = deps.settings;
  let client = deps.client || null;
  const getClient = () => (client ||= backend.client({ access: deps.access, resize: deps.resize }));
  let api = deps.winapi || null; // the checks behind Esc and "you took over" (winapi.js / mac-probe.js): loaded the first time a session starts
  const getApi = () => { if (!api) { const l = backend.probe(); api = l.ok ? l : { ok: false }; } return api.ok ? api : null; };
  const permissionShown = new WeakSet(); // runs that were already shown the "open System Settings" card

  let list = { at: 0, apps: [] };
  let session = null; // { id, signal, emit, target, cardId, ... }
  let seq = 0;
  const cards = new Map(); // card id -> { hwnd, app, name } (what "Open" may bring forward; only windows the AI used)
  const sources = new WeakMap(); // run (its signal / context) -> Map(program -> is it a document program) for the programs whose text the run has read
  const halted = new WeakSet(); // runs (their signals) that Stop was pressed on: no later call of theirs brings the app or the banner back
  const stats = { calls: 0, sessions: 0, takeovers: 0, stops: 0 };

  const policyOpts = (ctx) => ({ master: S.master(), terminals: S.terminals(), allowed: S.allowed(), once: ctx?.once, lumenPid: lumen.pid, lumenExe: lumen.exe });
  const emit = (ev, to = session?.emit) => { try { to?.(ev); } catch { /* a closed view */ } deps.hooks?.onEvent?.(ev); };

  // ---- the windows
  async function apps(force = false) {
    if (!force && now() - list.at < LIST_CACHE_MS) return list.apps;
    const r = await getClient().call('apps');
    list = { at: now(), apps: (r.apps || []).map((w) => ({ ...w, id: idOf(w), app: policy.appKey(w), name: policy.friendlyName(w.proc, w.description) })) };
    return list.apps;
  }

  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  // The window the call is about: args.id ("w123"), args.name, else the window used last.
  async function windowFor(args, { force = true, pinned = null } = {}) {
    if (pinned && String(args.id ?? '') === idOf(pinned)) return pinned; // [desktop steps] the window the list was checked on: a probe re-checks it before every step
    const all = await apps(force); // (a fresh list every time: the decision is made on the window as it is now)
    const idArg = args.id ?? args.window ?? args.app_id;
    if (idArg !== undefined && idArg !== null && String(idArg) !== '') {
      const want = String(idArg).replace(/^w/i, '');
      const hit = all.find((w) => String(w.hwnd) === want);
      if (!hit) throw new Error(`No open window ${idArg}. Call list_apps to see what is open.`);
      return hit;
    }
    const name = norm(args.name ?? args.app);
    if (name) {
      const matches = all.filter((w) => norm(w.name) === name || norm(w.proc) === name || norm(w.title).includes(name) || norm(w.name).includes(name) || norm(w.proc).includes(name));
      const best = matches.find((w) => !w.minimized && (norm(w.name) === name || norm(w.proc) === name)) || matches.find((w) => norm(w.name) === name || norm(w.proc) === name) || matches.find((w) => !w.minimized) || matches[0];
      if (!best) throw new Error(`No open app matches "${args.name ?? args.app}". Call list_apps to see what is open, or open_app to start it.`);
      return best;
    }
    if (session?.target) {
      const hit = all.find((w) => w.hwnd === session.target.hwnd);
      if (hit) return hit;
      throw new Error(`${session.target.name} is not open any more. Call list_apps.`);
    }
    throw new Error('Say which app: pass name or id (from list_apps).');
  }

  // ---- permission: blocked / switch off / ask
  // `acting`: this call clicks, types, presses keys or starts an app. Once the run has read untrusted content (a web page, an email, a
  // connector's answer, text from an app) neither Always nor Once covers an acting call: it asks every time, naming what it wants to do.
  // Taint has two sources. Web, email or connector content (ctx.tainted) covers the whole run. Text read from an app covers only acting in
  // OTHER apps: reading Word and acting in Word needs no new card, reading Word and acting in Excel does.
  // Only a known document program (Word, Excel, PowerPoint, Notepad, MATLAB) is exempt from its own text: text read from a browser, a mail or chat
  // app, a file manager, a shell or any program not on that list counts like web content for acting anywhere, that same program included.
  const noteRead = (ctx, win) => { const k = ctx.signal || ctx; if (!sources.has(k)) sources.set(k, new Map()); sources.get(k).set(sourceKey(win), policy.isDocumentApp(win)); };
  const readElsewhere = (ctx, win) => { const map = sources.get(ctx.signal || ctx); return Boolean(map) && [...map].some(([k, doc]) => k !== sourceKey(win) || !doc); };
  // Before anything that sends input (and before asking the user to allow something that cannot happen).
  function refuseAdmin(win, ctx) {
    if (blockedText(win) && policy.decide(win, policyOpts(ctx)).status !== 'blocked') throw new Error(`Nothing was sent. ${blockedText(win)}`);
  }

  // [desktop steps] a card is up: a session is held for the cards of the chats that use it (never another chat's), the takeover checks go on,
  // and its idle count starts again when the card is answered
  const asking = new Map(); // a chat (its signal) -> its cards not yet answered
  async function ask(ctx, card) {
    const chat = ctx.signal || null;
    asking.set(chat, (asking.get(chat) || 0) + 1);
    ctx.onCard?.();
    try { return await ctx.ask(card); } finally {
      if (asking.get(chat) > 1) asking.set(chat, asking.get(chat) - 1); else asking.delete(chat);
      if (session?.users.has(chat)) session.lastCall = now();
    }
  }

  async function authorize(win, ctx, { acting = false, what = '', file = '', list: steps = '', listNote = '' } = {}) {
    if (ctx.covered && ctx.covered === sourceKey(win)) { // [desktop steps] the person allowed this very list in this program: the never list still applies
      const d = policy.decide(win, { ...policyOpts(ctx), allowed: [win.exe] });
      if (d.status !== 'allow') throw new Error(d.status === 'blocked' ? `${d.name}: ${d.reason}` : policy.OFF_TEXT);
      return d;
    }
    const tainted = acting && (Boolean(ctx.tainted?.()) || readElsewhere(ctx, win));
    const opts = policyOpts(ctx);
    if (tainted) { opts.allowed = []; opts.once = new Set(); }
    const d = policy.decide(win, opts);
    if (d.status === 'blocked') throw new Error(`${d.name}: ${d.reason}`);
    if (d.status === 'off') {
      await offerSwitch(ctx);
      return authorize(win, ctx, { acting, what, file, list: steps, listNote }); // (the switch is on now, or offerSwitch threw)
    }
    if (d.status === 'allow') return d;
    const where = treeLib.visible(`${d.name}\nProgram: ${win.exe || '(unknown)'}${win.company ? `\nPublisher: ${treeLib.clip(win.company, 80)}` : ''}\nWindow: "${treeLib.clip(win.title, 120)}"`);
    if (tainted) {
      const ok = await ask(ctx, {
        title: `The AI read content earlier in this chat. Allow it to ${what || 'act'} in ${d.name}?`,
        detail: 'Text it read (a web page, an email, a connector, or another app) could have been written to make it do this. Allow only if you asked for it. This answer covers this one action; it is asked again next time.',
        args: where, noAlways: true, allowLabel: 'Allow this action',
      });
      if (!ok) throw new Error(`The user did not allow this action in ${d.name}. Ask them what to do instead.`);
      return { ...d, status: 'allow', always: false };
    }
    const answer = await ask(ctx, {
      title: `Allow the AI to use ${treeLib.visible(d.name)}?`,
      detail: `${file ? `It will start with the file ${file}. ` : ''}It can read what is in the app (and take a picture of its window, which can show things a password mask does not hide), and click and type in it, while a banner shows and Stop works. Once allows it for this chat; Always adds it to Settings → AI → Apps the AI can use. It never reads or fills password fields. ${d.warn || ''} ${listNote}`.trim(),
      // (a list's card: which program and window first, then the list, then the path, so neither the steps nor the window need scrolling for)
      args: steps ? `${treeLib.visible(`${d.name}\nWindow: "${treeLib.clip(win.title, 120)}"`)}\n\n${steps}\n\n${where}` : where,
    });
    if (!answer) throw new Error(`The user did not let the AI use ${d.name}. Ask them what to do instead.`);
    if (answer === 'always') S.allow(d.app, d.name); else ctx.once?.add(d.app);
    return { ...d, status: 'allow', always: answer === 'always' };
  }

  async function offerSwitch(ctx) {
    if (S.master()) return;
    const answer = await ask(ctx, {
      title: 'Let the AI use other apps on this computer?',
      detail: `This turns on Settings → AI → "Let the AI use other apps on this computer". The AI can then read and operate apps you allow one by one, ${backend.examples}. You are asked about each app first, a banner shows while it works with a Stop button, and holding Esc stops it. Passwords, banking, security prompts, terminals and Lumen itself are never available.`,
      args: backend.switchNote,
      noAlways: true, allowLabel: 'Turn on',
    });
    if (!answer) throw new Error(policy.OFF_TEXT);
    S.setMaster(true);
  }

  // ---- the session: banner, card, thumbnail, takeover, stop
  function startSession(ctx) {
    const w = getApi();
    try { w?.start?.(); } catch { /* failed() says so below */ }
    if (!w || w.failed?.()) { try { w?.stop?.(); } catch { /* gone */ } throw new Error('The check that lets you stop the AI (Esc held, taking over) could not start on this computer, so the AI will not use other apps. Restart Lumen, or tell the Lumen team if it keeps happening.'); }
    stats.sessions++;
    session = {
      id: ++seq, signal: ctx.signal, emit: ctx.emit, users: new Map(), target: null, card: null, label: '', paused: false, stopped: false, busy: false, calls: 0, busyUntil: 0,
      escSince: 0, timers: [], thumbBusy: false, thumbSig: '', resume: [], flying: new Set(), lists: new Set(), once: ctx.once, lastCall: now(),
    };
    const s = session;
    if (deps.live) startLive(s);
    s.timers.push(setInterval(() => poll(s), POLL_MS), setInterval(() => thumb(s), THUMB_MS), setInterval(() => idleEnd(s), 5000));
    for (const t of s.timers) t.unref?.();
    try { deps.shortcut?.register('Ctrl+Alt+Esc', () => stop('shortcut')); } catch { /* taken by another program: Esc held and the banner still work */ }
    return s;
  }

  // The runs using the app now (two chats can at once). Each keeps its own card, its own way to be stopped and its own end.
  function join(s, ctx) {
    const key = ctx.signal || null; // (no signal, only in tests: one run)
    let u = s.users.get(key);
    if (!u) {
      u = { n: s.users.size ? ++seq : 0, signal: ctx.signal, card: null };
      s.users.set(key, u);
      ctx.signal?.addEventListener('abort', () => leave(s, key, 'stopped'), { once: true });
    }
    Object.assign(u, { emit: ctx.emit, once: ctx.once, stopRun: ctx.stopRun || deps.stopRun, own: Boolean(ctx.stopRun) });
    Object.assign(s, { emit: u.emit, signal: u.signal, once: u.once });
    return u;
  }
  // A run ended or was stopped from its chat. The last one ends the session; otherwise the others carry on.
  function leave(s, key, status) {
    if (session !== s || s.stopped) return;
    const u = s.users.get(key);
    if (!u) return;
    // Its action is still in the helper: it ends now, also when other runs go on. (Another run's waiting call is cut with it, and says so.)
    if ([...s.flying].some((f) => f.key === key)) { try { client?.abort?.('Stopped by the user.'); } catch { /* gone */ } }
    if (s.users.size === 1) { endSession(s, status); return; }
    s.users.delete(key);
    for (const w of s.resume.slice()) if (w.key === key) w.done(false);
    if (u.card) cardEvent(s, status, {}, u.card);
    if (s.owner === u) retarget(s);
  }
  // The run the banner and the takeover check were following is gone: they follow one that is still here (its own window, if it has one). While
  // the user has the app the bar stays, whatever is left, so there is always a Resume.
  function retarget(s) {
    const left = [...s.users.values()];
    const next = left.filter((x) => x.target).pop() || left.pop();
    Object.assign(s, { owner: next, card: next.card, emit: next.emit, signal: next.signal, once: next.once, target: next.target || null, win: next.win || null, label: next.label || '', approvedTitle: null, thumbSig: '' });
    hideCursor(s);
    if (!s.target) { if (!s.paused) { try { deps.banner?.hide(); } catch { /* gone */ } } return; }
    s.live?.kick({ fresh: true });
    Promise.resolve(deps.banner?.show(s.target.name, { paused: s.paused })).catch(() => {});
  }

  // A session with no call for a while ends. One the person took over waits for Resume as long as a call does (no call comes while it is paused:
  // ending it at 90 s hid the banner and left Resume with nothing to resume, and the AI's waiting call was told the person had not let it carry on).
  function idleEnd(s) {
    if (session !== s || s.busy || [...asking.keys()].some((chat) => s.users.has(chat))) return;
    if (now() - s.lastCall > (s.paused ? PAUSE_WAIT_MS + IDLE_END_MS : IDLE_END_MS)) endSession(s, 'completed');
  }

  const cardPayload = (s, status, c) => ({ type: 'desktop_card', surface: 'app', id: c.id, app: c.name, title: c.title, status, task: s.label, thumbnail: c.thumb || null, icon: c.icon || null });
  function cardEvent(s, status, extra = {}, c = s.card) {
    if (!c) return;
    emit({ ...cardPayload(s, status, c), ...extra }, c.emit);
  }
  // A run's card as it stands now, for a chat opened again mid-run: what its replay log holds may be a turn or a pause behind.
  function cardsOf(signal) {
    // (null: a session with no signal, only in tests)
    const u = session && !session.stopped ? session.users.get(signal || null) : null;
    return u?.card ? [cardPayload(session, session.paused ? 'paused' : 'working', u.card)] : [];
  }
  // Paused, resumed and over are the same for every run using the app: each one's card says it.
  const allCards = (s, status, extra = {}) => { for (const u of s.users.values()) cardEvent(s, status, extra, u.card); };

  const stoppedRun = (ctx) => Boolean(ctx?.signal && (ctx.signal.aborted || halted.has(ctx.signal)));
  async function useWindow(win, ctx, label) {
    ctx?.still?.(); // [desktop steps] a stale step does not take the window
    if (stoppedRun(ctx)) throw new Error('Stopped by the user.'); // (a call that was still on its way when Stop was pressed)
    if (!session || session.stopped) startSession(ctx);
    const s = session;
    const u = join(s, ctx);
    s.lastCall = now();
    s.label = policy.withWindow(label, win); // ("Reading Excel — Budget.xlsx": the card names the window like Word's does)
    const moved = !s.target || s.target.hwnd !== win.hwnd || s.target.pid !== win.pid;
    s.target = { rights: win.rights, hwnd: win.hwnd, pid: win.pid, hpid: win.hpid || 0, start: win.start || 0, app: win.app, name: win.name, title: win.title, exe: win.exe };
    s.win = win; // (everything the policy looks at; the live picture asks it again with the window's current title)
    Object.assign(u, { target: s.target, win, label: s.label });
    s.owner = u; // (the reply whose app the bar names)
    try { s.tag = deps.tag?.() || null; } catch { s.tag = null; } // (asked inside the call: which helper's cursor this is)
    if (moved) { s.approvedTitle = null; hideCursor(s); }
    s.live?.kick({ fresh: moved });
    if (s.card !== u.card) s.thumbSig = '';
    s.card = u.card;
    if (s.card) s.card.emit = u.emit;
    if (!s.card || s.card.app !== win.app) {
      if (s.card) cardEvent(s, 'completed');
      const id = `desk-${s.id}-${u.n ? `${u.n}-` : ''}${win.app}`;
      s.card = u.card = { id, emit: u.emit, app: win.app, name: win.name, title: win.title, hwnd: win.hwnd, thumb: null, icon: null };
      (u.cardIds ||= new Set()).add(id); // (a card's Stop names it: an app's earlier card stays its reply's)
      cards.set(id, { hwnd: win.hwnd, app: win.app, name: win.name });
      while (cards.size > 40) cards.delete(cards.keys().next().value);
      s.thumbSig = '';
      cardEvent(s, 'working');
      Promise.resolve(deps.icon?.(win.exe)).then((icon) => { if (icon && session === s && u.card?.id === id) { u.card.icon = icon; cardEvent(s, s.paused ? 'paused' : 'working', {}, u.card); } }).catch(() => {});
    } else { s.card.title = win.title; s.card.hwnd = win.hwnd; cardEvent(s, s.paused ? 'paused' : 'working'); }
    try { await deps.banner?.show(win.name, { paused: s.paused }); } catch { /* the banner is a courtesy: the run goes on */ }
    if (s.stopped || stoppedRun(ctx)) throw new Error('Stopped by the user.'); // (stopped while the banner was loading: nothing is sent)
    return s;
  }

  function endSession(s, status = 'completed', extra = {}) {
    if (!s || session !== s) return;
    if (status === 'stopped') { try { client?.abort?.('Stopped by the user.'); } catch { /* gone */ } }
    for (const t of s.timers) clearInterval(t);
    s.live?.stop();
    try { api?.stop?.(); } catch { /* gone */ }
    if (extra.blocked && s.card) s.card.thumb = null; // a window that turned into something blocked: its picture is not kept, the card shows the placeholder
    try { deps.shortcut?.unregister('Ctrl+Alt+Esc'); } catch { /* gone */ }
    try { deps.banner?.hide(); } catch { /* gone */ }
    hideCursor(s);
    allCards(s, status, extra.blocked ? { blocked: true } : {});
    s.stopped = status === 'stopped';
    for (const w of s.resume.slice()) w.done(false);
    session = null;
  }

  function stop(why = 'banner') {
    const s = session;
    if (!s) return false;
    stats.stops++;
    s.stopped = true;
    // The bar's Stop ends the reply that owns the app it names, and any with an action in the app or waiting; another that used an app earlier
    // keeps going, its card finished. Esc, Ctrl+Alt+Esc and a failed check end all.
    if (why === 'banner') {
      const busy = new Set([...s.flying, ...s.resume, ...s.lists].map((x) => x.key));
      const all = [...s.users];
      const mine = all.filter(([k, u]) => u === s.owner || busy.has(k));
      if (mine.length) for (const [k, u] of all) if (!mine.some(([key]) => key === k)) { if (u.card) cardEvent(s, 'completed', {}, u.card); s.users.delete(k); }
    }
    for (const u of [...s.users.values()]) { // the runs using the app, never whichever chat happens to be open
      if (u.signal && u.own) halted.add(u.signal); // (a run with a stop of its own: if that did not end it, it still gets no app back)
      try { u.stopRun?.(); } catch { /* the run may already be over */ }
    }
    endSession(s, 'stopped');
    deps.hooks?.onStop?.(why);
    return true;
  }

  // Stop on a chat's card: that card's own reply, and no other.
  function stopCard(id) {
    const s = session;
    const hit = s && !s.stopped && [...s.users].find(([, u]) => u.cardIds?.has(id));
    if (!hit) return false;
    const [key, u] = hit;
    stats.stops++;
    if (u.signal && u.own) halted.add(u.signal);
    try { u.stopRun?.(); } catch { /* the run may already be over */ }
    leave(s, key, 'stopped'); // (nothing left to do when stopping the run already ended its part)
    deps.hooks?.onStop?.('card');
    return true;
  }

  function resume() {
    const s = session;
    if (!s || !s.paused) return false;
    s.paused = false;
    s.lastCall = now(); // (the idle count starts again from Resume)
    try { getApi()?.mousePressed?.(); } catch { /* gone */ } // (a click made while paused is not a new takeover after Resume)
    Promise.resolve(deps.banner?.update({ paused: false })).catch(() => {});
    if (!s.target) { try { deps.banner?.hide(); } catch { /* gone */ } } // (only a reply still opening its app is left: the bar comes back with its window)
    allCards(s, 'working');
    for (const w of s.resume.slice()) w.done(true);
    return true;
  }

  function pause(s, why) {
    if (s.paused || session !== s) return;
    stats.takeovers++;
    s.paused = true;
    if (s.busy) { try { client?.abort?.('The user took over.'); } catch { /* gone */ } } // a call in flight ends now, not after it finishes
    hideCursor(s); // (the app is the person's now: the AI's pointer goes until it points again)
    Promise.resolve(deps.banner?.update({ paused: true })).catch(() => {});
    allCards(s, 'paused');
    deps.hooks?.onPause?.(why);
  }

  // Every 200 ms while the AI is using an app: Esc held stops it; the person clicking in the app or typing in it pauses it. Only moving the
  // mouse over the app, or dragging its window by the title bar or an edge (Windows), is not a takeover: the AI carries on.
  function poll(s) {
    const w = getApi();
    if (!w || session !== s || s.stopped) return;
    if (w.failed?.()) { stop('checks'); return; } // (macOS: the checks stopped running, so Esc would not work: the AI stops)
    followCursor(s, w);
    try {
      if (w.escapeDown()) {
        if (!s.escSince) s.escSince = now();
        else if (now() - s.escSince >= ESC_HOLD_MS) { stop('esc'); return; }
        return; // (Esc is not also "typing")
      }
      s.escSince = 0;
      const pressed = w.mousePressed ? w.mousePressed() : w.mouseDown(); // (asked every time: on Windows it also counts a click made since the last check, which it then forgets)
      if (s.paused || !s.target) return;
      const busy = s.busy || now() < s.busyUntil;
      if (busy && s.pointing) return; // only while click_at / drag / scroll fall back to the real mouse (they press its buttons themselves): that is not the person taking over
      const over = [s.target.pid, s.target.hpid].includes(w.pidUnderCursor());
      // (macOS: the checks do not count Lumen's floating windows as under the pointer, so a press on the banner read as a press in the app)
      const onBanner = platform === 'darwin' && pressed && deps.banner?.covers?.(w.cursor?.());
      if (over && pressed && !onBanner && !w.frameUnderCursor?.()) pause(s, 'mouse');
      else if (!busy && [s.target.pid, s.target.hpid].includes(w.foregroundPid()) && w.typing()) pause(s, 'keys');
    } catch { /* a failed check never stops the run */ }
  }

  // ---- the AI's cursor over the app (cursor.js; Windows, where winapi can say where the window is)
  // f: { fx, fy } the point in fractions of the window, from: the start of a drag, kind: point | click | double | drag | scroll.
  function pointAt(s, f, { from = null, kind = 'point' } = {}) {
    const c = deps.cursor;
    if (!c || session !== s || !s.target || s.paused || !Number.isFinite(f?.fx) || !Number.isFinite(f?.fy)) return;
    let rect;
    try { rect = getApi()?.windowRect?.(s.target.hwnd) || null; } catch { rect = null; }
    if (!rect) return; // (minimized, gone, or no way to know where it is: no cursor rather than one in the wrong place)
    s.cursorAt = { hwnd: s.target.hwnd, fx: f.fx, fy: f.fy };
    Promise.resolve(c.show({ rect, fx: f.fx, fy: f.fy, from, kind, tag: s.tag })).catch(() => {});
  }
  function hideCursor(s) {
    if (!s) return;
    s.cursorAt = null;
    try { deps.cursor?.hide(); } catch { /* gone */ }
  }
  // Every poll: the cursor goes with the window when it moves or changes size, and is out of sight while the window is minimized or
  // another window covers its point (so it is never drawn over another program).
  function followCursor(s, w) {
    const c = deps.cursor;
    if (!c || !s.cursorAt || !c.visible?.()) return;
    try {
      const rect = w.windowRect?.(s.cursorAt.hwnd) || null;
      let shown = Boolean(rect) && !s.paused;
      if (shown && w.pidAt) {
        const x = rect[0] + s.cursorAt.fx * (rect[2] - rect[0]); const y = rect[1] + s.cursorAt.fy * (rect[3] - rect[1]);
        shown = [s.target?.pid, s.target?.hpid].filter(Boolean).includes(w.pidAt(x, y));
      }
      c.follow(rect, shown);
    } catch { /* a failed check never stops the run */ }
  }

  // The card's live picture (live.js): the helper makes the frames; this only supplies the checks and shows what comes back.
  function startLive(s) {
    const L = deps.live;
    const winNow = () => ({ ...(s.win || s.target || {}), title: s.approvedTitle ?? s.target?.title ?? '' });
    s.live = liveLib.createLive({
      now, setTimeout: L.setTimeout, clearTimeout: L.clearTimeout, visible: () => L.visible?.() !== false, light: () => Boolean(L.light?.()), dpr: () => L.dpr?.() || 1,
      canRun: () => session === s && !s.stopped && !s.paused && !s.busy && now() >= s.busyUntil && Boolean(s.target && s.card),
      target: () => (s.target ? targetOf(s.target) : null),
      allowed: () => { if (!s.target) return false; const d = policy.decide(winNow(), policyOpts({ once: s.once })); return d.status === 'allow'; },
      judge: (title) => policy.decide({ ...winNow(), title }, policyOpts({ once: s.once })).status === 'allow',
      approved: () => s.approvedTitle ?? null,
      approve: (title) => { s.approvedTitle = title; if (s.target) s.target.title = title; },
      frame: (args) => getClient().call('frame', args, { timeoutMs: 4000 }),
      onFrame: (image, info) => { if (session !== s || s.stopped || !s.card) return; s.card.thumb = `data:image/jpeg;base64,${image}`; s.thumbSig = ''; cardEvent(s, s.paused ? 'paused' : 'working', { frame: true }); deps.hooks?.onFrame?.(info); }, // (frame: only the picture changed; the run's other bookkeeping and the card's text are left alone)
      onEnd: (reason) => { if (session !== s || reason === 'failed') return; endSession(s, 'stopped', reason === 'gone' ? {} : { blocked: true }); },
    });
    s.live.start();
  }

  // The card's picture, one shot (the first one, and the one when live is off): asked of the helper (async: the main process only handles the small answer), skipped while a call is running.
  async function thumb(s) {
    if (session !== s || s.stopped || s.thumbBusy || s.busy || !s.target || !s.card) return;
    if (s.live?.active()) return; // (the live picture keeps it fresh; this one stays for when live is off or gave up)
    if (s.card.thumb && deps.live?.visible?.() === false) return; // the card is off screen: no capture
    s.thumbBusy = true;
    try {
      const fresh = (await apps(true)).find((w) => w.hwnd === s.target.hwnd);
      const dec = fresh ? policy.decide(fresh, policyOpts({ once: s.once })) : null;
      if (session !== s) return;
      if (!fresh || fresh.pid !== s.target.pid || (fresh.start || 0) !== (s.target.start || 0) || !dec || dec.status === 'blocked' || dec.status === 'off') { endSession(s, 'stopped', { blocked: true }); return; } // it changed into something else (or something blocked): no more pictures
      s.target.title = fresh.title;
      const r = await getClient().call('shot', { ...targetOf(fresh), w: 420, q: 55 }, { timeoutMs: 6000 });
      if (session !== s || !r.image) return;
      const sig = require('crypto').createHash('md5').update(r.image).digest('hex');
      if (sig === s.thumbSig) return;
      s.thumbSig = sig;
      s.card.thumb = `data:image/jpeg;base64,${r.image}`;
      cardEvent(s, s.paused ? 'paused' : 'working');
    } catch { /* no picture this time */ } finally { s.thumbBusy = false; }
  }

  // Before a call that acts: if the person took over, wait for Resume (banner or card) or Stop.
  // A command-line engine gives up on a tool call after its own time limit (Codex 10 minutes, others sooner), so the wait is reported like an
  // unanswered approval card (ai/approval-wait.js): before that limit the engine is told to call again, the same call is kept, and Resume still
  // has a call to carry on.
  const pausedText = (name, tool) => `Paused: the user took over ${name}, so this call is waiting for them to press Resume (on the bar at the top of the screen, or on the card in the chat). It has not failed and nothing is lost. Call ${tool} again now with the same input to keep waiting; a second copy is never made. Do not end your reply while waiting, because that takes Resume away.`;
  // -> true when the call had to wait. `key`: the run's signal (null when it has none); leaving it out is a mistake, since no Stop could then end the wait.
  async function gate(s, key, { acting = false, holds = false } = {}) { // holds: counts as the run's waiting action, never refused
    if (key === undefined) throw new Error('desktop gate: pass the call\'s signal (null when it has none).');
    if (s.stopped || key?.aborted) throw new Error('Stopped by the user.');
    if (!s.paused) return false;
    if (acting && s.resume.some((w) => w.key === key && w.acting)) throw new Error('Not run: another desktop action in this reply is waiting for the user to press Resume (they took over the app). If you made that call, call desktop again with its same input to keep waiting; if you did not, wait until it has answered before acting on an app.');
    const name = s.target?.name || 'the app';
    const closed = approvalWait.opened(`You took over ${name}. Resume?`, { message: (tool) => pausedText(name, tool) });
    let ok;
    try {
      ok = await new Promise((resolve) => {
        let t = null;
        const w = { key, acting: acting || holds, done: (v) => { clearTimeout(t); const i = s.resume.indexOf(w); if (i >= 0) s.resume.splice(i, 1); resolve(v); } };
        s.resume.push(w);
        t = setTimeout(() => w.done(false), PAUSE_WAIT_MS);
        t.unref?.();
      });
    } finally { closed(); }
    if (s.stopped || key?.aborted) throw new Error('Stopped by the user.');
    if (!ok) throw new Error('The user took over the app and did not let the AI carry on. Ask them what they want next.');
    return true;
  }

  // One helper action of the run `ctx` belongs to. `stale`: it names items, keys or pixels from an earlier look at the window.
  async function act(s, ctx, fn, { stale = false } = {}) {
    if (!ctx) throw new Error('desktop act: pass the call\'s context.');
    const key = ctx.signal || null; // (the call's own run: the session's may be another chat's by now)
    const still = () => {
      if (s.stopped || stoppedRun(ctx)) throw new Error('Stopped by the user.');
      if (session !== s) throw new Error('The use of the app ended before this could run. Read the app again.');
    };
    const wanted = () => { still(); ctx.still?.(); }; // [desktop steps] ctx.still: a step list's own reasons not to go on (taken over, read again)
    wanted();
    const waited = await gate(s, key, { acting: stale });
    still();
    // (The person had the app meanwhile: what the call was aimed at may have moved.)
    if (waited && stale) throw new Error('The user took over the app while this was waiting and has now pressed Resume. Nothing was done. Read the app again, then carry on with the task.');
    ctx.still?.();
    const flight = { key };
    let counted = true; s.flying.add(flight); s.calls++; s.busy = true; // (busy while any call runs: two chats' calls can overlap, and the first to finish must not expose the other's own keys as the person's)
    try { return await fn(); } catch (err) {
      if ((err?.fromHelper || err?.timeout) && !/password/i.test(err.message)) err.message = withNote(err.message, s.target);
      if (err?.aborted && (s.stopped || key?.aborted)) throw new Error('Stopped by the user.');
      if (err?.aborted && !s.paused) throw new Error('This was cut off because another reply using apps was stopped. It may have partly happened: read the app again, then carry on.');
      if (err?.aborted) {
        // The person took over mid-call. The call waits here for Resume (banner or card) or Stop, so the run is still there to carry on:
        // returning at once ended the AI's turn with "you took over", and a later Resume had nothing left to resume.
        counted = false; s.flying.delete(flight); s.busy = --s.calls > 0;
        await gate(s, key, { holds: Boolean(ctx.still) && stale }); // (a list cut off mid-step is its run's one waiting action)
        throw new Error('The user took over the app while this was running, so it was cut off, and has now pressed Resume. It may have partly happened: read the app again, then carry on with the task.');
      }
      throw err;
    } finally { s.flying.delete(flight); if (counted) s.calls--; s.busy = s.calls > 0; s.busyUntil = now() + 250; s.lastCall = now(); if (session === s) { if (s.live?.active()) s.live.kick(); else if (!s.card?.thumb) setImmediate(() => thumb(s)); } }
  }

  // ---- the actions
  async function listApps(ctx) {
    if (!S.master()) await offerSwitch(ctx);
    const all = await apps(true);
    const opts = policyOpts(ctx);
    let hidden = 0;
    const rows = [];
    for (const w of all) {
      const d = policy.decide(w, opts);
      if (d.status === 'blocked') { hidden++; continue; }
      if (d.status === 'allow') noteRead(ctx, w); // (its title is app text now in the chat)
      const state = d.status === 'allow' ? '' : ' (asks you first; the title is shown once allowed)';
      rows.push(`${w.id}  ${w.name}${d.status === 'allow' ? ` - "${treeLib.clip(w.title, 100)}"` : ''}${w.minimized ? ' [minimized]' : ''}${w.rights === 'admin' ? ' [runs as administrator: Windows blocks input to it]' : w.rights === 'higher' ? ' [runs at a higher level: Windows blocks input to it]' : ''}${state}`);
    }
    return unwrap(`Open apps (pass the id or the name to the other actions):\n${rows.join('\n') || '(none)'}${hidden ? `\n(${hidden} other window${hidden === 1 ? ' is' : 's are'} never available to the AI: security prompts, password managers, banking, terminals, Lumen itself.)` : ''}`, 'open apps');
  }

  async function focusApp(args, ctx) {
    const win = await windowFor(args);
    await authorize(win, ctx);
    noteRead(ctx, win);
    const s = await useWindow(win, ctx, policy.stepLabel('focus_app', { name: win.name }));
    const r = await act(s, ctx, () => getClient().call('focus', { ...targetOf(win), raise: true }));
    list.at = 0;
    return unwrap(`Switched to ${win.name} ("${treeLib.clip(win.title, 100)}")${r.foreground ? '' : '. It could not take the keyboard (another window kept it): reading and clicking still work, typing keys may not.'}`, win.name);
  }

  let reads = 0; // [desktop steps] a new read gives the ids new meanings: an action approved against an older one does not go on
  async function readApp(args, ctx) {
    const win = await windowFor(args);
    await authorize(win, ctx);
    noteRead(ctx, win);
    const s = await useWindow(win, ctx, policy.stepLabel('read_app', {}, win.name));
    let no = 0;
    const r = await act(s, ctx, () => {
      // (the helper numbers the items anew as soon as it has the request: what was read before is void from here, not from the answer)
      no = s.readNo = ++reads;
      s.readHwnd = 0; s.ids = new Set(); s.labels = new Map();
      return getClient().call('tree', { ...targetOf(win), max: 700 }, { timeoutMs: 20000 });
    });
    if (s.readNo !== no) throw new Error('The app was read again while this read was running, so its ids are already out of date. Read the app again (read_app).');
    s.readHwnd = win.hwnd;
    s.ids = new Set(treeLib.prune(r.tree).ids);
    s.labels = labelsOf(r.tree); // [desktop steps] what each id was when it was read: named on the card, re-checked before a step acts on it
    const text = treeLib.render({ title: win.title, proc: win.proc, name: win.name }, r.tree);
    return unwrap(`${text}${r.truncated ? '\n(The window is large: only the first part was read.)' : ''}${siblingNote(win, ctx)}\nUse an id such as e3 with click or type.`, win.name);
  }

  function labelsOf(node, into = new Map()) {
    if (!node || typeof node !== 'object' || node.pw) return into;
    if (node.i) into.set(node.i, { t: treeLib.kindOf(node.t), n: String(node.n ?? '') });
    for (const child of Array.isArray(node.c) ? node.c : []) labelsOf(child, into);
    return into;
  }

  // [dialogs] A box the program opened (a "check it out? Yes / No / Cancel", a save prompt) is a window of its own: reading the main window never
  // shows it, and the program waits for its answer. The program's other open windows are named so the AI reads that one (by its id) and answers it.
  function siblingNote(win, ctx) {
    const others = (list.apps || []).filter((w) => w.hwnd !== win.hwnd && w.app === win.app && !w.minimized && policy.decide(w, policyOpts(ctx)).status === 'allow').slice(0, 5);
    if (!others.length) return '';
    for (const w of others) noteRead(ctx, w); // (their titles are app text now in the chat)
    return `\nOther open windows of this program: ${others.map((w) => `${w.id} "${treeLib.clip(w.title, 80)}"`).join(', ')}. A dialog waiting for an answer (Yes / No / Cancel, OK) is one of these and the main window may not respond until it is answered: read_app it by its id, then click the button.`;
  }

  async function elementCall(action, args, ctx, cmd, extra) {
    const el = String(args.element ?? args.id ?? '').trim();
    if (!/^e\d+$/.test(el)) throw new Error('Pass element: an id like e3 from read_app.');
    const target = ctx.pinned || session?.target;
    if (!target || session?.readHwnd !== target.hwnd) throw new Error('Read the app first (read_app): ids come from the latest read.');
    const readNo = session.readNo;
    const expect = ctx.expect || session.labels?.get(el) || null; // what the item was: the helper refuses another one under the same id
    const win = await windowFor({ id: idOf(target) }, ctx);
    if (win.app !== target.app) throw new Error('That window now belongs to a different program. Call list_apps and read the app again.');
    refuseAdmin(win, ctx);
    await authorize(win, ctx, { acting: true, what: `${action} ${el}` });
    const s = await useWindow(win, ctx, policy.stepLabel(action, { element: el }, win.name));
    const unchanged = () => { if (s.readNo !== readNo) throw new Error(`The app was read again while this was waiting, so ${el} may be a different item now. Nothing was done. Read the app again (read_app).`); };
    unchanged();
    keysForward(); // (only a path that sends keys brings the app forward: a UI Automation click leaves the foreground alone)
    const r = await act(s, ctx, () => { unchanged(); return getClient().call(cmd, { ...targetOf(win), el, ...extra, ...(expect ? { expect } : {}), raise: true }, { timeoutMs: 20000 }); }, { stale: true });
    if (ctx.out) Object.assign(ctx.out, { sent: r.method, pending: Boolean(r.note), busy: Boolean(r.busy) });
    pointAt(s, r, { kind: action === 'click' ? 'click' : 'point' }); // (where the item is, as the helper measured it: UI Automation never moves the pointer)
    return r;
  }

  // Keys go to the window in front. The helper is a background process Windows does not let take the foreground, so typing into an app while
  // Lumen or another window was in front stopped at the first key ("the keyboard focus left the app"): Lumen lets the helper hand the foreground
  // on (AllowSetForegroundWindow), and the helper brings the app forward once before the first key (raise: uia-helper.ps1 Bring-Forward). Its
  // guard still stops if the user takes the foreground while it types.
  function keysForward() { try { getApi()?.allowForeground?.(); } catch { /* the helper still tries */ } }

  async function click(args, ctx) {
    const r = await elementCall('click', args, ctx, 'invoke', {});
    return `Clicked ${args.element} (${r.method})${r.note ? `. ${r.note}` : ''}. Read the app again to see the result.`;
  }

  async function type(args, ctx) {
    const text = String(args.text ?? '');
    if (text.length > MAX_TYPE) throw new Error(`Too much text for one call (limit ${MAX_TYPE} characters). Type it in parts.`);
    const r = await elementCall('type', args, ctx, 'settext', { text, append: args.append === true, submit: args.submit === true });
    const chars = `${text.length} character${text.length === 1 ? '' : 's'}`;
    if (r.typed !== undefined || r.enter === false) return cutShort(ctx, cutText(r, text.length, args.element));
    if (r.method === 'post') return `Sent ${chars} to ${args.element} in the background as window messages${args.submit ? ', then Enter' : ''}; the app does not confirm them. Read the app again to check.`;
    return `Typed ${chars} into ${args.element} (${r.method === 'value' ? 'set the field' : 'keyboard'}).${args.submit ? ' Pressed Enter.' : ''}`;
  }

  async function pressKeys(args, ctx) {
    let parsed;
    try { parsed = backend.parseKeys(args.keys); } catch (err) { throw new Error(err.message); }
    const win = await windowFor(args.name || args.id ? args : {}, ctx);
    refuseAdmin(win, ctx);
    await authorize(win, ctx, { acting: true, what: `press ${parsed.shown}` });
    const s = await useWindow(win, ctx, policy.stepLabel('press_keys', { keys: parsed.shown }, win.name));
    keysForward();
    const r = await act(s, ctx, () => getClient().call('keys', { ...targetOf(win), chords: parsed.chords, specs: parsed.specs, raise: true }, { timeoutMs: 15000 }), { stale: true });
    if (ctx.out) Object.assign(ctx.out, { sent: r?.method, busy: Boolean(r?.busy) });
    if (r?.unsent > 0) return cutShort(ctx, `Sent ${r.sent} of ${r.sent + r.unsent} key presses of ${parsed.shown} to ${win.name} before the control they went to closed; the rest were not sent. Read the app again.`);
    if (r?.method !== 'post') return `Pressed ${parsed.shown} in ${win.name}.`;
    return withNote(`Sent ${parsed.shown} to ${win.name} in the background as window messages; the app does not confirm that it acted. If nothing changed, focus_app then press again.${r.closed ? CLOSED_TEXT : r.busy ? busyText(win.name) : ''}`, win);
  }

  async function screenshot(args, ctx) {
    const win = await windowFor(args);
    await authorize(win, ctx);
    noteRead(ctx, win);
    const s = await useWindow(win, ctx, policy.stepLabel('screenshot_app', {}, win.name));
    const r = await act(s, ctx, () => getClient().call('shot', { ...targetOf(win), w: SHOT_W, q: 70 }, { timeoutMs: 20000 }));
    if (!r.image) throw new Error(`${win.name} could not be captured (it may be minimized). Use focus_app first.`);
    const sized = r.w > 0 && r.h > 0 && r.rw > 0 && r.rh > 0;
    // what click_at / drag / scroll map their x, y through: the picture shows uw x uh screen pixels from (ox, oy) of the window (more than the window when a menu reaches past it)
    s.shot = sized ? { hwnd: win.hwnd, pid: win.pid, w: r.w, h: r.h, rw: r.rw, rh: r.rh, ox: r.ox || 0, oy: r.oy || 0, uw: r.uw || r.rw, uh: r.uh || r.rh, pops: r.pops || [], popIds: r.popIds || [] } : null;
    const menus = r.pops?.length ? ', with its open menu or pop-up' : '';
    return [
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: r.image } },
      { type: 'text', text: unwrap(`Picture of ${win.name} ("${treeLib.clip(win.title, 80)}")${menus}${r.unsure ? '. A see-through pop-up over the window could not be checked (another window is in front of it, or the program is not answering): what is black in it is drawn half see-through, so it may be solid. focus_app, then screenshot_app, for a true picture' : ''}${sized && pointerOk() ? `, ${r.w}x${r.h} px. click_at, drag and scroll take x, y in this picture's pixels` : ''}. Use read_app for text and ids.`, win.name) },
    ];
  }

  // ---- by pixel: click_at, drag, scroll (Windows). For what UI Automation cannot name: a CAD canvas (SolidWorks), a game, a custom control.
  // The x, y are pixels of the latest screenshot_app picture of this window; the helper maps them onto the window as it is now, refuses if
  // it changed size, and sends nothing unless the window at every point belongs to the approved program (never another app or Lumen's banner).
  const pointerOk = () => platform === 'win32';
  const num = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  function pointerRequest(action, args, shot) {
    const pt = (x, y, what) => {
      const px = num(x); const py = num(y);
      if (!Number.isFinite(px) || !Number.isFinite(py)) throw new Error(`Pass ${what} as numbers (pixels in the screenshot).`);
      if (px < 0 || py < 0 || px >= shot.w || py >= shot.h) throw new Error(`${what} (${px}, ${py}) is outside the screenshot (${shot.w}x${shot.h}).`);
      return [Math.round(px), Math.round(py)];
    };
    const points = [pt(args.x, args.y, 'x, y')];
    const req = { op: action === 'click_at' ? 'click' : action, button: ['left', 'right', 'middle'].includes(args.button) ? args.button : 'left' };
    let what;
    if (action === 'click_at') { req.double = args.double === true; what = `${req.double ? 'double-' : ''}${req.button === 'left' ? '' : `${req.button}-`}click at ${points[0].join(', ')}`; }
    else if (action === 'drag') { points.push(pt(args.to_x, args.to_y, 'to_x, to_y')); what = `drag from ${points[0].join(', ')} to ${points[1].join(', ')}`; }
    else {
      const dy = Math.trunc(num(args.dy ?? 0)); const dx = Math.trunc(num(args.dx ?? 0));
      if (!Number.isFinite(dy) || !Number.isFinite(dx) || (!dy && !dx) || Math.abs(dy) > MAX_WHEEL || Math.abs(dx) > MAX_WHEEL) throw new Error(`Pass dy (wheel notches, positive scrolls down) or dx (positive scrolls right), at most ${MAX_WHEEL}.`);
      Object.assign(req, { dy, dx }); what = `scroll at ${points[0].join(', ')}`;
    }
    return { points, req, what };
  }
  async function pointer(action, args, ctx) {
    if (!pointerOk()) throw new Error(`${action} works on Windows only for now. Use read_app and click with an item id.`);
    const target = ctx.pinned || session?.target;
    if (!session?.shot || !target || session.shot.hwnd !== target.hwnd) throw new Error(`Take a screenshot_app of the app first: ${action} takes x, y in that picture's pixels.`);
    const shot = session.shot;
    const win = await windowFor({ id: idOf(target) }, ctx);
    if (win.pid !== shot.pid || win.app !== target.app) throw new Error('That window now belongs to a different program. Call list_apps and take a new screenshot.');
    const { points, req, what } = pointerRequest(action, args, shot);
    refuseAdmin(win, ctx);
    await authorize(win, ctx, { acting: true, what });
    const label = policy.stepLabel(action, { x: points[0][0], y: points[0][1] }, win.name);
    const s = await useWindow(win, ctx, label);
    const frac = (p) => ({ fx: (shot.ox + ((p[0] + 0.5) * shot.uw) / shot.w) / shot.rw, fy: (shot.oy + ((p[1] + 0.5) * shot.uh) / shot.h) / shot.rh }); // (the helper maps a pixel onto the window through its middle the same way)
    pointAt(s, frac(points[0])); // the AI's cursor goes to the spot first; the ring shows when it presses
    // UI Automation first, then window messages; the system pointer only when the app takes neither (or real_mouse: the AI saw it ignore them).
    const routes = args.real_mouse === true ? ['real'] : ROUTES.filter((v) => v !== 'real'); // the real pointer only when the AI asks for it: never taken by itself
    const skipped = [];
    let done = null;
    let restored = null;
    const call = { ...targetOf(win), ...req, points, pw: shot.w, ph: shot.h, rw: shot.rw, rh: shot.rh, ox: shot.ox, oy: shot.oy, uw: shot.uw, uh: shot.uh, pops: shot.pops, popIds: shot.popIds };
    try {
      await act(s, ctx, async () => {
        for (const via of routes) {
          ctx.still?.();
          if (via !== 'real') {
            const r = await getClient().call('mouse', { ...call, via }, { timeoutMs: 15000 });
            if (r?.skip) { skipped.push(`${via}: ${r.skip}`); continue; }
            done = { ...r, via };
            return;
          }
          const w = getApi();
          let home;
          try { home = w?.cursor?.() || null; } catch { home = null; } // where the person left the pointer
          try { w?.allowForeground?.(); } catch { /* the helper raises the app itself if it can */ }
          s.pointing = true; // (from here the AI presses the real buttons: the poll does not take that for the person)
          try {
            const r = await getClient().call('mouse', { ...call, via }, { timeoutMs: 15000 });
            done = { ...r, via };
          } finally { restored = putBack(w, home, endAt(w, win.hwnd, frac(points[points.length - 1])) || done?.at?.[done.at.length - 1]); }
          return;
        }
      }, { stale: true });
    } finally { if (s.pointing) setTimeout(() => { if (!s.busy) s.pointing = false; }, 300).unref?.(); } // (the button bits the AI set are cleared by the polls meanwhile)
    if (!done) throw new Error(withNote(`${what} could not be done without taking your mouse (${skipped.join('; ') || 'no way fit'}). Nothing was clicked. Try a read_app item id with click, or pass real_mouse: true to use the real pointer (it waits until you stop using the mouse, then puts it back).`, win));
    list.at = 0;
    const via = done?.via || 'real';
    if (ctx.out) Object.assign(ctx.out, { sent: via, pending: Boolean(done.note), busy: Boolean(done.busy) });
    const last = points[points.length - 1];
    pointAt(s, frac(last), { from: action === 'drag' ? frac(points[0]) : null, kind: action === 'click_at' ? (req.double ? 'double' : 'click') : action });
    if (session === s && s.card) { s.label = `${policy.withWindow(label, win)} · ${ROUTE_STEP[via]}`; cardEvent(s, s.paused ? 'paused' : 'working'); } // the card's step line says which way it went
    const back = via !== 'real' ? '' : restored === true ? ' Your pointer was put back where it was.' : restored === false ? ' The pointer was left where you moved it.' : '';
    const tried = skipped.length && via === 'real' && args.real_mouse !== true ? ` (${skipped.join('; ')})` : '';
    // Window messages are only handed to the app's queue: nothing says it acted, and many custom-drawn views never do.
    const said = via === 'post' ? `Sent: ${what} to ${win.name}, ${ROUTE_WORDS[via]}. The app does not confirm that it acted on them.` : `Did: ${what} in ${win.name}, ${ROUTE_WORDS[via]}${tried}.`;
    const retry = via !== 'real' && !done.closed ? ' If nothing changed, the app may ignore that way: pass real_mouse: true to use the real pointer.' : '';
    const text = `${said}${back}${retry}${done.closed ? CLOSED_TEXT : `${done.busy ? busyText(win.name) : ''} Take a screenshot_app to see the result (the same picture size keeps the coordinates).`}`;
    return via === 'post' ? withNote(text, win) : text;
  }

  // Where the AI left the pointer, in the same pixels as winapi's cursor() (the window's rectangle as Lumen sees it, and the point's fractions):
  // the helper's own pixels can differ from Lumen's when the two processes see the display scale differently.
  function endAt(w, hwnd, f) {
    let r;
    try { r = w?.windowRect?.(hwnd) || null; } catch { r = null; }
    return r ? [r[0] + f.fx * (r[2] - r[0]), r[1] + f.fy * (r[3] - r[1])] : null;
  }

  // After a real-mouse fallback: the pointer goes back where the person left it, unless they moved it meanwhile (it is no longer where the
  // AI left it). -> true (put back), false (left: the person moved it), null (nothing to do or no way to tell).
  function putBack(w, home, end) {
    if (!home || !w?.setCursor) return null;
    let pos;
    try { pos = w.cursor?.() || null; } catch { pos = null; }
    const at = Array.isArray(end) && end.length === 2 ? end : null;
    if (pos && at && (Math.abs(pos.x - at[0]) > HOME_PX || Math.abs(pos.y - at[1]) > HOME_PX)) return false;
    try { return w.setCursor(home.x, home.y) ? true : null; } catch { return null; }
  }

  // type with no element: into whatever has the keyboard focus in the app (a field click_at put the caret in). Guarded like every key (helper).
  async function typeFocused(args, ctx) {
    const text = String(args.text ?? '');
    if (!text) throw new Error('Pass text to type.');
    if (text.length > 500) throw new Error('Typing without an item id is limited to 500 characters a call. Type it in parts.');
    const win = await windowFor(args.name || args.id ? args : {}, ctx);
    refuseAdmin(win, ctx);
    await authorize(win, ctx, { acting: true, what: `type ${text.length} character${text.length === 1 ? '' : 's'}` });
    const s = await useWindow(win, ctx, policy.stepLabel('type', {}, win.name));
    keysForward();
    const r = await act(s, ctx, () => getClient().call('typefocus', { ...targetOf(win), text, submit: args.submit === true, raise: true }, { timeoutMs: 20000 }), { stale: true });
    if (ctx.out) Object.assign(ctx.out, { sent: r?.method, busy: Boolean(r?.busy) });
    const chars = `${text.length} character${text.length === 1 ? '' : 's'}`;
    if (r?.typed !== undefined || r?.enter === false) return cutShort(ctx, cutText(r, text.length, win.name));
    if (r?.method !== 'post') return `Typed ${chars} where the keyboard focus is in ${win.name}.${args.submit ? ' Pressed Enter.' : ''}`;
    return `Sent ${chars} to where the keyboard focus is in ${win.name}, as window messages${args.submit ? ', then Enter' : ''}; the app does not confirm them.${r.closed ? CLOSED_TEXT : r.busy ? busyText(win.name) : ' Take a screenshot_app to check.'}`;
  }

  async function openApp(args, ctx) {
    // path: open that existing document in the app that owns it (open-file.js decides what may be opened); the name may then be left out
    const opening = args.path != null && String(args.path).trim() ? (deps.checkOpenFile || openFile.checkOpenFile)(args.path, { name: args.name, profile: deps.profile || '' }) : null;
    const name = String(args.name ?? '').trim().slice(0, 80) || opening?.label || '';
    if (!name) throw new Error('Say which app to open (name), or the path of a file to open.');
    if (!S.master()) await offerSwitch(ctx);
    const r = await getClient().call('resolve', { name });
    const found = (r.found || []).slice().sort((a, b) => Number(b.exact) - Number(a.exact) || a.name.length - b.name.length)[0];
    if (!found) throw new Error(backend.notFound(name));
    const target = policy.exeKey(found.exe);
    if (!backend.launchable(target)) throw new Error(backend.notLaunchable(found.name));
    const probe = { proc: policy.baseOf(target), title: found.name, exe: found.exe, description: found.name, bundle: found.bundle || '' }; // (macOS: the bundle id from its Info.plist, so a renamed blocked app is still blocked)
    const before = new Set((await apps(true)).map((w) => w.hwnd));
    await authorize(probe, ctx, { acting: true, what: opening ? `open ${found.name} with the file ${require('path').basename(opening.file)}` : `open ${found.name}`, file: opening ? opening.file : '' }); // blocked programs are refused before anything starts; the rest ask
    // Taken over: nothing is started until Resume, and nothing at all after Stop. (The run joins the session for its Stop to end the wait.)
    if (session && !session.stopped && session.paused) { const s = session; join(s, ctx); await gate(s, ctx.signal || null, { acting: true }); }
    if (stoppedRun(ctx)) throw new Error('Stopped by the user.');
    await getClient().call('launch', { key: found.key, ...(opening ? { file: opening.file } : {}) }, { timeoutMs: 15000 });
    const stamp = now();
    const waitMs = deps.openWaitMs ?? 9000;
    while (now() - stamp < waitMs) {
      await sleep(Math.min(400, Math.max(10, waitMs / 4)));
      list.at = 0;
      // The window that actually appeared, by its program's path (never by a title or a name the AI chose): it is approved on its own merits.
      const w = (await apps(true)).find((x) => !before.has(x.hwnd) && policy.appKey(x) === target);
      if (w) {
        if (policy.appKey(w) !== policy.appKey(probe)) await authorize(w, ctx, { acting: true, what: `use ${w.name}` });
        else if (policy.decide(w, policyOpts(ctx)).status === 'blocked') throw new Error(`${w.name}: ${policy.decide(w, policyOpts(ctx)).reason}`);
        noteRead(ctx, w);
        const s = await useWindow(w, ctx, policy.stepLabel('open_app', { name: w.name }));
        s.lastCall = now();
        return unwrap(`Opened ${w.name} (id ${w.id}, "${treeLib.clip(w.title, 100)}"). Use read_app to see it.`, w.name);
      }
    }
    return unwrap(`Started ${found.name}, but no window of that program appeared yet. Call list_apps in a moment.`, found.name);
  }

  // [desktop steps] a list of the actions above on one window (steps.js)
  // [desktop steps] a step list is one action of its run: it waits like one while the person has the app, and the bar's Stop counts it as acting.
  async function waitResume(ctx) {
    const s = session;
    if (!s || s.stopped || !s.paused) return false;
    join(s, ctx); // (so that this run's Stop ends the wait)
    await gate(s, ctx.signal || null, { acting: true });
    return true; // (waited: the list reports that it stopped, and nothing of it is sent)
  }
  function holdList(s, ctx) {
    const flight = { key: ctx.signal || null };
    s.lists.add(flight);
    return () => s.lists.delete(flight);
  }

  const runSteps = createSteps({
    platform, client: getClient, apps, windowFor, refuseAdmin, policyOpts, offerSwitch, readElsewhere, authorize, ask, useWindow, gate, stats, stoppedRun, waitResume, holdList,
    click, type, typeFocused, pressKeys, pointer, pointerRequest, num, readApp, screenshot, targetOf, sourceKey,
    session: () => session, parseKeys: (k) => backend.parseKeys(k), budgetMs: deps.stepsBudgetMs, settleCapMs: deps.settleCapMs,
  });

  // The tool. input: { action, args }. ctx: { ask({ title, detail, args, noAlways, allowLabel }) -> true | 'always' | false, emit, signal, once: Set }
  async function run(input, ctx) {
    if (!backend) throw new Error(policy.NOT_SUPPORTED);
    stats.calls++;
    if (stoppedRun(ctx)) throw new Error('Stopped by the user.');
    const action = String(input?.action ?? '');
    const args = input?.args && typeof input.args === 'object' && !Array.isArray(input.args) ? input.args : {};
    try {
      switch (action) {
        case 'list_apps': return await listApps(ctx);
        case 'focus_app': return await focusApp(args, ctx);
        case 'read_app': return await readApp(args, ctx);
        case 'click': return await click(args, ctx);
        case 'type': return await (args.element == null && args.text != null && pointerOk() ? typeFocused(args, ctx) : type(args, ctx));
        case 'press_keys': return await pressKeys(args, ctx);
        case 'screenshot_app': return await screenshot(args, ctx);
        case 'open_app': return await openApp(args, ctx);
        case 'click_at': case 'drag': case 'scroll': return await pointer(action, args, ctx);
        case 'steps': return await runSteps(args, ctx);
        default: throw new Error(`Unknown action "${action}". Use list_apps, focus_app, read_app, click, type, press_keys, screenshot_app, open_app, click_at, drag, scroll or steps.`);
      }
    } catch (err) {
      if (err?.permission && err.settingsUrl) await offerPermission(err, ctx);
      throw err;
    }
  }

  // macOS: a permission Lumen does not have yet (Accessibility, Screen Recording, Automation). Lumen never grants it: a card says what is
  // missing, with a button that opens that System Settings pane. Once per run; the AI is told the same in the error.
  async function offerPermission(err, ctx) {
    const key = ctx?.signal || ctx;
    if (!key || permissionShown.has(key) || !ctx?.ask) return;
    permissionShown.add(key);
    const pane = { accessibility: 'Accessibility', screen: 'Screen & System Audio Recording', automation: 'Automation' }[err.permission] || 'Privacy & Security';
    let open;
    try {
      open = await ask(ctx, {
        title: `Lumen needs the macOS ${pane} permission`,
        detail: `${err.permission === 'screen' ? 'To take a picture of another app\'s window' : 'To read and operate other apps'}, macOS has to allow Lumen in System Settings > Privacy & Security > ${pane}. Lumen cannot turn this on itself. Turn on Lumen there${err.permission === 'screen' ? ', then quit and reopen Lumen' : ''}, and ask again.`,
        args: `System Settings > Privacy & Security > ${pane}`,
        noAlways: true, allowLabel: 'Open System Settings',
      });
    } catch { open = false; }
    if (open) { try { await deps.openSettings?.(err.settingsUrl); } catch { /* the user can open it by hand */ } }
  }

  // The run ended (agent.js): the banner goes and the card says Completed.
  function finishRun(signal) { if (signal) halted.add(signal); if (!session) return; if (signal) leave(session, signal, 'completed'); else endSession(session, 'completed'); } // (an ended run is not given the app again)

  // The card's "Open": bring that window forward (only one the AI used in this session of Lumen). -> { ok } or { ok: false, message }.
  // The helper is a background process, which Windows does not let take the foreground: Lumen, which has it at the click, lets it, and raises
  // the window itself when the helper could not.
  async function openCard(id) {
    const c = cards.get(String(id));
    if (!c) return { ok: false, message: 'This card is from an earlier session of Lumen, so its window is not known any more. Open the program from the taskbar.' };
    const w = getApi();
    try { w?.allowForeground?.(); } catch { /* raised below */ }
    let r;
    try { r = await getClient().call('focus', { hwnd: c.hwnd, raise: true }); } catch (err) { r = { error: err?.message || String(err) }; }
    if (r?.foreground) return { ok: true };
    let raised;
    try { raised = Boolean(w?.raise?.(c.hwnd)); } catch { raised = false; }
    if (raised) return { ok: true };
    return { ok: false, message: r?.error ? `${c.name || 'That program'} could not be brought forward: ${String(r.error).slice(0, 160)}` : `${c.name || 'That program'}'s window could not be brought forward. It may have been closed.` };
  }

  return {
    run, stop, resume, finishRun, openCard, apps, cardsOf, stopCard,
    paused: () => Boolean(session?.paused),
    active: () => Boolean(session),
    session: () => (session ? { app: session.target?.name || '', paused: session.paused, card: session.card?.id || null } : null),
    stats: () => ({ ...stats, helperMs: client?.startMs?.() || 0 }),
    client: getClient,
    destroy() { if (session) endSession(session, 'stopped'); try { client?.destroy?.(); } catch { /* gone */ } try { deps.banner?.destroy?.(); } catch { /* gone */ } try { deps.cursor?.destroy?.(); } catch { /* gone */ } },
    // tests
    _poll: () => session && poll(session),
    _authorize: authorize,
    _useWindow: useWindow,
    _idle: () => session && idleEnd(session),
    _gate: (...args) => gate(session, ...args),
    _thumb: () => (session ? thumb(session) : null),
    liveStats: () => session?.live?.stats() || null,
    _live: () => session?.live || null, // (tests)
  };
}

module.exports = { createDesktop, THUMB_MS, POLL_MS, ESC_HOLD_MS };
