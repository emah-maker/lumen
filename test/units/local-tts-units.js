// On-device natural voice (src/ai/local-tts.js), pure Node: which computers it runs on, the pinned downloads, and a whole install with an
// injected fetch and unpacker (nothing reaches the network): the hash check, a wrong file never kept, a download that stops and carries on
// from what arrived (a Range request), one download for parallel calls, progress, and the mode a press of Read aloud picks.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const L = require('../../src/ai/local-tts');

let failures = 0;
const check = (label, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`);
};
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-tts-units-')));

// A fetch serving `files` (url -> Buffer) in small chunks. `cutAt`: the first request for a url ends with an error after that many bytes.
// Range requests are answered with 206 and the rest, as the registry and GitHub's CDN do. `ignoreRange`: a server that sends it all again.
function fakeFetch(files, { cutAt = {}, ignoreRange = false } = {}) {
  const calls = [];
  const cut = { ...cutAt };
  const fn = async (url, init = {}) => {
    const range = /bytes=(\d+)-/.exec(init.headers?.Range || '');
    calls.push({ url, range: range ? Number(range[1]) : 0 });
    const data = files[url];
    if (data instanceof Error) throw data;
    if (!data) return { ok: false, status: 404, body: null };
    const from = range && !ignoreRange ? Number(range[1]) : 0;
    let at = from;
    const stopAt = cut[url] != null ? cut[url] : Infinity;
    delete cut[url];
    return {
      ok: true, status: from ? 206 : 200,
      body: { getReader: () => ({ read: async () => {
        await new Promise((r) => setImmediate(r));
        if (at >= stopAt) throw new Error('connection reset');
        if (at >= data.length) return { done: true };
        const value = data.subarray(at, Math.min(at + 700, data.length, stopAt));
        at += value.length;
        return { done: false, value };
      } }) },
    };
  };
  fn.calls = calls;
  return fn;
}

// A "download" of small files shaped like the real ones: the addon's .tgz (files under package/) and the model's archive (one folder).
const addonBytes = crypto.randomBytes(5000);
const modelBytes = crypto.randomBytes(9000);
const builds = { 'win32-x64': { name: 'a.tgz', url: 'https://registry.example/a.tgz', size: addonBytes.length, sha256: sha(addonBytes) } };
const model = { name: 'm.tar.bz2', url: 'https://github.example/m.tar.bz2', size: modelBytes.length, sha256: sha(modelBytes), folder: 'kokoro-multi-lang-v1_0' };
const files = { [builds['win32-x64'].url]: addonBytes, [model.url]: modelBytes };
// The unpacker: puts the files each archive holds into `into`.
async function fakeExtract(archive, into) {
  if (archive.endsWith('a.tgz')) {
    fs.mkdirSync(path.join(into, 'package'), { recursive: true });
    fs.writeFileSync(path.join(into, 'package', 'sherpa-onnx.node'), 'node');
    fs.writeFileSync(path.join(into, 'package', 'onnxruntime.dll'), 'dll');
  } else {
    const root = path.join(into, model.folder);
    fs.mkdirSync(path.join(root, 'espeak-ng-data'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dict'), { recursive: true });
    for (const f of ['model.onnx', 'voices.bin', 'tokens.txt', 'lexicon-us-en.txt', 'lexicon-zh.txt']) fs.writeFileSync(path.join(root, f), f);
  }
}
const make = (over = {}) => {
  const dir = tmp();
  const fetchImpl = over.fetchImpl || fakeFetch(files);
  const tts = L.createLocalTts({ dir, platform: 'win32', arch: 'x64', fetchImpl, extract: fakeExtract, builds, model, retryMs: 0, stallMs: 2000, ...over.opts });
  return { dir, fetchImpl, tts };
};

(async () => {
  // ---- where it runs, and what it downloads
  check('Windows x64, macOS arm64 and Intel, and Linux x64 are supported', ['win32-x64', 'darwin-arm64', 'darwin-x64', 'linux-x64'].every((k) => L.supported(...k.split('-'))));
  check('Windows on ARM (no 1.12.40 build) and other computers are not: their own voices are used', !L.supported('win32', 'arm64') && !L.supported('linux', 'arm64') && !L.supported('freebsd', 'x64'));
  check('the addon is pinned to 1.12.40 (2.x dropped espeak and skips words it lacks)', L.ADDON_VERSION === '1.12.40' && Object.values(L.ADDONS).every((a) => a.url.includes('-1.12.40.tgz') && a.url.startsWith('https://registry.npmjs.org/')));
  check('every download has a SHA-256 and a size', [...Object.values(L.ADDONS), L.MODEL].every((f) => /^[0-9a-f]{64}$/.test(f.sha256) && f.size > 1e6));
  check('the model is the fp32 multi-lang Kokoro v1.0 from the sherpa-onnx release', L.MODEL.url === 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_0.tar.bz2' && L.MODEL.size === 349886476);

  // ---- voices and mode
  check('28 English voices, sids 0 to 27, with friendly labels', L.VOICES.length === 28 && L.VOICES.every((v, i) => v.sid === i) && L.VOICES[3].value === 'kokoro:af_heart' && L.VOICES[3].label === 'Heart (US, female)' && L.VOICES[24].label === 'Daniel (UK, male)');
  check('a stored voice maps to its sid; a computer voice does not', L.sidFor('kokoro:am_adam') === 11 && L.sidFor('Microsoft Zira') === null && L.sidFor('') === null && L.sidFor('kokoro:nope') === null);
  check('the default voice is Heart', L.DEFAULT_VOICE === 'kokoro:af_heart' && L.sidFor(L.DEFAULT_VOICE) === 3);
  const mode = (o) => L.chooseMode({ setting: 'auto', supported: true, ready: false, english: true, ...o });
  check('auto, not downloaded yet: ask once', mode({}) === 'ask');
  check('auto, downloaded: natural', mode({ ready: true }) === 'natural');
  check('natural, not downloaded: natural (it downloads first)', mode({ setting: 'natural' }) === 'natural');
  check('system: the computer\'s voices, even when downloaded', mode({ setting: 'system', ready: true }) === 'system');
  check('an unsupported computer: the computer\'s voices, never asked', mode({ supported: false, setting: 'natural' }) === 'system' && mode({ supported: false }) === 'system');
  check('non-English text: the computer\'s voices', mode({ english: false, ready: true, setting: 'natural' }) === 'system');

  // ---- a whole install
  {
    const { dir, tts, fetchImpl } = make();
    const before = tts.status();
    check('before: supported, not ready, needs both downloads', before.supported && !before.ready && before.bytesNeeded === addonBytes.length + modelBytes.length && tts.files() === null);
    const seen = [];
    tts.onProgress((p) => seen.push(p));
    await tts.install();
    const f = tts.files();
    const after = tts.status();
    check('installed: ready, nothing left to download', after.ready && after.bytesNeeded === 0 && !after.downloading, JSON.stringify(after));
    check('files(): the addon folder holds the .node file and its libraries, the model folder its files', f && f.node.endsWith('sherpa-onnx.node') && fs.existsSync(path.join(f.addonDir, 'onnxruntime.dll')) && fs.existsSync(path.join(f.modelDir, 'model.onnx')) && fs.existsSync(path.join(f.modelDir, 'espeak-ng-data')), JSON.stringify(f));
    check('the downloads and staging folders are gone', fs.readdirSync(dir).sort().join(',') === `addon-1.12.40,${model.folder}`, fs.readdirSync(dir).join(','));
    check('progress reached the full size', seen.length > 0 && seen.at(-1).done === seen.at(-1).total && seen.at(-1).total === addonBytes.length + modelBytes.length, JSON.stringify(seen.at(-1)));
    const n = fetchImpl.calls.length;
    await tts.install();
    check('a second install does nothing', fetchImpl.calls.length === n);
    // a fresh object over the same folder: still installed (the markers are on disk)
    const again = L.createLocalTts({ dir, platform: 'win32', arch: 'x64', fetchImpl, extract: fakeExtract, builds, model });
    check('installed state survives a restart', again.status().ready);
  }

  // ---- parallel calls share one download
  {
    const { tts, fetchImpl } = make();
    await Promise.all([tts.install(), tts.install(), tts.install()]);
    check('parallel installs fetch each file once', fetchImpl.calls.length === 2, JSON.stringify(fetchImpl.calls));
  }

  // ---- a wrong file is never kept
  {
    const bad = Buffer.from(modelBytes);
    bad[100] ^= 1;
    const { dir, tts } = make({ fetchImpl: fakeFetch({ ...files, [model.url]: bad }) });
    let err = null;
    await tts.install().catch((e) => { err = e; });
    check('a hash mismatch fails with the checksum message', err && err.key === 'readAloud.error.checksum', err && `${err.key} ${err.message}`);
    check('...and nothing is kept: not ready, no model file, no partial file', !tts.status().ready && !fs.existsSync(path.join(dir, model.name)) && !fs.existsSync(path.join(dir, `${model.name}.part`)) && !fs.existsSync(path.join(dir, model.folder)), fs.readdirSync(dir).join(','));
  }
  {
    const big = Buffer.concat([modelBytes, Buffer.alloc(50)]);
    const { dir, tts } = make({ fetchImpl: fakeFetch({ ...files, [model.url]: big }) });
    let err = null;
    await tts.install().catch((e) => { err = e; });
    check('a file larger than pinned fails and leaves nothing', err && !fs.existsSync(path.join(dir, `${model.name}.part`)) && !tts.status().ready, err && err.message);
  }
  {
    const { tts } = make({ fetchImpl: fakeFetch({ [builds['win32-x64'].url]: addonBytes }) }); // (the model's address answers 404)
    let err = null;
    await tts.install().catch((e) => { err = e; });
    check('an HTTP error reports a download failure', err && err.key === 'readAloud.error.download' && /404/.test(err.message), err && err.message);
  }

  // ---- unsupported
  {
    const tts = L.createLocalTts({ dir: tmp(), platform: 'win32', arch: 'arm64', fetchImpl: fakeFetch(files), extract: fakeExtract, builds, model });
    let err = null;
    await tts.install().catch((e) => { err = e; });
    check('an unsupported computer: status says so and install rejects with the unsupported key', !tts.status().supported && err && err.key === 'readAloud.error.unsupported');
  }

  // ---- a download that stops carries on from what arrived
  {
    const cutAt = { [model.url]: 4100 };
    const { dir, tts, fetchImpl } = make({ fetchImpl: fakeFetch(files, { cutAt }) });
    await tts.install();
    const modelCalls = fetchImpl.calls.filter((c) => c.url === model.url);
    check('after a dropped connection the same install carries on with a Range request', modelCalls.length === 2 && modelCalls[0].range === 0 && modelCalls[1].range > 0 && modelCalls[1].range <= 4100, JSON.stringify(modelCalls));
    check('...and the file is still checked whole: the model is ready', tts.status().ready && fs.existsSync(path.join(dir, model.folder, 'model.onnx')));
  }
  {
    // a part file left by an earlier run (Lumen closed mid-download) is picked up by the next install
    const { dir, fetchImpl, tts } = make();
    fs.writeFileSync(path.join(dir, `${model.name}.part`), modelBytes.subarray(0, 3000));
    await tts.install();
    const modelCalls = fetchImpl.calls.filter((c) => c.url === model.url);
    check('a partial file from an earlier run is resumed, not downloaded again', modelCalls.length === 1 && modelCalls[0].range === 3000 && tts.status().ready, JSON.stringify(modelCalls));
  }
  {
    // a server that ignores Range and sends it all again: restart from the start, still correct
    const { dir, fetchImpl, tts } = make({ fetchImpl: fakeFetch(files, { ignoreRange: true }) });
    fs.writeFileSync(path.join(dir, `${model.name}.part`), modelBytes.subarray(0, 3000));
    await tts.install();
    check('a server that sends the whole file again is handled', tts.status().ready && fetchImpl.calls.some((c) => c.url === model.url && c.range === 3000));
  }
  {
    // a partial file with the wrong bytes: the hash catches it, and nothing is kept
    const { dir, tts } = make();
    const junk = Buffer.from(modelBytes.subarray(0, 3000));
    junk[5] ^= 1;
    fs.writeFileSync(path.join(dir, `${model.name}.part`), junk);
    let err = null;
    await tts.install().catch((e) => { err = e; });
    check('a corrupt partial file fails the hash check and is removed', err && err.key === 'readAloud.error.checksum' && !fs.existsSync(path.join(dir, `${model.name}.part`)), err && err.message);
    await tts.install();
    check('...and the next install starts clean and succeeds', tts.status().ready);
  }
  {
    // every try fails: reported after the last one, the part is kept for the next time
    const { dir, tts, fetchImpl } = make({ fetchImpl: fakeFetch({ ...files, [model.url]: new Error('offline') }), opts: { tries: 3 } });
    let err = null;
    await tts.install().catch((e) => { err = e; });
    check('three failed tries are reported as a download failure', err && err.key === 'readAloud.error.download' && fetchImpl.calls.filter((c) => c.url === model.url).length === 3, err && err.message);
    check('the addon, which downloaded, is not fetched again on the next install', (() => { const n = fetchImpl.calls.filter((c) => c.url === builds['win32-x64'].url).length; return n === 1 && fs.existsSync(path.join(dir, 'addon-1.12.40')); })());
  }
  {
    // a leftover staging folder of a crashed install is swept
    const { dir, tts } = make();
    fs.mkdirSync(path.join(dir, `${model.folder}.part-123-456`), { recursive: true });
    await tts.install();
    check('leftover staging folders are removed', !fs.existsSync(path.join(dir, `${model.folder}.part-123-456`)));
  }

  process.exit(failures ? 1 : 0);
})();
