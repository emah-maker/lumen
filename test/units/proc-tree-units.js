// scripts/test/proc-tree.js and test/helpers/_app-reaper.js: a run's whole process tree goes when the run ends, however it ends. A runner
// that killed only its direct child used to leave the suite's hidden Lumen running with no parent (five of them blocked release 0.5.119).
// Plain Node, no Electron: fake trees from test/helpers/_fake-tree.js (a node parent with a node child started detached: on Windows a plain child
// dies with its Node parent anyway, through libuv's kill-on-close job, so only a detached one shows that the tree kill reached it; a relaunched
// Lumen, a detached CLI and the electron.exe MCP bridge under it escape that job the same way), and, for the orphan sweep, a copy of
// node named electron. Covers killTree, runTree's timeout, the exit and Ctrl+C hooks, `e2e-lock.js run --timeout-min`, findOrphans' rules,
// sweepOrphans over a real process listing, and the app reaper after a hard kill of the test process (with a control run where it is off).
require('../helpers/_tmp-cleanup');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const tree = require('../../scripts/test/proc-tree');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
const FAKE = path.join(__dirname, '..', 'helpers', '_fake-tree.js');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-proc-tree-'));
let n = 0;
const pidfile = () => path.join(base, `pids-${++n}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readPids = async (f, count, ms = 15000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { const p = fs.readFileSync(f, 'utf8').trim().split(/\s+/).map(Number).filter(Boolean); if (p.length >= count) return p; } catch { /* not yet */ }
    await sleep(30);
  }
  return [];
};
// Waits up to ms for every pid to be gone: true when they all are.
const allGone = async (pids, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (pids.every((p) => !tree.alive(p))) return true; await sleep(100); } return pids.every((p) => !tree.alive(p)); };
const leftovers = new Set();
// A pid this test recorded may belong to someone else by the time it is cleaned up: Windows hands a freed pid to the next process that starts,
// and this suite runs next to hundreds of others, so a kill by a remembered pid ended another suite's process (it died with exit 1 and no
// output). A recorded pid is only ended while the process on it is still one of this test's own (its command line names the fake tree or
// this test's temp folder).
const ours = (pid) => {
  if (!tree.alive(pid)) return false;
  const r = process.platform === 'win32'
    ? spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}"; if ($p) { $p.CommandLine + ' ' + $p.ExecutablePath }`], { encoding: 'utf8', windowsHide: true, timeout: 30000 })
    : spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 15000 });
  const line = String(r.stdout || '').replace(/\\/g, '/').toLowerCase();
  return line.includes('_fake-tree.js') || line.includes(base.replace(/\\/g, '/').toLowerCase());
};
const killOurs = (pid) => { if (ours(pid)) tree.killTree(pid); };
const keep = (pids) => { for (const p of pids) leftovers.add(p); return pids; };
const exitOf = (child) => new Promise((r) => child.on('exit', (code, sig) => r({ code, sig })));

(async () => {
  // killTree: a parent and the child it started both go.
  {
    const f = pidfile();
    const p = spawn(process.execPath, [FAKE, 'parent', f, 'detached'], { stdio: 'ignore', windowsHide: true });
    const pids = keep(await readPids(f, 2));
    check('the fake tree started (parent + child)', pids.length === 2 && pids.every(tree.alive), pids.join(' '));
    tree.killTree(p.pid);
    check('killTree stops the parent and its child', await allGone(pids), pids.filter(tree.alive).join(' '));
  }

  // runTree's timeout kills the whole tree, not only the direct child.
  {
    const f = pidfile();
    const t0 = Date.now();
    const runP = tree.runTree(process.execPath, [FAKE, 'parent', f, 'detached'], { stdio: 'ignore', timeoutMs: 1500 });
    const pids = keep(await readPids(f, 2));
    const r = await runP;
    check('runTree reports the timeout', r.timedOut === true && Date.now() - t0 < 10000, JSON.stringify(r));
    check('on the timeout the grandchild goes too', await allGone(pids), pids.filter(tree.alive).join(' '));
  }
  // runTree without a timeout: the exit code comes back.
  {
    const r = await tree.runTree(process.execPath, ['-e', 'process.exit(7)'], { stdio: 'ignore' });
    check('runTree resolves with the exit code', r.code === 7 && !r.timedOut && !r.error, JSON.stringify(r));
    const bad = await tree.runTree(path.join(base, 'no-such-program.exe'), [], { stdio: 'ignore' });
    check('runTree resolves (with the error) when the command cannot start', bad.code === null && bad.error, JSON.stringify(bad));
  }

  // A runner that exits (process.exit) or gets Ctrl+C takes its tracked trees with it.
  for (const how of ['exit', 'sigint']) {
    const f = pidfile();
    const r = spawn(process.execPath, [FAKE, 'runner', f, how], { stdio: 'ignore', windowsHide: true });
    const done = exitOf(r);
    const pids = keep(await readPids(f, 2));
    const { code } = await done;
    check(`runner ${how}: it ended (${how === 'exit' ? 'code 3' : 'code 130, as for an unhandled Ctrl+C'})`, code === (how === 'exit' ? 3 : 130), String(code));
    check(`runner ${how}: the tree it spawned is gone`, pids.length === 2 && await allGone(pids), `${pids.join(' ')} alive: ${pids.filter(tree.alive).join(' ')}`);
  }

  // e2e-lock.js run --timeout-min: the command's tree goes on the timeout, exit code 124, the lock is released.
  {
    const lockDir = path.join(base, 'lock');
    const f = pidfile();
    const env = { ...process.env, LUMEN_E2E_LOCK_DIR: lockDir };
    delete env.LUMEN_E2E_LOCK_HELD; delete env.LUMEN_E2E_RESERVED;
    const t0 = Date.now();
    const r = spawn(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'test', 'e2e-lock.js'), 'run', '--owner', 'proc-tree-units', '--timeout-min', '0.03', '--', process.execPath, FAKE, 'parent', f, 'detached'], { env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let err = '';
    r.stderr.on('data', (d) => { err += d; });
    const done = exitOf(r);
    const pids = keep(await readPids(f, 2));
    const { code } = await done;
    check('e2e-lock run --timeout-min: exit code 124 after the timeout', code === 124 && Date.now() - t0 < 15000, `${code} ${err}`);
    check('e2e-lock run --timeout-min: it says it stopped the command and what it started', /timed out after 2s: stopped it and everything it started/.test(err), err);
    check('e2e-lock run --timeout-min: the command\'s whole tree is gone', await allGone(pids), pids.filter(tree.alive).join(' '));
    check('e2e-lock run --timeout-min: the lock is released', !fs.existsSync(lockDir));
  }

  // findOrphans: the rules, over a made-up listing.
  {
    const now = 10_000_000;
    const root = process.platform === 'win32' ? 'C:\\repo' : '/repo';
    const exe = process.platform === 'win32' ? 'C:\\repo\\.claude\\worktrees\\x\\node_modules\\electron\\dist\\electron.exe' : '/repo/.claude/worktrees/x/node_modules/electron/dist/electron';
    const name = process.platform === 'win32' ? 'electron.exe' : 'electron';
    const old = now - 10 * 60000;
    const procs = [
      { pid: 10, ppid: 4, name: 'node.exe', exe: '', cmd: '', started: old - 1000 }, // a live test process
      { pid: 11, ppid: 10, name, exe, cmd: exe, started: old }, // its app: parent alive
      { pid: 12, ppid: 99, name, exe, cmd: exe, started: old }, // parent 99 gone: orphan
      { pid: 13, ppid: 12, name, exe, cmd: `${exe} --type=renderer`, started: old }, // the orphan's renderer: its parent (12) lives, so not a root
      { pid: 14, ppid: 98, name, exe, cmd: exe, started: now - 60000 }, // parent gone but only a minute old
      { pid: 15, ppid: 97, name, exe: 'C:\\Users\\me\\AppData\\Local\\Programs\\Lumen\\electron.exe', cmd: 'x', started: old }, // outside the repo
      { pid: 16, ppid: 98, name: 'node.exe', exe: '', cmd: '', started: old }, // not Electron
      { pid: 17, ppid: 20, name, exe, cmd: exe, started: old }, // parent pid 20 was reused by a newer process
      { pid: 20, ppid: 4, name: 'svchost.exe', exe: '', cmd: '', started: now - 1000 },
    ];
    const got = tree.findOrphans(procs, { roots: [root], minAgeMs: 3 * 60000, now, selfPid: 1 }).map((p) => p.pid).sort((a, b) => a - b);
    check('findOrphans: a dead parent and a reused parent pid count; a live parent, a young one, one outside the repo and non-Electron do not', JSON.stringify(got) === JSON.stringify([12, 17]), JSON.stringify(got));
    check('findOrphans: no roots, no orphans (never sweeps the whole machine)', tree.findOrphans(procs, { roots: [], now, minAgeMs: 0 }).length === 0);
    check('elapsedSec reads ps etime (mm:ss, hh:mm:ss, dd-hh:mm:ss); the POSIX listing uses it (macOS ps has no etimes)', tree.elapsedSec('05:07') === 307 && tree.elapsedSec('2:03:04') === 7384 && tree.elapsedSec('1-00:00:10') === 86410 && tree.elapsedSec('x') === null, [tree.elapsedSec('05:07'), tree.elapsedSec('2:03:04'), tree.elapsedSec('1-00:00:10')].join(' '));
    const killed = [];
    const said = [];
    tree.sweepOrphans({ roots: [root], minAgeMs: 0, list: () => procs, kill: (pid) => killed.push(pid), log: (m) => said.push(m) });
    check('sweepOrphans kills each orphan tree once, from its root (not the renderer under it)', JSON.stringify(killed.sort((a, b) => a - b)) === JSON.stringify([12, 14, 17]), JSON.stringify(killed));
    check('sweepOrphans says what it stopped', said.length === 3 && /orphaned Electron \(pid 12, parent 99 gone/.test(said.join('\n')), said.join('\n'));
  }

  // sweepOrphans over the real process listing: a copy of node named electron, orphaned, is stopped; one with a live parent is not.
  if (process.platform === 'win32') {
    const dir = path.join(base, 'repo', 'node_modules', 'electron', 'dist');
    fs.mkdirSync(dir, { recursive: true });
    const fakeExe = path.join(dir, 'electron.exe');
    try { fs.linkSync(process.execPath, fakeExe); } catch { fs.copyFileSync(process.execPath, fakeExe); }
    const f = pidfile();
    const maker = spawn(process.execPath, [FAKE, 'orphan-maker', fakeExe, f], { stdio: 'ignore', windowsHide: true });
    await exitOf(maker);
    const [orphan] = keep(await readPids(f, 1));
    const kept = spawn(fakeExe, ['-e', 'setInterval(() => {}, 1e9)'], { stdio: 'ignore', windowsHide: true });
    keep([kept.pid]);
    await sleep(500);
    const listed = tree.listProcs();
    check('listProcs sees the fake electron with its executable path', listed.some((p) => p.pid === orphan && /electron\.exe$/i.test(p.exe) && p.started > 0), JSON.stringify(listed.find((p) => p.pid === orphan)));
    const said = [];
    const found = tree.sweepOrphans({ roots: [path.join(base, 'repo')], minAgeMs: 0, log: (m) => said.push(m) });
    check('sweepOrphans finds exactly the orphan', found.map((p) => p.pid).join() === String(orphan), JSON.stringify(found));
    check('the orphan is stopped', await allGone([orphan]), String(orphan));
    check('the fake electron whose parent (this test) lives is left alone', tree.alive(kept.pid));
    check('the sweep logged the stop', /orphaned Electron \(pid \d+, parent \d+ gone/.test(said.join('\n')), said.join('\n'));
    tree.killTree(kept.pid);
  } else console.log('SKIP  sweepOrphans over a real listing (Windows only: elsewhere an orphan is reparented to a subreaper, not always init)');

  // The watcher's pick (_app-reaper-watch.js targets): the live app and its descendants, or a dead app's descendants, by parent pid and start time.
  {
    const { targets } = require('../helpers/_app-reaper-watch');
    const now = 1_000_000;
    const procs = [
      { pid: 50, ppid: 1, started: now - 9000 }, // the app, alive
      { pid: 51, ppid: 50, started: now - 8000 }, // its renderer
      { pid: 52, ppid: 51, started: now - 7000 }, // under that
      { pid: 60, ppid: 40, started: now - 6000 }, // a detached CLI of app 40, which died just now
      { pid: 61, ppid: 60, started: now - 5000 }, // the MCP bridge under the CLI
      { pid: 62, ppid: 40, started: now - 500 }, // pid 40 reused: a child started after app 40 died is someone else's
      { pid: 70, ppid: 45, started: now - 3000 }, // child of app 45, closed by the test long ago
      { pid: 80, ppid: 50, started: now - 20000 }, // "child" of 50 that started before 50: a stale parent pid, not ours
    ];
    const apps = new Map([[50, { since: now - 9000, deadAt: null }], [40, { since: now - 10000, deadAt: now - 1500 }], [45, { since: now - 60000, deadAt: now - 30000 }]]);
    const got = targets(apps, procs, now).map((p) => p.pid).sort((x, y) => x - y);
    check("watcher targets: a live app with its tree, a just-dead app's detached descendants; not a reused pid's, an older process's or a long-closed app's", JSON.stringify(got) === JSON.stringify([50, 51, 52, 60, 61]), JSON.stringify(got));
  }

  // The app reaper: a test process killed hard (no handler of its own runs). The app dies with it (Node's job), but the process the app started
  // detached (a relaunch, a CLI) lives on unless the watcher stops it; the control run, with the reaper off, shows that it does live on.
  for (const on of [true, false]) {
    const f = pidfile();
    const env = { ...process.env, LUMEN_APP_REAPER_MATCH: String.raw`_fake-tree\.js"? parent`, LUMEN_APP_REAPER: on ? '1' : '0' };
    const host = spawn(process.execPath, [FAKE, 'reaper-host', f], { env, stdio: 'ignore', windowsHide: true });
    const pids = keep(await readPids(f, 3));
    const [, app, escaped] = pids;
    check(`reaper ${on ? 'on' : 'off'}: the host, its app and the app's detached child run`, pids.length === 3 && pids.every(tree.alive), pids.join(' '));
    process.kill(host.pid, 'SIGKILL'); // TerminateProcess on Windows: no exit handler in the host runs
    await exitOf(host);
    if (on) check('reaper on: after a hard kill of the test process its app and what the app started detached are stopped', await allGone([app, escaped], 15000), [app, escaped].filter(tree.alive).join(' '));
    else {
      await sleep(4000);
      check('reaper off (control): what the app started detached outlives the hard-killed test process', tree.alive(escaped), String(escaped));
      for (const p of [app, escaped]) killOurs(p);
    }
  }

  for (const p of leftovers) if (ours(p)) { console.log(`NOTE  cleaning up pid ${p}`); tree.killTree(p); }
  try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* the exit sweep */ }
  console.log(failures ? `\n${failures} proc-tree check(s) failed` : '\nall proc-tree checks passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); for (const p of leftovers) killOurs(p); process.exit(1); });
