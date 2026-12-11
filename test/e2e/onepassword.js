// [1password] Job-site sign-ins with a 1Password service account, end to end, against a stand-in `op` (a node script that keeps
// its vaults in a JSON file next to it and checks the token it is given) and two local fake job sites:
//   Settings → Saved passwords → 1Password: a token 1Password refuses is reported and not kept; the right one lists two vaults,
//   one is picked, the card says Connected; the token is nowhere on the page, in settings.json or (in the clear) in Lumen's file.
//   1Password not answering: the sign-in stops and waits for the user, nothing is sent (no second account made by mistake).
//   A run: site B's login is only in 1Password (and a decoy in the vault not picked): it is filled from the picked vault. Site A has
//   no login anywhere: the account is made and its login saved in 1Password (the password on `op`'s standard input, never in its
//   arguments), not in Lumen's own vault. `op` runs with a minimal environment. No password or token is in the run's state or file.
//   Disconnect (armed) removes the connection.
// Hidden windows only (LUMEN_TEST_BACKGROUND), a throwaway profile.
require('../helpers/_tmp-cleanup'); // removes the temp folders this suite makes when it exits, pass or fail
const { _electron: electron } = require('playwright-core');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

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

// One fake site: kind 'register' (a sign-in page with a Create account link) or 'login'.
function site(kind, log) {
  const accounts = new Map(); // email -> password
  const sid = `sid_${kind}`;
  const server = http.createServer((req, res) => {
    const url = req.url.split('?')[0].replace(/^\/apply\/[a-z]+$/, '/apply');
    const send = (body) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(body); };
    const signedIn = () => { res.writeHead(303, { Location: '/apply', 'Set-Cookie': `${sid}=ok; Path=/` }); res.end(); };
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.method === 'POST') log.push({ kind, url, data: form(body) });
      if (url === '/apply' && cookieOf(req, sid) === 'ok') return send(APPLY(kind));
      if (url === '/apply' || (url === '/login' && req.method === 'GET')) {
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
        if (!d.email || !d.password || d.password !== d.confirm || d.terms !== 'on') return send(html('Create your account', '<p class="error">Please fix the form.</p>'));
        accounts.set(d.email, d.password);
        return signedIn();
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

// The stand-in `op`: answers the commands Lumen sends, from op-state.json next to it; logs each call (its arguments and its
// environment's names) to op-log.jsonl. A wrong token gets 1Password's "invalid token" error; state.fail makes every call fail.
const FAKE_OP = String.raw`
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const file = path.join(__dirname, 'op-state.json');
const args = process.argv.slice(2);
const st = JSON.parse(fs.readFileSync(file, 'utf8'));
fs.appendFileSync(path.join(__dirname, 'op-log.jsonl'), JSON.stringify({ args, env: Object.keys(process.env), bio: process.env.OP_BIOMETRIC_UNLOCK_ENABLED }) + '\n');
const fail = (msg) => { process.stderr.write('[ERROR] 2026/12/11 12:00:00 ' + msg + '\n'); process.exit(1); };
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
if (process.env.OP_SERVICE_ACCOUNT_TOKEN !== st.token) fail('invalid service account token');
if (st.fail) fail(st.fail);
const out = (v) => { process.stdout.write(JSON.stringify(v)); process.exit(0); };
const [a, b] = args;
if (a === 'vault' && b === 'list') out(st.vaults);
if (a === 'item' && b === 'list') out(st.items.filter((i) => i.vault === opt('--vault')).map((i) => ({ id: i.id, title: i.title, category: 'LOGIN', additional_information: i.username, urls: [{ primary: true, href: i.url }] })));
if (a === 'item' && b === 'get') {
  const it = st.items.find((i) => i.id === args[2] && i.vault === opt('--vault'));
  if (!it) fail('"' + args[2] + '" isn\'t an item in the vault');
  out({ id: it.id, fields: [{ id: 'username', purpose: 'USERNAME', value: it.username }, { id: 'password', purpose: 'PASSWORD', value: args.includes('--reveal') ? it.password : '' }] });
}
if (a === 'item' && b === 'create') {
  let input = '';
  process.stdin.on('data', (c) => { input += c; });
  process.stdin.on('end', () => {
    const t = JSON.parse(input);
    const f = (p) => (t.fields || []).find((x) => x.purpose === p)?.value || '';
    const it = { id: crypto.randomBytes(13).toString('hex'), vault: opt('--vault'), title: opt('--title'), url: opt('--url'), tags: opt('--tags'), username: f('USERNAME'), password: f('PASSWORD') };
    st.items.push(it);
    fs.writeFileSync(file, JSON.stringify(st));
    out({ id: it.id });
  });
} else fail('unknown command: ' + args.join(' '));
`;

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 600)}`}`); };
  const posts = [];
  const sites = { A: site('register', posts), B: site('login', posts) };
  for (const s of Object.values(sites)) await new Promise((r) => s.server.listen(0, '127.0.0.1', r));
  const host = (k) => `127.0.0.1:${sites[k].server.address().port}`;
  const B_PASSWORD = 'From-1Password-B-9393!';
  const DECOY = 'Wrong-vault-B-1111!';
  sites.B.accounts.set('sam@x.edu', B_PASSWORD);

  const TOKEN = `ops_${crypto.randomBytes(48).toString('base64url')}`;
  const JOBS = 'vjobs0000000000000000000a';
  const SHARED = 'vshared000000000000000000b';
  const opDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-op-fake-'));
  const opState = path.join(opDir, 'op-state.json');
  const opLog = path.join(opDir, 'op-log.jsonl');
  fs.writeFileSync(path.join(opDir, 'op.js'), FAKE_OP);
  const writeOp = (patch) => fs.writeFileSync(opState, JSON.stringify({ ...JSON.parse(fs.readFileSync(opState, 'utf8')), ...patch }));
  fs.writeFileSync(opState, JSON.stringify({
    token: TOKEN,
    vaults: [{ id: SHARED, name: 'Shared' }, { id: JOBS, name: 'Job sites' }],
    items: [
      { id: 'itemb00000000000000000001', vault: JOBS, title: 'B', url: `http://${host('B')}/login`, username: 'sam@x.edu', password: B_PASSWORD },
      { id: 'itemdecoy0000000000000002', vault: SHARED, title: 'B (old)', url: `http://${host('B')}/`, username: 'sam@x.edu', password: DECOY },
    ],
  }));
  const opNow = () => JSON.parse(fs.readFileSync(opState, 'utf8'));
  const opCalls = () => { try { return fs.readFileSync(opLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-onepassword-'));
  const missing = path.join(profileDir, 'no-such-cli');
  const app = await electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profileDir, LUMEN_TEST_BACKGROUND: '1', ANTHROPIC_API_KEY: '', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing, LUMEN_OP_SCRIPT: path.join(opDir, 'op.js'), LUMEN_OP_NODE: process.execPath },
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
    const settingsJson = () => { try { return fs.readFileSync(path.join(profileDir, 'settings.json'), 'utf8'); } catch { return ''; } };
    const opFile = path.join(profileDir, 'onepassword.bin');

    const on = await app.evaluate(() => global.__passwords.setEnabled(true));
    check('Save passwords turns on (OS encryption available)', on.enabled, JSON.stringify(on));

    // ---- Settings → Saved passwords → 1Password
    const sid = await app.evaluate(() => global.__settings.open('passwords'));
    const sWc = (code) => app.evaluate(async (_e, [i, c]) => { try { return await global.__settings.contents(i).executeJavaScript(c, true); } catch (err) { return `ERROR ${err.message}`; } }, [sid, code]);
    const hasToken = await waitFor(async () => (await sWc('Boolean(document.getElementById("onepassword-token"))')) === true);
    check('the card asks for a service account token (the CLI is there, nothing connected)', hasToken, await sWc('document.getElementById("onepassword")?.textContent || "no card"'));
    const send = (token) => sWc(`(() => { const t = document.getElementById('onepassword-token'); t.value = ${JSON.stringify(token)}; document.getElementById('onepassword-connect').click(); return true; })()`);
    const statusText = () => sWc('document.getElementById("onepassword-status")?.textContent || ""');

    await send(`ops_${crypto.randomBytes(30).toString('base64url')}`);
    const refused = await waitFor(async () => /didn.t accept that token/.test(await statusText()));
    check('a token 1Password refuses is reported, and nothing is kept', refused && !fs.existsSync(opFile), await statusText());
    check('...and the field is cleared once sent', (await sWc('document.getElementById("onepassword-token")?.value')) === '', '');

    await send(TOKEN);
    const picker = await waitFor(async () => (await sWc('document.querySelectorAll("#onepassword-vault option").length')) === 2);
    check('the right token lists the service account\'s two vaults to pick from', picker, await sWc('document.getElementById("onepassword")?.textContent'));
    await sWc(`(() => { const s = document.getElementById('onepassword-vault'); s.value = ${JSON.stringify(JOBS)}; document.getElementById('onepassword-use-vault').click(); return true; })()`);
    const connectedText = await waitFor(async () => { const t = await sWc('document.getElementById("onepassword-connected")?.textContent || ""'); return t.includes('Job sites') ? t : ''; });
    check('after picking a vault the card says Connected to it', Boolean(connectedText), await sWc('document.getElementById("onepassword")?.textContent'));

    const pageAll = await sWc('document.documentElement.outerHTML + [...document.querySelectorAll("input")].map((i) => i.value).join(" ")');
    const binRaw = fs.existsSync(opFile) ? fs.readFileSync(opFile, 'latin1') : '';
    const status = JSON.stringify(await app.evaluate(() => global.__onePassword.status()));
    check('the connection is kept in Lumen\'s file, encrypted (the token isn\'t in it in the clear)', binRaw.length > 0 && !binRaw.includes(TOKEN) && !binRaw.includes(TOKEN.slice(4, 30)), `${binRaw.length} bytes`);
    check('the token is not on the settings page, in settings.json or in the status any page gets', !pageAll.includes(TOKEN) && !settingsJson().includes(TOKEN) && !status.includes(TOKEN) && /"connected":true/.test(status), status);

    // ---- 1Password not answering: no sign-in, nothing sent
    writeOp({ fail: 'rate limit exceeded' });
    const prof = await rt('(r, a) => r.saveProfile(a)', { name: 'Co-op', fields: { firstName: 'Sam', lastName: 'Lee', email: 'sam@x.edu' }, accounts: 'auto' });
    const failAuto = await rt('(r, a) => r.saveAutomation(a)', { name: 'Apply (1Password down)', inputs: { kind: 'urls', urls: [`http://${host('A')}/apply/a?down=1`] }, profileId: prof.profile.id });
    const failStart = await rt('(r, id) => r.start(id)', failAuto.automation.id);
    const failRun = await settled(failStart.runId);
    const fItem = failRun?.items[0];
    check('1Password not answering: the item waits for the user, says 1Password, and no account is made', fItem?.status === 'needs-you' && /1Password|onepassword/i.test(fItem?.note || '') && !posts.length, JSON.stringify(fItem));
    await rt('(r, id) => r.runAct({ op: \'stop\', runId: id })', failStart.runId);
    writeOp({ fail: '' });

    // ---- a run: B from 1Password, A made and saved to 1Password
    const urls = ['A', 'B'].map((k) => `http://${host(k)}/apply/${k.toLowerCase()}`);
    const made = await rt('(r, a) => r.saveAutomation(a)', { name: 'Apply', inputs: { kind: 'urls', urls }, profileId: prof.profile.id });
    const started = await rt('(r, id) => r.start(id)', made.automation.id);
    const run = await settled(started.runId);
    const item = (k) => run?.items.find((i) => i.url.includes(host(k)));
    const summary = JSON.stringify(run?.items.map((i) => ({ url: i.url, status: i.status, need: i.need, note: i.note })));

    const bLogin = posts.find((p) => p.kind === 'login' && p.url === '/login');
    check('B: the login from the picked 1Password vault was filled and sent (not the other vault\'s)', bLogin?.data.email === 'sam@x.edu' && bLogin.data.password === B_PASSWORD, JSON.stringify(bLogin?.data?.password === DECOY ? 'the decoy' : bLogin?.data?.email));
    check('B: then the form waits at Ready to submit, and the note says 1Password', item('B')?.status === 'review' && /1Password|\.op\b/.test(item('B')?.note || ''), summary);

    const reg = posts.find((p) => p.kind === 'register' && p.url === '/register');
    const saved = opNow().items.filter((i) => i.url.includes(host('A')));
    check('A: the account was made with the profile\'s email and name', reg?.data.email === 'sam@x.edu' && reg.data.first_name === 'Sam' && reg.data.terms === 'on', JSON.stringify(reg?.data && { ...reg.data, password: '…', confirm: '…' }));
    check('A: its login was saved in the picked 1Password vault, tagged Lumen, with the password the site got', saved.length === 1 && saved[0].vault === JOBS && saved[0].tags === 'Lumen' && saved[0].username === 'sam@x.edu' && reg && saved[0].password === reg.data.password, JSON.stringify(saved.map((s) => ({ ...s, password: s.password === reg?.data.password }))));
    check('A: then the form waits at Ready to submit, and the note says 1Password', item('A')?.status === 'review' && /1Password|\.op\b/.test(item('A')?.note || ''), summary);
    const lumenVault = await app.evaluate((_e, sites2) => sites2.map((s) => global.__passwords.vault.forSite(s).length), [host('A'), host('B')]);
    check('nothing went into Lumen\'s own vault (1Password keeps the logins)', lumenVault.every((n) => n === 0), JSON.stringify(lumenVault));
    const offers = await app.evaluate((_e, runId) => {
      const ctx = global.__automations.rt().active().get(runId);
      return ctx ? [...ctx.tabs.values()].map((id) => global.__passwords.stateOf(global.__translate.tab(id))?.offer || null) : ['no run'];
    }, started.runId);
    check('...and neither run tab offers to save the login it used', offers.length === 2 && offers.every((o) => !o), JSON.stringify(offers));

    const calls = opCalls();
    const secrets = [B_PASSWORD, DECOY, reg?.data.password].filter(Boolean);
    check('`op` never got a password or the token in its arguments (the new login went on its standard input)', calls.length > 0 && calls.every((c) => !secrets.some((s) => c.args.join(' ').includes(s)) && !c.args.join(' ').includes(TOKEN)), JSON.stringify(calls.map((c) => c.args.slice(0, 3))));
    check('`op` ran with a minimal environment: the token, no desktop-app unlock, none of Lumen\'s own variables', calls.every((c) => c.bio === 'false' && c.env.includes('OP_SERVICE_ACCOUNT_TOKEN') && !c.env.some((k) => /^(CLAUDE_BROWSER|LUMEN_|ANTHROPIC|ELECTRON)/i.test(k))), JSON.stringify(calls[0]?.env));
    const everything = JSON.stringify(await rt('(r) => r.state()')) + fs.readFileSync(await app.evaluate(() => global.__automations.file), 'latin1') + settingsJson();
    check('no password or token is in the run\'s state, the automations file or settings.json', [...secrets, TOKEN].every((s) => !everything.includes(s)), '');
    await rt('(r, id) => r.runAct({ op: \'stop\', runId: id })', started.runId);

    // ---- Disconnect (armed)
    await sWc('document.getElementById("onepassword-disconnect").click()');
    await sleep(300);
    check('Disconnect asks once more and keeps the connection after one click', fs.existsSync(opFile) && /Click again/.test(await sWc('document.getElementById("onepassword-disconnect")?.textContent || ""')), '');
    await sWc('document.getElementById("onepassword-disconnect").click()');
    const off = await waitFor(async () => !fs.existsSync(opFile) && (await sWc('Boolean(document.getElementById("onepassword-token"))')) === true);
    check('...the second click removes it and the card asks for a token again', off, '');

    check('no page errors in Lumen\'s window', errors.length === 0, errors.join(' | '));
  } catch (err) {
    failures++;
    console.log(`FAIL  ${err.stack}`);
  } finally {
    clearTimeout(watchdog);
    try { await app.close(); } catch { /* gone */ }
    for (const s of Object.values(sites)) s.server.close();
    fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
    fs.rmSync(opDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
  }
  console.log(failures ? `\n${failures} 1Password check(s) failed.` : '\nAll 1Password checks passed.');
  process.exit(failures ? 1 : 0);
})();
