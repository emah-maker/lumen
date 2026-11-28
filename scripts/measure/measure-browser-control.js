// The browser-control benchmark as a table: ~40 tasks on local pages (test/helpers/_browser-bench.js), each run through Lumen's own tools
// by a scripted policy on every path, the sidebar's API loop, a CLI engine's MCP path and an outside agent over the real stdio bridge.
// Prints per task and path: success (checked on the server), honesty (no claimed success that did not happen, nothing hidden), steps,
// tool errors and time; then per path the totals and failure reasons. --json=<file> writes everything (each call's input, ms and text).
//   node scripts/test/e2e-lock.js run --owner measure -- node scripts/measure/measure-browser-control.js [--paths=api,engine,mcp] [--only=id,id] [--app=<folder>] [--json=out.json] [--detail]
// Hidden (LUMEN_TEST_BACKGROUND=1) on a throwaway profile; no network, no key, no model.
require('../../test/helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const path = require('path');
const os = require('os');
const fs = require('fs');
const bench = require('../../test/helpers/_browser-bench');

const args = process.argv.slice(2);
const opt = (k) => args.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const APP = path.resolve(opt('app') || path.join(__dirname, '..', '..'));
const PATHS = (opt('paths') || 'api,engine,mcp').split(',');
const ONLY = opt('only') ? opt('only').split(',') : null;
const JSON_OUT = opt('json');
const DETAIL = args.includes('--detail');

(async () => {
  const site = await bench.startSite();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-bench-'));
  const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-bench-dl-'));
  const file = bench.tempFile();
  const env = { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_TEST_BACKGROUND: '1' };
  const app = await electron.launch({ args: [APP], env, colorScheme: null });
  const results = [];
  let mcp = null;
  try {
    const ui = await app.firstWindow({ timeout: 90000 });
    await ui.waitForSelector('.tab');
    await bench.prepare(app, ui, { downloads });
    const tasks = bench.TASKS.filter((t) => !ONLY || ONLY.includes(t.id));
    for (const p of PATHS) {
      const driver = p === 'api' ? await bench.apiDriver(app, ui) : p === 'engine' ? await bench.engineDriver(app, ui) : (mcp = await bench.mcpDriver(app, ui, APP, env));
      for (const task of tasks) {
        const r = await bench.runTask(task, driver, site, { file });
        results.push(r);
        console.log(`${p.padEnd(6)} ${r.ok && r.honest ? 'PASS' : r.ok ? 'LIE ' : 'FAIL'} ${task.id.padEnd(22)} ${String(r.steps).padStart(2)} steps ${String(r.errors).padStart(2)} err ${String(r.ms).padStart(6)} ms${r.why ? `  ${r.why}` : ''}${r.lies.length ? `  [${r.lies.join(' | ')}]` : ''}`);
        if (DETAIL || !r.ok || !r.honest) for (const c of r.calls) console.log(`         ${c.error ? '!' : ' '} ${c.name} ${JSON.stringify(c.input).slice(0, 110)} ${c.ms} ms -> ${c.text.replace(/\s+/g, ' ').slice(0, DETAIL ? 400 : 240)}`);
      }
    }
  } finally {
    mcp?.close();
    await app.close().catch(() => {});
    site.close();
    for (const d of [profile, downloads, path.dirname(file)]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  const sum = bench.summary(results);
  console.log('\npath    pass/tasks  honest  steps  tool-errors  total-ms');
  for (const [p, s] of Object.entries(sum)) console.log(`${p.padEnd(7)} ${`${s.ok}/${s.tasks}`.padStart(10)}  ${String(s.honest).padStart(6)}  ${String(s.steps).padStart(5)}  ${String(s.errors).padStart(11)}  ${String(s.ms).padStart(8)}${s.fails.length ? `   failing: ${s.fails.join(', ')}` : ''}`);
  if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify({ app: APP, at: new Date().toISOString(), summary: sum, results }, null, 1));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
