// [desktop steps] desktop({ action: 'steps' }) and the background password rule, with the real helper on real windows: the controller
// (src/desktop/index.js) runs in plain Node with the PowerShell helper against the WPF window of test/fixtures/desktop/TestApp.cs.
// Everything runs on a separate Windows desktop that is never shown (test/helpers/hidden-desktop.js), so nothing can come in front of the
// person or take their keys or pointer. No Electron, no Lumen window, no real user app.
// Windows only. Run: node scripts/test/e2e-lock.js run -- node test/e2e/desktop-steps.js
require('../helpers/_tmp-cleanup');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

if (process.platform !== 'win32') { console.log('SKIP  desktop apps run on Windows only'); process.exit(0); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

async function main() {
  await require('../helpers/hidden-desktop')(__filename); // (the first copy waits there; only the copy on the hidden desktop goes on)
  let failures = 0;
  const say = (line) => console.log(line);
  const check = (label, ok, detail) => { if (!ok) failures++; say(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 900)}`}`); };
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
    const open = async (tag, mode, ...more) => {
      const title = `Lumen steps ${process.pid} ${tag}`;
      const child = cp.spawn(exe, [title, '100,100', ...(mode ? [mode] : []), ...more], { stdio: 'ignore' });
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

    // ---- a dialog drawn inside the window: no new window, no new title
    const i = await open('I', 'inside');
    const it = await ids(i);
    const drawn = await run('steps', { id: i.id, steps: [{ action: 'click', element: it.agree }, { action: 'press_keys', keys: 'enter' }] });
    check('a dialog drawn inside the window after step 1: Enter is not sent', /Ran 1 of 2\.\nStopped at step 2: a dialog appeared inside the window/.test(drawn.v), drawn.v);
    const sw = await open('S', 'swap');
    const st = await ids(sw);
    const swapped = await run('steps', { id: sw.id, steps: [{ action: 'click', element: st.agree }, { action: 'press_keys', keys: 'enter' }] });
    check('one dialog inside the window closes and another opens: Enter is not sent into the new one', /Ran 1 of 2\.\nStopped at step 2: a dialog appeared inside the window/.test(swapped.v), swapped.v);
    // (the probe checks whose window it is, not only that the handle still exists)
    const raw2 = (await desktop.apps(true)).find((w) => w.hwnd === i.hwnd);
    const stale = await client.call('probe', { hwnd: raw2.hwnd, pid: raw2.pid, hpid: 0, start: raw2.start + 1 }).then(() => 'answered', (e) => e.message);
    check('the probe refuses a window that is no longer the approved process', /different program/.test(stale), stale);

    // ---- the text goes in, the Enter cannot follow (nothing is in front on the hidden desktop): the message is about the Enter alone
    const en = await open('E', 'hiddendesk-text');
    await sleep(500);
    const ent = await desktop.apps(true).then((all) => all.find((w) => w.hwnd === en.hwnd));
    const seam = createClient({ testRun: true, scriptFile: () => scriptFile({ tmp: work }) });
    try {
      // (the scripted guard sees another program in front, so the guarded Enter is refused after the field was set)
      const target = { hwnd: ent.hwnd, pid: ent.pid, hpid: 0, start: ent.start };
      const read = await seam.call('tree', { ...target, max: 700 });
      let field = '';
      const find = (n) => { if (!n) return; if (n.n === 'Your name' && n.i) field = n.i; (n.c || []).forEach(find); };
      find(read.tree);
      const said = await seam.call('settext', { ...target, el: field, text: 'abc', submit: true, test: { states: [{ fgPid: 1, focusPid: 1 }] } }, { timeoutMs: 15000 }).then((x) => J(x), (e) => e.message);
      check('a field that was set, then an Enter that was refused: only the Enter is reported as not sent', /The text was sent, but Enter was not/.test(said) && !/NOT typed|Nothing was changed/.test(said), said);
      // the person moves to another window between the text and the Enter: no Enter, and the app is not pulled back in front of them
      const left = () => ({ sink: true, states: [{ hwnd: ent.hwnd }, { hwnd: 0 }] });
      for (const [what, cmd, more] of [['typing at the focus', 'typefocus', {}], ['typing into a field key by key', 'settext', { el: field, forceKeys: true }]]) {
        const got = await seam.call(cmd, { ...target, ...more, text: 'a', submit: true, raise: true, test: left() }, { timeoutMs: 15000 }).then((x) => J(x), (e) => e.message);
        check(`${what}, then the person leaves: the Enter is not sent and the window is not raised again`, /The text was sent, but Enter was not/.test(got) && /\[raised: 1\]/.test(got), got);
      }
      const once = await seam.call('settext', { ...target, el: field, text: 'abc', submit: true, raise: true, test: { states: [{ hwnd: 0 }] } }, { timeoutMs: 15000 }).then((x) => J(x), (e) => e.message);
      check('a field set without the window: it is brought forward once for the Enter', /\[raised: 1\]/.test(once), once);
    } finally { seam.destroy(); }

    // ---- programs with very many items: the search for a dialog is bounded, says when it did not finish, and never costs the helper
    const probing = createClient({ testRun: true, scriptFile: () => scriptFile({ tmp: work }) });
    try {
      for (const count of [3000, 20000]) {
        const big = await open(`G${count}`, 'big', String(count));
        await sleep(1500);
        const w = (await desktop.apps(true)).find((x) => x.hwnd === big.hwnd);
        const target = { hwnd: w.hwnd, pid: w.pid, hpid: 0, start: w.start };
        await probing.call('probe', target); // (the helper's own start is not the search's cost)
        const pid = probing.pid();
        const took = [];
        let found;
        for (let n = 0; n < 3; n++) {
          const t0 = Date.now();
          found = await probing.call('probe', { ...target, dialogs: true }, { timeoutMs: 6000 }).catch((e) => ({ error: e.message }));
          took.push(Date.now() - t0);
        }
        say(`      probe with the dialog search, ${count} items: ${took.join(', ')} ms -> ${found.error || (Array.isArray(found.dialogs) ? `${found.dialogs.length} dialogs` : 'did not finish')}`);
        check(`${count} items: the probe answers inside its limit and the helper lives on`, !found.error && Math.max(...took) < 6000 && probing.pid() === pid, `${took} ${found.error || ''}`);
        if (count === 3000) {
          const cut = await probing.call('probe', { ...target, dialogs: true, test: { scanMs: 0 } }, { timeoutMs: 6000 });
          check('a search that does not finish in time is not reported as "no dialogs"', cut.dialogs === null && probing.pid() === pid, JSON.stringify(cut));
        }
        big.child.kill();
      }
    } finally { probing.destroy(); }

    // ---- a step that closes its window
    const c = await open('C', 'greet-closes');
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

    // ---- the box hands the focus to the password box while long text is being sent; a Tab in text or between keys
    const adv = await open('V', 'hiddendesk-advance');
    await sleep(500);
    const long = await run('type', { id: adv.id, text: 'abcdefghijklmnopqrstuvwxyz0123456789ABCD' });
    await sleep(500);
    check('the focus moves to the password box part way: the rest is not sent into it', !long.ok && /16 of 40 characters were sent/.test(long.v) && !/secret now/.test(await adv.titleNow()), `${long.v} | ${await adv.titleNow()}`);
    const tabbed = await open('U', 'hiddendesk-text');
    await sleep(500);
    const tabText = await run('type', { id: tabbed.id, text: 'ab\tcd' });
    const tabKeys = await run('press_keys', { id: tabbed.id, keys: 'tab z' });
    await sleep(300);
    check('text with a Tab, and keys after a Tab, are not sent in the background', !tabText.ok && !tabKeys.ok && !/name /.test(await tabbed.titleNow()), `${tabText.v} | ${tabKeys.v} | ${await tabbed.titleNow()}`);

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

main().then((code) => process.exit(code), (e) => { console.error(e.message); process.exit(1); });
