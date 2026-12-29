// [desktop steps] desktop({ action: 'steps' }) and the background password rule, with the real helper on real windows: the controller
// (src/desktop/index.js) runs in plain Node with the PowerShell helper against the WPF window of test/fixtures/desktop/TestApp.cs.
// Everything (this script's second copy, the window, the helper) runs on a separate Windows desktop that is never shown, so nothing can
// come in front of the person or take their keys or pointer. No Electron, no Lumen window, no real user app.
// Windows only. Run: node scripts/test/e2e-lock.js run -- node test/e2e/desktop-steps.js
require('../helpers/_tmp-cleanup');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

if (process.platform !== 'win32') { console.log('SKIP  desktop apps run on Windows only'); process.exit(0); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const INNER = process.argv.find((a) => a.startsWith('--inner='))?.slice(8);
const OUT = process.argv.find((a) => a.startsWith('--out='))?.slice(6);

function kernel() {
  const koffi = require('koffi');
  const dll = (n) => koffi.load(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', n));
  return { koffi, user32: dll('user32.dll'), kernel32: dll('kernel32.dll') };
}
function currentDesktop() {
  const { koffi, user32, kernel32 } = kernel();
  const tid = kernel32.func('__stdcall', 'GetCurrentThreadId', 'uint32', []);
  const desk = user32.func('__stdcall', 'GetThreadDesktop', 'void *', ['uint32']);
  const info = user32.func('__stdcall', 'GetUserObjectInformationW', 'int', ['void *', 'int', 'void *', 'uint32', koffi.out(koffi.pointer('uint32'))]);
  const buf = Buffer.alloc(512);
  const need = [0];
  return info(desk(tid()), 2, buf, buf.length, need) ? buf.toString('utf16le', 0, Math.max(0, need[0] - 2)) : '';
}

// Runs this script again on a new desktop that is never switched to; the copy writes its report to a file, printed here.
async function onHiddenDesktop() {
  const { koffi, user32, kernel32 } = kernel();
  const name = `LumenSteps${process.pid}`;
  const out = path.join(os.tmpdir(), `${name}.txt`);
  const createDesktopW = user32.func('__stdcall', 'CreateDesktopW', 'void *', ['str16', 'void *', 'void *', 'uint32', 'uint32', 'void *']);
  const closeDesktop = user32.func('__stdcall', 'CloseDesktop', 'int', ['void *']);
  koffi.struct('STEPS_SI', { cb: 'uint32', lpReserved: 'str16', lpDesktop: 'str16', lpTitle: 'str16', dwX: 'uint32', dwY: 'uint32', dwXSize: 'uint32', dwYSize: 'uint32', dwXCountChars: 'uint32', dwYCountChars: 'uint32', dwFillAttribute: 'uint32', dwFlags: 'uint32', wShowWindow: 'uint16', cbReserved2: 'uint16', lpReserved2: 'void *', hStdInput: 'void *', hStdOutput: 'void *', hStdError: 'void *' });
  koffi.struct('STEPS_PI', { hProcess: 'void *', hThread: 'void *', dwProcessId: 'uint32', dwThreadId: 'uint32' });
  const createProcessW = kernel32.func('int __stdcall CreateProcessW(const char16_t *app, _Inout_ char16_t *cmd, void *pa, void *ta, int inherit, uint32_t flags, void *env, const char16_t *cwd, const STEPS_SI *si, _Out_ STEPS_PI *pi)');
  const wait = kernel32.func('__stdcall', 'WaitForSingleObject', 'uint32', ['void *', 'uint32']);
  const exitCode = kernel32.func('__stdcall', 'GetExitCodeProcess', 'int', ['void *', koffi.out(koffi.pointer('uint32'))]);
  const closeHandle = kernel32.func('__stdcall', 'CloseHandle', 'int', ['void *']);
  const desktop = createDesktopW(name, null, null, 0, 0x10000000, null); // GENERIC_ALL
  if (!desktop) { console.log('FAIL  the hidden desktop could not be made, so no window was opened'); return 1; }
  try {
    const cmd = [`"${process.execPath}" "${__filename}" "--inner=${name}" "--out=${out}"${' '.repeat(8)}`];
    const si = { cb: koffi.sizeof('STEPS_SI'), lpReserved: null, lpDesktop: name, lpTitle: null, dwX: 0, dwY: 0, dwXSize: 0, dwYSize: 0, dwXCountChars: 0, dwYCountChars: 0, dwFillAttribute: 0, dwFlags: 0, wShowWindow: 0, cbReserved2: 0, lpReserved2: null, hStdInput: null, hStdOutput: null, hStdError: null };
    const pi = {};
    if (!createProcessW(null, cmd, null, null, 0, 0x08000000, null, null, si, pi)) { console.log('FAIL  could not start on the hidden desktop'); return 1; }
    const t0 = Date.now();
    let late = false;
    while (wait(pi.hProcess, 0) !== 0) {
      if (Date.now() - t0 > 180000) { late = true; cp.spawnSync('taskkill', ['/PID', String(pi.dwProcessId), '/T', '/F'], { windowsHide: true }); break; }
      await sleep(200);
    }
    const code = [1];
    exitCode(pi.hProcess, code);
    closeHandle(pi.hThread);
    closeHandle(pi.hProcess);
    try { process.stdout.write(fs.readFileSync(out, 'utf8')); } catch { console.log('FAIL  the copy on the hidden desktop wrote nothing'); return 1; }
    if (late) console.log('FAIL  the run on the hidden desktop took too long and was stopped');
    return late ? 1 : code[0];
  } finally {
    closeDesktop(desktop);
    try { fs.rmSync(out, { force: true }); } catch { /* left in temp */ }
  }
}

async function inside() {
  let failures = 0;
  const say = (line) => fs.appendFileSync(OUT, `${line}\n`);
  const check = (label, ok, detail) => { if (!ok) failures++; say(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 900)}`}`); };
  if (currentDesktop() !== INNER) { say('FAIL  not on the hidden desktop: no window is opened'); return 1; }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-steps-'));
  const exe = path.join(work, 'LumenUiaTestApp.exe');
  const fw = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  const built = cp.spawnSync(path.join(fw, 'csc.exe'), ['/nologo', '/target:winexe', `/out:${exe}`, `/r:${path.join(fw, 'WPF', 'PresentationFramework.dll')}`, `/r:${path.join(fw, 'WPF', 'PresentationCore.dll')}`, `/r:${path.join(fw, 'WPF', 'WindowsBase.dll')}`, `/r:${path.join(fw, 'System.Xaml.dll')}`, path.join(__dirname, '..', 'fixtures', 'desktop', 'TestApp.cs')], { windowsHide: true, encoding: 'utf8' });
  check('the test app builds (csc)', built.status === 0, built.stdout + built.stderr);
  if (built.status !== 0) return 1;
  const apps = [];
  let desktop = null;
  let client = null;
  try {
    const { createClient, scriptFile } = require('../../src/desktop/client');
    const { createDesktop } = require('../../src/desktop');
    delete process.env.LUMEN_DESKTOP_TEST; // (the helper behaves as it does for the person: its test seam would switch the background paths off)
    client = createClient({ testRun: false, scriptFile: () => scriptFile({ tmp: work }) });
    const asked = [];
    desktop = createDesktop({
      client,
      settings: { master: () => true, terminals: () => false, allowed: () => [], allow() {}, setMaster() {} },
      winapi: { ok: true, start() {}, stop() {}, failed: () => false, escapeDown: () => false, mousePressed: () => false, mouseDown: () => false },
      lumen: { pid: process.pid, exe: process.execPath },
      live: { visible: () => false, setTimeout, clearTimeout },
    });
    const ctx = { emit() {}, signal: new AbortController().signal, once: new Set(), ask: async (card) => { asked.push(card); return true; } };
    const textOf = (v) => (Array.isArray(v) ? v.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : v);
    const times = [];
    const run = async (action, args) => {
      const t0 = Date.now();
      try { const v = await desktop.run({ action, args }, ctx); return { ok: true, v: textOf(v) }; } catch (err) { return { ok: false, v: err.message }; } finally { times.push(`${action} ${Date.now() - t0} ms`); }
    };
    const open = async (tag, mode) => {
      const title = `Lumen steps ${process.pid} ${tag}`;
      const child = cp.spawn(exe, [title, '100,100', ...(mode ? [mode] : [])], { stdio: 'ignore' });
      apps.push(child);
      let found = null;
      for (let i = 0; i < 60 && !found; i++) { await sleep(150); found = (await desktop.apps(true)).find((w) => w.pid === child.pid && w.title.startsWith(title)); }
      if (!found) throw new Error(`the ${tag} window never appeared`);
      const titleNow = async () => (await desktop.apps(true)).find((w) => w.hwnd === found.hwnd)?.title || '';
      return { id: found.id, hwnd: found.hwnd, child, titleNow };
    };
    const idOf = (text, kind, name) => (new RegExp(`\\[(e\\d+)\\] ${kind} "${name}"`).exec(text) || [])[1];
    const ids = async (win) => { const r = await run('read_app', { id: win.id }); return { text: r.v, edit: idOf(r.v, 'Edit', 'Your name'), greet: idOf(r.v, 'Button', 'Greet'), agree: idOf(r.v, 'CheckBox', 'I agree') }; };

    // ---- several steps, one call
    const a = await open('A');
    let at = await ids(a);
    check('the fixture is read on the hidden desktop', Boolean(at.edit && at.greet && at.agree), at.text);
    asked.length = 0;
    const three = await run('steps', { id: a.id, steps: [{ action: 'type', element: at.edit, text: 'Ada' }, { action: 'click', element: at.agree }, { action: 'click', element: at.greet }] });
    check('three steps in one call: typed, ticked, greeted, and the outline afterwards shows it', three.ok && /^Ran 3 of 3\./.test(three.v) && /Text "Hello, Ada"/.test(three.v) && /CheckBox "I agree" \(checked\)/.test(three.v), three.v);
    check('one approval card for the list (the program is not a document program), naming each step and the typed text', asked.length === 1 && /3 actions/.test(asked[0].title) && /1\. type "Ada" into item e\d+ \(Edit "Your name"\)/.test(asked[0].args) && /3\. click item e\d+ \(Button "Greet"\)/.test(asked[0].args), JSON.stringify(asked));
    at = await ids(a);
    const titled = await run('steps', { id: a.id, steps: [{ action: 'type', element: at.edit, text: 'Grace' }, { action: 'click', element: at.greet }, { action: 'click', element: at.agree }] });
    check('the window\'s title changes after step 2: the list stops there', /^<?Ran 2 of 3\.\nStopped at step 3: the window's title changed after step 2\./.test(titled.v), titled.v);
    // (the item must still be what it was when it was read)
    const raw = await desktop.apps(true).then((all) => all.find((w) => w.hwnd === a.hwnd));
    const tree = await client.call('tree', { hwnd: raw.hwnd, pid: raw.pid, hpid: 0, start: raw.start, max: 700 });
    let greetId = '';
    const walk = (n) => { if (!n) return; if (n.n === 'Greet' && n.i) greetId = n.i; (n.c || []).forEach(walk); };
    walk(tree.tree);
    const changed = await client.call('invoke', { hwnd: raw.hwnd, pid: raw.pid, hpid: 0, start: raw.start, el: greetId, expect: { t: 'Button', n: 'Delete' } }).then(() => 'acted', (e) => e.message);
    check('an item that is not what was read is not acted on', /not what it was when the app was read/.test(changed), changed);

    // ---- a box that opens: the key that would have answered it is not sent
    const b = await open('B', 'dialog');
    const bt = await ids(b);
    const dialog = await run('steps', { id: b.id, steps: [{ action: 'click', element: bt.greet }, { action: 'press_keys', keys: 'enter' }] });
    check('a dialog opens after step 1: Enter is not sent', /Ran 1 of 2\.\nStopped at step 2: the program opened another window/.test(dialog.v) && /2\. press_keys enter: not run/.test(dialog.v), dialog.v);

    // ---- a step that closes its window
    const c = await open('C', 'closes');
    const ct = await ids(c);
    const closes = await run('steps', { id: c.id, steps: [{ action: 'click', element: ct.greet }, { action: 'press_keys', keys: 'enter' }] });
    check('a step that closes its window counts as sent, and the list stops', /Ran 1 of 2\.\nStopped at step 2: the window closed after step 1\./.test(closes.v), closes.v);

    // ---- the password box holds the keyboard while the program is in the background
    const p = await open('P', 'hiddendesk-password');
    await sleep(500);
    const typedPw = await run('type', { id: p.id, text: 'abc' });
    const keyPw = await run('press_keys', { id: p.id, keys: 'z' });
    const listPw = await run('steps', { id: p.id, steps: [{ action: 'type', text: 'abc' }] });
    await sleep(500);
    check('single type with no element: refused, nothing reaches the password box', !typedPw.ok && !/secret now/.test(await p.titleNow()), `${typedPw.v} | ${await p.titleNow()}`);
    check('single press_keys: refused, nothing reaches the password box', !keyPw.ok && !/secret now/.test(await p.titleNow()), `${keyPw.v} | ${await p.titleNow()}`);
    check('the same as a step: failed, nothing reaches the password box', /Ran 0 of 1\./.test(listPw.v) && !/secret now/.test(await p.titleNow()), `${listPw.v} | ${await p.titleNow()}`);

    // ---- an ordinary text box in the background still takes posted typing and keys
    const t = await open('T', 'hiddendesk-text');
    await sleep(500);
    const typed = await run('type', { id: t.id, text: 'abc' });
    const key = await run('press_keys', { id: t.id, keys: 'z' });
    await sleep(500);
    check('an ordinary text box still gets background typing and keys', typed.ok && key.ok && /name abcz$/.test(await t.titleNow()), `${typed.v} | ${key.v} | ${await t.titleNow()}`);
    say(`      times: ${times.join(', ')}`);
  } catch (err) {
    failures++;
    say(`FAIL  ${err.stack || err.message}`);
  } finally {
    try { desktop?.destroy(); } catch { /* gone */ }
    client?.destroy();
    for (const child of apps) child.kill(); // (by pid: this script started them)
    await sleep(800);
    try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); } catch { /* left in temp */ }
  }
  say(failures ? `\n${failures} failed` : '\nall passed');
  return failures ? 1 : 0;
}

(INNER ? inside() : onHiddenDesktop()).then((code) => process.exit(code), (e) => { console.error(e.message); process.exit(1); });
