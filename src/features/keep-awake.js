// [unattended runs] Keeps the computer from sleeping while the AI works: a sidebar run (API model or CLI engine), a background task, an
// outside agent's call. A run left going while the user steps away used to stop when the laptop slept (the model's stream dropped, a CLI
// was suspended), however long the task still had to go. Only system sleep is held off ('prevent-app-suspension'): the screen still turns
// off and locks as the user set it. Each holder gets a release function; the block ends when the last one lets go, and a holder that
// never lets go (a bug) is dropped after MAX_HOLD_MS. Loaded on the first run, never at startup.
const MAX_HOLD_MS = 6 * 3600000;

function create({ powerSaveBlocker, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const holders = new Map(); // token -> { reason, at, timer }
  let blockId = null;
  let seq = 0;
  const sync = () => {
    const want = holders.size > 0;
    if (want && blockId === null) {
      try { blockId = powerSaveBlocker.start('prevent-app-suspension'); } catch { blockId = null; }
    } else if (!want && blockId !== null) {
      try { if (powerSaveBlocker.isStarted(blockId)) powerSaveBlocker.stop(blockId); } catch { /* already gone */ }
      blockId = null;
    }
  };
  // Holds the computer awake until the returned function is called (more than once is harmless).
  function hold(reason = 'AI run') {
    const token = ++seq;
    const rec = { reason: String(reason).slice(0, 60), at: now(), timer: null };
    const release = () => {
      const r = holders.get(token);
      if (!r) return;
      if (r.timer) clearTimer(r.timer);
      holders.delete(token);
      sync();
    };
    rec.timer = setTimer(release, MAX_HOLD_MS);
    if (rec.timer && typeof rec.timer.unref === 'function') rec.timer.unref();
    holders.set(token, rec);
    sync();
    return release;
  }
  const state = () => ({ held: holders.size, blocking: blockId !== null, reasons: [...holders.values()].map((r) => r.reason) });
  return { hold, state };
}

let shared = null;
// The app's one instance (Electron's powerSaveBlocker).
function hold(reason) {
  if (!shared) shared = create({ powerSaveBlocker: require('electron').powerSaveBlocker });
  return shared.hold(reason);
}
const state = () => (shared ? shared.state() : { held: 0, blocking: false, reasons: [] });

module.exports = { create, hold, state, MAX_HOLD_MS };
