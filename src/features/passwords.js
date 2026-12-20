// ---------- saved passwords: an opt-in password manager, off by default ----------
// Settings → Privacy and security → Save passwords. When it is on, signing in on a web page offers
// "Save password for <site>?" (Save / Never for this site / Not now) in a bar under the toolbar, and a
// key button in the address field fills a saved login into the page when the user clicks it. Nothing is
// filled by itself and nothing is ever submitted, with one exception the user turns on: an automation of a
// Job applications project set to "Sign in and make accounts for me" (signInFor below). That sign-in also reads and saves logins in
// the password manager the user connected (Saved passwords → Password manager: 1Password, Bitwarden, Proton Pass or KeePassXC;
// features/password-managers.js).
//
// Where it works: ordinary tabs of the browser window only, on https pages (and http on localhost).
// Never in private windows (they have their own code, features/private-window.js, which doesn't use
// this), the AI's research tabs (RESEARCH_PARTITION) and hidden reader views (partition
// 'claude-reader', not tabs at all), tabs the AI opened to read signed in (aiSignedIn), Lumen's own
// pages (settings, history, new tab, error pages) or popups. See verdict().
//
// Storage: <profile>/passwords.bin holds every login as one JSON document encrypted with Electron's
// safeStorage, whose key the OS keeps (macOS Keychain, Windows DPAPI, the Secret Service on Linux).
// Nothing about the logins goes in settings.json: it keeps only savePasswords (on/off) and
// passwordsNever (sites where the offer stays away). Without OS encryption the feature refuses to turn
// on and says why; there is no plaintext fallback, and a file that can't be decrypted is left untouched.
//
// Kept away from the AI: the vault lives in this main-process module only. agent.js, mcp.js, the MCP
// tools and page capture never get a reference to it; the page scripts run in their own isolated world
// (features/password-page.js) with no IPC; a tab where the user filled a password refuses run_script
// on that site for as long as the tab is open (filledIn, asked by agent.js); the settings calls answer
// only the settings page, which the AI can't drive. Passwords are never logged.
//
// Pure logic (sites, validation, CSV import, the vault over an injected cipher) plus the runtime that
// main.js wires in with createPasswords.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const page = require('./password-page');
const generator = require('./password-generator');

const MAX_ENTRIES = 5000;
const MAX_USERNAME = 512;
const MAX_PASSWORD = 1024;
const MAX_NEVER = 500;
const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const OFFER_MS = 5 * 60 * 1000; // an unanswered "Save password?" goes after five minutes
const CLIPBOARD_MS = 30 * 1000; // a copied password is cleared from the clipboard after this, if still there
const FILE_NAME = 'passwords.bin';

// ---- sites ----

// A local development address: plain http is fine there (nothing crosses the network).
const isLocalHost = (host) => host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '[::1]';
const validHost = (h) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(h) && h.length <= 253;

// The site a login belongs to: the page's host, lowercase, "www." dropped (as features/signed-in-sites.js
// does: www.x.com and x.com are one site), with the port when it isn't the default. Exact host, not the
// registrable domain: a login saved on accounts.example.com is not offered on shop.example.com.
// '' for anything that can't have saved logins: not https (http only on localhost), credentials in the
// address, lumen://, file:, data:, about: and the rest.
function siteOf(url) {
  let u;
  try { u = new URL(String(url)); } catch { return ''; }
  if (u.username || u.password) return '';
  const host = u.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  if (!host) return '';
  const local = isLocalHost(host);
  if (u.protocol === 'https:' ? !(local || validHost(host)) : !(u.protocol === 'http:' && local)) return '';
  return u.port ? `${host}:${u.port}` : host;
}
// A stored site key as siteOf makes them (settings.json and the vault are validated with this).
const validSite = (site) => typeof site === 'string' && site.length > 0 && site.length <= 260
  && (siteOf(`https://${site}/`) === site || siteOf(`http://${site}/`) === site);

// May this tab offer to save, or fill? { ok, site, reason }. Inputs: the tab's url, whether the feature
// is on, and facts about the tab (a private window's, a research tab's, the settings tab, one of Lumen's
// own pages, a tab the AI opened to read signed in).
function verdict({ url, enabled = false, privateWindow = false, isolated = false, settings = false, internal = false, aiTab = false }) {
  const out = (reason, site = '') => ({ ok: !reason, site, reason });
  if (!enabled) return out('off');
  if (privateWindow) return out('private');
  if (isolated) return out('isolated');
  if (settings || internal) return out('internal');
  if (aiTab) return out('ai');
  const site = siteOf(url);
  if (!site) return out('not-secure');
  return out(null, site);
}

// ---- validation ----

const cleanUsername = (v) => (typeof v === 'string' && v.length <= MAX_USERNAME && !/[\u0000-\u001f\u007f]/.test(v) ? v.trim() : null);
const cleanPassword = (v) => (typeof v === 'string' && v.length > 0 && v.length <= MAX_PASSWORD && !v.includes('\u0000') ? v : null);
const cleanId = (v) => (typeof v === 'string' && /^[a-f0-9-]{8,64}$/.test(v) ? v : null);

// settings.json passwordsNever -> valid, distinct sites, at most MAX_NEVER. A damaged value reads as [].
function cleanNever(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter(validSite))].slice(-MAX_NEVER);
}

// The vault's entries as read back from disk: well-formed ones only, one per site and username (the
// newest wins), at most MAX_ENTRIES.
function cleanEntries(value) {
  if (!Array.isArray(value)) return [];
  const byKey = new Map();
  for (const e of value) {
    if (!e || typeof e !== 'object') continue;
    const id = cleanId(e.id);
    const username = cleanUsername(e.username);
    const password = cleanPassword(e.password);
    if (!id || !validSite(e.site) || username === null || password === null) continue;
    const num = (n) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Math.round(Number(n)) : 0);
    const entry = { id, site: e.site, username, password, created: num(e.created), updated: num(e.updated) };
    const key = `${entry.site}\n${entry.username}`;
    const had = byKey.get(key);
    if (!had || entry.updated >= had.updated) { byKey.delete(key); byKey.set(key, entry); }
  }
  return [...byKey.values()].slice(-MAX_ENTRIES);
}

// ---- CSV import (Chrome, Apple Passwords, Firefox, Bitwarden exports) ----

// RFC 4180: commas, "quoted" fields with "" for a quote, line breaks inside quotes, CRLF or LF, a BOM.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const s = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i++; } else if (c === '"') quoted = false; else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ',') { row.push(field); field = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

// Where an export came from, by its header row: Google Password Manager / Chrome writes
// name,url,username,password,note; Safari (File → Export → Passwords) and iCloud Passwords for Windows
// write Title,URL,Username,Password,Notes,OTPAuth. Only for the preview's wording: every file is read
// the same way. Notes and one-time-code secrets are not imported (the vault keeps logins only).
function sourceOf(head) {
  if (head.includes('otpauth') || (head.includes('title') && head.includes('notes'))) return 'safari';
  if (head.includes('name') && head.includes('note')) return 'google';
  return 'other';
}

// A passwords export -> { logins: [{ site, username, password }], skipped, source } or { error }. The
// header row names the columns: url (or website, login_uri), username (or login, login_username) and
// password (or login_password). A row whose address isn't a web site (an Android app, a plain-http
// site) is skipped.
function importCsv(text) {
  const rows = parseCsv(text);
  if (!rows.length) return { error: 'empty' };
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (...names) => head.findIndex((h) => names.includes(h));
  const iu = col('url', 'website', 'login_uri', 'login uri');
  const in_ = col('username', 'login', 'login_username', 'user name', 'email');
  const ip = col('password', 'login_password');
  if (iu < 0 || in_ < 0 || ip < 0) return { error: 'columns' };
  const logins = [];
  let skipped = 0;
  for (const r of rows.slice(1)) {
    const raw = String(r[iu] || '').trim();
    const site = siteOf(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
    const username = cleanUsername(r[in_] ?? '');
    const password = cleanPassword(r[ip] ?? '');
    if (!site || username === null || password === null) { skipped++; continue; }
    logins.push({ site, username, password });
  }
  return { logins, skipped, source: sourceOf(head) };
}

// What importing these logins would do, before anything is written. One login per site and username:
// rows of the file that land on the same one (a Chrome export lists www.x.com and x.com apart; Safari
// lists a login once per related domain) are merged, the last row winning, and counted as duplicates.
// Each is then new (add), already saved with that password (same), or saved with another password
// (replace: the preview asks which to keep). find(site, username) -> the saved login or null.
function planImport(logins, find) {
  const byKey = new Map();
  let duplicates = 0;
  for (const l of logins) {
    const key = `${l.site}\n${l.username}`;
    if (byKey.has(key)) { duplicates++; byKey.delete(key); }
    byKey.set(key, l);
  }
  const add = [];
  const replace = [];
  let same = 0;
  for (const l of byKey.values()) {
    const had = find(l.site, l.username);
    if (!had) add.push(l); else if (had.password === l.password) same++; else replace.push(l);
  }
  return { add, replace, same, duplicates };
}

// ---- the vault: every login in one file, encrypted as a whole ----
// cipher: { available() -> bool, encrypt(string) -> Buffer, decrypt(Buffer) -> string } (safeStorage in
// main.js; a stand-in in the tests). Decrypted logins stay in this process's memory once read.
function createVault({ file, cipher, now = () => Date.now(), onChange = null }) {
  let entries = null;
  let broken = null; // why the file couldn't be read: nothing is written over it

  function load() {
    if (entries) return entries;
    if (broken) throw new Error(broken);
    let buf;
    try { buf = fs.readFileSync(file); } catch (err) {
      if (err.code === 'ENOENT') { entries = []; return entries; }
      throw err;
    }
    if (!cipher.available()) throw new Error('OS encryption is unavailable');
    try {
      const data = JSON.parse(cipher.decrypt(buf));
      entries = cleanEntries(data?.entries);
    } catch {
      broken = 'Saved passwords could not be decrypted (the OS key may have changed); the file was left as it is';
      throw new Error(broken);
    }
    return entries;
  }

  function persist(next) {
    if (broken) throw new Error(broken);
    if (!cipher.available()) throw new Error('OS encryption is unavailable');
    const buf = cipher.encrypt(JSON.stringify({ version: 1, entries: next }));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, buf, { mode: 0o600 });
    try { fs.renameSync(tmp, file); } catch { fs.writeFileSync(file, buf, { mode: 0o600 }); try { fs.unlinkSync(tmp); } catch {} }
    entries = next;
    if (onChange) { try { onChange(); } catch { /* a listener (sync) must not break saving */ } }
  }

  const summary = (e) => ({ id: e.id, site: e.site, username: e.username, created: e.created, updated: e.updated });
  const bySite = (a, b) => a.site.localeCompare(b.site) || a.username.localeCompare(b.username);
  return {
    // Without passwords: what the settings page and the key menu show.
    list: () => load().map(summary).sort(bySite),
    forSite: (site) => load().filter((e) => e.site === site).map(summary).sort(bySite),
    count: (site) => (site ? load().filter((e) => e.site === site).length : load().length),
    get: (id) => load().find((e) => e.id === id) || null,
    find: (site, username) => load().find((e) => e.site === site && e.username === username) || null,
    // Adds a login, or changes the password of the one with the same site and username.
    upsert({ site, username, password }) {
      const u = cleanUsername(username);
      const p = cleanPassword(password);
      if (!validSite(site) || u === null || p === null) throw new Error('Invalid login');
      const list = load();
      const had = list.find((e) => e.site === site && e.username === u);
      if (!had && list.length >= MAX_ENTRIES) throw new Error(`At most ${MAX_ENTRIES} saved passwords`);
      const at = now();
      const entry = had ? { ...had, password: p, updated: at } : { id: crypto.randomUUID(), site, username: u, password: p, created: at, updated: at };
      persist([...list.filter((e) => e !== had), entry]);
      return { entry: summary(entry), created: !had };
    },
    // Edit from Settings: a new username and/or password ('' or missing: keep the password).
    update(id, { username, password } = {}) {
      const list = load();
      const had = list.find((e) => e.id === id);
      if (!had) throw new Error('No such login');
      const u = username === undefined ? had.username : cleanUsername(username);
      const p = password === undefined || password === '' ? had.password : cleanPassword(password);
      if (u === null || p === null) throw new Error('Invalid login');
      if (list.some((e) => e !== had && e.site === had.site && e.username === u)) throw new Error('That site already has a login with this username');
      const next = { ...had, username: u, password: p, updated: now() };
      persist(list.map((e) => (e === had ? next : e)));
      return summary(next);
    },
    // An import: many logins, written once (one encryption, not one per login). Same rules as upsert.
    upsertMany(logins) {
      const list = load();
      const byKey = new Map(list.map((e) => [`${e.site}\n${e.username}`, e]));
      const at = now();
      let created = 0;
      let updated = 0;
      for (const { site, username, password } of logins) {
        const u = cleanUsername(username);
        const p = cleanPassword(password);
        if (!validSite(site) || u === null || p === null) throw new Error('Invalid login');
        const key = `${site}\n${u}`;
        const had = byKey.get(key);
        if (!had && byKey.size >= MAX_ENTRIES) throw new Error(`At most ${MAX_ENTRIES} saved passwords`);
        if (had) byKey.delete(key);
        byKey.set(key, had ? { ...had, password: p, updated: at } : { id: crypto.randomUUID(), site, username: u, password: p, created: at, updated: at });
        if (had) updated++; else created++;
      }
      if (created || updated) persist([...byKey.values()]);
      return { created, updated };
    },
    remove(id) { const list = load(); persist(list.filter((e) => e.id !== id)); },
    // Delete all: the file goes (a broken one too: the user asked for it).
    clear() {
      fs.rmSync(file, { force: true });
      fs.rmSync(`${file}.tmp`, { force: true });
      entries = [];
      broken = null;
      if (onChange) { try { onChange(); } catch { /* as above */ } }
    },
    exists: () => fs.existsSync(file),
    error: () => broken,
  };
}

// ---- the runtime, wired by main.js ----
// deps: { file, cipher, readSettings, writeSettings, t, sendTabs, tabOf(webContents), facts(tab) ->
//   { isolated, settings, internal, aiTab }, allTabs() -> tabs, popupMenu(template), openSettings(section),
//   reauth(reason) -> Promise<bool>, confirm({ message, detail, buttons, defaultId, cancelId }) -> Promise<index>,
//   notify(message, detail), clipboard, pickCsv() -> Promise<path|null>, trash(path) -> Promise (to the OS Trash), outsideDriver() -> bool (a CDP
//   client is connected), isSettingsSender(event), now }
function createPasswords(deps) {
  const now = deps.now || (() => Date.now());
  const vault = createVault({ file: deps.file, cipher: deps.cipher, now, onChange: deps.onChange });
  const states = new WeakMap(); // tab -> { doc, armed, offering, offer, filled: Set of sites, kept: Map site -> password }
  // kept: the login an automation's sign-in (signInFor) took from a vault or saved itself, per site; the page's own save offer leaves
  // that one alone (a login from 1Password is not copied into Lumen's vault, a new account's is saved once, where it was meant to go).
  // A different password the user types there later is offered as usual.
  const stateFor = (tab) => { let s = states.get(tab); if (!s) { s = { doc: 0, armed: 0, offering: 0, offer: null, filled: new Set(), kept: new Map() }; states.set(tab, s); } return s; };
  const live = (tab) => (tab?.view?.webContents && !tab.view.webContents.isDestroyed() ? tab.view.webContents : null);

  // Why OS encryption can't protect saved passwords here, or null when it can. Linux's "basic_text"
  // backend is a fixed key in Chromium's source: no protection at all, so it counts as unavailable.
  function unavailable() {
    if (!deps.cipher.available()) return 'unavailable';
    if (deps.cipher.backend?.() === 'basic_text') return 'basic-text';
    return null;
  }
  const enabled = () => deps.readSettings().savePasswords === true && !unavailable();
  const never = () => cleanNever(deps.readSettings().passwordsNever);
  const safeCount = (site) => { try { return vault.count(site); } catch { return 0; } };
  // [AI sign-in] A chat's sign_in also works with Save passwords off while a password manager is connected (it sits on the same Saved
  // passwords page, and connecting one is the user's yes to Lumen signing in with it): Codex was never offered sign_in there and drove the
  // 1Password extension's own menu instead. Lumen's own vault then only keeps a password the manager couldn't take.
  const managerOn = () => { try { return deps.passwordManager?.()?.connected() === true; } catch { return false; } };
  const signInEnabled = () => enabled() || (managerOn() && !unavailable());
  const verdictFor = (tab, on = enabled()) => {
    const wc = live(tab);
    if (!wc) return { ok: false, site: '', reason: 'closed' };
    return verdict({ url: wc.getURL(), enabled: on, ...deps.facts(tab) });
  };

  const run = (tab, code) => {
    const wc = live(tab);
    return wc ? wc.executeJavaScriptInIsolatedWorld(page.PASSWORD_WORLD, [{ code }]) : Promise.resolve(null);
  };

  // Starts watching the page for a sign-in (once per page load, and again after each one on a
  // single-page site). Not on sites the user said Never to.
  function arm(tab) {
    const st = stateFor(tab);
    const v = verdictFor(tab);
    if (!v.ok || never().includes(v.site)) return;
    const doc = st.doc;
    const token = ++st.armed;
    run(tab, page.watch()).then((got) => {
      if (!got) return; // stopped (Save passwords turned off)
      // Offered even when the page has gone meanwhile (flush() answers as the tab starts to leave).
      captured(tab, v.site, got);
      // Still the same page (a single-page site): watch for the next sign-in.
      setTimeout(() => { if (st.doc === doc && st.armed === token && live(tab)) arm(tab); }, 500);
    }).catch(() => {});
    armOffer(tab, v.site);
  }

  // "Use a strong password" on sign-up forms (password-page.js offer). Not while an outside program
  // drives Lumen over CDP: it could read the field, as with a fill. When the user picks one, the tab
  // counts as filled on this site (agent.js refuses run_script there), and the offer is armed again.
  function armOffer(tab, site) {
    const st = stateFor(tab);
    if (st.offering || deps.outsideDriver?.()) return;
    const doc = st.doc;
    const token = ++st.offering;
    run(tab, page.offer(deps.t('passwords.generate'), deps.t('passwords.generate.note'))).then((got) => {
      if (st.offering === token) st.offering = 0;
      if (!got?.generated) return;
      st.filled.add(site);
      setTimeout(() => { if (st.doc === doc && !st.offering && st.armed && live(tab)) armOffer(tab, site); }, 500);
    }).catch(() => { if (st.offering === token) st.offering = 0; });
  }

  // The user signed in: offer to save (or update) unless it's already saved exactly like this.
  function captured(tab, site, got) {
    if (!enabled() || never().includes(site)) return;
    const username = cleanUsername(got?.username ?? '');
    const password = cleanPassword(got?.password);
    if (username === null || password === null) return;
    if (stateFor(tab).kept.get(site) === password) return;
    let had;
    try { had = vault.find(site, username); } catch { return; } // an unreadable vault: don't offer what can't be saved
    if (had && had.password === password) return;
    // A strong password Lumen made on this page: saved without asking (the user chose it), then the bar
    // says so. Only what the page script itself filled counts (watch() compares it with its own copy).
    if (got.generated === true) {
      let entry;
      try { entry = vault.upsert({ site, username, password }).entry; } catch (err) { deps.notify?.(deps.t('passwords.saveFailed'), err.message); return; }
      // [password managers] and a copy in the password manager the user connected, so it is on their other devices too
      const pm = deps.passwordManager?.();
      if (pm?.connected()) {
        const name = pm.name();
        let url = '';
        try { url = tab.view.webContents.getURL(); } catch { /* closed: the site's address is used */ }
        pm.save({ site, url, username: entry.username, password }).catch(() => deps.notify?.(deps.t('passwords.managerSaveFailed', { name }), ''));
      }
      stateFor(tab).offer = { site, username: entry.username, generated: true, at: now() };
      deps.sendTabs();
      return;
    }
    stateFor(tab).offer = { site, username, password, update: Boolean(had), at: now() };
    deps.sendTabs();
  }

  function attach(tab) {
    const wc = tab.view.webContents;
    wc.on('dom-ready', () => arm(tab));
    // The page is about to go: a sign-in it noted (a click on "Sign in", say) is reported now, while
    // the old page is still there to answer.
    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument || !stateFor(tab).armed) return;
      run(tab, page.FLUSH).catch(() => {});
    });
    wc.on('did-navigate-in-page', (_e, _url, isMainFrame) => { if (isMainFrame && stateFor(tab).armed) run(tab, page.FLUSH).catch(() => {}); });
    wc.on('did-navigate', () => {
      const st = stateFor(tab);
      st.doc++;
      st.armed = 0;
      st.offering = 0;
    });
  }

  // For tabState(): what the bar and the key button show. No password, ever.
  function stateOf(tab) {
    const st = stateFor(tab);
    if (st.offer && now() - st.offer.at > OFFER_MS) st.offer = null;
    const v = verdictFor(tab);
    const saved = v.ok ? safeCount(v.site) : 0;
    const offer = st.offer && enabled() ? { site: st.offer.site, username: st.offer.username, update: Boolean(st.offer.update), generated: Boolean(st.offer.generated) } : null;
    if (!offer && !saved) return null;
    return { site: v.site, saved, offer };
  }

  // Did the user fill a saved password into this tab on the site it shows now? agent.js refuses
  // run_script there. Kept for the tab's life, not just the page: Back can bring the filled page back
  // from the back/forward cache with the password still in its field.
  const filledIn = (wc) => {
    const tab = wc && deps.tabOf(wc);
    const site = tab && !wc.isDestroyed() ? siteOf(wc.getURL()) : '';
    return Boolean(site && states.get(tab)?.filled.has(site));
  };

  // Fills one saved login into the tab, from the user's click. The site is checked again now: the tab
  // may have moved on since the menu opened.
  async function fillLogin(tab, id) {
    const v = verdictFor(tab);
    let entry = null;
    try { entry = vault.get(id); } catch {}
    if (!v.ok || !entry || entry.site !== v.site) return 'none';
    if (deps.outsideDriver?.()) {
      deps.notify?.(deps.t('passwords.driven'), deps.t('passwords.driven.detail'));
      return 'refused';
    }
    stateFor(tab).filled.add(v.site); // before the script runs: a run_script racing it is refused too
    try { return await run(tab, page.fill(entry.username, entry.password)); } catch { return 'none'; }
  }

  // [job site accounts] An automation's sign-in page (features/automations-runtime.js, a Job applications project whose About you says
  // "Sign in and make accounts for me"). Lumen does it here, in this module, with no AI involved: a saved login for the site (the one
  // under the profile's email, else the only one) is filled and submitted, a two-step sign-in included; with none, the page's "Create
  // account" link is followed, and a sign-up form gets the email and a strong password, which is saved to the vault BEFORE the form is
  // sent (a sign-up that goes through is never left without its password). The tab counts as filled on the site (agent.js refuses
  // run_script there), as with the user's own fill. Refused while Save passwords is off, for a site the user said Never to, a tab the
  // vault doesn't work in (verdict()), and while an outside program drives Lumen over CDP.
  // who: { email, firstName, lastName, makeAccounts } (the profile; makeAccounts false: sign in only, never make an account, as a chat's
  // sign_in tool asks unless its Job applications profile says "Sign in and make accounts for me"). -> { ok: true, did: 'signed-in' | 'account-made', site } | { ok: false, reason, site }
  // No password, username or field value ever leaves this function.
  const settle = (wc) => new Promise((resolve) => {
    const after = () => setTimeout(resolve, deps.settleMs ?? 800);
    if (wc.isDestroyed() || !wc.isLoading()) { setTimeout(() => (wc.isDestroyed() || !wc.isLoading() ? after() : wc.once('did-stop-loading', after)), deps.settleMs ?? 800); return; }
    const timer = setTimeout(after, 15000);
    wc.once('did-stop-loading', () => { clearTimeout(timer); after(); });
  });
  // [AI sign-in] A Create account form the page sent back with its own words: the email already has an account (so the saved password is the
  // wrong one, or there is none), or something else it names. Never 'account-made'.
  const notMade = (no, site, savedIn, manager) => ({ ok: false, reason: no.exists ? 'account-exists' : 'signup-refused', site, savedIn, ...(manager ? { manager } : {}), ...(no.error ? { pageSaid: no.error } : {}) });
  // [AI sign-in] Logins a site turned down, kept 30 minutes across calls (site + login -> what the page said): the AI called sign_in five
  // times on NASCAR and each one tried the same wrong password again (a site may lock the account). Gone once it makes the account or signs in.
  const turnedDownBefore = new Map();
  const TURNED_DOWN_MS = 30 * 60000;
  async function signInFor(wc, who = {}) {
    const tab = wc && !wc.isDestroyed() ? deps.tabOf(wc) : null;
    if (!tab) return { ok: false, reason: 'closed', site: '' };
    const on = who.withoutManager === true ? signInEnabled() : enabled(); // [AI sign-in] a chat's: Save passwords on, or a manager connected
    if (!on) return { ok: false, reason: unavailable() || 'off', site: '' };
    if (deps.outsideDriver?.()) return { ok: false, reason: 'driven', site: '' };
    const email = cleanUsername(String(who.email || '')) || '';
    let opened = false;
    let revealed = false; // [AI sign-in] a chooser's sign-in button pressed (once a call)
    let acted = false; // [email codes] something was sent (a username step): a page after it may be the site's emailed-code step
    // [AI sign-in] Logins the site turned down in this call (the sign-in page came back with its own error): never tried again, and with
    // none left the page's Create account is next. NASCAR's Workday kept a password saved for an account that was never made, so every
    // sign_in "signed in" with it, the page said no, and the run ended at "Sign in on the page" / "blocked at sign-in".
    const rejected = new Set();
    let turnedDown = null; // { error, unverified } from the last one
    const keyOf = (l) => `${l.from}:${l.id}`;
    // After a form went: the page read again (a few times, for a page that answers late) until it is past the form or says what's wrong.
    const after = async (kind) => {
      let last;
      for (let i = 0; i < 4; i++) {
        try { last = await run(tab, page.accountScan()); } catch { return null; }
        if (!last || last.kind !== kind) return null; // moved on
        if (last.invalid || last.error) return last;
        await new Promise((r) => setTimeout(r, deps.settleMs ?? 800));
      }
      return null;
    };
    for (let step = 0; step < 6; step++) {
      const v = verdictFor(tab, on);
      if (!v.ok) return { ok: false, reason: v.reason, site: v.site };
      const site = v.site;
      if (never().includes(site)) return { ok: false, reason: 'never', site };
      let scan;
      try { scan = await run(tab, page.accountScan()); } catch { scan = null; }
      if (!scan) return { ok: false, reason: 'none', site };
      let logins;
      try { logins = vault.forSite(site).map((l) => ({ ...l, from: 'lumen' })); } catch { return { ok: false, reason: 'locked', site }; }
      // [password managers] With one connected (Saved passwords → Password manager), its logins come first; one with the same username
      // as a login kept here wins. The manager not answering stops here: making an account now could make a second one for a login it has.
      const op = deps.passwordManager?.();
      const manager = op?.connected() ? op.name() : '';
      // detail: what the manager's own tool said (never a secret: password-managers.js said()), so the user can act on it.
      const failed = (err) => ({ ok: false, reason: err?.code === 'no-cli' ? 'manager-cli' : err?.code === 'locked' ? 'manager-locked' : err?.code === 'token' ? 'manager-token' : 'manager', site, manager, detail: String(err?.message || '').slice(0, 240) });
      // [AI sign-in] A chat's sign_in (who.withoutManager) goes on when the manager doesn't answer: Lumen's own logins, and a new account's
      // password saved here; the answer says what the manager said (trouble). An automation still stops, as above.
      let trouble = null;
      if (manager) {
        let theirs = [];
        try { theirs = await op.forSite(site); } catch (err) { if (who.withoutManager !== true) return failed(err); trouble = err; }
        const names = new Set(theirs.map((l) => l.username.toLowerCase()));
        logins = [...theirs.map((l) => ({ ...l, from: 'manager' })), ...logins.filter((l) => !names.has(l.username.toLowerCase()))];
      }
      // [AI sign-in] The only login is used without an email to match, or when its username isn't another email address: a login saved
      // for a different account than the one this sign-in is for is never used.
      const otherAccount = (l) => Boolean(email) && /@/.test(l.username) && l.username.toLowerCase() !== email.toLowerCase();
      const memo = (l) => `${site}\n${keyOf(l)}`;
      for (const l of logins) {
        const before = turnedDownBefore.get(memo(l));
        if (before && Date.now() - before.at < TURNED_DOWN_MS && !rejected.has(keyOf(l))) { rejected.add(keyOf(l)); turnedDown = turnedDown || { error: before.error, unverified: false }; } else if (before && Date.now() - before.at >= TURNED_DOWN_MS) turnedDownBefore.delete(memo(l));
      }
      const usable = logins.filter((l) => !rejected.has(keyOf(l)));
      const mine = usable.find((l) => email && l.username.toLowerCase() === email.toLowerCase()) || (usable.length === 1 && !otherAccount(usable[0]) ? usable[0] : null);
      if (scan.kind === 'signin' || scan.kind === 'username') {
        if (!mine) {
          // (a login turned down for an account not yet activated: making another account won't help; the activation mail will)
          if (scan.signUpLink && !opened && who.makeAccounts !== false && !turnedDown?.unverified) { opened = true; await run(tab, page.openSignUp()).catch(() => false); await settle(wc); continue; }
          if (turnedDown) return { ok: false, reason: turnedDown.unverified ? 'unverified' : 'rejected', site, ...(turnedDown.error ? { pageSaid: turnedDown.error } : {}), ...(email ? { email } : {}) };
          if (trouble) return failed(trouble); // (the login may well be in the manager)
          return { ok: false, reason: usable.length > 1 ? 'which-login' : 'no-login', site };
        }
        let entry = null;
        if (mine.from === 'manager') { try { const got = await op.get(mine.id); entry = { username: got.username || mine.username, password: got.password }; } catch (err) { return failed(err); } } else { try { entry = vault.get(mine.id); } catch {} }
        if (!entry) return { ok: false, reason: 'locked', site };
        stateFor(tab).filled.add(site); // (before the script runs: a run_script racing it is refused too)
        stateFor(tab).kept.set(site, entry.password);
        let r;
        try { r = await run(tab, page.signIn(entry.username, entry.password)); } catch { r = 'none'; }
        if (r !== 'submitted') return { ok: false, reason: 'no-button', site };
        acted = true;
        await settle(wc);
        if (scan.kind === 'signin') {
          // [AI sign-in] The sign-in page back with its own error: that login didn't work. The next one is tried, else Create account.
          const no = await after('signin');
          if (no) { rejected.add(keyOf(mine)); turnedDown = { error: no.error || '', unverified: Boolean(no.unverified) }; if (!no.unverified) turnedDownBefore.set(memo(mine), { at: Date.now(), error: no.error || '' }); continue; }
          turnedDownBefore.delete(memo(mine));
          return { ok: true, did: 'signed-in', site, from: mine.from, ...(mine.from === 'manager' ? { manager } : {}), ...(trouble ? { trouble: failed(trouble) } : {}) };
        }
        continue; // the username went: the next page asks for the password
      }
      if (scan.kind === 'signup') {
        // [AI sign-in] A chat's sign_in (who.withoutManager), asked to make the account: a login saved under the same email (most often
        // the one an earlier try saved before its form went, since a sign-up's password is saved first) is the password the form gets;
        // a login under another email doesn't stop it, the account is made for this one. Before, both ended at 'has-login' with the
        // password fields left blank, and the AI went looking for the password manager's own menu or its command-line tool.
        // A login the site just turned down on its sign-in page (an automation's too): most often saved for an account never made, so its
        // password makes it now, and what is saved is what the site has.
        const chat = (who.withoutManager === true || rejected.size > 0) && who.makeAccounts !== false;
        let same = chat && email ? logins.find((l) => l.username.toLowerCase() === email.toLowerCase()) : null;
        let entry = null;
        // [AI sign-in] A manager that can't hand over that login doesn't stop a chat's account: it is made below with a new password, saved in
        // Lumen ("I couldn't access the saved internship password through 1Password. The Boston Dynamics account is still pending").
        if (same?.from === 'manager') { try { const got = await op.get(same.id); entry = { password: got.password }; } catch (err) { trouble = trouble || err; same = null; } } else if (same) { try { entry = vault.get(same.id); } catch {} }
        if (same) {
          if (!entry?.password) return { ok: false, reason: 'locked', site };
          stateFor(tab).filled.add(site);
          stateFor(tab).kept.set(site, entry.password);
          let r;
          try { r = await run(tab, page.signUp({ email, firstName: who.firstName, lastName: who.lastName }, entry.password)); } catch { r = 'none'; }
          // [AI sign-in] No email box: the page a reset email opened (new password and confirm only). The saved password goes there.
          if (r === 'none') {
            try { r = await run(tab, page.newPassword(entry.password)); } catch { r = 'none'; }
            if (r === 'submitted') {
              await settle(wc);
              const no = await after('signup');
              if (no) return { ok: false, reason: 'signup-refused', site, savedIn: same.from === 'manager' ? 'manager' : 'lumen', ...(no.error ? { pageSaid: no.error } : {}) };
              turnedDownBefore.delete(memo(same));
              return { ok: true, did: 'password-reset', site, savedIn: same.from === 'manager' ? 'manager' : 'lumen', ...(manager ? { manager } : {}) };
            }
          }
          if (r === 'invalid') return { ok: false, reason: 'form-invalid', site, savedIn: same.from === 'manager' ? 'manager' : 'lumen', ...(manager ? { manager } : {}) };
          if (r !== 'submitted') return { ok: false, reason: 'no-button', site };
          await settle(wc);
          const no = await after('signup');
          if (no) return notMade(no, site, same.from === 'manager' ? 'manager' : 'lumen', manager);
          turnedDownBefore.delete(memo(same)); // (its password is the site's now)
          return { ok: true, did: 'account-made', site, reused: true, savedIn: same.from === 'manager' ? 'manager' : 'lumen', ...(manager ? { manager } : {}), ...(trouble ? { trouble: failed(trouble) } : {}) };
        }
        if ((mine || usable.length === 1) && !chat) return { ok: false, reason: 'has-login', site }; // a sign-up page for a site Lumen already has a login for: the user looks
        if (who.makeAccounts === false) return { ok: false, reason: 'no-login', site }; // [AI sign-in] a chat's sign_in only signs in
        if (!email) return { ok: false, reason: 'no-email', site };
        // [AI sign-in] A password-manager item the user named for new accounts ("use my internship password"): its password, read by Lumen and
        // never shown to the AI, is the new account's (then saved for this site like any other). It not being there doesn't stop the account.
        let password = '';
        let item = null;
        if (chat && who.passwordItem) {
          if (!manager) item = { ok: false, why: 'no-manager' };
          else { try { password = String((await op.byName(who.passwordItem))?.password || ''); item = { ok: Boolean(password), name: who.passwordItem, why: password ? '' : 'empty' }; } catch (err) { item = { ok: false, name: who.passwordItem, why: String(err?.message || 'failed').slice(0, 160) }; } }
        }
        if (!password) password = generator.generatePassword({ length: 20, symbols: true, minLength: scan.minLength, maxLength: scan.maxLength, pattern: scan.pattern }, (n) => crypto.randomBytes(n));
        if (!password) return { ok: false, reason: 'no-password', site };
        // Saved before the form goes: in the connected password manager, else (or when it can't take it) here.
        let savedIn = 'lumen';
        let saveTrouble = trouble;
        if (manager && !trouble) { try { await op.save({ site, url: wc.getURL(), username: email, password }); savedIn = 'manager'; } catch (err) { savedIn = 'lumen'; saveTrouble = err; } }
        if (savedIn === 'lumen') { try { vault.upsert({ site, username: email, password }); } catch { return { ok: false, reason: 'save', site }; } }
        stateFor(tab).filled.add(site);
        stateFor(tab).kept.set(site, password);
        let r;
        try { r = await run(tab, page.signUp({ email, firstName: who.firstName, lastName: who.lastName }, password)); } catch { r = 'none'; }
        // [AI sign-in] A form the page won't send (a field Lumen doesn't fill, still empty): no account yet, said so, never 'account-made'.
        if (r === 'invalid') return { ok: false, reason: 'form-invalid', site, savedIn, ...(manager ? { manager } : {}) };
        if (r !== 'submitted') return { ok: false, reason: 'no-button', site };
        await settle(wc);
        const no = await after('signup');
        if (no) return notMade(no, site, savedIn, manager);
        return { ok: true, did: 'account-made', site, savedIn, ...(manager ? { manager } : {}), ...(savedIn === 'lumen' && manager ? { fellBack: true } : {}), ...(saveTrouble ? { trouble: failed(saveTrouble) } : {}), ...(item ? { item } : {}) };
      }
      // [AI sign-in] No sign-in fields yet: a chooser page ("Sign in with Login" on Workday, "Continue with email") or a page whose Sign in /
      // Create account button shows the form. Lumen presses the site's own one, once (never another account's: password-page.js
      // isSignInText), and reads the page again. With no saved login and a Create account button, that one (as on a sign-in page above).
      if (scan.kind === 'none' && !revealed && !scan.atCode) { // (never off a page waiting on an emailed code or link: main.js aiEmailStep)
        if (!mine && scan.signUpLink && !opened && who.makeAccounts !== false) { opened = true; revealed = true; await run(tab, page.openSignUp()).catch(() => false); await settle(wc); continue; }
        if (scan.signInLink) { revealed = true; const clicked = await run(tab, page.openSignIn()).catch(() => false); if (clicked) { await settle(wc); continue; } }
      }
      if (turnedDown) return { ok: false, reason: turnedDown.unverified ? 'unverified' : 'rejected', site, ...(turnedDown.error ? { pageSaid: turnedDown.error } : {}), ...(email ? { email } : {}) }; // (the page moved off its form after saying no)
      return { ok: false, reason: 'none', site, ...(mine ? { hasLogin: true } : {}), ...(acted ? { acted } : {}) };
    }
    return { ok: false, reason: 'steps', site: '' };
  }

  // [AI sign-in] A site that already has an account for the email but turned down the saved password (signInFor 'account-exists' or
  // 'rejected'): its own "Forgot your password?", in two calls from main.js aiSignIn around the reset email (features/email-codes.js finish).
  //   stage 'request': from a Create Account or sign-in page, its Sign In (if needed), then Forgot your password?, then the email and its button.
  //   stage 'set': on the page the reset email opened, the saved login's password (the one the site turned down, so never the site's own)
  //     into the new-password boxes; with none saved, a new strong one, saved first. Then signing in with it works again.
  // Never for another email than the one asked for; no password or field value leaves this function.
  // -> { ok: true, did: 'reset-sent' | 'password-reset', site, savedIn? } | { ok: false, reason, site, pageSaid? }
  async function resetFor(wc, who = {}) {
    const tab = wc && !wc.isDestroyed() ? deps.tabOf(wc) : null;
    if (!tab) return { ok: false, reason: 'closed', site: '' };
    const on = signInEnabled();
    if (!on) return { ok: false, reason: unavailable() || 'off', site: '' };
    if (deps.outsideDriver?.()) return { ok: false, reason: 'driven', site: '' };
    const email = cleanUsername(String(who.email || '')) || '';
    if (!email) return { ok: false, reason: 'no-email', site: '' };
    let forgot = false;
    let revealed = false;
    for (let step = 0; step < 4; step++) {
      const v = verdictFor(tab, on);
      if (!v.ok) return { ok: false, reason: v.reason, site: v.site };
      const site = v.site;
      if (never().includes(site)) return { ok: false, reason: 'never', site };
      let scan;
      try { scan = await run(tab, page.accountScan()); } catch { scan = null; }
      if (!scan) return { ok: false, reason: 'none', site };
      if (who.stage === 'set') {
        const op = deps.passwordManager?.();
        const manager = op?.connected() ? op.name() : '';
        let logins;
        try { logins = vault.forSite(site).map((l) => ({ ...l, from: 'lumen' })); } catch { return { ok: false, reason: 'locked', site }; }
        if (manager) { try { logins = [...(await op.forSite(site)).map((l) => ({ ...l, from: 'manager' })), ...logins]; } catch { /* Lumen's own, below */ } }
        const same = logins.find((l) => l.username.toLowerCase() === email.toLowerCase());
        let password = '';
        let savedIn = same?.from || 'lumen';
        if (same?.from === 'manager') { try { password = String((await op.get(same.id))?.password || ''); } catch { password = ''; } } else if (same) { try { password = String(vault.get(same.id)?.password || ''); } catch { password = ''; } }
        if (!password) {
          password = generator.generatePassword({ length: 20, symbols: true, minLength: scan.minLength, maxLength: scan.maxLength, pattern: scan.pattern }, (n) => crypto.randomBytes(n));
          savedIn = 'lumen';
          if (manager) { try { await op.save({ site, url: wc.getURL(), username: email, password }); savedIn = 'manager'; } catch { savedIn = 'lumen'; } }
          if (savedIn === 'lumen') { try { vault.upsert({ site, username: email, password }); } catch { return { ok: false, reason: 'save', site }; } }
        }
        stateFor(tab).filled.add(site);
        stateFor(tab).kept.set(site, password);
        let r;
        try { r = await run(tab, page.newPassword(password)); } catch { r = 'none'; }
        if (r === 'invalid') return { ok: false, reason: 'form-invalid', site, savedIn };
        if (r !== 'submitted') return { ok: false, reason: 'no-reset-form', site };
        await settle(wc);
        let after;
        try { after = await run(tab, page.accountScan()); } catch { after = null; }
        if (after?.kind === 'signup' && (after.invalid || after.error)) return { ok: false, reason: 'reset-refused', site, ...(after.error ? { pageSaid: after.error } : {}) };
        for (const l of logins) turnedDownBefore.delete(`${site}\n${l.from}:${l.id}`); // (its password is the site's now)
        return { ok: true, did: 'password-reset', site, savedIn, ...(manager ? { manager } : {}) };
      }
      if (forgot && scan.kind === 'username') {
        let r;
        try { r = await run(tab, page.requestReset(email)); } catch { r = 'none'; }
        if (r !== 'submitted') return { ok: false, reason: 'no-reset', site };
        await settle(wc);
        return { ok: true, did: 'reset-sent', site };
      }
      if (!forgot && scan.forgotLink) { forgot = true; await run(tab, page.openForgot()).catch(() => false); await settle(wc); continue; }
      if (!forgot && !revealed && scan.signInLink !== false && scan.kind !== 'signin') { revealed = true; const clicked = await run(tab, page.openSignIn()).catch(() => false); if (clicked) { await settle(wc); continue; } }
      return { ok: false, reason: 'no-reset', site };
    }
    return { ok: false, reason: 'steps', site: '' };
  }

  // [email codes] The emailed-code step after a chat's sign_in (features/email-codes.js finish, main.js aiSignIn): its page scripts run in
  // this module's own world, on a tab the vault works in (verdict()), never while an outside program drives Lumen. The code goes from main.js
  // straight into the page's field here; the tab counts as filled on the site, so the AI's run_script is refused there (it could read the field).
  // -> { site, scan(), enter(code), clear(), settle() } | { reason } when Lumen may not act on this tab.
  function emailStep(wc) {
    const tab = wc && !wc.isDestroyed() ? deps.tabOf(wc) : null;
    if (!tab) return { reason: 'closed' };
    if (deps.outsideDriver?.()) return { reason: 'driven' };
    const v = verdictFor(tab, signInEnabled());
    if (!v.ok) return { reason: v.reason };
    const EC = require('./email-codes');
    const same = () => verdictFor(tab, signInEnabled()).site === v.site; // (the tab may have moved to another site meanwhile)
    return {
      site: v.site,
      scan: () => (same() ? run(tab, EC.scanScript()) : null),
      enter: (code) => { if (!same()) return 'none'; stateFor(tab).filled.add(v.site); return run(tab, EC.enterScript(code)); },
      clear: () => (same() ? run(tab, EC.clearScript()) : 0),
      settle: () => settle(wc),
    };
  }

  // The key button's menu: one "Fill" per saved login for this site, then Manage passwords.
  function fillItems(tab) {
    const v = verdictFor(tab);
    let logins = [];
    try { logins = v.ok ? vault.forSite(v.site) : []; } catch {}
    return logins.map((l) => ({
      label: deps.t('passwords.fillAs', { username: l.username || deps.t('passwords.noUsername') }),
      click: () => { fillLogin(tab, l.id); },
    }));
  }
  function menuTemplate(tab) {
    const items = fillItems(tab);
    if (items.length) items.push({ type: 'separator' });
    items.push({ label: deps.t('passwords.manage'), click: () => deps.openSettings('passwords') });
    return items;
  }

  // Right-click in a text field on a site with saved logins: the same Fill items.
  function contextMenuItems(tab, params) {
    if (!tab || !params?.isEditable) return [];
    const items = fillItems(tab);
    return items.length ? [...items, { type: 'separator' }] : [];
  }

  // The bar's buttons and the key button (UI_ONLY_IPC 'passwords:act').
  function act(tab, action) {
    if (!tab || !live(tab)) return;
    const st = stateFor(tab);
    const offer = st.offer;
    if (action === 'menu') { deps.popupMenu(menuTemplate(tab)); return; }
    st.offer = null;
    if (offer?.generated) { /* already saved: the bar only said so */ } else if (offer && action === 'save' && enabled()) {
      try { vault.upsert(offer); } catch (err) { deps.notify?.(deps.t('passwords.saveFailed'), err.message); }
    } else if (offer && action === 'never') {
      deps.writeSettings({ ...deps.readSettings(), passwordsNever: cleanNever([...never(), offer.site]) });
    }
    deps.sendTabs();
  }

  // Save passwords off: open pages stop watching, offers go.
  function stopAll() {
    for (const tab of deps.allTabs()) {
      const st = states.get(tab);
      if (!st) continue;
      st.offer = null;
      st.armed = 0;
      st.offering = 0;
      run(tab, page.STOP).catch(() => {});
    }
  }
  function armAll() { for (const tab of deps.allTabs()) if (live(tab) && !live(tab).isLoading()) arm(tab); }

  // ---- the settings page (settings:passwords-*) ----
  function settingsState() {
    let count = 0;
    let error = null;
    try { count = vault.count(); } catch (err) { error = err.message; }
    return { enabled: enabled(), unavailable: unavailable(), count, error, never: never() };
  }
  const listed = () => { try { return vault.list(); } catch { return []; } };

  async function setEnabled(on) {
    if (on) {
      const why = unavailable();
      if (why) return { ...settingsState(), refused: why };
      deps.writeSettings({ ...deps.readSettings(), savePasswords: true });
      armAll();
      deps.sendTabs();
      return settingsState();
    }
    deps.writeSettings({ ...deps.readSettings(), savePasswords: false });
    stopAll();
    deps.sendTabs();
    if (vault.exists()) {
      // Keep is the default (and what closing the dialog does).
      const answer = await deps.confirm({ message: deps.t('passwords.offDelete'), detail: deps.t('passwords.offDelete.detail'), buttons: [deps.t('passwords.keep'), deps.t('passwords.deleteAll')], defaultId: 0 });
      if (answer === 1) vault.clear();
    }
    return settingsState();
  }

  async function reveal(id) {
    const ok = await deps.reauth(deps.t('passwords.reauth.reveal'));
    if (!ok) return null;
    try { return vault.get(id)?.password ?? null; } catch { return null; }
  }

  async function copy(id) {
    const ok = await deps.reauth(deps.t('passwords.reauth.copy'));
    if (!ok) return false;
    let password = null;
    try { password = vault.get(id)?.password ?? null; } catch {}
    if (!password) return false;
    deps.clipboard.writeText(password);
    setTimeout(() => { try { if (deps.clipboard.readText() === password) deps.clipboard.clear(); } catch {} }, CLIPBOARD_MS).unref?.();
    return true;
  }

  // Settings → Saved passwords → Generate a password. Made here with crypto.randomBytes; the page shows
  // it and Copy puts it on the clipboard, cleared after 30 seconds like a saved one. Never kept or logged.
  function generate(opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const length = Math.min(Math.max(Math.round(Number(o.length)) || generator.DEFAULT_LENGTH, generator.MIN_LENGTH), generator.MAX_LENGTH);
    return generator.generatePassword({ length, symbols: o.symbols !== false }, (n) => crypto.randomBytes(n));
  }
  function copyText(text) {
    if (typeof text !== 'string' || !text || text.length > generator.MAX_LENGTH || /[\u0000-\u001f\u007f]/.test(text)) return false;
    deps.clipboard.writeText(text);
    setTimeout(() => { try { if (deps.clipboard.readText() === text) deps.clipboard.clear(); } catch {} }, CLIPBOARD_MS).unref?.();
    return true;
  }

  async function deleteAll() {
    const answer = await deps.confirm({ message: deps.t('passwords.deleteAll.confirm'), detail: deps.t('passwords.deleteAll.detail'), buttons: [deps.t('dialog.cancel'), deps.t('passwords.deleteAll')], defaultId: 0 });
    if (answer === 1) vault.clear();
    return settingsState();
  }

  // Import a passwords export the user picks (Google Password Manager / Chrome, Safari, iCloud Passwords
  // for Windows, Firefox, Bitwarden): a preview with the counts first, then the merge, then the offer to
  // move the file to the Trash (it holds every password in plain text). Only the file the user picked
  // is read: no other app's password store. From Settings and from the ⋯ menu's Import submenu.
  // -> { cancelled } | { error, message?, skipped? } | { added, updated, unchanged, kept, duplicates,
  //    skipped, source, turnedOn, deleted, file }
  async function importFile() {
    if (unavailable()) return { error: 'unavailable' };
    const file = await deps.pickCsv();
    if (!file) return { cancelled: true };
    let text;
    try {
      if (fs.statSync(file).size > MAX_IMPORT_BYTES) return { error: 'too-big' };
      text = fs.readFileSync(file, 'utf8');
    } catch { return { error: 'unreadable' }; }
    const parsed = importCsv(text);
    if (parsed.error) return { error: parsed.error };
    let plan;
    try { plan = planImport(parsed.logins, (site, username) => vault.find(site, username)); } catch (err) { return { error: 'save', message: err.message }; }
    const total = plan.add.length + plan.replace.length + plan.same;
    if (!total) return { error: 'none', skipped: parsed.skipped };

    // The preview. With logins saved here under another password: keep Lumen's (the default: what was
    // saved here is usually newer than an export) or take the file's. Closing it cancels.
    const T = deps.t;
    const lines = [
      plan.add.length && T('passwords.import.new', { count: plan.add.length }),
      plan.same && T('passwords.import.same', { count: plan.same }),
      plan.replace.length && T('passwords.import.conflict', { count: plan.replace.length }),
      plan.duplicates && T('passwords.import.duplicates', { count: plan.duplicates }),
      parsed.skipped && T('passwords.import.skipped', { count: parsed.skipped }),
      !enabled() && T('passwords.import.turnsOn'),
    ].filter(Boolean);
    const buttons = plan.replace.length
      ? [T('dialog.cancel'), T('passwords.import.keepMine'), T('passwords.import.useFile')]
      : [T('dialog.cancel'), T('passwords.import.button')];
    const nothingNew = !plan.add.length && !plan.replace.length;
    const answer = nothingNew ? 1 : await deps.confirm({
      message: T(`passwords.import.preview.${parsed.source}`, { count: total }),
      detail: lines.join('\n'), buttons, defaultId: 1, cancelId: 0,
    });
    if (answer !== 1 && answer !== 2) return { cancelled: true };
    const take = answer === 2 ? [...plan.add, ...plan.replace] : plan.add;
    let done;
    try { done = vault.upsertMany(take); } catch (err) { return { error: 'save', message: err.message }; }
    let turnedOn = false;
    if (!enabled()) {
      deps.writeSettings({ ...deps.readSettings(), savePasswords: true });
      armAll();
      deps.sendTabs();
      turnedOn = true;
    }

    // The export is plain text: suggest moving it to the Trash (the default). Closing the dialog keeps it.
    let deleted = false;
    const name = path.basename(file);
    const del = await deps.confirm({
      message: nothingNew ? T('passwords.import.allSaved', { count: total }) : T('passwords.import.done', { count: done.created + done.updated }),
      detail: T('passwords.import.deleteFile', { name }),
      buttons: [T('passwords.import.keepFile'), T('passwords.import.trashFile')], defaultId: 1, cancelId: 0,
    });
    if (del === 1) {
      try { await deps.trash(file); } catch {}
      deleted = !fs.existsSync(file);
      if (!deleted) deps.notify?.(T('passwords.import.trashFailed'), file);
    }
    return {
      added: done.created, updated: done.updated, unchanged: plan.same, kept: answer === 2 ? 0 : plan.replace.length,
      duplicates: plan.duplicates, skipped: parsed.skipped, source: parsed.source, turnedOn, deleted, file: name,
    };
  }

  // Every channel answers the settings page's own document only (deps.isSettingsSender), on top of
  // main.js's gate for settings:*. Inputs are checked here; ids are the vault's own. main.js registers
  // CHANNELS itself (so this module loads only once it's needed) and passes calls to invoke().
  const handlers = {
    'settings:passwords-state': () => settingsState(),
    'settings:passwords-set-enabled': (on) => setEnabled(on === true),
    'settings:passwords-list': () => listed(),
    'settings:passwords-reveal': (id) => (cleanId(id) ? reveal(id) : null),
    'settings:passwords-copy': (id) => (cleanId(id) ? copy(id) : false),
    'settings:passwords-update': (id, change) => {
      if (!cleanId(id) || !change || typeof change !== 'object') throw new Error('Invalid login');
      const next = {};
      if (change.username !== undefined) next.username = change.username;
      if (change.password !== undefined) next.password = change.password;
      vault.update(id, next);
      return listed();
    },
    'settings:passwords-delete': (id) => { if (cleanId(id)) vault.remove(id); return listed(); },
    'settings:passwords-delete-all': () => deleteAll(),
    'settings:passwords-import': () => importFile(),
    'settings:passwords-generate': (opts) => generate(opts),
    'settings:passwords-copy-generated': (text) => copyText(text),
    // [password managers] Saved passwords → Password manager (features/password-managers.js). A secret comes in once, on Connect (or
    // Unlock), and never goes back out.
    'settings:passwords-pm-state': (id) => deps.passwordManager().status(typeof id === 'string' ? id : undefined),
    'settings:passwords-pm-install': (id) => deps.passwordManager().install(String(id ?? '')),
    'settings:passwords-pm-connect': (a) => deps.passwordManager().connect(String(a?.provider ?? ''), a?.fields && typeof a.fields === 'object' ? { ...a.fields } : {}),
    'settings:passwords-pm-vault': (id) => deps.passwordManager().chooseVault(typeof id === 'string' ? id : ''),
    'settings:passwords-pm-unlock': (master) => deps.passwordManager().unlock(typeof master === 'string' ? master : ''),
    'settings:passwords-pm-disconnect': () => deps.passwordManager().disconnect(),
    'settings:passwords-pm-pick': async (kind) => (kind === 'database' || kind === 'keyFile' ? (await deps.pickFile?.(kind)) || null : null),
    'settings:passwords-pm-help': (a) => { const p = require('./password-managers').PROVIDERS[String(a?.provider ?? '')]; if (p) deps.openPage?.(a?.which === 'cli' ? p.cliHelp : p.help); return Boolean(p); },
    'settings:passwords-never-remove': (site) => {
      if (!validSite(site)) return settingsState();
      deps.writeSettings({ ...deps.readSettings(), passwordsNever: never().filter((s) => s !== site) });
      return settingsState();
    },
  };
  function invoke(channel, event, ...args) {
    if (!Object.hasOwn(handlers, channel) || !deps.isSettingsSender(event)) throw new Error('Not allowed');
    return handlers[channel](...args);
  }
  const register = (ipcMain) => { for (const channel of Object.keys(handlers)) ipcMain.handle(channel, (event, ...args) => invoke(channel, event, ...args)); };

  return { attach, stateOf, act, filledIn, contextMenuItems, fillLogin, signInFor, resetFor, signInEnabled, emailStep, register, invoke, channels: () => Object.keys(handlers), setEnabled, settingsState, unavailable, enabled, importFile, vault };
}

module.exports = {
  createPasswords, createVault, verdict, siteOf, validSite, cleanNever, cleanEntries, cleanUsername, cleanPassword, parseCsv, importCsv, planImport,
  FILE_NAME, MAX_ENTRIES, MAX_PASSWORD, MAX_USERNAME,
};
