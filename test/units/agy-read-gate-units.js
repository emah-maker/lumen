// ai/agy-tools.js: what agy's own file reads may open. Which tool agy reads with depends on the model (view_file {AbsolutePath}, or
// read_file {Path}: a live run of agy 1.5.30 with gemini-4-hydrogen-low), and both get exactly the same limits: Lumen's descriptor
// folder of this chat's home, and the run's own files by exact path. Checked through the hook (mcp-http.js agyDecision) and the
// stream check (antigravity.js offToolOf), which must agree. Plain Node, temp folders only.
require('../helpers/_tmp-cleanup'); // removes the temp folders this suite makes when it exits, pass or fail
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${detail}`}`); };
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-agygate-')));

const ag = require('../../src/ai/antigravity');
const { startHttp } = require('../../src/automation/mcp-http');

(async () => {
  const home = path.join(tmp, 'chat home');
  const lumen = path.join(home, '.gemini', 'antigravity-cli', 'mcp', 'lumen');
  const work = path.join(tmp, 'sidebar');
  const outside = path.join(tmp, 'outside');
  for (const d of [lumen, work, outside]) fs.mkdirSync(d, { recursive: true });
  const descr = path.join(lumen, 'desktop.json');
  const secret = path.join(outside, 'secret.txt');
  const mine = path.join(work, 'lumen-image-aaaa-0.png');
  const mine2 = path.join(work, 'lumen-image-aaaa-1.png');
  const theirs = path.join(work, 'lumen-image-bbbb-0.png');
  for (const f of [descr, secret, mine, mine2, theirs]) fs.writeFileSync(f, 'x');

  const gate = await startHttp({ tools: [{ name: 'desktop', description: 'd', input_schema: { type: 'object' } }], callTool: async () => ({ content: [], isError: false }) });
  const post = (url, body) => new Promise((resolve) => {
    const u = new URL(url);
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve(b ? JSON.parse(b) : {})); });
    req.end(JSON.stringify(body));
  });
  const reads = [mine, mine2];
  const run = gate.open('r-1', 'c-1', { agy: true, home, reads });
  // [hook says allow, stream check says allow]; the two must agree
  const both = async (name, args) => [(await post(run.hookUrl, { toolCall: { name, args } })).decision === 'allow', ag.offToolOf(name, args, home, reads) === null];
  const allowed = async (label, name, args) => { const [h, s] = await both(name, args); check(`${name}: ${label} is allowed`, h && s, JSON.stringify({ h, s })); };
  const refused = async (label, name, args) => { const [h, s] = await both(name, args); check(`${name}: ${label} is refused`, !h && !s, JSON.stringify({ h, s })); };

  // a junction needs no special rights on Windows; elsewhere the type is ignored and this is an ordinary link
  const link = path.join(lumen, 'way-out');
  fs.symlinkSync(outside, link, 'junction');
  const linkedOwn = path.join(work, 'lumen-image-aaaa-2.png');
  fs.symlinkSync(outside, linkedOwn, 'junction');
  reads.push(linkedOwn);

  for (const [name, key] of [['view_file', 'AbsolutePath'], ['read_file', 'Path']]) {
    await allowed('a tool description', name, { [key]: descr });
    await allowed('its arguments as JSON text', name, JSON.stringify({ [key]: descr }));
    await allowed('a part of the file (Offset, StartLine, toolSummary)', name, { [key]: descr, Offset: 0, StartLine: 1, toolSummary: 'x' });
    await allowed('this run\'s first picture', name, { [key]: mine });
    await allowed('this run\'s second picture', name, { [key]: mine2 });
    await refused('another run\'s picture', name, { [key]: theirs });
    await refused('a file outside', name, { [key]: secret });
    await refused('a way out with ..', name, { [key]: `${lumen}${path.sep}..${path.sep}..${path.sep}settings.json` });
    await refused('the folder of the run\'s files', name, { [key]: work });
    await refused('a link inside the folder that leads out', name, { [key]: path.join(link, 'secret.txt') });
    await refused('a run file that became a link', name, { [key]: linkedOwn });
    await refused('a URL', name, { [key]: `file:///${descr.replace(/\\/g, '/')}` });
    await allowed('arguments not listed that are a number or a switch', name, { [key]: descr, MaxLines: 100, Verbose: true, Head: false });
    await refused('an argument not listed that is text', name, { [key]: descr, Mode: 'raw' });
    await refused('an argument not listed that is a list', name, { [key]: descr, Lines: [1, 2] });
    await refused('an argument not listed that is an object', name, { [key]: descr, Range: { from: 1 } });
    await refused('an argument not listed that is null', name, { [key]: descr, Extra: null });
    await refused('a number instead of a file', name, { [key]: 1 });
    await refused('a second file under another name', name, { [key]: descr, TargetFile: secret });
    await refused('a second file under a name with no "path" in it', name, { [key]: descr, Source: secret });
    await refused('both path names at once', name, { AbsolutePath: descr, Path: secret });
    await refused('a misspelled argument', name, { path: descr });
    await refused('a list instead of a file', name, { [key]: [descr] });
  }
  check('a file read with no arguments: the hook refuses it, the stream check leaves it to the hook', (await post(run.hookUrl, { toolCall: { name: 'read_file', args: {} } })).decision === 'deny' && ag.offToolOf('read_file', undefined, home, reads) === null);
  for (const name of ['read_files', 'read_file_outline', 'sed_file', 'write_to_file']) await refused('any other tool', name, { Path: descr });
  gate.close('r-1');
  check('after the run the same file is refused', (await post(run.hookUrl, { toolCall: { name: 'read_file', args: { Path: mine } } })).decision === 'deny');
  const next = gate.open('r-2', 'c-1', { agy: true, home, reads: [theirs] });
  check('the next run of the chat cannot open the earlier run\'s picture', (await post(next.hookUrl, { toolCall: { name: 'read_file', args: { Path: mine } } })).decision === 'deny' && ag.offToolOf('read_file', { Path: mine }, home, [theirs]) === 'read_file');
  gate.close('r-2');

  gate.stop?.();
  console.log(failures ? `\n${failures} FAILED` : '\nAll agy read-gate checks passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
