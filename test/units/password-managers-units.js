// [password managers] Saved passwords → Password manager (features/password-managers.js: 1Password, Bitwarden, Proton Pass,
// KeePassXC) and the job-site sign-in that uses it (passwords.js signInFor). Each manager's CLI is a stand-in (exec) that answers as
// the real one does and records every call: what it was asked, with which environment, what came on its standard input. Checks:
//   - secrets: refused unless they look right; kept encrypted (not in the file as text); never in a status, an argument or an
//     error; given in the tool's own variables (or KeePassXC's standard input) with nothing of the user's own setup;
//   - the vault: picked alone when there is one, asked for when there are several; Disconnect forgets it all;
//   - logins: matched to the page's site like Saved passwords (www., the port); a password only from the tool's "get", and a new
//     one only on its standard input, never in its arguments; lists asked at most once a minute;
//   - Bitwarden: the master password used once to unlock and never kept; a lost session says "locked", Unlock fixes it;
//   - Proton Pass: its token session made again when it has run out, each login read once;
//   - KeePassXC: the database password first on standard input, the new entry's after it;
//   - errors: a bad secret, a missing CLI, a rate limit and a timeout each say which, without the secret;
//   - install: only on install(id), only while the tool is missing, never on status or connect;
//   - signInFor: a manager's login signs in (its source said); a new account (a strong generated password) is saved in the manager
//     BEFORE the form goes, not here; the manager not answering stops the sign-in (no account made); a save it refuses falls back to
//     Saved passwords, said so; a strong password Lumen suggests in a normal tab also goes to the manager.
const fs = require('fs');
const os = require('os');
const path = require('path');
const PM = require('../../src/features/password-managers');
const P = require('../../src/features/passwords');
const PG = require('../../src/features/password-page');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };
const J = JSON.stringify;
const TOKEN = `ops_${'eyJzaWduSW5BZGRyZXNzIjoibXkuMXBhc3N3b3JkLmNvbSJ9'.repeat(4)}`;
const tick = () => new Promise((r) => setImmediate(r));

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-pm-'));
  const MARK = Buffer.from('ENC1');
  const cipher = { available: () => true, encrypt: (text) => Buffer.concat([MARK, Buffer.from(Buffer.from(text, 'utf8').map((b) => b ^ 0x5a))]), decrypt: (buf) => Buffer.from(buf.subarray(MARK.length).map((b) => b ^ 0x5a)).toString('utf8') };
  let t = 0;
  let installed = true;
  const calls = [];
  const handlers = {}; // provider id -> (args, env, input) => { code, stdout, stderr }
  let fail = null; // { stderr, timedOut } for the next call to a manager
  const exec = async (bin, args, { env, input = '' } = {}) => {
    calls.push({ bin, args, env, input });
    if (bin.file === 'winget.exe') { installed = true; return { code: 0, stdout: 'Successfully installed', stderr: '' }; }
    if (fail) { const f = fail; fail = null; return { code: 1, stdout: '', stderr: f.stderr, timedOut: f.timedOut }; }
    const r = handlers[bin.pre[0]](args, env, input);
    return { stdout: '', stderr: '', ...r };
  };
  const make = (file) => PM.createPasswordManagers({ file, cipher, bin: (id) => (installed ? { file: `${id}.exe`, pre: [id] } : null), installer: (id) => ({ file: 'winget.exe', args: ['install', id] }), exec, now: () => t });
  const file = path.join(dir, PM.FILE_NAME);
  const pm = make(file);
  const argsOf = (id) => calls.filter((c) => c.bin.pre?.[0] === id).map((c) => c.args.join(' ')).join('\n');

  // ================= 1Password
  const op = {
    vaults: [{ id: 'vlt0000000001', name: 'Job sites' }],
    items: [
      { id: 'itm0000000001', urls: [{ href: 'https://www.jobs.acme.com/login', primary: true }], additional_information: 'sam@x.edu', fields: [{ id: 'username', purpose: 'USERNAME', value: 'sam@x.edu' }, { id: 'password', purpose: 'PASSWORD', value: 'Acme-1P-pw!' }] },
      { id: 'itm0000000002', urls: [{ href: 'careers.other.com' }], additional_information: 'sam@x.edu', fields: [{ id: 'password', purpose: 'PASSWORD', value: 'Other-pw' }] },
      { id: 'itm0000000003', urls: [{ href: 'http://127.0.0.1:4444/apply' }], additional_information: 'sam@x.edu', fields: [{ id: 'password', purpose: 'PASSWORD', value: 'Local-pw' }] },
    ],
  };
  handlers.onepassword = (args, env, input) => {
    if (env.OP_SERVICE_ACCOUNT_TOKEN !== TOKEN) return { code: 1, stderr: '[ERROR] 2026/12/11 10:00:00 invalid service account token' };
    const [a, b] = args;
    if (a === 'vault' && b === 'list') return { code: 0, stdout: J(op.vaults) };
    if (a === 'item' && b === 'list') return { code: 0, stdout: J(op.items.map(({ fields, ...rest }) => ({ ...rest, category: 'LOGIN' }))) };
    if (a === 'item' && b === 'get') { const it = op.items.find((i) => i.id === args[2]); return it ? { code: 0, stdout: J(it) } : { code: 1, stderr: 'isn\'t an item' }; }
    if (a === 'item' && b === 'create') {
      const tpl = JSON.parse(input);
      const id = `itm${String(op.items.length + 1).padStart(10, '0')}`;
      op.items.push({ id, urls: [{ href: args[args.indexOf('--url') + 1] }], additional_information: tpl.fields.find((f) => f.purpose === 'USERNAME').value, fields: tpl.fields, title: args[args.indexOf('--title') + 1] });
      return { code: 0, stdout: J({ id }) };
    }
    return { code: 1, stderr: 'unknown command' };
  };

  let s = pm.status();
  check('status: nothing connected at first, the four managers offered', s.connected === false && s.provider === null && J(s.providers.map((p) => p.id)) === J(['onepassword', 'bitwarden', 'protonpass', 'keepassxc']), J(s));
  s = pm.status('onepassword');
  check('status for a manager: its CLI found, its fields', s.cli === true && J(s.fields) === J(['token']) && s.name === '1Password', J(s));
  s = await pm.connect('onepassword', { token: 'not-a-token' });
  check('connect: something that isn\'t a token is refused before op runs', s.error?.code === 'bad-token' && calls.length === 0, J(s));
  s = await pm.connect('nope', { token: TOKEN });
  check('connect: an unknown manager is refused', s.error?.code === 'failed' && calls.length === 0, J(s));
  s = await pm.connect('onepassword', { token: `  ${TOKEN}\n` });
  check('connect: a token is checked with `op vault list`; one vault is picked by itself', s.connected && s.vault?.name === 'Job sites' && s.provider === 'onepassword' && calls[0].args.join(' ') === 'vault list --format json', J(s));
  const raw = fs.readFileSync(file);
  check('the connection is kept encrypted (the token not in the file as text)', !raw.toString('latin1').includes(TOKEN.slice(4, 40)) && raw.subarray(0, 4).equals(MARK));
  check('no status carries the token', !J(pm.status()).includes(TOKEN.slice(4, 30)) && !J(s).includes(TOKEN.slice(4, 30)));
  const env = calls[0].env;
  check('op gets the token in OP_SERVICE_ACCOUNT_TOKEN, desktop-app unlock off, none of the user\'s OP_ settings', env.OP_SERVICE_ACCOUNT_TOKEN === TOKEN && env.OP_BIOMETRIC_UNLOCK_ENABLED === 'false' && !('OP_SESSION' in env) && !('OP_ACCOUNT' in env), J(Object.keys(env)));
  check('the token is never an argument', !argsOf('onepassword').includes('ops_'));
  check('opEnv / baseEnv drop the rest of the environment', J(Object.keys(PM.opEnv(TOKEN, { PATH: '/bin', OP_SESSION_x: 'y', OP_ACCOUNT: 'me', SECRET: 'z', HOME: '/h' }, 'linux')).sort()) === J(['HOME', 'OP_BIOMETRIC_UNLOCK_ENABLED', 'OP_FORMAT', 'OP_SERVICE_ACCOUNT_TOKEN', 'PATH']) && J(Object.keys(PM.baseEnv({ PATH: 'p', BW_SESSION: 's', ANTHROPIC_API_KEY: 'k' }, 'linux'))) === J(['PATH']));
  check('after a restart: still connected, from the encrypted file', make(file).connected() && make(file).status().vault?.id === 'vlt0000000001' && make(file).name() === '1Password');
  s = await pm.connect('bitwarden', { clientId: 'x' });
  check('connect while one is connected: refused, the connection kept', s.error?.code === 'connected' && pm.connected() && pm.name() === '1Password', J(s));

  pm.disconnect();
  op.vaults.push({ id: 'vlt0000000002', name: 'Shared' });
  s = await pm.connect('onepassword', { token: TOKEN });
  check('a service account that sees several vaults: the user picks one', !s.connected && s.vaults.length === 2 && s.provider === 'onepassword', J(s));
  s = pm.chooseVault('vlt0000000009');
  check('a vault it can\'t see is refused', s.error?.code === 'no-vault' && !s.connected);
  s = pm.chooseVault('vlt0000000001');
  check('the picked vault is kept', s.connected && s.vault.name === 'Job sites', J(s));
  op.vaults.pop();

  calls.length = 0;
  let got = await pm.forSite('jobs.acme.com');
  check('forSite: an item\'s address matches its site (www. dropped), with the username only', J(got) === J([{ id: 'itm0000000001', username: 'sam@x.edu' }]), J(got));
  check('forSite: an address with no scheme, and a local one with its port', (await pm.forSite('careers.other.com')).length === 1 && (await pm.forSite('127.0.0.1:4444')).length === 1 && (await pm.forSite('jobs.other.com')).length === 0);
  check('forSite: the vault\'s list is asked once a minute at most', calls.filter((c) => c.args[1] === 'list').length === 1, calls.length);
  t += 61000;
  await pm.forSite('jobs.acme.com');
  check('…and again after it', calls.filter((c) => c.args[1] === 'list').length === 2);
  const item = await pm.get('itm0000000001');
  check('get: the password through `op item get --reveal`, in the picked vault', item.password === 'Acme-1P-pw!' && item.username === 'sam@x.edu' && calls.at(-1).args.join(' ') === 'item get itm0000000001 --vault vlt0000000001 --reveal --format json', J(calls.at(-1).args));
  const NEWPW = 'N3w-Pa55word-xyz!';
  const made = await pm.save({ site: 'new.acme.com', url: 'https://new.acme.com/register?ref=lumen', username: 'sam@x.edu', password: NEWPW });
  const create = calls.at(-1);
  check('save: `op item create` in the vault, titled with the site, its address, tagged Lumen', made.id && create.args.slice(0, 2).join(' ') === 'item create' && create.args.includes('vlt0000000001') && create.args[create.args.indexOf('--title') + 1] === 'new.acme.com' && create.args[create.args.indexOf('--url') + 1] === 'https://new.acme.com/register?ref=lumen' && create.args.includes('Lumen') && create.args.at(-1) === '-', J(create.args));
  check('save: the password only on standard input, never in an argument', create.input.includes(NEWPW) && !create.args.join(' ').includes(NEWPW), J(create.args));
  check('save: the list is asked again after a save', (await pm.forSite('new.acme.com')).length === 1);

  fail = { stderr: '[ERROR] 2026/12/11 10:00:00 Too many requests: rate limit exceeded' };
  t += 61000;
  let e = null;
  try { await pm.forSite('jobs.acme.com'); } catch (err) { e = err; }
  check('a rate limit says so', e?.code === 'rate' && pm.status().error?.code === 'rate', J(pm.status().error));
  fail = { stderr: '', timedOut: true };
  e = null;
  try { await pm.get('itm0000000001'); } catch (err) { e = err; }
  check('a timeout says so', e?.code === 'timeout');
  const other = make(path.join(dir, 'other.bin'));
  s = await other.connect('onepassword', { token: `ops_${'x'.repeat(60)}` });
  check('a token 1Password refuses: "token", nothing kept', s.error?.code === 'token' && !s.connected && !fs.existsSync(path.join(dir, 'other.bin')), J(s));
  check('an error never shows a secret', !J(s).includes('ops_x') && PM.said(`bad token ${TOKEN} here`).includes('ops_…') && !PM.said(`x pst_abc::DEF y`).includes('abc') && !PM.said('user.0f2b6a3e-1111-2222-3333-444455556666').includes('0f2b'));
  check('whyFailed: missing CLI, permission, locked, the rest', PM.whyFailed({ missing: true }) === 'no-cli' && PM.whyFailed({ stderr: 'You do not have permission to perform this action' }) === 'permission' && PM.whyFailed({ stderr: 'Vault is locked.' }) === 'locked' && PM.whyFailed({ stderr: 'This operation requires an authenticated client' }) === 'locked' && PM.whyFailed({ stderr: 'something broke' }) === 'failed');
  check('parseOpItem: by purpose, else by id; none without a password', J(PM.parseOpItem(J({ fields: [{ id: 'u1', purpose: 'USERNAME', value: 'a' }, { id: 'p1', purpose: 'PASSWORD', value: 'b' }] }))) === J({ username: 'a', password: 'b' }) && PM.parseOpItem(J({ fields: [{ id: 'username', value: 'a' }] })) === null && PM.parseOpItem('nope') === null);
  check('cleanId: never an option, never a control character', PM.cleanId('-rf') === null && PM.cleanId('a\nb') === null && PM.cleanId('/Lumen/x (a@b.c)') === '/Lumen/x (a@b.c)' && PM.cleanId('AbC==') === 'AbC==');

  // ---- install only when asked
  installed = false;
  const calls0 = calls.length;
  s = pm.status();
  check('status with no CLI: says so and offers Install, runs nothing', !s.cli && s.canInstall && calls.length === calls0, J(s));
  s = await make(path.join(dir, 'x.bin')).connect('onepassword', { token: TOKEN });
  check('connect with no CLI: says so and installs nothing', s.error?.code === 'no-cli' && !calls.slice(calls0).some((c) => c.bin.file === 'winget.exe'), J(s));
  s = await pm.install('onepassword');
  check('install: the installer runs on install(id) only, for that manager, then the CLI is found', s.cli && calls.filter((c) => c.bin.file === 'winget.exe').length === 1 && calls.find((c) => c.bin.file === 'winget.exe').args[1] === 'onepassword', J(s));
  await pm.install('onepassword');
  check('install: not again once the CLI is there', calls.filter((c) => c.bin.file === 'winget.exe').length === 1);
  check('installerFor: each maker\'s winget package (exact) on Windows, Homebrew on a Mac, none elsewhere', (() => {
    const w = (id) => PM.installerFor(id, { platform: 'win32', env: { LOCALAPPDATA: 'C:\\L', PATH: '' }, exists: (p) => /winget\.exe$/.test(p) });
    const m = (id) => PM.installerFor(id, { platform: 'darwin', env: {}, exists: (p) => p === '/opt/homebrew/bin/brew' });
    return w('onepassword').args.includes('AgileBits.1Password.CLI') && w('bitwarden').args.includes('Bitwarden.CLI') && w('protonpass').args.includes('Proton.ProtonPass.CLI') && w('keepassxc').args.includes('KeePassXCTeam.KeePassXC') && w('onepassword').args.includes('--exact')
      && J(m('onepassword').args) === J(['install', '1password-cli']) && J(m('bitwarden').args) === J(['install', 'bitwarden-cli']) && J(m('protonpass').args) === J(['install', 'protonpass/tap/pass-cli']) && J(m('keepassxc').args) === J(['install', '--cask', 'keepassxc'])
      && PM.installerFor('onepassword', { platform: 'linux', env: {}, exists: () => true }) === null && PM.installerFor('nope', { platform: 'win32', env: {}, exists: () => true }) === null;
  })());
  check('findBin: on PATH, in winget\'s Links, in KeePassXC\'s own folder', (() => {
    const has = (want) => (p) => p.replace(/\\/g, '/') === want;
    return PM.findBin('bitwarden', { platform: 'win32', env: { LOCALAPPDATA: 'C:\\L', PATH: '' }, exists: has('C:/L/Microsoft/WinGet/Links/bw.exe') })
      && PM.findBin('keepassxc', { platform: 'win32', env: { ProgramFiles: 'C:\\PF', PATH: '' }, exists: has('C:/PF/KeePassXC/keepassxc-cli.exe') })
      && PM.findBin('keepassxc', { platform: 'darwin', env: { PATH: '' }, exists: has('/Applications/KeePassXC.app/Contents/MacOS/keepassxc-cli') })
      && PM.findBin('protonpass', { platform: 'linux', env: { PATH: '/opt/x' }, exists: has('/opt/x/pass-cli') })
      && PM.findBin('onepassword', { platform: 'linux', env: { PATH: '' }, exists: () => false }) === null;
  })());

  // ---- the job-site sign-in with 1Password connected
  const sdir = path.join(dir, 'pw');
  const page = (url, scans) => {
    const pcalls = [];
    const on = {};
    const wc = {
      url, calls: pcalls, scans, isDestroyed: () => false, isLoading: () => false, getURL() { return this.url; }, on(ev, fn) { (on[ev] ||= []).push(fn); }, once() {}, emit(ev, ...a) { for (const fn of on[ev] || []) fn(...a); },
      watchAnswer: null,
      executeJavaScriptInIsolatedWorld: async (world2, [{ code }]) => {
        if (world2 !== PG.PASSWORD_WORLD) return null;
        if (code === PG.watch()) { const a = wc.watchAnswer; wc.watchAnswer = null; return a; }
        if (code.includes('signUpLink: Boolean(signUpLink())')) { pcalls.push('scan'); return scans.shift() || { kind: 'none' }; }
        if (code.includes('state.generated = password')) { pcalls.push({ op: 'signUp', code, inOp: op.items.length }); return 'submitted'; }
        if (code.includes("got.kind === 'username'")) { pcalls.push({ op: 'signIn', code }); return 'submitted'; }
        if (code.includes('const el = signUpLink();')) { pcalls.push('open'); return true; }
        return null;
      },
    };
    return wc;
  };
  let wc = page('https://jobs.acme.com/login', [{ kind: 'signin' }]);
  const tab = { id: 9, view: { get webContents() { return wc; } } };
  let settings = { savePasswords: true };
  const notes = [];
  const pw = P.createPasswords({
    file: path.join(sdir, 'a.bin'), cipher, readSettings: () => ({ ...settings }), writeSettings: (v) => { settings = v; }, t: (k, v) => `${k}${v ? J(v) : ''}`, sendTabs: () => {},
    tabOf: (x) => (x === wc ? tab : null), facts: () => ({}), allTabs: () => [tab], outsideDriver: () => false, settleMs: 0, notify: (m) => notes.push(m),
    passwordManager: () => pm,
  });
  const who = { email: 'sam@x.edu', firstName: 'Sam', lastName: 'Lee' };
  t += 61000;
  let r = await pw.signInFor(wc, who);
  const sent = wc.calls.find((c) => c.op === 'signIn');
  check('sign-in: the manager\'s login is filled and sent, and the answer says which manager', r.ok && r.did === 'signed-in' && r.from === 'manager' && r.manager === '1Password' && sent?.code.includes('Acme-1P-pw!'), J(r));
  check('sign-in: the answer carries no password', !J(r).includes('Acme-1P-pw!'));
  pw.vault.upsert({ site: 'jobs.acme.com', username: 'sam@x.edu', password: 'old-lumen-pw' });
  wc = page('https://jobs.acme.com/login', [{ kind: 'signin' }]);
  r = await pw.signInFor(wc, who);
  check('sign-in: the manager\'s login wins over one kept here with the same username', r.ok && r.from === 'manager' && wc.calls.find((c) => c.op === 'signIn')?.code.includes('Acme-1P-pw!'), J(r));
  pw.vault.upsert({ site: 'only-here.com', username: 'sam@x.edu', password: 'here-pw' });
  wc = page('https://only-here.com/', [{ kind: 'signin' }]);
  r = await pw.signInFor(wc, who);
  check('sign-in: a login only in Saved passwords still works', r.ok && r.from === 'lumen' && wc.calls.find((c) => c.op === 'signIn')?.code.includes('here-pw'), J(r));

  const before = op.items.length;
  wc = page('https://fresh.acme.com/', [{ kind: 'signin', signUpLink: true }, { kind: 'signup', minLength: 12, maxLength: 20, pattern: '' }]);
  r = await pw.signInFor(wc, who);
  const up = wc.calls.find((c) => c.op === 'signUp');
  const saved = op.items.at(-1);
  const savedPw = saved?.fields.find((f) => f.purpose === 'PASSWORD')?.value || '';
  check('new account: a strong password saved in the manager BEFORE the form goes, under the profile email', r.ok && r.did === 'account-made' && r.savedIn === 'manager' && r.manager === '1Password' && up?.inOp === before + 1 && saved.additional_information === 'sam@x.edu', J({ r, n: op.items.length }));
  check('new account: the password sent is the one in the manager, within the field\'s rules, with all four kinds, and not kept here too', savedPw.length >= 12 && savedPw.length <= 20 && /[a-z]/.test(savedPw) && /[A-Z]/.test(savedPw) && /[0-9]/.test(savedPw) && up.code.includes(J(savedPw).slice(1, -1)) && pw.vault.count('fresh.acme.com') === 0, savedPw.length);

  wc = page('https://second.acme.com/', [{ kind: 'signup' }]);
  t += 61000;
  await pm.forSite('x.com'); // (the list is fresh now, so the sign-in's next call is the create: that one is refused)
  fail = { stderr: 'You do not have permission to perform this action' };
  r = await pw.signInFor(wc, who);
  check('new account: a save the manager refuses falls back to Saved passwords, and says so', r.ok && r.savedIn === 'lumen' && r.fellBack === true && pw.vault.count('second.acme.com') === 1, J(r));

  t += 61000;
  fail = { stderr: 'connection refused' };
  wc = page('https://third.acme.com/', [{ kind: 'signup' }]);
  r = await pw.signInFor(wc, who);
  check('the manager not answering stops the sign-in: no account is made (it may have a login already)', !r.ok && r.reason === 'manager' && r.manager === '1Password' && !wc.calls.some((c) => c.op) && pw.vault.count('third.acme.com') === 0, J(r));
  t += 61000;
  fail = { stderr: '[ERROR] 2026/12/12 10:00:00 You are not currently signed in. Please run `op signin --help` for instructions' };
  wc = page('https://fourth.acme.com/login', [{ kind: 'signin' }]);
  r = await pw.signInFor(wc, who);
  check('1Password "not signed in" (a service account has no unlock): the token was refused, so the sign-in and the card say to make a new one, not "unlock it"', !r.ok && r.reason === 'manager-token' && r.manager === '1Password' && pm.status().error?.code === 'token' && !pm.status().locked, J({ r, s: pm.status() }));
  installed = false;
  t += 61000;
  wc = page('https://jobs.acme.com/login', [{ kind: 'signin' }]);
  r = await pw.signInFor(wc, who);
  check('the CLI gone: the sign-in stops and says to install it again', !r.ok && r.reason === 'manager-cli', J(r));
  installed = true;
  const en = require('../../src/locales/en.json');
  check('every new reason and note has its words', ['manager', 'manager-cli', 'manager-locked', 'manager-token'].every((k) => require('../../src/features/automations').SIGN_IN_REASONS.includes(k) && typeof en[`automations.signIn.reason.${k}`] === 'string')
    && ['done.manager', 'made.manager', 'made.fallback'].every((k) => /\{name\}/.test(en[`automations.signIn.${k}`] || '')) && typeof en['passwords.managerSaveFailed'] === 'string');

  // ---- a strong password Lumen suggested in a normal tab: kept here, and a copy in the manager
  wc = page('https://shop.acme.com/join', []);
  pw.attach(tab);
  const SUGGESTED = 'Sugg3sted-Strong-pw-77';
  wc.watchAnswer = { username: 'sam@x.edu', password: SUGGESTED, generated: true };
  wc.emit('dom-ready');
  for (let i = 0; i < 20 && !op.items.some((it) => it.title === 'shop.acme.com'); i++) await tick();
  const copy = op.items.find((it) => it.title === 'shop.acme.com');
  check('a suggested strong password is saved here as before, and a copy goes to the manager (on standard input)', pw.vault.find('shop.acme.com', 'sam@x.edu')?.password === SUGGESTED && copy?.fields.find((f) => f.purpose === 'PASSWORD')?.value === SUGGESTED && !argsOf('onepassword').includes(SUGGESTED), J(copy && { ...copy, fields: '…' }));

  // ---- the settings page's calls
  const ev = {};
  const pw2 = P.createPasswords({ file: path.join(sdir, 'b.bin'), cipher, readSettings: () => ({}), writeSettings: () => {}, t: (k) => k, sendTabs: () => {}, tabOf: () => null, facts: () => ({}), allTabs: () => [], isSettingsSender: (x) => x === ev, passwordManager: () => pm, openPage: (u) => { pw2.opened = u; }, pickFile: async (kind) => `C:\\picked\\${kind}` });
  let refused = false;
  try { pw2.invoke('settings:passwords-pm-state', {}); } catch { refused = true; }
  check('settings calls answer the settings page only', refused);
  pw2.invoke('settings:passwords-pm-help', ev, { provider: 'bitwarden', which: 'cli' });
  check('settings: the help opens that manager\'s own page in a tab', pw2.opened === PM.PROVIDERS.bitwarden.cliHelp);
  check('settings: the file picker answers for KeePassXC\'s files only', (await pw2.invoke('settings:passwords-pm-pick', ev, 'database')) === 'C:\\picked\\database' && (await pw2.invoke('settings:passwords-pm-pick', ev, 'other')) === null);
  check('settings: state, and Disconnect forgets the connection', pw2.invoke('settings:passwords-pm-state', ev).connected === true && pw2.invoke('settings:passwords-pm-disconnect', ev).connected === false && !fs.existsSync(file));
  check('the settings page never asks for a secret back', !/pmToken|pm-token|getToken|pmSecret|pm-secret/.test(fs.readFileSync(path.join(__dirname, '../../src/preload/settings-preload.js'), 'utf8')));
  check('isolation: nothing AI-facing loads the password managers', ['src/ai/agent.js', 'mcp.js', 'src/automation/mcp-http.js', 'src/ai/claude-code.js', 'src/features/automations-runtime.js'].every((f) => { try { return !/require\([^)]*password-managers/.test(fs.readFileSync(path.join(__dirname, '../..', f), 'utf8')); } catch { return true; } }));

  // ================= Bitwarden
  const CLIENT_ID = 'user.0f2b6a3e-1111-2222-3333-444455556666';
  const CLIENT_SECRET = 'Zx9secretSECRETsecret0123';
  const MASTER = 'correct horse battery staple';
  const bw = { loggedIn: false, session: 'S3ss10nKey+abc/def==QQQQQQQQ', server: '', items: [
    { id: '2b8f1c7e-0000-4000-8000-000000000001', type: 1, organizationId: null, login: { username: 'sam@x.edu', password: 'BW-acme-pw', uris: [{ uri: 'https://jobs.acme.com/' }] } },
    { id: '2b8f1c7e-0000-4000-8000-000000000002', type: 1, organizationId: 'org-1', login: { username: 'sam@x.edu', password: 'BW-org-pw', uris: [{ uri: 'https://jobs.acme.com/' }] } },
    { id: '2b8f1c7e-0000-4000-8000-000000000003', type: 2, organizationId: null, notes: 'a note' },
  ] };
  handlers.bitwarden = (args, env2, input) => {
    const [a, b] = args;
    if (a === 'config') { bw.server = args[2]; return { code: 0 }; }
    if (a === 'login') { if (env2.BW_CLIENTID !== CLIENT_ID || env2.BW_CLIENTSECRET !== CLIENT_SECRET) return { code: 1, stderr: 'client_id or client_secret is incorrect. Try again.' }; bw.loggedIn = true; return { code: 0, stdout: 'You are logged in!' }; }
    if (!bw.loggedIn) return { code: 1, stderr: 'You are not logged in.' };
    if (a === 'unlock') return env2[args[args.indexOf('--passwordenv') + 1]] === MASTER ? { code: 0, stdout: bw.session } : { code: 1, stderr: 'Invalid master password.' };
    if (env2.BW_SESSION !== bw.session) return { code: 1, stderr: 'Vault is locked.' };
    if (a === 'sync') return { code: 0, stdout: 'Syncing complete.' };
    if (a === 'list' && b === 'items') return { code: 0, stdout: J(bw.items) };
    if (a === 'get' && b === 'item') { const it = bw.items.find((i) => i.id === args[2]); return it ? { code: 0, stdout: J(it) } : { code: 1, stderr: 'Not found.' }; }
    if (a === 'create' && b === 'item') { const it = JSON.parse(Buffer.from(input, 'base64').toString('utf8')); it.id = `2b8f1c7e-0000-4000-8000-${String(bw.items.length + 1).padStart(12, '0')}`; bw.items.push(it); return { code: 0, stdout: J(it) }; }
    return { code: 1, stderr: 'unknown' };
  };
  calls.length = 0;
  s = await pm.connect('bitwarden', { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, master: '' });
  check('Bitwarden: no master password, refused before bw runs', s.error?.code === 'bad-token' && calls.length === 0, J(s));
  s = await pm.connect('bitwarden', { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, master: MASTER, server: 'https://vault.bitwarden.eu' });
  check('Bitwarden: API key sign-in, the server set, unlocked once: "My vault" picked by itself', s.connected && !s.locked && s.vault?.name === 'My vault' && bw.server === 'https://vault.bitwarden.eu' && /login --apikey/.test(argsOf('bitwarden')), J(s));
  const bwRaw = fs.readFileSync(file).toString('latin1');
  const bwDec = cipher.decrypt(fs.readFileSync(file));
  check('Bitwarden: the master password is used once and never kept; the session key is kept, encrypted', !bwDec.includes(MASTER) && bwDec.includes(bw.session) && !bwRaw.includes(bw.session) && !bwRaw.includes(CLIENT_SECRET));
  check('Bitwarden: no secret in any argument; the master password only in the unlock call\'s own variable', ![CLIENT_SECRET, MASTER, bw.session].some((x) => argsOf('bitwarden').includes(x)) && calls.filter((c) => Object.values(c.env).includes(MASTER)).length === 1);
  check('Bitwarden: its data folder is Lumen\'s own, in the profile', calls.every((c) => c.env.BITWARDENCLI_APPDATA_DIR === path.join(dir, PM.DIR_NAME, 'bitwarden')), calls[0].env.BITWARDENCLI_APPDATA_DIR);
  got = await pm.forSite('jobs.acme.com');
  check('Bitwarden: forSite finds the login in the user\'s own vault (not an organization\'s, not a note), without its password', J(got) === J([{ id: bw.items[0].id, username: 'sam@x.edu' }]) && /sync/.test(argsOf('bitwarden')), J(got));
  check('Bitwarden: get reads the password with `bw get item`', (await pm.get(bw.items[0].id)).password === 'BW-acme-pw');
  await pm.save({ site: 'new.bw.com', url: 'https://new.bw.com/join', username: 'sam@x.edu', password: NEWPW });
  const bwNew = bw.items.at(-1);
  check('Bitwarden: save makes a login item (its address, the username) from base64 JSON on standard input, never an argument', bwNew.type === 1 && bwNew.name === 'new.bw.com' && bwNew.login.password === NEWPW && bwNew.login.uris[0].uri === 'https://new.bw.com/join' && !argsOf('bitwarden').includes(NEWPW), J(bwNew));
  bw.session = 'An0ther-Sess10n-key-RRRRRRRR';
  t += 61000;
  e = null;
  try { await pm.forSite('jobs.acme.com'); } catch (err) { e = err; }
  check('Bitwarden: a lost session says "locked", and the card shows it', e?.code === 'locked' && pm.status().locked === true && pm.status().connected === true, J(pm.status()));
  wc = page('https://jobs.acme.com/login', [{ kind: 'signin' }]);
  r = await pw.signInFor(wc, who);
  check('Bitwarden locked: the sign-in waits and says to unlock it', !r.ok && r.reason === 'manager-locked' && r.manager === 'Bitwarden', J(r));
  s = await pm.unlock('wrong');
  check('Bitwarden: a wrong master password says so', s.error?.code === 'bad-master' && s.locked, J(s));
  s = await pm.unlock(MASTER);
  check('Bitwarden: Unlock with the master password: working again', !s.locked && (await pm.forSite('jobs.acme.com')).length === 1, J(s));
  pm.disconnect();
  check('Bitwarden: Disconnect removes its data folder too', !fs.existsSync(path.join(dir, PM.DIR_NAME)));

  // ================= Proton Pass
  const PAT = 'pst_abcdefghijklmnopqrstuvwxyz0123::KEYKEYKEYKEYKEY';
  const pp = { loggedIn: false, views: 0, vaults: [{ name: 'Job sites', share_id: 'SHAREjobs000==' }], items: [
    { id: 'ITEMone00001', share_id: 'SHAREjobs000==', title: 'Acme', item_type: 'login', login: { email: 'sam@x.edu', username: '', password: 'PP-acme-pw', urls: ['https://jobs.acme.com'] } },
    { id: 'ITEMnote0002', share_id: 'SHAREjobs000==', title: 'A note', item_type: 'note' },
  ] };
  handlers.protonpass = (args, env2, input) => {
    const [a, b] = args;
    if (a === 'login') { if (env2.PROTON_PASS_PERSONAL_ACCESS_TOKEN !== PAT) return { code: 1, stderr: 'Error: Invalid or expired token' }; pp.loggedIn = true; return { code: 0 }; }
    if (!pp.loggedIn) return { code: 1, stderr: 'Error: This operation requires an authenticated client' };
    if (a === 'vault' && b === 'list') return { code: 0, stdout: J({ vaults: pp.vaults }) };
    const share = args[args.indexOf('--share-id') + 1];
    if (a === 'item' && b === 'list') return { code: 0, stdout: J({ items: pp.items.filter((i) => i.share_id === share).map(({ login, ...rest }) => rest) }) };
    if (a === 'item' && b === 'view') { pp.views++; const it = pp.items.find((i) => i.id === args[args.indexOf('--item-id') + 1]); return it ? { code: 0, stdout: J({ item: { id: it.id, share_id: it.share_id, content: { title: it.title, content: it.login ? { Login: it.login } : { Note: {} } } } }) } : { code: 1, stderr: 'not found' }; }
    if (a === 'item' && b === 'create') { const tpl = JSON.parse(input); pp.items.push({ id: `ITEMnew${pp.items.length}0000`, share_id: share, title: tpl.title, item_type: 'login', login: { email: tpl.email, username: tpl.username, password: tpl.password, urls: tpl.urls } }); return { code: 0, stdout: 'created' }; }
    return { code: 1, stderr: 'unknown' };
  };
  calls.length = 0;
  t = 0;
  s = await pm.connect('protonpass', { token: PAT });
  check('Proton Pass: the token signs in, its vault picked by itself', s.connected && s.vault?.id === 'SHAREjobs000==' && s.vault.name === 'Job sites', J(s));
  check('Proton Pass: the token only in its sign-in\'s variable; the session in Lumen\'s own folder, its key there too; a reason for the audit log', !argsOf('protonpass').includes('pst_') && calls.filter((c) => c.env.PROTON_PASS_PERSONAL_ACCESS_TOKEN).length === 1 && calls.every((c) => c.env.PROTON_PASS_SESSION_DIR === path.join(dir, PM.DIR_NAME, 'protonpass') && c.env.PROTON_PASS_KEY_PROVIDER === 'fs' && /Lumen/.test(c.env.PROTON_PASS_AGENT_REASON)));
  got = await pm.forSite('jobs.acme.com');
  check('Proton Pass: logins read with `item view` (the note skipped), matched to the site, the email as username', J(got) === J([{ id: 'ITEMone00001', username: 'sam@x.edu' }]) && pp.views === 1, J(got));
  t += 61000;
  await pm.forSite('jobs.acme.com');
  check('Proton Pass: each login is read once, not again a minute later', pp.views === 1, pp.views);
  check('Proton Pass: get reads the password', (await pm.get('ITEMone00001')).password === 'PP-acme-pw');
  await pm.save({ site: 'new.pp.com', url: 'https://new.pp.com/join', username: 'sam@x.edu', password: NEWPW });
  const ppNew = pp.items.at(-1);
  check('Proton Pass: save makes a login from a template on standard input (email, password, address), never an argument', ppNew.title === 'new.pp.com' && ppNew.login.email === 'sam@x.edu' && ppNew.login.password === NEWPW && J(ppNew.login.urls) === J(['https://new.pp.com/join']) && /--from-template -/.test(argsOf('protonpass')) && !argsOf('protonpass').includes(NEWPW), J(ppNew));
  pp.loggedIn = false; // the session ran out
  t += 61000;
  const logins0 = calls.filter((c) => c.args[0] === 'login').length;
  got = await pm.forSite('new.pp.com');
  check('Proton Pass: a session that ran out is made again with the token, and the call goes through', got.length === 1 && calls.filter((c) => c.args[0] === 'login').length === logins0 + 1, J(got));
  t += 101 * 60 * 1000;
  await pm.forSite('new.pp.com');
  check('Proton Pass: signed in again before its two hours are up', calls.filter((c) => c.args[0] === 'login').length === logins0 + 2);
  pm.disconnect();
  s = await pm.connect('protonpass', { token: 'pst_wrongwrongwrongwrongwrong::X' });
  check('Proton Pass: a token it refuses says so, nothing kept', s.error?.code === 'token' && !fs.existsSync(file), J(s));

  // ================= KeePassXC
  const kdbx = path.join(dir, 'jobs.kdbx');
  fs.writeFileSync(kdbx, 'KDBX');
  const DBPW = 'db-pass-phrase-1';
  const kp = { entries: [{ path: '/Internet/Acme', user: 'sam@x.edu', url: 'https://jobs.acme.com/login', pw: 'KP-acme-pw' }, { path: '/Internet/Other', user: 'sam@x.edu', url: 'https://acme.com.evil.test/', pw: 'nope' }] };
  handlers.keepassxc = (args, env2, input) => {
    const lines = String(input).split('\n');
    if (lines[0] !== DBPW) return { code: 1, stderr: 'Error while reading the database: Invalid credentials were provided, please try again.' };
    const [cmd] = args;
    const dbAt = args.indexOf(kdbx);
    const rest = args.slice(dbAt + 1);
    if (dbAt < 0 || !args.includes('-q')) return { code: 1, stderr: 'bad args' };
    if (cmd === 'ls') return { code: 0, stdout: 'Internet/\n' };
    if (cmd === 'search') { const hits = kp.entries.filter((x) => x.url.includes(rest[0]) || x.path.includes(rest[0])); return hits.length ? { code: 0, stdout: hits.map((x) => x.path).join('\n') } : { code: 1, stderr: 'No results for that search term.' }; }
    if (cmd === 'show') { const x = kp.entries.find((y) => y.path === rest[0]); if (!x) return { code: 1, stderr: 'Could not find entry' }; return { code: 0, stdout: args.includes('Password') ? (args.includes('-s') ? `${x.user}\n${x.pw}\n` : `${x.user}\nPROTECTED\n`) : `${x.user}\n${x.url}\n` }; }
    if (cmd === 'mkdir') return kp.group ? { code: 1, stderr: 'Group Lumen already exists!' } : ((kp.group = true), { code: 0 });
    if (cmd === 'add') { kp.entries.push({ path: rest[0], user: args[args.indexOf('-u') + 1], url: args[args.indexOf('--url') + 1], pw: lines[1] }); return { code: 0, stdout: 'Successfully added entry' }; }
    return { code: 1, stderr: 'unknown' };
  };
  calls.length = 0;
  s = await pm.connect('keepassxc', { database: path.join(dir, 'missing.kdbx'), password: DBPW });
  check('KeePassXC: a database file that isn\'t there is refused before the CLI runs', s.error?.code === 'bad-token' && calls.length === 0, J(s));
  s = await pm.connect('keepassxc', { database: kdbx, password: 'wrong' });
  check('KeePassXC: a wrong database password says so, nothing kept', s.error?.code === 'token' && !fs.existsSync(file), J(s));
  calls.length = 0; // (from here on, every call is with the right password)
  s = await pm.connect('keepassxc', { database: kdbx, password: DBPW });
  check('KeePassXC: the database opens; it is the vault', s.connected && s.vault?.name === 'jobs.kdbx', J(s));
  got = await pm.forSite('jobs.acme.com');
  check('KeePassXC: search, then each entry\'s URL checked: only the site\'s own login', J(got) === J([{ id: '/Internet/Acme', username: 'sam@x.edu' }]), J(got));
  check('KeePassXC: get shows the protected password (-s)', (await pm.get('/Internet/Acme')).password === 'KP-acme-pw');
  await pm.save({ site: 'new.kp.com', url: 'https://new.kp.com/join', username: 'sam@x.edu', password: NEWPW });
  const kpNew = kp.entries.at(-1);
  check('KeePassXC: save adds an entry in the Lumen group, the new password on standard input after the database\'s', kpNew.path === '/Lumen/new.kp.com (sam@x.edu)' && kpNew.pw === NEWPW && kpNew.url === 'https://new.kp.com/join' && kp.group === true, J(kpNew));
  check('KeePassXC: no password in any argument, the database password first on standard input', ![DBPW, NEWPW, 'KP-acme-pw'].some((x) => argsOf('keepassxc').includes(x)) && calls.filter((c) => c.bin.pre[0] === 'keepassxc').every((c) => c.input.startsWith(`${DBPW}\n`)));
  check('KeePassXC: the connection keeps the database password encrypted', !fs.readFileSync(file).toString('latin1').includes(DBPW));
  pm.disconnect();

  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
  if (failures) { console.log(`\n${failures} password manager check(s) failed.`); process.exit(1); }
  console.log('\nAll password manager checks passed.');
})().catch((err) => { console.log(err.stack); process.exit(1); });
