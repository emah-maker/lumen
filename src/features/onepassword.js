// ---------- [1password] job-site logins in a 1Password vault, through a service account ----------
// Saved passwords → 1Password. The user makes a 1Password service account with read and write access to one vault (say "Job
// sites"; 1Password never lets one into the built-in Personal or Private vault) and pastes its token here once. Then a Job
// applications automation set to "Sign in and make accounts for me" (features/passwords.js signInFor) signs in with that vault's
// logins first, and saves the accounts it makes there, so they are in 1Password on every device.
//
// How: 1Password's own command-line tool, `op`, installed only when the user asks for it (the card's Install button: winget on
// Windows, Homebrew on a Mac; install() below; never at Lumen's install or start), run with the token
// in OP_SERVICE_ACCOUNT_TOKEN and nothing else of the user's 1Password setup (no desktop-app unlock, no other account). Not the
// JavaScript SDK: it is a 15 MB WebAssembly core every install would carry for one opt-in feature. A password goes to `op` on
// its standard input (an item template), never as an argument other programs could read.
//
// Kept away from the AI, like the vault: this module is used by features/passwords.js and the settings page's calls only. The
// token is kept encrypted with the OS (the same safeStorage cipher as passwords.bin) in <profile>/onepassword.bin, is never sent
// back to any page, and goes to no process but `op`. 1Password's servers get only what `op` sends them.
//
// createOnePassword({ file, cipher, bin() -> { file, pre: [] } | null, exec?, now? }):
//   status() -> { cli, connected, vault: { id, name } | null, vaults: [{ id, name }] (while one is to be chosen), error }
//   connect(token) -> status | { error }   chooseVault(id) -> status | { error }   disconnect() -> status
//   forSite(site) -> [{ id, username }]   get(id) -> { username, password }   save({ site, url, username, password }) -> { id }
//   (forSite / get / save throw an Error whose .code says why: 'no-cli', 'token', 'timeout', 'rate', 'permission', 'failed')
const fs = require('fs');
const path = require('path');
const { spawn: hiddenSpawn } = require('../ai/cli-utils'); // (the hidden-spawn helper: no console window, never a shell)

const FILE_NAME = 'onepassword.bin';
const TIMEOUT_MS = 20000;
const LIST_MS = 60 * 1000; // a vault's list is asked again after a minute (or after a save): service accounts have hourly limits
const MAX_OUT = 8 * 1024 * 1024;
const MAX_ITEMS = 2000;
const HELP_URL = 'https://developer.1password.com/docs/service-accounts/get-started/';
const CLI_URL = 'https://developer.1password.com/docs/cli/get-started/';

// A service account token: "ops_" and a long base64url-ish string. Anything else is refused before `op` is run.
const cleanToken = (v) => { const s = String(v ?? '').trim(); return /^ops_[A-Za-z0-9_\-.=+/]{20,8000}$/.test(s) ? s : null; };
const cleanOpId = (v) => (typeof v === 'string' && /^[a-z0-9]{10,64}$/i.test(v) ? v : null);
const line = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
// What `op` said, made safe to show: never a token, one short line.
const said = (text) => line(String(text || '').replace(/ops_[A-Za-z0-9_\-.=+/]+/g, 'ops_…').replace(/^\[ERROR\]\s*\S+\s+\S+\s*/, ''), 240);

// Why `op` failed, from its exit and what it wrote. -> 'no-cli' | 'token' | 'timeout' | 'rate' | 'permission' | 'failed'
function whyFailed(r) {
  if (r?.missing) return 'no-cli';
  if (r?.timedOut) return 'timeout';
  const err = String(r?.stderr || '');
  if (/rate limit|too many requests|429/i.test(err)) return 'rate';
  if (/invalid.*token|token.*invalid|unauthori[sz]ed|authentication|401|service account.*(deleted|disabled|expired)|failed to (decode|parse).*token/i.test(err)) return 'token';
  if (/permission|forbidden|403|not allowed|isn.t a vault|no vault|access/i.test(err)) return 'permission';
  return 'failed';
}

// The environment `op` runs in: what a process needs to start on this OS, and the token. Nothing else of the user's, so an
// OP_SESSION, OP_ACCOUNT or desktop-app unlock of theirs is never used and no Windows Hello / Touch ID prompt appears.
function opEnv(token, env = process.env, platform = process.platform) {
  const keep = platform === 'win32'
    ? ['SystemRoot', 'SYSTEMROOT', 'windir', 'PATH', 'Path', 'PATHEXT', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'HOMEDRIVE', 'HOMEPATH', 'ProgramData', 'ProgramFiles', 'COMPUTERNAME']
    : ['PATH', 'HOME', 'TMPDIR', 'USER', 'LANG', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME'];
  const out = {};
  for (const k of keep) if (env[k] !== undefined) out[k] = env[k];
  return { ...out, OP_SERVICE_ACCOUNT_TOKEN: token, OP_BIOMETRIC_UNLOCK_ENABLED: 'false', OP_FORMAT: 'json' };
}

// Where `op` is: on PATH, or where its installers put it (a Lumen started before `winget install` has the old PATH).
function findOp({ env = process.env, platform = process.platform, exists = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } } } = {}) {
  const name = platform === 'win32' ? 'op.exe' : 'op';
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || '';
    if (local) {
      dirs.push(path.join(local, 'Microsoft', 'WinGet', 'Links'));
      try { for (const d of fs.readdirSync(path.join(local, 'Microsoft', 'WinGet', 'Packages'))) if (/^AgileBits\.1Password\.CLI/i.test(d)) dirs.push(path.join(local, 'Microsoft', 'WinGet', 'Packages', d)); } catch { /* no winget packages */ }
    }
    for (const pf of [env.ProgramFiles, env['ProgramFiles(x86)']]) if (pf) dirs.push(path.join(pf, '1Password CLI'));
  } else dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin');
  for (const d of dirs) { const p = path.join(d, name); if (exists(p)) return p; }
  return null;
}

// Runs `op` once. -> { code, stdout, stderr, timedOut, missing }
function execOp({ file, pre = [] }, args, { env, input = null, timeout = TIMEOUT_MS } = {}) {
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
    child.stdin.on('error', () => { /* op exited early: its exit code says why */ });
    child.stdin.end(input == null ? '' : String(input));
  });
}

// How `op` gets installed when the user presses Install: 1Password's winget package (signed, its hash checked by winget) on
// Windows; Homebrew's 1password-cli on a Mac with Homebrew. -> { file, args } | null (no installer here: the page links 1Password's own)
function installerFor({ env = process.env, platform = process.platform, exists = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } } } = {}) {
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || '';
    const winget = [local && path.join(local, 'Microsoft', 'WindowsApps', 'winget.exe'), ...String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean).map((d) => path.join(d, 'winget.exe'))].find((p) => p && exists(p));
    return winget ? { file: winget, args: ['install', '--id', 'AgileBits.1Password.CLI', '--exact', '--source', 'winget', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity', '--silent'] } : null;
  }
  if (platform === 'darwin') {
    const brew = ['/opt/homebrew/bin/brew', '/usr/local/bin/brew'].find((p) => exists(p));
    return brew ? { file: brew, args: ['install', '1password-cli'] } : null;
  }
  return null;
}

// ---- what `op` answers (pure)

// The site an item's address belongs to, as passwords.js siteOf makes them (an address with no scheme is https).
function siteOfUrl(href, siteOf) {
  const raw = String(href || '').trim();
  if (!raw) return '';
  return siteOf(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
}
// `op item list --categories Login` -> [{ id, username, sites: [site] }]
function parseList(json, siteOf) {
  let items;
  try { items = JSON.parse(json); } catch { return []; }
  if (!Array.isArray(items)) return [];
  return items.slice(0, MAX_ITEMS).filter((i) => cleanOpId(i?.id)).map((i) => ({
    id: i.id,
    username: line(i.additional_information, 512),
    sites: [...new Set((Array.isArray(i.urls) ? i.urls : []).map((u) => siteOfUrl(u?.href, siteOf)).filter(Boolean))],
  }));
}
// `op item get --reveal` -> { username, password } (the Login's built-in fields: by purpose, else by id)
function parseItem(json) {
  let item;
  try { item = JSON.parse(json); } catch { return null; }
  const fields = Array.isArray(item?.fields) ? item.fields : [];
  const pick = (purpose, id) => fields.find((f) => f?.purpose === purpose) || fields.find((f) => f?.id === id);
  const username = String(pick('USERNAME', 'username')?.value ?? '');
  const password = String(pick('PASSWORD', 'password')?.value ?? '');
  return password ? { username, password } : null;
}
// The item template `op item create -` reads on its standard input: the password goes here, never in an argument.
function loginTemplate({ username, password }) {
  return JSON.stringify({
    category: 'LOGIN',
    fields: [
      { id: 'username', type: 'STRING', purpose: 'USERNAME', label: 'username', value: String(username || '') },
      { id: 'password', type: 'CONCEALED', purpose: 'PASSWORD', label: 'password', value: String(password || '') },
    ],
  });
}
// `op vault list` -> [{ id, name }]
function parseVaults(json) {
  let v;
  try { v = JSON.parse(json); } catch { return []; }
  return (Array.isArray(v) ? v : []).filter((x) => cleanOpId(x?.id)).map((x) => ({ id: x.id, name: line(x.name, 120) || x.id })).slice(0, 200);
}

// ---- the runtime
function createOnePassword({ file, cipher, bin, exec = execOp, installer = () => installerFor(), now = () => Date.now(), siteOf = require('./passwords').siteOf }) {
  let state = null; // { token, vault: { id, name } | null, vaults: [] } once read
  let broken = null;
  let lastError = null;
  const lists = new Map(); // vault id -> { at, items }

  function load() {
    if (state) return state;
    if (broken) throw new Error(broken);
    let buf;
    try { buf = fs.readFileSync(file); } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
    if (!cipher.available()) throw new Error('OS encryption is unavailable');
    try {
      const d = JSON.parse(cipher.decrypt(buf));
      const token = cleanToken(d?.token);
      if (!token) throw new Error('no token');
      state = { token, vault: d.vault && cleanOpId(d.vault.id) ? { id: d.vault.id, name: line(d.vault.name, 120) } : null, vaults: Array.isArray(d.vaults) ? d.vaults.filter((x) => cleanOpId(x?.id)).map((x) => ({ id: x.id, name: line(x.name, 120) })) : [] };
    } catch {
      broken = 'The 1Password connection could not be decrypted (the OS key may have changed). Disconnect and connect again.';
      throw new Error(broken);
    }
    return state;
  }
  function persist(next) {
    if (!cipher.available()) throw new Error('OS encryption is unavailable');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, cipher.encrypt(JSON.stringify({ version: 1, ...next })));
    fs.renameSync(tmp, file);
    state = next;
    broken = null;
  }
  const where = () => { try { return bin(); } catch { return null; } };

  async function op(token, args, opts = {}) {
    const b = where();
    if (!b) { const e = new Error('1Password CLI not found'); e.code = 'no-cli'; throw e; }
    const r = await exec(b, args, { env: opEnv(token), ...opts });
    if (r.code === 0 && !r.timedOut) return r.stdout;
    const e = new Error(said(r.stderr) || 'op failed');
    e.code = whyFailed(r);
    throw e;
  }
  const fail = (err) => { lastError = { code: err.code || 'failed', text: err.code === 'failed' ? said(err.message) : '', at: now() }; return lastError; };

  function status() {
    let s = null;
    let error = null;
    try { s = load(); } catch (err) { error = { code: 'unreadable', text: err.message }; }
    return {
      cli: Boolean(where()),
      canInstall: !where() && Boolean(installer()),
      installing: Boolean(installing),
      connected: Boolean(s?.token && s.vault),
      vault: s?.vault || null,
      vaults: s && !s.vault ? s.vaults : [],
      error: error || lastError,
      encryption: cipher.available(),
      help: HELP_URL, cliHelp: CLI_URL,
    };
  }

  // Install: only on the user's press, and only while `op` isn't there. Several minutes at most (winget downloads it).
  let installing = null;
  function install() {
    if (where()) return Promise.resolve(status());
    if (installing) return installing;
    const how = installer();
    if (!how) return Promise.resolve({ ...status(), error: { code: 'no-installer' } });
    installing = exec({ file: how.file, pre: [] }, how.args, { env: process.env, timeout: 5 * 60 * 1000 }).then((r) => {
      installing = null;
      if (where()) { lastError = null; return status(); }
      return { ...status(), error: { code: r.timedOut ? 'timeout' : 'install', text: said(r.stderr || r.stdout) } };
    });
    return installing;
  }

  async function connect(input) {
    const token = cleanToken(input);
    if (!token) return { ...status(), error: { code: 'bad-token' } };
    if (!cipher.available()) return { ...status(), error: { code: 'encryption' } };
    let vaults;
    try { vaults = parseVaults(await op(token, ['vault', 'list', '--format', 'json'])); } catch (err) { return { ...status(), error: fail(err) }; }
    if (!vaults.length) return { ...status(), error: { code: 'no-vault' } };
    lastError = null;
    lists.clear();
    persist({ token, vault: vaults.length === 1 ? vaults[0] : null, vaults: vaults.length === 1 ? [] : vaults });
    return status();
  }
  function chooseVault(id) {
    let s;
    try { s = load(); } catch (err) { return { ...status(), error: { code: 'unreadable', text: err.message } }; }
    const v = s?.vaults.find((x) => x.id === id) || (s?.vault?.id === id ? s.vault : null);
    if (!v) return { ...status(), error: { code: 'no-vault' } };
    persist({ token: s.token, vault: v, vaults: [] });
    lists.clear();
    return status();
  }
  function disconnect() {
    try { fs.rmSync(file, { force: true }); } catch { /* gone */ }
    state = null;
    broken = null;
    lastError = null;
    lists.clear();
    return status();
  }
  const connected = () => { try { const s = load(); return Boolean(s?.token && s.vault); } catch { return false; } };
  function need() {
    const s = load();
    if (!s?.token || !s.vault) { const e = new Error('1Password is not connected'); e.code = 'off'; throw e; }
    return s;
  }

  async function list(s) {
    const hit = lists.get(s.vault.id);
    if (hit && now() - hit.at < LIST_MS) return hit.items;
    const items = parseList(await op(s.token, ['item', 'list', '--vault', s.vault.id, '--categories', 'Login', '--format', 'json']), siteOf);
    lists.set(s.vault.id, { at: now(), items });
    return items;
  }
  async function forSite(site) {
    const s = need();
    try {
      const items = await list(s);
      lastError = null;
      return items.filter((i) => i.sites.includes(site)).map((i) => ({ id: i.id, username: i.username }));
    } catch (err) { fail(err); throw err; }
  }
  async function get(id) {
    const s = need();
    if (!cleanOpId(id)) throw Object.assign(new Error('Unknown item'), { code: 'failed' });
    try {
      const item = parseItem(await op(s.token, ['item', 'get', id, '--vault', s.vault.id, '--reveal', '--format', 'json']));
      if (!item) throw Object.assign(new Error('That 1Password item has no password'), { code: 'failed' });
      return item;
    } catch (err) { fail(err); throw err; }
  }
  async function save({ site, url, username, password }) {
    const s = need();
    const address = /^https?:\/\//i.test(String(url || '')) ? String(url) : `https://${site}/`;
    try {
      const out = await op(s.token, ['item', 'create', '--vault', s.vault.id, '--title', line(site, 200), '--url', address.slice(0, 2000), '--tags', 'Lumen', '--format', 'json', '-'], { input: loginTemplate({ username, password }) });
      lists.delete(s.vault.id);
      lastError = null;
      let id = '';
      try { id = cleanOpId(JSON.parse(out)?.id) || ''; } catch { /* made; its id isn't needed */ }
      return { id };
    } catch (err) { fail(err); throw err; }
  }

  return { status, install, connect, chooseVault, disconnect, connected, forSite, get, save, vaultName: () => { try { return load()?.vault?.name || ''; } catch { return ''; } } };
}

module.exports = { createOnePassword, findOp, installerFor, execOp, opEnv, whyFailed, parseList, parseItem, parseVaults, loginTemplate, cleanToken, said, FILE_NAME, HELP_URL, CLI_URL };
