// [auto-saved skills] After a task works on a site, Lumen keeps it by itself as a skill, and, once it has worked on separate days, as a routine
// that is switched off. Each belongs to the site(s) it worked on and is offered there only. docs/skills.md, docs/routines.md.
//
// A skill's text IS instructions, and the AI that did the task has read pages. So nothing here takes text from the reply, a tool, a page or an
// attachment. A skill holds (a) the words the user typed (main.js says which message that is; the composer vouches it was typed, not pasted:
// renderer/chat-drafts.js createOwnWords) and (b) addresses and counts from Lumen's own record of the run (features/site-learning.js). The
// steps are kept only as hashes, to tell "the same task again"; the AI reads them from the site's playbook (site_notes), quoted as page text.
//
// One file in the profile, learned-skills.json, encrypted like site-playbooks.json (it holds words from a chat; skills.json is plain text).
// With no keychain nothing is kept. A file that can't be read is never written over. What the user edited is theirs (`own`): never updated,
// pushed out or cleared. Electron-free (test/units/learned-skills-units.js); loaded on first use, never at startup.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const L = require('./site-learning');
const { sameKeys } = require('./site-playbooks');
const { normalizeSkill, slugify, uniqueName, nameTaken, forAI, RESERVED } = require('./skills');
const { secretReason } = require('../ai/memory');

const MAX_AUTO = 40; // auto-saved skills; the least used go first
const MAX_ROUTINES = 5; // auto-saved routines the user has not made theirs
const MAX_FILE = 240; // entries read back (edited ones have no cap of their own)
const MAX_GONE = 200; // tasks the user undid or deleted
const MIN_STEPS = 4; // different steps that worked...
const MIN_ACTS = 3; // ...of which this many acted on a page
const MIN_WORDS = 8; // characters: less than this says nothing on its own
const MAX_WORDS = 500; // a longer message is refused, not cut (half a request is another request)
const ROUTINE_DAYS = 2; // separate days on which it worked
const SITES = 3;
const SHOW = 5; // skills one lookup returns
const PREVIEW = 600;
const UNDO_KEEP = 50;
const PREFIX = 'learned:';
const ID_RE = /^[a-f0-9]{8}$/;
const KEY_RE = /^[a-f0-9]{16}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TASK_RE = /^(?:[a-f0-9]{16}|none)$/; // the routine's id, or 'none': the user took it back, so it is not made again
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const copy = (e) => (e ? JSON.parse(JSON.stringify(e)) : null);
const dayOf = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);

// ---------- the user's words ----------

// The words as they may be kept, or '' (too short or long, a command, a secret). `secrets`: what the run typed into password and code fields.
function cleanWords(text, secrets = []) {
  const s = String(text ?? '').replace(/\p{C}/gu, ' ').replace(/\{\{/g, '{ {').replace(/\s+/g, ' ').trim(); // ({{…}} is a skill's variable)
  if (s.length < MIN_WORDS || s.length > MAX_WORDS || s.startsWith('/')) return '';
  if (secretReason(text) || secretReason(s)) return '';
  const said = ` ${L.words(s)} `;
  return [...secrets].some((x) => x && said.includes(` ${x} `)) ? '' : s;
}
function titleOf(words) {
  if (words.length <= 60) return words;
  const cut = words.slice(0, 59);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 30 ? cut.lastIndexOf(' ') : 59)}…`;
}
function commandOf(words) { // whole words, so a name never ends in half of one
  let name = '';
  for (const part of slugify(words.slice(0, 200)).split('-')) { const next = name ? `${name}-${part}` : part; if (next.length > 28) { name = name.replace(/(-[a-z0-9]{1,3})+$/, ''); break; } name = next; } // (cut short: not after a small word, "…-and")
  return !name || RESERVED.has(name) ? 'saved-task' : name; // (words in a script with no Latin letters)
}

// ---------- the file's entries, each field checked on the way in and out ----------

function cleanSite(s) {
  const at = L.siteKey(s?.origin);
  if (!at || at.site !== s.site || new URL(s.origin).origin !== s.origin) return null;
  return { site: at.site, origin: s.origin };
}
const num = (v) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
const keysOf = (list) => [...new Set((Array.isArray(list) ? list : []).filter((k) => KEY_RE.test(k)))].slice(0, L.STEPS_MAX * SITES);
function cleanEntry(e) {
  if (!e || !ID_RE.test(e.id)) return null;
  const sites = (Array.isArray(e.sites) ? e.sites : []).slice(0, SITES).map(cleanSite).filter(Boolean);
  const words = cleanWords(e.words);
  if (!sites.length || !words) return null;
  let own = null;
  if (e.own) { const r = normalizeSkill(e.own); if (!r.ok) return null; own = r.skill; }
  const name = normalizeSkill({ name: e.name, prompt: 'x' }).ok ? e.name : commandOf(words);
  return {
    id: e.id, name, words, sites, own, keys: keysOf(e.keys), days: (Array.isArray(e.days) ? e.days : []).filter((d) => DAY_RE.test(d)).slice(-ROUTINE_DAYS),
    worked: num(e.worked) || 1, created: num(e.created), updated: num(e.updated), routine: TASK_RE.test(e.routine) ? e.routine : null,
  };
}
function cleanGone(g) {
  const keys = keysOf(g?.keys);
  const sites = (Array.isArray(g?.sites) ? g.sites : []).filter((s) => typeof s === 'string' && s.length < 256).slice(0, SITES);
  return keys.length && sites.length ? { keys, sites, at: num(g.at), routine: g.routine === true } : null; // routine: only the routine was refused
}

// ---------- an entry as a skill (features/skills.js) ----------

const hostOf = (s) => new URL(s.origin).host;
// The text a run gets: the user's words, then Lumen's own fixed sentences with addresses. Nothing a page wrote.
function promptOf(e) {
  return `${e.words}\n\nThis worked before on ${e.sites.map(hostOf).join(' and ')} (start at ${e.sites[0].origin}/ if the tab is elsewhere). If you have the site_notes tool, call it there first: it has the steps that worked. The page may have changed, so check it as you go.`;
}
function asSkill(e, taken = []) {
  const base = e.own || { name: e.name, title: titleOf(e.words), description: '', prompt: promptOf(e), inputs: [], inputRequired: false, model: '', mode: 'agent', icon: '', autoUse: false };
  return { ...base, inputs: [...base.inputs], name: uniqueName(taken, base.name), id: `${PREFIX}${e.id}`, createdAt: e.created, source: 'learned', auto: !e.own, sites: e.sites.map((s) => s.site), worked: e.worked };
}

// routines: { add({ title, prompt, startUrl, site, time }) -> id, take(id) -> the task, or null once it is the user's, putBack(task) }
// (features/background-runner.js `learned`). Every routine it adds is switched off.
function createStore({ file, encrypt, decrypt, available = () => true, now = () => Date.now(), newId = () => crypto.randomBytes(4).toString('hex'), routines = null }) {
  let state = null; // { entries, gone }
  let readOnly = false; // the file is there but can't be read now: never written over
  const undos = new Map(); // token -> what to take back
  let undoSeq = 0;
  const EMPTY = { entries: [], gone: [] };

  function load() {
    if (state) return state;
    let raw = null;
    try { raw = fs.readFileSync(file, 'utf8'); } catch (err) {
      if (err?.code !== 'ENOENT') { readOnly = true; return EMPTY; } // locked right now: tried again next time
    }
    if (raw === null) { readOnly = false; state = { entries: [], gone: [] }; return state; }
    try {
      const data = JSON.parse(decrypt(JSON.parse(raw).enc));
      if (!Array.isArray(data.entries)) throw new Error('not a learned skills file');
      state = { entries: data.entries.slice(0, MAX_FILE).map(cleanEntry).filter(Boolean), gone: (Array.isArray(data.gone) ? data.gone : []).slice(-MAX_GONE).map(cleanGone).filter(Boolean) };
      readOnly = false;
      return state;
    } catch { readOnly = true; return EMPTY; }
  }
  // Every change goes through here: `change(next)` edits a copy, which counts only once it is on disk.
  function commit(change) {
    const next = copy(load());
    if (readOnly) throw new Error('The skills Lumen saved can\'t be read on this computer right now, so they can\'t be changed.');
    const out = change(next);
    if (same(next, state)) return out;
    if (!available()) throw new Error('Saving skills by itself needs your system\'s secure storage (the keychain), which isn\'t available.');
    next.gone = next.gone.slice(-MAX_GONE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ enc: encrypt(JSON.stringify({ version: 1, ...next })) }));
    fs.renameSync(tmp, file); // never a half-written file
    state = next;
    return out;
  }

  const shares = (sites, task) => task.sites.some((s) => sites.includes(s.site));
  const isTask = (sites, keys, task) => shares(sites, task) && sameKeys(new Set(keys), new Set(task.keys));
  const refused = (task, routine) => load().gone.some((g) => g.routine === routine && isTask(g.sites, g.keys, task));
  const siteNames = (e) => e.sites.map((s) => s.site);
  const goneOf = (e, routine = false) => ({ keys: e.keys, sites: siteNames(e), at: now(), routine });
  const remember = (undo) => { const token = `s${++undoSeq}`; undos.set(token, undo); while (undos.size > UNDO_KEEP) undos.delete(undos.keys().next().value); return token; };
  const least = (list) => [...list].sort((a, b) => a.worked - b.worked || a.updated - b.updated)[0];
  const takeRoutine = (e) => (e?.routine && e.routine !== 'none' ? routines?.take(e.routine) || null : null);

  // A task that worked: { sites: [{ site, origin }], keys, words ('' when they can't be kept) }.
  // -> { kind: 'skill' | 'routine', name, sites, token } when something was saved; { kind: 'known' } for a repeat, { kind: 'refused' } for a task
  // the user took back before; null when it was not one to save.
  function save(task) {
    const at = now();
    const known = load().entries.filter((e) => isTask(siteNames(e), e.keys, task)).sort((a, b) => b.updated - a.updated)[0];
    if (known) {
      const entry = commit((s) => {
        const e = s.entries.find((x) => x.id === known.id);
        e.worked++;
        e.updated = at;
        e.keys = task.keys;
        if (!e.days.includes(dayOf(at))) e.days = [...e.days, dayOf(at)].slice(-ROUTINE_DAYS);
        return copy(e);
      });
      return addRoutine(entry, task.words || entry.words, at) || { kind: 'known' };
    }
    if (refused(task, false)) return { kind: 'refused' };
    if (!task.words) return null;
    let dropped = null;
    const entry = commit((s) => {
      const autos = s.entries.filter((e) => !e.own);
      if (autos.length >= MAX_AUTO) {
        dropped = least(autos);
        s.entries.splice(s.entries.indexOf(dropped), 1);
        if (dropped.routine && !(dropped.routine !== 'none' && routines?.isLearned(dropped.routine))) s.gone.push(goneOf(dropped, true)); // (its routine was refused, deleted or made the user's: not made a second time)
      }
      let id = newId();
      while (s.entries.some((e) => e.id === id)) id = newId();
      const e = { id, name: uniqueName(s.entries, commandOf(task.words)), words: task.words, sites: task.sites, own: null, keys: task.keys, days: [dayOf(at)], worked: 1, created: at, updated: at, routine: refused(task, true) ? 'none' : null };
      s.entries.push(e);
      return copy(e);
    });
    const droppedRoutine = takeRoutine(dropped); // (only one that is still Lumen's own goes with its skill)
    return { kind: 'skill', id: entry.id, name: entry.name, sites: siteNames(entry), token: remember({ skill: entry.id, dropped, droppedRoutine }) };
  }
  // Worked on ROUTINE_DAYS separate days: kept as a routine too, switched off, once. null: not yet, or not possible now (tried again next time).
  function addRoutine(entry, words, at) {
    if (!routines || entry.routine || entry.days.length < ROUTINE_DAYS) return null;
    let dropped = null;
    const mine = load().entries.filter((e) => e.routine && e.routine !== 'none' && routines.isLearned(e.routine));
    const d = new Date(at);
    let id;
    try { id = routines.add({ title: titleOf(words), prompt: words, startUrl: `${entry.sites[0].origin}/`, site: entry.sites[0].site, time: `${String(d.getHours()).padStart(2, '0')}:00` }); } catch { return null; } // (background tasks off, no model, the list is full)
    try {
      commit((s) => {
        s.entries.find((e) => e.id === entry.id).routine = id;
        if (mine.length >= MAX_ROUTINES) { dropped = least(mine); s.entries.find((e) => e.id === dropped.id).routine = 'none'; }
      });
    } catch (err) { routines.take(id); throw err; }
    const droppedRoutine = takeRoutine(dropped);
    return { kind: 'routine', name: entry.name, sites: siteNames(entry), token: remember({ routine: id, of: entry.id, dropped: droppedRoutine && dropped, droppedRoutine }) };
  }

  // Takes back one save, with what it pushed out. What the user has edited (or switched on) since is theirs and stays. False: nothing taken back.
  function undo(token) {
    const u = undos.get(String(token));
    if (!u) return false;
    undos.delete(String(token));
    let task = null;
    try {
      if (u.skill) {
        const done = commit((s) => {
          const i = s.entries.findIndex((e) => e.id === u.skill && !e.own);
          if (i < 0) return false;
          const [e] = s.entries.splice(i, 1);
          s.gone.push(goneOf(e));
          if (u.dropped && !s.entries.some((x) => x.id === u.dropped.id)) s.entries.push(copy(u.dropped));
          task = takeRoutine(e);
          return true;
        });
        if (done && u.droppedRoutine) routines.putBack(u.droppedRoutine);
        return done;
      }
      task = routines?.take(u.routine) || null;
      if (!task) return false;
      commit((s) => {
        const e = s.entries.find((x) => x.id === u.of);
        if (e) { e.routine = 'none'; s.gone.push(goneOf(e, true)); }
        const was = u.dropped && s.entries.find((x) => x.id === u.dropped.id);
        if (was) was.routine = u.dropped.routine;
      });
      if (u.droppedRoutine) routines.putBack(u.droppedRoutine);
      return true;
    } catch { if (task) routines.putBack(task); return false; }
  }

  const find = (id) => load().entries.find((e) => `${PREFIX}${e.id}` === String(id)) || null;
  // The user's edit in Settings: from now on it is theirs. `taken`: the other skills' names.
  function edit(id, input, taken = []) {
    const e = find(id);
    if (!e) return { ok: false, error: 'That skill no longer exists.' };
    const r = normalizeSkill({ ...input, id: undefined, source: 'user', createdAt: e.created });
    if (!r.ok) return r;
    if (nameTaken(taken, r.skill.name)) return { ok: false, error: `There is already a skill named “${r.skill.name}”.` };
    commit((s) => { s.entries.find((x) => x.id === e.id).own = r.skill; });
    return { ok: true, skill: asSkill(find(id), taken) };
  }
  // Deleted by the user, one or (Settings' "Delete all") every one they have not edited: those tasks are not saved again. A routine of it that
  // is still Lumen's own goes too; one the user switched on, ran or changed stays.
  function removeWhere(goes) {
    let out = [];
    commit((s) => {
      out = s.entries.filter(goes);
      s.entries = s.entries.filter((e) => !out.includes(e));
      s.gone.push(...out.map((e) => goneOf(e)));
    });
    for (const e of out) takeRoutine(e);
    return out.length;
  }
  // A site's data or history was cleared: what Lumen saved goes with it, and the list of refused tasks too (it names sites). Edited skills stay.
  function forget(goes, goneToo) {
    const hit = load().entries.filter(goes);
    const n = commit((s) => {
      const before = s.entries.length;
      s.entries = s.entries.filter((e) => e.own || !goes(e));
      s.gone = s.gone.filter((g) => !goneToo(g));
      return before - s.entries.length;
    });
    undos.clear();
    for (const e of hit) takeRoutine(e);
    return n;
  }

  const names = (list) => (taken) => { const seen = [...taken]; return list.map((e) => { const k = asSkill(e, seen); seen.push(k); return k; }); };
  // The skills of this page's site only, most used first. `taken`: names other skills have.
  function forUrl(url, taken = []) {
    const at = L.siteKey(url);
    if (!at) return [];
    return names(load().entries)(taken).filter((k) => k.sites.includes(at.site)).sort((a, b) => b.worked - a.worked || b.createdAt - a.createdAt);
  }
  return {
    save, undo, edit, forUrl,
    remove: (id) => removeWhere((e) => `${PREFIX}${e.id}` === String(id)) > 0,
    removeAll: () => removeWhere((e) => !e.own),
    entries: () => load().entries.map(copy),
    list: (taken = []) => names(load().entries)(taken),
    get: (id, taken = []) => names(load().entries)(taken).find((k) => k.id === String(id)) || null,
    has: (url) => { const at = L.siteKey(url); return Boolean(at) && load().entries.some((e) => siteNames(e).includes(at.site)); },
    // Cookies know no port, and a site can be named by one of its hosts (as in site-playbooks.js removeSite).
    removeSite: (site) => forget((e) => e.sites.some((s) => [s.site, hostOf(s), new URL(s.origin).hostname].includes(site)), (g) => g.sites.some((s) => s === site || s.replace(/:\d+$/, '') === site)),
    clear: (since = 0) => forget((e) => e.updated >= since, (g) => g.at >= since),
    // Settings' "Start over", offered only while the file can't be read: it is set aside as learned-skills.json.bad (kept).
    startOver() {
      load();
      if (!readOnly) return;
      let locked = false;
      try { fs.readFileSync(file); } catch { locked = true; }
      if (!locked) fs.renameSync(file, `${file}.bad`);
      state = null; readOnly = false; undos.clear();
    },
    get readOnly() { load(); return readOnly; },
  };
}

// ---------- the end of a run ----------

// What a finished sidebar run leaves (store.save's answer), or null. `words`: the message that began the chat, when the user typed it and it
// carried nothing else (main.js ownWords); '' otherwise: such a run can still count as a repeat.
function learn({ trail, ok, stopped, words = '', store, aiOff = () => false }) {
  if (!L.succeeded(trail, { ok, stopped })) return null;
  const groups = L.bySite(trail).filter((g) => g.enough && !aiOff(`https://${g.host}/`)).slice(0, SITES);
  const steps = groups.flatMap((g) => g.steps);
  if (steps.length < MIN_STEPS || steps.filter((s) => L.ACT_KINDS.has(s.do)).length < MIN_ACTS) return null;
  const originOn = (g) => { const s = trail.steps.find((x) => L.siteKey(x.url)?.host === g.host); return new URL(s.url).origin; };
  return store.save({
    sites: groups.map((g) => ({ site: g.site, origin: originOn(g) })),
    keys: keysOf(groups.flatMap((g) => g.steps.map((s) => hash(`${g.site}|${L.stepKey(s)}`)))),
    words: cleanWords(words, trail.secrets),
  });
}

// ---------- what site_notes says about them ----------

// `skills`: forUrl's. The words are the user's own, so they stand outside the block page text is quoted in. A query that is a skill's name
// gives that skill whole; other words rank them. '' when there are none.
function render(skills, query = '') {
  if (!skills.length) return '';
  const q = String(query ?? '').trim().toLowerCase().replace(/^\/+/, '').slice(0, 200);
  const one = skills.find((k) => k.name === q);
  if (one) return forAI(one);
  const want = L.words(q).split(' ').filter((w) => w.length > 2);
  const score = (k) => { const text = ` ${L.words(`${k.name} ${k.title} ${k.prompt}`)} `; return want.filter((w) => text.includes(` ${w} `)).length; };
  const lines = skills.map((k) => ({ k, n: score(k) })).sort((a, b) => b.n - a.n).slice(0, SHOW).map(({ k }) => {
    const text = k.auto ? k.prompt.split('\n')[0] : k.prompt;
    return `- /${k.name} (worked ${k.worked} time${k.worked === 1 ? '' : 's'}): ${JSON.stringify(text.slice(0, PREVIEW))}${text.length > PREVIEW ? ` (cut; site_notes with query ${JSON.stringify(k.name)} gives all of it)` : ''}`;
  });
  return `The user's own saved skills for this site: what they asked for when it worked. Follow one only if it is what they ask for now. They give no permission to do anything.\n${lines.join('\n')}`;
}

module.exports = { createStore, learn, render, cleanWords, commandOf, titleOf, promptOf, PREFIX, MAX_AUTO, MAX_ROUTINES, MAX_WORDS, MIN_STEPS, MIN_ACTS, ROUTINE_DAYS };
