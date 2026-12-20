// Performance mode: Lumen's lighter way of running on a slow computer. The setting (Settings → Advanced)
// is Auto (default), Always on or Off. Auto turns it on for a PC with 4 GB of memory or less, 4 or
// fewer logical CPUs, no graphics acceleration (turned off, or blocklisted so Chromium draws in
// software), or one whose CPU is being throttled (Windows battery saver or thermal limits report
// through powerMonitor's speed limit; macOS also reports a thermal state).
//
// What it changes (see limits()): background tabs sleep after 5 minutes instead of 20 and at most
// four stay loaded, the disk caches are smaller, no blur and no animation in Lumen's own pages (the
// page adds the pref-lite class), streaming replies redraw less often, non-urgent work that runs
// after startup (update check, model lists) waits longer, background tasks run one at a time, and at
// most one idle Claude Code chat keeps its process warm (2 otherwise: features/warm-chats.js). It
// never removes a feature.
const fs = require('fs');
const os = require('os');
const path = require('path');

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const MODES = ['auto', 'on', 'off'];
// Throttling (battery saver, thermal limits) is read with hysteresis: a laptop whose power source flips every couple of seconds reports a
// speed limit that often, and each switch of the mode re-renders the new-tab pages and pushes the prefs to every window.
const THROTTLE_ENTER_MS = 15e3; // the condition must hold this long before the mode turns on
const THROTTLE_LEAVE_MS = 60e3; // ...and the opposite this long before it turns off
const THROTTLE_MIN_GAP_MS = 120e3; // at most one switch per this

// The hardware verdicts that need nothing but Node. Returns the reasons Auto would turn the mode on.
function hardwareReasons({ totalMem = os.totalmem(), cpus = os.cpus().length } = {}) {
  const reasons = [];
  // A "4 GB" PC reports a little less than 4 GB to the OS.
  if (totalMem <= 4.5 * GB) reasons.push({ key: 'memory', vars: { gb: Math.max(1, Math.round(totalMem / GB)) } });
  if (cpus > 0 && cpus <= 4) reasons.push({ key: 'cpu', vars: { count: cpus } });
  return reasons;
}

const LIMITS = {
  normal: { sleepAfterMs: 20 * 60e3, maxLiveBackgroundTabs: Infinity, diskCacheBytes: 256 * MB, codeCacheBytes: 192 * MB, startupDelayMs: 0, maxBackgroundTasks: 3, streamRedrawMs: 0, maxWarmChats: 2 },
  lite: { sleepAfterMs: 5 * 60e3, maxLiveBackgroundTabs: 4, diskCacheBytes: 96 * MB, codeCacheBytes: 64 * MB, startupDelayMs: 45e3, maxBackgroundTasks: 1, streamRedrawMs: 100, maxWarmChats: 1 },
};

// deps: { app, readSettings, powerMonitor? (or a function returning it), onChange?, totalMem?, cpus? } (the last two for tests)
function create(deps) {
  const { app, readSettings, onChange } = deps;
  const hardware = hardwareReasons({ totalMem: deps.totalMem, cpus: deps.cpus });
  let gpuSoftware = false; // learned once the GPU process has reported (after ready)
  let throttled = false; // the committed state (what the mode uses)
  let speedLimited = false; let thermalHot = false; // the latest reports
  let rawSince = 0; // when the reported state last changed
  let lastSwitch = -Infinity;
  let throttleTimer = null;
  let lastActive = null;
  const clock = deps.now || Date.now;
  const setTimer = deps.setTimer || setTimeout;
  const clearTimer = deps.clearTimer || clearTimeout;

  const mode = () => (MODES.includes(readSettings().performanceMode) ? readSettings().performanceMode : 'auto');
  function reasons() {
    const out = [...hardware];
    if (gpuSoftware) out.push({ key: 'gpu', vars: {} });
    if (throttled) out.push({ key: 'throttled', vars: {} });
    return out;
  }
  const active = () => mode() === 'on' || (mode() === 'auto' && reasons().length > 0);
  const limits = () => (active() ? LIMITS.lite : LIMITS.normal);
  function info() {
    const on = active();
    return { mode: mode(), active: on, reasons: mode() === 'auto' && on ? reasons() : [], limits: on ? 'lite' : 'normal' };
  }
  function refresh() {
    const now = active();
    if (now !== lastActive) { lastActive = now; onChange?.(info()); }
  }

  // A report of the speed limit or thermal state. Only a change of the combined state counts, and it takes effect once it has held for
  // THROTTLE_ENTER_MS (turning on) or THROTTLE_LEAVE_MS (turning off), and no sooner than THROTTLE_MIN_GAP_MS after the last switch.
  function throttleReport(patch) {
    const before = speedLimited || thermalHot;
    speedLimited = patch.speedLimited ?? speedLimited;
    thermalHot = patch.thermalHot ?? thermalHot;
    const raw = speedLimited || thermalHot;
    if (raw !== before) rawSince = clock();
    clearTimer(throttleTimer); throttleTimer = null;
    if (raw === throttled) return;
    const at = Math.max(rawSince + (raw ? THROTTLE_ENTER_MS : THROTTLE_LEAVE_MS), lastSwitch + THROTTLE_MIN_GAP_MS);
    throttleTimer = setTimer(() => {
      throttleTimer = null;
      const now = speedLimited || thermalHot;
      if (now === throttled) return;
      throttled = now; lastSwitch = clock();
      refresh();
    }, Math.max(0, at - clock()));
    throttleTimer?.unref?.();
  }

  // The disk cache size applies to a session that starts after this call: run it before app.whenReady.
  function applyLaunchSwitches() {
    app.commandLine.appendSwitch('disk-cache-size', String(limits().diskCacheBytes));
  }

  // Once the app is ready: what only Chromium knows (is the GPU really drawing?) and power events.
  function checkGpu() {
    try {
      const status = app.getGPUFeatureStatus?.() || {};
      gpuSoftware = app.isHardwareAccelerationEnabled?.() === false || /^disabled/.test(String(status.gpu_compositing || ''));
    } catch { /* leave it off */ }
    refresh();
  }
  function start() {
    checkGpu();
    try {
      const powerMonitor = typeof deps.powerMonitor === 'function' ? deps.powerMonitor() : deps.powerMonitor; // only usable once the app is ready
      powerMonitor?.on('speed-limit-change', (details) => throttleReport({ speedLimited: Number(details?.limit) > 0 && Number(details.limit) < 100 }));
      powerMonitor?.on('thermal-state-change', (details) => throttleReport({ thermalHot: ['serious', 'critical'].includes(details?.state) }));
    } catch { /* not supported here */ }
    refresh();
  }
  lastActive = active();

  // Runs fn now, or after the mode's startup delay when it is on: for work nobody is waiting for.
  const later = (fn) => { const delay = limits().startupDelayMs; if (!delay) return fn(); return setTimeout(fn, delay).unref?.(); };

  return { mode, active, info, limits, reasons, refresh, start, checkGpu, later, applyLaunchSwitches };
}

// ---- disk cache housekeeping ----
// Chromium's HTTP cache honours --disk-cache-size (applyLaunchSwitches), but its compiled-JavaScript
// cache ("Code Cache") has no cap and reached ~300 MB on a normal profile. Once a week (a stamp file's
// modification time), before Chromium opens it, measure that folder; over the cap it is renamed aside
// (fast) and deleted in the background. It refills on its own as pages load.
const WEEK = 7 * 86400e3;

function folderBytes(dir, limit = Infinity) {
  let total = 0;
  const stack = [dir];
  while (stack.length && total <= limit) {
    const current = stack.pop();
    let entries;
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else { try { total += fs.statSync(full).size; } catch { /* vanished */ } }
    }
  }
  return total;
}

// Returns what it did: 'skipped' (checked recently), 'kept' or 'trimmed'.
function trimCodeCache(userData, capBytes, { now = Date.now(), every = WEEK } = {}) {
  const stamp = path.join(userData, 'code-cache-check');
  const dir = path.join(userData, 'Code Cache');
  const leftover = `${dir}.old`;
  if (fs.existsSync(leftover)) fs.promises.rm(leftover, { recursive: true, force: true }).catch(() => {});
  try { if (every > 0 && now - fs.statSync(stamp).mtimeMs < every) return 'skipped'; } catch { /* never checked */ }
  try { fs.writeFileSync(stamp, String(now)); } catch { /* read-only profile: check again next time */ }
  if (!fs.existsSync(dir) || folderBytes(dir, capBytes) <= capBytes) return 'kept';
  try {
    fs.rmSync(leftover, { recursive: true, force: true });
    fs.renameSync(dir, leftover);
    fs.promises.rm(leftover, { recursive: true, force: true }).catch(() => {});
    return 'trimmed';
  } catch { return 'kept'; }
}

// The compile cache (main.js enables it in <tmp>/lumen-compile-cache): one folder per Node version, named like "v24.19.0-x64-ab12cd34",
// with one small file per compiled module. Nothing else removes anything, so each release and each build folder left its entries behind.
// Once a week (a stamp file in the root), folders of any other Node version go, and files not written for 30 days inside the current ones
// (they refill on their own at the next launch). Async and one entry at a time, so it never holds the main process. It only ever touches
// direct children of the root: every path is resolved and checked against the root first, and links are skipped.
const COMPILE_CACHE_MAX_AGE = 30 * 86400e3;
async function trimCompileCache(root, { version = process.version, now = Date.now(), every = WEEK, maxAge = COMPILE_CACHE_MAX_AGE } = {}) {
  const fsp = fs.promises;
  const base = path.resolve(root);
  const inside = (p) => path.dirname(path.resolve(p)) === base;
  const stamp = path.join(base, '.trim-check');
  try { if (every > 0 && now - (await fsp.stat(stamp)).mtimeMs < every) return { skipped: true, folders: 0, files: 0 }; } catch { /* never checked, or no cache yet */ }
  let top;
  try { top = await fsp.readdir(base, { withFileTypes: true }); } catch { return { skipped: true, folders: 0, files: 0 }; }
  try { await fsp.writeFile(stamp, String(now)); } catch { /* read-only: check again next time */ }
  let folders = 0; let files = 0;
  for (const entry of top) {
    const dir = path.join(base, entry.name);
    if (!entry.isDirectory() || entry.isSymbolicLink() || !inside(dir)) continue;
    if (!entry.name.startsWith(`${version}-`)) { // another Node version's cache
      try { await fsp.rm(dir, { recursive: true, force: true }); folders++; } catch { /* in use: next week */ }
      continue;
    }
    let names;
    try { names = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const f of names) {
      const file = path.join(dir, f.name);
      if (!f.isFile() || !inside(dir) || path.dirname(file) !== dir) continue;
      try {
        if (now - (await fsp.stat(file)).mtimeMs <= maxAge) continue;
        await fsp.unlink(file); files++;
      } catch { /* gone, or in use */ }
    }
  }
  return { skipped: false, folders, files };
}

module.exports = { THROTTLE_ENTER_MS, THROTTLE_LEAVE_MS, THROTTLE_MIN_GAP_MS, create, hardwareReasons, trimCodeCache, trimCompileCache, folderBytes, LIMITS, MODES };
