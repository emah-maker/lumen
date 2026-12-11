// [1password] Saved passwords → 1Password (features/onepassword.js) and the job-site sign-in that uses it (passwords.js signInFor).
// A stand-in `op` (exec) answers as 1Password's CLI does and records every call: what it was asked, with which environment, what came
// on its standard input. Checks:
//   - the token: refused unless it looks like one; kept encrypted (not in the file as text); never in a status, an argument or an
//     error; given to `op` in OP_SERVICE_ACCOUNT_TOKEN with nothing of the user's 1Password setup (no OP_SESSION, no app unlock);
//   - the vault: picked alone when the service account sees one, asked for when it sees several; Disconnect forgets it all;
//   - logins: matched to the page's site like Saved passwords (www., the port); a password only through `op item get`, and a new
//     one only on `op item create`'s standard input, never in its arguments; the list asked at most once a minute;
//   - errors: a bad token, a missing CLI, a rate limit and a timeout each say which, without the token;
//   - install: only on install(), only while `op` is missing, never on status or connect;
//   - signInFor: a 1Password login signs in (its source said); a new account is saved in 1Password BEFORE the form goes, not here;
//     1Password not answering stops the sign-in (no account made); a save it refuses falls back to Saved passwords, said so.
const fs = require('fs');
const os = require('os');
const path = require('path');
const OP = require('../../src/features/onepassword');
const P = require('../../src/features/passwords');
const PG = require('../../src/features/password-page');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };
const J = JSON.stringify;
const TOKEN = `ops_${'eyJzaWduSW5BZGRyZXNzIjoibXkuMXBhc3N3b3JkLmNvbSJ9'.repeat(4)}`;

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-onepassword-'));
  const MARK = Buffer.from('ENC1');
  let available = true;
  const cipher = { available: () => available, encrypt: (text) => Buffer.concat([MARK, Buffer.from(Buffer.from(text, 'utf8').map((b) => b ^ 0x5a))]), decrypt: (buf) => Buffer.from(buf.subarray(MARK.length).map((b) => b ^ 0x5a)).toString('utf8') };

  // ---- a stand-in op: vaults, Login items, and what it is asked
  const world = {
    vaults: [{ id: 'vlt0000000001', name: 'Job sites' }],
    items: [
      { id: 'itm0000000001', urls: [{ href: 'https://www.jobs.acme.com/login', primary: true }], additional_information: 'sam@x.edu', fields: [{ id: 'username', purpose: 'USERNAME', value: 'sam@x.edu' }, { id: 'password', purpose: 'PASSWORD', value: 'Acme-1P-pw!' }] },
      { id: 'itm0000000002', urls: [{ href: 'careers.other.com' }], additional_information: 'sam@x.edu', fields: [{ id: 'password', purpose: 'PASSWORD', value: 'Other-pw' }] },
      { id: 'itm0000000003', urls: [{ href: 'http://127.0.0.1:4444/apply' }], additional_information: 'sam@x.edu', fields: [{ id: 'password', purpose: 'PASSWORD', value: 'Local-pw' }] },
    ],
    fail: null, // { stderr } for the next call
    calls: [],
  };
  let installed = true;
  const exec = async (bin, args, { env, input = '' } = {}) => {
    world.calls.push({ bin, args, env, input });
    if (bin.file === 'winget.exe') { installed = true; return { code: 0, stdout: 'Successfully installed', stderr: '' }; }
    if (world.fail) { const f = world.fail; world.fail = null; return { code: 1, stdout: '', stderr: f.stderr, timedOut: f.timedOut }; }
    if (env.OP_SERVICE_ACCOUNT_TOKEN !== TOKEN) return { code: 1, stdout: '', stderr: '[ERROR] 2026/12/11 10:00:00 invalid service account token' };
    const [a, b] = args;
    if (a === 'vault' && b === 'list') return { code: 0, stdout: J(world.vaults) };
    if (a === 'item' && b === 'list') return { code: 0, stdout: J(world.items.map(({ fields, ...rest }) => ({ ...rest, category: 'LOGIN' }))) };
    if (a === 'item' && b === 'get') { const it = world.items.find((i) => i.id === args[2]); return it ? { code: 0, stdout: J(it) } : { code: 1, stderr: 'isn\'t an item' }; }
    if (a === 'item' && b === 'create') {
      const tpl = JSON.parse(input);
      const id = `itm${String(world.items.length + 1).padStart(10, '0')}`;
      world.items.push({ id, urls: [{ href: args[args.indexOf('--url') + 1] }], additional_information: tpl.fields.find((f) => f.purpose === 'USERNAME').value, fields: tpl.fields, title: args[args.indexOf('--title') + 1] });
      return { code: 0, stdout: J({ id }) };
    }
    return { code: 1, stderr: 'unknown command' };
  };
  let t = 0;
  const file = path.join(dir, OP.FILE_NAME);
  const op = OP.createOnePassword({ file, cipher, bin: () => (installed ? { file: 'op.exe', pre: [] } : null), installer: () => ({ file: 'winget.exe', args: ['install'] }), exec, now: () => t });

  // ---- the token and the vault
  let s = op.status();
  check('status: not connected at first, the CLI found', s.connected === false && s.cli === true && s.vault === null, J(s));
  s = await op.connect('not-a-token');
  check('connect: something that isn\'t a token is refused before op runs', s.error?.code === 'bad-token' && world.calls.length === 0, J(s));
  s = await op.connect(`  ${TOKEN}\n`);
  check('connect: a token is checked with `op vault list`; one vault is picked by itself', s.connected && s.vault?.name === 'Job sites' && world.calls[0].args.join(' ') === 'vault list --format json', J(s));
  const raw = fs.readFileSync(file);
  check('the token is kept encrypted (not in the file as text)', !raw.toString('latin1').includes(TOKEN.slice(4, 40)) && raw.subarray(0, 4).equals(MARK));
  check('no status carries the token', !J(op.status()).includes(TOKEN.slice(4, 30)) && !J(s).includes(TOKEN.slice(4, 30)));
  const env = world.calls[0].env;
  check('op gets the token in OP_SERVICE_ACCOUNT_TOKEN, desktop-app unlock off, none of the user\'s OP_ settings', env.OP_SERVICE_ACCOUNT_TOKEN === TOKEN && env.OP_BIOMETRIC_UNLOCK_ENABLED === 'false' && !('OP_SESSION' in env) && !('OP_ACCOUNT' in env), J(Object.keys(env)));
  check('the token is never an argument', world.calls.every((c) => !c.args.join(' ').includes('ops_')));
  check('opEnv drops the rest of the environment', J(Object.keys(OP.opEnv(TOKEN, { PATH: '/bin', OP_SESSION_x: 'y', OP_ACCOUNT: 'me', SECRET: 'z', HOME: '/h' }, 'linux')).sort()) === J(['HOME', 'OP_BIOMETRIC_UNLOCK_ENABLED', 'OP_FORMAT', 'OP_SERVICE_ACCOUNT_TOKEN', 'PATH']));
  const op2 = OP.createOnePassword({ file, cipher, bin: () => ({ file: 'op.exe', pre: [] }), exec, now: () => t });
  check('after a restart: still connected, from the encrypted file', op2.connected() && op2.status().vault?.id === 'vlt0000000001');

  world.vaults.push({ id: 'vlt0000000002', name: 'Shared' });
  s = await op.connect(TOKEN);
  check('a service account that sees several vaults: the user picks one', !s.connected && s.vaults.length === 2, J(s));
  s = op.chooseVault('vlt0000000009');
  check('a vault it can\'t see is refused', s.error?.code === 'no-vault' && !s.connected);
  s = op.chooseVault('vlt0000000001');
  check('the picked vault is kept', s.connected && s.vault.name === 'Job sites', J(s));
  world.vaults.pop();

  // ---- logins
  world.calls.length = 0;
  let got = await op.forSite('jobs.acme.com');
  check('forSite: an item\'s address matches its site (www. dropped), with the username only', J(got) === J([{ id: 'itm0000000001', username: 'sam@x.edu' }]), J(got));
  check('forSite: an address with no scheme, and a local one with its port', (await op.forSite('careers.other.com')).length === 1 && (await op.forSite('127.0.0.1:4444')).length === 1 && (await op.forSite('jobs.other.com')).length === 0);
  check('forSite: the vault\'s list is asked once a minute at most', world.calls.filter((c) => c.args[1] === 'list').length === 1, world.calls.length);
  t += 61000;
  await op.forSite('jobs.acme.com');
  check('…and again after it', world.calls.filter((c) => c.args[1] === 'list').length === 2);
  const item = await op.get('itm0000000001');
  check('get: the password through `op item get --reveal`, in the picked vault', item.password === 'Acme-1P-pw!' && item.username === 'sam@x.edu' && world.calls.at(-1).args.join(' ') === 'item get itm0000000001 --vault vlt0000000001 --reveal --format json', J(world.calls.at(-1).args));
  const NEWPW = 'N3w-Pa55word-xyz!';
  const made = await op.save({ site: 'new.acme.com', url: 'https://new.acme.com/register?ref=lumen', username: 'sam@x.edu', password: NEWPW });
  const create = world.calls.at(-1);
  check('save: `op item create` in the vault, titled with the site, its address, tagged Lumen', made.id && create.args.slice(0, 2).join(' ') === 'item create' && create.args.includes('vlt0000000001') && create.args[create.args.indexOf('--title') + 1] === 'new.acme.com' && create.args[create.args.indexOf('--url') + 1] === 'https://new.acme.com/register?ref=lumen' && create.args.includes('Lumen') && create.args.at(-1) === '-', J(create.args));
  check('save: the password only on standard input, never in an argument', create.input.includes(NEWPW) && !create.args.join(' ').includes(NEWPW), J(create.args));
  check('save: the list is asked again after a save', (await op.forSite('new.acme.com')).length === 1);

  // ---- errors
  world.fail = { stderr: '[ERROR] 2026/12/11 10:00:00 Too many requests: rate limit exceeded' };
  t += 61000;
  let e = null;
  try { await op.forSite('jobs.acme.com'); } catch (err) { e = err; }
  check('a rate limit says so', e?.code === 'rate' && op.status().error?.code === 'rate', J(op.status().error));
  world.fail = { stderr: '', timedOut: true };
  e = null;
  try { await op.get('itm0000000001'); } catch (err) { e = err; }
  check('a timeout says so', e?.code === 'timeout');
  s = await op.connect(`ops_${'x'.repeat(60)}`);
  check('a token 1Password refuses: "token", and the connection kept is the old one', s.error?.code === 'token' && s.connected && s.vault?.name === 'Job sites', J(s));
  check('an error never shows a token', !J(s).includes('ops_x') && OP.said(`bad token ${TOKEN} here`).includes('ops_…') && !OP.said(`bad token ${TOKEN}`).includes(TOKEN.slice(4, 20)));
  check('whyFailed: missing CLI, permission, the rest', OP.whyFailed({ missing: true }) === 'no-cli' && OP.whyFailed({ stderr: 'You do not have permission to perform this action' }) === 'permission' && OP.whyFailed({ stderr: 'something broke' }) === 'failed');
  check('parseItem: by purpose, else by id; none without a password', J(OP.parseItem(J({ fields: [{ id: 'u1', purpose: 'USERNAME', value: 'a' }, { id: 'p1', purpose: 'PASSWORD', value: 'b' }] }))) === J({ username: 'a', password: 'b' }) && OP.parseItem(J({ fields: [{ id: 'username', value: 'a' }] })) === null && OP.parseItem('nope') === null);

  // ---- install only when asked
  installed = false;
  const calls0 = world.calls.length;
  s = op.status();
  check('status with no CLI: says so and offers Install, runs nothing', !s.cli && s.canInstall && world.calls.length === calls0, J(s));
  s = await op.connect(TOKEN);
  check('connect with no CLI: says so and installs nothing', s.error?.code === 'no-cli' && !world.calls.slice(calls0).some((c) => c.bin.file === 'winget.exe'), J(s));
  s = await op.install();
  check('install: the installer runs on install() only, then the CLI is found', s.cli && world.calls.filter((c) => c.bin.file === 'winget.exe').length === 1, J(s));
  await op.install();
  check('install: not again once the CLI is there', world.calls.filter((c) => c.bin.file === 'winget.exe').length === 1);
  check('installerFor: winget on Windows (1Password\'s package, exact), Homebrew on a Mac, none elsewhere', (() => {
    const w = OP.installerFor({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\L', PATH: '' }, exists: (p) => /winget\.exe$/.test(p) });
    const m = OP.installerFor({ platform: 'darwin', env: {}, exists: (p) => p === '/opt/homebrew/bin/brew' });
    return w && w.args.includes('AgileBits.1Password.CLI') && w.args.includes('--exact') && m && J(m.args) === J(['install', '1password-cli']) && OP.installerFor({ platform: 'linux', env: {}, exists: () => true }) === null;
  })());

  // ---- the job-site sign-in with 1Password connected
  const sdir = path.join(dir, 'pw');
  const page = (url, scans) => {
    const calls = [];
    const wc = {
      url, calls, scans, isDestroyed: () => false, isLoading: () => false, getURL() { return this.url; }, on() {}, once() {},
      executeJavaScriptInIsolatedWorld: async (world2, [{ code }]) => {
        if (world2 !== PG.PASSWORD_WORLD) return null;
        if (code.includes('signUpLink: Boolean(signUpLink())')) { calls.push('scan'); return scans.shift() || { kind: 'none' }; }
        if (code.includes('state.generated = password')) { calls.push({ op: 'signUp', code, inOp: world.items.length }); return 'submitted'; }
        if (code.includes("got.kind === 'username'")) { calls.push({ op: 'signIn', code }); return 'submitted'; }
        if (code.includes('const el = signUpLink();')) { calls.push('open'); return true; }
        return null;
      },
    };
    return wc;
  };
  let wc = page('https://jobs.acme.com/login', [{ kind: 'signin' }]);
  const tab = { id: 9, view: { get webContents() { return wc; } } };
  let settings = { savePasswords: true };
  const pw = P.createPasswords({
    file: path.join(sdir, 'a.bin'), cipher, readSettings: () => ({ ...settings }), writeSettings: (v) => { settings = v; }, t: (k) => k, sendTabs: () => {},
    tabOf: (x) => (x === wc ? tab : null), facts: () => ({}), allTabs: () => [tab], outsideDriver: () => false, settleMs: 0, notify: () => {},
    onePassword: () => op,
  });
  const who = { email: 'sam@x.edu', firstName: 'Sam', lastName: 'Lee' };
  t += 61000;
  let r = await pw.signInFor(wc, who);
  const sent = wc.calls.find((c) => c.op === 'signIn');
  check('sign-in: the 1Password login is filled and sent, and the answer says it came from 1Password', r.ok && r.did === 'signed-in' && r.from === 'onepassword' && sent?.code.includes('Acme-1P-pw!'), J(r));
  check('sign-in: the answer carries no password', !J(r).includes('Acme-1P-pw!'));
  pw.vault.upsert({ site: 'jobs.acme.com', username: 'sam@x.edu', password: 'old-lumen-pw' });
  wc = page('https://jobs.acme.com/login', [{ kind: 'signin' }]);
  r = await pw.signInFor(wc, who);
  check('sign-in: 1Password\'s login wins over one kept here with the same username', r.ok && r.from === 'onepassword' && wc.calls.find((c) => c.op === 'signIn')?.code.includes('Acme-1P-pw!'), J(r));
  pw.vault.upsert({ site: 'only-here.com', username: 'sam@x.edu', password: 'here-pw' });
  wc = page('https://only-here.com/', [{ kind: 'signin' }]);
  r = await pw.signInFor(wc, who);
  check('sign-in: a login only in Saved passwords still works', r.ok && r.from === 'lumen' && wc.calls.find((c) => c.op === 'signIn')?.code.includes('here-pw'), J(r));

  const before = world.items.length;
  wc = page('https://fresh.acme.com/', [{ kind: 'signin', signUpLink: true }, { kind: 'signup', minLength: 12, maxLength: 20, pattern: '' }]);
  r = await pw.signInFor(wc, who);
  const up = wc.calls.find((c) => c.op === 'signUp');
  const saved = world.items.at(-1);
  const savedPw = saved?.fields.find((f) => f.purpose === 'PASSWORD')?.value || '';
  check('new account: saved in 1Password BEFORE the form goes, under the profile email', r.ok && r.did === 'account-made' && r.savedIn === 'onepassword' && up?.inOp === before + 1 && saved.additional_information === 'sam@x.edu', J({ r, n: world.items.length }));
  check('new account: the password sent is the one in 1Password, within the field\'s rules, and not kept here too', savedPw.length >= 12 && savedPw.length <= 20 && up.code.includes(J(savedPw).slice(1, -1)) && pw.vault.count('fresh.acme.com') === 0, savedPw.length);

  wc = page('https://second.acme.com/', [{ kind: 'signup' }]);
  t += 61000;
  await op.forSite('x.com'); // (the list is fresh now, so the sign-in's next op call is the create: that one is refused)
  world.fail = { stderr: 'You do not have permission to perform this action' };
  r = await pw.signInFor(wc, who);
  check('new account: a save 1Password refuses falls back to Saved passwords, and says so', r.ok && r.savedIn === 'lumen' && r.fellBack === true && pw.vault.count('second.acme.com') === 1, J(r));

  t += 61000;
  world.fail = { stderr: 'connection refused' };
  wc = page('https://third.acme.com/', [{ kind: 'signup' }]);
  r = await pw.signInFor(wc, who);
  check('1Password not answering stops the sign-in: no account is made (it may have a login already)', !r.ok && r.reason === 'onepassword' && !wc.calls.some((c) => c.op) && pw.vault.count('third.acme.com') === 0, J(r));
  installed = false;
  t += 61000;
  wc = page('https://jobs.acme.com/login', [{ kind: 'signin' }]);
  r = await pw.signInFor(wc, who);
  check('the CLI gone: the sign-in stops and says to install it again', !r.ok && r.reason === 'onepassword-cli', J(r));
  installed = true;
  check('every new reason has its words', ['onepassword', 'onepassword-cli'].every((k) => require('../../src/features/automations').SIGN_IN_REASONS.includes(k) && typeof require('../../src/locales/en.json')[`automations.signIn.reason.${k}`] === 'string')
    && ['done.op', 'made.op', 'made.fallback'].every((k) => typeof require('../../src/locales/en.json')[`automations.signIn.${k}`] === 'string'));

  // ---- the settings page's calls
  const ev = {};
  const pw2 = P.createPasswords({ file: path.join(sdir, 'b.bin'), cipher, readSettings: () => ({}), writeSettings: () => {}, t: (k) => k, sendTabs: () => {}, tabOf: () => null, facts: () => ({}), allTabs: () => [], isSettingsSender: (x) => x === ev, onePassword: () => op, openPage: (u) => { pw2.opened = u; } });
  let refused = false;
  try { pw2.invoke('settings:passwords-op-state', {}); } catch { refused = true; }
  check('settings calls answer the settings page only', refused);
  check('settings: state, and Disconnect forgets the token', pw2.invoke('settings:passwords-op-state', ev).connected === true && pw2.invoke('settings:passwords-op-disconnect', ev).connected === false && !fs.existsSync(file));
  pw2.invoke('settings:passwords-op-help', ev, 'cli');
  check('settings: the help opens 1Password\'s own page in a tab', pw2.opened === OP.CLI_URL);
  check('the settings page never asks for the token back', !/opToken|op-token|getToken/.test(fs.readFileSync(path.join(__dirname, '../../src/preload/settings-preload.js'), 'utf8')));
  check('isolation: nothing AI-facing loads the 1Password module', ['src/ai/agent.js', 'mcp.js', 'src/automation/mcp-http.js', 'src/ai/claude-code.js', 'src/features/automations-runtime.js'].every((f) => { try { return !/require\([^)]*onepassword/.test(fs.readFileSync(path.join(__dirname, '../..', f), 'utf8')); } catch { return true; } }));

  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
  if (failures) { console.log(`\n${failures} 1Password check(s) failed.`); process.exit(1); }
  console.log('\nAll 1Password checks passed.');
})().catch((err) => { console.log(err.stack); process.exit(1); });
