// [desktop apps] The real PowerShell helper (src/desktop/uia-helper.ps1) against the desktop test window (test/fixtures/desktop/TestApp.cs),
// without Electron: what the helper answers when the window closes on the input, when a pop-up appears, closes or is replaced after the
// screenshot, for a see-through pop-up, for a browser's pop-up, and when Windows refuses the input. Everything is on a hidden desktop
// (test/helpers/hidden-desktop.js); input is window messages to the test window only, and the `real` route only ever with the test sink.
// Windows only. Run: node test/e2e/desktop-helper.js
require('../helpers/_tmp-cleanup');
if (process.platform !== 'win32') { console.log('SKIP  the desktop helper runs on Windows only'); process.exit(0); }
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const onHiddenDesktop = require('../helpers/hidden-desktop');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await onHiddenDesktop(__filename);
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 700)}`}`); };
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-work-'));
  const exe = path.join(work, 'LumenUiaTestApp.exe');
  const fw = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  const built = cp.spawnSync(path.join(fw, 'csc.exe'), ['/nologo', '/target:winexe', `/out:${exe}`, ...['PresentationFramework', 'PresentationCore', 'WindowsBase'].map((n) => `/r:${path.join(fw, 'WPF', `${n}.dll`)}`), `/r:${path.join(fw, 'System.Xaml.dll')}`, path.join(__dirname, '..', 'fixtures', 'desktop', 'TestApp.cs')], { windowsHide: true, encoding: 'utf8' });
  check('the test app builds (csc)', built.status === 0 && fs.existsSync(exe), built.stdout + built.stderr);
  if (built.status !== 0) process.exit(1);

  const helper = require('../../src/desktop/client.js').createClient({ testRun: true });
  const running = [];
  const call = async (cmd, args) => { try { return await helper.call(cmd, args); } catch (e) { return { error: e.message }; } };
  // A fresh test window in a mode, and `at(x, y)`: the place in its screenshot of a point given in the window's own 96-dpi units (380 wide).
  let count = 0;
  const open = async (mode) => {
    const app = cp.spawn(exe, [`Lumen Helper Test ${process.pid} ${++count}`, '-3000,100', mode], { stdio: 'ignore' });
    running.push(app);
    let w, listed;
    for (let i = 0; i < 60 && !w; i++) { await sleep(250); listed = await call('apps', {}); w = (listed.apps || []).find((a) => a.pid === app.pid); }
    if (!w) throw new Error(`the test window was not listed: ${JSON.stringify(listed).slice(0, 600)}`);
    await sleep(500);
    const T = { hwnd: w.hwnd, pid: w.pid, hpid: 0, start: w.start };
    const shot = async (popups = true) => {
      const s = await call('shot', { ...T, w: 1280, q: 80, popups });
      if (!s.image) throw new Error(`no picture: ${JSON.stringify(s).slice(0, 400)}`);
      const geo = { ...T, pw: s.w, ph: s.h, rw: s.rw, rh: s.rh, ox: s.ox, oy: s.oy, uw: s.uw, uh: s.uh, pops: s.pops, popIds: s.popIds, popups };
      const scale = s.rw / 380;
      const at = (x, y) => [Math.round((x * scale - s.ox) * s.w / s.uw), Math.round((y * scale - s.oy) * s.h / s.uh)];
      return { s, geo, at, scale };
    };
    const mouse = (geo, points, more = {}) => call('mouse', { ...geo, op: 'click', via: 'post', points, ...more });
    return { app, T, w, shot, mouse };
  };
  const gone = (r) => !r.error && r.closed === true && !r.busy;

  try {
    // The window closes on the press (a dialog's OK button): it was received, so it is not reported as refused or busy.
    for (const [label, more] of [['click', {}], ['double-click', { double: true }], ['drag', { op: 'drag' }]]) {
      const f = await open('closes');
      const v = await f.shot();
      const r = await f.mouse(v.geo, more.op === 'drag' ? [v.at(50, 200), v.at(90, 220)] : [v.at(50, 200)], more);
      check(`a ${label} that closes the window is reported as sent and the window as closed`, gone(r), JSON.stringify(r));
    }
    {
      const f = await open('closes');
      const r = await call('keys', { ...f.T, chords: ['a', 'b'], specs: [{ key: 'a', mods: [] }, { key: 'b', mods: [] }], test: { background: true } });
      check('a key that closes the window is reported as sent (1 of 2) and the window as closed', gone(r) && r.sent === 1, JSON.stringify(r));
    }

    // A pop-up that was not in the screenshot, one that has closed since, and another one in the same place.
    {
      const f = await open('late');
      const before = await f.shot();
      check('(no pop-up in the first picture)', before.s.pops.length === 0, JSON.stringify(before.s.pops));
      await f.mouse(before.geo, [before.at(50, 200)]); await sleep(700); // shows the pop-up
      const late = await f.mouse(before.geo, [before.at(340, 100)]);
      check('a click where a pop-up appeared after the screenshot is refused', /was not at that point in the screenshot/.test(late.error || ''), JSON.stringify(late));
      const withMenu = await f.shot();
      check('(the pop-up is in the second picture)', withMenu.s.pops.length === 4 && withMenu.s.popIds.length === 1, JSON.stringify(withMenu.s.pops));
      const on = await f.mouse(withMenu.geo, [withMenu.at(340, 100)], { test: { sink: true } });
      check('(a click on a pop-up that is in the picture goes to the pop-up)', !on.error && on.popup === true, JSON.stringify(on));
      await f.mouse(withMenu.geo, [withMenu.at(50, 200)], { button: 'middle' }); await sleep(700); // closes it
      const stale = await f.mouse(withMenu.geo, [withMenu.at(340, 100)]);
      check('a click on a menu that has closed since the screenshot is refused', /has closed or moved/.test(stale.error || ''), JSON.stringify(stale));
      await f.mouse(withMenu.geo, [withMenu.at(50, 200)]); await sleep(700); // shows a new one in the same place
      const other = await f.mouse(withMenu.geo, [withMenu.at(340, 100)]);
      check('a click on another pop-up that replaced the one in the screenshot is refused', /was not at that point in the screenshot/.test(other.error || ''), JSON.stringify(other));
    }

    // A see-through pop-up: its padding and shadow neither cover the picture nor take the click.
    {
      const f = await open('shadow');
      const v = await f.shot();
      const p = v.s.pops;
      const width = (p[2] - p[0]) / v.scale;
      check('a see-through pop-up counts only its visible part (the box is 120 of its 200 wide)', p.length === 4 && width >= 110 && width <= 175, `width ${width} from ${JSON.stringify(p)}`);
      const pad = await f.mouse(v.geo, [v.at(110, 90)], { test: { sink: true } });
      check('a click in its padding goes to the window underneath', !pad.error && pad.popup === false, JSON.stringify(pad));
      const box = await f.mouse(v.geo, [v.at(200, 160)], { test: { sink: true } });
      check('a click on its visible part goes to the pop-up', !box.error && box.popup === true, JSON.stringify(box));
    }

    // A browser's pop-up (the app passes popups: false for one): not pictured, not read, not clicked.
    {
      const f = await open('popup');
      const all = await f.shot(true);
      const none = await f.shot(false);
      check('a browser pop-up is not in the picture', none.s.pops.length === 0 && none.s.uw <= none.s.rw && all.s.pops.length === 4, JSON.stringify([none.s.pops, none.s.uw, none.s.rw, all.s.pops]));
      const read = await call('tree', { ...f.T, max: 700 });
      const readAll = await call('tree', { ...f.T, max: 700, popups: true });
      check('a browser pop-up is not read', !!read.tree && !JSON.stringify(read.tree).includes('Popup item') && JSON.stringify(readAll.tree).includes('Popup item'), JSON.stringify(read).slice(0, 600));
      const r = await f.mouse({ ...all.geo, popups: false }, [all.at(340, 100)]);
      check('a browser pop-up is not clicked', /browser pop-up/.test(r.error || ''), JSON.stringify(r));

      // Windows refuses the input: nothing is reported as done.
      const geo = all.geo;
      const point = [all.at(50, 200)];
      const post = await f.mouse(geo, point, { test: { sink: true, refuse: true } });
      check('a refused window message is an error that says the action was not done', /did not accept the window message.*not done/.test(post.error || ''), JSON.stringify(post));
      const real = await f.mouse(geo, point, { via: 'real', test: { sink: true, refuse: true, states: [{ hwnd: f.w.hwnd }] } });
      check('refused mouse input (SendInput) is an error that says nothing was clicked', /Nothing was clicked/.test(real.error || ''), JSON.stringify(real));
      const keys = await call('keys', { ...f.T, chords: ['a'], specs: [{ key: 'a', mods: [] }], test: { background: true, refuse: true } });
      check('a refused key message is an error that says none were sent', /did not accept the key.*0 of 1 were sent/.test(keys.error || ''), JSON.stringify(keys));
    }
  } catch (e) {
    check('the suite ran to the end', false, e.stack || e.message);
  } finally {
    helper.destroy();
    for (const app of running) app.kill();
    await sleep(600);
  }
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
