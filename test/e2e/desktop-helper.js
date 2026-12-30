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
  const open = async (mode, keep = false) => {
    if (!keep) { for (const old of running.splice(0)) old.kill(); await sleep(300); } // (they all open in one place: only this case's windows)
    const app = cp.spawn(exe, [`Lumen Helper Test ${process.pid} ${++count}`, /menu/.test(mode) ? '200,100' : '-3000,100', mode], { stdio: 'ignore' });
    running.push(app);
    let w, listed;
    for (let i = 0; i < 60 && !w; i++) { await sleep(250); listed = await call('apps', {}); w = (listed.apps || []).find((a) => a.pid === app.pid && a.title.startsWith('Lumen Helper Test')); } // (not a fixture's palette)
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
      check('a key that closes the window is reported as sent (1 of 2), the other as not sent, and the window as closed', gone(r) && r.sent === 1 && r.unsent === 1, JSON.stringify(r));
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

    // A see-through pop-up: Windows says what a click in it reaches; no colour is taken to mean "see-through".
    {
      const f = await open('shadow');
      const v = await f.shot();
      const p = v.s.pops;
      check('a see-through pop-up is recorded with its whole window (200 wide)', p.length === 4 && Math.abs((p[2] - p[0]) / v.scale - 200) <= 3, JSON.stringify(p));
      const box = await f.mouse(v.geo, [v.at(200, 160)], { test: { sink: true } });
      check('a click on its visible part goes to the pop-up', !box.error && box.popup === true, JSON.stringify(box));
      const pad = await f.mouse(v.geo, [v.at(110, 90)]); // (really posted)
      await sleep(500);
      const after = ((await call('apps', {})).apps || []).find((a) => a.hwnd === f.T.hwnd);
      check('a click in its shadow padding reaches the window underneath', !pad.error && pad.popup === false && /clicked underneath/.test(after?.title || ''), JSON.stringify([pad, after?.title]));
    }
    // Windows names neither the pop-up nor the window (another program's window is over the point): nothing is sent.
    {
      const f = await open('shadow');
      const v = await f.shot();
      await open('', true);
      const r = await f.mouse(v.geo, [v.at(110, 90)], { test: { sink: true } });
      check('a click in a see-through pop-up with another window in front is refused', /see-through pop-up/.test(r.error || ''), JSON.stringify(r));
    }
    for (const [mode, label] of [['black', 'a black pop-up with short text'], ['allblack', 'an all-black pop-up']]) {
      const f = await open(mode);
      const v = await f.shot();
      check(`${label} is in the picture, whole`, v.s.pops.length === 4 && Math.abs((v.s.pops[2] - v.s.pops[0]) / v.scale - 200) <= 3, JSON.stringify(v.s.pops));
      const r = await f.mouse(v.geo, [v.at(260, 160)], { test: { sink: true } }); // (far from the text)
      check(`a click on the black of ${label} goes to the pop-up, not to what is under it`, !r.error && r.popup === true, JSON.stringify(r));
    }

    // A real Win32 context menu: the one a child control of an owned palette shows is this window's; one from a window that is not tied to it is not.
    {
      const f = await open('menu');
      await sleep(700);
      const v = await f.shot();
      check('a context menu shown by a child control of an owned palette is part of the window', v.s.pops.length === 4 && v.s.pops[0] === 60 && v.s.pops[1] === 100, JSON.stringify(v.s.pops));
    }
    {
      const f = await open('othermenu');
      await sleep(700);
      const v = await f.shot();
      const point = [Math.round((75 - v.s.ox) * v.s.w / v.s.uw), Math.round((110 - v.s.oy) * v.s.h / v.s.uh)];
      const refused = /menu that is not part of this window/;
      check('(that menu is not listed as the window\'s)', v.s.pops.length === 0, JSON.stringify(v.s.pops));
      // Every route: UI Automation, window messages, the real pointer (only into the test sink) and a call that names none; a click and a scroll.
      for (const [label, more] of [['UI Automation click', { via: 'uia' }], ['posted click', { via: 'post' }], ['real-pointer click', { via: 'real' }], ['click with no route named', { via: undefined }], ['UI Automation scroll', { via: 'uia', op: 'scroll', dy: 1 }], ['real-pointer scroll', { via: 'real', op: 'scroll', dy: 1 }]]) {
        const r = await f.mouse(v.geo, [point], { test: { sink: true, states: [{ hwnd: f.T.hwnd }] }, ...more });
        check(`a ${label} is refused where a menu that is not this window's is open`, refused.test(r.error || ''), JSON.stringify(r));
      }
    }

    // A submenu's see-through padding over its parent menu: the click goes to the parent, which is what Windows says is there.
    {
      const f = await open('submenu');
      const v = await f.shot();
      check('(both pop-ups are in the picture)', v.s.pops.length === 8, JSON.stringify(v.s.pops));
      const r = await f.mouse(v.geo, [v.at(280, 160)]); // (really posted)
      await sleep(500);
      const after = ((await call('apps', {})).apps || []).find((a) => a.hwnd === f.T.hwnd);
      check('a click in a pop-up\'s padding over another pop-up reaches that one', !r.error && r.popup === true && /clicked parent/.test(after?.title || ''), JSON.stringify([r, after?.title]));
    }

    // A large see-through overlay over the window: the picture shows the window through it, and keeps what is really black in it.
    {
      const median = async (v) => { const all = []; for (let i = 0; i < 5; i++) { const t = Date.now(); await v(); all.push(Date.now() - t); } return all.sort((a, b) => a - b)[2]; };
      const pixels = (shot, points) => {
        const file = path.join(work, 'pixels.jpg');
        fs.writeFileSync(file, Buffer.from(shot.s.image, 'base64'));
        const at = points.map(([x, y]) => shot.at(x, y).join(' ')).map((p) => `$c = $b.GetPixel(${p.replace(' ', ', ')}); "$($c.R),$($c.G),$($c.B)"`).join('; ');
        const out = cp.spawnSync('powershell.exe', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Drawing; $b = New-Object System.Drawing.Bitmap('${file}'); ${at}; $b.Dispose()`], { windowsHide: true, encoding: 'utf8' });
        return out.stdout.trim().split(/\r?\n/).map((l) => l.split(',').map(Number));
      };
      const orange = ([r, g, b]) => r > 225 && g > 130 && g < 200 && b < 40;
      const black = ([r, g, b]) => r < 30 && g < 30 && b < 30;
      const dimmed = ([r, g, b]) => r > 90 && r < 165 && g > 50 && g < 115 && b < 40;
      const spots = [[300, 290], [240, 270]]; // the overlay's see-through part, and its black square

      const plain = await open('');
      const bare = await median(() => plain.shot());
      const f = await open('overlay');
      const v = await f.shot();
      const uncovered = await median(() => f.shot());
      const painted = await f.shot(); // (taken after the timed ones: a new window's first picture can be of a window that has not drawn its own content yet)
      const [through, square] = pixels(painted, spots);
      check('under a see-through overlay the picture shows the window', orange(through), JSON.stringify([through, square]));
      check('what is really black in it stays black', black(square), JSON.stringify(square));
      check('(nothing is unsure when nothing covers it)', painted.s.unsure === false, painted.s.unsure);
      const onThrough = await f.mouse(v.geo, [v.at(300, 290)], { test: { sink: true } });
      const onSquare = await f.mouse(v.geo, [v.at(240, 270)], { test: { sink: true } });
      check('a click beside the square goes to the window, one on it to the overlay', onThrough.popup === false && onSquare.popup === true, JSON.stringify([onThrough, onSquare]));
      await open('', true); // another program's window in front of all of it
      const c = await f.shot();
      const covered = await median(() => f.shot());
      const [under, over] = pixels(c, spots);
      check('covered, the window still shows through (dimmed, as it cannot be told)', dimmed(under) && dimmed(over), JSON.stringify([under, over]));
      check('and the helper says the picture is unsure', c.s.unsure === true, c.s.unsure);
      const refused = await f.mouse(c.geo, [c.at(300, 290)], { test: { sink: true } });
      check('a click in it is still refused while it is covered', /see-through pop-up/.test(refused.error || ''), JSON.stringify(refused));
      console.log(`NOTE  screenshot (median of 5): ${bare} ms without a pop-up, ${uncovered} ms with a ${Math.round(360 * v.scale)}x${Math.round(280 * v.scale)} see-through overlay, ${covered} ms with it covered`);
    }
    {
      const f = await open('allblack');
      const v = await f.shot();
      const file = path.join(work, 'black.jpg');
      fs.writeFileSync(file, Buffer.from(v.s.image, 'base64'));
      const [x, y] = v.at(200, 130);
      const out = cp.spawnSync('powershell.exe', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Drawing; $b = New-Object System.Drawing.Bitmap('${file}'); $c = $b.GetPixel(${x}, ${y}); "$($c.R + $c.G + $c.B)"; $b.Dispose()`], { windowsHide: true, encoding: 'utf8' });
      check('an all-black pop-up is still black in the picture', Number(out.stdout.trim()) < 60 && out.stdout.trim() !== '', out.stdout + out.stderr);
    }

    // The window closes part-way through the text, or before the Enter: what went is reported, never more.
    {
      const test = { background: true, closeAfter: 3 };
      let f = await open('closechar');
      const typed = await call('typefocus', { ...f.T, text: 'hello world', submit: true, test });
      check('typing into a window that closes part-way says how much was accepted, and that Enter was not sent', typed.closed === true && typed.typed === 3 && typed.enter === false, JSON.stringify(typed));
      f = await open('closechar');
      const read = await call('tree', { ...f.T, max: 700 });
      const find = (n) => (n && /Edit$/.test(n.t) && !n.pw ? n : (n?.c || []).map(find).find(Boolean));
      const set = await call('settext', { ...f.T, el: find(read.tree)?.i, text: 'hello world', submit: true, forceKeys: true, test });
      check('the same when typing into a field', set.closed === true && set.typed === 3 && set.enter === false, JSON.stringify(set));
      f = await open('popup');
      const unfit = await call('typefocus', { ...f.T, text: 'hello', submit: true, test: { background: true, enterUnfit: true } });
      check('an Enter that could no longer be posted is never reported as sent', /The text was sent, but Enter was not/.test(unfit.error || ''), JSON.stringify(unfit));
    }

    // Posted text, then a refused Enter: the text is reported as sent, only Enter as refused.
    {
      const f = await open('popup');
      const test = { background: true, refuseEnter: true };
      const typed = await call('typefocus', { ...f.T, text: 'hello', submit: true, test });
      check('typing: a refused Enter does not say the text was not sent', /The text was sent, but Windows did not accept the Enter/.test(typed.error || '') && !/0 of/.test(typed.error || ''), JSON.stringify(typed));
      const read = await call('tree', { ...f.T, max: 700 });
      const find = (n) => (n && /Edit$/.test(n.t) && !n.pw ? n : (n?.c || []).map(find).find(Boolean));
      const field = find(read.tree);
      const set = await call('settext', { ...f.T, el: field?.i, text: 'hello', submit: true, test });
      check('setting a field: a refused Enter does not say the text was not sent', /The text was sent, but Windows did not accept the Enter/.test(set.error || ''), JSON.stringify([field, set]));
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
    // The hidden-desktop runner itself: nothing it started outlives it.
    for (const how of ['killed', 'crash']) {
      const note = path.join(work, `left-${how}.txt`);
      const env = { ...process.env };
      delete env.LUMEN_HIDDEN_DESKTOP; // (so that the script below is a first copy, with a desktop and a job of its own)
      delete env.LUMEN_HIDDEN_OUT;
      const run = cp.spawn(process.execPath, [path.join(__dirname, '..', 'helpers', 'hidden-desktop-leftover.js'), note, how], { env, stdio: 'ignore', windowsHide: true });
      const ended = new Promise((r) => run.once('exit', r));
      let pid = 0;
      for (let i = 0; i < 100 && !pid; i++) { await sleep(200); try { pid = Number(fs.readFileSync(note, 'utf8')); } catch { /* not yet */ } }
      const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
      if (how === 'killed') run.kill();
      await ended;
      for (let i = 0; i < 25 && pid && alive(); i++) await sleep(200);
      check(`a ${how === 'crash' ? 'crashed' : 'killed'} run on the hidden desktop leaves no process behind`, pid > 0 && !alive(), `left process ${pid}`);
      if (pid && alive()) process.kill(pid);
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
