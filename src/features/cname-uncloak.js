// [cname] CNAME uncloaking for the built-in ad blocker (setting adblockCname; features/adblock.js asks for it).
//
// Cloaking: a tracker is served from a subdomain of the site you are on (metrics.example.com), and that name is a CNAME for the
// tracker's own host (example.tracker.net). A list that blocks tracker.net never sees the first-party name. uBlock Origin on
// Firefox looks the CNAME up and matches the real host; Chromium has no such extension API, so Lumen does it itself.
//
// This file only answers "what is the canonical name of this host?". Matching it against the lists is adblock.js's job.
//  - A lookup waits only a short time (400 ms), and any failure answers "no CNAME" (fails open).
//  - Answers are cached with a time limit, bounded in size, and kept in the profile folder (host -> canonical name) so the
//    next launch starts warm. An answer past its time is used at once while a new one is fetched in the background.
//    A lookup made for a private window or another isolated session is kept in memory only.
//  - With a secure DNS provider chosen (Settings → Network and proxy), the question goes to that provider as a DNS-over-HTTPS
//    query (RFC 8484) and the system's resolver is never used, not even when the provider fails. Otherwise Node's resolver is.
// Loaded on the first request that needs it (adblock.js requires it lazily): it is not part of the start-up path.
'use strict';
const fs = require('fs');

const POSITIVE_TTL_MS = 6 * 60 * 60 * 1000; // a CNAME was found
const NEGATIVE_TTL_MS = 12 * 60 * 60 * 1000; // none (the common case)
const STALE_MAX_MS = 7 * 24 * 60 * 60 * 1000; // an answer past its time is still used, while a new one is fetched, for up to this long
const FAIL_TTL_MS = 60 * 1000; // the lookup failed or timed out: no new wait for this host for a minute
const TIMEOUT_MS = 400;
const MAX_ENTRIES = 2000;
const MAX_INFLIGHT = 16;
const MAX_HOPS = 4;
const SAVE_DELAY_MS = 5000;
const MAX_DOH_BYTES = 4096;

// ---------- DNS wire format (RFC 1035; the DoH body is the same message) ----------

const TYPE_A = 1;
const TYPE_CNAME = 5;

// A query for `name` (id 0 as RFC 8484 advises, recursion desired, one question, class IN). null for a name that can't be sent.
// `pad`: an EDNS(0) padding option (RFC 7830) so the message is a multiple of 128 bytes (RFC 8467), for the DoH request.
function encodeQuery(name, type = TYPE_A, { pad = false } = {}) {
  const labels = String(name).replace(/\.$/, '').split('.');
  let size = 1;
  for (const l of labels) { if (!l || l.length > 63 || !/^[\x21-\x7e]+$/.test(l)) return null; size += 1 + l.length; }
  if (size > 255) return null;
  const base = 12 + size + 4;
  // OPT record: root name, type 41, UDP size 1232, no flags, one option (12, padding) of zeros up to the next multiple of 128 bytes.
  const opt = pad ? 11 + 4 : 0;
  const fill = pad ? (128 - ((base + opt) % 128)) % 128 : 0;
  const buf = Buffer.alloc(base + opt + fill);
  buf.writeUInt16BE(0x0100, 2); // flags: RD
  buf.writeUInt16BE(1, 4); // QDCOUNT
  if (pad) buf.writeUInt16BE(1, 10); // ARCOUNT
  let at = 12;
  for (const l of labels) { buf[at++] = l.length; buf.write(l, at, 'latin1'); at += l.length; }
  buf[at++] = 0;
  buf.writeUInt16BE(type, at); buf.writeUInt16BE(1, at + 2);
  if (pad) {
    at += 4;
    buf[at] = 0; buf.writeUInt16BE(41, at + 1); buf.writeUInt16BE(1232, at + 3); buf.writeUInt32BE(0, at + 5);
    buf.writeUInt16BE(4 + fill, at + 9); buf.writeUInt16BE(12, at + 11); buf.writeUInt16BE(fill, at + 13);
  }
  return buf;
}

// A name at `at`, following compression pointers. { name, next } (next: where the record continues), or null when malformed.
function readName(buf, at) {
  const labels = [];
  let next = -1;
  let jumps = 0;
  for (;;) {
    if (at >= buf.length) return null;
    const len = buf[at];
    if (len === 0) { if (next < 0) next = at + 1; break; }
    if ((len & 0xc0) === 0xc0) {
      if (at + 1 >= buf.length || ++jumps > 16) return null;
      if (next < 0) next = at + 2;
      at = ((len & 0x3f) << 8) | buf[at + 1];
      continue;
    }
    if (len > 63 || at + 1 + len > buf.length) return null;
    labels.push(buf.toString('latin1', at + 1, at + 1 + len));
    at += 1 + len;
  }
  return { name: labels.join('.').toLowerCase(), next };
}

// A response message -> { rcode, cnames: Map(owner -> target) } or null when it is malformed.
function decodeResponse(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12 || !(buf[2] & 0x80)) return null; // (QR must be set)
  const rcode = buf[3] & 0x0f;
  const qd = buf.readUInt16BE(4);
  const an = buf.readUInt16BE(6);
  let at = 12;
  for (let i = 0; i < qd; i++) {
    const q = readName(buf, at);
    if (!q || q.next + 4 > buf.length) return null;
    at = q.next + 4;
  }
  const cnames = new Map();
  for (let i = 0; i < an; i++) {
    const owner = readName(buf, at);
    if (!owner || owner.next + 10 > buf.length) return null;
    const type = buf.readUInt16BE(owner.next);
    const rdlen = buf.readUInt16BE(owner.next + 8);
    const data = owner.next + 10;
    if (data + rdlen > buf.length) return null;
    if (type === TYPE_CNAME) {
      const target = readName(buf, data);
      if (!target) return null;
      cnames.set(owner.name, target.name);
    }
    at = data + rdlen;
  }
  return { rcode, cnames };
}

// The name a chain of CNAME records leads to from `name` (the last one), or null when there is none.
function canonicalOf(cnames, name) {
  let cur = String(name).toLowerCase().replace(/\.$/, '');
  let last = null;
  for (let hop = 0; hop < 8 && cnames.has(cur); hop++) { last = cnames.get(cur); cur = last; }
  return last && last !== name ? last : null;
}

const cleanName = (n) => String(n || '').trim().toLowerCase().replace(/\.$/, '');
const validHost = (h) => typeof h === 'string' && h.length <= 253 && /^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/.test(h) && !/^[0-9.]+$/.test(h);

// ---------- the two ways to ask ----------

// `fetchImpl` -> a function host -> canonical name or null (throws when the answer could not be had). The query is a POST of the DNS
// message to the server's address (a {?dns} template variable is dropped: RFC 8484 servers take both forms).
function dohLookup(server, fetchImpl) {
  return async (host) => {
    const query = encodeQuery(host, TYPE_A, { pad: true });
    if (!query) return null;
    const res = await fetchImpl(server.replace(/\{[^}]*\}/g, ''), {
      method: 'POST',
      credentials: 'omit', // (no cookies to or from the resolver)
      cache: 'no-store',
      headers: { 'content-type': 'application/dns-message', accept: 'application/dns-message' },
      body: query,
    });
    if (!res.ok) throw new Error(`DoH ${res.status}`);
    const body = Buffer.from(await res.arrayBuffer());
    if (body.length > MAX_DOH_BYTES) throw new Error('DoH answer too large');
    const out = decodeResponse(body);
    if (!out) throw new Error('DoH answer unreadable');
    if (out.rcode === 3) return null; // the name does not exist
    if (out.rcode !== 0) throw new Error(`DoH rcode ${out.rcode}`);
    return canonicalOf(out.cnames, host);
  };
}

// Node's resolver (c-ares, the system's DNS servers), a hop at a time. A name with no CNAME (ENODATA / ENOTFOUND) is an answer; the rest throw.
function systemLookup(resolveCname) {
  return async (host) => {
    let cur = host;
    let last = null;
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      let found;
      try { found = await resolveCname(cur); } catch (err) {
        if (err && (err.code === 'ENODATA' || err.code === 'ENOTFOUND')) break;
        if (hop === 0) throw err;
        break; // (a later hop failing: what was found so far)
      }
      const next = cleanName(Array.isArray(found) ? found[0] : found);
      if (!next || next === cur) break;
      last = next;
      cur = next;
    }
    return last;
  };
}

// ---------- $cname exceptions (uBlock Origin's own: @@||host^$cname) ----------

// The hosts named by `@@||host^$cname` lines of filter lists, which uBlock Origin's lists use to switch uncloaking off where it broke a site
// (the engine drops $cname filters, so adblock-lists.js reads them from the list text). `host.*` stands for the host with any public suffix.
function extractCnameExceptions(texts) {
  const out = new Set();
  for (const text of [].concat(texts)) {
    for (const line of String(text).split('\n')) {
      const m = /^@@\|\|([a-z0-9._-]+(?:\.\*)?)\^?\$cname\s*$/i.exec(line.trim());
      if (m) out.add(m[1].toLowerCase());
    }
  }
  return [...out].sort();
}

// { skips(host) }: whether uncloaking is off for this host (the host or a parent of it is named). Answers are remembered per host (bounded).
function createExceptions(patterns) {
  const exact = new Set();
  const wild = [];
  for (const p of patterns || []) { if (typeof p !== 'string') continue; if (p.endsWith('.*')) wild.push(p.slice(0, -2)); else exact.add(p); }
  const memo = new Map();
  const named = (host) => {
    for (let h = host; ; h = h.slice(h.indexOf('.') + 1)) {
      if (exact.has(h)) return true;
      if (!h.includes('.')) return false;
    }
  };
  function decide(host) {
    if (named(host)) return true;
    if (!wild.length) return false;
    const suffix = require('tldts-experimental').parse(host).publicSuffix;
    if (!suffix) return false;
    return wild.some((base) => { const full = `${base}.${suffix}`; return host === full || host.endsWith(`.${full}`); });
  }
  return {
    size: exact.size + wild.length,
    skips(host) {
      let v = memo.get(host);
      if (v === undefined) { v = decide(host); if (memo.size >= 500) memo.clear(); memo.set(host, v); }
      return v;
    },
  };
}

// ---------- the resolver ----------

// deps (all injectable for tests):
//   resolveCname(host) -> Promise<string[]>   Node's dns.promises.resolveCname
//   fetch(url, init)   -> Promise<Response>   the DoH request
//   server()           -> the DoH server address when secure DNS is on, '' otherwise (asked on every lookup: the setting can change)
//   systemAllowed()    -> false when the system's resolver must not be used (a proxy is set: Node's resolver would go around it)
//   now()              -> ms                  the clock
//   file               -> where the cache is kept ('' for none)
//   timeoutMs, ttl (ms for found), negativeTtl, staleMax, failTtl, max, maxInflight, saveDelayMs
function createResolver(deps = {}) {
  const now = deps.now || Date.now;
  const timeoutMs = deps.timeoutMs ?? TIMEOUT_MS;
  const ttl = deps.ttl ?? POSITIVE_TTL_MS;
  const negativeTtl = deps.negativeTtl ?? NEGATIVE_TTL_MS;
  const staleMax = deps.staleMax ?? STALE_MAX_MS;
  const failTtl = deps.failTtl ?? FAIL_TTL_MS;
  const max = deps.max ?? MAX_ENTRIES;
  const maxInflight = deps.maxInflight ?? MAX_INFLIGHT;
  const saveDelay = deps.saveDelayMs ?? SAVE_DELAY_MS;
  const cache = new Map(); // host -> { c: canonical name or null, exp, p: kept on disk }
  const fails = new Map(); // host -> time until which a failed lookup is not repeated (bounded like the cache)
  const inflight = new Map(); // host -> { promise, persist }
  let saveTimer = null;
  let dirty = false;
  let saving = Promise.resolve();
  let generation = 0; // bumped by forget(): a lookup that started before it is not stored

  if (deps.file) {
    try {
      const saved = JSON.parse(fs.readFileSync(deps.file, 'utf8'));
      const t = now();
      if (saved && saved.v === 1 && saved.entries && typeof saved.entries === 'object') {
        for (const [host, e] of Object.entries(saved.entries)) {
          if (!validHost(host) || !Array.isArray(e) || typeof e[1] !== 'number' || e[1] + staleMax <= t || cache.size >= max) continue;
          const c = e[0] === '' ? null : e[0];
          if (c !== null && !validHost(c)) continue;
          cache.set(host, { c, exp: e[1], p: true });
        }
      }
    } catch { /* none yet, or unreadable: starts empty */ }
  }

  function markFail(host) {
    fails.delete(host);
    fails.set(host, now() + failTtl);
    while (fails.size > max) fails.delete(fails.keys().next().value);
  }

  // undefined: not known (ask lookup); null: no CNAME (or a failed lookup not worth repeating now); string: the canonical name.
  // An answer past its time is returned all the same (up to staleMax) and a new one is fetched in the background.
  function peek(host) {
    const e = cache.get(host);
    const t = now();
    if (e) {
      if (e.exp > t) return e.c;
      if (t - e.exp > staleMax) cache.delete(host);
      else {
        const f = fails.get(host);
        if (!(f !== undefined && f > t) && !inflight.has(host)) startJob(host, e.p);
        return e.c;
      }
    }
    const f = fails.get(host);
    if (f !== undefined) { if (f > t) return null; fails.delete(host); }
    return undefined;
  }

  function store(host, c, persist) {
    cache.delete(host); // (re-inserted: newest last)
    cache.set(host, { c, exp: now() + (c ? ttl : negativeTtl), p: persist });
    fails.delete(host);
    while (cache.size > max) cache.delete(cache.keys().next().value);
    if (persist && deps.file) schedule();
  }

  function schedule() {
    dirty = true;
    if (saveTimer) return;
    saveTimer = setTimeout(() => { saveTimer = null; flush(); }, saveDelay);
    saveTimer.unref?.();
  }
  // Writes the entries meant for disk (a temporary file, then a rename: a crash leaves the old file whole). Answers past their time
  // stay in it, to be used while renewed.
  function flush() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (!deps.file || !dirty) return saving;
    dirty = false;
    const t = now();
    const entries = {};
    for (const [host, e] of cache) if (e.p && e.exp + staleMax > t) entries[host] = [e.c || '', e.exp];
    const tmp = `${deps.file}.tmp`;
    saving = saving.then(() => fs.promises.writeFile(tmp, JSON.stringify({ v: 1, entries }))
      .then(() => fs.promises.rename(tmp, deps.file))).catch(() => {});
    return saving;
  }
  // Clear browsing data: nothing remembered, in memory or on disk.
  function forget() {
    generation++;
    cache.clear();
    fails.clear();
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    dirty = false;
    if (deps.file) saving = saving.then(() => fs.promises.rm(deps.file, { force: true })).then(() => fs.promises.rm(`${deps.file}.tmp`, { force: true })).catch(() => {});
    return saving;
  }

  const askOnce = (host) => {
    const server = deps.server ? deps.server() : '';
    // Secure DNS on: only the DoH server is asked. No fallback to the system's resolver if it fails.
    if (server) return dohLookup(server, deps.fetch || globalThis.fetch)(host);
    return systemLookup(deps.resolveCname || ((h) => require('dns').promises.resolveCname(h)))(host);
  };
  const mayAsk = () => Boolean((deps.server && deps.server()) || !deps.systemAllowed || deps.systemAllowed());

  // The lookup of one host, shared by everyone who asks for it. null when none can be started (too many already, or no resolver may be used).
  function startJob(host, persist) {
    let job = inflight.get(host);
    if (job) { job.persist = job.persist || persist; return job; }
    if (inflight.size >= maxInflight || !mayAsk()) return null;
    const gen = generation;
    job = { persist };
    job.promise = Promise.resolve().then(() => askOnce(host)).then(
      (c) => {
        if (gen !== generation) return null;
        const name = c ? cleanName(c) : null;
        store(host, name && validHost(name) && name !== host ? name : null, job.persist);
        return cache.get(host).c;
      },
      () => { if (gen === generation) markFail(host); return null; },
    ).finally(() => { inflight.delete(host); });
    inflight.set(host, job);
    return job;
  }

  // Resolves with the canonical name or null. Never rejects, never waits longer than timeoutMs (the lookup itself goes on and is kept).
  function lookup(host, { persist = false } = {}) {
    const known = peek(host);
    if (known !== undefined) return Promise.resolve(known);
    if (!validHost(host)) return Promise.resolve(null);
    const job = startJob(host, persist);
    if (!job) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => { if (!cache.has(host)) markFail(host); resolve(null); }, timeoutMs);
      timer.unref?.();
      job.promise.then((c) => { clearTimeout(timer); resolve(c); });
    });
  }

  return { peek, lookup, flush, forget, size: () => cache.size, clear: () => { cache.clear(); fails.clear(); }, _cache: cache, _fails: fails };
}

// The resolver adblock.js uses: the cache file in the profile folder, the secure DNS setting (Settings → Network and proxy) read
// on every lookup, Chromium's network stack for the DoH request (its proxy and certificate settings), and, in a test run, the
// stand-in answers of LUMEN_TEST_CNAME (test-mode.js).
//  - The system's resolver is not used while a proxy is set (a fixed, PAC or auto-detected one): Node's resolver goes straight to the local
//    DNS servers, around the proxy. With a secure DNS provider chosen the lookup is a DoH request through Chromium's stack, which follows it.
//  - `exceptionsFile`: the `@@||host^$cname` hosts of the lists (written when the engine is built). Without one (an engine built by an older
//    Lumen, until the lists are renewed) uncloaking stays off: whether it would break a site is not known.
function createForApp({ file, exceptionsFile, readSettings }) {
  const testMode = require('../test-mode');
  const stand = testMode.standInCname();
  const resolver = createResolver({
    file,
    server: () => {
      const s = readSettings() || {};
      const cfg = require('../browser/secure-dns').resolverConfig(s.secureDns, s.secureDnsCustom);
      return cfg && cfg.secureDnsMode === 'secure' ? cfg.secureDnsServers[0] || '' : '';
    },
    systemAllowed: () => { const mode = (readSettings() || {}).proxy?.mode; return !mode || mode === 'system' || mode === 'direct'; },
    fetch: (url, init) => require('../browser/net-fetch').netFetch()(url, init),
    resolveCname: stand
      ? async (host) => { if (stand[host]) return [stand[host]]; const e = new Error('no record'); e.code = 'ENODATA'; throw e; }
      : undefined,
  });
  let exceptions = null;
  const loadExceptions = () => {
    const extra = testMode.standInCnameExceptions();
    let list = null;
    try { const saved = JSON.parse(fs.readFileSync(exceptionsFile, 'utf8')); if (Array.isArray(saved)) list = saved; } catch { /* not written yet */ }
    if (list === null && !stand && !extra) { exceptions = null; return; }
    exceptions = createExceptions([...(list || []), ...(extra || [])]);
  };
  loadExceptions();
  return Object.assign(resolver, {
    enabled: () => exceptions !== null,
    skips: (host) => exceptions !== null && exceptions.skips(host),
    reloadExceptions: loadExceptions,
  });
}

module.exports = {
  createResolver, createForApp, createExceptions, extractCnameExceptions, encodeQuery, decodeResponse, canonicalOf, dohLookup, systemLookup, validHost,
  TIMEOUT_MS, MAX_ENTRIES, NEGATIVE_TTL_MS, STALE_MAX_MS,
};
