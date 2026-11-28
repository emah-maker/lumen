// Fake process trees for test/units/proc-tree-units.js (no Electron). Every mode that starts processes writes their pids, space-separated, to
// <pidfile> once they all run.
//   leaf                                   sleeps forever
//   parent <pidfile> [detached]            starts a leaf (a plain child; with `detached`, outside Node's kill-on-close job, as a relaunched
//                                          app or a detached CLI is), writes "<own pid> <leaf pid>", sleeps forever
//   runner <pidfile> <how>                 spawnTree()s a parent (its leaf detached) (scripts/test/proc-tree.js), writes "<parent pid> <leaf pid>", then ends:
//                                          how = exit (process.exit(3)) | sigint (as if Ctrl+C arrived: process.emit('SIGINT'))
//   reaper-host <pidfile>                  requires test/helpers/_app-reaper.js, then spawns `parent <f> detached` (LUMEN_APP_REAPER_MATCH makes
//                                          it count as an app), writes "<own pid> <parent pid> <leaf pid>", sleeps forever
//   orphan-maker <exe> <pidfile>           starts <exe> (a copy of node named electron) detached as a sleeper, writes its pid, exits: an orphan
const fs = require('fs');
const path = require('path');

const [mode, ...rest] = process.argv.slice(2);
const SELF = __filename;
const forever = () => setInterval(() => {}, 1e9);
const waitFile = (f, n, then) => {
  const t = setInterval(() => {
    let parts = [];
    try { parts = fs.readFileSync(f, 'utf8').trim().split(/\s+/).filter(Boolean); } catch { /* not yet */ }
    if (parts.length >= n) { clearInterval(t); then(parts); }
  }, 30);
};

if (mode === 'leaf') forever();
else if (mode === 'parent') {
  const { spawn } = require('child_process');
  const c = spawn(process.execPath, [SELF, 'leaf'], { stdio: 'ignore', windowsHide: true, detached: rest[1] === 'detached' });
  fs.writeFileSync(rest[0], `${process.pid} ${c.pid}`);
  forever();
} else if (mode === 'runner') {
  const [pidfile, how] = rest;
  const tree = require('../../scripts/test/proc-tree');
  const inner = `${pidfile}.inner`;
  tree.spawnTree(process.execPath, [SELF, 'parent', inner, 'detached'], { stdio: 'ignore' });
  waitFile(inner, 2, (parts) => {
    fs.writeFileSync(pidfile, parts.join(' '));
    if (how === 'sigint') process.emit('SIGINT', 'SIGINT');
    else process.exit(3);
  });
} else if (mode === 'reaper-host') {
  require('./_app-reaper');
  const { spawn } = require('child_process');
  const pidfile = rest[0];
  const inner = `${pidfile}.inner`;
  spawn(process.execPath, [SELF, 'parent', inner, 'detached'], { stdio: 'ignore', windowsHide: true });
  waitFile(inner, 2, (parts) => { fs.writeFileSync(pidfile, [process.pid, ...parts].join(' ')); forever(); });
} else if (mode === 'orphan-maker') {
  const [exe, pidfile] = rest;
  const { spawn } = require('child_process');
  const c = spawn(exe, ['-e', 'setInterval(() => {}, 1e9)'], { stdio: 'ignore', windowsHide: true, detached: true });
  c.unref();
  fs.writeFileSync(pidfile, String(c.pid));
  setTimeout(() => process.exit(0), 200);
} else { console.error(`unknown mode ${mode} (${path.basename(SELF)})`); process.exit(2); }
