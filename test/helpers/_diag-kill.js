// TEMPORARY diagnostic (removed before merge): logs who ends which process, to find out what kills a unit suite from outside.
const cp = require('child_process'); const fs = require('fs'); const path = require('path');
const out = process.env.LUMEN_DIAG_LOG;
const me = path.basename(process.argv[1] || '');
const log = (kind, a) => { if (!out) return; try { fs.appendFileSync(out, `${Date.now()} ${kind} by=${me}(${process.pid}) ${JSON.stringify(a)}\n`); } catch { /* ignore */ } };
for (const fn of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'execSync']) {
  const real = cp[fn];
  cp[fn] = function (cmd, ...rest) { if (/taskkill/i.test(String(cmd))) log(fn, [String(cmd), ...rest.filter((x) => Array.isArray(x) || typeof x === 'string')]); return real.call(this, cmd, ...rest); };
}
const pk = process.kill; process.kill = function (pid, sig) { if (sig !== 0) log('process.kill', [pid, sig]); return pk.call(this, pid, sig); };
