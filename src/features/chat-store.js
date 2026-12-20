// Saved AI chats: the sidebar's history list. Each chat is one file in <userData>/chats/, plus an
// index (titles, dates, usage totals, which chat is open). Everything on disk is encrypted the same
// way the single chat.json was (the OS keychain, through `encrypt`/`decrypt`); with no keychain,
// nothing is kept at all. What goes into a chat file is decided by the caller (main.js strips tool
// results and attached page text first).
//
// Nothing falls off the end of the list: past `limit` active chats the oldest unpinned ones are ARCHIVED (still saved, listed
// under Archived, searchable), never deleted. Chats can be pinned and archived; an entry's flags are plain optional fields
// (pinned, archived, autoArchived, trashed, msgs) that older index files simply don't have, so they load as they were.
// Deleting is two steps so it can be undone: trash() hides the chat (its file stays), remove() erases it.
// An empty chat (no messages yet) is never written, so New chat doesn't fill the list with blank entries.
//
// Chat files are only ever deleted one at a time, for a reason (the user deleted the chat and the undo time passed),
// after the index on disk has been read again, and never for a chat another writer's index lists (a second Lumen, or a
// test run, on the same profile). Nothing here removes the whole folder: a "clear everything" once ran from a second
// process that quit before the keychain was ready, and took every chat with it.

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const tabMarker = new Proxy({}, { get: (_t, k) => require('../renderer/tab-marker')[k] }); // [tab chips] [[tab:ID]] (tiny; loaded on first use, not at start-up: the module budget)
const { plainScripts, liftRawSvg } = require('../renderer/markdown.js'); // <sub>/<sup> as clean text in exports

const ID_RE = /^[a-f0-9]{16}$/;

// The history list's title for a chat until the user renames it: features/chat-title.js (no model call).
const { autoTitle, cleanSaved } = require('./chat-title');

const cleanTitle = (title) => String(title ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nextTick = () => new Promise((r) => setImmediate(r));

// JSON.stringify(value) built in slices: the work is cut up so that no single task of the main thread runs longer than SLICE_MS (a 400-message
// chat stringified, hashed and measured in one go is several ms; a long one with versions is more). The text is the same as JSON.stringify's,
// character for character (the digest of a chat that was loaded must match the one of the same chat saved again), and the hash and the size
// of the messages' content (the list entry's `sig`) come out of the same pass. Arrays and objects are walked down to MAX_DEPTH
// (snapshot -> messages -> a message -> its fields); below that a value is stringified whole.
const SLICE_MS = 4;
const MAX_DEPTH = 3;
async function serializeInSlices(snapshot) {
  const hash = crypto.createHash('sha1');
  const parts = [];
  let size = 0;
  let started = performance.now();
  const emit = (s) => { parts.push(s); hash.update(s); };
  const breathe = async () => { if (performance.now() - started > SLICE_MS) { await nextTick(); started = performance.now(); } };
  // Returns false when the value has no JSON form (undefined, a function): the caller leaves the key out.
  async function walk(value, depth, trail) {
    if (depth >= MAX_DEPTH || value === null || typeof value !== 'object' || typeof value.toJSON === 'function') {
      const s = JSON.stringify(value);
      if (s === undefined) return false;
      if (trail === 'messages.*.content') size += s.length;
      emit(s);
      await breathe();
      return true;
    }
    if (Array.isArray(value)) {
      emit('[');
      for (let i = 0; i < value.length; i++) {
        if (i) emit(',');
        if (!(await walk(value[i], depth + 1, trail === 'messages' ? 'messages.*' : ''))) emit('null');
      }
      emit(']');
      return true;
    }
    emit('{');
    let first = true;
    for (const key of Object.keys(value)) {
      const v = value[key];
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
      emit(`${first ? '' : ','}${JSON.stringify(key)}:`);
      first = false;
      await walk(v, depth + 1, depth === 0 ? key : trail === 'messages.*' ? `${trail}.${key}` : '');
    }
    emit('}');
    return true;
  }
  await walk(snapshot, 0, '');
  return { text: parts.join(''), digest: hash.digest('base64'), size };
}

function createChatStore({ dir, encrypt, decrypt, decryptAsync = async (v) => decrypt(v), isLegacy = () => false, available = () => true, limit = 500, legacyFile = null, now = () => Date.now(), onError = (err) => console.error('Could not save chat:', err?.message), onChange = null }) {
  const indexFile = path.join(dir, 'index.json');
  const chatFile = (id) => path.join(dir, `${id}.json`);

  const writeAtomic = (file, data, text) => {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ enc: encrypt(text ?? JSON.stringify(data)) }));
    // never a half-written file. The target can be held for a moment (a background write of the index reading it, a scanner: Windows),
    // so a transient refusal is tried again briefly, as writeAtomicAsync does.
    for (let attempt = 1; ; attempt++) {
      try { fs.renameSync(tmp, file); return; } catch (err) {
        if (!TRANSIENT_WRITE.has(err?.code) || attempt >= 4) { try { fs.rmSync(tmp, { force: true }); } catch { /* left for the next write */ } throw err; }
        pause(5 * attempt);
      }
    }
  };
  // The same, without a pause of the main thread: a temp file under its own name, then one rename. Writes to one file go one after the
  // other (queued), never interleaved. `stillWanted()` is asked just before the rename: false drops the temp file (a newer write got there first).
  const fileQueues = new Map();
  const queued = (file, task) => {
    const run = (fileQueues.get(file) || Promise.resolve()).then(task);
    const tail = run.catch(() => {});
    fileQueues.set(file, tail);
    tail.then(() => { if (fileQueues.get(file) === tail) fileQueues.delete(file); });
    return run;
  };
  let tmpSeq = 0;
  const TRANSIENT_WRITE = new Set(['EBUSY', 'EPERM', 'EACCES']); // a scanner or indexer holds the target for a moment (Windows)
  const writeAtomicAsync = (file, enc, stillWanted = () => true) => queued(file, async () => {
    await fsp.mkdir(dir, { recursive: true });
    const tmp = `${file}.${process.pid}-${++tmpSeq}.tmp`;
    try {
      await fsp.writeFile(tmp, JSON.stringify({ enc }));
      for (let attempt = 1; ; attempt++) {
        if (!stillWanted()) { await fsp.rm(tmp, { force: true }); return false; }
        try { await fsp.rename(tmp, file); return true; } catch (err) { // never a half-written file
          if (!TRANSIENT_WRITE.has(err?.code) || attempt >= 4) throw err;
          await sleep(20 * attempt);
        }
      }
    } catch (err) {
      await fsp.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  });
  const fileThere = (file) => fsp.access(file).then(() => true, () => false);
  const readEnc = (file, seen) => {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data.enc) return data;
    const text = decrypt(data.enc);
    if (seen) seen.text = text; // (load() remembers what the file holds: see savedDigest)
    return JSON.parse(text);
  };

  let index = null; // { current, chats: [{ id, title, renamed, created, updated, model, usage }] }
  const known = new Set(); // chat ids in the index as this store last read or wrote it
  const foreign = new Set(); // ids another writer added to the index on disk meanwhile: never pruned or deleted here
  const TRASH_KEEP_MS = 24 * 3600 * 1000; // a trashed chat nobody undid (the app quit inside the undo time) is erased after this
  // The index can be lost to a half-written file, a locked keychain or another machine's keys. Only a
  // missing file means "no chats yet"; anything else must never become an empty index that the next
  // write would save over the real one (that orphaned every chat file).
  const CHAT_FILE_RE = /^[a-f0-9]{16}\.json$/;
  function rebuildIndex() {
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => CHAT_FILE_RE.test(n)); } catch { /* no folder: nothing to rebuild */ }
    const chats = [];
    let unreadable = 0;
    for (const name of names) {
      const id = name.slice(0, -5);
      try {
        const snapshot = readEnc(chatFile(id));
        if (!snapshot?.messages?.length) { unreadable++; continue; }
        const mtime = fs.statSync(chatFile(id)).mtimeMs;
        chats.push({ id, title: autoTitle(snapshot), renamed: false, created: mtime, updated: mtime, model: snapshot.settings?.model || null, usage: snapshot.settings?.usage || null });
      } catch { unreadable++; }
    }
    return { chats, unreadable };
  }
  // Set when this run had to rebuild the index from the chat files (it was unreadable, or missing while chats exist). What the
  // rebuilt list lacks (projects, pins) is not "gone": nothing may be deleted because of it.
  let rebuilt = false;
  function readIndex() {
    if (index) return index;
    let data = null;
    let raw = null;
    try {
      raw = fs.readFileSync(indexFile, 'utf8');
    } catch (err) {
      if (err?.code !== 'ENOENT') return { current: null, chats: [], degraded: true }; // locked/unreadable right now: retry next call, never write
    }
    if (raw !== null) {
      try {
        const outer = JSON.parse(raw);
        data = outer.enc ? JSON.parse(decrypt(outer.enc)) : outer;
      } catch (err) {
        if (err?.transient) return { current: null, chats: [], degraded: true }; // the keychain can't answer yet (features/secret-box.js): retry next call, never write
        // Unparseable or undecryptable: keep the file for inspection and rebuild from the chat files.
        rebuilt = true;
        try { fs.renameSync(indexFile, `${indexFile}.corrupt-${Date.now()}`); } catch { return { current: null, chats: [], degraded: true }; }
      }
    }
    if (data) {
      index = { current: ID_RE.test(data.current) ? data.current : null, chats: Array.isArray(data.chats) ? data.chats.filter((c) => ID_RE.test(c?.id)) : [] };
      if (Array.isArray(data.projects)) index.projects = data.projects.filter((p) => ID_RE.test(p?.id) && typeof p.name === 'string'); // (optional: older indexes have none)
      remember(index);
      return index;
    }
    // No index (never written, or just set aside as corrupt): rebuild it from the chat files.
    const { chats, unreadable } = rebuildIndex();
    if (chats.length) rebuilt = true; // (chat files without an index: the projects and anything else the index held are gone)
    if (!chats.length && unreadable) return { current: null, chats: [], degraded: true }; // chats exist but can't be read now: retry next call
    index = { current: null, chats };
    remember(index);
    if (chats.length && available()) { try { writeAtomic(indexFile, index); } catch { /* retried on the next write */ } }
    return index;
  }
  // The index as it is on disk right now (null: it can't be read: locked, undecryptable, half-written). A missing file is an empty list.
  function readDiskChats() {
    let raw;
    try { raw = fs.readFileSync(indexFile, 'utf8'); } catch (err) { return err?.code === 'ENOENT' ? [] : null; }
    try {
      const outer = JSON.parse(raw);
      const data = outer.enc ? JSON.parse(decrypt(outer.enc)) : outer;
      return Array.isArray(data.chats) ? data.chats.filter((c) => ID_RE.test(c?.id)) : [];
    } catch { return null; }
  }
  // Another writer on this profile may have added chats to the index since we read it. They join ours (and are never
  // pruned by us) so that our next write doesn't drop them and our prune doesn't delete their files.
  // Returns false when the disk index can't be read: then nothing may be deleted.
  function mergeDisk(idx, disk) {
    for (const c of disk) {
      if (known.has(c.id) || idx.chats.some((x) => x.id === c.id)) continue;
      idx.chats.push(c);
      known.add(c.id);
      foreign.add(c.id);
    }
  }
  function syncFromDisk(idx) {
    const disk = readDiskChats();
    if (!disk) return false;
    mergeDisk(idx, disk);
    return true;
  }
  // readDiskChats() without the pause (same answers: null when it can't be read, [] for no file).
  async function readDiskChatsAsync() {
    let raw;
    try { raw = await fsp.readFile(indexFile, 'utf8'); } catch (err) { return err?.code === 'ENOENT' ? [] : null; }
    try {
      const outer = JSON.parse(raw);
      const data = outer.enc ? JSON.parse(decrypt(outer.enc)) : outer;
      return Array.isArray(data.chats) ? data.chats.filter((c) => ID_RE.test(c?.id)) : [];
    } catch { return null; }
  }
  // [sync] onChange: the list on disk was written (features/sync-folder.js notices the change; null while sync is off).
  const remember = (idx) => { known.clear(); for (const c of idx.chats) known.add(c.id); if (onChange) { try { onChange(); } catch { /* a listener must not break saving */ } } };
  // A change that only moves the "open chat" pointer (switchChat, on every tab switch) is written a moment later, once: the index is read back
  // from disk, merged, encrypted and replaced each time it is written, which is work a tab switch must not wait for. Any other write carries
  // the pointer along, and flush() (quitting) writes what is pending.
  let indexTimer = null;
  const INDEX_DEFER_MS = 4000; // (after the last change: switching tabs one after another writes once, when it stops)
  let indexEpoch = 0; // counts the index writes made at once (writeIndex): an asynchronous write that started before one must not land over it
  let indexDigest = null; // the text last written (or found on disk): an index that did not change is not encrypted and written again
  let indexDirty = false; // changed in memory, not yet on disk
  const writeIndex = () => {
    clearTimeout(indexTimer);
    indexTimer = null;
    const idx = readIndex();
    if (idx.degraded || !available()) return;
    indexEpoch++;
    syncFromDisk(idx);
    writeAtomic(indexFile, idx);
    indexDigest = digestOf(JSON.stringify(idx));
    indexDirty = false;
    remember(idx);
  };
  // The same write without blocking: the disk's index is read, the text made, encrypted and written in the background, only when it
  // differs from what was last written, and one write at a time (a change that arrives meanwhile is picked up by a second round).
  let indexRun = null;
  let indexAgain = false;
  async function writeIndexAsyncOnce() {
    const idx = readIndex();
    if (idx.degraded || !available()) return;
    const disk = await readDiskChatsAsync();
    if (!disk) return; // (not readable now: nothing is written over it; the next change tries again)
    const live = readIndex();
    if (live !== idx || live.degraded) { indexAgain = true; return; } // (cleared meanwhile)
    mergeDisk(idx, disk);
    const epoch = indexEpoch;
    const text = JSON.stringify(idx);
    const digest = digestOf(text);
    indexDirty = false;
    remember(idx);
    if (digest === indexDigest && await fileThere(indexFile)) return; // unchanged: nothing to write
    const ok = await writeAtomicAsync(indexFile, encrypt(text), () => indexEpoch === epoch);
    if (!ok || indexEpoch !== epoch) { indexAgain = true; return; } // a write at once got in: its state is newer, written again from memory if this one landed over it
    indexDigest = digest;
  }
  function writeIndexAsync() {
    clearTimeout(indexTimer);
    indexTimer = null;
    indexDirty = true;
    if (indexRun) { indexAgain = true; return indexRun; }
    indexRun = (async () => {
      try {
        let rounds = 0;
        do { indexAgain = false; await writeIndexAsyncOnce(); } while (indexAgain && ++rounds < 5);
      } catch (err) { indexDirty = true; onError(err); } finally { indexRun = null; }
    })();
    return indexRun;
  }
  // `ms`: how long to wait for more changes first (the timer only ever moves sooner).
  let indexDueAt = 0;
  const writeIndexSoon = (ms = INDEX_DEFER_MS) => {
    indexDirty = true;
    const due = Date.now() + ms;
    if (indexTimer && indexDueAt <= due) return;
    clearTimeout(indexTimer);
    indexDueAt = due;
    indexTimer = setTimeout(() => { indexTimer = null; writeIndexAsync(); }, ms);
    indexTimer.unref?.();
  };
  // Quitting: what is pending is written now, at once (the app is closing; nothing is waiting on this thread).
  const flush = () => {
    for (const id of [...jobs.keys()]) flushJob(id);
    if (indexTimer || indexDirty) writeIndex();
  };
  // The last text written for each chat (a digest): saving a chat that has not changed since (leaving it on a tab switch) writes nothing.
  const savedDigest = new Map();
  const digestOf = (text) => crypto.createHash('sha1').update(text).digest('base64');

  const newId = () => crypto.randomBytes(8).toString('hex');

  // An entry whose chat file is gone (deleted by something else, a synced folder that lost it) is marked `missing`: the
  // History list must not show a row that opens empty (main.js leaves it out). Checked at most every few seconds per chat; the
  // entry stays in the index, so a file that comes back (a restored backup) or is only held by a scanner shows again.
  // Never a pause here: list() runs this for every entry, on the main thread, each time the sidebar, a tab switch or a window focus asks
  // for the list. It used to wait 25 ms and look again for each missing file (and load() below waited 120 ms more for each one's title):
  // an index with a couple of hundred entries whose files had been moved away froze the whole app for about 30 s at every look.
  // (Lumen's own writes replace a file with one rename, which never shows it missing; a file missing at one look is looked at again in 3 s.)
  const FILE_CHECK_MS = 3000;
  const fileChecks = new Map(); // id -> { at, ok }
  function fileExists(id) {
    const t = Date.now();
    const seen = fileChecks.get(id);
    if (jobs.has(id)) return true; // (being written: its file is about to be there)
    if (seen && t - seen.at < FILE_CHECK_MS) return seen.ok;
    const ok = fs.existsSync(chatFile(id));
    fileChecks.set(id, { at: t, ok });
    return ok;
  }

  // Newest first.
  function list() {
    const chats = readIndex().chats.filter((c) => !c.trashed);
    // A title saved with a screen capture's markup in it (older chats) is made again from the chat's first real text, once,
    // for display; the saved chat is untouched, and a rename always wins.
    for (const c of chats) {
      if (c.renamed || cleanSaved(c.title) === c.title) continue;
      let fresh = '';
      try { fresh = fileExists(c.id) ? autoTitle(load(c.id, { retry: false })) : ''; } catch { /* unreadable: the cleaned saved title below */ }
      c.title = fresh && fresh !== 'New chat' ? fresh : cleanSaved(c.title) || 'Screen capture';
    }
    return chats.map((c) => (fileExists(c.id) ? c : { ...c, missing: true })).sort((a, b) => b.updated - a.updated);
  }

  // A listed chat is read from disk, and on Windows a file that was just written or replaced can be unreadable for a
  // moment (a virus scanner or indexer holds it: EBUSY/EPERM/EACCES, or ENOENT while a rename replaces it). One failed
  // read must not become "Could not open this chat", so those are tried again briefly. A file that stays unreadable
  // shows the error but keeps its History entry (see load()).
  const TRANSIENT = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOENT']);
  const READ_TRIES = 4;
  const pause = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* no wait: retry at once */ } };
  // `retry: false` (a list or a search going over every chat): one read, no waiting on the main thread for a file held for a moment.
  // A file that is not there at all is never waited for: only a file that exists and is held (a scanner, a sync client) is tried again.
  function load(id, { retry = true } = {}) {
    if (!has(id)) return null;
    if (jobs.has(id)) flushJob(id); // (a save still waiting: written now, so that what is read is what was saved)
    for (let attempt = 1; ; attempt++) {
      try {
        const seen = {};
        const snapshot = readEnc(chatFile(id), seen);
        if (seen.text !== undefined) savedDigest.set(id, digestOf(seen.text)); // (saving it back unchanged, as a tab switch does on leaving the chat, writes nothing)
        return snapshot;
      } catch (err) {
        if (!TRANSIENT.has(err?.code)) return null; // damaged or undecryptable: retrying will not help
        if (err.code === 'ENOENT' && !fs.existsSync(chatFile(id))) return null; // gone, not held: nothing to wait for
        if (retry && attempt < READ_TRIES) { pause(20 * attempt); continue; }
        // Still unreadable: say so, but keep the entry. Something outside Lumen (a scanner, a sync client) may hand the
        // file back later, and dropping the entry from the index would orphan a chat that still exists.
        return null;
      }
    }
  }

  // load() for a caller that can wait (an IPC handler): the file is read, decrypted and parsed without holding the main thread for
  // the disk, and a save of this chat still waiting is finished first. Same answers as load().
  async function loadAsync(id, { retry = true } = {}) {
    if (!has(id)) return null;
    if (jobs.has(id)) await settle(id);
    for (let attempt = 1; ; attempt++) {
      try {
        const data = JSON.parse(await fsp.readFile(chatFile(id), 'utf8'));
        if (!data.enc) return data;
        await nextTick(); // (decrypting and parsing a long chat are separate tasks)
        const text = await decryptAsync(data.enc); // (a file in the old format is read through the keychain, not refused)
        await nextTick();
        const snapshot = JSON.parse(text);
        savedDigest.set(id, digestOf(text));
        return snapshot;
      } catch (err) {
        if (!TRANSIENT.has(err?.code)) return null;
        if (err.code === 'ENOENT' && !(await fileThere(chatFile(id)))) return null;
        if (retry && attempt < READ_TRIES) { await sleep(20 * attempt); continue; }
        return null;
      }
    }
  }

  // Is the chat in the history list (whether or not its file can be read right now)?
  function has(id) { return ID_RE.test(String(id)) && readIndex().chats.some((c) => c.id === id && !c.trashed); }

  // Writes the chat and its index entry. Returns false when nothing could be kept (no keychain).
  // `indexLater`: the list entry is written in the background (a save finishing a waiting one, on a chat switch, must not also write the index).
  function save(id, snapshot, { indexLater = false } = {}) {
    if (!ID_RE.test(String(id))) throw new Error('bad chat id');
    if (!available()) return false;
    if (!snapshot?.messages?.length) return true; // an empty chat is not worth a list entry
    const idx = readIndex();
    if (idx.degraded) return false; // the index can't be read right now: leave everything on disk as it is
    const waiting = jobs.get(id);
    cancelJob(id); // (what is saved now is newer than any save still waiting)
    if (waiting) waiting.synced = snapshot;
    const text = JSON.stringify(snapshot);
    const digest = digestOf(text);
    let entry = idx.chats.find((c) => c.id === id);
    // Nothing changed since the last write (and its file and list entry are still there): nothing to encrypt, write or index.
    if (entry && !entry.trashed && savedDigest.get(id) === digest && fs.existsSync(chatFile(id))) return true;
    writeAtomic(chatFile(id), snapshot, text);
    savedDigest.set(id, digest);
    fileChecks.delete(id);
    let size = 0; // (the messages' content, not their wrappers: a chat that went through restore() and snapshot() again must match)
    for (const m of snapshot.messages) size += JSON.stringify(m.content).length;
    applySaved(idx, id, snapshot, size, !entry);
    if (indexLater) writeIndexSoon(0); else writeIndex();
    purgeExpiredTrash(idx);
    return true;
  }
  // The chat's list entry after its file was written (shared by save() and the background write).
  function applySaved(idx, id, snapshot, size, isNew) {
    let entry = idx.chats.find((c) => c.id === id);
    if (!entry) {
      entry = { id, title: '', renamed: false, created: now() };
      idx.chats.push(entry);
    }
    if (!entry.renamed) entry.title = autoTitle(snapshot);
    // `updated` is the chat's last activity and the list's order. A save that changed nothing (leaving the chat, a research
    // pin, a setting) leaves it alone; new or changed messages move the chat to the top.
    const count = snapshot.messages.length;
    const sig = `${count}:${size}`;
    // (an entry saved before `sig` existed is compared by message count only)
    if (isNew || (entry.sig === undefined ? entry.msgs !== count : entry.sig !== sig)) entry.updated = now();
    entry.sig = sig;
    entry.model = snapshot.settings?.model || null;
    entry.usage = snapshot.settings?.usage || null;
    // A chat that is used again (more messages than when it was archived) comes back to the main list.
    if (entry.archived && (entry.autoArchived || (entry.msgs !== undefined && count > entry.msgs))) { entry.archived = false; delete entry.autoArchived; }
    entry.msgs = count;
    delete entry.trashed; // (saved again: it was not deleted after all)
    archiveOverflow(idx, id);
  }

  // ---- saving without stopping the main thread (what the app uses; save() above is for quitting and for callers that need the file at once).
  // saveAsync() takes the chat's snapshot and returns at once. Saves of one chat are coalesced (only the newest snapshot is written: a reply
  // streaming in saves again and again), made one at a time per chat, and cut into slices (serializeInSlices) so that no task holds the
  // thread for long; the file is written with fs.promises (a temp file, then one rename), and the index afterwards, once, only if it changed.
  // jobs: id -> { snapshot (waiting), inflight (being written), timer, epoch (bumped by a save made at once: older writes stand down),
  //               synced (the last snapshot save() wrote at once), isNew, done (promise of the running loop) }
  const jobs = new Map();
  const SAVE_COALESCE_MS = 40;
  const INDEX_AFTER_SAVE_MS = 300; // a changed chat's list entry (order, counts) follows a moment later; a new chat's entry at once
  function cancelJob(id) {
    const job = jobs.get(id);
    if (!job) return;
    clearTimeout(job.timer);
    job.timer = null;
    job.epoch++;
    job.snapshot = null;
  }
  function saveAsync(id, snapshot) {
    if (!ID_RE.test(String(id))) throw new Error('bad chat id');
    if (!available()) return false;
    if (!snapshot?.messages?.length) return true;
    const idx = readIndex();
    if (idx.degraded) return false;
    let job = jobs.get(id);
    if (!job) { job = { snapshot: null, inflight: null, timer: null, epoch: 0, synced: null, isNew: false, done: null }; jobs.set(id, job); }
    // The chat is listed from now on (a new one gets its entry here, so has() and setProject() see it before its file is written).
    if (!idx.chats.some((c) => c.id === id)) {
      idx.chats.push({ id, title: autoTitle(snapshot), renamed: false, created: now(), updated: now() });
      job.isNew = true;
    }
    job.snapshot = snapshot;
    if (!job.timer && !job.done) {
      job.timer = setTimeout(() => { job.timer = null; start(id); }, SAVE_COALESCE_MS);
      job.timer.unref?.();
    }
    return true;
  }
  function start(id) {
    const job = jobs.get(id);
    if (!job) return null;
    clearTimeout(job.timer);
    job.timer = null;
    if (!job.done) job.done = writeJob(id, job).finally(() => { job.done = null; if (job.snapshot) start(id); else if (!job.timer) jobs.delete(id); });
    return job.done;
  }
  async function writeJob(id, job) {
    try {
      while (job.snapshot) {
        const snapshot = job.snapshot;
        const epoch = job.epoch;
        job.snapshot = null;
        job.inflight = snapshot;
        if (!available() || readIndex().degraded) continue; // (nothing is kept without the keychain; the next save tries again)
        const { text, digest, size } = await serializeInSlices(snapshot);
        if (job.epoch !== epoch) continue; // (a save made at once, or a newer one, took over)
        const entry = readIndex().chats.find((c) => c.id === id);
        // Nothing changed since the last write (and its file and list entry are still there): nothing to encrypt, write or index.
        if (entry && !entry.trashed && !job.isNew && savedDigest.get(id) === digest && await fileThere(chatFile(id))) continue;
        await nextTick();
        const enc = encrypt(text);
        const wrote = await writeAtomicAsync(chatFile(id), enc, () => job.epoch === epoch);
        if (job.epoch !== epoch) { // (save() wrote a newer one meanwhile: if this older file landed over it, write the newer one again)
          if (wrote && job.synced) job.snapshot = job.snapshot || job.synced;
          continue;
        }
        savedDigest.set(id, digest);
        fileChecks.delete(id);
        const idx = readIndex();
        if (idx.degraded) continue;
        applySaved(idx, id, snapshot, size, job.isNew);
        purgeExpiredTrash(idx);
        const wasNew = job.isNew;
        job.isNew = false;
        writeIndexSoon(wasNew ? 0 : INDEX_AFTER_SAVE_MS);
      }
    } catch (err) {
      onError(err);
    } finally {
      job.inflight = null;
    }
  }
  // Writes a chat's waiting (or running) save at once, on this thread: for load() of that chat, and for quitting.
  function flushJob(id) {
    const job = jobs.get(id);
    if (!job) return;
    const latest = job.snapshot || job.inflight;
    cancelJob(id);
    if (latest) { try { save(id, latest, { indexLater: true }); job.synced = latest; } catch (err) { onError(err); } }
    if (!job.done) jobs.delete(id);
  }
  // Waits until a chat's saves are on disk.
  async function settle(id) {
    const job = jobs.get(id);
    if (job) await start(id);
  }
  // Resolves when every save made so far is written, the index too (for tests and for callers that must not read stale files).
  async function drain() {
    for (let round = 0; round < 10; round++) {
      await Promise.all([...jobs.keys()].map(settle));
      if (indexTimer) writeIndexAsync();
      if (indexRun) await indexRun;
      if (!jobs.size && !indexRun && !indexTimer) return;
    }
  }

  // Past `limit` active chats the oldest unpinned ones are archived (never deleted), except the open one, the one just saved
  // and chats another writer added. Only the index changes, so nothing on disk is at risk.
  function archiveOverflow(idx, savedId) {
    const active = idx.chats.filter((c) => !c.archived && !c.trashed);
    if (active.length <= limit) return;
    const candidates = active.filter((c) => !c.pinned && c.id !== idx.current && c.id !== savedId && !foreign.has(c.id)).sort((a, b) => a.updated - b.updated);
    for (const c of candidates.slice(0, active.length - limit)) { c.archived = true; c.autoArchived = true; }
  }
  // A chat trashed long ago (the app quit before its undo time ended) is erased for good, one file at a time, only with the
  // keychain up, and remove() re-reads the index on disk first.
  function purgeExpiredTrash(idx) {
    if (!available()) return;
    const old = idx.chats.filter((c) => c.trashed && now() - c.trashed > TRASH_KEEP_MS && !foreign.has(c.id)).map((c) => c.id);
    for (const id of old) remove(id);
  }

  function rename(id, title) {
    const entry = readIndex().chats.find((c) => c.id === id);
    const clean = cleanTitle(title);
    if (!entry || !clean) return false;
    entry.title = clean;
    entry.renamed = true;
    writeIndex();
    return true;
  }

  const entryOf = (id) => (ID_RE.test(String(id)) ? readIndex().chats.find((c) => c.id === id) : null);
  // Archive and pin change only the index. False for an unknown or trashed chat.
  function setFlag(id, key, on) {
    const entry = entryOf(id);
    if (!entry || entry.trashed || readIndex().degraded) return false;
    if (on) entry[key] = true; else delete entry[key];
    delete entry.autoArchived; // (once the user chooses, it is theirs, no longer an automatic archive)
    writeIndex();
    return true;
  }
  // The chat is in use (a message was sent, a reply started): it moves to the top of the list now, before anything is saved.
  // Index only, and only for a chat that is already listed (a new chat is listed by its first save). True when it moved.
  function touch(id, at = now()) {
    const entry = entryOf(id);
    if (!entry || entry.trashed || readIndex().degraded) return false;
    if (entry.updated >= at) return false;
    entry.updated = at;
    writeIndexSoon(250);
    return true;
  }
  const setPinned = (id, on) => setFlag(id, 'pinned', Boolean(on));
  const setArchived = (id, on) => setFlag(id, 'archived', Boolean(on));

  // ---- projects: named groups of chats with instructions that go to the AI in each of their chats.
  // Only the index holds them: `projects` ([{ id, name, instructions, created }]) next to `chats`, and an optional `project` id on a
  // chat's entry. Older indexes have neither and load as they were. Removing a project only clears that field on its chats: no chat
  // or chat file is ever touched.
  const MAX_PROJECTS = 60;
  const MAX_NAME = 60;
  const MAX_INSTRUCTIONS = 4000;
  const MAX_DESCRIPTION = 200; // the one-line goal on the project's page
  const cleanText = (text, max) => String(text ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\r\n?/g, '\n').trim().slice(0, max);
  const projectList = () => readIndex().projects || [];
  const projects = () => projectList().map((p) => ({ ...p }));
  const projectById = (id) => projectList().find((p) => p.id === id) || null;
  // New project (no id) or an edit; null for an empty name, a full list, a degraded index or an unknown id.
  // Folder fields (features/project-folders.js; all optional, '' clears): `folder` (the project's real folder, an absolute path),
  // `folderCreated` (Lumen made it: it may offer to rename it with the project), `mirror` (false: chats are not written as Markdown there;
  // unset means on) and `workFolder` (where the AI works, instead of `folder`).
  const cleanPath = (v) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 1000);
  // [project workspace] `links` (pinned pages: [{ url, title }], http(s) only, up to MAX_LINKS) and `defaults` ({ model, plan, connectors,
  // mcp }: what a new chat in the project starts with, and which of the user's connected tools its chats may use; unset = as everywhere).
  const MAX_LINKS = 25;
  const cleanLinks = (list) => {
    const seen = new Set();
    const out = [];
    for (const l of Array.isArray(list) ? list : []) {
      let url;
      try { const u = new URL(String(l?.url ?? '').trim()); if (!/^https?:$/.test(u.protocol)) continue; u.hash = ''; url = u.href; } catch { continue; }
      const site = l?.site === true; // a whole website: its address is a prefix (features/project-sources.js), kept apart from a page at the same address
      if (url.length > 2000 || seen.has(`${site ? 's' : 'p'}:${url}`)) continue;
      seen.add(`${site ? 's' : 'p'}:${url}`);
      const title = cleanText(l?.title, 120).replace(/\s+/g, ' ');
      out.push({ url, title, added: Number(l?.added) || now(), ...(l?.named === true && title ? { named: true } : {}), ...(site ? { site: true } : {}) }); // `named`: the user's own name for the page, which Re-read leaves alone
      if (out.length >= MAX_LINKS) break;
    }
    return out;
  };
  const cleanDefaults = (d) => {
    const out = {};
    if (d && typeof d === 'object') {
      const model = cleanText(d.model, 120);
      if (model) out.model = model;
      if (d.plan === true) out.plan = true;
      if (d.assistant === false) out.assistant = false; // [project assistant] the page box starts a new chat each time
      if (d.connectors === false) out.connectors = false;
      if (d.mcp === false) out.mcp = false;
      // [project tools] which connected apps, MCP servers and skills its chats get (features/project-tools.js; unset: every one, [] none)
      for (const [key, re] of [['apps', /^[a-z][a-z0-9_-]{0,39}$/], ['servers', /^[a-z0-9_-]{1,40}$/i], ['skills', /^[a-z0-9][a-z0-9_.-]{0,63}$/i]]) {
        if (!Array.isArray(d[key])) continue;
        out[key] = [...new Set(d[key].map((x) => String(x ?? '').trim()).filter((x) => re.test(x)))].slice(0, 60);
      }
    }
    return out;
  };
  // [project templates] jobSync: a Job applications project's linked tracker sheet ({ id, tab, write, at }) and the Gmail messages already
  // applied or ignored on its dashboard (features/job-sync.js). Cleaned here; anything else in it is dropped.
  const cleanJobSync = (v) => {
    if (!v || typeof v !== 'object') return null;
    const out = {};
    const s = v.sheet;
    // metrics: the sheet's own numbers from its other tabs (job-sync.js sheetMetrics), only text and numbers, bounded
    const metrics = (Array.isArray(s?.metrics) ? s.metrics : []).slice(0, 6).map((t) => ({ tab: cleanText(t?.tab, 100), blocks: (Array.isArray(t?.blocks) ? t.blocks : []).slice(0, 12).map((b) => ({ title: cleanText(b?.title, 60), rows: (Array.isArray(b?.rows) ? b.rows : []).slice(0, 24).map((r) => ({ label: cleanText(r?.label, 80), value: cleanText(r?.value, 40), n: Number.isFinite(Number(r?.n)) ? Number(r.n) : 0 })), ...(b?.text ? { text: cleanText(b.text, 80) } : {}) })).filter((b) => b.rows.length || b.text) })).filter((t) => t.blocks.length);
    if (s && /^[A-Za-z0-9_-]{20,100}$/.test(String(s.id))) out.sheet = { id: String(s.id), tab: cleanText(s.tab, 100), write: s.write !== false, at: Number(s.at) || 0, ...(s.error ? { error: cleanText(s.error, 200) } : {}), ...(metrics.length ? { metrics } : {}) };
    if (Array.isArray(v.emailDone)) out.emailDone = v.emailDone.map(String).filter((x) => /^[0-9a-f]{6,32}$/i.test(x)).slice(-1000);
    if (Number(v.emailAt) > 0) out.emailAt = Number(v.emailAt);
    return Object.keys(out).length ? out : null;
  };
  function saveProject({ id, name, description, instructions, folder, folderCreated, mirror, portable, workFolder, links, defaults, temporary, template, profileId, jobSync, folders } = {}) { // temporary: [temp projects] true makes it one, false keeps it as a project; template, profileId: [project templates] the template it was made from and its automation profile
    const idx = readIndex();
    const clean = cleanText(name, MAX_NAME).replace(/\s+/g, ' ');
    if (idx.degraded || !clean) return null;
    let project = id ? projectById(id) : null;
    if (id && !project) return null;
    if (!project) {
      if (projectList().length >= MAX_PROJECTS) return null;
      project = { id: newId(), name: clean, instructions: '', created: now() };
      (idx.projects ||= []).push(project);
    }
    project.name = clean;
    if (instructions !== undefined) project.instructions = cleanText(instructions, MAX_INSTRUCTIONS);
    if (description !== undefined) { const d = cleanText(description, MAX_DESCRIPTION).replace(/\s+/g, ' '); if (d) project.description = d; else delete project.description; }
    if (folder !== undefined) { const f = cleanPath(folder); if (f) project.folder = f; else { delete project.folder; delete project.folderCreated; delete project.workFolder; delete project.portable; } }
    if (folderCreated !== undefined) { if (folderCreated && project.folder) project.folderCreated = true; else delete project.folderCreated; }
    if (mirror !== undefined) { if (mirror === false) project.mirror = false; else delete project.mirror; }
    if (portable !== undefined) { if (portable === true && project.folder) project.portable = true; else delete project.portable; } // [portable projects] instructions, sources and settings kept as plain files in the folder (features/project-portable.js; this computer only)
    if (workFolder !== undefined) { const w = cleanPath(workFolder); if (w) project.workFolder = w; else delete project.workFolder; }
    if (links !== undefined) { const l = cleanLinks(links); if (l.length) project.links = l; else delete project.links; }
    if (defaults !== undefined) { const d = cleanDefaults(defaults); if (Object.keys(d).length) project.defaults = d; else delete project.defaults; }
    if (temporary !== undefined) { if (temporary === true) project.temporary = true; else delete project.temporary; } // [temp projects] main deletes one TEMP_PROJECT_MS after it was last used
    if (template !== undefined) { const tp = /^[a-z][a-z0-9-]{0,39}$/.test(String(template)) ? String(template) : ''; if (tp) project.template = tp; else delete project.template; } // [project templates]
    if (profileId !== undefined) { const pr = /^[a-f0-9]{6,32}$/.test(String(profileId)) ? String(profileId) : ''; if (pr) project.profileId = pr; else delete project.profileId; }
    if (folders !== undefined) { const f = require('./project-linked-folders').clean(folders); if (f.length) project.folders = f; else delete project.folders; } // [linked folders] folders on this computer or in Drive the AI may read
    if (jobSync !== undefined) { const js = cleanJobSync(jobSync); if (js) project.jobSync = js; else delete project.jobSync; }
    project.updated = now();
    writeIndex();
    return { ...project };
  }
  // [project list] Pin a project (listed first) or archive it (out of the lists, its chats and everything else kept). Neither counts as a change
  // to the project: `updated`, which the list's Recent order reads, stays as it was. False for an unknown project or a degraded index.
  const PROJECT_FLAGS = new Set(['pinned', 'archived']);
  function setProjectFlag(id, key, on) {
    const idx = readIndex();
    const project = projectById(id);
    if (idx.degraded || !project || !PROJECT_FLAGS.has(key)) return false;
    if (on) project[key] = true; else delete project[key];
    if (key === 'archived' && on) delete project.pinned; // (an archived project is out of the list: a pin would bring nothing)
    writeIndex();
    return true;
  }
  // [project templates] A job project's sync state (cleanJobSync), kept without making the project "changed" (no new `updated`: a sync is not an edit).
  function setJobSync(id, value) {
    const idx = readIndex();
    const project = projectById(id);
    if (idx.degraded || !project) return false;
    const js = cleanJobSync(value);
    if (js) project.jobSync = js; else delete project.jobSync;
    writeIndex();
    return true;
  }
  // [job assistant] A job project's main chat: the one its page's box talks to, which hands work out to the project's runs. Kept, like jobSync,
  // without making the project "changed". chatId '' clears it. False for an unknown project, a degraded index or an id that is not a chat id.
  function setMainChat(id, chatId) {
    const idx = readIndex();
    const project = projectById(id);
    const c = String(chatId ?? '');
    if (idx.degraded || !project || (c && !ID_RE.test(c))) return false;
    if (c) project.mainChat = c; else delete project.mainChat;
    writeIndex();
    return true;
  }
  function removeProject(id) {
    const idx = readIndex();
    if (idx.degraded || !projectById(id)) return false;
    idx.projects = idx.projects.filter((p) => p.id !== id);
    if (!idx.projects.length) delete idx.projects;
    for (const c of idx.chats) if (c.project === id) delete c.project;
    writeIndex();
    return true;
  }
  // [project permissions] The project's own permission level and the sites allowed with "Always" in it
  // (features/permission-mode.js projectPatchOf cleans the patch; null / false / [] clear a field). Kept on this computer only: adoptProject
  // (sync) and the portable folder never set these, and sync never sends them. Returns the project, or null for an unknown id.
  function setProjectPermissions(id, patch = {}) {
    const idx = readIndex();
    const project = idx.degraded ? null : projectById(id);
    if (!project) return null;
    const p = require('./permission-mode').projectPatchOf(patch);
    if (p.permissionMode !== undefined) { if (p.permissionMode) project.permissionMode = p.permissionMode; else delete project.permissionMode; }
    if (p.allowedHosts !== undefined) { if (p.allowedHosts.length) project.allowedHosts = p.allowedHosts; else delete project.allowedHosts; }
    project.updated = now();
    writeIndex();
    return { ...project };
  }
  // [sync] A project from another computer: its id kept, its text fields set (name, instructions, links, defaults). Where this computer keeps the
  // project's folder, Markdown copies and working folder is not synced and stays as it is. False for a bad id, a full list or a degraded index.
  function adoptProject(fields) {
    const idx = readIndex();
    const clean = cleanText(fields?.name, MAX_NAME).replace(/\s+/g, ' ');
    if (idx.degraded || !ID_RE.test(String(fields?.id)) || !clean) return false;
    let project = projectById(fields.id);
    if (!project) {
      if (projectList().length >= MAX_PROJECTS) return false;
      project = { id: fields.id, name: clean, instructions: '', created: Number(fields.created) > 0 ? Math.round(Number(fields.created)) : now() };
      (idx.projects ||= []).push(project);
    }
    project.name = clean;
    project.instructions = cleanText(fields.instructions, MAX_INSTRUCTIONS);
    const description = cleanText(fields.description, MAX_DESCRIPTION).replace(/\s+/g, ' ');
    if (description) project.description = description; else delete project.description;
    const links = cleanLinks(fields.links);
    if (links.length) project.links = links; else delete project.links;
    const defaults = cleanDefaults(fields.defaults);
    if (Object.keys(defaults).length) project.defaults = defaults; else delete project.defaults;
    writeIndexSoon(0);
    return true;
  }
  // [project workspace] Delete with Undo: what removeProject() will clear, so restoreProject() can put it back. null for an unknown project.
  function projectSnapshot(id) {
    const project = projectById(id);
    return project ? { project: JSON.parse(JSON.stringify(project)), chats: readIndex().chats.filter((c) => c.project === id).map((c) => c.id) } : null;
  }
  // The project comes back under its own id with the chats that were in it (a chat moved to another project meanwhile stays there).
  // False when the id is taken again, the list is full or the index can't be written.
  function restoreProject(snapshot) {
    const idx = readIndex();
    const p = snapshot?.project;
    if (idx.degraded || !p || !ID_RE.test(p.id) || projectById(p.id) || projectList().length >= MAX_PROJECTS) return false;
    (idx.projects ||= []).push(p);
    for (const cid of Array.isArray(snapshot.chats) ? snapshot.chats : []) { const entry = entryOf(cid); if (entry && !entry.trashed && !effectiveProject(entry)) entry.project = p.id; }
    writeIndex();
    return true;
  }
  // Put a chat in a project (null: out of any). False for an unknown chat or project.
  // The list is written in the background (writeIndexSoon), not at once: a new chat saved into a project (save, then this) would
  // otherwise read, decrypt, encrypt and write the index twice on one turn of the main thread. flush() writes it when quitting.
  function setProject(chatId, projectId) {
    const entry = entryOf(chatId);
    if (!entry || entry.trashed || readIndex().degraded) return false;
    if (projectId && !projectById(projectId)) return false;
    if ((entry.project || null) === (projectId || null)) return true; // already there: nothing to write
    if (projectId) entry.project = projectId; else delete entry.project;
    writeIndexSoon(250); // (the next save's write carries it: saves in a row never race a background write of the list)
    return true;
  }
  // Several chats at once, in one write (drag and drop, "Move to project"). Moving is not activity: only the `project` field changes, never
  // `updated`, so the list's order (the chats' recency) stays as it was. Chats already in that project, unknown or trashed ones are left out.
  // Returns [{ id, from }] for the chats that moved (from: the project they were in, or null), which restoreProjects() puts back; null when
  // nothing can be written (a degraded index, an unknown project).
  const effectiveProject = (entry) => (entry?.project && projectById(entry.project) ? entry.project : null);
  function moveToProject(ids, projectId = null) {
    const idx = readIndex();
    if (idx.degraded || (projectId && !projectById(projectId))) return null;
    const to = projectId || null;
    const moves = [];
    for (const id of new Set(Array.isArray(ids) ? ids : [])) {
      const entry = entryOf(id);
      if (!entry || entry.trashed) continue;
      const from = effectiveProject(entry);
      if (from === to) continue;
      moves.push({ id, from });
      if (to) entry.project = to; else delete entry.project;
    }
    if (moves.length) writeIndex();
    return moves;
  }
  // Undo of moveToProject(): each chat goes back to the project it was in (none, when that project has been removed since).
  function restoreProjects(moves) {
    const idx = readIndex();
    if (idx.degraded || !Array.isArray(moves)) return 0;
    let n = 0;
    for (const m of moves) {
      const entry = entryOf(m?.id);
      if (!entry || entry.trashed) continue;
      if (m.from && projectById(m.from)) entry.project = m.from; else delete entry.project;
      n++;
    }
    if (n) writeIndex();
    return n;
  }
  // The project a chat is in, or null (a chat whose project was removed, or an index that lost its projects, has none).
  const projectOf = (chatId) => { const entry = entryOf(chatId); return (entry?.project && projectById(entry.project)) || null; };

  // Delete with undo, step 1: the chat leaves the list (and Archived) but its file stays. restore() brings it back; remove()
  // (after the undo time) erases it.
  function trash(id) {
    const entry = entryOf(id);
    const idx = readIndex();
    if (!entry || idx.degraded || !available()) return false;
    if (jobs.has(id)) flushJob(id); // (a save still waiting is written first: landing after the delete it would bring the chat back)
    entry.trashed = now();
    if (idx.current === id) idx.current = null;
    writeIndex();
    return true;
  }
  function restore(id) {
    const entry = entryOf(id);
    if (!entry?.trashed || readIndex().degraded) return false;
    delete entry.trashed;
    writeIndex();
    return true;
  }
  // Chats waiting out their undo time (also after a restart).
  const trashed = () => readIndex().chats.filter((c) => c.trashed).map((c) => ({ id: c.id, at: c.trashed }));

  // Every message of yours is saved with the context Lumen added around it (<browser_state>, a file list...): whole tagged blocks
  // come out first, so search sees what you typed (cleanSaved alone would cut the message at the first tag).
  // A skill's message searches as what the user typed ("Research skill: cats"), not its prompt or its tag.
  const skillWords = (s) => (s.includes('skill_request') ? require('../renderer/step-labels').skillText(s) : s);
  const WRAPPED = /<([a-z]+_[a-z_]+)\b[^>]*>[\s\S]*?<\/\1>\s*/g;
  // What was said in a chat, for search (never tool results or attached page text), cut at a sane size.
  const SEARCH_CHARS = 200000;
  function textOf(snapshot) {
    const parts = [];
    let n = 0;
    for (const m of snapshot?.messages || []) {
      const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : Array.isArray(m.content) ? m.content : [];
      for (const b of blocks) {
        if (b?.type !== 'text' || typeof b.text !== 'string') continue;
        const t = (m.role === 'user' ? cleanSaved(skillWords(b.text).replace(WRAPPED, '')) : b.text).replace(/\s+/g, ' ').trim();
        if (!t) continue;
        parts.push(t);
        if ((n += t.length) > SEARCH_CHARS) return parts.join('\n').slice(0, SEARCH_CHARS);
      }
    }
    return parts.join('\n');
  }
  // The last thing said in a chat, for a card on its project's page: the assistant's last text, else yours. '' when it cannot be read.
  async function lastWords(id, max = 160) {
    try {
      const snapshot = await loadAsync(id, { retry: false });
      let mine = '';
      let theirs = '';
      for (const m of snapshot?.messages || []) {
        const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : Array.isArray(m.content) ? m.content : [];
        const said = blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => (m.role === 'user' ? cleanSaved(skillWords(b.text).replace(WRAPPED, '')) : b.text)).join(' ').replace(/\s+/g, ' ').trim();
        if (!said) continue;
        if (m.role === 'user') mine = said; else theirs = said;
      }
      const out = theirs || mine;
      return out.length > max ? out.slice(0, max - 1).trimEnd() + '…' : out;
    } catch { return ''; }
  }
  const textCache = new Map(); // id -> { updated, text }: a chat is read again only after it changed
  // Chats whose title or messages contain every word of the query: [{ id, snippet }] newest first (snippet: '' when the title matched).
  function search(query, { max = 100 } = {}) {
    const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    if (!words.length) return [];
    const out = [];
    for (const c of list()) {
      if (c.missing) continue;
      const title = String(c.title || '').toLowerCase();
      let body;
      const seen = textCache.get(c.id);
      if (seen && seen.updated === c.updated) body = seen.text;
      else {
        try { body = fileExists(c.id) ? textOf(load(c.id, { retry: false })).toLowerCase() : ''; } catch { body = ''; }
        textCache.set(c.id, { updated: c.updated, text: body });
      }
      if (!words.every((w) => title.includes(w) || body.includes(w))) continue;
      let snippet = '';
      if (!words.every((w) => title.includes(w))) {
        const word = words.find((w) => !title.includes(w));
        const at = Math.max(0, body.indexOf(word));
        snippet = (at > 30 ? '…' : '') + body.slice(Math.max(0, at - 30), at + 90).replace(/\n/g, ' ').trim() + (body.length > at + 90 ? '…' : '');
      }
      out.push({ id: c.id, snippet });
      if (out.length >= max) break;
    }
    return out;
  }

  // Erases a chat for good (one file: the chat the user deleted). The index on disk is read again first; if it can't be, nothing is erased.
  function remove(id) {
    const idx = readIndex();
    if (idx.degraded || !syncFromDisk(idx) || !idx.chats.some((c) => c.id === id)) return false;
    textCache.delete(id);
    savedDigest.delete(id);
    cancelJob(id);
    if (!jobs.get(id)?.done) jobs.delete(id);
    idx.chats =idx.chats.filter((c) => c.id !== id);
    if (idx.current === id) idx.current = null;
    fs.rmSync(chatFile(id), { force: true }); // (one file: the chat the user deleted)
    fileChecks.delete(id);
    writeIndex();
    return true;
  }

  // [sync] A chat that arrived from another computer (features/sync-folder.js): saved as it is, with its dates and flags kept
  // (save() would stamp it as used just now). A renamed chat keeps its title. False when it could not be kept.
  function adopt(id, snapshot, meta = {}) {
    if (!save(id, snapshot)) return false;
    const idx = readIndex();
    const entry = idx.chats.find((c) => c.id === id);
    if (!entry || idx.degraded) return false;
    const date = (n) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Math.round(Number(n)) : null);
    if (date(meta.created)) entry.created = date(meta.created);
    if (date(meta.updated)) entry.updated = date(meta.updated);
    if (meta.renamed && cleanTitle(meta.title)) { entry.title = cleanTitle(meta.title); entry.renamed = true; }
    if (meta.pinned) entry.pinned = true; else delete entry.pinned;
    if (meta.archived) entry.archived = true; else delete entry.archived;
    if (typeof meta.project === 'string' && ID_RE.test(meta.project)) entry.project = meta.project; else if (meta.project !== undefined) delete entry.project; // [sync] (a project that has not arrived yet counts once it has: effectiveProject)
    delete entry.autoArchived;
    delete entry.trashed;
    writeIndexSoon(0);
    return true;
  }
  // [sync] Can the list be read and written right now? (A locked or undecryptable index, or no keychain, reads as an empty list.)
  const usable = () => available() && !readIndex().degraded;

  function current() { return readIndex().current; }
  // `defer`: the pointer changes at once, and the file a moment later (see writeIndexSoon).
  function setCurrent(id, { defer = false } = {}) {
    const idx = readIndex();
    const next = ID_RE.test(String(id)) ? id : null;
    if (defer && !idx.degraded && idx.current === next) return;
    idx.current = next;
    if (defer && !idx.degraded) writeIndexSoon(); else writeIndex();
  }

  // The one chat Lumen kept before there was a history list (chat.json) becomes its first entry.
  function migrate() {
    if (!legacyFile || !fs.existsSync(legacyFile)) return null;
    let snapshot = null;
    try { snapshot = readEnc(legacyFile); } catch (err) {
      if (err?.transient) return null; // the keychain can't answer yet: kept for the next start, never dropped
      /* can't be decrypted here: drop it, as before */
    }
    let id = null;
    if (available() && snapshot?.messages?.length) {
      id = newId();
      save(id, snapshot);
      setCurrent(id);
    }
    fs.rmSync(legacyFile, { force: true });
    return id;
  }

  // The keychain is not available: stop keeping chats, but never delete what is on disk. (This used to remove the whole
  // folder. "Not available" is also what Electron answers before the app is ready, and a second copy of Lumen, or a
  // development run, on the same profile quits in that state: it wiped every chat of the running one.) The chats already
  // on disk stay, unreadable until the keychain is back; save() refuses while it is not.
  function clearAll() {
    index = null; // forgotten in memory only; read again from disk when needed
    known.clear(); foreign.clear(); fileChecks.clear(); savedDigest.clear();
    clearTimeout(indexTimer); indexTimer = null; indexDirty = false; indexDigest = null;
    for (const id of [...jobs.keys()]) { cancelJob(id); if (!jobs.get(id).done) jobs.delete(id); }
  }

  // [secret box] Chat files still in the format written before Electron 45 (one keychain blob each) are written again in the new
  // one, one at a time in the background, so that a load() that can't wait (a chat opened from a tab, an export) finds them
  // readable. The text is not changed: it is decrypted, encrypted again and checked before the file is replaced, and a file
  // written meanwhile (a save) or with a save still waiting is left as it is. The old file is kept as <id>.json.bak until the new
  // one has been read back from disk and checked (a failed check puts it back). Returns how many were rewritten
  // ({ done, failed } with `report`: a chat that could not be moved stays in the old format and counts as failed).
  async function upgradeLegacy({ gapMs = 30, report = false } = {}) {
    const idx = readIndex();
    if (idx.degraded || !available()) return report ? { done: 0, failed: idx.degraded ? 1 : 0 } : 0;
    let done = 0;
    let failed = 0;
    for (const { id } of [...idx.chats]) {
      const file = chatFile(id);
      if (jobs.has(id)) continue;
      let raw;
      try { raw = await fsp.readFile(file, 'utf8'); } catch { continue; }
      let enc;
      try { enc = JSON.parse(raw)?.enc; } catch { continue; }
      if (typeof enc !== 'string' || !isLegacy(enc)) continue;
      const bak = `${file}.bak`;
      try {
        const text = await decryptAsync(enc);
        const next = encrypt(text);
        if (decrypt(next) !== text) throw new Error('the new file did not read back');
        const unchanged = () => { if (jobs.has(id)) return false; try { return fs.readFileSync(file, 'utf8') === raw; } catch { return false; } };
        await fsp.writeFile(bak, raw);
        if (await writeAtomicAsync(file, next, unchanged)) {
          let ok = false;
          try { ok = decrypt(JSON.parse(await fsp.readFile(file, 'utf8')).enc) === text; } catch { ok = false; }
          if (!ok) { await fsp.copyFile(bak, file); throw new Error('the new file did not read back from disk'); }
          done++;
        }
        await fsp.rm(bak, { force: true });
      } catch { failed++; /* left in the old format (or put back from .bak): read through the keychain as before */ }
      await sleep(gapMs);
    }
    return report ? { done, failed } : done;
  }

  // [auto-delete chats] A chat another writer on this profile added to the index: never deleted by anything automatic here.
  const isForeign = (id) => foreign.has(id);
  // True when the chat list and projects can be trusted to decide what to delete: the index was read, and not rebuilt this run.
  function trusted() { return !readIndex().degraded && !rebuilt; }
  return { trusted, isForeign, list, has, load, loadAsync, save, saveAsync, drain, projects, saveProject, setProjectFlag, setJobSync, setMainChat, removeProject, projectSnapshot, restoreProject, adoptProject, setProjectPermissions, setProject, moveToProject, restoreProjects, projectOf, lastWords, rename, remove, trash, restore, trashed, touch, setPinned, setArchived, search, current, setCurrent, flush, migrate, upgradeLegacy, newId, clearAll, adopt, usable };
}

// A chat as Markdown, for Export chat. `items` is transcriptFor()'s output.
// `pictureFile(picture)`: where an exported picture lies relative to the .md (null: only named).
function toMarkdown({ title, created, model, usageLine }, items, { pictureFile = null } = {}) {
  const lines = [`# ${cleanTitle(title) || 'Chat'}`, ''];
  const meta = [];
  if (created) meta.push(new Date(created).toISOString().slice(0, 16).replace('T', ' '));
  if (model) meta.push(`Model: ${model}`);
  if (usageLine) meta.push(`Usage: ${usageLine}`);
  if (meta.length) lines.push(`_${meta.join(' · ')}_`, '');
  for (const item of items) {
    lines.push(item.role === 'user' ? '## You' : '## Assistant', '');
    if (item.role === 'assistant' && item.steps) lines.push(`_Used ${item.steps} browser action${item.steps === 1 ? '' : 's'}_`, '');
    if (item.role === 'user' && item.reply) { const quote = require('../ai/reply-quote').markdown(item.reply); if (quote) lines.push(quote, ''); } // [reply] the message it replied to
    if (item.images?.length) lines.push(`_${item.images.length} image${item.images.length === 1 ? '' : 's'} attached (not included)_`, '');
    if (item.text) lines.push(item.role === 'assistant' ? plainScripts(liftRawSvg(tabMarker.toMarkdown(item.text, item.tabs))) : item.text, ''); // (a [[tab:ID]] chip is "Title (address)")
    for (const picture of item.generated || []) {
      const file = pictureFile ? pictureFile(picture) : null;
      const alt = String(picture.alt || 'Generated picture').replace(/[[\]\n]/g, ' ').slice(0, 200);
      lines.push(file ? `![${alt}](${file})` : `_Picture: ${alt} (not included)_`, '');
    }
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

module.exports = { createChatStore, autoTitle, toMarkdown, cleanTitle };
