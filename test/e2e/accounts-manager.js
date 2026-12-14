// [AI sign-in] Job-site accounts through a chat's sign_in when 1Password doesn't cooperate, end to end (hidden windows, a throwaway profile,
// a stand-in for 1Password's CLI). The live case (0.5.146, Codex, a job project's main chat, NASCAR's and Boston Dynamics' Create Account
// tabs): "Lumen detected the 1Password menu, but it didn't expose a password-generation option I could use" and "I couldn't access the
// saved internship password through 1Password. The Boston Dynamics account is still pending".
//   - Save passwords stays OFF and 1Password is connected (Settings → Saved passwords → Password manager): sign_in is offered anyway.
//   - op refuses every save (a read-only service account): both accounts are still made, each password saved in Lumen's own vault.
//   - The second one uses the user's "Internship" item (password_item): its password is the account's, read by Lumen only.
//   - No password in sign_in's answer, and the CLI only ever gets the password on its standard input.
require('../helpers/_tmp-cleanup'); // removes the temp folders this suite makes when it exits, pass or fail
const { _electron: electron } = require('playwright-core');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 15000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(150); } return v; };
const html = (title, body) => `<!doctype html><meta charset="utf-8"><title>${title}</title><body>${body}</body>`;
const form = (body) => Object.fromEntries(new URLSearchParams(body));

// A careers site's Create Account page; what it got is logged.
function site(name, log) {
  const server = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    const send = (body) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(body); };
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (url === '/register' && req.method === 'POST') { log.push({ name, data: form(body) }); return send(html('Welcome', '<h1>Your account is ready</h1>')); }
      return send(html(`Create Account - ${name}`, `<h1>Create Account</h1><form method="post" action="/register">
<label>Email Address <input type="email" name="email" autocomplete="email" required></label>
<label>Password <input type="password" name="password" autocomplete="new-password" minlength="8" required></label>
<label>Verify New Password <input type="password" name="verify" autocomplete="new-password" required></label>
<label><input type="checkbox" name="terms" required> Yes, I have read and consent to the terms and conditions</label>
<button type="submit">Create Account</button></form>`));
    });
  });
  return server;
}

// The stand-in for 1Password's CLI: its vault in a JSON file next to it; every call logged (arguments, and only whether it got input).
const FAKE = String.raw`
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(3);
const st = JSON.parse(fs.readFileSync(path.join(__dirname, 'op-state.json'), 'utf8'));
let input = '';
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => {
  fs.appendFileSync(path.join(__dirname, 'op-log.jsonl'), JSON.stringify({ args, input: input.length > 0 }) + '\n');
  const fail = (msg) => { process.stderr.write(msg + '\n'); process.exit(1); };
  const out = (v) => { process.stdout.write(JSON.stringify(v)); process.exit(0); };
  const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  if (process.env.OP_SERVICE_ACCOUNT_TOKEN !== st.secret) fail('[ERROR] invalid service account token');
  const [a, b] = args;
  if (a === 'vault' && b === 'list') out(st.vaults);
  if (a === 'item' && b === 'list') out(st.items.filter((i) => i.vault === opt('--vault')).map((i) => ({ id: i.id, title: i.title, category: 'LOGIN', additional_information: i.username, urls: i.url ? [{ primary: true, href: i.url }] : [] })));
  if (a === 'item' && b === 'get') { const it = st.items.find((i) => (i.id === args[2] || i.title === args[2]) && i.vault === opt('--vault')); if (!it) fail('[ERROR] "' + args[2] + '" isn\'t an item in the vault'); out({ id: it.id, fields: [{ id: 'username', purpose: 'USERNAME', value: it.username }, { id: 'password', purpose: 'PASSWORD', value: it.password }] }); }
  if (a === 'item' && b === 'create') fail('[ERROR] You do not have permission to perform this action: the service account has read-only access to this vault');
  fail('unknown command: ' + args.join(' '));
});
`;

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 600)}`}`); };
  const posts = [];
  const servers = { NASCAR: site('NASCAR', posts), BD: site('Boston Dynamics', posts) };
  for (const s of Object.values(servers)) await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const host = (k) => `127.0.0.1:${servers[k].address().port}`;

  const INTERN = 'Intern-Shared-pw-4242!';
  const TOKEN = `ops_${'x'.repeat(40)}`;
  const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-op-fake-'));
  fs.writeFileSync(path.join(fakeDir, 'pm.js'), FAKE);
  fs.writeFileSync(path.join(fakeDir, 'op-state.json'), JSON.stringify({ secret: TOKEN, vaults: [{ id: 'v1', name: 'Jobs' }], items: [{ id: 'aaaaaaaaaaaaaaaaaaaaaaaaaa', vault: 'v1', title: 'Internship', url: '', username: 'sam@x.edu', password: INTERN }] }));
  const opLog = () => { try { return fs.readFileSync(path.join(fakeDir, 'op-log.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-accounts-manager-'));
  fs.writeFileSync(path.join(profileDir, 'settings.json'), JSON.stringify({ jobAddon: true })); // (Save passwords stays off: a new profile has it off)
  const missing = path.join(profileDir, 'no-such-cli');
  const app = await electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profileDir, LUMEN_TEST_BACKGROUND: '1', ANTHROPIC_API_KEY: '', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing, LUMEN_PM_SCRIPT: path.join(fakeDir, 'pm.js'), LUMEN_PM_NODE: process.execPath },
    colorScheme: null,
  });
  const watchdog = setTimeout(async () => { console.log('FAIL  watchdog: the test took longer than 4 minutes'); try { await app.close(); } catch { /* gone */ } process.exit(1); }, 240000);
  watchdog.unref();
  try {
    const ui = await app.firstWindow();
    const errors = [];
    ui.on('pageerror', (e) => errors.push(e.message));
    await ui.waitForSelector('.tab');

    const offeredBefore = await app.evaluate(() => global.__agent.signInOffered({ settings: {} }));
    check('Save passwords off, no manager: sign_in is not offered', offeredBefore === false, String(offeredBefore));

    // Settings → Saved passwords → Password manager: 1Password, its token, Connect.
    const sid = await app.evaluate(() => global.__settings.open('passwords'));
    const sWc = (code) => app.evaluate(async (_e, [i, c]) => { try { return await global.__settings.contents(i).executeJavaScript(c, true); } catch (err) { return `ERROR ${err.message}`; } }, [sid, code]);
    await waitFor(async () => (await sWc('Boolean(document.getElementById("pm-provider"))')) === true);
    await sWc('(() => { const s = document.getElementById("pm-provider"); s.value = "onepassword"; s.dispatchEvent(new Event("change")); return true; })()');
    await waitFor(async () => (await sWc('Boolean(document.getElementById("pm-field-token"))')) === true);
    await sWc(`(() => { document.getElementById('pm-field-token').value = ${JSON.stringify(TOKEN)}; document.getElementById('pm-connect').click(); return true; })()`);
    const connected = await waitFor(async () => { const t = await sWc('document.getElementById("pm-connected")?.textContent || ""'); return t.includes('1Password') ? t : ''; }, 20000);
    check('1Password connects with Save passwords off', Boolean(connected), await sWc('document.getElementById("pm")?.textContent || ""'));
    const savedOff = JSON.parse(fs.readFileSync(path.join(profileDir, 'settings.json'), 'utf8')).savePasswords !== true;
    const offered = await app.evaluate(() => global.__agent.signInOffered({ settings: {} }));
    check('…and sign_in is offered to the chat (it wasn\'t: Codex drove the 1Password extension instead)', offered === true && savedOff, JSON.stringify({ offered, savedOff }));

    const signIn = (u, input) => app.evaluate(async (_e, [url, inp]) => {
      const t = global.__agent.browser.openTab(url);
      await new Promise((r) => { t.webContents.once('did-stop-loading', r); setTimeout(r, 8000); });
      const r = await global.__agent.browser.signIn(t.webContents, { settings: {} }, inp);
      if (!r?.ok) return r;
      const page = await t.webContents.executeJavaScript('({ title: document.title, fields: [...document.querySelectorAll("input")].map((i) => ({ n: i.name, filled: Boolean(i.value) || i.checked, ok: i.validity.valid, msg: i.validationMessage })) })').catch((e) => String(e));
      return { ...r, page };
    }, [u, input]);
    const vaultFor = (k) => app.evaluate((_e, s) => global.__passwords.vault.forSite(s).map((l) => ({ username: l.username, password: global.__passwords.vault.get(l.id).password })), host(k));

    // NASCAR: op refuses the save; the account is made, its new password kept in Lumen.
    const nAnswer = await signIn(`http://${host('NASCAR')}/register`, { email: 'sam@x.edu' });
    const nPost = await waitFor(() => posts.find((p) => p.name === 'NASCAR'));
    const nVault = await vaultFor('NASCAR');
    check('NASCAR: the account is made although 1Password refuses the save', nAnswer?.ok === true && nAnswer.did === 'account-made' && nPost?.data.email === 'sam@x.edu' && nPost.data.password && nPost.data.password === nPost.data.verify && nPost.data.terms === 'on', JSON.stringify({ nAnswer, post: nPost && { ...nPost.data, password: '…', verify: '…' } }));
    check('NASCAR: its password is kept in Lumen\'s own vault (fell back), and op was asked first', nAnswer?.savedIn === 'lumen' && nAnswer.fellBack === true && nVault.length === 1 && nVault[0].password === nPost?.data.password && opLog().some((c) => c.args[0] === 'item' && c.args[1] === 'create' && c.input === true), JSON.stringify({ savedIn: nAnswer?.savedIn, vault: nVault.length }));

    // Boston Dynamics: the user's "Internship" item; op still refuses the save.
    const bAnswer = await signIn(`http://${host('BD')}/register`, { email: 'sam@x.edu', passwordItem: 'Internship' });
    const bPost = await waitFor(() => posts.find((p) => p.name === 'Boston Dynamics'));
    const bVault = await vaultFor('BD');
    check('Boston Dynamics: the account is made with the Internship item\'s password', bAnswer?.ok === true && bAnswer.item?.ok === true && bPost?.data.password === INTERN && bPost.data.verify === INTERN, JSON.stringify({ bAnswer, got: Boolean(bPost) }));
    check('Boston Dynamics: that password is kept for the site in Lumen (op refused the save)', bAnswer?.savedIn === 'lumen' && bVault.length === 1 && bVault[0].password === INTERN, JSON.stringify({ savedIn: bAnswer?.savedIn, vault: bVault.length }));
    check('the item was looked up by its title, never with the password in an argument', opLog().some((c) => c.args[0] === 'item' && c.args[1] === 'get' && c.args[2] === 'Internship') && !opLog().some((c) => c.args.some((x) => String(x).includes(INTERN) || String(x).includes(nPost?.data.password || '\u0000'))), JSON.stringify(opLog().map((c) => c.args.slice(0, 3))));
    check('no password in either answer', ![nPost?.data.password, INTERN].some((p) => p && JSON.stringify([nAnswer, bAnswer]).includes(p)), '');

    check('no page errors in Lumen\'s window', errors.length === 0, errors.join(' | '));
  } catch (err) {
    failures++;
    console.log(`FAIL  ${err.stack}`);
  } finally {
    clearTimeout(watchdog);
    try { await app.close(); } catch { /* gone */ }
    for (const s of Object.values(servers)) s.close();
    fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
    fs.rmSync(fakeDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
  }
  console.log(failures ? `\n${failures} accounts-manager check(s) failed.` : '\nAll accounts-manager checks passed.');
  process.exit(failures ? 1 : 0);
})();
