// ---------- [password managers] job-site logins in 1Password, Bitwarden, Proton Pass or KeePassXC ----------
// Saved passwords → Password manager. The user connects one outside password manager; then a Job applications automation set to
// "Sign in and make accounts for me" (features/passwords.js signInFor) signs in with that manager's logins first and saves the
// accounts it makes there (a strong password Lumen generates to fit the site's rules), so they are in the user's manager on every
// device. Lumen's own "strong password" suggestion also leaves a copy there.
//
// How: each manager's own command-line tool, installed only when the user presses Install on the card (winget on Windows, Homebrew on
// a Mac; install() below; never at Lumen's install or start), run with the connection's secret in its environment (or, for KeePassXC,
// on its standard input) and nothing else of the user's own setup:
//   1Password   `op`, a service account token (OP_SERVICE_ACCOUNT_TOKEN); the vaults the service account may use.
//   Bitwarden   `bw`, the account's personal API key (BW_CLIENTID / BW_CLIENTSECRET) and the master password once, to unlock: the
//               session key it gives back is kept, the master password never is. Its data folder is Lumen's own (BITWARDENCLI_APPDATA_DIR).
//   Proton Pass `pass-cli`, a personal access token; its session (two hours) lives in Lumen's own folder and is made again when it runs out.
//   KeePassXC   `keepassxc-cli`, a .kdbx file on this computer and its password (and key file, if any).
// A password goes to the tool on its standard input, never as an argument other programs could read.
//
// Kept away from the AI, like the vault: this module is used by features/passwords.js and the settings page's calls only. The
// connection (which manager, its secret, the vault) is kept encrypted with the OS (the same safeStorage cipher as passwords.bin) in
// <profile>/password-manager.bin, is never sent back to any page, and goes to no process but the manager's tool.
//
// createPasswordManagers({ file, dir, cipher, bin(id) -> { file, pre: [] } | null, exec?, installer?(id), now?, siteOf? }):
//   status(id?) -> { provider, cli, canInstall, connected, locked, vault, vaults, error, ... } (never a secret)
//   install(id)   connect(id, fields)   chooseVault(vaultId)   unlock(master)   disconnect()
//   connected() -> bool   name() -> '1Password' | ...   forSite(site) -> [{ id, username }]   get(id) -> { username, password }
//   save({ site, url, username, password }) -> { id }
//   (forSite / get / save throw an Error whose .code says why: 'no-cli', 'token', 'locked', 'timeout', 'rate', 'permission', 'failed')
const fs = require('fs');
const path = require('path');
const { spawn: hiddenSpawn } = require('../ai/cli-utils'); // (the hidden-spawn helper: no console window, never a shell)

const FILE_NAME = 'password-manager.bin';
const DIR_NAME = 'password-manager'; // <profile>/password-manager/<id>: the tools' own data (Bitwarden's cache, Proton's session)
const TIMEOUT_MS = 30000;
const LIST_MS = 60 * 1000; // a vault's logins are asked again after a minute (or after a save): service accounts have hourly limits
const SYNC_MS = 5 * 60 * 1000; // Bitwarden's local copy is synced at most this often
const PROTON_SESSION_MS = 100 * 60 * 1000; // a Proton Pass token session lasts two hours: signed in again before then
const MAX_OUT = 16 * 1024 * 1024;
const MAX_ITEMS = 2000;
const MAX_VIEWS = 300; // Proton Pass / KeePassXC: items read one by one, at most this many for a vault

const line = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
// An id the tools gave (a vault, an item, a KeePassXC entry path): passed as its own argument (no shell), but never one that starts
// like an option, and no control characters.
const cleanId = (v) => (typeof v === 'string' && v.length <= 300 && /^[A-Za-z0-9/]/.test(v) && !/[\u0000-\u001f\u007f]/.test(v) && !/\s$/.test(v) ? v : null);
const json = (text) => { try { return JSON.parse(text); } catch { return null; } };
// What a tool said, made safe to show: never a secret, one short line.
const said = (text) => line(String(text || '')
  .replace(/ops_[A-Za-z0-9_\-.=+/]+/g, 'ops_…').replace(/pst_\S+/g, 'pst_…').replace(/user\.[0-9a-f-]{36}/gi, 'user.…')
  .replace(/^\[ERROR\]\s*\S+\s+\S+\s*/, ''), 240);
const errorOf = (code, text = '') => Object.assign(new Error(text || code), { code });

// ---- running a tool

// Runs a tool once. -> { code, stdout, stderr, timedOut, missing }
function execTool({ file, pre = [] }, args, { env, input = null, timeout = TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let child;
    try { child = hiddenSpawn(file, [...pre, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] }); } catch (err) { resolve({ code: -1, stdout: '', stderr: String(err?.message || err), missing: err?.code === 'ENOENT' }); return; }
    const out = [];
    const errs = [];
    let size = 0;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch { /* gone */ } }, timeout);
    child.stdout.on('data', (c) => { size += c.length; if (size <= MAX_OUT) out.push(c); });
    child.stderr.on('data', (c) => { if (errs.length < 64) errs.push(c); });
    child.on('error', (err) => { clearTimeout(timer); resolve({ code: -1, stdout: '', stderr: String(err?.message || err), missing: err?.code === 'ENOENT' }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(errs).toString('utf8'), timedOut }); });
    child.stdin.on('error', () => { /* it exited early: its exit code says why */ });
    child.stdin.end(input == null ? '' : String(input));
  });
}

// Why a tool failed, from its exit and what it wrote. -> 'no-cli' | 'token' | 'locked' | 'timeout' | 'rate' | 'permission' | 'failed'
function whyFailed(r) {
  if (r?.missing) return 'no-cli';
  if (r?.timedOut) return 'timeout';
  const err = `${r?.stderr || ''}\n${r?.code ? r?.stdout || '' : ''}`;
  if (/rate limit|too many requests|429/i.test(err)) return 'rate';
  if (/vault is locked|not logged in|not currently signed in|requires an authenticated client|session.*(expired|invalid)|you are not logged/i.test(err)) return 'locked';
  if (/invalid.*token|token.*invalid|unauthori[sz]ed|authentication|401|invalid_client|client_id or client_secret|invalid master password|invalid credentials|wrong password|HMAC mismatch|key file|failed to (decode|parse).*token|service account.*(deleted|disabled|expired)/i.test(err)) return 'token';
  if (/permission|forbidden|403|not allowed|isn.t a vault|no vault|access denied/i.test(err)) return 'permission';
  return 'failed';
}

// The environment a tool runs in: what a process needs to start on this OS, and the connection's own variables. Nothing else of
// the user's, so their own 1Password app sign-in, Bitwarden session or Proton keyring is never used.
function baseEnv(env = process.env, platform = process.platform) {
  const keep = platform === 'win32'
    ? ['SystemRoot', 'SYSTEMROOT', 'windir', 'PATH', 'Path', 'PATHEXT', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'HOMEDRIVE', 'HOMEPATH', 'ProgramData', 'ProgramFiles', 'COMPUTERNAME']
    : ['PATH', 'HOME', 'TMPDIR', 'USER', 'LANG', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME'];
  const out = {};
  for (const k of keep) if (env[k] !== undefined) out[k] = env[k];
  return out;
}
const opEnv = (token, env = process.env, platform = process.platform) => ({ ...baseEnv(env, platform), OP_SERVICE_ACCOUNT_TOKEN: token, OP_BIOMETRIC_UNLOCK_ENABLED: 'false', OP_FORMAT: 'json' });

// ---- the managers

// The site an address belongs to, as passwords.js siteOf makes them (an address with no scheme is https).
function siteOfUrl(href, siteOf) {
  const raw = String(href || '').trim();
  if (!raw) return '';
  try { return siteOf(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return ''; }
}
const sitesOf = (urls, siteOf) => [...new Set((Array.isArray(urls) ? urls : []).map((u) => siteOfUrl(typeof u === 'string' ? u : u?.href || u?.uri || u?.url, siteOf)).filter(Boolean))];

// 1Password: `op item list --categories Login` -> [{ id, username, sites }]
function parseOpList(text, siteOf) {
  const items = json(text);
  if (!Array.isArray(items)) return [];
  return items.slice(0, MAX_ITEMS).filter((i) => cleanId(i?.id)).map((i) => ({ id: i.id, username: line(i.additional_information, 512), sites: sitesOf(i.urls, siteOf) }));
}
// `op item get --reveal` -> { username, password } (the Login's built-in fields: by purpose, else by id)
function parseOpItem(text) {
  const item = json(text);
  const fields = Array.isArray(item?.fields) ? item.fields : [];
  const pick = (purpose, id) => fields.find((f) => f?.purpose === purpose) || fields.find((f) => f?.id === id);
  const username = String(pick('USERNAME', 'username')?.value ?? '');
  const password = String(pick('PASSWORD', 'password')?.value ?? '');
  return password ? { username, password } : null;
}
// The item template `op item create -` reads on its standard input: the password goes here, never in an argument.
function opTemplate({ username, password }) {
  return JSON.stringify({
    category: 'LOGIN',
    fields: [
      { id: 'username', type: 'STRING', purpose: 'USERNAME', label: 'username', value: String(username || '') },
      { id: 'password', type: 'CONCEALED', purpose: 'PASSWORD', label: 'password', value: String(password || '') },
    ],
  });
}
const parseVaults = (text, idKey = 'id') => {
  const v = json(text);
  const list = Array.isArray(v) ? v : Array.isArray(v?.vaults) ? v.vaults : [];
  return list.map((x) => ({ id: cleanId(x?.[idKey] ?? x?.id), name: line(x?.name ?? x?.title, 120) })).filter((x) => x.id).map((x) => ({ id: x.id, name: x.name || x.id })).slice(0, 200);
};
// Bitwarden: `bw list items` -> [{ id, username, sites }] (login items of the user's own vault; the passwords in the answer are dropped)
function parseBwList(text, siteOf) {
  const items = json(text);
  if (!Array.isArray(items)) return [];
  return items.slice(0, MAX_ITEMS).filter((i) => i?.type === 1 && cleanId(i.id) && !i.organizationId && !i.deletedDate)
    .map((i) => ({ id: i.id, username: line(i.login?.username, 512), sites: sitesOf((i.login?.uris || []).map((u) => u?.uri), siteOf) }));
}
const parseBwItem = (text) => { const i = json(text); const password = String(i?.login?.password ?? ''); return password ? { username: String(i.login.username ?? ''), password } : null; };
const bwItem = ({ site, url, username, password }) => JSON.stringify({
  type: 1, name: line(site, 200), notes: 'Made by Lumen for a job application.', favorite: false, folderId: null, organizationId: null, collectionIds: [], fields: [], reprompt: 0,
  login: { username: String(username || ''), password: String(password || ''), totp: null, uris: [{ match: null, uri: url }] },
});
// Proton Pass: `item view --output json` -> { username, password, sites } (the login may sit under content.content.Login)
function parseProtonItem(text, siteOf) {
  const j = json(text);
  const item = j?.item || j;
  const c = item?.content || {};
  const login = c.content?.Login || c.content?.login || c.Login || c.login || item?.Login || null;
  if (!login) return null;
  return { username: String(login.username || login.email || ''), password: String(login.password || ''), sites: sitesOf(login.urls, siteOf) };
}
const parseProtonList = (text) => { const j = json(text); return (Array.isArray(j?.items) ? j.items : Array.isArray(j) ? j : []).filter((i) => cleanId(i?.id) && (!i.item_type || /login/i.test(i.item_type)) && (!i.state || /active/i.test(i.state))).map((i) => i.id).slice(0, MAX_ITEMS); };
// KeePassXC: `show -a UserName -a URL` / `-a Password` print one attribute a line.
const kpLines = (text) => String(text || '').replace(/\r/g, '').split('\n');

const PROVIDERS = {
  onepassword: {
    id: 'onepassword', name: '1Password', exe: 'op',
    winget: 'AgileBits.1Password.CLI', brew: ['install', '1password-cli'],
    dirs: (env, platform) => (platform === 'win32' ? [env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean).map((pf) => path.join(pf, '1Password CLI')) : []),
    help: 'https://developer.1password.com/docs/service-accounts/get-started/',
    cliHelp: 'https://developer.1password.com/docs/cli/get-started/',
    fields: ['token'],
    clean: (f) => { const token = String(f?.token ?? '').trim(); return /^ops_[A-Za-z0-9_\-.=+/]{20,8000}$/.test(token) ? { secret: { token } } : null; },
    env: (secret) => ({ OP_SERVICE_ACCOUNT_TOKEN: secret.token, OP_BIOMETRIC_UNLOCK_ENABLED: 'false', OP_FORMAT: 'json' }),
    async open(run) { return { vaults: parseVaults(await run(['vault', 'list', '--format', 'json'])) }; },
    async list(run, vault, ctx) { return parseOpList(await run(['item', 'list', '--vault', vault.id, '--categories', 'Login', '--format', 'json']), ctx.siteOf); },
    async get(run, vault, id) { return parseOpItem(await run(['item', 'get', id, '--vault', vault.id, '--reveal', '--format', 'json'])); },
    async byName(run, vault, name) { return parseOpItem(await run(['item', 'get', name, '--vault', vault.id, '--reveal', '--format', 'json'])); }, // (op takes a title for the id)
    async create(run, vault, login) {
      const out = await run(['item', 'create', '--vault', vault.id, '--title', line(login.site, 200), '--url', login.url.slice(0, 2000), '--tags', 'Lumen', '--format', 'json', '-'], { input: opTemplate(login) });
      return { id: cleanId(json(out)?.id) || '' };
    },
  },
  bitwarden: {
    id: 'bitwarden', name: 'Bitwarden', exe: 'bw',
    winget: 'Bitwarden.CLI', brew: ['install', 'bitwarden-cli'],
    dirs: () => [],
    help: 'https://bitwarden.com/help/personal-api-key/',
    cliHelp: 'https://bitwarden.com/help/cli/',
    fields: ['clientId', 'clientSecret', 'master', 'server'],
    clean: (f) => {
      const clientId = String(f?.clientId ?? '').trim();
      const clientSecret = String(f?.clientSecret ?? '').trim();
      const server = String(f?.server ?? '').trim().replace(/\/+$/, '');
      const master = typeof f?.master === 'string' ? f.master : '';
      if (!/^user\.[0-9a-f-]{36}$/i.test(clientId) || !/^[A-Za-z0-9]{20,200}$/.test(clientSecret) || !master || master.length > 1024) return null;
      if (server && !/^https:\/\/[^\s/]+(\/[^\s]*)?$/i.test(server)) return null;
      return { secret: { clientId, clientSecret, server }, master };
    },
    env: (secret, ctx) => ({ BITWARDENCLI_APPDATA_DIR: ctx.dir, ...(ctx.session ? { BW_SESSION: ctx.session } : {}) }),
    // Signs in with the API key (no two-step prompt), then unlocks with the master password once: the session key comes back.
    async open(run, secret, ctx, { master }) {
      if (secret.server) { try { await run(['config', 'server', secret.server]); } catch { /* signed in already: kept */ } }
      try { await run(['login', '--apikey', '--nointeraction'], { env: { BW_CLIENTID: secret.clientId, BW_CLIENTSECRET: secret.clientSecret } }); } catch (err) { if (!/already logged in/i.test(err.message)) throw err; }
      const session = await this.unlock(run, master);
      return { session, vaults: [{ id: 'personal', name: 'My vault' }] };
    },
    async unlock(run, master) {
      let out;
      try { out = await run(['unlock', '--passwordenv', 'BW_MASTER_PASSWORD', '--raw', '--nointeraction'], { env: { BW_MASTER_PASSWORD: master }, session: null }); } catch (err) { throw err.code === 'locked' || /master password/i.test(err.message) ? errorOf('bad-master') : err; }
      const session = String(out || '').trim();
      if (!/^[A-Za-z0-9+/=_-]{20,400}$/.test(session)) throw errorOf('failed', 'Bitwarden gave no session key');
      return session;
    },
    async list(run, vault, ctx) {
      if (!ctx.synced || ctx.now() - ctx.synced > SYNC_MS) { try { await run(['sync', '--nointeraction']); ctx.synced = ctx.now(); } catch (err) { if (err.code !== 'failed') throw err; } }
      return parseBwList(await run(['list', 'items', '--nointeraction']), ctx.siteOf);
    },
    async get(run, vault, id) { return parseBwItem(await run(['get', 'item', id, '--nointeraction'])); },
    async byName(run, vault, name) { return parseBwItem(await run(['get', 'item', name, '--nointeraction'])); }, // (bw searches by name; several hits is an error)
    async create(run, vault, login) {
      const out = await run(['create', 'item', '--nointeraction'], { input: Buffer.from(bwItem(login), 'utf8').toString('base64') });
      return { id: cleanId(json(out)?.id) || '' };
    },
  },
  protonpass: {
    id: 'protonpass', name: 'Proton Pass', exe: 'pass-cli',
    winget: 'Proton.ProtonPass.CLI', brew: ['install', 'protonpass/tap/pass-cli'],
    dirs: () => [],
    help: 'https://protonpass.github.io/pass-cli/commands/login/',
    cliHelp: 'https://protonpass.github.io/pass-cli/get-started/installation/',
    fields: ['token'],
    clean: (f) => { const token = String(f?.token ?? '').trim(); return /^pst_\S{20,4000}$/.test(token) ? { secret: { token } } : null; },
    env: (secret, ctx) => ({ PROTON_PASS_SESSION_DIR: ctx.dir, PROTON_PASS_KEY_PROVIDER: 'fs', PROTON_PASS_AGENT_REASON: 'Lumen: a sign-in or new account for a job application' }),
    async login(run, secret, ctx) { await run(['login'], { env: { PROTON_PASS_PERSONAL_ACCESS_TOKEN: secret.token } }); ctx.loggedIn = ctx.now(); },
    async open(run, secret, ctx) { await this.login(run, secret, ctx); return { vaults: parseVaults(await run(['vault', 'list', '--output', 'json']), 'share_id') }; },
    // `item list` names the logins (no addresses): each one is read once with `item view`; what it says, bar the password, is kept.
    async list(run, vault, ctx) {
      const ids = parseProtonList(await run(['item', 'list', '--share-id', vault.id, '--filter-type', 'login', '--output', 'json'])).slice(0, MAX_VIEWS);
      const seen = ctx.items || (ctx.items = new Map());
      const out = [];
      for (const id of ids) {
        if (!seen.has(id)) { const it = parseProtonItem(await run(['item', 'view', '--share-id', vault.id, '--item-id', id, '--output', 'json']), ctx.siteOf); seen.set(id, it ? { username: line(it.username, 512), sites: it.sites } : null); }
        const it = seen.get(id);
        if (it) out.push({ id, ...it });
      }
      return out;
    },
    async get(run, vault, id, ctx) { const it = parseProtonItem(await run(['item', 'view', '--share-id', vault.id, '--item-id', id, '--output', 'json']), ctx.siteOf); return it?.password ? { username: it.username, password: it.password } : null; },
    async create(run, vault, login, ctx) {
      const email = /@/.test(login.username) ? login.username : '';
      await run(['item', 'create', 'login', '--share-id', vault.id, '--from-template', '-'], { input: JSON.stringify({ title: line(login.site, 200), username: email ? '' : login.username, email, password: login.password, urls: [login.url] }) });
      ctx.items?.clear();
      return { id: '' };
    },
  },
  keepassxc: {
    id: 'keepassxc', name: 'KeePassXC', exe: 'keepassxc-cli',
    winget: 'KeePassXCTeam.KeePassXC', brew: ['install', '--cask', 'keepassxc'],
    dirs: (env, platform) => (platform === 'win32' ? [env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean).map((pf) => path.join(pf, 'KeePassXC')) : platform === 'darwin' ? ['/Applications/KeePassXC.app/Contents/MacOS'] : []),
    help: 'https://keepassxc.org/docs/KeePassXC_UserGuide#_command_line_tool',
    cliHelp: 'https://keepassxc.org/download/',
    fields: ['database', 'password', 'keyFile'],
    clean: (f, { exists = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } } } = {}) => {
      const database = String(f?.database ?? '').trim();
      const keyFile = String(f?.keyFile ?? '').trim();
      const password = typeof f?.password === 'string' ? f.password : '';
      if (!path.isAbsolute(database) || !/\.kdbx$/i.test(database) || !exists(database)) return null;
      if (keyFile && (!path.isAbsolute(keyFile) || !exists(keyFile))) return null;
      if ((!password && !keyFile) || password.length > 1024 || /[\r\n]/.test(password)) return null;
      return { secret: { database, keyFile, password } };
    },
    env: () => ({}),
    // Every command: its options, then the database and what follows it; the database's password is the first line of standard input
    // (-q: no prompt printed).
    args: (secret, command, opts = [], rest = []) => [command, '-q', ...(secret.keyFile ? ['-k', secret.keyFile] : []), ...(secret.password ? [] : ['--no-password']), ...opts, secret.database, ...rest],
    input: (secret, more = []) => `${[...(secret.password ? [secret.password] : []), ...more].join('\n')}\n`,
    async open(run, secret) { await run(this.args(secret, 'ls'), { input: this.input(secret) }); return { vaults: [{ id: 'database', name: path.basename(secret.database) }] }; },
    // `search` finds entries that mention the site anywhere; each is read and kept only if its URL is the site's.
    async find(run, vault, site, ctx) {
      const s = ctx.secret;
      let found;
      try { found = await run(this.args(s, 'search', [], [site.replace(/:\d+$/, '')]), { input: this.input(s) }); } catch (err) { if (/no results/i.test(err.message)) return []; throw err; }
      const out = [];
      for (const p of kpLines(found).map((l) => l.trim()).filter((l) => l.startsWith('/')).slice(0, 50)) {
        const [username = '', url = ''] = kpLines(await run(this.args(s, 'show', ['-a', 'UserName', '-a', 'URL'], [p]), { input: this.input(s) }));
        if (siteOfUrl(url, ctx.siteOf) === site) out.push({ id: p, username: line(username, 512) });
      }
      return out;
    },
    async get(run, vault, id, ctx) {
      const s = ctx.secret;
      const [username = '', password = ''] = kpLines(await run(this.args(s, 'show', ['-s', '-a', 'UserName', '-a', 'Password'], [id]), { input: this.input(s) }));
      return password ? { username, password } : null;
    },
    async create(run, vault, login, ctx) {
      const s = ctx.secret;
      try { await run(this.args(s, 'mkdir', [], ['Lumen']), { input: this.input(s) }); } catch { /* the group is there */ }
      const entry = `/Lumen/${line(`${login.site} (${login.username})`, 200).replace(/\//g, '-')}`;
      // -p: the entry's password is asked for, after the database's: both on standard input (twice, for a version that asks again)
      await run(this.args(s, 'add', ['-u', login.username, '--url', login.url.slice(0, 2000), '-p'], [entry]), { input: this.input(s, [login.password, login.password]) });
      return { id: entry };
    },
  },
};
const IDS = Object.keys(PROVIDERS);

// Where a manager's tool is: on PATH, or where its installers put it (a Lumen started before `winget install` has the old PATH).
function findBin(id, { env = process.env, platform = process.platform, exists = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } } } = {}) {
  const p = PROVIDERS[id];
  if (!p) return null;
  const name = platform === 'win32' ? `${p.exe}.exe` : p.exe;
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || '';
    if (local) {
      dirs.push(path.join(local, 'Microsoft', 'WinGet', 'Links'));
      try { for (const d of fs.readdirSync(path.join(local, 'Microsoft', 'WinGet', 'Packages'))) if (d.toLowerCase().startsWith(`${p.winget.toLowerCase()}_`)) dirs.push(path.join(local, 'Microsoft', 'WinGet', 'Packages', d)); } catch { /* no winget packages */ }
    }
  } else dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin');
  dirs.push(...p.dirs(env, platform));
  for (const d of dirs) { const f = path.join(d, name); if (exists(f)) return f; }
  return null;
}
const findOp = (opts) => findBin('onepassword', opts);

// How a manager's tool gets installed when the user presses Install: its maker's winget package (signed, its hash checked by winget)
// on Windows; Homebrew on a Mac with Homebrew. -> { file, args } | null (no installer here: the card links the maker's instructions)
function installerFor(id = 'onepassword', { env = process.env, platform = process.platform, exists = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } } } = {}) {
  const p = PROVIDERS[id];
  if (!p) return null;
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || '';
    const winget = [local && path.join(local, 'Microsoft', 'WindowsApps', 'winget.exe'), ...String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean).map((d) => path.join(d, 'winget.exe'))].find((f) => f && exists(f));
    return winget && p.winget ? { file: winget, args: ['install', '--id', p.winget, '--exact', '--source', 'winget', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity', '--silent'] } : null;
  }
  if (platform === 'darwin') {
    const brew = ['/opt/homebrew/bin/brew', '/usr/local/bin/brew'].find((f) => exists(f));
    return brew && p.brew ? { file: brew, args: [...p.brew] } : null;
  }
  return null;
}

// ---- the runtime
function createPasswordManagers({ file, dir = path.join(path.dirname(file), DIR_NAME), cipher, bin, exec = execTool, installer = (id) => installerFor(id), now = () => Date.now(), siteOf = require('./passwords').siteOf, clean = {} }) {
  let state = null; // { provider, secret, session, vault, vaults } once read
  let broken = null;
  let lastError = null;
  let ctx = null; // the connected manager's in-memory working state (lists, Proton's sign-in time, Bitwarden's last sync)
  const lists = new Map(); // key -> { at, items }
  const installing = new Map(); // id -> promise

  function load() {
    if (state) return state;
    if (broken) throw new Error(broken);
    let buf;
    try { buf = fs.readFileSync(file); } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
    if (!cipher.available()) throw new Error('OS encryption is unavailable');
    try {
      const d = JSON.parse(cipher.decrypt(buf));
      if (!PROVIDERS[d?.provider] || !d.secret || typeof d.secret !== 'object') throw new Error('bad');
      state = { provider: d.provider, secret: d.secret, session: typeof d.session === 'string' ? d.session : null, vault: d.vault && cleanId(d.vault.id) ? { id: d.vault.id, name: line(d.vault.name, 120) } : null, vaults: Array.isArray(d.vaults) ? d.vaults.filter((x) => cleanId(x?.id)).map((x) => ({ id: x.id, name: line(x.name, 120) })) : [] };
    } catch {
      broken = 'The password manager connection could not be decrypted (the OS key may have changed). Disconnect and connect again.';
      throw new Error(broken);
    }
    return state;
  }
  function persist(next) {
    if (!cipher.available()) throw new Error('OS encryption is unavailable');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, cipher.encrypt(JSON.stringify({ version: 2, ...next })));
    fs.renameSync(tmp, file);
    state = next;
    broken = null;
  }
  const where = (id) => { try { return bin(id); } catch { return null; } };
  const toolDir = (id) => path.join(dir, id);
  const workFor = (s) => { if (!ctx || ctx.provider !== s.provider) ctx = { provider: s.provider, now, siteOf, secret: s.secret }; ctx.secret = s.secret; ctx.session = s.session; ctx.dir = toolDir(s.provider); return ctx; };

  // A runner for one manager: its tool, the base environment and the connection's variables. opts.env adds variables for one call.
  function runner(id, secret, work) {
    const p = PROVIDERS[id];
    return async (args, opts = {}) => {
      const b = where(id);
      if (!b) throw errorOf('no-cli', `${p.name} CLI not found`);
      try { fs.mkdirSync(work.dir, { recursive: true }); } catch { /* the tool says */ }
      const session = opts.session === undefined ? work.session : opts.session;
      const r = await exec(b, args, { env: { ...baseEnv(), ...p.env(secret, { ...work, session }), ...(opts.env || {}) }, input: opts.input ?? null });
      if (r.code === 0 && !r.timedOut) return r.stdout;
      throw errorOf(whyFailed(r), said(r.stderr || r.stdout) || `${p.exe} failed`);
    };
  }
  const fail = (err) => { lastError = { code: err.code || 'failed', text: ['failed', 'permission', 'install'].includes(err.code) ? said(err.message) : '', at: now() }; return lastError; };

  function status(id) {
    let s = null;
    let error = null;
    try { s = load(); } catch (err) { error = { code: 'unreadable', text: err.message }; }
    const provider = s?.provider || (PROVIDERS[id] ? id : null);
    const p = PROVIDERS[provider];
    return {
      provider, name: p?.name || '', providers: IDS.map((k) => ({ id: k, name: PROVIDERS[k].name })),
      fields: p?.fields || [],
      cli: provider ? Boolean(where(provider)) : false,
      canInstall: provider ? !where(provider) && Boolean(installer(provider)) : false,
      installing: provider ? installing.has(provider) : false,
      connected: Boolean(s?.secret && s.vault),
      locked: Boolean(s?.vault && s.provider === 'bitwarden' && !s.session),
      vault: s?.vault || null,
      vaults: s && !s.vault ? s.vaults : [],
      error: error || lastError,
      encryption: cipher.available(),
      help: p?.help || '', cliHelp: p?.cliHelp || '',
    };
  }

  // Install: only on the user's press, and only while the tool isn't there. Several minutes at most (winget downloads it).
  function install(id) {
    if (!PROVIDERS[id]) return Promise.resolve({ ...status(), error: { code: 'failed' } });
    if (where(id)) return Promise.resolve(status(id));
    if (installing.has(id)) return installing.get(id);
    const how = installer(id);
    if (!how) return Promise.resolve({ ...status(id), error: { code: 'no-installer' } });
    const p = exec({ file: how.file, pre: [] }, how.args, { env: process.env, timeout: 10 * 60 * 1000 }).then((r) => {
      installing.delete(id);
      if (where(id)) { lastError = null; return status(id); }
      return { ...status(id), error: { code: r.timedOut ? 'timeout' : 'install', text: said(r.stderr || r.stdout) } };
    });
    installing.set(id, p);
    return p;
  }

  async function connect(id, fields) {
    const p = PROVIDERS[id];
    if (!p) return { ...status(), error: { code: 'failed' } };
    try { if (load()?.vault) return { ...status(), error: { code: 'connected' } }; } catch { /* unreadable: a new connection replaces it */ }
    const got = p.clean(fields, clean);
    if (!got) return { ...status(id), error: { code: 'bad-token' } };
    if (!cipher.available()) return { ...status(id), error: { code: 'encryption' } };
    if (!where(id)) return { ...status(id), error: { code: 'no-cli' } };
    const work = { provider: id, now, siteOf, secret: got.secret, dir: toolDir(id), session: null };
    let opened;
    try { opened = await p.open(runner(id, got.secret, work), got.secret, work, { master: got.master }); } catch (err) { return { ...status(id), error: fail(err) }; }
    const vaults = opened.vaults || [];
    if (!vaults.length) return { ...status(id), error: { code: 'no-vault' } };
    lastError = null;
    lists.clear();
    ctx = work;
    persist({ provider: id, secret: got.secret, session: opened.session || null, vault: vaults.length === 1 ? vaults[0] : null, vaults: vaults.length === 1 ? [] : vaults });
    return status(id);
  }
  function chooseVault(vaultId) {
    let s;
    try { s = load(); } catch (err) { return { ...status(), error: { code: 'unreadable', text: err.message } }; }
    const v = s?.vaults.find((x) => x.id === vaultId) || (s?.vault?.id === vaultId ? s.vault : null);
    if (!v) return { ...status(), error: { code: 'no-vault' } };
    persist({ ...s, vault: v, vaults: [] });
    lists.clear();
    return status();
  }
  // Bitwarden: the master password, once more, when its session ran out (a lock, a sign-out on another device).
  async function unlock(master) {
    let s;
    try { s = load(); } catch (err) { return { ...status(), error: { code: 'unreadable', text: err.message } }; }
    if (s?.provider !== 'bitwarden' || typeof master !== 'string' || !master) return { ...status(), error: { code: 'bad-token' } };
    const work = workFor(s);
    try { persist({ ...s, session: await PROVIDERS.bitwarden.unlock(runner('bitwarden', s.secret, work), master) }); } catch (err) { return { ...status(), error: fail(err) }; }
    lastError = null;
    return status();
  }
  function disconnect() {
    try { fs.rmSync(file, { force: true }); } catch { /* gone */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the tools' own data: gone with it */ }
    state = null;
    broken = null;
    lastError = null;
    ctx = null;
    lists.clear();
    return status();
  }
  const connected = () => { try { const s = load(); return Boolean(s?.secret && s.vault); } catch { return false; } };
  function need() {
    const s = load();
    if (!s?.secret || !s.vault) throw errorOf('off', 'No password manager is connected');
    if (s.provider === 'bitwarden' && !s.session) throw errorOf('locked', 'Bitwarden is locked');
    return s;
  }
  // One call to the manager, with what each needs first: Proton Pass signed in again before its session runs out (and once more if it
  // had), Bitwarden's lost session forgotten so the card asks for the master password.
  async function call(fn) {
    const s = need();
    const p = PROVIDERS[s.provider];
    const work = workFor(s);
    const run = runner(s.provider, s.secret, work);
    try {
      if (p.login && (!work.loggedIn || now() - work.loggedIn > PROTON_SESSION_MS)) await p.login(run, s.secret, work);
      try { return await fn(p, run, s, work); } catch (err) {
        if (err.code === 'locked' && p.login) { await p.login(run, s.secret, work); return await fn(p, run, s, work); }
        throw err;
      }
    } catch (err) {
      // Only Bitwarden locks (its master password). For the others "not logged in" after a fresh login means the token or key was refused:
      // the user makes a new one, so the card and the AI say that, not "unlock it" (1Password's app being unlocked changes nothing here).
      if (err.code === 'locked' && s.provider !== 'bitwarden') err.code = 'token';
      if (err.code === 'locked' && s.provider === 'bitwarden') { try { persist({ ...s, session: null }); } catch { /* the card says */ } }
      fail(err);
      throw err;
    }
  }
  async function forSite(site) {
    return call(async (p, run, s, work) => {
      const key = `${s.provider}:${s.vault.id}${p.find ? `:${site}` : ''}`;
      const hit = lists.get(key);
      let items = hit && now() - hit.at < LIST_MS ? hit.items : null;
      if (!items) { items = p.find ? await p.find(run, s.vault, site, work) : await p.list(run, s.vault, work); lists.set(key, { at: now(), items }); }
      lastError = null;
      return (p.find ? items : items.filter((i) => i.sites.includes(site))).map((i) => ({ id: i.id, username: i.username }));
    });
  }
  async function get(id) {
    if (!cleanId(id)) throw errorOf('failed', 'Unknown item');
    return call(async (p, run, s, work) => {
      const item = await p.get(run, s.vault, id, work);
      if (!item?.password) throw errorOf('failed', 'That login has no password');
      return item;
    });
  }
  // [AI sign-in] An item the user named for new accounts ("my internship password"), by its title: { username, password }. Only the managers
  // whose CLI looks an item up by name (1Password, Bitwarden). The name is the user's words: never one that reads as an option.
  async function byName(raw) {
    const name = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!name || name.length > 200 || /^-/.test(name) || /[\u0000-\u001f\u007f]/.test(name)) throw errorOf('failed', 'Not an item name');
    return call(async (p, run, s, work) => {
      if (!p.byName) throw errorOf('failed', `${p.name} can’t look an item up by its name`);
      const item = await p.byName(run, s.vault, name, work);
      if (!item?.password) throw errorOf('failed', `No item named “${name}” with a password`);
      lastError = null;
      return item;
    });
  }
  async function save({ site, url, username, password }) {
    const address = /^https?:\/\//i.test(String(url || '')) ? String(url) : `https://${site}/`;
    return call(async (p, run, s, work) => {
      const out = await p.create(run, s.vault, { site, url: address, username: String(username || ''), password: String(password || '') }, work);
      for (const k of [...lists.keys()]) if (k.startsWith(`${s.provider}:`)) lists.delete(k);
      lastError = null;
      return out;
    });
  }
  const name = () => { try { return PROVIDERS[load()?.provider]?.name || ''; } catch { return ''; } };

  return { status, install, connect, chooseVault, unlock, disconnect, connected, forSite, get, byName, save, name, vaultName: () => { try { return load()?.vault?.name || ''; } catch { return ''; } } };
}

module.exports = {
  createPasswordManagers, PROVIDERS, IDS, findBin, findOp, installerFor, execTool, baseEnv, opEnv, whyFailed, said, cleanId,
  parseOpList, parseOpItem, opTemplate, parseVaults, parseBwList, parseBwItem, bwItem, parseProtonItem, parseProtonList,
  FILE_NAME, DIR_NAME,
};
