// For test/e2e/desktop-helper.js: a run on the hidden desktop that leaves a process behind (detached, so only the run's job object ends it),
// writes its pid to the file given, then ends badly ("crash") or waits to be killed. The process left behind ends by itself after a minute.
const cp = require('child_process');
const fs = require('fs');
const onHiddenDesktop = require('./hidden-desktop');

(async () => {
  await onHiddenDesktop(__filename);
  const left = cp.spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: 'ignore', windowsHide: true });
  left.unref();
  fs.writeFileSync(process.argv[2], String(left.pid));
  if (process.argv[3] === 'crash') process.exit(7);
  setTimeout(() => {}, 60000);
})();
