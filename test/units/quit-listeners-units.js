// Every app.on/once('before-quit') in src/ is one listener on the same EventEmitter. Node warns past 10
// ("MaxListenersExceededWarning: Possible EventEmitter memory leak"), which failed the no-errors e2e at 0.5.134 (#1239 added the 11th).
// Counted from the source (a lazy one inside a function counts too: it is added in the same run). Small "flush X on quit" steps
// belong in the quitFlushes list in src/main.js, each with its own try/catch.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'src');
const BUDGET = 8; // Node's limit is 10: keep two spare for the lazy ones and the next feature
const RE = /\bapp\s*\.\s*(?:on|once|addListener|prependListener)\(\s*['"]before-quit['"]/g;

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? (e.name === 'node_modules' ? [] : walk(p)) : (/\.js$/.test(e.name) && !/\.bundle\.js$/.test(e.name) ? [p] : []);
});

const found = [];
for (const file of walk(SRC)) {
  const n = (fs.readFileSync(file, 'utf8').match(RE) || []).length;
  if (n) found.push([path.relative(SRC, file), n]);
}
const total = found.reduce((a, [, n]) => a + n, 0);
assert.ok(total <= BUDGET, `${total} before-quit listeners in src/ (${found.map(([f, n]) => `${f}:${n}`).join(', ')}); the budget is ${BUDGET} because Node warns past 10. Add the new step to the shared quitFlushes list in src/main.js instead of a new app.on('before-quit').`);

// The shared handler runs every flush, and one that throws does not skip the rest.
const main = fs.readFileSync(path.join(SRC, 'main.js'), 'utf8');
const m = main.match(/app\.on\('before-quit', \(\) => \{ for \(const flush of quitFlushes\) \{ try \{ flush\(\); \} catch/);
assert.ok(m, 'main.js runs each quitFlushes entry inside its own try/catch');
const arm = main.lastIndexOf("app.on('before-quit'");
assert.ok(/quitGuard\.arm\(\)/.test(main.slice(arm)), 'quitGuard.arm() stays the last before-quit handler registered');
console.log(`before-quit listeners: ${total} (budget ${BUDGET})`);
