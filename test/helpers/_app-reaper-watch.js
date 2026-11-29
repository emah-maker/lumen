// The watcher behind _app-reaper.js: node _app-reaper-watch.js <test pid>. Reads app pids, one per line, on stdin. When stdin ends (the test
// process exited or was killed: the OS closes the pipe either way) it stops what those apps left running, then exits.
// What there is to stop: on Windows the app's main process usually dies with the test already (Node puts its direct children in a job that is
// killed with it), but not what the app started outside that job: a relaunched Lumen (app.relaunch), a detached CLI and the electron.exe MCP
// bridge under it, a helper. Those keep the dead app's pid as their parent pid, so one process listing finds them: every live process whose
// parent is a registered app (alive, or dead since the last 2-second check) and that started after it, and so on down. Each is stopped with
// its tree. A run whose apps had all closed before it ended (the normal case: playwright closes them) lists nothing and exits at once.
// Dead pids are noted every 2 s, so a pid the system hands out again later is never mistaken for the app.
const tree = require('../../scripts/test/proc-tree');

const apps = new Map(); // pid -> { since: epoch ms registered, deadAt: epoch ms first seen dead, or null }
const main = require.main === module; // (test/units/proc-tree-units.js requires it for targets())

let buf = '';
if (main) process.stdin.setEncoding('utf8');
if (main) process.stdin.on('data', (d) => {
  buf += d;
  let nl;
  while ((nl = buf.indexOf('\n')) !== -1) {
    const pid = Number(buf.slice(0, nl).trim());
    buf = buf.slice(nl + 1);
    if (Number.isInteger(pid) && pid > 0 && !apps.has(pid)) apps.set(pid, { since: Date.now(), deadAt: null });
  }
});
const check = () => { const now = Date.now(); for (const a of apps.entries()) if (a[1].deadAt === null && !tree.alive(a[0])) a[1].deadAt = now; };
const timer = main ? setInterval(check, 2000) : null;

// The processes to stop, from a listing ([{ pid, ppid, started }]): the live apps, and every live descendant of an app (live or recently dead).
// A child counts only if it started after its parent (and, for a dead parent, before it died): a reused pid's children never do.
function targets(apps, procs, now = Date.now()) {
  const byParent = new Map();
  for (const p of procs) { if (!byParent.has(p.ppid)) byParent.set(p.ppid, []); byParent.get(p.ppid).push(p); }
  const live = new Map(procs.map((p) => [p.pid, p]));
  const out = new Map();
  const queue = [];
  for (const [pid, a] of apps) {
    if (a.deadAt !== null && now - a.deadAt > 4000) continue; // long dead (closed by the test): whatever it left was the test's business
    const self = live.get(pid);
    const started = self && self.started != null ? self.started : a.since - 5000;
    const diedBy = self ? Infinity : (a.deadAt !== null ? a.deadAt : now); // (first seen dead: it died at most 2 s before)
    if (self) out.set(pid, self);
    queue.push({ pid, started, diedBy });
  }
  while (queue.length) {
    const { pid, started, diedBy } = queue.shift();
    for (const c of byParent.get(pid) || []) {
      if (out.has(c.pid) || c.started == null || c.started < started - 1000 || c.started > diedBy) continue;
      out.set(c.pid, c);
      queue.push({ pid: c.pid, started: c.started, diedBy: Infinity });
    }
  }
  return [...out.values()];
}

let done = false;
const finish = () => {
  if (done) return;
  done = true;
  clearInterval(timer);
  check();
  const now = Date.now();
  const recent = [...apps.values()].some((a) => a.deadAt === null || now - a.deadAt <= 4000);
  if (recent) {
    try {
      const found = targets(apps, tree.listProcs(), now);
      for (const p of found) tree.killTree(p.pid); // each one: a detached descendant is outside its parent's process group off Windows
    } catch { /* a safety net: nothing to report to */ }
  }
  process.exit(0);
};
if (main) { process.stdin.on('end', finish); process.stdin.on('close', finish); process.stdin.on('error', finish); }

module.exports = { targets };
