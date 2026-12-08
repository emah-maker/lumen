// ---------- the release feed: what the newest GitHub release offers (used by features/updates.js) ----------
// Reads latest.yml / latest-mac.yml from the newest release of emah-maker/lumen and reports its version and
// the files (name, sha512, size) it lists. It downloads no installer: features/zip-update.js fetches the zip
// and checks its sha512 against the entry read here. This replaced electron-updater, which Lumen only used
// for this one file and which loaded 153 modules to do it.
//
// The only network call is one HTTPS GET of the release's yml through the update session
// (features/update-net.js). The final address after redirects must still be https on a GitHub host, or the
// answer is thrown away. The feed's file entries may be bare names (the usual case) or https URLs on a
// GitHub host; anything else is dropped, and the caller then builds the URL from the release page.
const { EventEmitter } = require('events');

const OWNER = 'emah-maker';
const REPO = 'lumen';
const MAX_YML_BYTES = 256 * 1024; // a real one is under 2 KB
const TIMEOUT_MS = 30e3;
const MAX_FILES = 64;

// github.com (the release redirect) and the hosts GitHub serves release files from.
function trustedHost(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  const h = u.hostname.toLowerCase();
  return h === 'github.com' || h === 'githubusercontent.com' || h.endsWith('.githubusercontent.com');
}

function ymlName(platform) {
  return platform === 'darwin' ? 'latest-mac.yml' : platform === 'linux' ? 'latest-linux.yml' : 'latest.yml';
}

function feedUrl(platform, { owner = OWNER, repo = REPO } = {}) {
  return `https://github.com/${owner}/${repo}/releases/latest/download/${ymlName(platform)}`;
}

function scalar(raw) {
  let v = String(raw).replace(/\s+#.*$/, '').trim();
  if (v.length >= 2 && v[0] === "'" && v[v.length - 1] === "'") return v.slice(1, -1).replace(/''/g, "'");
  if (v.length >= 2 && v[0] === '"' && v[v.length - 1] === '"') {
    try { return JSON.parse(v); } catch { return v.slice(1, -1); }
  }
  return v;
}

// The subset of YAML electron-builder writes for latest*.yml: top-level `key: value` lines and one
// `files:` list of `- url: …` items with `key: value` lines under each. Other keys (releaseNotes, blocks
// under unknown keys) are skipped. Returns { version, path, sha512, releaseDate, files: [{url, sha512, size}] }.
function parseYml(text) {
  const out = { files: [] };
  let inFiles = false;
  let cur = null;
  for (const line of String(text).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const top = /^([A-Za-z][\w-]*):(?:\s+(.*)|\s*)$/.exec(line);
    if (top) {
      inFiles = top[1] === 'files';
      cur = null;
      if (!inFiles && top[2] !== undefined && !/^[|>]/.test(top[2])) out[top[1]] = scalar(top[2]);
      continue;
    }
    if (!inFiles) continue; // an indented block under some other key
    const item = /^\s*-\s+([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (item) {
      cur = {};
      out.files.push(cur);
      cur[item[1]] = scalar(item[2]);
      continue;
    }
    const prop = /^\s+([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (prop && cur) cur[prop[1]] = scalar(prop[2]);
  }
  return out;
}

const VERSION = /^\d+(\.\d+){1,3}(-[0-9A-Za-z.]+)?$/;
const SHA512 = /^[A-Za-z0-9+/]{86}==$/; // base64 of 64 bytes

// A parsed feed checked for use: a valid version, and files with a sane name or GitHub https URL, a
// well-formed sha512 and a size. Throws when the version is missing or malformed.
function validate(feed) {
  if (!VERSION.test(String(feed.version || ''))) throw new Error('The release feed has no valid version.');
  const files = [];
  for (const f of feed.files.slice(0, MAX_FILES)) {
    const url = String(f.url || '');
    const bare = url && !/[\\/:?#]/.test(url) && !url.includes('..');
    if (!bare && !trustedHost(url)) continue;
    const sha512 = SHA512.test(String(f.sha512 || '')) ? f.sha512 : '';
    const size = Number(f.size);
    files.push({ url, sha512, size: Number.isFinite(size) && size > 0 ? size : 0 });
  }
  return { version: feed.version, releaseDate: String(feed.releaseDate || ''), files };
}

// Reads the response body as text, at most MAX_YML_BYTES.
async function readCapped(res) {
  const text = await res.text();
  if (text.length > MAX_YML_BYTES) throw new Error('The release feed is too large.');
  return text;
}

// A stand-in for electron-updater's autoUpdater, as features/updates.js uses it: checkForUpdates() resolves
// { updateInfo } and emits 'update-available' (with the release's info) or 'update-not-available' or
// 'error'. deps: { getNet: async () => { fetch }, current: () => installed version, platform, isNewer }.
function createFeed(deps) {
  const feed = new EventEmitter();
  feed.checkForUpdates = async () => {
    try {
      const net = await deps.getNet();
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : null;
      let text;
      try {
        const res = await net.fetch(feedUrl(deps.platform || process.platform), { headers: { Accept: 'text/yaml, text/plain, */*' }, signal: ctl?.signal });
        if (res.url && !trustedHost(res.url)) throw new Error('The release feed came from an unexpected address.');
        if (!res.ok) throw new Error(`Cannot read the release feed (HTTP ${res.status}).`);
        text = await readCapped(res);
      } finally {
        if (timer) clearTimeout(timer);
      }
      const updateInfo = validate(parseYml(text));
      if (deps.isNewer(updateInfo.version, deps.current())) feed.emit('update-available', updateInfo);
      else feed.emit('update-not-available', updateInfo);
      return { updateInfo };
    } catch (err) {
      feed.emit('error', err);
      throw err;
    }
  };
  return feed;
}

module.exports = { createFeed, parseYml, validate, feedUrl, trustedHost, ymlName };
