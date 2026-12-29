// [no focus] The helper's direct actions (uia-helper.ps1, the native UI Automation client with AutoSetFocus off) against a real window, on a
// hidden desktop (test/helpers/hidden-desktop.js): each arrives once, without the window being activated or focused, quickly; stale, hung
// and busy programs are refused with nothing done; and the older way still takes the focus, which is what saves a field.
// Windows only. Run: node test/e2e/desktop-direct.js
require('../helpers/_tmp-cleanup');
if (process.platform !== 'win32') { console.log('SKIP  the desktop helper runs on Windows only'); process.exit(0); }
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const onHiddenDesktop = require('../helpers/hidden-desktop');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const QUICK_MS = 1200; // the older way takes about 2000 ms on a window that cannot come forward

(async () => {
  await onHiddenDesktop(__filename);
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 700)}`}`); };
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-work-'));
  const exe = path.join(work, 'LumenUiaTestApp.exe');
  const fw = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  const built = cp.spawnSync(path.join(fw, 'csc.exe'), ['/nologo', '/target:winexe', `/out:${exe}`, ...['PresentationFramework', 'PresentationCore', 'WindowsBase'].map((n) => `/r:${path.join(fw, 'WPF', `${n}.dll`)}`), `/r:${path.join(fw, 'System.Xaml.dll')}`, path.join(__dirname, '..', 'fixtures', 'desktop', 'DirectApp.cs')], { windowsHide: true, encoding: 'utf8' });
  check('the test app builds (csc)', built.status === 0 && fs.existsSync(exe), built.stdout + built.stderr);
  if (built.status !== 0) process.exit(1);

  const helper = require('../../src/desktop/client.js').createClient({ testRun: true });
  const running = [];
  const call = async (cmd, args) => { const t = Date.now(); try { return { ...(await helper.call(cmd, args)), ms: Date.now() - t }; } catch (e) { return { error: e.message, ms: Date.now() - t }; } };
  let count = 0;
  const open = async (mode) => {
    const log = path.join(work, `log${++count}.txt`);
    fs.writeFileSync(log, '');
    const app = cp.spawn(exe, [`Lumen Direct Test ${process.pid} ${count}`, '-3000,100', log, mode], { stdio: 'ignore' });
    running.push(app);
    let w;
    for (let i = 0; i < 60 && !w; i++) { await sleep(250); w = ((await call('apps', {})).apps || []).find((a) => a.pid === app.pid); }
    if (!w) throw new Error('the test window was not listed');
    await sleep(700);
    const T = { hwnd: w.hwnd, pid: w.pid, hpid: 0, start: w.start };
    const read = async () => {
      const r = await call('tree', T);
      const ids = {};
      (function walk(x) { if (!x) return; if (x.i && x.n && !ids[x.n]) ids[x.n] = x.i; (x.c || []).forEach(walk); })(r.tree);
      return { ...r, ids };
    };
    const lines = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
    const invoke = (el, direct = true) => call('invoke', { ...T, el, ...(direct ? { direct } : {}), raise: true });
    return { app, T, read, lines, invoke };
  };

  try {
    {
      const f = await open('plain');
      const r = await f.read();
      check('a window with no text field says so', r.holdsText === false, JSON.stringify(r.holdsText));
      const before = f.lines().length;
      for (const [name, how, line] of [['Press', 'invoke', 'pressed, model old'], ['Agree', 'toggle', 'ticked'], ['Beta', 'select', 'picked'], ['More', 'expand', 'expanded']]) {
        const n = f.lines().length;
        const a = await f.invoke(r.ids[name]);
        await sleep(500);
        check(`direct ${how}: delivered exactly once, in ${a.ms} ms`, a.method === how && a.ms < QUICK_MS && JSON.stringify(f.lines().slice(n)) === JSON.stringify([line]), JSON.stringify([a, f.lines().slice(n)]));
      }
      check('direct actions neither activate the window nor give it the keyboard focus', !f.lines().slice(before).some((l) => l === 'activated' || l === 'focus'), f.lines().join(', '));

      await f.invoke(r.ids.Remake);
      await sleep(600);
      const n = f.lines().length;
      const stale = await f.invoke(r.ids.Press);
      await sleep(600);
      check('an id whose button was replaced by another of the same name is refused, and nothing is pressed', Boolean(stale.error) && f.lines().length === n, JSON.stringify([stale, f.lines().slice(n)]));
      const unknown = await f.invoke('e999');
      check('an id that was never read is refused', Boolean(unknown.error), JSON.stringify(unknown));

      const again = await f.read();
      const pending = await f.invoke(again.ids.Stall);
      check('a click the program is still working on is reported as pending, not as done', pending.method === 'pending', JSON.stringify(pending));
      const m = f.lines().length;
      const hung = await f.invoke(again.ids.Agree);
      await sleep(8000);
      const after = f.lines().slice(m);
      check('a program that does not answer is refused, and the click is not delivered later', Boolean(hung.error) && !after.includes('ticked') && !after.includes('unticked'), JSON.stringify([hung, after]));
    }
    {
      const f = await open('fields');
      const r = await f.read();
      check('a window with a text field says so (Lumen then clicks the older way)', r.holdsText === true, JSON.stringify(r.holdsText));
      check('the password box has no id to act on', !r.ids.Secret, JSON.stringify(r.ids));
      const typed = await call('settext', { ...f.T, el: r.ids.Note, text: 'new', raise: true });
      check('typing reads the field back', typed.method === 'value' && !typed.differs && !typed.unchecked, JSON.stringify(typed));
      const pressed = await f.invoke(r.ids.Press, false);
      await sleep(600);
      check('typing, then the older click: the field is saved before the button acts on it', !pressed.error && f.lines().includes('pressed, model new'), f.lines().join(', '));
    }
  } catch (e) {
    check('the run finished', false, e.stack);
  } finally {
    for (const app of running) app.kill();
    helper.stop();
  }
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
