// The check() / summary / exit code that suites otherwise each write out again, for a suite that covers several things in one run:
//   const { check, part, finish } = require('../helpers/_checks')();
//   await part('scrollbar', async () => { check('hidden away from the edge', ...); });
//   finish();
// Every check prints its own PASS or FAIL line with its own message. A part that throws is one FAIL named after the part, with the error, and
// the parts after it still run: one broken thing never hides the rest. finish() prints the total and exits 1 when anything failed.
module.exports = function checks({ clip = 600 } = {}) {
  let total = 0;
  let failures = 0;
  const check = (label, ok, detail = '') => {
    total++;
    if (!ok) failures++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, clip)}`}`);
  };
  const part = async (name, run) => {
    console.log(`\n--- ${name}`);
    try { await run(); } catch (err) { check(`${name}: ran to its end`, false, (err && err.stack) || err); }
  };
  const finish = () => {
    console.log(failures ? `\n${failures} of ${total} checks failed` : `\nall ${total} checks passed`);
    process.exit(failures || !total ? 1 : 0);
  };
  return { check, part, finish };
};
