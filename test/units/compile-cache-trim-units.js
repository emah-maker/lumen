// Plain Node checks of the weekly compile-cache trim (features/performance.js trimCompileCache): another Node version's folders go,
// old files in the current folders go, nothing outside the cache root is touched, and the check runs once a week.
const fs = require('fs');
const os = require('os');
const path = require('path');
const perf = require('../../src/features/performance');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
const DAY = 86400e3;

function put(file, ageMs, now) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'x');
  const t = new Date(now - ageMs);
  fs.utimesSync(file, t, t);
}

(async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-cc-')));
  const root = path.join(tmp, 'lumen-compile-cache');
  const outside = path.join(tmp, 'keep-me');
  const now = Date.now();
  const V = 'v24.22.1';
  put(path.join(outside, 'a.txt'), 90 * DAY, now);
  put(path.join(root, `${V}-x64-aaaa1111`, 'fresh'), 1 * DAY, now);
  put(path.join(root, `${V}-x64-aaaa1111`, 'old'), 45 * DAY, now);
  put(path.join(root, `${V}-x64-bbbb2222`, 'old2'), 31 * DAY, now);
  put(path.join(root, 'v24.19.0-x64-cccc3333', 'f'), 1 * DAY, now); // another version, even when fresh
  put(path.join(root, 'v24.2.1-x64-dddd4444', 'f'), 1 * DAY, now);
  put(path.join(root, 'stray-file'), 90 * DAY, now); // a loose file at the root is not a version folder: left alone
  fs.mkdirSync(path.join(root, `${V}-x64-aaaa1111`, 'sub'), { recursive: true }); // a subfolder inside a current folder is not touched
  put(path.join(root, `${V}-x64-aaaa1111`, 'sub', 'deep-old'), 90 * DAY, now);

  const r = await perf.trimCompileCache(root, { version: V, now });
  const has = (...p) => fs.existsSync(path.join(root, ...p));
  check('other Node versions\' folders are removed (and v24.2.1 does not pass for v24.22.1)', !has('v24.19.0-x64-cccc3333') && !has('v24.2.1-x64-dddd4444') && r.folders === 2, JSON.stringify(r));
  check('current-version folders stay, even two with different hashes', has(`${V}-x64-aaaa1111`) && has(`${V}-x64-bbbb2222`), '');
  check('files under 30 days old are kept, older ones removed', has(`${V}-x64-aaaa1111`, 'fresh') && !has(`${V}-x64-aaaa1111`, 'old') && !has(`${V}-x64-bbbb2222`, 'old2') && r.files === 2, JSON.stringify(r));
  check('a subfolder in a current folder and a loose file at the root are not touched', has(`${V}-x64-aaaa1111`, 'sub', 'deep-old') && has('stray-file'), '');
  check('nothing outside the cache root is touched', fs.existsSync(path.join(outside, 'a.txt')), '');
  check('a stamp file records the check', has('.trim-check'), '');

  put(path.join(root, 'v24.0.0-x64-eeee5555', 'f'), 0, now);
  const again = await perf.trimCompileCache(root, { version: V, now: now + 2 * DAY });
  check('a check made this week is not repeated', again.skipped === true && has('v24.0.0-x64-eeee5555'), JSON.stringify(again));
  const later = await perf.trimCompileCache(root, { version: V, now: now + 8 * DAY });
  check('a week later it runs again', later.skipped === false && !has('v24.0.0-x64-eeee5555') && later.folders === 1, JSON.stringify(later));

  const none = await perf.trimCompileCache(path.join(tmp, 'missing'), { version: V, now });
  check('a missing cache folder is not an error', none.skipped === true && !fs.existsSync(path.join(tmp, 'missing')), JSON.stringify(none));

  // a link at the root pointing elsewhere is skipped, never followed
  try {
    fs.symlinkSync(outside, path.join(root, 'v23.0.0-link'), 'junction');
    await perf.trimCompileCache(root, { version: V, now: now + 20 * DAY });
    check('a link at the root is not followed', fs.existsSync(path.join(outside, 'a.txt')), '');
  } catch { console.log('INFO  links not available here: link check skipped'); }

  fs.rmSync(tmp, { recursive: true, force: true });
  if (failures) { console.log(`\n${failures} FAILED`); process.exit(1); }
  console.log('\nall passed');
})();
