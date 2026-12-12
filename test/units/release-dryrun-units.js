// release.js --dry-run on this checkout (scripts/release/release.js): the plan it prints, with --checks-only --serial-checks, and with --resume.
// Moved out of release-tooling-units.js: each dry run works out the suite selection from every change since the last tag, which takes
// ~15 s apiece on Windows and grows with the release, and the three of them pushed that suite past the 120 s unit limit
// (scripts/test/test-units.js) in the 0.5.137 checks. Plain Node plus git; LUMEN_RELEASE_OFFLINE keeps it off the network.
require('../helpers/_tmp-cleanup'); // removes the temp folders this suite makes when it exits, pass or fail
const path = require('path');
const { spawnSync } = require('child_process');

let failures = 0;
const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 600)}`}`); };
// the dry run itself, when origin/main is here
const root = path.join(__dirname, '..', '..');
const have = spawnSync('git', ['rev-parse', '-q', '--verify', 'origin/main'], { cwd: root, encoding: 'utf8' }).status === 0;
if (have) {
  const offline = { ...process.env, LUMEN_RELEASE_OFFLINE: '1' }; // no gh lookup of an old tag's release PR, no fetch of a missing commit
  const dry = (...a) => spawnSync(process.execPath, [path.join(root, 'scripts', 'release', 'release.js'), 'patch', '--dry-run', ...a], { cwd: root, encoding: 'utf8', timeout: 60000, env: offline });
  const d = dry();
  const at = (re) => d.stdout.search(re);
  check('dry-run: prints the new plan (preflight before checks, the lanes, the retry policy) and changes nothing', d.status === 0 && at(/preflight: push release/) > 0 && at(/preflight: push release/) < at(/\| checks:/) && /checks lanes:/.test(d.stdout) && /retry up to 5 times/.test(d.stdout) && /nothing was fetched, created, stopped, pushed, dispatched or tagged/.test(d.stdout), d.stdout.slice(-600) + d.stderr);
  const dc = dry('--checks-only', '--serial-checks');
  check('dry-run: --checks-only --serial-checks plans no push and one lane', dc.status === 0 && !/pr: push/.test(dc.stdout) && /one after another/.test(dc.stdout) && /stop here/.test(dc.stdout), dc.stdout.slice(-400));
  const dr = spawnSync(process.execPath, [path.join(root, 'scripts', 'release', 'release.js'), '--resume', '--dry-run'], { cwd: root, encoding: 'utf8', timeout: 60000, env: offline });
  check('dry-run: --resume --dry-run runs and says what it would do', dr.status === 0 && /--resume/.test(dr.stdout), dr.stdout.slice(-300) + dr.stderr);
} else console.log('SKIP  dry-run: no origin/main here');

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
