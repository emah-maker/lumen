// The resident natural voice: ai/tts-worker.js, a child process holding the Kokoro model, started the first time something is read aloud and
// stopped a few minutes after the last piece of audio (and when Lumen quits), so nothing stays running or holds memory between uses.
// The model loads once (3 to 5 seconds) and stays loaded while the user listens. The worker runs at below-normal priority with half the
// cores (at most eight), so the window stays smooth while it makes audio. It never outlives Lumen: when this process ends, the worker's
// channel closes and it exits by itself.
//
// speak({ chunks, sid, speed }, { onChunk, onDone, onError }) -> { id, cancel() }: onChunk({ index, samples (Float32Array), sampleRate, ms }) per
// piece of text, then onDone({ cancelled }). One speak at a time: a new one cancels the one before. Cancel is checked between pieces.
//
// Plain Node: the process, the files and the clock are injected, so test/units/tts-engine-units.js runs it with a real child process on a
// stand-in addon (no model, no Electron).
const os = require('os');
const path = require('path');

const IDLE_MS = 180000; // stopped this long after the last speak ended
const START_TIMEOUT_MS = 90000; // the model loads in 3 to 5 seconds; the rest is a slow disk or a busy machine
const WORKER = path.join(__dirname, 'tts-worker.js');

const short = (err) => String(err?.message || err || '').slice(0, 160);

// deps: { prepare() -> Promise<{ node, addonDir, modelDir }> (downloads what is missing), forkImpl?, workerPath?, idleMs?, startTimeoutMs?,
//         cpus?() -> number, execPath?, priority? (false: leave it at normal) }
function createTtsEngine({
  prepare, forkImpl = (...a) => require('child_process').fork(...a), workerPath = WORKER, idleMs = IDLE_MS, startTimeoutMs = START_TIMEOUT_MS,
  cpus = () => os.cpus().length, execPath = process.execPath, priority = true,
}) {
  let proc = null; // { child, exited, files } while running
  let starting = null; // Promise<proc> while starting
  let nextId = 1;
  const active = new Map(); // id -> handlers
  let idleTimer = null;

  const armIdle = () => { clearTimeout(idleTimer); if (active.size) return; idleTimer = setTimeout(() => { if (!active.size) stop(); }, idleMs); idleTimer.unref?.(); };

  function failAll(message, key = 'readAloud.error.engine') {
    const all = [...active.values()];
    active.clear();
    for (const h of all) { try { h.onError?.({ message, key }); } catch { /* a handler's problem */ } }
  }

  function stop() {
    clearTimeout(idleTimer);
    const p = proc;
    proc = null;
    if (!p) return;
    p.exited = true;
    try { p.child.send({ type: 'quit' }); } catch { /* the channel is closed */ }
    setTimeout(() => { try { p.child.kill(); } catch { /* already gone */ } }, 500).unref?.();
    failAll('stopped', 'readAloud.error.stopped');
  }

  async function boot() {
    const files = await prepare();
    if (!files) throw Object.assign(new Error('the voice is not installed'), { key: 'readAloud.error.engine' });
    const threads = Math.max(1, Math.min(8, Math.floor(cpus() / 2)));
    const child = forkImpl(workerPath, [], {
      execPath, windowsHide: true, serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PATH: files.addonDir + path.delimiter + (process.env.PATH || ''), ...(process.platform === 'darwin' ? { DYLD_LIBRARY_PATH: files.addonDir } : {}), ...(process.platform === 'linux' ? { LD_LIBRARY_PATH: files.addonDir } : {}) },
    });
    const p = { child, exited: false, files };
    try { if (priority && child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* it runs at normal priority */ }
    let errTail = '';
    child.stderr?.on('data', (d) => { errTail = (errTail + d).slice(-800); }); // (always drained: a full pipe would stall it)
    child.on('error', (err) => { errTail = short(err); });
    child.on('exit', (code) => {
      p.exited = true;
      if (proc === p) { proc = null; failAll(short(errTail.trim().split(/\r?\n/).pop() || `the voice stopped (${code ?? 'no code'})`)); }
    });
    child.on('message', (m) => onMessage(p, m));
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } reject(Object.assign(new Error('the voice took too long to start'), { key: 'readAloud.error.engine' })); }, startTimeoutMs);
      p.ready = (err) => { clearTimeout(timer); if (err) reject(err); else resolve(); };
      child.once('exit', () => p.ready(Object.assign(new Error(short(errTail.trim().split(/\r?\n/).pop() || 'the voice stopped while starting')), { key: 'readAloud.error.engine' })));
      child.send({ type: 'init', node: files.node, addonDir: files.addonDir, modelDir: files.modelDir, threads });
    });
    proc = p;
    return p;
  }

  function onMessage(p, m) {
    if (!m || typeof m !== 'object') return;
    if (m.type === 'ready') { p.loadMs = m.ms; p.ready?.(); return; }
    if (m.type === 'error' && m.fatal) { p.ready?.(Object.assign(new Error(short(m.message)), { key: 'readAloud.error.engine' })); return; }
    const h = active.get(m.id);
    if (!h) return;
    if (m.type === 'chunk') { try { h.onChunk?.({ index: m.index, samples: m.samples, sampleRate: m.sampleRate, ms: m.ms }); } catch { /* a handler's problem */ } }
    else if (m.type === 'done') { active.delete(m.id); armIdle(); try { h.onDone?.({ cancelled: Boolean(m.cancelled) }); } catch { /* a handler's problem */ } }
    else if (m.type === 'error') { active.delete(m.id); armIdle(); try { h.onError?.({ message: short(m.message), key: 'readAloud.error.engine' }); } catch { /* a handler's problem */ } }
  }

  function ensure() {
    clearTimeout(idleTimer);
    if (proc && !proc.exited) return Promise.resolve(proc);
    if (!starting) starting = boot().finally(() => { starting = null; });
    return starting;
  }

  function speak({ chunks, sid, speed }, handlers = {}) {
    const id = nextId++;
    for (const [other, h] of [...active]) { // (one voice at a time: the one before is cancelled)
      active.delete(other);
      try { proc?.child.send({ type: 'cancel', id: other }); } catch { /* gone */ }
      try { h.onDone?.({ cancelled: true }); } catch { /* a handler's problem */ }
    }
    active.set(id, handlers);
    clearTimeout(idleTimer);
    ensure().then((p) => {
      if (!active.has(id)) return; // cancelled while the voice was starting
      p.child.send({ type: 'speak', id, chunks, sid, speed });
    }).catch((err) => {
      if (!active.has(id)) return;
      active.delete(id);
      try { handlers.onError?.({ message: short(err), key: err?.key || 'readAloud.error.engine' }); } catch { /* a handler's problem */ }
    });
    return {
      id,
      cancel() {
        const h = active.get(id);
        if (!h) return;
        active.delete(id);
        try { if (proc && !proc.exited) proc.child.send({ type: 'cancel', id }); } catch { /* gone */ }
        try { h.onDone?.({ cancelled: true }); } catch { /* a handler's problem */ }
        armIdle();
      },
    };
  }

  // The first start runs in the background (the button was pressed): the model is loaded by the time the first text arrives.
  const warm = () => ensure().then(() => undefined);
  return { speak, warm, stop, running: () => Boolean(proc && !proc.exited), loadMs: () => proc?.loadMs ?? null };
}

module.exports = { createTtsEngine, IDLE_MS, WORKER };
