// The test side of "a run's Lumen goes when the run goes" (docs/releasing.md, "Orphaned Electron"). Required by _tmp-cleanup.js, so by
// nearly every suite. Every Electron this process launches (playwright's _electron.launch or a direct spawn) is registered with one small
// watcher process (_app-reaper-watch.js); when this process ends, however it ends, the watcher stops those apps' process trees.
// An 'exit' handler alone cannot do it: a test killed hard (`timeout` around `node test/e2e/x.js`, a runner's child.kill() on Windows, a
// session stopping a background task) runs no handler at all, and its hidden Lumen used to live on with no parent (five of them blocked
// release 0.5.119). The watcher learns of the end from its stdin: the OS closes the pipe when this process dies, killed or not.
// So nothing changes for a run that ends normally (playwright's own exit handler closes its app first); the watcher then finds nothing alive.
// LUMEN_APP_REAPER=0 turns it off; LUMEN_APP_REAPER_MATCH (a regex over the command) widens what counts as an app (tests of this file).
const childProcess = require('child_process');
const path = require('path');

if (!global.__lumenAppReaper && process.env.LUMEN_APP_REAPER !== '0') {
  global.__lumenAppReaper = true;
  const origSpawn = childProcess.spawn;
  const extra = process.env.LUMEN_APP_REAPER_MATCH ? new RegExp(process.env.LUMEN_APP_REAPER_MATCH, 'i') : null;
  const isApp = (cmd, args) => {
    const c = String(cmd || '');
    if (/(^|[\\/])electron(\.exe)?$/i.test(c)) return true;
    return Boolean(extra && extra.test(`${c} ${(args || []).join(' ')}`));
  };
  let watcher = null;
  const watch = (pid) => {
    if (!Number.isInteger(pid) || pid <= 0) return;
    try {
      if (!watcher) {
        watcher = origSpawn.call(childProcess, process.execPath, [path.join(__dirname, '_app-reaper-watch.js'), String(process.pid)], { detached: true, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
        watcher.on('error', () => { watcher = null; });
        watcher.stdin.on('error', () => { /* the watcher is gone: nothing to tell it */ });
        watcher.unref();
        if (watcher.stdin.unref) watcher.stdin.unref(); // never keeps this process alive
      }
      watcher.stdin.write(`${pid}\n`);
    } catch { /* a safety net: never fail a suite on it */ }
  };
  childProcess.spawn = function spawn(cmd, args, opts) {
    const child = origSpawn.apply(this, arguments);
    try { if (isApp(cmd, Array.isArray(args) ? args : [])) watch(child.pid); } catch { /* ditto */ }
    return child;
  };
  module.exports = { watch };
} else module.exports = { watch: () => {} };
