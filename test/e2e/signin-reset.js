// [AI sign-in] The site's own "Forgot your password?", done by Lumen in one sign_in call, end to end in a hidden window (main.js aiSignIn ->
// passwords.js signInFor / resetFor -> features/email-codes.js -> the Email (IMAP) connector), on a local Workday-like site (no <form>,
// data-automation-id fields, errors shown in the page) and a fake mail server.
// The site already has an account for the email with another password; Lumen's saved one is turned down (as on NASCAR's careers site).
//   1. No mailbox connected: sign_in says account-exists, and the AI is told the one-line fix (connect a mailbox), never "check your inbox".
//   2. Email (IMAP) connected: sign_in presses Create Account (the account exists), then Sign In, "Forgot your password?", the email and
//      Reset Password; reads the reset email the site sent (never an older one), opens its link, sets the saved password on the reset page,
//      and signs in with it. The site's password is then the saved one; no second account; no password or link in the answer.
// Hidden windows only (LUMEN_TEST_BACKGROUND), a throwaway profile, the user's CLIs hidden.
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const http = require('http');
const net = require('net');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { openSettingsTab } = require('../helpers/settings-tab');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 15000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(150); } return v; };
let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };

const USER = 'sam@x.edu';
const APP_PASSWORD = 'abcd efgh ijkl mnop';
const SAVED = 'Saved-old-pw-5150!';
const THEIRS = 'Their-real-pw-9!';
const TOKEN = 'rst_7c6b5a4d3e2f';

// ---- the fake mail server: one mailbox, IMAP over plain TCP (the test hands Lumen a socket to it)
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const idate = (ms) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, '0'); return `${p(d.getUTCDate())}-${MON[d.getUTCMonth()]}-${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`; };
const mailbox = [];
const imapLog = [];
const mail = ({ from, subject, text, htmlBody, at = Date.now() }) => {
  const raw = htmlBody
    ? [`From: ${from}`, `Subject: ${subject}`, 'MIME-Version: 1.0', 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '', Buffer.from(htmlBody).toString('base64'), ''].join('\r\n')
    : [`From: ${from}`, `Subject: ${subject}`, 'Content-Type: text/plain; charset=utf-8', '', text, ''].join('\r\n');
  mailbox.push({ uid: mailbox.length + 1, at, raw });
};
const imap = net.createServer((sock) => {
  sock.write('* OK fake IMAP ready\r\n');
  let buf = '';
  sock.on('error', () => {});
  sock.on('data', (d) => {
    buf += d.toString('latin1');
    let i;
    while ((i = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const m = /^(\S+) (\S+)(?: (.*))?$/.exec(line);
      if (!m) continue;
      const [, tag, cmd, rest = ''] = m;
      const up = cmd.toUpperCase();
      imapLog.push(up === 'LOGIN' ? 'LOGIN' : `${up} ${rest}`);
      if (up === 'LOGIN') {
        const q = /^"((?:[^"\\]|\\.)*)" "((?:[^"\\]|\\.)*)"$/.exec(rest);
        const ok = q && q[1] === USER && q[2] === APP_PASSWORD.replace(/ /g, '');
        sock.write(ok ? `${tag} OK LOGIN done\r\n` : `${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`);
      } else if (up === 'EXAMINE') sock.write(`* ${mailbox.length} EXISTS\r\n${tag} OK [READ-ONLY] EXAMINE done\r\n`);
      else if (up === 'UID' && /^SEARCH/i.test(rest)) {
        const terms = [...rest.matchAll(/FROM "([^"]*)"/gi)].map((x) => x[1].toLowerCase());
        const hits = mailbox.filter((x) => terms.some((t) => /^From: (.*)$/m.exec(x.raw)[1].toLowerCase().includes(t))).map((x) => x.uid);
        sock.write(`* SEARCH${hits.length ? ` ${hits.join(' ')}` : ''}\r\n${tag} OK SEARCH done\r\n`);
      } else if (up === 'UID' && /^FETCH/i.test(rest)) {
        const set = /^FETCH (\S+)/i.exec(rest)[1].split(',').map(Number);
        let out = '';
        for (const x of mailbox) {
          if (!set.includes(x.uid)) continue;
          const body = Buffer.from(x.raw, 'utf8');
          out += `* ${x.uid} FETCH (UID ${x.uid} INTERNALDATE "${idate(x.at)}" BODY[]<0> {${body.length}}\r\n${x.raw})\r\n`;
        }
        sock.write(`${out}${tag} OK FETCH done\r\n`);
      } else if (up === 'LOGOUT') { sock.write(`* BYE\r\n${tag} OK LOGOUT\r\n`); sock.end(); } else sock.write(`${tag} BAD unknown\r\n`);
    }
  });
});

// ---- the site: one page app (Sign In, Create Account, Forgot password), the reset page its email links to, and Candidate Home
const accounts = new Map([[USER, THEIRS]]);
const log = [];
let resetPort = 0;
const APP = `<!doctype html><meta charset="utf-8"><title>NASCAR | Workday</title><body><div id="app"></div><script>
const app = document.getElementById('app');
const post = (u, d) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) }).then((r) => r.json());
const err = (text) => { const e = document.getElementById('err'); e.textContent = text; e.style.display = 'block'; document.querySelectorAll('input[type=password]').forEach((i) => i.setAttribute('aria-invalid', 'true')); };
const v = (id) => document.getElementById(id).value;
const ERR = '<div id="err" role="alert" data-automation-id="errorMessage" style="display:none;color:red"></div>';
function signIn() {
  app.innerHTML = '<h2>Sign In</h2><label for="em">Email Address</label><input id="em" data-automation-id="email" type="text">'
    + '<label for="pw">Password</label><input id="pw" data-automation-id="password" type="password">' + ERR
    + '<button data-automation-id="signInSubmitButton" id="go">Sign In</button>'
    + '<button data-automation-id="forgotPasswordLink" id="forgot">Forgot your password?</button>'
    + '<p>Don\\'t have an account yet? <button data-automation-id="createAccountLink" id="new">Create Account</button></p>';
  document.getElementById('new').onclick = create;
  document.getElementById('forgot').onclick = forgot;
  document.getElementById('go').onclick = () => post('/api/signin', { email: v('em'), password: v('pw') }).then((r) => (r.ok ? (location.href = '/home') : err('Wrong email address or password.')));
}
function create() {
  app.innerHTML = '<h2>Create Account</h2><label for="em">Email Address</label><input id="em" data-automation-id="email" type="text">'
    + '<label for="pw">Password</label><input id="pw" data-automation-id="password" type="password">'
    + '<label for="vp">Verify New Password</label><input id="vp" data-automation-id="verifyPassword" type="password">'
    + '<label><input type="checkbox" id="ok" data-automation-id="createAccountCheckbox"> Yes, I have read and consent to the terms and conditions</label>' + ERR
    + '<button data-automation-id="createAccountSubmitButton" id="go">Create Account</button>'
    + '<p>Already have an account? <button data-automation-id="signInLink" id="back">Sign In</button></p>';
  document.getElementById('back').onclick = signIn;
  document.getElementById('go').onclick = () => {
    if (v('pw') !== v('vp') || !document.getElementById('ok').checked) return err('Fill in every field.');
    post('/api/create', { email: v('em'), password: v('pw') }).then((r) => (r.ok ? (location.href = '/home') : err(r.error)));
  };
}
function forgot() {
  app.innerHTML = '<h2>Forgot Password</h2><label for="em">Email Address</label><input id="em" data-automation-id="email" type="text">' + ERR
    + '<button data-automation-id="resetPasswordButton" id="go">Reset Password</button>';
  document.getElementById('go').onclick = () => post('/api/forgot', { email: v('em') }).then(() => { app.innerHTML = '<h2>Check your email</h2><p>We\\'ve sent an email with a link to reset your password.</p>'; });
}
if (location.pathname === '/passwordreset') {
  app.innerHTML = '<h2>Reset Password</h2><label for="np">New Password</label><input id="np" data-automation-id="newPassword" type="password">'
    + '<label for="vp">Verify New Password</label><input id="vp" data-automation-id="verifyNewPassword" type="password">' + ERR
    + '<button data-automation-id="resetPasswordSubmit" id="go">Reset Password</button>';
  document.getElementById('go').onclick = () => (v('np') !== v('vp') ? err('The passwords don\\'t match.') : post('/api/reset', { t: new URLSearchParams(location.search).get('t'), password: v('np') }).then((r) => (r.ok ? (location.href = '/login') : err(r.error))));
} else signIn();
</script>`;
const site = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    const url = req.url.split('?')[0];
    if (req.method === 'POST') {
      let d = {};
      try { d = JSON.parse(body); } catch { /* none */ }
      log.push({ url, email: d.email });
      if (url === '/api/signin') return json({ ok: accounts.has(d.email) && accounts.get(d.email) === d.password });
      if (url === '/api/create') {
        if (accounts.has(d.email)) return json({ ok: false, error: 'An account with this email address already exists.' });
        accounts.set(d.email, d.password);
        return json({ ok: true });
      }
      if (url === '/api/forgot') {
        if (accounts.has(d.email)) mail({ from: '"NASCAR" <noreply@127.0.0.1>', subject: 'Reset your password', htmlBody: `<p>We received a request to reset the password for your NASCAR candidate account.</p><p><a href="https://help.example/faq">Help</a></p><p><a href="http://127.0.0.1:${resetPort}/passwordreset?t=${TOKEN}">Reset your password</a></p>` });
        return json({ ok: true });
      }
      if (url === '/api/reset') {
        if (d.t !== TOKEN) return json({ ok: false, error: 'This link has expired.' });
        accounts.set(USER, d.password);
        return json({ ok: true });
      }
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(url === '/home' ? '<!doctype html><title>Candidate Home</title><h1>Candidate Home</h1>' : APP);
  });
});

(async () => {
  for (const s of [imap, site]) await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const port = (s) => s.address().port;
  resetPort = port(site);
  const host = `127.0.0.1:${port(site)}`;
  // An older reset email that must not be used (before this sign-in), with another token.
  mail({ from: 'noreply@127.0.0.1', subject: 'Reset your password', htmlBody: `<a href="http://127.0.0.1:${port(site)}/passwordreset?t=rst_old">Reset your password</a>`, at: Date.now() - 3600000 });

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-signin-reset-'));
  fs.writeFileSync(path.join(profileDir, 'settings.json'), JSON.stringify({ jobAddon: true, savePasswords: true }));
  const missing = path.join(profileDir, 'no-such-cli');
  const app = await electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profileDir, LUMEN_TEST_BACKGROUND: '1', ANTHROPIC_API_KEY: '', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing },
    colorScheme: null,
  });
  const watchdog = setTimeout(async () => { console.log('FAIL  watchdog: the test took longer than 5 minutes'); try { await app.close(); } catch { /* gone */ } process.exit(1); }, 300000);
  watchdog.unref();
  try {
    const ui = await app.firstWindow();
    const errors = [];
    ui.on('pageerror', (e) => errors.push(e.message));
    await ui.waitForSelector('.tab');
    await app.evaluate((_e, p) => { const n = process.mainModule.require('net'); global.__imapConnect = () => n.connect(p, '127.0.0.1'); }, port(imap));
    await app.evaluate((_e, [s, p]) => global.__passwords.vault.upsert({ site: s, username: 'sam@x.edu', password: p }), [host, SAVED]);
    const signIn = () => app.evaluate(async (_e, url) => {
      const t = global.__agent.browser.openTab(url);
      await new Promise((r) => { t.webContents.once('did-stop-loading', r); setTimeout(r, 8000); });
      await new Promise((r) => setTimeout(r, 500));
      const r = await global.__agent.browser.signIn(t.webContents, { settings: {} }, { email: 'sam@x.edu' });
      await new Promise((res) => setTimeout(res, 800));
      return { ...r, title: t.webContents.getTitle() };
    }, `http://${host}/login`);
    const agent = require('../../src/ai/agent');

    // 1. No mailbox: said, with the one-line fix.
    const one = await signIn();
    const oneSaid = agent.signInSaid(one);
    check('no mailbox: account-exists, and the AI is told to have the user connect one (one line), never "check your inbox"', one.ok === false && one.reason === 'account-exists' && !one.reset && /Settings → Apps and connections/.test(oneSaid) && !/check (?:their|your) inbox/i.test(oneSaid), JSON.stringify({ one, oneSaid }));
    check('no mailbox: the site\'s password untouched, no reset asked', accounts.get(USER) === THEIRS && !log.some((x) => x.url === '/api/forgot'), JSON.stringify(log));

    // Connect Email (IMAP) from Settings → Apps and connections.
    const inSettings = await openSettingsTab(app, 'apps');
    await inSettings('window.confirm = () => true; true');
    await waitFor(async () => (await inSettings("Boolean(document.getElementById('conn-imap-address'))")) === true);
    await inSettings(`document.getElementById('conn-imap-address').value = 'Sam@x.edu'; document.getElementById('conn-imap-secret').value = '${APP_PASSWORD}'; document.getElementById('conn-imap-server').value = '127.0.0.1:${port(imap)}'; document.getElementById('conn-imap-connect').click(); true`);
    const card = await waitFor(async () => { const c = await app.evaluate(() => global.__connectors.list().connectors.find((x) => x.id === 'imap')); return c?.status === 'connected' ? c : null; });
    check('Email (IMAP) connects', card?.status === 'connected', JSON.stringify(card));

    // 2. With the mailbox: the whole reset in one sign_in call, then signed in.
    const two = await signIn();
    const twoSaid = agent.signInSaid(two);
    check('with a mailbox: one sign_in call resets the password through the site\'s email and signs in', two.ok === true && two.did === 'signed-in' && two.reset?.ok === true && two.title === 'Candidate Home', JSON.stringify(two));
    check('the site\'s password is now the saved one (nothing new to save), and no second account', accounts.get(USER) === SAVED && accounts.size === 1, JSON.stringify([...accounts.keys()]));
    check('the reset was asked for the right email, once', log.filter((x) => x.url === '/api/forgot').length === 1 && log.find((x) => x.url === '/api/forgot')?.email === USER, JSON.stringify(log));
    check('the AI hears Lumen reset the password and signed in; never the password or the link', /Lumen reset the password on/.test(twoSaid) && /signed in/.test(twoSaid) && ![SAVED, THEIRS, TOKEN].some((x) => JSON.stringify(two).includes(x) || twoSaid.includes(x)), twoSaid);
    check('no page errors in Lumen\'s window', errors.length === 0, errors.join(' | '));
  } catch (err) {
    failures++;
    console.log(`FAIL  ${err.stack}`);
  } finally {
    clearTimeout(watchdog);
    try { await app.close(); } catch { /* gone */ }
    for (const s of [imap, site]) s.close();
    fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
  }
  console.log(failures ? `\n${failures} signin-reset check(s) failed.` : '\nAll signin-reset checks passed.');
  process.exit(failures ? 1 : 0);
})();
