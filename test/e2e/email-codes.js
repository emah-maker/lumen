// [email codes] The step after the AI's sign_in, end to end in a hidden window (main.js aiSignIn -> features/email-codes.js -> the Email (IMAP)
// connector -> features/imap-mail.js), with a fake mail server and two local fake sites (http://127.0.0.1 counts as local):
//   A: a sign-in that then asks for a security code the site emails. With no mailbox connected, sign_in says so and how to connect one.
//      Then Email (IMAP) is connected from Settings → Apps and connections (address, app password, server; it has no "Let the AI use it"
//      and the AI's connector tool never lists it), and sign_in again: Lumen reads the site's new mail (not an older one, not another
//      sender's), enters the code and the site lets the user in. Neither the answer nor the AI's text holds the code; the mail server saw
//      only EXAMINE and BODY.PEEK (nothing marked read); the tab counts as filled (the AI's run_script refused there).
//   B: a "check your email" page with no field, which Lumen didn't start: the verify link from the site's mail is opened.
// Hidden windows only (LUMEN_TEST_BACKGROUND), a throwaway profile.
require('../helpers/_tmp-cleanup'); // removes the temp folders this suite makes when it exits, pass or fail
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
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
const html = (title, body) => `<!doctype html><meta charset="utf-8"><title>${title}</title><body>${body}</body>`;
const form = (body) => Object.fromEntries(new URLSearchParams(body));

const USER = 'sam@x.edu';
const APP_PASSWORD = 'abcd efgh ijkl mnop';
const SITE_PASSWORD = 'Saved-A-pw-4242!';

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

// ---- the fake sites
const log = [];
let codeA = '';
let verifiedB = false;
const TOKEN_B = 'tok_9f8e7d6c5b4a';
const siteA = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  const send = (body, headers = {}) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...headers }); res.end(body); };
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    if (req.method === 'POST') log.push({ url, data: form(body) });
    if (url === '/login' && req.method === 'POST') {
      const d = form(body);
      if (d.email !== USER || d.password !== SITE_PASSWORD) return send(html('Sign in', '<p>Wrong email or password.</p>'));
      codeA = String(100000 + Math.floor(Math.random() * 899999));
      mail({ from: `"Acme Careers Security" <security@127.0.0.1>`, subject: 'Your Acme security code', htmlBody: `<p>Hello,</p><p>Use the following security code to verify your identity. It expires in 15 minutes.</p><p><b>${codeA}</b></p><p>Acme Careers, 100 Main St, Boston, MA 02115</p>` });
      return send(html('Verify it is you', `<h1>Verify it's you</h1><p>We sent a security code to s***@x.edu. Enter it below.</p>
<form method="post" action="/verify"><label for="otp">Security code</label><input id="otp" name="otp" autocomplete="one-time-code" inputmode="numeric"><button type="submit">Verify</button></form>`));
    }
    if (url === '/verify' && req.method === 'POST') {
      if (form(body).otp === codeA && codeA) return send(html('Welcome', '<h1>Welcome back, Sam</h1><p>You are signed in.</p>'));
      return send(html('Verify it is you', '<p>That code is incorrect. Try again.</p><form method="post" action="/verify"><input name="otp" autocomplete="one-time-code"><button type="submit">Verify</button></form>'));
    }
    return send(html('Sign in', `<h1>Sign in to Acme Careers</h1><form method="post" action="/login"><label>Email <input type="email" name="email" autocomplete="username"></label>
<label>Password <input type="password" name="password" autocomplete="current-password"></label><button type="submit">Sign in</button></form>`));
  });
});
const siteB = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (body) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(body); };
  if (u.pathname === '/activate') {
    verifiedB = u.searchParams.get('t') === TOKEN_B;
    return send(html('Verified', verifiedB ? '<h1>Your email is verified</h1>' : '<h1>That link has expired</h1>'));
  }
  return send(html('Check your email', '<h1>Check your email</h1><p>We sent a verification link to s***@x.edu. Open it to finish creating your account.</p>'));
});

(async () => {
  for (const s of [imap, siteA, siteB]) await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const port = (s) => s.address().port;
  const hostA = `127.0.0.1:${port(siteA)}`;
  // Older mail that must not be used: a code from before the sign-in, and another sender's code just now.
  mail({ from: 'security@127.0.0.1', subject: 'Your Acme security code', text: 'Use the following security code: 111111', at: Date.now() - 3600000 });
  mail({ from: 'alerts@bank.example', subject: 'Your verification code', text: 'Your verification code is 222222.' });

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-email-codes-'));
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
    const src = path.join(__dirname, '..', '..', 'src');
    await app.evaluate((_e, p) => { const n = process.mainModule.require('net'); global.__imapConnect = () => n.connect(p, '127.0.0.1'); }, port(imap));
    check('Save passwords turns on', (await app.evaluate(() => global.__passwords.setEnabled(true)))?.enabled === true);
    await app.evaluate((_e, [site, pw]) => global.__passwords.vault.upsert({ site, username: 'sam@x.edu', password: pw }), [hostA, SITE_PASSWORD]);
    const signIn = (tabUrl, reuse) => app.evaluate(async (_e, [u, again, s]) => {
      const b = global.__agent.browser;
      const t = again ? b.tabById(global.__emailTab) : b.openTab(u);
      global.__emailTab = t.id;
      if (!again) await new Promise((r) => { const wc = t.webContents; if (!wc.isLoading()) setTimeout(r, 400); else wc.once('did-stop-loading', () => setTimeout(r, 400)); });
      const r = await b.signIn(t.webContents, { settings: {} }, { email: 'sam@x.edu' });
      const said = process.mainModule.require(`${s}/ai/agent`).signInSaid(r);
      return { r, said, url: t.webContents.getURL() };
    }, [tabUrl, reuse, src]);

    // A, no mailbox: signed in, the code step found, and the AI told how to get Lumen to do it.
    const first = await signIn(`http://${hostA}/login`, false);
    check('A: sign_in signs in, then finds the emailed-code step: no mailbox connected', first.r?.ok === true && first.r.did === 'signed-in' && first.r.email?.reason === 'no-mailbox', JSON.stringify(first.r));
    check('A: the AI is told to ask the user for the code and where to connect a mailbox', /Apps and connections/.test(first.said) && /Email \(IMAP\)/.test(first.said) && /ask the user/i.test(first.said), first.said);
    check('A: with no mailbox the mail server was never contacted', imapLog.length === 0, imapLog.join(' | '));

    // Connect Email (IMAP) from Settings → Apps and connections.
    const inSettings = await openSettingsTab(app, 'apps');
    await inSettings("window.confirm = () => true; true");
    const fields = await waitFor(async () => { const v = await inSettings("JSON.stringify(['address','secret','server'].map((f) => Boolean(document.getElementById('conn-imap-' + f))))"); return v === '[true,true,true]' ? v : null; });
    check('settings: the Email (IMAP) page asks for the address, an app password and the server', fields === '[true,true,true]', fields);
    await inSettings(`document.getElementById('conn-imap-address').value = 'Sam@x.edu'; document.getElementById('conn-imap-secret').value = '${APP_PASSWORD}'; document.getElementById('conn-imap-server').value = '127.0.0.1:${port(imap)}'; document.getElementById('conn-imap-connect').click(); true`);
    const card = await waitFor(async () => { const c = await app.evaluate(() => global.__connectors.list().connectors.find((x) => x.id === 'imap')); return c?.status === 'connected' ? c : null; });
    check('settings: Email (IMAP) connects (LOGIN with the app password, spaces taken out) and shows the address', card?.status === 'connected' && /sam@x\.edu/.test(card.statusText), JSON.stringify(card));
    const aiSwitches = await inSettings("JSON.stringify([Boolean(document.getElementById('app-imap-ai')), Boolean(document.getElementById('app-gmail-ai'))])");
    check('settings: the card is Lumen\'s own: no "Let the AI use it" switch (Gmail\'s page has one)', aiSwitches === '[false,true]', aiSwitches);
    check('the AI\'s connector tool never lists Email (IMAP)', await app.evaluate(() => !JSON.stringify(global.__connectors.defs()).includes('imap')));
    check('the app password is not in the connectors file in the clear', !fs.readFileSync(path.join(profileDir, 'connectors.json'), 'latin1').includes('abcdefghijklmnop'));
    imapLog.length = 0;

    // A again: Lumen reads the site's mail and enters the code.
    const second = await signIn('', true);
    const verify = log.filter((x) => x.url === '/verify');
    check('A: sign_in on the code page reads the site\'s new email and enters its code: the site lets the user in', second.r?.ok === true && second.r.did === 'verified' && second.r.email?.did === 'code' && verify.length === 1 && verify[0].data.otp === codeA, JSON.stringify({ r: second.r, verify: verify.map((v) => v.data.otp === codeA ? 'right code' : 'other') }));
    check('A: never the older code or another sender\'s', !verify.some((v) => ['111111', '222222'].includes(v.data.otp)));
    check('A: what sign_in returns and what the AI reads hold no code', !JSON.stringify(second).includes(codeA) && /verified/i.test(second.said), second.said);
    check('A: the mail server saw a read-only look (EXAMINE, BODY.PEEK), never SELECT, STORE or a body fetch that marks it read', imapLog.some((l) => /^EXAMINE/.test(l)) && imapLog.some((l) => /BODY\.PEEK\[\]/.test(l)) && !imapLog.some((l) => /^(SELECT|STORE)|UID STORE|BODY\[\]/i.test(l.replace(/BODY\.PEEK\[\]/g, ''))), imapLog.join(' | '));
    check('A: the search asked only for the site\'s sender', imapLog.filter((l) => /SEARCH/.test(l)).every((l) => /FROM "127\.0\.0\.1"/.test(l) && !/bank/.test(l)), imapLog.filter((l) => /SEARCH/.test(l)).join(' | '));
    const page = await app.evaluate(() => global.__agent.browser.tabById(global.__emailTab).webContents.executeJavaScript('document.body.innerText'));
    check('A: the page now says the user is signed in', /Welcome back, Sam/.test(page), page);
    check('A: the tab counts as filled (the AI\'s run_script is refused there)', await app.evaluate(() => global.__passwords.filledIn(global.__agent.browser.tabById(global.__emailTab).webContents)));

    // B: a "check your email" page Lumen didn't start: the link from the site's mail is opened (only on the site's own address).
    mail({ from: '"Beta Robotics" <verify@127.0.0.1>', subject: 'Verify your email', htmlBody: `<p>Thanks for signing up.</p><p><a href="https://tracker.example/r?u=x">Verify email</a></p><p><a href="http://127.0.0.1:${port(siteB)}/activate?t=${TOKEN_B}">Verify email</a></p><p><a href="http://127.0.0.1:${port(siteB)}/unsubscribe">Unsubscribe</a></p>` });
    const b = await signIn(`http://127.0.0.1:${port(siteB)}/pending`, false);
    check('B: a "check your email" page: Lumen opens the verify link from the site\'s mail', b.r?.ok === true && b.r.did === 'verified' && b.r.email?.did === 'link' && verifiedB === true, JSON.stringify(b.r));
    check('B: the link never reaches the AI', !JSON.stringify(b).replace(/"url":"[^"]*"/, '').includes(TOKEN_B), b.said);

    check('no page errors in Lumen\'s window', errors.length === 0, errors.join(' | '));
  } catch (err) {
    failures++;
    console.log(`FAIL  ${err.stack}`);
  } finally {
    clearTimeout(watchdog);
    try { await app.close(); } catch { /* gone */ }
    for (const s of [imap, siteA, siteB]) s.close();
    fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
  }
  console.log(failures ? `\n${failures} email-code check(s) failed.` : '\nAll email-code checks passed.');
  process.exit(failures ? 1 : 0);
})();
