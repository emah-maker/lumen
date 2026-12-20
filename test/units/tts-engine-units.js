// The resident natural voice (src/ai/tts-engine.js + tts-worker.js), with a real child process on a stand-in addon (no model, no Electron): audio
// comes back piece by piece in order, cancel is checked between pieces, one process serves many speaks, a new speak cancels the old one, the
// process ends when idle and when stopped, and a crash or a bad install is reported and the next speak starts fresh.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createTtsEngine } = require('../../src/ai/tts-engine');

let failures = 0;
const check = (label, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (fn, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(20); } return false; };

const modelDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-tts-engine-'));
fs.writeFileSync(path.join(modelDir, 'model.onnx'), 'x');
const addon = path.join(__dirname, '..', 'helpers', 'fake-sherpa-addon.js');
const files = { node: addon, addonDir: path.dirname(addon), modelDir };

// speaks and gathers everything: { chunks, done, error, pid? }
function run(engine, args) {
  return new Promise((resolve) => {
    const out = { chunks: [], done: null, error: null };
    const h = engine.speak(args, {
      onChunk: (c) => out.chunks.push(c),
      onDone: (d) => { out.done = d; resolve(out); },
      onError: (e) => { out.error = e; resolve(out); },
    });
    out.handle = h;
  });
}
const pids = new Set();
const trackedFork = (...a) => { const child = require('child_process').fork(...a); pids.add(child.pid); return child; };
const make = (over = {}) => {
  let prepared = 0;
  const engine = createTtsEngine({ prepare: async () => { prepared++; return over.files === undefined ? files : over.files; }, forkImpl: trackedFork, priority: true, ...over.opts });
  return { engine, prepared: () => prepared };
};

(async () => {
  {
    const { engine, prepared } = make();
    const r = await run(engine, { chunks: ['Hello there.', 'Second piece of text.', 'Third.'], sid: 11, speed: 1 });
    check('every piece comes back in order, as 24 kHz Float32 audio', r.chunks.length === 3 && r.chunks.every((c, i) => c.index === i && c.samples instanceof Float32Array && c.sampleRate === 24000) && r.done?.cancelled === false, JSON.stringify(r.chunks.map((c) => [c.index, c.samples?.length])));
    check('...sized by the text, and the voice (sid) reaches the engine', r.chunks[0].samples.length === 'Hello there.'.length * 100 && r.chunks[0].samples[0] === 11);
    check('...with the time each piece took', r.chunks.every((c) => c.ms >= 30), JSON.stringify(r.chunks.map((c) => c.ms)));
    check('the model load time is known once it ran', typeof engine.loadMs() === 'number' && engine.running());
    const pid = [...pids][0];
    const r2 = await run(engine, { chunks: ['Again.'], sid: 3, speed: 2 });
    check('a second speak reuses the process (one prepare, one pid), and speed reaches the engine', prepared() === 1 && pids.size === 1 && r2.chunks[0].samples.length === 'Again.'.length * 50, `${prepared()} ${pids.size}`);
    engine.stop();
    check('stop() ends the process', await until(() => !alive(pid)) && !engine.running());
  }
  {
    // cancel between pieces
    const { engine } = make();
    const texts = Array.from({ length: 12 }, (_, i) => `Piece number ${i}.`);
    const out = { chunks: [], done: null };
    const h = engine.speak({ chunks: texts, sid: 0, speed: 1 }, { onChunk: (c) => { out.chunks.push(c); if (c.index === 1) h.cancel(); }, onDone: (d) => { out.done = d; } });
    await sleep(900);
    check('cancel: onDone says cancelled at once', out.done?.cancelled === true);
    check('...and the rest of the pieces are not made (at most one more is already under way)', out.chunks.length >= 2 && out.chunks.length <= 4, out.chunks.length);
    const after = await run(engine, { chunks: ['Still works.'], sid: 0, speed: 1 });
    check('...the engine speaks again afterwards', after.chunks.length === 1 && after.done?.cancelled === false);
    engine.stop();
  }
  {
    // a new speak cancels the one before
    const { engine } = make();
    const first = { chunks: [], done: null };
    engine.speak({ chunks: Array.from({ length: 10 }, (_, i) => `Old piece ${i}.`), sid: 0, speed: 1 }, { onChunk: (c) => first.chunks.push(c), onDone: (d) => { first.done = d; } });
    await sleep(250);
    const second = await run(engine, { chunks: ['New one.'], sid: 0, speed: 1 });
    check('a new speak cancels the old one', first.done?.cancelled === true && first.chunks.length < 10 && second.chunks.length === 1 && second.done?.cancelled === false, `${first.chunks.length}`);
    const seen = first.chunks.length;
    await sleep(300);
    check('...and the old one makes no more audio once the new one has run', first.chunks.length === seen, `${seen} -> ${first.chunks.length}`);
    engine.stop();
  }
  {
    // an engine error in one piece: reported; the process is fine for the next
    const { engine } = make();
    const bad = await run(engine, { chunks: ['Fine.', 'BOOM', 'Never.'], sid: 0, speed: 1 });
    check('a failing piece is reported with a message, after the audio before it', bad.error?.key === 'readAloud.error.engine' && /generation failed/.test(bad.error.message) && bad.chunks.length === 1, JSON.stringify(bad.error));
    const next = await run(engine, { chunks: ['Fine again.'], sid: 0, speed: 1 });
    check('...and the next speak works on the same process', next.chunks.length === 1 && pids.size >= 1);
    engine.stop();
  }
  {
    // a crash mid-speak, then a fresh process
    const before = pids.size;
    const { engine } = make();
    const crash = await run(engine, { chunks: ['One.', 'CRASH', 'Three.'], sid: 0, speed: 1 });
    check('a crashed process is reported', crash.error?.key === 'readAloud.error.engine' && crash.chunks.length === 1, JSON.stringify(crash.error));
    check('...it is not running any more', await until(() => !engine.running()));
    const fresh = await run(engine, { chunks: ['Fresh.'], sid: 0, speed: 1 });
    check('...and the next speak starts a new process', fresh.chunks.length === 1 && pids.size === before + 2, `${pids.size - before}`);
    engine.stop();
  }
  {
    // a bad install: the model file is missing, so the model does not load
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-tts-engine-empty-'));
    const { engine } = make({ files: { ...files, modelDir: empty } });
    const r = await run(engine, { chunks: ['Hello.'], sid: 0, speed: 1 });
    check('a model that does not load is reported with a message', r.error?.key === 'readAloud.error.engine' && /model\.onnx/.test(r.error.message), JSON.stringify(r.error));
    check('...and nothing is left running', !engine.running());
  }
  {
    const { engine } = make({ files: null });
    const r = await run(engine, { chunks: ['Hello.'], sid: 0, speed: 1 });
    check('nothing installed: an error, not a hang', r.error?.key === 'readAloud.error.engine');
  }
  {
    // the libraries' folder is first on the search path in the process
    const { engine } = make();
    const r = await run(engine, { chunks: ['ENV'], sid: 0, speed: 1 });
    check('the addon folder is first on PATH in the voice process', r.chunks[0]?.samples.length === 1, JSON.stringify(r.chunks.map((c) => c.samples.length)));
    engine.stop();
  }
  {
    // idle stop
    const { engine } = make({ opts: { idleMs: 300 } });
    await run(engine, { chunks: ['Hi.'], sid: 0, speed: 1 });
    const pid = [...pids].at(-1);
    check('right after a speak it is still running', engine.running() && alive(pid));
    check('it stops itself when idle', await until(() => !engine.running() && !alive(pid), 3000));
    const again = await run(engine, { chunks: ['Back.'], sid: 0, speed: 1 });
    check('...and starts again for the next speak', again.chunks.length === 1);
    engine.stop();
  }
  {
    // not stopped while something is being spoken
    const { engine } = make({ opts: { idleMs: 150 } });
    const r = await run(engine, { chunks: Array.from({ length: 8 }, (_, i) => `Longer piece ${i}.`), sid: 0, speed: 1 });
    check('a speak longer than the idle time is not cut off', r.chunks.length === 8 && r.done?.cancelled === false);
    engine.stop();
  }
  {
    // stop() ends the process by message, and by force a moment later at most
    const { engine } = make();
    await run(engine, { chunks: ['Hi.'], sid: 0, speed: 1 });
    const pid = [...pids].at(-1);
    check('(setup) the voice process is alive', alive(pid));
    engine.stop();
    check('stop() quits it by message, and by force a moment later at most', await until(() => !alive(pid), 3000));
  }

  for (const pid of pids) { try { process.kill(pid); } catch { /* gone */ } }
  fs.rmSync(modelDir, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
})();
