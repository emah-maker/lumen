// Live voice input: the words appear while the user is still speaking, and there is no limit on how long they can speak.
//
// The page sends the microphone as 16 kHz mono 16-bit PCM, a fraction of a second at a time (renderer/dictation.js). This module
// listens for pauses with a plain loudness check (no model, no AI) and cuts the speech into phrases. The phrase being spoken is
// recognised again every few hundred milliseconds, so its text grows as the words come; when a pause ends the phrase its text is
// final and its audio is dropped. Only the phrase in progress is ever recognised again (at most 24 seconds of audio), so a ten
// minute dictation costs the same per update as a ten second one, and memory stays small. Nothing is written to disk.
//
// The recognition is the injected engine (ai/stt-server.js: whisper.cpp with the model already loaded, on this computer).
// Silence is never sent to it: Whisper invents words ("you", "Thank you.") for quiet audio.
//
// Plain Node, no timers and no Electron: test/units/live-stt-units.js feeds it audio and a fake engine.
const RATE = 16000;
const FRAME = 320; // samples: 20 ms
const FRAME_BYTES = FRAME * 2;
const PREROLL = 15; // frames kept from before the first loud one (300 ms): the start of a word is not clipped
const END_QUIET = 35; // 700 ms of quiet ends a phrase
const KEEP_QUIET = 10; // 200 ms of that quiet stays on the end of the phrase
const MIN_VOICED = 12; // 240 ms of speech: less is a click or a cough, not a phrase
const FIRST_PARTIAL = 30; // 600 ms of speech before the first guess is made
const PARTIAL_STEP = 15; // then a new guess for every 300 ms more
const MAX_FRAMES = 1200; // 24 s: a phrase this long is cut at its quietest moment
const MIN_SAMPLES = Math.round(RATE * 1.1); // whisper.cpp reads nothing under 1 s: shorter phrases are padded with silence
const PROMPT_CHARS = 160; // the end of what was said before is the next phrase's context (spelling, capitals)

// One 20 ms frame of 16-bit PCM -> its loudness, 0..1.
function frameRms(buf) {
  const n = buf.length >> 1;
  if (!n) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) { const v = buf.readInt16LE(i * 2) / 32768; sum += v * v; }
  return Math.sqrt(sum / n);
}

const countTrue = (list) => { let n = 0; for (const v of list) if (v) n++; return n; };
const lastTrue = (list) => { for (let i = list.length - 1; i >= 0; i--) if (list[i]) return i + 1; return 0; };

// deps: { engine: { transcribe(pcm, { locale, prompt }) -> Promise<{ text } | { error }> }, locale?, onText(text) (the whole text so far, each time it changes),
//         onError({ key, params }) (the engine failed: the session is over) }
function createLiveSession({ engine, locale, onText = () => {}, onError = () => {} }) {
  const segs = []; // the phrases, in order: { frames, rms, loud, voiced, lastLoud, quiet, closed, final, text, partialDone }
  let open = null; // the phrase being spoken
  const preroll = []; // the latest frames while no phrase is open
  let rest = Buffer.alloc(0); // a part of a frame not yet complete
  let floor = 0.002; // the room's own noise level, tracked: it falls at once and rises slowly
  let wasLoud = false;
  let busy = false;
  let ended = false; // finish() was called
  let dead = false; // cancelled or failed
  let failure = null;
  let shown = '';
  const waiters = [];

  const newSeg = () => ({ frames: [], rms: [], loud: [], voiced: 0, lastLoud: 0, quiet: 0, closed: false, final: false, text: '', partialDone: 0, gen: 0 });
  const add = (seg, buf, rms, loud) => { seg.frames.push(buf); seg.rms.push(rms); seg.loud.push(loud); };
  const joined = () => segs.map((s) => s.text).filter(Boolean).join(' ').trim();
  function emit() {
    const text = joined();
    if (text === shown) return;
    shown = text;
    try { onText(text); } catch { /* the listener's problem */ }
  }
  const scrub = (seg) => { seg.frames = null; seg.rms = null; seg.loud = null; };

  function frame(buf) {
    const rms = frameRms(buf);
    // (speech has a dip between syllables that snaps the floor back down; it rises about ten times slower while the sound counts as speech,
    // so a steady loud vowel or a long word is never taken for noise)
    floor = Math.max(0.0005, rms < floor ? rms : floor + (rms - floor) * (wasLoud ? 0.0004 : 0.004));
    const loud = rms > (wasLoud ? Math.max(0.008, floor * 2.2) : Math.max(0.012, floor * 3.5));
    wasLoud = loud;
    if (!open) {
      preroll.push({ buf, rms, loud });
      if (preroll.length > PREROLL) preroll.shift();
      if (!loud) return;
      open = newSeg();
      for (const f of preroll) add(open, f.buf, f.rms, f.loud);
      preroll.length = 0;
      open.voiced = countTrue(open.loud);
      open.lastLoud = open.frames.length;
      segs.push(open);
      return;
    }
    add(open, buf, rms, loud);
    if (loud) { open.voiced++; open.lastLoud = open.frames.length; open.quiet = 0; } else open.quiet++;
    if (open.quiet >= END_QUIET) close();
    else if (open.frames.length >= MAX_FRAMES) cut();
  }

  // The open phrase is over: its trailing quiet is trimmed to a short tail, and it waits for its final text (or is dropped if it was only noise).
  function close() {
    const seg = open;
    open = null;
    const trim = seg.quiet - KEEP_QUIET;
    if (trim > 0) { seg.frames.length -= trim; seg.rms.length -= trim; seg.loud.length -= trim; }
    seg.quiet = 0;
    seg.closed = true;
    if (seg.voiced < MIN_VOICED) { segs.splice(segs.indexOf(seg), 1); scrub(seg); }
    emit();
  }

  // A phrase that has gone on for 24 s is split at its quietest moment in the last four seconds; the rest goes on as the next phrase.
  function cut() {
    const seg = open;
    const n = seg.frames.length;
    const from = Math.max(10, n - 200);
    let at = from;
    for (let i = from; i < n; i++) if (seg.rms[i] < seg.rms[at]) at = i;
    const tail = newSeg();
    tail.frames = seg.frames.splice(at + 1);
    tail.rms = seg.rms.splice(at + 1);
    tail.loud = seg.loud.splice(at + 1);
    tail.voiced = countTrue(tail.loud);
    tail.lastLoud = lastTrue(tail.loud);
    let q = 0;
    for (let i = tail.loud.length - 1; i >= 0 && !tail.loud[i]; i--) q++;
    tail.quiet = q;
    seg.voiced = countTrue(seg.loud);
    seg.lastLoud = lastTrue(seg.loud);
    seg.quiet = 0;
    seg.gen++; // (a guess still being made for this phrase was started before the cut: run() drops it)
    seg.partialDone = 0; // (a guess may have heard past the cut: its text is replaced by a final one for the first part only)
    seg.closed = true;
    segs.push(tail);
    open = tail;
    if (seg.voiced < MIN_VOICED) { segs.splice(segs.indexOf(seg), 1); scrub(seg); }
  }

  const pcmOf = (frames) => {
    const pcm = Buffer.concat(frames);
    return pcm.length >= MIN_SAMPLES * 2 ? pcm : Buffer.concat([pcm, Buffer.alloc(MIN_SAMPLES * 2 - pcm.length)]);
  };
  const promptFor = (seg) => {
    const before = [];
    for (const s of segs) { if (s === seg) break; if (s.text) before.push(s.text); }
    return before.join(' ').slice(-PROMPT_CHARS).trim();
  };

  // What to recognise next: a closed phrase's final text first, else a new guess for the phrase in progress.
  function nextJob() {
    for (;;) {
      const seg = segs.find((s) => s.closed && !s.final);
      if (!seg) break;
      if (seg.partialDone >= seg.lastLoud) { seg.final = true; scrub(seg); continue; } // (a guess already heard all of it: same audio, same words)
      return { kind: 'final', seg };
    }
    if (open && open.voiced >= FIRST_PARTIAL && open.lastLoud - open.partialDone >= PARTIAL_STEP) return { kind: 'partial', seg: open };
    return null;
  }

  async function run(job) {
    const seg = job.seg;
    const gen = seg.gen;
    const upto = seg.frames.length;
    const prompt = promptFor(seg);
    let res;
    try { res = await engine.transcribe(pcmOf(seg.frames.slice(0, upto)), { locale, prompt }); } catch (err) { res = { error: { key: 'dictation.error.localRun', params: { detail: String(err?.message || err).slice(0, 120) } } }; }
    if (dead) return;
    if (res?.error) { fatal(res.error); return; }
    if (job.kind === 'partial' && seg.gen !== gen) return; // (the phrase was cut while this guess ran: it heard words that now belong to the next phrase)
    let text = String(res?.text || '').trim();
    if (prompt && text === prompt) text = ''; // (Whisper repeating its context for quiet audio)
    if (job.kind === 'final') { seg.text = text; seg.final = true; scrub(seg); } else if (!seg.final) { seg.text = text; seg.partialDone = Math.max(seg.partialDone, upto); }
    emit();
  }

  function pump() {
    if (busy || dead) return;
    const job = nextJob();
    if (!job) {
      if (ended) { const text = joined(); while (waiters.length) waiters.shift()({ text }); }
      return;
    }
    busy = true;
    run(job).finally(() => { busy = false; pump(); });
  }

  function fatal(error) {
    if (dead) return;
    dead = true;
    failure = error;
    for (const s of segs) if (s.frames) scrub(s);
    open = null;
    try { onError(error); } catch { /* the listener's problem */ }
    while (waiters.length) waiters.shift()({ error });
  }

  // 16 kHz mono 16-bit little-endian PCM, any length at a time.
  function feed(chunk) {
    if (dead || ended || !chunk?.length) return;
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk.buffer ? chunk.buffer : chunk, chunk.byteOffset || 0, chunk.byteLength);
    const data = rest.length ? Buffer.concat([rest, buf]) : buf;
    let at = 0;
    for (; data.length - at >= FRAME_BYTES; at += FRAME_BYTES) frame(Buffer.from(data.subarray(at, at + FRAME_BYTES))); // (copied: the caller's memory is its own)
    rest = Buffer.from(data.subarray(at));
    pump();
  }

  // The recording ended: what is being said is the last phrase. Resolves with all the text, or the engine's error.
  function finish() {
    if (dead) return Promise.resolve({ error: failure || { key: 'dictation.error.cancelled', params: {} } });
    ended = true;
    if (open) close();
    rest = Buffer.alloc(0);
    return new Promise((resolve) => { waiters.push(resolve); pump(); });
  }

  // Dropped: no more recognition, no text, the audio forgotten.
  function cancel() {
    if (dead && !failure) return;
    dead = true;
    for (const s of segs) if (s.frames) scrub(s);
    segs.length = 0;
    open = null;
    preroll.length = 0;
    rest = Buffer.alloc(0);
    while (waiters.length) waiters.shift()({ error: { key: 'dictation.error.cancelled', params: {} } });
  }

  return { feed, finish, cancel, text: () => shown, failed: () => failure };
}

module.exports = { createLiveSession, frameRms, RATE, FRAME, PREROLL, END_QUIET, KEEP_QUIET, MIN_VOICED, FIRST_PARTIAL, PARTIAL_STEP, MAX_FRAMES, MIN_SAMPLES };
