// On-device natural voice for Read aloud and Reader's Listen (ai/tts-engine.js runs it): the Kokoro text-to-speech model, run by
// the sherpa-onnx Node addon. Both are downloaded on first use into <userData>/text-to-speech and checked against pinned
// SHA-256 hashes before they are kept. No key, no account, and the text never leaves the computer.
//
// Pins, and why. The addon is sherpa-onnx 1.12.40, not 2.x: 2.x dropped espeak and silently skips every word its lexicon lacks, numbers
// included. The model is Kokoro v1.0 multi-lang fp32: the int8 file was about three times slower on a laptop CPU (real-time factor 1.4
// against 0.5). The addon comes from the npm registry (a .tgz whose files are under package/); the model from sherpa-onnx's GitHub
// release `tts-models`, a tag that can change, which is why the hash is checked: a file that does not match is never kept.
// win32-arm64 has no 1.12.40 build, and Linux arm has none either: there the computer's own voices are used.
//
// The model is 350 MB, so a download that stops (a dropped connection, a stall) keeps what arrived and carries on from there
// (a Range request) on the next try; every try after the first costs only the rest.
//
// Plain Node: fetch and the unpacking are injected, so test/units/local-tts-units.js runs it without Electron or a network.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ADDON_VERSION = '1.12.40';
const npmUrl = (pkg) => `https://registry.npmjs.org/${pkg}/-/${pkg}-${ADDON_VERSION}.tgz`;
const ADDONS = {
  'win32-x64': { name: `sherpa-onnx-win-x64-${ADDON_VERSION}.tgz`, url: npmUrl('sherpa-onnx-win-x64'), size: 8245609, sha256: 'dc8e9b0d7cb017584e60c747e9666362dde5f632697a6ed211c731464753f04c' },
  'darwin-arm64': { name: `sherpa-onnx-darwin-arm64-${ADDON_VERSION}.tgz`, url: npmUrl('sherpa-onnx-darwin-arm64'), size: 21915311, sha256: 'a3e5bc07933c0192a627795092a11cdf0c124e22290accd552349e300761b5d3' },
  'darwin-x64': { name: `sherpa-onnx-darwin-x64-${ADDON_VERSION}.tgz`, url: npmUrl('sherpa-onnx-darwin-x64'), size: 18567564, sha256: '37b93a9476a419efd1de0dfd953a3bc25f7290e5d02e341b2d277dca64207ce8' },
  'linux-x64': { name: `sherpa-onnx-linux-x64-${ADDON_VERSION}.tgz`, url: npmUrl('sherpa-onnx-linux-x64'), size: 10195040, sha256: '6be856f47c49a0d5491592426234201b8492c20decc167312f10892e6204b65f' },
};
const MODEL = {
  name: 'kokoro-multi-lang-v1_0.tar.bz2',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_0.tar.bz2',
  size: 349886476,
  sha256: '60703707bc05ccd48d60e1eb723f38b07d6e474795a0b6a588d7220400e0f7a4',
  folder: 'kokoro-multi-lang-v1_0', // what the archive unpacks to
};
const MODEL_FILES = ['model.onnx', 'voices.bin', 'tokens.txt', 'lexicon-us-en.txt', 'lexicon-zh.txt', 'espeak-ng-data', 'dict']; // what the engine reads
const NODE_FILE = 'sherpa-onnx.node';
const STALL_MS = 30000; // a download with no new bytes for this long is cut and tried again
const TRIES = 4; // a download is tried this many times (each carries on from what arrived), then reported
const RETRY_MS = 2000;

const platformKey = (platform = process.platform, arch = process.arch) => `${platform}-${arch}`;
const supported = (platform = process.platform, arch = process.arch) => Boolean(ADDONS[platformKey(platform, arch)]);
const short = (err) => String(err?.message || err || '').slice(0, 160);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The Kokoro voices the picker offers (English ones: sids 0 to 27 of voices.bin). A choice is stored as `kokoro:<id>`.
const VOICES = [
  [0, 'af_alloy', 'Alloy'], [1, 'af_aoede', 'Aoede'], [2, 'af_bella', 'Bella'], [3, 'af_heart', 'Heart'], [4, 'af_jessica', 'Jessica'], [5, 'af_kore', 'Kore'],
  [6, 'af_nicole', 'Nicole'], [7, 'af_nova', 'Nova'], [8, 'af_river', 'River'], [9, 'af_sarah', 'Sarah'], [10, 'af_sky', 'Sky'],
  [11, 'am_adam', 'Adam'], [12, 'am_echo', 'Echo'], [13, 'am_eric', 'Eric'], [14, 'am_fenrir', 'Fenrir'], [15, 'am_liam', 'Liam'], [16, 'am_michael', 'Michael'],
  [17, 'am_onyx', 'Onyx'], [18, 'am_puck', 'Puck'], [19, 'am_santa', 'Santa'],
  [20, 'bf_alice', 'Alice'], [21, 'bf_emma', 'Emma'], [22, 'bf_isabella', 'Isabella'], [23, 'bf_lily', 'Lily'],
  [24, 'bm_daniel', 'Daniel'], [25, 'bm_fable', 'Fable'], [26, 'bm_george', 'George'], [27, 'bm_lewis', 'Lewis'],
].map(([sid, id, name]) => ({ sid, id, value: `kokoro:${id}`, label: `${name} (${id[0] === 'a' ? 'US' : 'UK'}, ${id[1] === 'f' ? 'female' : 'male'})` }));
const DEFAULT_VOICE = 'kokoro:af_heart';
const isNatural = (value) => typeof value === 'string' && VOICES.some((v) => v.value === value);
// A stored voice (a `kokoro:` value or the name of a computer voice) -> its Kokoro sid, or null for a computer voice.
const sidFor = (value) => (isNatural(value) ? VOICES.find((v) => v.value === value).sid : null);

// What a press of Read aloud / Listen does. setting: readAloudVoices (auto | natural | system); ready: the engine is installed;
// english: the text is English (Kokoro's voices here are English ones). Returns 'natural' (speak with Kokoro, downloading first
// when it is not there), 'system' (the computer's voices) or 'ask' (the first time on a computer that can: the page asks once).
function chooseMode({ setting, supported: can, ready, english }) {
  if (!can || !english || setting === 'system') return 'system';
  if (setting === 'natural' || ready) return 'natural';
  return 'ask';
}

// deps: { dir, platform?, arch?, fetchImpl, extract?(archive, into) -> Promise, stallMs?, retryMs?, tries?, builds?, model? (tests: small files) }
function createLocalTts({
  dir, platform = process.platform, arch = process.arch, fetchImpl, extract = (archive, into) => require('./local-stt').extractArchive(archive, into, platform),
  stallMs = STALL_MS, retryMs = RETRY_MS, tries = TRIES, builds = ADDONS, model = MODEL,
}) {
  const build = builds[platformKey(platform, arch)] || null;
  const addonDir = path.join(dir, `addon-${ADDON_VERSION}`);
  const modelDir = path.join(dir, model.folder);
  const jobs = new Map(); // 'addon' | 'model' -> Promise
  const listeners = new Set();
  const parts = new Map(); // part -> { done, total } while downloading
  let progress = { done: 0, total: 0 };

  const report = () => {
    let done = 0;
    let total = 0;
    for (const p of parts.values()) { done += p.done; total += p.total; }
    const step = (p) => (p.total ? Math.floor((p.done * 100) / p.total) : -1);
    const changed = step({ done, total }) !== step(progress) || total !== progress.total || done === total;
    progress = { done, total };
    if (!changed) return; // (listeners hear each whole percent, not every network chunk)
    for (const fn of listeners) { try { fn({ phase: 'download', done, total }); } catch { /* a listener's problem */ } }
  };

  const markerOk = (folder) => { try { return JSON.parse(fs.readFileSync(path.join(folder, 'lumen-ok.json'), 'utf8')); } catch { return null; } };
  const addonOk = () => {
    const m = markerOk(addonDir);
    return m?.node && fs.existsSync(path.join(addonDir, m.node)) ? m : null;
  };
  const modelOk = () => Boolean(markerOk(modelDir)) && MODEL_FILES.every((f) => fs.existsSync(path.join(modelDir, f)));
  const ready = () => Boolean(build && addonOk() && modelOk());
  const bytesNeeded = () => (!build ? 0 : (addonOk() ? 0 : build.size) + (modelOk() ? 0 : model.size));

  // The SHA-256 state of the bytes already in `file` (a download that stopped), without holding them in memory.
  const hashOf = (file, hash) => new Promise((resolve, reject) => {
    const s = fs.createReadStream(file);
    s.on('data', (d) => hash.update(d));
    s.on('error', reject);
    s.on('end', resolve);
  });

  // One try at a file: appended to <dest>.part (carrying on from what is there), its hash running as it arrives. Throws with the part kept
  // when the network failed (carry on later), or removed when what arrived cannot be right (too big, wrong hash).
  async function attempt(url, file, dest, key) {
    const part = `${dest}.part`;
    let have = 0;
    try { have = fs.statSync(part).size; } catch { have = 0; }
    if (have > file.size) { fs.rmSync(part, { force: true }); have = 0; }
    const ctrl = new AbortController();
    let timer = null;
    let stalled = false;
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => { stalled = true; ctrl.abort(); }, stallMs); };
    let fd = null;
    try {
      arm();
      const res = await fetchImpl(url, { signal: ctrl.signal, headers: have ? { Range: `bytes=${have}-` } : {} });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const hash = crypto.createHash('sha256');
      let size = 0;
      if (have && res.status === 206) { await hashOf(part, hash); size = have; fd = fs.openSync(part, 'a'); } // (carrying on)
      else { fd = fs.openSync(part, 'w'); } // (a fresh start, or a server that sent the whole file again)
      parts.set(key, { done: size, total: file.size });
      report();
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        arm();
        size += value.length;
        if (size > file.size) { const e = new Error('larger than expected'); e.fatal = true; throw e; }
        hash.update(value);
        fs.writeSync(fd, value);
        parts.set(key, { done: size, total: file.size });
        report();
      }
      fs.closeSync(fd);
      fd = null;
      if (size !== file.size) throw new Error(`${size} of ${file.size} bytes`); // (cut short: the part stays)
      if (hash.digest('hex') !== file.sha256) { const e = new Error('checksum mismatch'); e.fatal = true; e.key = 'readAloud.error.checksum'; throw e; }
      fs.renameSync(part, dest);
    } catch (err) {
      if (fd !== null) { try { fs.closeSync(fd); } catch { /* closed */ } }
      if (err?.fatal) { try { fs.rmSync(part, { force: true }); } catch { /* gone */ } throw err; }
      throw stalled ? new Error('the download stalled') : err;
    } finally {
      clearTimeout(timer);
      ctrl.abort();
    }
  }

  async function download(url, file, dest, key) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    parts.set(key, { done: 0, total: file.size });
    let last = null;
    for (let i = 0; i < tries; i++) {
      try { await attempt(url, file, dest, key); return; } catch (err) {
        last = err;
        if (err?.fatal) break; // (a wrong file is not tried again)
        if (i < tries - 1) await sleep(retryMs);
      }
    }
    throw last;
  }

  const sweepStaging = () => {
    try {
      for (const name of fs.readdirSync(dir)) if (/\.part-\d+-\d+$/.test(name)) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    } catch { /* nothing to sweep */ }
  };

  async function installAddon() {
    if (addonOk()) return;
    const tgz = path.join(dir, build.name);
    const staging = `${addonDir}.part-${process.pid}-${Date.now()}`;
    try {
      await download(build.url, build, tgz, 'addon');
      fs.mkdirSync(staging, { recursive: true });
      await extract(tgz, staging);
      const found = require('./local-stt').findFile(staging, NODE_FILE);
      if (!found) throw new Error(`${NODE_FILE} is not in the download`);
      const rel = path.relative(staging, found);
      fs.writeFileSync(path.join(staging, 'lumen-ok.json'), JSON.stringify({ node: rel, version: ADDON_VERSION }));
      fs.rmSync(addonDir, { recursive: true, force: true });
      fs.renameSync(staging, addonDir);
    } finally {
      fs.rmSync(tgz, { force: true });
      fs.rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  async function installModel() {
    if (modelOk()) return;
    const archive = path.join(dir, model.name);
    const staging = `${modelDir}.part-${process.pid}-${Date.now()}`;
    try {
      await download(model.url, model, archive, 'model');
      fs.mkdirSync(staging, { recursive: true });
      await extract(archive, staging);
      const inner = path.join(staging, model.folder);
      const missing = MODEL_FILES.filter((f) => !fs.existsSync(path.join(inner, f)));
      if (missing.length) throw new Error(`${missing[0]} is not in the download`);
      fs.writeFileSync(path.join(inner, 'lumen-ok.json'), JSON.stringify({ model: model.name }));
      fs.rmSync(modelDir, { recursive: true, force: true });
      fs.renameSync(inner, modelDir);
    } finally {
      fs.rmSync(archive, { force: true });
      fs.rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  // Everything the voice needs, downloaded once; parallel calls share the work. Rejects with err.key set for a message the page can show.
  function install() {
    if (!build) return Promise.reject(Object.assign(new Error('unsupported'), { key: 'readAloud.error.unsupported' }));
    if (ready()) return Promise.resolve();
    sweepStaging();
    const once = (key, fn) => {
      if (!jobs.has(key)) jobs.set(key, fn().finally(() => { jobs.delete(key); if (!jobs.size) parts.clear(); })); // (the bar keeps counting both files until both are done)
      return jobs.get(key);
    };
    // (Both are waited for: a failed model used to reject while the addon was still downloading, so "it failed" came with a download
    // still running, and a try again at once found it half there.)
    return Promise.allSettled([once('addon', installAddon), once('model', installModel)]).then((results) => {
      const err = results.find((r) => r.status === 'rejected')?.reason;
      if (results.some((r) => r.status === 'rejected')) throw Object.assign(new Error(short(err)), { key: err?.key || 'readAloud.error.download' });
    });
  }

  // Where the engine's files are, once installed: { addonDir, node (the .node file), modelDir }, or null.
  function files() {
    if (!ready()) return null;
    return { addonDir: path.dirname(path.join(addonDir, addonOk().node)), node: path.join(addonDir, addonOk().node), modelDir };
  }
  const onProgress = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
  const status = () => ({ supported: Boolean(build), ready: ready(), bytesNeeded: bytesNeeded(), downloading: jobs.size > 0, progress });

  return { status, install, files, onProgress, dir };
}

module.exports = { createLocalTts, supported, platformKey, chooseMode, sidFor, isNatural, ADDONS, MODEL, MODEL_FILES, VOICES, DEFAULT_VOICE, ADDON_VERSION };
