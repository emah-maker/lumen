// [password managers] Job-site sign-ins with each password manager Lumen connects (1Password, Bitwarden, Proton Pass, KeePassXC), end
// to end, against a stand-in CLI (a node script told which manager it plays; it keeps that manager's vault in a JSON file next to it
// and checks the secret it is given) and local fake job sites, two per manager:
//   Settings → Saved passwords → Password manager: pick the manager, fill its fields, Connect (a vault picked when there are several);
//   the card says Connected; no secret is on the page, in settings.json or (in the clear) in Lumen's file.
//   1Password: a token it refuses is reported and not kept; not answering makes the sign-in wait (no second account made).
//   Each manager, a run: site B's login is only in the manager: it is filled from there. Site A has no login anywhere: the account is
//   made with a strong generated password and saved in the manager (on the CLI's standard input, never in its arguments), not in
//   Lumen's own vault, and no save offer is left. The CLI runs with a minimal environment. No secret is in the run's state or file.
//   Bitwarden: a lost session shows Unlock on the card; the master password unlocks it. Disconnect (armed) removes the connection.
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
  const sid = `sid_${kind}_${crypto.randomBytes(4).toString('hex')}`; // (cookies ignore the port: each fake site its own name)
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

// The stand-in CLI: argv[2] says which manager it plays; its vault is <id>-state.json next to it: { secret, vaults, items: [{ id,
// vault, title, url, username, password, tags }], fail, session }. Each call is logged to <id>-log.jsonl (arguments, the
// environment's names, the first line of standard input's length only).
const FAKE = String.raw`
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const id = process.argv[2];
const args = process.argv.slice(3);
const file = path.join(__dirname, id + '-state.json');
const st = JSON.parse(fs.readFileSync(file, 'utf8'));
const save = () => fs.writeFileSync(file, JSON.stringify(st));
const env = process.env;
let input = '';
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => {
  fs.appendFileSync(path.join(__dirname, id + '-log.jsonl'), JSON.stringify({ args, env: Object.keys(env), envVals: { OP_BIOMETRIC_UNLOCK_ENABLED: env.OP_BIOMETRIC_UNLOCK_ENABLED, BITWARDENCLI_APPDATA_DIR: env.BITWARDENCLI_APPDATA_DIR, PROTON_PASS_SESSION_DIR: env.PROTON_PASS_SESSION_DIR } }) + '\n');
  const fail = (msg) => { process.stderr.write(msg + '\n'); process.exit(1); };
  const out = (v) => { process.stdout.write(typeof v === 'string' ? v : JSON.stringify(v)); process.exit(0); };
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const add = (it) => { it.id = it.id || crypto.randomBytes(13).toString('hex'); st.items.push(it); save(); return it; };
  if (st.fail) fail(st.fail);
  const [a, b] = args;
  if (id === 'onepassword') {
    if (env.OP_SERVICE_ACCOUNT_TOKEN !== st.secret) fail('[ERROR] 2026/12/11 12:00:00 invalid service account token');
    if (a === 'vault' && b === 'list') out(st.vaults);
    if (a === 'item' && b === 'list') out(st.items.filter((i) => i.vault === opt('--vault')).map((i) => ({ id: i.id, title: i.title, category: 'LOGIN', additional_information: i.username, urls: [{ primary: true, href: i.url }] })));
    if (a === 'item' && b === 'get') { const it = st.items.find((i) => i.id === args[2] && i.vault === opt('--vault')); if (!it) fail('no item'); out({ id: it.id, fields: [{ id: 'username', purpose: 'USERNAME', value: it.username }, { id: 'password', purpose: 'PASSWORD', value: it.password }] }); }
    if (a === 'item' && b === 'create') { const t = JSON.parse(input); const f = (p) => t.fields.find((x) => x.purpose === p).value; out({ id: add({ vault: opt('--vault'), title: opt('--title'), url: opt('--url'), tags: opt('--tags'), username: f('USERNAME'), password: f('PASSWORD') }).id }); }
  }
  if (id === 'bitwarden') {
    if (a === 'config') out('Saved setting config.');
    if (a === 'login') { if (env.BW_CLIENTID !== st.secret.clientId || env.BW_CLIENTSECRET !== st.secret.clientSecret) fail('client_id or client_secret is incorrect. Try again.'); st.loggedIn = true; save(); out('You are logged in!'); }
    if (!st.loggedIn) fail('You are not logged in.');
    if (a === 'unlock') { if (env[opt('--passwordenv')] !== st.secret.master) fail('Invalid master password.'); out(st.session); }
    if (env.BW_SESSION !== st.session) fail('Vault is locked.');
    if (a === 'sync') out('Syncing complete.');
    if (a === 'list') out(st.items.map((i) => ({ id: i.id, type: 1, organizationId: null, name: i.title, login: { username: i.username, password: i.password, uris: [{ uri: i.url }] } })));
    if (a === 'get') { const it = st.items.find((i) => i.id === args[2]); if (!it) fail('Not found.'); out({ id: it.id, type: 1, login: { username: it.username, password: it.password } }); }
    if (a === 'create') { const t = JSON.parse(Buffer.from(input, 'base64').toString('utf8')); out({ id: add({ id: crypto.randomUUID(), vault: 'personal', title: t.name, url: t.login.uris[0].uri, username: t.login.username, password: t.login.password }).id }); }
  }
  if (id === 'protonpass') {
    if (a === 'login') { if (env.PROTON_PASS_PERSONAL_ACCESS_TOKEN !== st.secret) fail('Error: Invalid or expired token'); st.loggedIn = true; save(); out(''); }
    if (!st.loggedIn) fail('Error: This operation requires an authenticated client');
    if (a === 'vault') out({ vaults: st.vaults.map((v) => ({ name: v.name, share_id: v.id })) });
    if (a === 'item' && b === 'list') out({ items: st.items.filter((i) => i.vault === opt('--share-id')).map((i) => ({ id: i.id, share_id: i.vault, title: i.title, item_type: 'login' })) });
    if (a === 'item' && b === 'view') { const it = st.items.find((i) => i.id === opt('--item-id')); if (!it) fail('not found'); out({ item: { id: it.id, share_id: it.vault, content: { title: it.title, content: { Login: { email: it.username, username: '', password: it.password, urls: [it.url] } } } } }); }
    if (a === 'item' && b === 'create') { const t = JSON.parse(input); add({ vault: opt('--share-id'), title: t.title, url: t.urls[0], username: t.email || t.username, password: t.password }); out('Item created'); }
  }
  if (id === 'keepassxc') {
    const lines = input.split('\n');
    if (lines[0] !== st.secret) fail('Error while reading the database: Invalid credentials were provided, please try again.');
    const at = args.indexOf(st.database);
    const rest = args.slice(at + 1);
    if (a === 'ls') out('Internet/\n');
    if (a === 'search') { const hits = st.items.filter((i) => i.url.includes(rest[0]) || i.title.includes(rest[0])); if (!hits.length) fail('No results for that search term.'); out(hits.map((i) => i.id).join('\n')); }
    if (a === 'show') { const it = st.items.find((i) => i.id === rest[0]); if (!it) fail('Could not find entry'); out(args.includes('Password') ? it.username + '\n' + it.password + '\n' : it.username + '\n' + it.url + '\n'); }
    if (a === 'mkdir') out('');
    if (a === 'add') { add({ id: rest[0], vault: 'database', title: rest[0], url: opt('--url'), username: opt('-u'), password: lines[1] }); out('Successfully added entry ' + rest[0]); }
  }
  fail('unknown command: ' + args.join(' '));
});
`;

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 600)}`}`); };
  const posts = [];
  const servers = [];
  const pair = async () => { const s = { A: site('register', posts), B: site('login', posts) }; for (const x of Object.values(s)) { await new Promise((r) => x.server.listen(0, '127.0.0.1', r)); servers.push(x.server); } return s; };
  const hostOf = (x) => `127.0.0.1:${x.server.address().port}`;

  const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-pm-fake-'));
  fs.writeFileSync(path.join(fakeDir, 'pm.js'), FAKE);
  const stateFile = (id) => path.join(fakeDir, `${id}-state.json`);
  const readState = (id) => JSON.parse(fs.readFileSync(stateFile(id), 'utf8'));
  const writeState = (id, patch) => fs.writeFileSync(stateFile(id), JSON.stringify({ ...(fs.existsSync(stateFile(id)) ? readState(id) : {}), ...patch }));
  const cliCalls = (id) => { try { return fs.readFileSync(path.join(fakeDir, `${id}-log.jsonl`), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-pm-'));
  fs.writeFileSync(path.join(profileDir, 'settings.json'), JSON.stringify({ jobAddon: true })); // [job add-on] the job features on (a new profile has them off)
  const missing = path.join(profileDir, 'no-such-cli');
  const app = await electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profileDir, LUMEN_TEST_BACKGROUND: '1', ANTHROPIC_API_KEY: '', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing, LUMEN_PM_SCRIPT: path.join(fakeDir, 'pm.js'), LUMEN_PM_NODE: process.execPath },
    colorScheme: null,
  });
  const watchdog = setTimeout(async () => { console.log('FAIL  watchdog: the test took longer than 7 minutes'); try { await app.close(); } catch { /* gone */ } process.exit(1); }, 420000);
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
    const pmFile = path.join(profileDir, 'password-manager.bin');
    const binRaw = () => (fs.existsSync(pmFile) ? fs.readFileSync(pmFile, 'latin1') : '');

    const on = await app.evaluate(() => global.__passwords.setEnabled(true));
    check('Save passwords turns on (OS encryption available)', on.enabled, JSON.stringify(on));
    const prof = await rt('(r, a) => r.saveProfile(a)', { name: 'Co-op', fields: { firstName: 'Sam', lastName: 'Lee', email: 'sam@x.edu' }, accounts: 'auto' });

    // ---- Settings → Saved passwords → Password manager
    const sid = await app.evaluate(() => global.__settings.open('passwords'));
    const sWc = (code) => app.evaluate(async (_e, [i, c]) => { try { return await global.__settings.contents(i).executeJavaScript(c, true); } catch (err) { return `ERROR ${err.message}`; } }, [sid, code]);
    const statusText = () => sWc('document.getElementById("pm-status")?.textContent || ""');
    const cardText = () => sWc('document.getElementById("pm")?.textContent || ""');
    const hasEl = (id) => sWc(`Boolean(document.getElementById(${JSON.stringify(id)}))`);
    const pick = async (id) => { await waitFor(async () => (await hasEl('pm-provider')) === true); await sWc(`(() => { const s = document.getElementById('pm-provider'); s.value = ${JSON.stringify(id)}; s.dispatchEvent(new Event('change')); return true; })()`); };
    const fill = (fields) => sWc(`(() => { const f = ${JSON.stringify(fields)}; for (const [k, v] of Object.entries(f)) document.getElementById('pm-field-' + k).value = v; document.getElementById('pm-connect').click(); return true; })()`);
    const connectedText = (name) => waitFor(async () => { const t = await sWc('document.getElementById("pm-connected")?.textContent || ""'); return t.includes(name) ? t : ''; });
    const disconnect = async () => { await sWc('document.getElementById("pm-disconnect").click()'); await sleep(250); await sWc('document.getElementById("pm-disconnect").click()'); return waitFor(async () => !fs.existsSync(pmFile) && (await hasEl('pm-provider')) === true); };

    check('the card offers the four managers, and says iCloud Keychain can\'t be connected', await waitFor(async () => (await sWc('[...document.querySelectorAll("#pm-provider option")].map((o) => o.value).join(",")')) === ',onepassword,bitwarden,protonpass,keepassxc') && /iCloud Keychain can.t be connected/.test(await cardText()), await cardText());

    // One run on a fresh pair of sites with the manager connected: B from the manager, A made and saved in it.
    async function runWith(id, name, siteVault, extraSecrets = []) {
      const sites = await pair();
      const B_PASSWORD = `${name.replace(/\W/g, '')}-B-${crypto.randomBytes(4).toString('hex')}!`;
      sites.B.accounts.set('sam@x.edu', B_PASSWORD);
      const st = readState(id);
      writeState(id, { items: [...st.items, { id: id === 'keepassxc' ? '/Internet/B site' : crypto.randomBytes(13).toString('hex'), vault: siteVault, title: 'B site', url: `http://${hostOf(sites.B)}/login`, username: 'sam@x.edu', password: B_PASSWORD }] });
      const before = posts.length;
      const urls = [`http://${hostOf(sites.A)}/apply/a`, `http://${hostOf(sites.B)}/apply/b`];
      const made = await rt('(r, a) => r.saveAutomation(a)', { name: `Apply ${name}`, inputs: { kind: 'urls', urls }, profileId: prof.profile.id });
      const started = await rt('(r, id) => r.start(id)', made.automation.id);
      const run = await settled(started.runId);
      const mine = posts.slice(before);
      const item = (x) => run?.items.find((i) => i.url.includes(hostOf(x)));
      const summary = JSON.stringify(run?.items.map((i) => ({ status: i.status, note: i.note })));
      const bLogin = mine.find((p) => p.kind === 'login' && p.url === '/login');
      check(`${name}: B's login from ${name} was filled and sent`, bLogin?.data.email === 'sam@x.edu' && bLogin.data.password === B_PASSWORD, JSON.stringify(bLogin?.data?.email));
      check(`${name}: B waits at Ready to submit, the note names ${name}`, item(sites.B)?.status === 'review' && (item(sites.B)?.note || '').includes(name), summary);
      const reg = mine.find((p) => p.kind === 'register' && p.url === '/register');
      const saved = readState(id).items.filter((i) => String(i.url).includes(hostOf(sites.A)));
      const pw = reg?.data.password || '';
      check(`${name}: A's account was made with a strong generated password (12 to 24, mixed) and saved in ${name}, in the right vault`, reg?.data.email === 'sam@x.edu' && pw.length >= 12 && pw.length <= 24 && /[a-z]/.test(pw) && /[A-Z]/.test(pw) && /[0-9]/.test(pw) && saved.length === 1 && saved[0].password === pw && saved[0].username === 'sam@x.edu' && saved[0].vault === siteVault, JSON.stringify(saved.map((x) => ({ ...x, password: x.password === pw }))));
      check(`${name}: A waits at Ready to submit, the note names ${name}`, item(sites.A)?.status === 'review' && (item(sites.A)?.note || '').includes(name), summary);
      const lumen = await app.evaluate((_e, s) => s.map((x) => global.__passwords.vault.forSite(x).length), [hostOf(sites.A), hostOf(sites.B)]);
      const offers = await app.evaluate((_e, runId) => { const ctx = global.__automations.rt().active().get(runId); return ctx ? [...ctx.tabs.values()].map((tid) => global.__passwords.stateOf(global.__translate.tab(tid))?.offer || null) : ['no run']; }, started.runId);
      check(`${name}: nothing went into Lumen's own vault, and no run tab offers to save`, lumen.every((n) => n === 0) && offers.length === 2 && offers.every((o) => !o), JSON.stringify({ lumen, offers }));
      const secrets = [B_PASSWORD, pw, ...extraSecrets].filter(Boolean);
      const calls = cliCalls(id);
      check(`${name}: the CLI never got a password or secret in its arguments, and ran with a minimal environment`, calls.length > 0 && calls.every((c) => !secrets.some((x) => c.args.join(' ').includes(x)) && !c.env.some((k) => /^(CLAUDE_BROWSER|LUMEN_|ANTHROPIC|ELECTRON)/i.test(k))), JSON.stringify(calls.map((c) => c.args.slice(0, 2))));
      const everything = JSON.stringify(await rt('(r) => r.state()')) + fs.readFileSync(await app.evaluate(() => global.__automations.file), 'latin1') + settingsJson() + binRaw();
      check(`${name}: no password or secret in the run's state, the automations file, settings.json or (in the clear) Lumen's file`, secrets.every((x) => !everything.includes(x)), '');
      await rt('(r, id) => r.runAct({ op: \'stop\', runId: id })', started.runId);
      return { sites, calls };
    }

    // ================= 1Password
    const TOKEN = `ops_${crypto.randomBytes(48).toString('base64url')}`;
    writeState('onepassword', { secret: TOKEN, vaults: [{ id: 'vshared000000000000000000b', name: 'Shared' }, { id: 'vjobs0000000000000000000a', name: 'Job sites' }], items: [] });
    await pick('onepassword');
    check('1Password: its card asks for a service account token', await waitFor(async () => (await hasEl('pm-field-token')) === true), await cardText());
    await fill({ token: `ops_${crypto.randomBytes(30).toString('base64url')}` });
    check('1Password: a token it refuses is reported, and nothing is kept', await waitFor(async () => /didn.t accept that/.test(await statusText())) && !fs.existsSync(pmFile), await statusText());
    check('...and the field is cleared once sent', (await sWc('document.getElementById("pm-field-token")?.value')) === '', '');
    await fill({ token: TOKEN });
    check('1Password: the right token lists two vaults to pick from', await waitFor(async () => (await sWc('document.querySelectorAll("#pm-vault option").length')) === 2), await cardText());
    await sWc('(() => { const s = document.getElementById("pm-vault"); s.value = "vjobs0000000000000000000a"; document.getElementById("pm-use-vault").click(); return true; })()');
    check('1Password: after picking a vault the card says Connected to it', Boolean(await connectedText('Job sites')), await cardText());
    const pageAll = await sWc('document.documentElement.outerHTML + [...document.querySelectorAll("input")].map((i) => i.value).join(" ")');
    const status = JSON.stringify(await app.evaluate(() => global.__passwordManager.status()));
    check('1Password: the token is not on the page, in settings.json, in the status or (in the clear) in Lumen\'s file', binRaw().length > 0 && ![pageAll, settingsJson(), status, binRaw()].some((x) => x.includes(TOKEN) || x.includes(TOKEN.slice(4, 30))) && /"connected":true/.test(status), status);

    writeState('onepassword', { fail: 'rate limit exceeded' });
    const down = await pair();
    const failAuto = await rt('(r, a) => r.saveAutomation(a)', { name: 'Apply (down)', inputs: { kind: 'urls', urls: [`http://${hostOf(down.A)}/apply/a`] }, profileId: prof.profile.id });
    const before = posts.length;
    const failStart = await rt('(r, id) => r.start(id)', failAuto.automation.id);
    const fItem = (await settled(failStart.runId))?.items[0];
    check('1Password not answering: the item waits for the user, names 1Password, and no account is made', fItem?.status === 'needs-you' && /1Password/.test(fItem?.note || '') && posts.length === before, JSON.stringify(fItem));
    await rt('(r, id) => r.runAct({ op: \'stop\', runId: id })', failStart.runId);
    writeState('onepassword', { fail: '' });
    const one = await runWith('onepassword', '1Password', 'vjobs0000000000000000000a', [TOKEN]);
    check('1Password: the new login is tagged Lumen, titled with the site', readState('onepassword').items.some((i) => i.tags === 'Lumen' && i.title === hostOf(one.sites.A)), '');
    check('1Password: desktop-app unlock off on every call', one.calls.every((c) => c.envVals.OP_BIOMETRIC_UNLOCK_ENABLED === 'false'), '');
    check('1Password: Disconnect asks once more, then removes the connection', await disconnect(), '');

    // ================= Bitwarden
    const BW = { clientId: `user.${crypto.randomUUID()}`, clientSecret: crypto.randomBytes(15).toString('hex'), master: `master ${crypto.randomBytes(6).toString('hex')}` };
    writeState('bitwarden', { secret: BW, session: crypto.randomBytes(32).toString('base64'), vaults: [], items: [] });
    await pick('bitwarden');
    check('Bitwarden: its card asks for the API key, the master password and the server', await waitFor(async () => (await sWc('["clientId","clientSecret","master","server"].every((f) => document.getElementById("pm-field-" + f))')) === true), await cardText());
    await fill({ clientId: BW.clientId, clientSecret: BW.clientSecret, master: BW.master, server: '' });
    check('Bitwarden: connected to "My vault"', Boolean(await connectedText('My vault')), await cardText());
    check('Bitwarden: the master password is not kept anywhere, and its data folder is Lumen\'s own', !binRaw().includes(BW.master) && cliCalls('bitwarden').every((c) => c.envVals.BITWARDENCLI_APPDATA_DIR === path.join(profileDir, 'password-manager', 'bitwarden')), '');
    const firstSession = readState('bitwarden').session;
    writeState('bitwarden', { session: crypto.randomBytes(32).toString('base64') }); // a lock on another device: the old session key is no good
    const lockedSites = await pair();
    const lockAuto = await rt('(r, a) => r.saveAutomation(a)', { name: 'Apply (locked)', inputs: { kind: 'urls', urls: [`http://${hostOf(lockedSites.B)}/apply/b`] }, profileId: prof.profile.id });
    const lockStart = await rt('(r, id) => r.start(id)', lockAuto.automation.id);
    const lItem = (await settled(lockStart.runId))?.items[0];
    check('Bitwarden locked: the sign-in waits and says to unlock it', lItem?.status === 'needs-you' && /Bitwarden is locked/.test(lItem?.note || ''), JSON.stringify(lItem));
    await rt('(r, id) => r.runAct({ op: \'stop\', runId: id })', lockStart.runId);
    await sWc('location.reload()');
    await waitFor(async () => (await hasEl('pm-unlock')) === true);
    await sWc(`(() => { document.getElementById('pm-master').value = ${JSON.stringify(BW.master)}; document.getElementById('pm-unlock').click(); return true; })()`);
    check('Bitwarden: the card shows Unlock; the master password unlocks it', Boolean(await connectedText('Bitwarden')) && !(await app.evaluate(() => global.__passwordManager.status().locked)), await cardText());
    await runWith('bitwarden', 'Bitwarden', 'personal', [BW.master, BW.clientSecret, firstSession, readState('bitwarden').session]);
    check('Bitwarden: Disconnect removes the connection and its data folder', (await disconnect()) && !fs.existsSync(path.join(profileDir, 'password-manager', 'bitwarden')), '');

    // ================= Proton Pass
    const PAT = `pst_${crypto.randomBytes(20).toString('hex')}::${crypto.randomBytes(16).toString('base64url')}`;
    writeState('protonpass', { secret: PAT, vaults: [{ id: 'SHAREjobs000==', name: 'Job sites' }], items: [] });
    await pick('protonpass');
    await waitFor(async () => (await hasEl('pm-field-token')) === true);
    await fill({ token: PAT });
    check('Proton Pass: connected to its one vault', Boolean(await connectedText('Job sites')), await cardText());
    const pp = await runWith('protonpass', 'Proton Pass', 'SHAREjobs000==', [PAT]);
    check('Proton Pass: its session lives in Lumen\'s own folder', pp.calls.every((c) => c.envVals.PROTON_PASS_SESSION_DIR === path.join(profileDir, 'password-manager', 'protonpass')), '');
    check('Proton Pass: Disconnect removes the connection', await disconnect(), '');

    // ================= KeePassXC
    const kdbx = path.join(fakeDir, 'Job sites.kdbx');
    fs.writeFileSync(kdbx, 'KDBX');
    const DBPW = `db ${crypto.randomBytes(6).toString('hex')}`;
    writeState('keepassxc', { secret: DBPW, database: kdbx, vaults: [], items: [] });
    await pick('keepassxc');
    await waitFor(async () => (await hasEl('pm-pick-database')) === true);
    await app.evaluate((_e, f) => { global.__pmPickFile = (kind) => (kind === 'database' ? f : null); }, kdbx);
    await sWc('document.getElementById("pm-pick-database").click()');
    check('KeePassXC: Choose… fills in the database file', await waitFor(async () => (await sWc('document.getElementById("pm-field-database").value')) === kdbx), '');
    await sWc(`(() => { document.getElementById('pm-field-password').value = ${JSON.stringify(DBPW)}; document.getElementById('pm-connect').click(); return true; })()`);
    check('KeePassXC: connected to the database', Boolean(await connectedText('Job sites.kdbx')), await cardText());
    await runWith('keepassxc', 'KeePassXC', 'database', [DBPW]);
    check('KeePassXC: the new entry is in its Lumen group', readState('keepassxc').items.some((i) => /^\/Lumen\//.test(i.id)), JSON.stringify(readState('keepassxc').items.map((i) => i.id)));
    check('KeePassXC: Disconnect removes the connection', await disconnect(), '');

    check('no page errors in Lumen\'s window', errors.length === 0, errors.join(' | '));
  } catch (err) {
    failures++;
    console.log(`FAIL  ${err.stack}`);
  } finally {
    clearTimeout(watchdog);
    try { await app.close(); } catch { /* gone */ }
    for (const s of servers) s.close();
    fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
    fs.rmSync(fakeDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
  }
  console.log(failures ? `\n${failures} password manager check(s) failed.` : '\nAll password manager checks passed.');
  process.exit(failures ? 1 : 0);
})();
