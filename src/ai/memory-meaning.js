// [memory] Search saved memory by meaning: "what do I drink" finds "likes green tea". A small English word table (potion-base-4M, 15.8 MB, MIT)
// read by ai/static-embed.js on this computer; ai/memory.js adds what it finds to the notes that hold the query's words.
//
// The table is downloaded once into <userData>/memory-search, from a pinned revision, and checked against pinned sizes and SHA-256 hashes when it
// arrives and again when it is loaded. That is the only network use: two plain downloads that say nothing about the user, a note or a query. It
// starts at the first save or search with Memory on, in the background; a search never waits for it. With Memory off nothing is downloaded or loaded.
//
// Nothing about a note is kept here, in memory or on disk: a note's vector is worked out during the search that needs it and dropped (260 notes,
// the most one chat can see, take about 15 ms). So there is nothing to encrypt, and an edited or forgotten note can't leave a stale one behind.
//
// Whatever goes wrong (not downloaded yet, offline, a wrong file, a load that fails or is slow) matcher() answers null and the search is by words.
//
// Plain Node: fetch is injected, so test/units/memory-meaning-units.js runs it with a small table of its own and no network.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REVISION = '9b3cff412d30be9ae8603fe10224c224f3401869';
const MODEL = {
  folder: `potion-base-4M-${REVISION.slice(0, 8)}`,
  files: {
    model: { name: 'model.safetensors', size: 15118424, sha256: '8a7140edd17ffab30ddcff1135eda127df57abfae856203dbd7b3d061295c31a' },
    tokenizer: { name: 'tokenizer.json', size: 683666, sha256: 'e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50' },
  },
  url: (name) => `https://huggingface.co/minishlab/potion-base-4M/resolve/${REVISION}/${name}`,
};
// How close a note must be (ai/static-embed.js compare()) to count as a match, set from the measurements in docs/memory.md: below it, queries
// about something else start to bring up the nearest note there is.
const CUT = 0.35;
const MAX_HITS = 5; // notes found by meaning alone, per search
const MAX_QUERY = 300; // characters of the query that count
const WAIT_MS = 1000; // a search waits this long for the table to load (about 50 ms), then goes by words
const STALL_MS = 30000; // a download with no new bytes for this long is dropped
const RETRY_MS = 30 * 60 * 1000; // after a failed download, the next search or save this much later tries again
const IDLE_MS = 10 * 60 * 1000; // unused this long, the loaded table's memory (about 30 MB) is given back

// deps: { dir, on() (Memory is on), fetchImpl, model?, waitMs?, stallMs?, retryMs?, idleMs?, now?, read? (tests) }
function createMemoryMeaning({ dir, on, fetchImpl, model = MODEL, waitMs = WAIT_MS, stallMs = STALL_MS, retryMs = RETRY_MS, idleMs = IDLE_MS, now = () => Date.now(), read = (file) => fs.promises.readFile(file) }) {
  const home = path.join(dir, model.folder);
  let embedder = null;
  let loading = null;
  let downloading = null;
  let retryAt = 0; // no download or load before this (Infinity: a file was not the expected one, so not again in this run)
  let idleTimer = null;

  const files = Object.entries(model.files);
  const installed = () => files.every(([, f]) => { try { return fs.statSync(path.join(home, f.name)).size === f.size; } catch { return false; } });

  async function fetchFile(f, dest) {
    const ctrl = new AbortController();
    let timer = null;
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => ctrl.abort(), stallMs); };
    let out = null;
    try {
      arm();
      const res = await fetchImpl(model.url(f.name), { signal: ctrl.signal });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const hash = crypto.createHash('sha256');
      let size = 0;
      out = await fs.promises.open(dest, 'w');
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!on()) throw new Error('Memory was turned off');
        arm();
        size += value.length;
        if (size > f.size) throw Object.assign(new Error('larger than expected'), { wrong: true });
        hash.update(value);
        await out.writeFile(value);
      }
      if (size !== f.size) throw new Error(`${size} of ${f.size} bytes`);
      if (hash.digest('hex') !== f.sha256) throw Object.assign(new Error('checksum mismatch'), { wrong: true });
    } finally {
      clearTimeout(timer);
      ctrl.abort();
      await out?.close();
    }
  }
  async function download() {
    const staging = `${home}.part`;
    try {
      await fs.promises.rm(staging, { recursive: true, force: true });
      await fs.promises.mkdir(staging, { recursive: true });
      for (const [, f] of files) await fetchFile(f, path.join(staging, f.name));
      await fs.promises.rm(home, { recursive: true, force: true });
      await fs.promises.rename(staging, home);
    } finally {
      await fs.promises.rm(staging, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  }
  // Get the table if it isn't there, in the background: never throws, answers whether it is there. Memory's first save or search calls this.
  function prepare() {
    if (!on()) return Promise.resolve(false);
    if (downloading) return downloading;
    if (installed()) return Promise.resolve(true);
    if (now() < retryAt) return Promise.resolve(false);
    downloading = download().then(() => true, (err) => { retryAt = err?.wrong ? Infinity : on() ? now() + retryMs : 0; return false; }).finally(() => { downloading = null; });
    return downloading;
  }

  const unload = () => { clearTimeout(idleTimer); embedder = null; };
  const touch = () => { clearTimeout(idleTimer); idleTimer = setTimeout(unload, idleMs); idleTimer.unref?.(); };
  async function load() {
    const got = {};
    for (const [key, f] of files) {
      const buf = await read(path.join(home, f.name));
      if (buf.length !== f.size || crypto.createHash('sha256').update(buf).digest('hex') !== f.sha256) { // damaged or changed since: got again another time
        await fs.promises.rm(home, { recursive: true, force: true }).catch(() => {});
        throw new Error('checksum mismatch');
      }
      got[key] = buf;
    }
    embedder = require('./static-embed').createStaticEmbedder({ model: got.model, tokenizer: got.tokenizer.toString('utf8') });
    touch();
    return embedder;
  }

  // (query, entries) -> the entries that mean something close to the query, the closest first; null when only words can be searched now.
  async function matcher() {
    if (!on()) { unload(); return null; }
    if (!embedder) {
      if (downloading || !installed()) { prepare(); return null; }
      if (now() < retryAt) return null; // (it failed to load a moment ago)
      loading ||= load().catch(() => { retryAt = Math.max(retryAt, now() + retryMs); return null; }).finally(() => { loading = null; });
      let timer = null;
      const late = new Promise((resolve) => { timer = setTimeout(resolve, waitMs, null); });
      const got = await Promise.race([loading, late]);
      clearTimeout(timer);
      if (!got) return null;
    }
    const mine = embedder;
    if (!mine || !on()) return null;
    touch();
    return (query, entries) => {
      const near = mine.compare(String(query ?? '').slice(0, MAX_QUERY));
      if (!near) return [];
      return entries.map((e) => ({ e, score: near(e.text) })).filter((x) => x.score >= CUT).sort((a, b) => b.score - a.score).slice(0, MAX_HITS).map((x) => x.e);
    };
  }

  return { prepare, matcher, unload, installed, loaded: () => Boolean(embedder) };
}

module.exports = { createMemoryMeaning, MODEL, CUT, MAX_HITS };
