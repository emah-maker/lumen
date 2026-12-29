// Times one small task done through the AI's desktop tool (src/desktop), one action at a time, so a multi-step action can be compared with it.
//   node scripts/test/e2e-lock.js run -- node scripts/measure/measure-desktop-steps.js [--runs=7] [--think-ms=<n>] [--app=<folder>] [--check-desktop]
// (--check-desktop: opens nothing, only says which desktop the copy starts on.)
// Windows only. It builds and starts the desktop e2e's own WPF test window (test/fixtures/desktop/TestApp.cs); no user app is used. That
// window, or its helper, came to the foreground when run on the normal desktop (seen 2026-12-29), so the window,
// the helper and the controller all run on a separate Windows desktop that is never shown: nothing there can come in front of the person or
// take their keyboard or pointer. The script refuses to open the window anywhere else. No Electron and no Lumen window: the real controller (src/desktop/index.js) runs in Node with the real
// PowerShell helper, and only the banner, the Esc / takeover checks and the approval cards are stand-ins.
// The key press is a STAND-IN (a window that never had focus has nothing to post a key to, and the helper would then try to bring it
// forward): one empty round trip plus the fixed sleeps of its background path, read from uia-helper.ps1. No mouse or focus command is sent.
// The window list (`apps`, which the controller re-reads before every action) depends on what is open, and the hidden desktop only has the
// test window. So it is timed separately on the person's desktop (read only; no window is opened or touched, only a count is printed) and
// that median replaces the hidden desktop's in the `apps` column.
// Model thinking time is not measured. --think-ms=<n> adds n ms per model turn and labels that total an estimate.
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { performance } = require('perf_hooks');

const args = process.argv.slice(2);
const opt = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const RUNS = Number(opt('runs')) || 7;
const THINK_MS = opt('think-ms') === undefined ? null : Number(opt('think-ms'));
const APP = path.resolve(opt('app') || path.join(__dirname, '..', '..'));
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
const INNER = opt('inner'); // set only on the copy this script starts on its hidden desktop
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ms = (n) => String(Math.round(n)).padStart(6);

if (process.platform !== 'win32') { console.log('SKIP  desktop control is timed on Windows only'); process.exit(0); }

// ---- the hidden desktop
const kernel = () => {
  const koffi = require('koffi');
  const dll = (n) => koffi.load(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', n));
  return { koffi, user32: dll('user32.dll'), kernel32: dll('kernel32.dll') };
};
function currentDesktop() {
  const { koffi, user32, kernel32 } = kernel();
  const tid = kernel32.func('__stdcall', 'GetCurrentThreadId', 'uint32', []);
  const desk = user32.func('__stdcall', 'GetThreadDesktop', 'void *', ['uint32']);
  const info = user32.func('__stdcall', 'GetUserObjectInformationW', 'int', ['void *', 'int', 'void *', 'uint32', koffi.out(koffi.pointer('uint32'))]);
  const buf = Buffer.alloc(512);
  const need = [0];
  if (!info(desk(tid()), 2, buf, buf.length, need)) return ''; // UOI_NAME
  return buf.toString('utf16le', 0, Math.max(0, need[0] - 2));
}

// Runs this script again on a new desktop that is never switched to. The copy writes its report to a file, printed here.
async function onHiddenDesktop(extra) {
  const { koffi, user32, kernel32 } = kernel();
  const name = `LumenMeasure${process.pid}`;
  const out = path.join(os.tmpdir(), `${name}.txt`);
  const createDesktopW = user32.func('__stdcall', 'CreateDesktopW', 'void *', ['str16', 'void *', 'void *', 'uint32', 'uint32', 'void *']);
  const closeDesktop = user32.func('__stdcall', 'CloseDesktop', 'int', ['void *']);
  koffi.struct('LUMEN_SI', { cb: 'uint32', lpReserved: 'str16', lpDesktop: 'str16', lpTitle: 'str16', dwX: 'uint32', dwY: 'uint32', dwXSize: 'uint32', dwYSize: 'uint32', dwXCountChars: 'uint32', dwYCountChars: 'uint32', dwFillAttribute: 'uint32', dwFlags: 'uint32', wShowWindow: 'uint16', cbReserved2: 'uint16', lpReserved2: 'void *', hStdInput: 'void *', hStdOutput: 'void *', hStdError: 'void *' });
  koffi.struct('LUMEN_PI', { hProcess: 'void *', hThread: 'void *', dwProcessId: 'uint32', dwThreadId: 'uint32' });
  const createProcessW = kernel32.func('int __stdcall CreateProcessW(const char16_t *app, _Inout_ char16_t *cmd, void *pa, void *ta, int inherit, uint32_t flags, void *env, const char16_t *cwd, const LUMEN_SI *si, _Out_ LUMEN_PI *pi)');
  const wait = kernel32.func('__stdcall', 'WaitForSingleObject', 'uint32', ['void *', 'uint32']);
  const exitCode = kernel32.func('__stdcall', 'GetExitCodeProcess', 'int', ['void *', koffi.out(koffi.pointer('uint32'))]);
  const closeHandle = kernel32.func('__stdcall', 'CloseHandle', 'int', ['void *']);
  const desktop = createDesktopW(name, null, null, 0, 0x10000000, null); // GENERIC_ALL
  if (!desktop) throw new Error('the hidden desktop could not be made, so the test window was not opened');
  try {
    const line = [process.execPath, __filename, ...args, ...extra, `--inner=${name}`, `--out=${out}`].map((a) => `"${a.replace(/"/g, '')}"`).join(' ');
    const cmd = [line + ' '.repeat(8)];
    const si = { cb: koffi.sizeof('LUMEN_SI'), lpReserved: null, lpDesktop: name, lpTitle: null, dwX: 0, dwY: 0, dwXSize: 0, dwYSize: 0, dwXCountChars: 0, dwYCountChars: 0, dwFillAttribute: 0, dwFlags: 0, wShowWindow: 0, cbReserved2: 0, lpReserved2: null, hStdInput: null, hStdOutput: null, hStdError: null };
    const pi = {};
    if (!createProcessW(null, cmd, null, null, 0, 0x08000000, null, null, si, pi)) throw new Error('could not start on the hidden desktop'); // CREATE_NO_WINDOW
    const t0 = Date.now();
    while (wait(pi.hProcess, 0) !== 0) {
      if (Date.now() - t0 > 180000) { cp.spawnSync('taskkill', ['/PID', String(pi.dwProcessId), '/T', '/F'], { windowsHide: true }); throw new Error('the run on the hidden desktop took too long and was stopped'); }
      await sleep(200);
    }
    const code = [1];
    exitCode(pi.hProcess, code);
    closeHandle(pi.hThread);
    closeHandle(pi.hProcess);
    try { process.stdout.write(fs.readFileSync(out, 'utf8')); } catch { /* it wrote nothing */ }
    return code[0];
  } finally {
    closeDesktop(desktop);
    try { fs.rmSync(out, { force: true }); } catch { /* left in temp */ }
  }
}

// The window list as the person's desktop has it: read only, nothing is opened or focused.
async function timeAppList() {
  const { createClient, scriptFile } = require(path.join(APP, 'src', 'desktop', 'client.js'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-apps-'));
  const client = createClient({ testRun: false, scriptFile: () => scriptFile({ tmp: work }) });
  try {
    await client.call('ping');
    await client.call('apps'); // (the first one reads every program's file: left out)
    const times = [];
    let count = 0;
    for (let i = 0; i < RUNS; i++) { const t0 = performance.now(); count = (await client.call('apps')).apps.length; times.push(performance.now() - t0); }
    return { ms: median(times), count, helperStart: client.startMs() };
  } finally {
    client.destroy();
    await sleep(500);
    try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); } catch { /* left in temp */ }
  }
}

// ---- the task, one action per model turn. Each entry: [label, action, args(state)]; `state` picks ids out of earlier answers.
const idOf = (text, kind, name) => {
  const m = new RegExp(`\\[(e\\d+)\\] ${kind} "${name}"`).exec(text);
  if (!m) throw new Error(`no ${kind} "${name}" in the read:\n${text}`);
  return m[1];
};
const TASK = [
  ['list_apps', 'list_apps', () => ({})],
  ['read_app (find the items)', 'read_app', (s) => ({ id: s.window })],
  ['type into the field', 'type', (s) => ({ element: idOf(s.last, 'Edit', 'Your name'), text: s.name })],
  ['press_keys tab (stand-in)', 'press_keys', () => ({ keys: 'tab' })],
  ['click the button', 'click', (s) => ({ element: idOf(s.read, 'Button', 'Greet') })],
  ['read_app (check the result)', 'read_app', () => ({})],
];

// ---- the same task with `steps`: find the window and its items as above, then the three acting calls as one. The answer of `steps` carries the
// window's new outline, so no last read_app is needed.
const MULTI_STEP = async (run, state) => {
  const list = await run('list_apps', {});
  state.window = /(w\d+) {2}LumenUiaTestApp/.exec(list)?.[1];
  const read = await run('read_app', { id: state.window });
  const out = await run('steps', { id: state.window, steps: [{ action: 'type', element: idOf(read, 'Edit', 'Your name'), text: state.name }, { action: 'press_keys', keys: 'tab' }, { action: 'click', element: idOf(read, 'Button', 'Greet') }] });
  const text = out.find((x) => x.type === 'text').text;
  const sizes = [list.length, read.length, text.length];
  return { turns: sizes.length + 1, chars: sum(sizes), resent: sum(sizes.map((c, i) => c * (sizes.length - i))), imageBytes: 0, check: text };
};

async function measure() {
  const APPS_MS = Number(opt('apps-ms'));
  const windows = Number(opt('windows'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-steps-'));
  let testApp = null;
  let client = null;
  let desktop = null;
  try {
    // ---- the test window (on the hidden desktop only)
    if (currentDesktop() !== INNER) throw new Error('not on the hidden desktop: the test window is not opened');
    const exe = path.join(work, 'LumenUiaTestApp.exe');
    const fw = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
    const built = cp.spawnSync(path.join(fw, 'csc.exe'), ['/nologo', '/target:winexe', `/out:${exe}`, `/r:${path.join(fw, 'WPF', 'PresentationFramework.dll')}`, `/r:${path.join(fw, 'WPF', 'PresentationCore.dll')}`, `/r:${path.join(fw, 'WPF', 'WindowsBase.dll')}`, `/r:${path.join(fw, 'System.Xaml.dll')}`, path.join(APP, 'test', 'fixtures', 'desktop', 'TestApp.cs')], { windowsHide: true, encoding: 'utf8' });
    if (built.status !== 0) throw new Error(`csc failed: ${built.stdout}${built.stderr}`);
    testApp = cp.spawn(exe, [`Lumen UIA Test ${process.pid}`, '-3000,100'], { stdio: 'ignore' });
    await sleep(1500);

    // ---- the real controller and helper
    const { createClient, scriptFile } = require(path.join(APP, 'src', 'desktop', 'client.js'));
    const { createDesktop } = require(path.join(APP, 'src', 'desktop', 'index.js'));
    const helperSource = fs.readFileSync(path.join(APP, 'src', 'desktop', 'uia-helper.ps1'), 'utf8');
    const chord = /public static \w+ PostChord[\s\S]*?finally/.exec(helperSource)?.[0] || '';
    const CHORD_SLEEP = sum([...chord.matchAll(/Thread\.Sleep\((\d+)\)/g)].map((m) => Number(m[1])));
    if (!CHORD_SLEEP) throw new Error('PostChord sleeps not found in uia-helper.ps1: update the key stand-in');
    delete process.env.LUMEN_DESKTOP_TEST; // (the helper's test seam skips its "is the person busy" rules: never here)
    client = createClient({ testRun: false, scriptFile: () => scriptFile({ tmp: work }) });
    let calls = []; // { cmd, ms, fixed }
    const guarded = {
      call: async (cmd, a = {}, o) => {
        if (!['apps', 'probe', 'tree', 'settext', 'invoke', 'keys', 'shot'].includes(cmd)) throw new Error(`this script does not send "${cmd}" to the helper`);
        if (cmd !== 'apps' && a.pid !== testApp.pid) throw new Error('this script only works on its own test window');
        const t0 = performance.now();
        let res;
        let fixed = 0;
        if (cmd === 'keys') {
          await client.call('ping');
          fixed = CHORD_SLEEP * a.chords.length;
          await sleep(fixed);
          res = { sent: a.chords.length, method: 'post' };
        } else res = await client.call(cmd, { ...a, raise: false }, o);
        calls.push({ cmd, ms: performance.now() - t0, fixed });
        if (cmd === 'apps') res = { ...res, apps: res.apps.filter((w) => w.pid === testApp.pid) };
        return res;
      },
      abort: (why) => client.abort(why), destroy: () => client.destroy(), startMs: () => client.startMs(), pid: () => client.pid(),
    };
    let cards = 0;
    desktop = createDesktop({
      client: guarded,
      settings: { master: () => true, terminals: () => false, allowed: () => [], allow() {}, setMaster() {} },
      winapi: { ok: true, start() {}, stop() {}, failed: () => false, escapeDown: () => false, mousePressed: () => false, mouseDown: () => false },
      lumen: { pid: process.pid, exe: process.execPath },
      live: { visible: () => false, setTimeout, clearTimeout }, // no card on screen: no pictures compete with the calls being timed
    });

    const oneRun = async (n, steps) => {
      const abort = new AbortController();
      const ctx = { emit() {}, signal: abort.signal, once: new Set(), ask: async () => { cards++; return true; } };
      const run = (action, a) => desktop.run({ action, args: a }, ctx);
      const state = { name: `Ada ${n}`, window: '', last: '', read: '' };
      const rows = [];
      const timed = async (label, fn) => {
        calls = [];
        const t0 = performance.now();
        const out = await fn();
        const spent = performance.now() - t0;
        const lists = calls.filter((c) => c.cmd === 'apps');
        const hidden = sum(lists.map((c) => c.ms));
        const apps = lists.length * APPS_MS; // (the person's desktop, not this one)
        const fixed = sum(calls.map((c) => c.fixed));
        const helper = sum(calls.map((c) => c.ms)) - hidden - fixed;
        const controller = spent - hidden - helper - fixed;
        rows.push({ label, total: apps + helper + fixed + controller, apps, helper, fixed, controller });
        return out;
      };
      if (steps === 'multi') {
        const m = await timed('multi-step', () => MULTI_STEP(run, state));
        desktop.finishRun(abort.signal);
        if (!m.check.includes(`Hello, ${state.name}`)) throw new Error(`the multi-step path did not greet ${state.name}:\n${m.check}`);
        return { rows, ...m };
      }
      for (const [label, action, argsOf] of TASK) {
        const a = argsOf(state);
        const out = await timed(label, () => run(action, a));
        state.last = out;
        if (action === 'read_app') state.read = out;
        if (action === 'list_apps') {
          state.window = /(w\d+) {2}LumenUiaTestApp/.exec(out)?.[1];
          if (!state.window) throw new Error(`the test window is not listed:\n${out}`);
        }
        rows[rows.length - 1].chars = out.length;
      }
      if (!state.read.includes(`Hello, ${state.name}`)) throw new Error(`the task did not finish:\n${state.read}`);
      // (not part of the task: what one look with a picture would add)
      let extra;
      try {
        const shot = await timed('screenshot_app (extra)', () => run('screenshot_app', {}));
        const image = shot.find((b) => b.type === 'image');
        extra = rows.pop();
        extra.chars = shot.find((b) => b.type === 'text').text.length;
        extra.imageBytes = Buffer.from(image.source.data, 'base64').length;
      } catch (err) { if (!/captured/.test(err.message)) throw err; extra = null; }
      desktop.finishRun(abort.signal);
      return { rows, extra };
    };

    // ---- measure
    const cold = await oneRun(0);
    cards = 0;
    const runs = [];
    for (let i = 1; i <= RUNS; i++) runs.push(await oneRun(i));
    const asked = cards / RUNS;
    const multi = [];
    cards = 0;
    if (MULTI_STEP) for (let i = 1; i <= RUNS; i++) multi.push(await oneRun(100 + i, 'multi'));
    const multiAsked = cards / RUNS;

    const keys = ['total', 'apps', 'helper', 'fixed', 'controller'];
    const table = (list) => list[0].rows.map((r, i) => ({ label: r.label, chars: median(list.map((x) => x.rows[i].chars ?? 0)), ...Object.fromEntries(keys.map((k) => [k, median(list.map((x) => x.rows[i][k]))])) }));
    const line = (label, r, chars = '') => console.log(`${label.padEnd(30)}${ms(r.total)} ${ms(r.apps)} ${ms(r.helper)} ${ms(r.fixed)} ${ms(r.controller)}  ${String(chars).padStart(6)}`);
    const header = () => console.log(`${'action'.padEnd(30)} total   apps helper  sleep   ctrl   chars   (median ms)`);
    const taskTotal = (list) => Object.fromEntries(keys.map((k) => [k, median(list.map((x) => sum(x.rows.map((r) => r[k]))))]));
    console.log(`\nOne action per turn, median of ${RUNS} runs (after 1 cold run of ${Math.round(sum(cold.rows.map((r) => r.total)))} ms; helper start ${client.startMs()} ms)`);
    console.log(`apps = the window list the controller re-reads before an action (timed on your desktop, ${windows} windows); helper = the action's own command;`);
    console.log('sleep = fixed waits (key press only); ctrl = everything else (the controller in Node)\n');
    header();
    const rows = table(runs);
    for (const r of rows) line(r.label, r, r.chars);
    const total = taskTotal(runs);
    const chars = sum(rows.map((r) => r.chars));
    line('task (median of run totals)', total, chars);
    const turns = TASK.length + 1;
    const resent = sum(rows.map((r, i) => r.chars * (rows.length - i)));
    console.log(`\nmodel turns: ${turns} (${TASK.length} tool calls + the answer)`);
    console.log(`result size: ${chars} characters, 0 image bytes; ${resent} characters counting each result again in every later turn`);
    console.log(`approval cards per run: ${asked} (answered at once here; the time a person takes is not counted)`);
    const x = runs.map((r) => r.extra).filter(Boolean);
    console.log('');
    if (!x.length) console.log('screenshot_app: not measured (the window could not be captured on the hidden desktop)');
    else {
      header();
      line(x[0].label, Object.fromEntries(keys.map((k) => [k, median(x.map((r) => r[k]))])), median(x.map((r) => r.chars)));
      console.log(`  its picture: ${median(x.map((r) => r.imageBytes))} bytes of JPEG (a small window nobody draws on screen: not what a real app's is)`);
    }

    console.log('\nMulti-step action:');
    if (!MULTI_STEP) console.log('  not available');
    else {
      header();
      line('task', taskTotal(multi), median(multi.map((m) => m.chars)));
      console.log(`  model turns: ${multi[0].turns}; image bytes: ${median(multi.map((m) => m.imageBytes))}; approval cards per run: ${multiAsked}`);
      console.log(`  result size: ${median(multi.map((m) => m.chars))} characters; ${median(multi.map((m) => m.resent))} counting each result again in every later turn`);
    }

    if (THINK_MS === null) console.log('\nModel thinking time is not measured. Pass --think-ms=<ms per turn> for an estimated total.');
    else {
      console.log(`\nESTIMATE with ${THINK_MS} ms of model time per turn (assumed, not measured):`);
      console.log(`  one action per turn: ${turns} x ${THINK_MS} + ${Math.round(total.total)} = ${Math.round(turns * THINK_MS + total.total)} ms`);
      if (MULTI_STEP) console.log(`  multi-step:          ${multi[0].turns} x ${THINK_MS} + ${Math.round(taskTotal(multi).total)} = ${Math.round(multi[0].turns * THINK_MS + taskTotal(multi).total)} ms`);
      else console.log('  multi-step:          not available');
    }
  } finally {
    try { desktop?.destroy(); } catch { /* gone */ }
    client?.destroy();
    testApp?.kill(); // (by its pid: this script started it)
    await sleep(600);
    try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); } catch { /* left in temp */ }
  }
}

(async () => {
  if (INNER) {
    const out = opt('out');
    console.log = (...a) => fs.appendFileSync(out, `${a.join(' ')}\n`);
    if (args.includes('--check-desktop')) { console.log(`on desktop: ${currentDesktop()}`); return 0; }
    try { await measure(); return 0; } catch (err) { console.log(`FAILED: ${err.message}`); return 1; }
  }
  if (args.includes('--check-desktop')) { console.log(`started from desktop: ${currentDesktop()}`); return onHiddenDesktop([]); }
  const list = await timeAppList();
  return onHiddenDesktop([`--apps-ms=${list.ms}`, `--windows=${list.count}`]);
})().then((code) => process.exit(code), (e) => { console.error(e.message); process.exit(1); });
