// Process trees for the test and release runners: when a run ends, however it ends, everything it started goes with it.
// A runner that killed only its direct child (a `timeout` around `node test/e2e/x.js`, spawnSync's own timeout, child.kill() on Windows) left
// the suite's hidden Lumen running with no parent; five of those blocked release 0.5.119 ("electron is running under the repo…").
//   killTree(pid)                       stops a process and everything under it, synchronously (Windows: taskkill /T /F; elsewhere its process group)
//   spawnTree(cmd, args, opts)          spawn(), in its own process group off Windows, and tracked: on this process's exit, Ctrl+C, SIGTERM, SIGHUP
//                                       or SIGBREAK every tracked child that still runs has its tree killed
//   runTree(cmd, args, { timeoutMs })   spawnTree, resolved on close as { code, signal, timedOut, error }; on timeout the whole tree is killed
//   listProcs() / findOrphans() / sweepOrphans()   Electron processes under the repo whose parent is gone (the orphans a hard kill leaves)
// Unit tests: test/units/proc-tree-units.js. Docs: docs/releasing.md ("Orphaned Electron").
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const isWin = process.platform === 'win32';

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

// Stops pid and its descendants. Synchronous, so it works inside an 'exit' handler. Never throws.
function killTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return;
  if (isWin) {
    try { spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 15000 }); } catch { /* fall through */ }
    if (alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    return;
  }
  // Off Windows: the descendants first (a detached one left the process group), found by parent pid, then the group and the process.
  const kids = new Map();
  try {
    const r = spawnSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8', timeout: 15000 });
    for (const m of String(r.stdout || '').matchAll(/^\s*(\d+)\s+(\d+)\s*$/gm)) { const pp = Number(m[2]); if (!kids.has(pp)) kids.set(pp, []); kids.get(pp).push(Number(m[1])); }
  } catch { /* no ps: the group kill below still runs */ }
  const all = [];
  const walk = (p) => { for (const c of kids.get(p) || []) if (!all.includes(c) && c !== process.pid) { all.push(c); walk(c); } };
  walk(pid);
  try { process.kill(-pid, 'SIGKILL'); } catch { /* not a group leader, or gone */ }
  try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
  for (const c of all) { try { process.kill(c, 'SIGKILL'); } catch { /* gone */ } }
}

// ---------------------------------------------------------------------------------------------------------- tracked children

const tracked = new Set();
let hooked = false;
function killTracked() { for (const c of [...tracked]) { tracked.delete(c); if (c.exitCode === null && c.signalCode === null) killTree(c.pid); } }
// On a signal the trees go first (prepended, so another handler that re-raises the signal and ends the process cannot skip it); then, when no
// other handler is left to decide, the process ends the way an unhandled signal would have ended it.
const SIGNALS = isWin ? ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] : ['SIGINT', 'SIGTERM', 'SIGHUP'];
const CODES = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129, SIGBREAK: 149 };
const onSignal = (sig) => () => { killTracked(); if (process.listenerCount(sig) <= 1) process.exit(CODES[sig] || 1); };
const signalHandlers = Object.fromEntries(SIGNALS.map((s) => [s, onSignal(s)]));
function hook() {
  if (hooked) return;
  hooked = true;
  process.on('exit', killTracked);
  for (const s of SIGNALS) process.prependListener(s, signalHandlers[s]);
}

function track(child) {
  if (!child || !child.pid) return child;
  hook();
  tracked.add(child);
  child.once('exit', () => tracked.delete(child));
  return child;
}

// spawn() whose whole tree is killed when this process ends. Off Windows the child leads its own process group, so killTree reaches its children.
function spawnTree(cmd, args = [], opts = {}) {
  const child = spawn(cmd, args, { windowsHide: true, ...opts, detached: isWin ? Boolean(opts.detached) : true });
  return track(child);
}

// -> Promise<{ code, signal, timedOut, error }>. The tree is killed after timeoutMs (0: never) and when this process ends.
function runTree(cmd, args = [], { timeoutMs = 0, ...opts } = {}) {
  return new Promise((resolve) => {
    let child;
    try { child = spawnTree(cmd, args, opts); } catch (error) { resolve({ code: null, signal: null, timedOut: false, error }); return; }
    let timedOut = false;
    let error = null;
    const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; killTree(child.pid); }, timeoutMs) : null;
    child.on('error', (err) => { error = err; if (!child.pid) { clearTimeout(timer); resolve({ code: null, signal: null, timedOut, error }); } });
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, timedOut, error }); });
  });
}

// ------------------------------------------------------------------------------------------------------------------ orphans

// Every process as [{ pid, ppid, name, exe, cmd, started }] (started: epoch ms, or null when unknown). exe and cmd are filled only for Electron
// processes (the only ones findOrphans looks at), to keep the listing small. [] when the listing fails.
function listProcs() {
  if (isWin) {
    const ps = [
      '$all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine,CreationDate',
      "$e = [datetime]'1970-01-01'",
      "$all | ForEach-Object { $el = $_.Name -eq 'electron.exe'; $t = if ($_.CreationDate) { [long](($_.CreationDate.ToUniversalTime() - $e).TotalMilliseconds) } else { $null }; [pscustomobject]@{ pid = $_.ProcessId; ppid = $_.ParentProcessId; name = $_.Name; exe = if ($el) { $_.ExecutablePath } else { '' }; cmd = if ($el) { $_.CommandLine } else { '' }; started = $t } } | ConvertTo-Json -Compress",
    ].join('; ');
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 60000, maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0 || !r.stdout) return [];
    try { const d = JSON.parse(r.stdout); return (Array.isArray(d) ? d : [d]).map((p) => ({ pid: p.pid, ppid: p.ppid, name: p.name || '', exe: p.exe || '', cmd: p.cmd || '', started: p.started ?? null })); } catch { return []; }
  }
  // etime ([[dd-]hh:]mm:ss), not etimes: macOS's ps has no etimes and fails on it (the listing came back empty there).
  const r = spawnSync('ps', ['-axo', 'pid=,ppid=,etime=,command='], { encoding: 'utf8', timeout: 30000, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) return [];
  const now = Date.now();
  return r.stdout.split('\n').map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/)).filter((m) => m && elapsedSec(m[3]) != null).map((m) => {
    const cmd = m[4];
    const exe = cmd.split(' ')[0];
    const name = path.basename(exe);
    const el = /electron/i.test(name);
    return { pid: Number(m[1]), ppid: Number(m[2]), name, exe: el ? exe : '', cmd: el ? cmd : '', started: now - elapsedSec(m[3]) * 1000 };
  });
}
// ps's etime, "[[dd-]hh:]mm:ss", in seconds (null: not that shape).
function elapsedSec(s) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(String(s || '').trim());
  return m ? (Number(m[1] || 0) * 86400) + (Number(m[2] || 0) * 3600) + (Number(m[3]) * 60) + Number(m[4]) : null;
}

const norm = (s) => String(s || '').replace(/\\/g, '/').toLowerCase();
const isElectron = (p) => /^electron(\.exe)?$/i.test(p.name || path.basename(p.exe || ''));

// The orphans in a listing: Electron processes under one of `roots` (their executable or command line) whose parent is gone (no such pid, or a
// pid started after the child: reused; off Windows, reparented to init), started at least minAgeMs ago. Pure: test/units/proc-tree-units.js.
function findOrphans(procs, { roots, minAgeMs = 3 * 60000, now = Date.now(), selfPid = process.pid } = {}) {
  const rs = (roots || []).filter(Boolean).map((r) => norm(r).replace(/\/+$/, '') + '/');
  if (!rs.length) return [];
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  return procs.filter((p) => {
    if (!isElectron(p) || p.pid === selfPid) return false;
    const where = norm(p.exe) + ' ' + norm(p.cmd);
    if (!rs.some((r) => where.includes(r))) return false;
    if (p.started == null || now - p.started < minAgeMs) return false;
    if (!isWin && p.ppid === 1) return true;
    const parent = byPid.get(p.ppid);
    if (!parent) return true;
    return parent.started != null && parent.started > p.started;
  });
}

// Stops the orphans under roots (their trees) and says what it stopped through log. -> the orphans found ([] when none).
function sweepOrphans({ roots, minAgeMs = 3 * 60000, list = listProcs, kill = killTree, log = (m) => console.error(m) } = {}) {
  let orphans;
  try { orphans = findOrphans(list(), { roots, minAgeMs }); } catch { return []; }
  // A tree's root only: its own children go with it.
  const pids = new Set(orphans.map((p) => p.pid));
  const tops = orphans.filter((p) => !pids.has(p.ppid));
  for (const p of tops) {
    const mins = p.started != null ? Math.round((Date.now() - p.started) / 60000) : '?';
    try { log(`stopping an orphaned Electron (pid ${p.pid}, parent ${p.ppid} gone, started ${mins} min ago): ${p.exe || p.cmd}`); } catch { /* a logger must not stop the sweep */ }
    kill(p.pid);
  }
  return orphans;
}

// The repo every worktree belongs to (the main checkout: the git common dir's parent), from a folder inside one; null when git cannot tell.
function repoRoot(from = __dirname) {
  const r = spawnSync('git', ['-C', from, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  if (r.status !== 0 || !r.stdout.trim()) return null;
  const dir = path.resolve(r.stdout.trim(), '..');
  return fs.existsSync(dir) ? dir : null;
}

module.exports = { alive, killTree, track, spawnTree, runTree, killTracked, listProcs, findOrphans, sweepOrphans, repoRoot, elapsedSec };
