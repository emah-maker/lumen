// [job site accounts] A Job applications profile set to "Sign in and make accounts for me", end to end on three local fake job sites
// (http://127.0.0.1 counts as local, so plain http is allowed; each site is its own port, so its own saved-password site):
//   A: no saved login: the run follows "Create account", the account is made with the profile's email and name, a strong password
//      that fits the field's rules (saved to the vault before the form went), the terms box ticked; then the application form.
//   B: a saved login: filled and sent; then the application form.
//   C: a two-step sign-in (email, then password).
//   E: [AI sign-in] the AI's own typing into a password field (type_text, fill_form, a key, a paste) is refused: sign_in fills passwords.
//   D: [AI sign-in] a Workday-style site, through a chat's sign_in (main.js aiSignIn): no <form>, fields named only by their <label> and
//      data-automation-id, a header "Sign In" button before the fields, a "Create Account" button; the account is made with the email the AI
//      passed, its password saved first, the terms box ticked, and the header button never pressed.
//   F: [AI sign-in] a Workday chooser ("Sign in with Login" next to "Sign in with Google"): sign_in presses its own one, then signs in.
// Each item must reach Ready to submit with its form filled. Checks that the passwords the sites got are the vault's, that no password
// is in the run's state or the automations page's data, that each tab counts as filled (the AI's run_script refused there), and that
// "Ask me to sign in" still leaves a sign-in page to the user. Hidden windows only (LUMEN_TEST_BACKGROUND), a throwaway profile.
require('../helpers/_tmp-cleanup'); // removes the temp folders this suite makes when it exits, pass or fail
const { _electron: electron } = require('playwright-core');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 15000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(150); } return v; };
const html = (title, body) => `<!doctype html><meta charset="utf-8"><title>${title}</title><body>${body}</body>`;
const APPLY = (company) => html(`ME Co-op - ${company} | Careers`, `<h1>ME Co-op</h1>
<form method="post" action="/thanks">
<label for="first">First name *</label><input id="first" name="first" required>
<label for="last">Last name *</label><input id="last" name="last" required>
<label>Email <input id="email" name="email" type="email" autocomplete="email" required></label>
<button type="submit">Submit application</button></form>`);
const form = (body) => Object.fromEntries(new URLSearchParams(body));
const cookieOf = (req, name) => (String(req.headers.cookie || '').match(new RegExp(`(?:^|; )${name}=([^;]+)`)) || [])[1] || '';

// One fake site: kind 'register' (A: sign-in page with a Create account link), 'login' (B), 'twostep' (C).
function site(kind, log) {
  const accounts = new Map(); // email -> password
  const sid = `sid_${kind}`;
  const server = http.createServer((req, res) => {
    const url = req.url.split('?')[0].replace(/^\/apply\/[a-z]+$/, '/apply'); // (each site's own path: Lumen's page key drops the port)
    const send = (body, headers = {}) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...headers }); res.end(body); };
    const signedIn = () => { res.writeHead(303, { Location: '/apply', 'Set-Cookie': `${sid}=ok; Path=/` }); res.end(); };
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.method === 'POST') log.push({ kind, url, data: form(body) });
      if (url === '/apply' && cookieOf(req, sid) === 'ok') return send(APPLY(kind));
      if (url === '/apply' || (url === '/login' && req.method === 'GET')) {
        if (kind === 'twostep') return send(html('Sign in', '<h1>Sign in</h1><form method="post" action="/next"><label>Email <input type="email" name="email" autocomplete="username"></label><button type="submit">Next</button></form>'));
        return send(html('Sign in', `<h1>Sign in to apply</h1><form method="post" action="/login"><label>Email <input type="email" name="email" autocomplete="username"></label>
<label>Password <input type="password" name="password" autocomplete="current-password"></label><button type="submit">Sign in</button></form>
${kind === 'register' ? '<p>New here? <a href="/register">Create account</a></p>' : ''}`));
      }
      if (url === '/register' && req.method === 'GET') {
        return send(html('Create your account', `<h1>Create your account</h1><form method="post" action="/register">
<label>Email <input type="email" name="email" autocomplete="email" required></label>
<label>First name <input name="first_name" autocomplete="given-name" required></label>
<label>Last name <input name="last_name" autocomplete="family-name" required></label>
<label>Password <input type="password" name="password" autocomplete="new-password" minlength="12" maxlength="24" required></label>
<label>Confirm password <input type="password" name="confirm" autocomplete="new-password" required></label>
<label><input type="checkbox" name="terms" required> I agree to the Terms of Use and Privacy Policy</label>
<button type="submit">Create account</button></form>`));
      }
      if (url === '/register') {
        const d = form(body);
        if (!d.email || !d.password || d.password !== d.confirm || d.terms !== 'on' || d.password.length < 12 || d.password.length > 24) return send(html('Create your account', '<p class="error">Please fix the form.</p>'));
        accounts.set(d.email, d.password);
        return signedIn();
      }
      if (url === '/next') {
        const d = form(body);
        return send(html('Sign in', `<h1>Enter your password</h1><form method="post" action="/login"><input type="hidden" name="email" autocomplete="username" value="${String(d.email || '').replace(/"/g, '')}">
<label>Password <input type="password" name="password" autocomplete="current-password"></label><button type="submit">Sign in</button></form>`));
      }
      if (url === '/login') {
        const d = form(body);
        if (accounts.get(d.email) === d.password) return signedIn();
        return send(html('Sign in', '<h1>Sign in</h1><p class="error">Wrong email or password.</p>'));
      }
      if (url === '/thanks') return send(html('Thanks', '<h1>Thank you for applying!</h1>'));
      return send(html('Not found', '<p>Nothing here.</p>'));
    });
  });
  return { server, accounts };
}

// D: a Workday-like site. No <form>: the buttons post with fetch, then move on. The header's Sign In button goes to /wrong.
const WD_HEAD = '<header><button data-automation-id="utilityButtonSignIn" onclick="location.href=\'/wrong\'">Sign In</button></header>';
const wdField = (id, auto, label, type = 'text') => `<div><label for="${id}">${label}</label><input id="${id}" data-automation-id="${auto}" type="${type}"></div>`;
function workday(log) {
  const accounts = new Map();
  const server = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    const send = (body) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(body); };
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.method === 'POST') log.push({ kind: 'workday', url, data: JSON.parse(body || '{}') });
      if (url === '/wrong') { log.push({ kind: 'workday', url: '/wrong', data: {} }); return send(html('Sign In', '<p>header sign in</p>')); }
      if (url === '/google') { log.push({ kind: 'workday', url: '/google', data: {} }); return send(html('Google', '<p>another account</p>')); }
      // F: [AI sign-in] a Workday chooser (P&G): "Sign in with Google", "Sign in with Login" (shows the email and password fields, no
      // <form>, no page load), "Create Account", and the header's "Sign In" before them all.
      if (url === '/chooser') {
        return send(html('Sign In', `${WD_HEAD}<main><h2>Sign In</h2>
<button data-automation-id="SignInWithGoogleButton" onclick="location.href='/google'">Sign in with Google</button>
<button data-automation-id="SignInWithEmailButton" onclick="document.getElementById('wdform').hidden=false;this.hidden=true">Sign in with Login</button>
<button data-automation-id="createAccountLink" onclick="location.href='/register'">Create Account</button>
<div id="wdform" hidden>${wdField('input-7', 'email', 'Email Address')}${wdField('input-8', 'password', 'Password', 'password')}
<button data-automation-id="signInSubmitButton" onclick="fetch('/login',{method:'POST',body:JSON.stringify({from:'chooser',email:document.getElementById('input-7').value,password:document.getElementById('input-8').value})}).then(()=>location.href='/thanks')">Sign In</button></div></main>`));
      }
      if (url === '/apply' && cookieOf(req, 'wd') === 'ok') return send(APPLY('workday'));
      if (url === '/apply') {
        return send(html('Sign In', `${WD_HEAD}<main><h2>Sign In</h2>${wdField('input-1', 'email', 'Email Address')}${wdField('input-2', 'password', 'Password', 'password')}
<button data-automation-id="signInSubmitButton" onclick="fetch('/login',{method:'POST',body:JSON.stringify({email:document.getElementById('input-1').value,password:document.getElementById('input-2').value})}).then(()=>location.href='/apply')">Sign In</button>
<button data-automation-id="createAccountLink" onclick="location.href='/register'">Create Account</button></main>`));
      }
      if (url === '/register' && req.method === 'GET') {
        return send(html('Create Account', `${WD_HEAD}<main><h2>Create Account</h2>${wdField('input-3', 'email', 'Email Address')}${wdField('input-4', 'password', 'Password', 'password')}${wdField('input-5', 'verifyPassword', 'Verify New Password', 'password')}
<div><input id="input-6" data-automation-id="createAccountCheckbox" type="checkbox"><label for="input-6">Yes, I have read and consent to the terms and conditions</label></div>
<button data-automation-id="createAccountSubmitButton" onclick="fetch('/register',{method:'POST',body:JSON.stringify({email:document.getElementById('input-3').value,password:document.getElementById('input-4').value,verify:document.getElementById('input-5').value,terms:document.getElementById('input-6').checked})}).then(()=>{document.cookie='wd=ok; path=/';location.href='/apply'})">Create Account</button></main>`));
      }
      if (url === '/register') { const d = JSON.parse(body || '{}'); if (d.email && d.password && d.password === d.verify && d.terms) accounts.set(d.email, d.password); return send('{}'); }
      if (url === '/login') return send('{}');
      return send(html('Not found', '<p>Nothing here.</p>'));
    });
  });
  return { server, accounts };
}

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 600)}`}`); };
  const posts = [];
  const sites = { A: site('register', posts), B: site('login', posts), C: site('twostep', posts), D: workday(posts) };
  for (const s of Object.values(sites)) await new Promise((r) => s.server.listen(0, '127.0.0.1', r));
  const host = (k) => `127.0.0.1:${sites[k].server.address().port}`;
  const B_PASSWORD = 'Saved-B-pw-4242!';
  const C_PASSWORD = 'Saved-C-pw-7171!';
  sites.B.accounts.set('sam@x.edu', B_PASSWORD);
  sites.C.accounts.set('sam@x.edu', C_PASSWORD);

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-job-accounts-'));
  fs.writeFileSync(path.join(profileDir, 'settings.json'), JSON.stringify({ jobAddon: true })); // [job add-on] the job features on (a new profile has them off)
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
    const rt = (code, arg) => app.evaluate((_e, [c, a]) => new Function('rt', 'arg', `return (${c})(rt, arg)`)(global.__automations.rt(), a), [code, arg]);
    const runOf = async (id) => (await rt('(r) => r.state()')).runs.find((r) => r.id === id);
    const settled = (runId) => waitFor(async () => { const r = await runOf(runId); return r && !r.items.some((i) => i.status === 'running' || i.status === 'queued') ? r : null; }, 90000);

    const on = await app.evaluate(() => global.__passwords.setEnabled(true));
    check('Save passwords turns on (OS encryption available)', on.enabled, JSON.stringify(on));
    await app.evaluate((_e, [site, pw]) => global.__passwords.vault.upsert({ site, username: 'sam@x.edu', password: pw }), [host('B'), B_PASSWORD]);
    await app.evaluate((_e, [site, pw]) => global.__passwords.vault.upsert({ site, username: 'sam@x.edu', password: pw }), [host('C'), C_PASSWORD]);

    const prof = await rt('(r, a) => r.saveProfile(a)', { name: 'Co-op', fields: { firstName: 'Sam', lastName: 'Lee', email: 'sam@x.edu' }, accounts: 'auto' });
    const urls = ['A', 'B', 'C'].map((k) => `http://${host(k)}/apply/${k.toLowerCase()}`);
    const made = await rt('(r, a) => r.saveAutomation(a)', { name: 'Apply', inputs: { kind: 'urls', urls }, profileId: prof.profile.id });
    const started = await rt('(r, id) => r.start(id)', made.automation.id);
    const run = await settled(started.runId);
    const item = (k) => run?.items.find((i) => i.url.includes(host(k)));
    const summary = JSON.stringify(run?.items.map((i) => ({ url: i.url, status: i.status, need: i.need, note: i.note, q: i.questions })));

    // A: a new account
    const aVault = await app.evaluate((_e, site) => global.__passwords.vault.forSite(site).map((l) => ({ ...l, password: global.__passwords.vault.get(l.id).password })), host('A'));
    const reg = posts.find((p) => p.kind === 'register' && p.url === '/register');
    check('A: the account was made with the profile\'s email and name, the terms box ticked', reg && reg.data.email === 'sam@x.edu' && reg.data.first_name === 'Sam' && reg.data.last_name === 'Lee' && reg.data.terms === 'on', JSON.stringify(reg?.data && { ...reg.data, password: '…', confirm: '…' }));
    check('A: one login saved for the site, and it is the password the site got (both fields, within its 12 to 24 rule)', aVault.length === 1 && aVault[0].username === 'sam@x.edu' && reg && aVault[0].password === reg.data.password && reg.data.confirm === reg.data.password && reg.data.password.length >= 12 && reg.data.password.length <= 24, JSON.stringify(aVault.map((l) => l.username)));
    check('A: then the application form was filled and waits at Ready to submit', item('A')?.status === 'review' && /made an account|signIn\.made/i.test(item('A')?.note || ''), summary);

    // B: a saved login
    const bLogin = posts.find((p) => p.kind === 'login' && p.url === '/login');
    check('B: the saved login was filled and sent', bLogin && bLogin.data.email === 'sam@x.edu' && bLogin.data.password === B_PASSWORD, JSON.stringify(bLogin?.data?.email));
    check('B: then the form waits at Ready to submit', item('B')?.status === 'review' && /signed in|signIn\.done/i.test(item('B')?.note || ''), summary);

    // C: two steps
    const cNext = posts.find((p) => p.kind === 'twostep' && p.url === '/next');
    const cLogin = posts.find((p) => p.kind === 'twostep' && p.url === '/login');
    check('C: a two-step sign-in: the email, then the password', cNext?.data.email === 'sam@x.edu' && cLogin?.data.password === C_PASSWORD, JSON.stringify({ next: cNext?.data, login: Boolean(cLogin) }));
    check('C: then the form waits at Ready to submit', item('C')?.status === 'review', summary);

    // Kept from the AI
    const everything = JSON.stringify(await rt('(r) => r.state()')) + fs.readFileSync(await app.evaluate(() => global.__automations.file), 'latin1');
    const secrets = [B_PASSWORD, C_PASSWORD, ...aVault.map((l) => l.password)];
    check('no password is in the run\'s state, the tracker or the automations file', secrets.every((s) => s && !everything.includes(s)), '');
    const filled = await app.evaluate((_e, runId) => {
      const ctx = global.__automations.rt().active().get(runId);
      return ctx ? [...ctx.tabs.values()].map((id) => global.__passwords.filledIn(global.__agent.browser.tabById(id).webContents)) : [];
    }, started.runId);
    check('each run tab counts as filled, so the AI\'s run_script is refused there', filled.length === 3 && filled.every(Boolean), JSON.stringify(filled));
    let refused = '';
    try {
      refused = await app.evaluate(async (_e, runId) => {
        const ctx = global.__automations.rt().active().get(runId);
        const id = [...ctx.tabs.values()][0];
        global.__agent.browser.switchTab(id);
        try { const r = await global.__agent.execute('run_script', { code: 'return document.querySelector("input")?.value' }); return typeof r === 'string' ? r : JSON.stringify(r); } catch (err) { return err.message; }
      }, started.runId);
    } catch (err) { refused = `could not ask: ${err.message}`; }
    check('the AI\'s run_script is refused in a run tab', /not available on this page/.test(refused), refused);
    await rt('(r, id) => r.runAct({ op: \'stop\', runId: id })', started.runId);

    // "Ask me to sign in": nothing filled, the item waits
    const askProf = await rt('(r, a) => r.saveProfile(a)', { name: 'Ask', fields: { email: 'sam@x.edu' }, accounts: 'ask' });
    const askAuto = await rt('(r, a) => r.saveAutomation(a)', { name: 'Ask run', inputs: { kind: 'urls', urls: [`http://${host('B')}/login?ask=1`] }, profileId: askProf.profile.id });
    const before = posts.length;
    const askStart = await rt('(r, id) => r.start(id)', askAuto.automation.id);
    const askRun = await settled(askStart.runId);
    check('"Ask me to sign in": the sign-in page waits for the user, nothing is filled or sent', askRun?.items[0]?.status === 'needs-you' && askRun.items[0].need === 'login' && posts.length === before, JSON.stringify(askRun?.items[0]));
    await rt('(r, id) => r.runAct({ op: \'stop\', runId: id })', askStart.runId);

    // D: [AI sign-in] a chat's sign_in on a Workday-style site: the email the AI passed, the account made, the password saved first
    const dAnswer = await app.evaluate(async (_e, u) => {
      const t = global.__agent.browser.openTab(u);
      await new Promise((r) => { t.webContents.once('did-stop-loading', r); setTimeout(r, 8000); });
      return global.__agent.browser.signIn(t.webContents, { settings: {} }, { email: 'sam.wd@x.edu' });
    }, `http://${host('D')}/apply`);
    const dReg = posts.find((p) => p.kind === 'workday' && p.url === '/register');
    const dVault = await app.evaluate((_e, site) => global.__passwords.vault.forSite(site).map((l) => ({ username: l.username, password: global.__passwords.vault.get(l.id).password })), host('D'));
    check('D (Workday-style): a chat\'s sign_in follows Create Account and makes the account with the AI\'s email', dAnswer?.ok === true && dAnswer.did === 'account-made' && dReg?.data.email === 'sam.wd@x.edu', JSON.stringify({ dAnswer, reg: dReg && { ...dReg.data, password: '…', verify: '…' } }));
    check('D: the password and its verify box match, the terms box is ticked, and the password is the one saved', dReg && dReg.data.password && dReg.data.password === dReg.data.verify && dReg.data.terms === true && dVault.length === 1 && dVault[0].password === dReg.data.password && dVault[0].username === 'sam.wd@x.edu', JSON.stringify({ terms: dReg?.data.terms, saved: dVault.length }));
    check('D: the header\'s "Sign In" button was never pressed', !posts.some((p) => p.kind === 'workday' && p.url === '/wrong'), JSON.stringify(posts.filter((p) => p.kind === 'workday').map((p) => p.url)));
    check('D: the answer carries no password', dReg && !JSON.stringify(dAnswer).includes(dReg.data.password), '');

    // F: [AI sign-in] the Workday chooser (P&G: "Lumen requires you to complete the Workday sign-in yourself, even with a saved login"):
    // sign_in presses "Sign in with Login" itself, then fills the login D saved and sends it. Never Google, Create Account or the header.
    const fAnswer = await app.evaluate(async (_e, u) => {
      const t = global.__agent.browser.openTab(u);
      await new Promise((r) => { t.webContents.once('did-stop-loading', r); setTimeout(r, 8000); });
      return global.__agent.browser.signIn(t.webContents, { settings: {} }, { email: 'sam.wd@x.edu' });
    }, `http://${host('D')}/chooser`);
    const fLogin = posts.find((p) => p.kind === 'workday' && p.url === '/login' && p.data.from === 'chooser');
    check('F (Workday chooser): sign_in presses "Sign in with Login" and signs in with the saved login', fAnswer?.ok === true && fAnswer.did === 'signed-in' && fLogin?.data.email === 'sam.wd@x.edu' && dVault.length === 1 && fLogin.data.password === dVault[0].password, JSON.stringify({ fAnswer, login: fLogin && { ...fLogin.data, password: fLogin.data.password ? '…' : '' } }));
    check('F: never "Sign in with Google", the header\'s "Sign In" or a second Create Account', !posts.some((p) => p.kind === 'workday' && (p.url === '/google' || p.url === '/wrong')) && posts.filter((p) => p.kind === 'workday' && p.url === '/register').length === 1, JSON.stringify(posts.filter((p) => p.kind === 'workday').map((p) => p.url)));
    check('F: the answer carries no password', fLogin && !JSON.stringify(fAnswer).includes(fLogin.data.password), '');

    // E: [AI sign-in] the AI never types a password (a user's AI made one up, typed it and put it on the clipboard instead of using
    // sign_in): type_text, fill_form, typing into the focused field, a key and a paste into a password field are refused and say sign_in.
    const eAnswers = await app.evaluate(async (_e, u) => {
      const t = global.__agent.browser.openTab(u);
      await new Promise((r) => { t.webContents.once('did-stop-loading', r); setTimeout(r, 8000); });
      const run = async (n, i) => { try { const r = await global.__agent.execute(n, i); return typeof r === 'string' ? r : JSON.stringify(r); } catch (err) { return `ERROR: ${err.message}`; } };
      const out = {};
      out.fill = await run('fill_form', { fields: [{ label: 'Email Address', value: 'sam.e@x.edu' }, { label: 'Password', value: 'Made-Up-pw-1!' }, { label: 'Verify New Password', value: 'Made-Up-pw-1!' }] });
      await t.webContents.executeJavaScript('document.getElementById("input-4").focus()');
      out.focused = await run('type_text', { text: 'Made-Up-pw-2!' });
      out.key = await run('press_key', { key: 'x' });
      out.paste = await run('press_key', { key: 'v', modifiers: ['control'] });
      out.values = await t.webContents.executeJavaScript('[document.getElementById("input-3").value, document.getElementById("input-4").value, document.getElementById("input-5").value]');
      return out;
    }, `http://${host('D')}/register`);
    const said = /password field, and you never type passwords, so nothing was typed\. Ask the user to type it themselves\./; // (no chat here, so no sign_in: password-units checks a chat's words)
    check('E: fill_form types the email but refuses both password boxes', /Email Address: Typed into/.test(eAnswers.fill) && !/Email Address: FAILED/.test(eAnswers.fill) && (eAnswers.fill.match(/FAILED — That is a password field/g) || []).length === 2 && said.test(eAnswers.fill), eAnswers.fill);
    check('E: typing into a focused password field, a key and a paste are refused too', [eAnswers.focused, eAnswers.key, eAnswers.paste].every((x) => /^ERROR: /.test(x) && said.test(x)), JSON.stringify(eAnswers));
    check('E: the password boxes stay empty; the email went in', JSON.stringify(eAnswers.values) === JSON.stringify(['sam.e@x.edu', '', '']), JSON.stringify(eAnswers.values));

    check('no page errors in Lumen\'s window', errors.length === 0, errors.join(' | '));
  } catch (err) {
    failures++;
    console.log(`FAIL  ${err.stack}`);
  } finally {
    clearTimeout(watchdog);
    try { await app.close(); } catch { /* gone */ }
    for (const s of Object.values(sites)) s.server.close();
    fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
  }
  console.log(failures ? `\n${failures} job-site-account check(s) failed.` : '\nAll job-site-account checks passed.');
  process.exit(failures ? 1 : 0);
})();
