// [desktop apps] The bar really takes a press from Windows, each time it is shown. desktop-pill.js clicks with sendInputEvent, which goes straight
// to the page; a real press first asks the window under the pointer whether it wants it (WM_MOUSEACTIVATE), and the bar answered "eat it" from
// the second time it was shown. Here the bar is shown for real, on a Windows desktop nobody sees, and each press is delivered as Windows does:
// the window at the point (WindowFromPoint) is asked first, and a press it eats is not sent.
// Playwright is not used: it keeps every page it is attached to awake, and with that the bar never had the fault. This file is started again inside
// Lumen (electron -r) and does the presses from there.
// Windows only. Run: node scripts/test/e2e-lock.js run -- node test/e2e/desktop-pill-clicks.js
if (!process.versions.electron) require('../helpers/_tmp-cleanup');
if (process.platform !== 'win32') { console.log('SKIP  how Windows delivers a press'); process.exit(0); }
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const say = (line) => fs.appendFileSync(process.env.LUMEN_HIDDEN_OUT, `${line}\n`);

async function insideLumen() {
  const { app, BrowserWindow, screen, ipcMain } = require('electron');
  let failures = 0;
  const check = (label, ok, detail = '') => { if (!ok) failures++; say(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${JSON.stringify(detail).slice(0, 500)}`}`); };
  const nap = (ms) => new Promise((r) => setTimeout(r, ms));
  await app.whenReady();
  for (let i = 0; i < 150 && !(global.__desktop && BrowserWindow.getAllWindows().some((w) => !w.webContents.isLoading())); i++) await nap(100);
  const koffi = require(`${root}/node_modules/koffi`);
  const user32 = koffi.load('user32.dll');
  const fn = (name, ret, args) => user32.func('__stdcall', name, ret, args);
  const POINT = koffi.struct('DPC_POINT', { x: 'int32', y: 'int32' });
  const RECT = koffi.struct('DPC_RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
  const fromPoint = fn('WindowFromPoint', 'intptr', [POINT]);
  const rootOf = fn('GetAncestor', 'intptr', ['intptr', 'uint32']);
  const rectOf = fn('GetWindowRect', 'int', ['intptr', koffi.out(koffi.pointer(RECT))]);
  const send = fn('SendMessageW', 'intptr', ['intptr', 'uint32', 'uintptr', 'intptr']);
  const post = fn('PostMessageW', 'int', ['intptr', 'uint32', 'uintptr', 'intptr']);
  const d = { actions: [] };
  // (the real banner module, with the ipc gate it has in Lumen; not `hidden`, so it is shown, on this desktop)
  d.banner = require(`${root}/src/desktop/banner`).createBanner({ electron: { BrowserWindow, screen, ipcMain }, onAction: (what) => d.actions.push(what) });
  d.press = async (id) => {
    const win = await d.banner.load();
    await nap(250); // (the state sent to the page, and its layout)
    const top = Number(win.getNativeWindowHandle().readBigInt64LE());
    const scale = screen.getDisplayMatching(win.getBounds()).scaleFactor;
    const at = await win.webContents.executeJavaScript(`(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    const r = {};
    rectOf(top, r);
    const x = Math.round(at.x * scale); const y = Math.round(at.y * scale);
    const hit = Number(fromPoint({ x: r.left + x, y: r.top + y }));
    if (Number(rootOf(hit, 2)) !== top) return { shown: win.isVisible(), onBar: false };
    const spot = (y << 16) | x;
    post(hit, 0x200, 0, spot); // WM_MOUSEMOVE
    const answer = Number(send(hit, 0x21, top, 1 | (0x201 << 16))); // WM_MOUSEACTIVATE (HTCLIENT, WM_LBUTTONDOWN)
    const eaten = answer === 2 || answer === 4; // MA_ACTIVATEANDEAT, MA_NOACTIVATEANDEAT: Windows drops the press, and still sends the release
    const before = d.actions.length;
    if (!eaten) post(hit, 0x201, 1, spot);
    await nap(60);
    post(hit, 0x202, 0, spot);
    await nap(300);
    return { shown: win.isVisible(), onBar: true, eaten, actions: d.actions.slice(before), small: d.banner.state().small };
  };
  for (const time of [1, 2, 3]) {
    await d.banner.show('Word', { paused: true });
    let r = await d.press('resume');
    check(`shown, time ${time}: Resume takes a press`, r.shown && !r.eaten && r.actions?.join() === 'resume', r);
    r = await d.press('stop');
    check(`shown, time ${time}: Stop takes a press`, r.shown && !r.eaten && r.actions?.join() === 'stop', r);
    r = await d.press('small');
    check(`shown, time ${time}: "–" makes it small`, !r.eaten && r.small === true, r);
    r = await d.press('stop');
    check(`shown, time ${time}: Stop on the small pill takes a press`, !r.eaten && r.actions?.join() === 'stop', r);
    d.banner.press('big');
    d.banner.hide();
    await nap(200);
  }
  d.banner.destroy();
  say(failures ? `${failures} failed` : 'all passed');
  app.exit(failures ? 1 : 0);
}

async function start() {
  await require('../helpers/hidden-desktop')(__filename);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dpc-profile-'));
  const missing = path.join(profile, 'no-such-cli');
  const env = { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing };
  const child = cp.spawn(require('electron'), ['-r', __filename, root], { env, stdio: 'ignore', windowsHide: true });
  const late = setTimeout(() => { console.log('FAIL  Lumen did not finish in 60 seconds'); child.kill(); }, 60000);
  const code = await new Promise((r) => { child.on('exit', r); child.on('error', (e) => { console.log(`FAIL  ${e.message}`); r(1); }); });
  clearTimeout(late);
  try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); } catch { /* the temp cleanup takes it */ }
  process.exit(code === 0 ? 0 : 1);
}

if (process.versions.electron) insideLumen().catch((e) => { say(`FAIL  ${e.stack}`); require('electron').app.exit(1); });
else start().catch((e) => { console.error(e); process.exit(1); });
