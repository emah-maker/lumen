// The ad blocker's slow jobs, off the main thread (features/adblock.js): building the engine from the filter lists (a first start: ~0.7 s of
// parsing), fetching fresh lists and patching the engine with the sign-in exceptions (~0.4 s of work that froze tabs and the UI while it ran). The engine is
// built here, saved, and main loads the saved file (~15 ms).
const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const { FiltersEngine } = require('../vendor/ghostery-electron.bundle').core;
const lists = require('./adblock-lists');

async function writeAtomic(file, data) {
  const tmp = `${file}.tmp-worker`;
  await fs.promises.writeFile(tmp, data);
  await fs.promises.rename(tmp, file);
}

(async () => {
  const { base, patched, exceptions, patch, refresh, build, sourceFile } = workerData;
  let engine;
  if (build) {
    // A first start: no saved engine yet. The lists, or the library's snapshot when the CDN can't be reached.
    const built = await lists.buildEngineOrFallback(FiltersEngine, fetch);
    engine = built.engine;
    await writeAtomic(base, engine.serialize());
    if (engine.lumenCnameExceptions) await writeAtomic(`${base}.cname.json`, JSON.stringify(engine.lumenCnameExceptions));
    if (sourceFile) await writeAtomic(sourceFile, built.source);
  } else if (refresh) {
    // New lists, downloaded (no cache: the kept engine is what is being replaced).
    // (Not the snapshot fallback: if the lists can't be reached, the engine already kept is better than a stale one.)
    engine = await lists.buildEngine(FiltersEngine, fetch);
    await writeAtomic(base, engine.serialize());
    if (engine.lumenCnameExceptions) await writeAtomic(`${base}.cname.json`, JSON.stringify(engine.lumenCnameExceptions));
    if (sourceFile) await writeAtomic(sourceFile, lists.SOURCE);
  } else {
    engine = FiltersEngine.deserialize(new Uint8Array(await fs.promises.readFile(base)));
  }
  engine.updateFromDiff({ added: exceptions });
  await writeAtomic(patched, engine.serialize());
  const st = await fs.promises.stat(base);
  await writeAtomic(`${patched}.json`, JSON.stringify({ patch, baseMtime: st.mtimeMs, baseSize: st.size }));
  parentPort.postMessage({ ok: true });
})().catch((err) => parentPort.postMessage({ ok: false, error: String(err?.message || err) }));
