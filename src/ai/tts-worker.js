// The process that runs Kokoro (ai/tts-engine.js starts it): the sherpa-onnx addon loaded once, then text in, audio out. It is a separate process
// so the model's work (seconds of CPU per sentence) never blocks Lumen's own, and so the model's memory goes back when it stops.
//
// Messages from the engine (child_process IPC, structured-clone serialization, so audio travels as Float32Array):
//   { type: 'init', node, addonDir, modelDir, threads }                 -> { type: 'ready', ms }  or { type: 'error', fatal: true, message }
//   { type: 'speak', id, chunks: [string], sid, speed }                 -> { type: 'chunk', id, index, samples, sampleRate, ms } per chunk, then { type: 'done', id }
//   { type: 'cancel', id }                                               (checked between chunks: a chunk being made is finished first)
//   { type: 'quit' }
// It ends by itself when the engine's channel closes (Lumen quit or crashed), so it never outlives Lumen.
const path = require('path');

let addon = null;
let tts = null;
const cancelled = new Set();
const queue = []; // speak requests waiting for the one running
let busy = false;

const send = (message) => { try { process.send(message); } catch { process.exit(0); } };
const tick = () => new Promise((resolve) => setImmediate(resolve)); // lets a 'cancel' message in between two chunks

function init({ node, addonDir, modelDir, threads }) {
  const started = Date.now();
  try {
    // The addon's libraries (onnxruntime and others) sit next to it: the system looks for them in these variables' folders.
    process.env.PATH = addonDir + path.delimiter + (process.env.PATH || '');
    if (process.platform === 'darwin') process.env.DYLD_LIBRARY_PATH = addonDir + path.delimiter + (process.env.DYLD_LIBRARY_PATH || '');
    if (process.platform === 'linux') process.env.LD_LIBRARY_PATH = addonDir + path.delimiter + (process.env.LD_LIBRARY_PATH || '');
    addon = require(node);
    const m = (f) => path.join(modelDir, f);
    tts = addon.createOfflineTts({
      model: {
        kokoro: { model: m('model.onnx'), voices: m('voices.bin'), tokens: m('tokens.txt'), dataDir: m('espeak-ng-data'), dictDir: m('dict'), lexicon: [m('lexicon-us-en.txt'), m('lexicon-zh.txt')].join(','), lengthScale: 1.0 },
        debug: 0, numThreads: Math.max(1, Number(threads) || 1), provider: 'cpu',
      },
      maxNumSentences: 1,
    });
    send({ type: 'ready', ms: Date.now() - started });
  } catch (err) {
    send({ type: 'error', fatal: true, message: String(err?.message || err).slice(0, 300) });
  }
}

async function run({ id, chunks, sid, speed }) {
  try {
    for (let i = 0; i < chunks.length; i++) {
      await tick();
      if (cancelled.has(id)) break;
      const t = Date.now();
      const out = addon.offlineTtsGenerate(tts, { text: String(chunks[i]), sid: Number(sid) || 0, speed: Number(speed) || 1, enableExternalBuffer: false });
      send({ type: 'chunk', id, index: i, samples: out.samples, sampleRate: out.sampleRate, ms: Date.now() - t });
    }
    send({ type: 'done', id, cancelled: cancelled.has(id) });
  } catch (err) {
    send({ type: 'error', id, message: String(err?.message || err).slice(0, 300) });
  } finally {
    cancelled.delete(id);
  }
}

async function drain() {
  if (busy) return;
  busy = true;
  while (queue.length) await run(queue.shift());
  busy = false;
}

process.on('message', (m) => {
  if (!m || typeof m !== 'object') return;
  if (m.type === 'init') init(m);
  else if (m.type === 'speak') { queue.push(m); drain(); }
  else if (m.type === 'cancel') {
    const waiting = queue.findIndex((q) => q.id === m.id);
    if (waiting >= 0) { queue.splice(waiting, 1); send({ type: 'done', id: m.id, cancelled: true }); } else cancelled.add(m.id);
  } else if (m.type === 'quit') process.exit(0);
});
process.on('disconnect', () => process.exit(0));
