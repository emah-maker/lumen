// For the suites that drive a real window (desktop-apps, desktop-helper): runs the whole suite on a Windows desktop of its own that is never
// shown, so neither its test window, its helper nor its copy of Lumen can come in front of the person or take their keyboard or pointer.
// `await onHiddenDesktop(__filename)` before anything is started: the first copy starts the file again there, prints what it writes and exits
// with its code; in that second copy it returns. Everything it starts is in a job object that ends it all with the first copy, however that
// ends (killed, crashed, timed out), so no test window, helper or Lumen is left on a desktop nobody can see. It fails loudly if anything the suite started ever becomes the foreground window.
// (Windows only; the approach is scripts/measure/measure-desktop-steps.js's.)
const fs = require('fs');
const os = require('os');
const path = require('path');

const LIMIT_MS = 300000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async function onHiddenDesktop(file) {
  const koffi = require('koffi');
  const dll = (n) => koffi.load(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', n));
  const user32 = dll('user32.dll');
  const kernel32 = dll('kernel32.dll');
  const u32 = koffi.out(koffi.pointer('uint32'));
  const tid = kernel32.func('__stdcall', 'GetCurrentThreadId', 'uint32', []);
  const threadDesktop = user32.func('__stdcall', 'GetThreadDesktop', 'void *', ['uint32']);
  const info = user32.func('__stdcall', 'GetUserObjectInformationW', 'int', ['void *', 'int', 'void *', 'uint32', u32]);

  const inner = process.env.LUMEN_HIDDEN_DESKTOP;
  if (inner) {
    const buf = Buffer.alloc(512);
    const need = [0];
    const name = info(threadDesktop(tid()), 2, buf, buf.length, need) ? buf.toString('utf16le', 0, Math.max(0, need[0] - 2)) : ''; // UOI_NAME
    if (name !== inner) { process.stderr.write('FAIL  not on the hidden desktop: nothing is opened\n'); process.exit(1); }
    const out = process.env.LUMEN_HIDDEN_OUT;
    const write = (chunk, enc, cb) => { fs.appendFileSync(out, chunk); const done = typeof enc === 'function' ? enc : cb; if (done) done(); return true; };
    process.stdout.write = write;
    process.stderr.write = write;
    return;
  }

  const name = `LumenTest${process.pid}`;
  const out = path.join(os.tmpdir(), `${name}.txt`);
  fs.writeFileSync(out, '');
  const createDesktopW = user32.func('__stdcall', 'CreateDesktopW', 'void *', ['str16', 'void *', 'void *', 'uint32', 'uint32', 'void *']);
  const closeDesktop = user32.func('__stdcall', 'CloseDesktop', 'int', ['void *']);
  const foreground = user32.func('__stdcall', 'GetForegroundWindow', 'void *', []);
  const pidOf = user32.func('__stdcall', 'GetWindowThreadProcessId', 'uint32', ['void *', u32]);
  koffi.struct('HD_SI', { cb: 'uint32', lpReserved: 'str16', lpDesktop: 'str16', lpTitle: 'str16', dwX: 'uint32', dwY: 'uint32', dwXSize: 'uint32', dwYSize: 'uint32', dwXCountChars: 'uint32', dwYCountChars: 'uint32', dwFillAttribute: 'uint32', dwFlags: 'uint32', wShowWindow: 'uint16', cbReserved2: 'uint16', lpReserved2: 'void *', hStdInput: 'void *', hStdOutput: 'void *', hStdError: 'void *' });
  koffi.struct('HD_PI', { hProcess: 'void *', hThread: 'void *', dwProcessId: 'uint32', dwThreadId: 'uint32' });
  koffi.struct('HD_PE', { dwSize: 'uint32', cntUsage: 'uint32', pid: 'uint32', heap: 'uintptr_t', module: 'uint32', threads: 'uint32', parent: 'uint32', priority: 'int32', flags: 'uint32', exe: koffi.array('char16', 260) });
  const createProcessW = kernel32.func('int __stdcall CreateProcessW(const char16_t *app, _Inout_ char16_t *cmd, void *pa, void *ta, int inherit, uint32_t flags, void *env, const char16_t *cwd, const HD_SI *si, _Out_ HD_PI *pi)');
  const snapshot = kernel32.func('__stdcall', 'CreateToolhelp32Snapshot', 'void *', ['uint32', 'uint32']);
  const first = kernel32.func('int __stdcall Process32FirstW(void *s, _Inout_ HD_PE *e)');
  const next = kernel32.func('int __stdcall Process32NextW(void *s, _Inout_ HD_PE *e)');
  const wait = kernel32.func('__stdcall', 'WaitForSingleObject', 'uint32', ['void *', 'uint32']);
  const exitCode = kernel32.func('__stdcall', 'GetExitCodeProcess', 'int', ['void *', u32]);
  const closeHandle = kernel32.func('__stdcall', 'CloseHandle', 'int', ['void *']);

  // Is this process one the suite started (its parents lead back to the copy on the hidden desktop), or the test window itself?
  const ours = (pid, root) => {
    const snap = snapshot(2, 0); // TH32CS_SNAPPROCESS
    const all = new Map();
    const e = { dwSize: koffi.sizeof('HD_PE') };
    for (let ok = first(snap, e); ok; ok = next(snap, e)) all.set(e.pid, { parent: e.parent, exe: String(e.exe) });
    closeHandle(snap);
    if (all.get(pid)?.exe === 'LumenUiaTestApp.exe') return true;
    for (let p = pid, i = 0; p && i < 20; p = all.get(p)?.parent, i++) if (p === root) return true;
    return false;
  };

  const createJob = kernel32.func('__stdcall', 'CreateJobObjectW', 'void *', ['void *', 'void *']);
  const setJob = kernel32.func('__stdcall', 'SetInformationJobObject', 'int', ['void *', 'int', 'void *', 'uint32']);
  const assign = kernel32.func('__stdcall', 'AssignProcessToJobObject', 'int', ['void *', 'void *']);
  const resume = kernel32.func('__stdcall', 'ResumeThread', 'uint32', ['void *']);
  const terminate = kernel32.func('__stdcall', 'TerminateProcess', 'int', ['void *', 'uint32']);
  const job = createJob(null, null);
  const limits = Buffer.alloc(144); // JOBOBJECT_EXTENDED_LIMIT_INFORMATION (x64); LimitFlags at 16
  limits.writeUInt32LE(0x2000, 16); // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
  if (!job || !setJob(job, 9, limits, limits.length)) { console.log('FAIL  the job object could not be made, so nothing was opened'); process.exit(1); }

  const desktop = createDesktopW(name, null, null, 0, 0x10000000, null); // GENERIC_ALL
  if (!desktop) { console.log('FAIL  the hidden desktop could not be made, so nothing was opened'); process.exit(1); }
  process.env.LUMEN_HIDDEN_DESKTOP = name;
  process.env.LUMEN_HIDDEN_OUT = out;
  const line = [process.execPath, file, ...process.argv.slice(2)].map((a) => `"${a.replace(/"/g, '')}"`).join(' ');
  const si = { cb: koffi.sizeof('HD_SI'), lpReserved: null, lpDesktop: name, lpTitle: null, dwX: 0, dwY: 0, dwXSize: 0, dwYSize: 0, dwXCountChars: 0, dwYCountChars: 0, dwFillAttribute: 0, dwFlags: 0, wShowWindow: 0, cbReserved2: 0, lpReserved2: null, hStdInput: null, hStdOutput: null, hStdError: null };
  const pi = {};
  if (!createProcessW(null, [line + ' '.repeat(8)], null, null, 0, 0x08000004, null, null, si, pi)) { console.log('FAIL  could not start on the hidden desktop'); process.exit(1); } // CREATE_NO_WINDOW | CREATE_SUSPENDED
  // Into the job before it runs, so that nothing it starts can be outside it. (The job's one handle is this process's: Windows closes it,
  // ending them all, when this process goes.)
  if (!assign(job, pi.hProcess)) { terminate(pi.hProcess, 1); console.log('FAIL  the run could not be put in the job object, so it was not started'); process.exit(1); }
  resume(pi.hThread);

  let printed = 0;
  const print = () => { const all = fs.readFileSync(out); if (all.length > printed) process.stdout.write(all.subarray(printed)); printed = all.length; };
  let failed = '';
  let seen = 0;
  for (const t0 = Date.now(); wait(pi.hProcess, 0) !== 0 && !failed;) {
    const fg = foreground();
    const pid = [0];
    if (fg) pidOf(fg, pid);
    if (pid[0] && pid[0] !== seen) { seen = pid[0]; if (ours(seen, pi.dwProcessId)) failed = 'a window of this suite became the foreground window on your desktop'; }
    if (Date.now() - t0 > LIMIT_MS) failed = 'the run on the hidden desktop took too long';
    print();
    await sleep(50);
  }
  const terminateJob = kernel32.func('__stdcall', 'TerminateJobObject', 'int', ['void *', 'uint32']);
  if (failed) terminateJob(job, 1);
  wait(pi.hProcess, 10000);
  const code = [1];
  exitCode(pi.hProcess, code);
  closeHandle(pi.hThread);
  closeHandle(pi.hProcess);
  closeHandle(job); // (ends whatever the run left behind)
  closeDesktop(desktop);
  print();
  fs.rmSync(out, { force: true });
  if (failed) console.log(`FAIL  ${failed}; it was stopped`);
  process.exit(failed ? 1 : code[0]);
};
