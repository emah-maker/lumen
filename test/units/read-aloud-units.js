// The main process's side of Read aloud (src/features/read-aloud.js), with a stand-in voice engine and installer: which voice a press uses, the
// first-press answer saved, the audio events in order (with the download first when it is missing), a request refused when it is not a list of
// text, cancel, and Reader mode's logged-line protocol (ask, natural, start from a paragraph, stop).
const { create } = require('../../src/features/read-aloud');

let failures = 0;
const check = (label, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`);
};
const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (fn, ms = 2000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await tick(5); } return false; };

// A stand-in installer and engine, set where the feature looks for them in tests (global.__tts).
function rig({ ready = false, supported = true, setting = 'auto', locale = 'en-US', installFails = null } = {}) {
  const state = { ready, supported, setting, installs: 0, speaks: [], cancelled: [] };
  let listeners = [];
  const local = {
    status: () => ({ supported: state.supported, ready: state.ready, bytesNeeded: state.ready ? 0 : 350e6, downloading: false, progress: { done: 0, total: 0 } }),
    install: async () => {
      state.installs++;
      if (installFails) throw installFails;
      for (const done of [100, 350]) { for (const fn of listeners) fn({ phase: 'download', done, total: 350 }); await tick(2); }
      state.ready = true;
    },
    files: () => null,
    onProgress: (fn) => { listeners.push(fn); return () => { listeners = listeners.filter((x) => x !== fn); }; },
  };
  const engine = {
    speak: (req, handlers) => {
      state.speaks.push(req);
      let live = true;
      (async () => {
        for (let i = 0; i < req.chunks.length && live; i++) { await tick(3); if (live) handlers.onChunk({ index: i, samples: new Float32Array([req.sid, req.speed, i]), sampleRate: 24000, ms: 5 }); }
        if (live) handlers.onDone({ cancelled: false });
      })();
      return { cancel() { if (live) { live = false; state.cancelled.push(req.chunks.length); handlers.onDone({ cancelled: true }); } } };
    },
    stop() {},
  };
  global.__tts = { local, engine };
  const feature = create({
    dir: '/unused', test: true, setting: () => state.setting, setSetting: async (v) => { state.setting = v; }, locale: () => locale,
    readerPrefs: () => ({ voice: state.voice || '', rate: state.rate || 1 }), pageContents: () => null, extractArticle: async () => null, pageKind: () => '',
  });
  return { feature, state };
}
const sender = () => { const sent = []; const wc = { id: Math.floor(Math.random() * 1e6), isDestroyed: () => false, send: (ch, p) => sent.push([ch, p]), once() {} }; return { wc, sent, event: { sender: wc } }; };

(async () => {
  // ---- which voice
  {
    const { feature, state } = rig();
    check('automatic, not downloaded, English UI: ask once', feature.status().mode === 'ask' && feature.status().voices.length === 28);
    state.ready = true;
    check('automatic, downloaded: natural', feature.status().mode === 'natural');
    state.setting = 'system';
    check('system: the computer\'s voices', feature.status().mode === 'system');
    state.setting = 'natural';
    state.ready = false;
    check('natural, not downloaded: natural (it downloads at the press)', feature.status().mode === 'natural');
    state.supported = false;
    check('an unsupported computer: the computer\'s voices, and no voice list', feature.status().mode === 'system' && feature.status().voices.length === 0);
  }
  {
    const { feature } = rig({ ready: true, locale: 'fr-FR' });
    check('a French UI uses the computer\'s voices', feature.status().mode === 'system');
    check('...but English text (Reader\'s article language) can use the natural one', feature.status('en-GB').mode === 'natural' && feature.status('de').mode === 'system');
  }
  {
    const { feature, state } = rig();
    await feature.choose('natural');
    check('the first-press answer is saved (natural)', state.setting === 'natural' && feature.status().mode === 'natural');
    await feature.choose('system');
    check('...and the other answer (system)', state.setting === 'system' && feature.status().mode === 'system');
    await feature.choose('whatever');
    check('...anything else changes nothing', state.setting === 'system');
  }

  // ---- speak: events in order, the download first when it is missing
  {
    const { feature, state } = rig({ ready: true });
    const events = [];
    feature.start({ chunks: ['One.', 'Two.', 'Three.'], voice: 'kokoro:am_adam', speed: 1.5 }, (p) => events.push(p));
    await until(() => events.some((e) => e.type === 'done'));
    const types = events.map((e) => e.type);
    check('events: first, then each chunk in order, then done', types.join() === 'first,chunk,chunk,chunk,done', types.join());
    check('every event carries the same id; chunks keep their index and audio', new Set(events.map((e) => e.id)).size === 1 && events.filter((e) => e.type === 'chunk').map((e) => e.index).join() === '0,1,2' && events.find((e) => e.type === 'chunk').samples instanceof Float32Array);
    check('the voice and speed reach the engine (Adam is sid 11)', state.speaks[0].sid === 11 && state.speaks[0].speed === 1.5);
    check('no download when it is already there', state.installs === 0 && !types.includes('preparing'));
    feature.start({ chunks: ['A.'], voice: 'Microsoft Zira', speed: 3 }, () => {});
    await tick(30);
    check('a computer voice name or a speed that is not offered falls back to Heart at 1x', state.speaks[1].sid === 3 && state.speaks[1].speed === 1);
  }
  {
    const { feature, state } = rig({ ready: false });
    const events = [];
    feature.start({ chunks: ['Hello.'], voice: 'kokoro:af_heart', speed: 1 }, (p) => events.push(p));
    await until(() => events.some((e) => e.type === 'done'));
    const types = events.map((e) => e.type);
    check('missing voice: preparing and progress first, then the audio', types[0] === 'preparing' && events[0].bytesNeeded === 350e6 && types.includes('progress') && types.indexOf('chunk') > types.lastIndexOf('progress') && state.installs === 1, types.join());
  }
  {
    const { feature } = rig({ ready: false, installFails: Object.assign(new Error('checksum mismatch'), { key: 'readAloud.error.checksum' }) });
    const events = [];
    feature.start({ chunks: ['Hello.'] }, (p) => events.push(p));
    await until(() => events.some((e) => e.type === 'error'));
    const err = events.find((e) => e.type === 'error');
    check('a failed download is an error event with the checksum key (the page says so, then uses the computer\'s voices)', err && err.key === 'readAloud.error.checksum' && !events.some((e) => e.type === 'chunk'), JSON.stringify(err));
  }
  {
    const { feature } = rig({ ready: true });
    const bad = [null, {}, { chunks: [] }, { chunks: 'text' }, { chunks: Array.from({ length: 801 }, () => 'x') }, { chunks: ['   ', ''] }, { chunks: ['x'.repeat(1000)].concat(Array.from({ length: 450 }, () => 'y'.repeat(1000))) }];
    const results = [];
    for (const req of bad) { const events = []; feature.start(req, (p) => events.push(p)); await tick(15); results.push(events.some((e) => e.type === 'error')); }
    check('a request that is not a sensible list of text is refused with an error event', results.every(Boolean), JSON.stringify(results));
  }
  {
    const { feature, state } = rig({ ready: true });
    const events = [];
    const h = feature.start({ chunks: Array.from({ length: 20 }, (_, i) => `Piece ${i}.`) }, (p) => events.push(p));
    await until(() => events.filter((e) => e.type === 'chunk').length >= 2);
    h.cancel();
    const n = events.filter((e) => e.type === 'chunk').length;
    await tick(80);
    check('cancel: a cancelled done, the engine told, no more chunks', events.at(-1).type === 'done' && events.at(-1).cancelled === true && state.cancelled.length === 1 && events.filter((e) => e.type === 'chunk').length === n, `${n} ${events.filter((e) => e.type === 'chunk').length}`);
  }

  // ---- the chat pages: tts:event messages, one speak per window
  {
    const { feature } = rig({ ready: true });
    const a = sender();
    const first = feature.speak(a.event, { chunks: Array.from({ length: 15 }, (_, i) => `Piece ${i}.`) });
    await until(() => a.sent.length >= 2);
    const second = feature.speak(a.event, { chunks: ['Next.'] });
    await until(() => a.sent.some(([, p]) => p.id === second.id && p.type === 'done'));
    check('speak sends tts:event messages tagged with the id it returned', a.sent.every(([ch]) => ch === 'tts:event') && a.sent.some(([, p]) => p.id === first.id && p.type === 'chunk'));
    check('a second speak from the same window cancels the first', a.sent.some(([, p]) => p.id === first.id && p.type === 'done' && p.cancelled === true) && first.id !== second.id);
    const before = a.sent.length;
    feature.cancel(a.event, second.id);
    await tick(20);
    check('cancel of a speak that has ended is harmless', a.sent.length === before);
  }

  // ---- Reader mode: a logged line in, executeJavaScript out
  {
    const { feature, state } = rig({ ready: true });
    const calls = [];
    const wc = {
      id: 7, isDestroyed: () => false, on() {}, once() {},
      executeJavaScript: async (code) => { calls.push(code); return /collect/.test(code) ? ['A title for the page', 'First paragraph of the article. It has two sentences.', 'Second paragraph.'] : undefined; },
    };
    const pushed = () => calls.filter((c) => c.includes('lumenReaderTts.event')).map((c) => JSON.parse(c.slice(c.indexOf('event(') + 6, c.lastIndexOf(')'))));
    await feature.readerSignal(wc, `tts-start ${JSON.stringify({ from: 0, fresh: true, voice: 'kokoro:af_heart', speed: 1, lang: 'en' })}`);
    await until(() => pushed().some((e) => e.type === 'done'));
    const ev = pushed();
    const chunks = ev.find((e) => e.type === 'chunks');
    check('Reader: the chunks event maps each piece to its paragraph', chunks && chunks.blocks.join() === '0,1,2', JSON.stringify(chunks));
    const audio = ev.filter((e) => e.type === 'chunk');
    check('...then each piece\'s audio as base64 Float32, indexed from 0', audio.length === chunks.blocks.length && audio.map((a) => a.index).join() === audio.map((_, i) => i).join() && Buffer.from(audio[0].b64, 'base64').length === 12 && audio[0].sampleRate === 24000, JSON.stringify(audio[0]));
    check('...and done once', ev.filter((e) => e.type === 'done').length === 1);
    calls.length = 0;
    await feature.readerSignal(wc, `tts-start ${JSON.stringify({ from: 0, fromBlock: 2, voice: '', speed: 1.25, lang: 'en' })}`);
    await until(() => pushed().some((e) => e.type === 'done'));
    const again = pushed().filter((e) => e.type === 'chunk');
    check('Reader: starting from a paragraph reads only from there, at the new speed, with indexes continuing from its piece', again.length === 1 && again[0].index === chunks.blocks.length - 1 && state.speaks.at(-1).chunks.join() === 'Second paragraph.' && state.speaks.at(-1).speed === 1.25, JSON.stringify(again));
    calls.length = 0;
    await feature.readerSignal(wc, `tts-start ${JSON.stringify({ from: 0, fresh: true, voice: '', speed: 1, lang: 'en' })}`);
    await tick(3);
    const cancelledBefore = state.cancelled.length;
    await feature.readerSignal(wc, 'tts-stop');
    check('Reader: tts-stop cancels the speech', state.cancelled.length === cancelledBefore + 1);
    check('Reader: a line that is too long or not JSON is ignored', await (async () => { const n = calls.length; await feature.readerSignal(wc, `tts-start ${'x'.repeat(500)}`); await feature.readerSignal(wc, 'tts-start {nope'); return calls.length === n; })());
  }
  {
    const { feature, state } = rig({ ready: false });
    const calls = [];
    const wc = { id: 8, isDestroyed: () => false, on() {}, once() {}, executeJavaScript: async (code) => { calls.push(code); return []; } };
    const pushed = () => calls.filter((c) => c.includes('lumenReaderTts.event')).map((c) => JSON.parse(c.slice(c.indexOf('event(') + 6, c.lastIndexOf(')'))));
    await feature.readerSignal(wc, `tts-start ${JSON.stringify({ from: 0, fresh: true, lang: 'en' })}`);
    check('Reader, first press: the page is asked to offer the choice (nothing is downloaded)', pushed().some((e) => e.type === 'ask' && e.bytesNeeded === 350e6) && state.installs === 0, JSON.stringify(pushed()));
    await feature.readerSignal(wc, 'tts-choice system');
    check('Reader: the answer is saved and the page told', state.setting === 'system' && pushed().some((e) => e.type === 'choice' && e.mode === 'system'));
    calls.length = 0;
    await feature.readerSignal(wc, `tts-start ${JSON.stringify({ from: 0, fresh: true, lang: 'en' })}`);
    check('Reader: with system chosen, a press is told to use the computer\'s voices', pushed().some((e) => e.type === 'system') && state.speaks.length === 0);
    const info = feature.readerInfo('en');
    check('Reader\'s opening info: mode, voices and setting', info.mode === 'system' && info.voices.length === 28 && info.setting === 'system');
  }

  delete global.__tts;
  process.exit(failures ? 1 : 0);
})();
