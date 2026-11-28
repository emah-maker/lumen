// Every test suite requires this first (`require('./_tmp-cleanup')`): the folders it makes straight under the temp folder
// with fs.mkdtemp* (throwaway Lumen profiles, fake CLI homes, ...) are removed when the process exits, whether the suite passed,
// failed (process.exit) or threw. Without it a failing or interrupted run left them behind, and each profile's grok-home held
// another hard link to the user's real ~/.grok/auth.json until NTFS's 1023-link limit broke Lumen's sign-in linking.
// A killed suite (timeout) can't run this: scripts/test/test-tmp.js gives every suite its own TEMP folder and removes it afterwards.
// It also installs the app reaper (_app-reaper.js): every Lumen this process launches is stopped when the process ends, even when it is
// killed hard. That needs it required before playwright-core, which copies child_process's functions when it loads.
require('./_app-reaper');
const fs = require('fs');
const os = require('os');
const path = require('path');

if (!global.__lumenTmpCleanup) {
  global.__lumenTmpCleanup = true;
  const made = new Set();
  const root = path.resolve(os.tmpdir());
  const track = (dir) => { const r = path.resolve(String(dir)); if (path.dirname(r) === root) made.add(r); return dir; };

  const sync = fs.mkdtempSync;
  fs.mkdtempSync = function mkdtempSync(...args) { return track(sync.apply(this, args)); };
  const cb = fs.mkdtemp;
  fs.mkdtemp = function mkdtemp(...args) {
    const done = args[args.length - 1];
    if (typeof done === 'function') args[args.length - 1] = (err, dir) => { if (!err) track(dir); done(err, dir); };
    return cb.apply(this, args);
  };
  const promise = fs.promises.mkdtemp;
  fs.promises.mkdtemp = async function mkdtemp(...args) { return track(await promise.apply(this, args)); };

  process.on('exit', () => {
    for (const dir of made) {
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* still in use: the runner's per-suite TEMP folder sweeps it */ }
    }
  });
  // A suite's own clean-up of a folder it made (after its checks ran) must not fail the suite when Windows still holds a closed
  // Lumen's files (EPERM / EBUSY after its retries): that took hardening, apple-music-ui and others down with every check passed.
  // The folder is left for the exit handler above and the runner's per-suite TEMP sweep. Anything outside the temp folder, and every
  // other error, still throws.
  const rm = fs.rmSync;
  fs.rmSync = function rmSync(target, ...rest) {
    try { return rm.call(this, target, ...rest); } catch (e) {
      const inTmp = typeof target === 'string' && path.resolve(target).toLowerCase().startsWith(root.toLowerCase() + path.sep);
      if (inTmp && (e.code === 'EPERM' || e.code === 'EBUSY')) { console.log(`NOTE  ${path.basename(target)} is still in use (${e.code}); left for the sweep`); return undefined; }
      throw e;
    }
  };
  // Ctrl+C / a terminated run still goes through the exit handler above.
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(1));
}
