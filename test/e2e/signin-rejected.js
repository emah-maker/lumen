// [AI sign-in] A saved login the site turns down, end to end on local Workday-like sites (no <form>, fields named by data-automation-id, the
// error shown in the page, "Don't have an account yet? Create Account" under the Sign In button), as on NASCAR's careers site on 0.5.146:
// a password was saved for an account that was never made, every sign-in with it was turned down, and Lumen still said "signed in", so the
// chat ended "blocked at sign-in" and the background run "Sign in on the page, then continue".
//   NASCAR (a chat's sign_in): the turned-down login -> Create Account, the account made with that password; signing in again works.
//   Boston Dynamics (a job run, the automation path, no AI): the same.
//   Oatey (an account already there, another password): "account-exists" with the page's words; no second account; never "signed in".
// Hidden windows only (LUMEN_TEST_BACKGROUND), a throwaway profile, the user's CLIs hidden.
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 15000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(150); } return v; };

// One page app: the Sign In view, or Create Account after its button; answers come from the server (fetch), errors shown in the page.
const APP = (name) => `<!doctype html><meta charset="utf-8"><title>${name} | Workday</title><body><div id="app"></div><script>
const app = document.getElementById('app');
const post = (u, d) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) }).then((r) => r.json());
const err = (text) => { const e = document.getElementById('err'); e.textContent = text; e.style.display = 'block'; document.querySelectorAll('input[type=password]').forEach((i) => i.setAttribute('aria-invalid', 'true')); };
const v = (id) => document.getElementById(id).value;
function signIn() {
  app.innerHTML = '<h2>Sign In</h2><label for="em">Email Address</label><input id="em" data-automation-id="email" type="text">'
    + '<label for="pw">Password</label><input id="pw" data-automation-id="password" type="password">'
    + '<div id="err" role="alert" data-automation-id="errorMessage" style="display:none;color:red"></div>'
    + '<button data-automation-id="signInSubmitButton" id="go">Sign In</button>'
    + '<p>Don\\'t have an account yet? <button data-automation-id="createAccountLink" id="new">Create Account</button></p>';
  document.getElementById('new').onclick = create;
  document.getElementById('go').onclick = () => post('/api/signin', { email: v('em'), password: v('pw') }).then((r) => (r.ok ? (location.href = '/home') : err('Wrong email address or password.')));
}
function create() {
  app.innerHTML = '<h2>Create Account</h2><label for="em">Email Address</label><input id="em" data-automation-id="email" type="text">'
    + '<label for="pw">Password</label><input id="pw" data-automation-id="password" type="password">'
    + '<label for="vp">Verify New Password</label><input id="vp" data-automation-id="verifyPassword" type="password">'
    + '<label><input type="checkbox" id="ok" data-automation-id="createAccountCheckbox"> Yes, I have read and consent to the terms and conditions</label>'
    + '<div id="err" role="alert" data-automation-id="errorMessage" style="display:none;color:red"></div>'
    + '<button data-automation-id="createAccountSubmitButton" id="go">Create Account</button>';
  document.getElementById('go').onclick = () => {
    if (v('pw') !== v('vp') || !document.getElementById('ok').checked) return err('Fill in every field.');
    post('/api/create', { email: v('em'), password: v('pw') }).then((r) => (r.ok ? (location.href = '/home') : err(r.error)));
  };
}
signIn();
</script>`;

function site(name, log, accounts = new Map()) {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      const url = req.url.split('?')[0];
      if (req.method === 'POST') {
        let d = {};
        try { d = JSON.parse(body); } catch { /* none */ }
        log.push({ name, url, email: d.email, password: d.password });
        if (url === '/api/signin') return json({ ok: accounts.has(d.email) && accounts.get(d.email) === d.password });
        if (url === '/api/create') {
          if (accounts.has(d.email)) return json({ ok: false, error: 'An account with this email address already exists.' });
          accounts.set(d.email, d.password);
          return json({ ok: true });
        }
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(url === '/home' ? `<!doctype html><title>Candidate Home</title><h1>Candidate Home</h1>` : APP(name));
    });
  });
  server.accounts = accounts;
  return server;
}

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 600)}`}`); };
  const log = [];
  const servers = { NASCAR: site('NASCAR', log), BD: site('Boston Dynamics', log), OATEY: site('Oatey', log, new Map([['sam@x.edu', 'Their-real-pw-9!']])) };
  for (const s of Object.values(servers)) await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const host = (k) => `127.0.0.1:${servers[k].address().port}`;

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-signin-rejected-'));
  fs.writeFileSync(path.join(profileDir, 'settings.json'), JSON.stringify({ jobAddon: true, savePasswords: true }));
  const missing = path.join(profileDir, 'no-such-cli');
  const app = await electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profileDir, LUMEN_TEST_BACKGROUND: '1', ANTHROPIC_API_KEY: '', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing },
    colorScheme: null,
  });
  const watchdog = setTimeout(async () => { console.log('FAIL  watchdog: the test took longer than 4 minutes'); try { await app.close(); } catch { /* gone */ } process.exit(1); }, 240000);
  watchdog.unref();
  try {
    const ui = await app.firstWindow();
    const errors = [];
    ui.on('pageerror', (e) => errors.push(e.message));
    await ui.waitForSelector('.tab');

    const seed = (k, password) => app.evaluate((_e, [s, p]) => { global.__passwords.vault.upsert({ site: s, username: 'sam@x.edu', password: p }); return true; }, [host(k), password]);
    // A chat's sign_in (main.js aiSignIn), or a job run's (the automation path: passwords' signInFor with the profile only).
    const signIn = (k, how) => app.evaluate(async (_e, [url, mode]) => {
      const t = global.__agent.browser.openTab(url);
      await new Promise((r) => { t.webContents.once('did-stop-loading', r); setTimeout(r, 8000); });
      await new Promise((r) => setTimeout(r, 500)); // (the page app draws its Sign In view)
      const r = mode === 'run'
        ? await global.__passwords.signInFor(t.webContents, { email: 'sam@x.edu', firstName: 'Sam', lastName: 'Lee' })
        : await global.__agent.browser.signIn(t.webContents, { settings: {} }, { email: 'sam@x.edu' });
      await new Promise((res) => setTimeout(res, 800));
      return { ...r, title: t.webContents.getTitle(), url: t.webContents.getURL() };
    }, [`http://${host(k)}/login`, how]);

    // NASCAR: a phantom login (saved, never the site's), through a chat's sign_in.
    await seed('NASCAR', 'Phantom-pw-1!');
    const n = await signIn('NASCAR', 'chat');
    check('NASCAR (chat): the turned-down login is never "signed in"', !(n.ok && n.did === 'signed-in'), JSON.stringify(n));
    check('NASCAR (chat): Create Account is pressed and the account made with the saved password', n.ok === true && n.did === 'account-made' && servers.NASCAR.accounts.get('sam@x.edu') === 'Phantom-pw-1!' && n.title === 'Candidate Home', JSON.stringify({ n, accounts: [...servers.NASCAR.accounts.keys()] }));
    check('NASCAR: tried once with the saved login, then one account made (no loops)', log.filter((p) => p.name === 'NASCAR' && p.url === '/api/signin').length === 1 && log.filter((p) => p.name === 'NASCAR' && p.url === '/api/create').length === 1, JSON.stringify(log.filter((p) => p.name === 'NASCAR').map((p) => p.url)));
    const again = await signIn('NASCAR', 'chat');
    check('NASCAR: the next sign_in signs in with that same saved login', again.ok === true && again.did === 'signed-in' && again.title === 'Candidate Home', JSON.stringify(again));

    // Boston Dynamics: the background job run's own sign-in (no AI), same phantom login.
    await seed('BD', 'Phantom-pw-2!');
    const b = await signIn('BD', 'run');
    check('Boston Dynamics (job run): the account is made, never "Waiting on you: sign in on the page"', b.ok === true && b.did === 'account-made' && servers.BD.accounts.get('sam@x.edu') === 'Phantom-pw-2!' && b.title === 'Candidate Home', JSON.stringify(b));

    // Oatey: the email already has an account with another password.
    await seed('OATEY', 'Old-pw-3!');
    const o = await signIn('OATEY', 'chat');
    check('Oatey: an account already there is said (account-exists, the page\'s words), never "signed in" or "account made"', o.ok === false && o.reason === 'account-exists' && /already exists/.test(o.pageSaid || ''), JSON.stringify(o));
    check('Oatey: its real password is untouched and no second account was made', servers.OATEY.accounts.size === 1 && servers.OATEY.accounts.get('sam@x.edu') === 'Their-real-pw-9!', '');
    const said = require('../../src/ai/agent').signInSaid(o);
    check('Oatey: the AI is told to use Forgot your password and call sign_in again', (/Forgot your password\?/.test(said) && /call sign_in on this tab/.test(said)), said);

    check('no password in any answer', !['Phantom-pw-1!', 'Phantom-pw-2!', 'Old-pw-3!', 'Their-real-pw-9!'].some((p) => JSON.stringify([n, again, b, o]).includes(p)), '');
    check('no page errors in Lumen\'s window', errors.length === 0, errors.join(' | '));
  } catch (err) {
    failures++;
    console.log(`FAIL  ${err.stack}`);
  } finally {
    clearTimeout(watchdog);
    try { await app.close(); } catch { /* gone */ }
    for (const s of Object.values(servers)) s.close();
    fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
  }
  console.log(failures ? `\n${failures} signin-rejected check(s) failed.` : '\nAll signin-rejected checks passed.');
  process.exit(failures ? 1 : 0);
})();
