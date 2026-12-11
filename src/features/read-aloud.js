// Read aloud with a natural voice, the main process's side (ai/local-tts.js downloads Kokoro, ai/tts-engine.js runs it in its own process):
// the answer to "which voice does this press use", the audio stream to the chat's Read aloud button and to Reader's Listen, and the article
// of the tab for "read the page aloud". Built on the first press of Read aloud or Listen; nothing here is loaded at start-up.
//
// Three kinds of caller. The chat pages (the sidebar and lumen://chat) use the tts:* channels (main.js): they ask for the mode, then for a
// speak and hear its audio as tts:event messages (Float32 PCM). Reader mode has no preload, so it asks with a logged line
// (features/page-tools.js readerSignal) and hears back through window.lumenReaderTts.event(...) (audio as base64). Both end up in start().
//
// Which voice: Settings → Read aloud voices (readAloudVoices): auto (natural where the computer can run it), natural, or system (the computer's
// own voices: speechSynthesis in the page). The first press on a computer that could download it asks once ('ask') and the answer is
// saved. English text only: the Kokoro voices here are English ones, so another language reads with the computer's voices.
const fs = require('fs');
const path = require('path');

const MAX_CHUNKS = 800;
const MAX_CHARS = 1500; // one piece of text
const MAX_TOTAL = 400000;
const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
const WORLD = 1002; // the isolated world page-tools.js uses to read an article

// deps: { dir (the profile's text-to-speech folder), setting() -> 'auto' | 'natural' | 'system', setSetting(value), locale() -> 'en-US', fetchImpl,
//         readerPrefs() -> { voice, rate }, pageContents(event) -> webContents | null (the tab "the page" is), extractArticle(wc) -> { title, content } | null,
//         pageKind(url) -> 'reader' | ..., test (bool: a stand-in engine may be set in global.__tts) }
function create(deps) {
  let localInstance = null;
  let engineInstance = null;
  const fake = () => (deps.test && global.__tts ? global.__tts : null);
  const L = () => require('../ai/local-tts');
  const NOT_HERE = { // (tests that do not bring a stand-in voice: it is not offered, so Read aloud and Listen use the computer's voices as before)
    status: () => ({ supported: false, ready: false, bytesNeeded: 0, downloading: false, progress: { done: 0, total: 0 } }),
    install: () => Promise.reject(Object.assign(new Error('unsupported'), { key: 'readAloud.error.unsupported' })), files: () => null, onProgress: () => () => {},
  };
  const local = () => {
    if (fake()) return fake().local;
    if (deps.test) return NOT_HERE;
    localInstance ??= L().createLocalTts({ dir: deps.dir, fetchImpl: deps.fetchImpl });
    return localInstance;
  };
  const engine = () => {
    if (fake()) return fake().engine;
    if (!engineInstance) {
      engineInstance = require('../ai/tts-engine').createTtsEngine({ prepare: async () => { await local().install(); return local().files(); } });
    }
    return engineInstance;
  };
  const english = (lang) => (lang ? /^en(?:[-_]|$)/i.test(String(lang)) : /^en(?:[-_]|$)/i.test(String(deps.locale() || 'en')));
  const settingValue = () => { const v = deps.setting(); return v === 'natural' || v === 'system' ? v : 'auto'; };

  // What a press of Read aloud or Listen should do for text in `lang` (the UI's language when empty).
  function status(lang = '') {
    const s = local().status();
    const mode = L().chooseMode({ setting: settingValue(), supported: s.supported, ready: s.ready, english: english(lang) });
    const prefs = deps.readerPrefs?.() || {};
    return {
      mode, setting: settingValue(), supported: s.supported, ready: s.ready, bytesNeeded: s.bytesNeeded, downloading: s.downloading,
      voice: prefs.voice || L().DEFAULT_VOICE, rate: prefs.rate || 1,
      voices: s.supported ? L().VOICES.map(({ value, label }) => ({ value, label })) : [],
    };
  }

  // The answer to the first-press question: 'natural' (download it) or 'system'. Saved; the next press does not ask.
  async function choose(answer) {
    if (answer !== 'natural' && answer !== 'system') return status();
    await deps.setSetting(answer);
    return status();
  }

  const cleanRequest = (req) => {
    if (!req || !Array.isArray(req.chunks) || !req.chunks.length || req.chunks.length > MAX_CHUNKS) return null;
    const chunks = req.chunks.map((c) => String(c ?? '').slice(0, MAX_CHARS)).filter((c) => c.trim());
    if (!chunks.length || chunks.join('').length > MAX_TOTAL) return null;
    const sid = L().sidFor(req.voice) ?? L().sidFor(L().DEFAULT_VOICE);
    const speed = SPEEDS.includes(Number(req.speed)) ? Number(req.speed) : 1;
    return { chunks, sid, speed };
  };

  // Makes the audio for `req` and hands each event to send(payload): { type: 'preparing' | 'progress' | 'chunk' | 'done' | 'error', ... }.
  // Downloads the voice first when it is not there. Returns { id, cancel() }.
  let nextId = 1;
  function start(req, send) {
    const clean = cleanRequest(req);
    const id = nextId++;
    const emit = (payload) => { try { send({ id, ...payload }); } catch { /* the page is gone */ } };
    if (!clean) { setImmediate(() => emit({ type: 'error', key: 'readAloud.error.engine', message: 'nothing to read' })); return { id, cancel() {} }; }
    let live = true;
    let handle = null;
    const t0 = Date.now();
    let first = true;
    const begin = () => {
      if (!live) return;
      handle = engine().speak(clean, {
        onChunk: (c) => { if (!live) return; if (first) { first = false; emit({ type: 'first', ms: Date.now() - t0, chunkMs: c.ms }); } emit({ type: 'chunk', index: c.index, samples: c.samples, sampleRate: c.sampleRate, ms: c.ms }); },
        onDone: (d) => { if (live) { live = false; emit({ type: 'done', cancelled: d.cancelled }); } },
        onError: (e) => { if (live) { live = false; emit({ type: 'error', key: e.key || 'readAloud.error.engine', message: e.message }); } },
      });
    };
    const s = local().status();
    if (s.ready) begin();
    else {
      emit({ type: 'preparing', bytesNeeded: s.bytesNeeded });
      const off = local().onProgress((p) => { if (live) emit({ type: 'progress', done: p.done, total: p.total }); });
      local().install().then(() => { off(); begin(); }, (err) => { off(); if (live) { live = false; emit({ type: 'error', key: err?.key || 'readAloud.error.download', message: String(err?.message || err).slice(0, 160) }); } });
    }
    return { id, cancel() { if (!live) return; live = false; try { handle?.cancel(); } catch { /* gone */ } emit({ type: 'done', cancelled: true }); } };
  }

  // ---- the chat pages: tts:* channels
  const sessions = new Map(); // webContents id -> { id, cancel }
  const hooked = new WeakSet();
  const cancelFor = (wc) => { const s = sessions.get(wc.id); sessions.delete(wc.id); s?.cancel(); };
  function hook(wc) {
    if (hooked.has(wc)) return;
    hooked.add(wc);
    wc.once('destroyed', () => { const s = sessions.get(wc.id); sessions.delete(wc.id); try { s?.cancel(); } catch { /* gone */ } });
  }
  function speak(event, req) {
    const wc = event.sender;
    cancelFor(wc);
    hook(wc);
    const session = start(req, (payload) => { if (!wc.isDestroyed()) wc.send('tts:event', payload); });
    sessions.set(wc.id, session);
    return { id: session.id };
  }
  function cancel(event, id) {
    const s = sessions.get(event.sender.id);
    if (s && (id == null || s.id === id)) cancelFor(event.sender);
  }

  // ---- "read the page": the article of a tab, as paragraphs
  const articleLib = () => ({ src: fs.readFileSync(path.join(__dirname, '..', 'ai', 'tts-text.js'), 'utf8') });
  async function pageBlocks(event) {
    const wc = deps.pageContents?.(event);
    if (!wc || wc.isDestroyed()) return null;
    try {
      if (deps.pageKind?.(wc.getURL()) === 'reader') {
        const blocks = await wc.executeJavaScript('window.lumenReaderTts ? window.lumenReaderTts.collect() : []');
        return Array.isArray(blocks) && blocks.length ? { title: String(blocks[0] || ''), blocks: blocks.map(String), lang: await wc.executeJavaScript('document.documentElement.lang || ""') } : null;
      }
      const article = await deps.extractArticle(wc);
      if (!article?.content) return null;
      const code = `${articleLib().src}\n;(() => { const d = new DOMParser().parseFromString(${JSON.stringify(String(article.content))}, 'text/html'); return window.lumenTtsText.blocksOf(d.body); })()`;
      const blocks = await wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]);
      if (!Array.isArray(blocks) || !blocks.length) return null;
      return { title: String(article.title || ''), blocks: [article.title || '', ...blocks.map(String)].filter((b) => b.trim()), lang: String(article.lang || '') };
    } catch { return null; }
  }
  async function pageText(event) {
    const page = await pageBlocks(event);
    if (!page) return null;
    const chunks = require('../ai/tts-text').chunkBlocks(page.blocks).map((c) => c.text);
    return chunks.length ? { title: page.title, chunks, english: english(page.lang) } : null;
  }

  // ---- Reader mode (no preload): a logged line in, window.lumenReaderTts.event(...) back
  const reader = new WeakMap(); // webContents -> { session, chunks: [{ text, block }] }
  const toBase64 = (samples) => Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString('base64');
  const push = (wc, obj) => { if (!wc.isDestroyed()) wc.executeJavaScript(`window.lumenReaderTts && window.lumenReaderTts.event(${JSON.stringify(obj)})`).catch(() => {}); };
  function readerStop(wc) { const r = reader.get(wc); if (r?.session) { r.session.cancel(); r.session = null; } }
  // What the Reader page is told when it opens: the mode, whether the voice is there, and the voices to pick from.
  function readerInfo(lang) {
    const s = status(lang);
    return { mode: s.mode, ready: s.ready, bytesNeeded: s.bytesNeeded, voices: s.voices, setting: s.setting };
  }
  async function readerSignal(wc, line) {
    if (line === 'tts-stop') { readerStop(wc); return; }
    if (line === 'tts-choice natural' || line === 'tts-choice system') { await deps.setSetting(line.slice(11)); push(wc, { type: 'choice', ...readerInfo('') }); return; }
    if (!line.startsWith('tts-start ') || line.length > 400) return;
    let req;
    try { req = JSON.parse(line.slice(10)); } catch { return; }
    const lang = typeof req?.lang === 'string' ? req.lang.slice(0, 20) : '';
    const info = readerInfo(lang);
    if (info.mode !== 'natural') { push(wc, { type: info.mode === 'ask' ? 'ask' : 'system', ...info }); return; }
    readerStop(wc);
    if (!hooked.has(wc)) { hooked.add(wc); wc.on('did-start-navigation', (d) => { if (d.isMainFrame && !d.isSameDocument) readerStop(wc); }); wc.once('destroyed', () => readerStop(wc)); }
    let r = reader.get(wc);
    if (!r || req.fresh === true) {
      let blocks = [];
      try { blocks = await wc.executeJavaScript('window.lumenReaderTts ? window.lumenReaderTts.collect() : []'); } catch { blocks = []; }
      const chunks = require('../ai/tts-text').chunkBlocks(Array.isArray(blocks) ? blocks.map(String) : []);
      r = { session: null, chunks };
      reader.set(wc, r);
      push(wc, { type: 'chunks', blocks: chunks.map((c) => c.block), from: 0 });
    }
    const from = Number.isInteger(req.fromBlock) ? r.chunks.findIndex((c) => c.block >= req.fromBlock) : Math.max(0, Number(req.from) || 0);
    const rest = from < 0 ? [] : r.chunks.slice(from);
    if (!rest.length) { push(wc, { type: 'done', cancelled: false }); return; }
    const voice = typeof req.voice === 'string' ? req.voice : '';
    r.session = start({ chunks: rest.map((c) => c.text), voice, speed: req.speed }, (p) => {
      if (p.type === 'chunk') push(wc, { type: 'chunk', index: from + p.index, b64: toBase64(p.samples), sampleRate: p.sampleRate });
      else if (p.type === 'first') push(wc, { type: 'first', ms: p.ms });
      else if (p.type === 'done') { if (!p.cancelled) push(wc, { type: 'done' }); }
      else push(wc, p);
    });
  }

  const stopAll = () => { try { engineInstance?.stop(); } catch { /* gone */ } };
  return { status, choose, speak, cancel, pageText, readerInfo, readerSignal, start, stopAll, local, engine, english };
}

module.exports = { create, SPEEDS };
