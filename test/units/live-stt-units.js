// Live voice input's engine (src/ai/live-stt.js), pure Node: audio goes in a fraction of a second at a time and a fake
// recogniser stands in for whisper.cpp. Checked: silence and clicks are never sent to the recogniser, the text grows while
// the speech goes on, a pause ends a phrase and the next phrase starts from its own audio (so the cost of an update does not
// grow with the length of the dictation), a continuous monologue is cut at its quietest moment, the last words are flushed
// when the recording stops, one failure ends the session once, cancel forgets everything, and the audio's chunking never
// changes the result. No AI and no timers: the session is driven by the audio it is fed.
const L = require('../../src/ai/live-stt');

let failures = 0;
const check = (label, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`);
};
const settle = () => new Promise((r) => setImmediate(r));

// 16 kHz mono 16-bit PCM: `seconds` of a 220 Hz tone at `amp` (0..1) as stand-in speech, or silence.
const tone = (seconds, amp = 0.2) => {
  const n = Math.round(16000 * seconds);
  const b = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / 16000) * amp * 32767), i * 2);
  return b;
};
// Speech-like: the tone with a 40 ms dip every 250 ms (the gap between syllables), which a real voice always has.
const speech = (seconds, amp = 0.2) => {
  const b = tone(seconds, amp);
  for (let at = 0; at < b.length; at += 8000) b.fill(0, at + 4800, Math.min(b.length, at + 4800 + 1280));
  return b;
};
const quiet = (seconds) => Buffer.alloc(Math.round(16000 * seconds) * 2);
const secondsOf = (buf) => buf.length / 32000;

// A recogniser that records what it is asked and answers `say(call)`; each answer takes a turn of the event loop.
function fakeEngine(say = (c) => `words${c.n}`) {
  const calls = [];
  const engine = {
    calls,
    async transcribe(pcm, opts) {
      const call = { n: calls.length + 1, seconds: secondsOf(pcm), bytes: pcm.length, prompt: opts?.prompt || '', locale: opts?.locale };
      calls.push(call);
      await settle();
      const out = say(call);
      return out instanceof Error ? { error: { key: 'dictation.error.localRun', params: { detail: out.message } } } : { text: out };
    },
  };
  return engine;
}

// Feeds audio in `step`-second pieces, letting the recogniser run between them (as real time would).
async function feed(session, audio, step = 0.1) {
  const size = Math.round(16000 * step) * 2;
  for (let at = 0; at < audio.length; at += size) { session.feed(audio.subarray(at, at + size)); await settle(); await settle(); }
}
const make = (engine, extra = {}) => {
  const texts = [];
  const errors = [];
  const session = L.createLiveSession({ engine, locale: 'en-US', onText: (t) => texts.push(t), onError: (e) => errors.push(e), ...extra });
  return { session, texts, errors };
};

(async () => {
  // ---- silence and noise are never recognised
  {
    const eng = fakeEngine();
    const { session, texts } = make(eng);
    await feed(session, quiet(5));
    const res = await session.finish();
    check('only silence: empty text, and the recogniser was never asked (nothing invented)', res.text === '' && eng.calls.length === 0 && !texts.length, JSON.stringify({ res, calls: eng.calls.length }));
  }
  {
    const eng = fakeEngine();
    const { session } = make(eng);
    await feed(session, Buffer.concat([quiet(1), tone(0.1), quiet(2)]));
    const res = await session.finish();
    check('a click (100 ms) is not a phrase: nothing recognised', res.text === '' && eng.calls.length === 0, JSON.stringify({ res, calls: eng.calls.length }));
  }
  {
    const eng = fakeEngine();
    const { session } = make(eng);
    await feed(session, Buffer.concat([quiet(0.5), tone(4, 0.004), quiet(1)])); // hiss at -48 dBFS: under the speech level
    const res = await session.finish();
    check('very quiet hiss is not speech', res.text === '' && eng.calls.length === 0, JSON.stringify({ res, calls: eng.calls.length }));
  }

  // ---- one phrase: the text grows while it is spoken
  {
    const eng = fakeEngine((c) => `heard ${Math.round(c.seconds)} s`);
    const { session, texts } = make(eng);
    await feed(session, Buffer.concat([quiet(0.5), tone(0.45)]));
    check('before 600 ms of speech nothing is guessed', eng.calls.length === 0, JSON.stringify(eng.calls));
    await feed(session, tone(2.5));
    const during = eng.calls.length;
    check('while the speech goes on, the recogniser is asked again and again', during >= 3, `calls ${during}`);
    check('the text grows as it goes: updates arrive before the recording stops', texts.length >= 3 && texts.at(-1).startsWith('heard'), JSON.stringify(texts));
    check('every request is padded to the 1.1 s whisper.cpp needs', eng.calls.every((c) => c.bytes >= L.MIN_SAMPLES * 2), JSON.stringify(eng.calls.map((c) => c.bytes)));
    const before = eng.calls.length;
    await feed(session, quiet(1));
    const res = await session.finish();
    check('after the pause the phrase is final: its text is what the recogniser said last', res.text === texts.at(-1) && res.text === `heard ${Math.round(eng.calls.at(-1).seconds)} s`, JSON.stringify({ res, texts: texts.slice(-2) }));
    check('a guess that already heard all of the phrase is not asked again after the pause (at most one more request)', eng.calls.length - before <= 1, `before ${before}, after ${eng.calls.length}`);
  }

  // ---- phrases: a pause ends one, the next starts from its own audio and carries the words before it as context
  {
    const eng = fakeEngine((c) => (c.prompt ? 'and then close it' : 'Open my calendar'));
    const { session, texts } = make(eng);
    await feed(session, Buffer.concat([quiet(0.3), tone(2), quiet(1.2), tone(2), quiet(1.2)]));
    const res = await session.finish();
    check('two phrases join in order with a space', res.text === 'Open my calendar and then close it', JSON.stringify(res));
    const second = eng.calls.filter((c) => c.prompt);
    check('the second phrase is asked with the end of the first as its prompt', second.length >= 1 && second.every((c) => c.prompt === 'Open my calendar'), JSON.stringify(eng.calls.map((c) => c.prompt)));
    check('the second phrase\'s requests hold only its own audio (the first phrase is not recognised again)', eng.calls.filter((c) => c.prompt).every((c) => c.seconds < 3), JSON.stringify(eng.calls.map((c) => Math.round(c.seconds * 10) / 10)));
    check('the live text never drops the first phrase while the second is spoken', texts.every((t, i) => i === 0 || !texts[i - 1].startsWith('Open my calendar') || t.startsWith('Open my calendar')), JSON.stringify(texts));
  }

  // ---- no limit on how long: the cost of an update stays flat
  {
    const eng = fakeEngine((c) => `p${c.n}`);
    const { session } = make(eng);
    const phrase = Buffer.concat([tone(3), quiet(1)]);
    for (let i = 0; i < 20; i++) await feed(session, phrase); // 80 seconds, 20 phrases
    const res = await session.finish();
    const longest = Math.max(...eng.calls.map((c) => c.seconds));
    check('80 seconds in 20 phrases: no request holds more than one phrase', longest < 4.5, `longest ${longest}`);
    check('all 20 phrases come back (nothing is dropped as the dictation gets long)', res.text.split(' ').length >= 20, res.text);
  }
  {
    const eng = fakeEngine((c) => `w${c.n}`);
    const { session } = make(eng);
    await feed(session, speech(70), 0.25); // one breath: 70 seconds without a pause (only the dips between syllables)
    const res = await session.finish();
    const longest = Math.max(...eng.calls.map((c) => c.seconds));
    check('70 seconds without a pause: cut so no request holds more than about 24 s', longest <= 25, `longest ${longest}`);
    check('…and the pieces all come back as text', res.text.split(' ').length >= 3, res.text);
  }

  // a guess for the open phrase is still running when the phrase is cut at 24 s: its words (they include the next phrase's)
  // must not become the first part's final text, or the end of the sentence appears twice
  {
    let release;
    const gate = new Promise((r) => { release = r; });
    let held = 0;
    const eng = {
      calls: [],
      async transcribe(pcm) {
        const seconds = secondsOf(pcm);
        eng.calls.push(seconds);
        await settle();
        if (seconds > 22 && !held) { held = seconds; await gate; return { text: 'STALE-GUESS-OF-THE-WHOLE-RUN' }; }
        return { text: `part${Math.round(seconds)}` };
      },
    };
    const { session } = make(eng);
    await feed(session, speech(23.5), 0.25);
    check('(setup) a guess over 22 s of speech is in flight before the cut', held > 22, String(held));
    await feed(session, speech(4), 0.25); // crosses 24 s: the phrase is cut while that guess is out
    release();
    await settle(); await settle();
    const res = await session.finish();
    check('a guess in flight across a cut is dropped: its text never reaches the result', !res.text.includes('STALE'), JSON.stringify(res));
    check('…and the first part is recognised on its own audio (a final request after the cut)', eng.calls.length > 2 && res.text.length > 0, JSON.stringify(eng.calls));
  }

  {
    const eng = fakeEngine(() => 'aaah');
    const { session } = make(eng);
    await feed(session, Buffer.concat([tone(20), quiet(1)]), 0.25); // a steady loud note for 20 s: still speech, not noise
    const res = await session.finish();
    check('a steady loud sound for 20 s is not mistaken for background noise', res.text === 'aaah' && eng.calls.length >= 1 && Math.max(...eng.calls.map((c) => c.seconds)) > 15, JSON.stringify({ res, longest: Math.max(0, ...eng.calls.map((c) => c.seconds)) }));
  }

  // ---- stopping flushes the last words
  {
    const eng = fakeEngine(() => 'still talking');
    const { session } = make(eng);
    await feed(session, Buffer.concat([quiet(0.3), tone(0.9)])); // stopped 0.9 s into a phrase, before any pause
    const res = await session.finish();
    check('stop in the middle of a phrase: the words so far are recognised and returned', res.text === 'still talking' && eng.calls.length >= 1, JSON.stringify({ res, calls: eng.calls.length }));
  }
  {
    const eng = fakeEngine(() => 'x');
    const { session } = make(eng);
    const res = await session.finish();
    check('stop with nothing said: empty text', res.text === '' && eng.calls.length === 0);
  }

  // ---- chunking does not change the result
  {
    const audio = Buffer.concat([quiet(0.4), tone(2.2), quiet(1.1), tone(1.6), quiet(1)]);
    const run = async (chunk) => {
      const eng = fakeEngine((c) => `n${Math.round(c.seconds)}`);
      const { session } = make(eng);
      for (let at = 0; at < audio.length; at += chunk) { session.feed(audio.subarray(at, at + chunk)); await settle(); await settle(); }
      return (await session.finish()).text;
    };
    const a = await run(3200);
    const b = await run(777); // odd sizes: frames straddle the pieces
    const c = await run(641);
    check('the same audio in 100 ms pieces, 777-byte pieces and 641-byte pieces gives the same two phrases', a.split(' ').length === 2 && a === b && b === c, JSON.stringify({ a, b, c }));
  }

  // ---- context echo, failure, cancel
  {
    const eng = fakeEngine((c) => (c.prompt ? c.prompt : 'First part'));
    const { session } = make(eng);
    await feed(session, Buffer.concat([tone(2), quiet(1.2), tone(2), quiet(1.2)]));
    const res = await session.finish();
    check('a recogniser that only repeats its context says nothing for the second phrase (no doubled words)', res.text === 'First part', res.text);
  }
  {
    const eng = fakeEngine((c) => (c.n >= 2 ? new Error('the speech server stopped') : 'fine'));
    const { session, errors } = make(eng);
    await feed(session, Buffer.concat([tone(3), quiet(1)]));
    const res = await session.finish();
    const calls = eng.calls.length;
    await feed(session, tone(2));
    check('a failure ends the session once and finish() reports it', errors.length === 1 && errors[0].key === 'dictation.error.localRun' && res.error?.key === 'dictation.error.localRun', JSON.stringify({ errors, res }));
    check('after a failure the recogniser is not asked again', eng.calls.length === calls, `${calls} -> ${eng.calls.length}`);
  }
  {
    const eng = fakeEngine();
    const { session, texts } = make(eng);
    await feed(session, tone(2));
    const calls = eng.calls.length;
    const shown = texts.length;
    session.cancel();
    await feed(session, tone(2));
    const res = await session.finish();
    check('cancel: no more requests, no more text, finish says cancelled', eng.calls.length === calls && texts.length === shown && res.error?.key === 'dictation.error.cancelled', JSON.stringify({ calls: eng.calls.length - calls, res }));
  }

  // ---- the helpers
  check('frame loudness: silence 0, a 0.2 tone about 0.14', L.frameRms(Buffer.alloc(640)) === 0 && Math.abs(L.frameRms(tone(0.02, 0.2)) - 0.1414) < 0.01);
  check('limits: a phrase ends after 700 ms of quiet, is cut at 24 s, and speech under 240 ms is not a phrase', L.END_QUIET * L.FRAME / 16000 === 0.7 && L.MAX_FRAMES * L.FRAME / 16000 === 24 && L.MIN_VOICED * L.FRAME / 16000 === 0.24);

  console.log(`\nlive-stt-units: ${failures ? `${failures} failed` : 'all passed'}`);
  process.exit(failures ? 1 : 0);
})();
