// A stand-in for the sherpa-onnx addon (ai/tts-worker.js requires it by path): the same two calls, no model. Each chunk "takes" 40 ms and gives
// text.length * 100 samples at 24 kHz. Special texts: "BOOM" throws, "CRASH" ends the process, "ENV" answers with a sample count of 1 when PATH starts
// with the addon's folder, and a model folder with no model.onnx fails to load (as a damaged install would).
const fs = require('fs');
const path = require('path');

const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); // (a blocking call, like the real one)

exports.createOfflineTts = (config) => {
  if (!fs.existsSync(config.model.kokoro.model)) throw new Error(`cannot open ${path.basename(config.model.kokoro.model)}`);
  return { threads: config.model.numThreads, lexicon: config.model.kokoro.lexicon };
};
exports.offlineTtsGenerate = (tts, { text, sid, speed }) => {
  wait(40);
  if (text === 'BOOM') throw new Error('generation failed');
  if (text === 'CRASH') process.exit(3);
  if (text === 'ENV') return { samples: new Float32Array(process.env.PATH.startsWith(path.dirname(__filename)) ? 1 : 0), sampleRate: 24000 };
  const samples = new Float32Array(Math.round(text.length * 100 * (1 / (speed || 1))));
  samples[0] = sid; // (the voice asked for travels back in the first sample)
  return { samples, sampleRate: 24000 };
};
