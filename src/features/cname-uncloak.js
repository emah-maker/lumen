// [cname] CNAME uncloaking for the built-in ad blocker (setting adblockCname; features/adblock.js asks for it).
//
// Cloaking: a tracker is served from a subdomain of the site you are on (metrics.example.com), and that name is a CNAME for the
// tracker's own host (example.tracker.net). A list that blocks tracker.net never sees the first-party name. uBlock Origin on
// Firefox looks the CNAME up and matches the real host; Chromium has no such extension API, so Lumen does it itself.
//
// This file only answers "what is the canonical name of this host?". Matching it against the lists is adblock.js's job.
//  - A lookup never delays a page for long: a short timeout, and any failure answers "no CNAME" (fails open).
//  - Answers are cached with a time limit, bounded in size, and kept in the profile folder (host -> canonical name) so the
//    next launch starts warm. A lookup made for a private window or another isolated session is kept in memory only.
//  - With a secure DNS provider chosen (Settings → Network and proxy), the question goes to that provider as a DNS-over-HTTPS
//    query (RFC 8484) and the system's resolver is never used, not even when the provider fails. Otherwise Node's resolver is.
// Loaded on the first request that needs it (adblock.js requires it lazily): it is not part of the start-up path.
'use strict';
const fs = require('fs');

const POSITIVE_TTL_MS = 6 * 60 * 60 * 1000; // a CNAME was found
const NEGATIVE_TTL_MS = 60 * 60 * 1000; // none (the common case)
const FAIL_TTL_MS = 60 * 1000; // the lookup failed or timed out: no new wait for this host for a minute
const TIMEOUT_MS = 1200;
const MAX_ENTRIES = 2000;
const MAX_INFLIGHT = 16;
const MAX_HOPS = 4;
const SAVE_DELAY_MS = 5000;
const MAX_DOH_BYTES = 4096;

// ---------- DNS wire format (RFC 1035; the DoH body is the same message) ----------

const TYPE_A = 1;
const TYPE_CNAME = 5;

// A query for `name` (id 0 as RFC 8484 advises, recursion desired, one question, class IN). null for a name that can't be sent.
function encodeQuery(name, type = TYPE_A) {
  const labels = String(name).replace(/\.$/, '').split('.');
  let size = 1;
  for (const l of labels) { if (!l || l.length > 63 || !/^[\x21-\x7e]+$/.test(l)) return null; size += 1 + l.length; }
  if (size > 255) return null;
  const buf = Buffer.alloc(12 + size + 4);
  buf.writeUInt16BE(0x0100, 2); // flags: RD
  buf.writeUInt16BE(1, 4); // QDCOUNT
  let at = 12;
  for (const l of labels) { buf[at++] = l.length; buf.write(l, at, 'latin1'); at += l.length; }
  buf[at++] = 0;
  buf.writeUInt16BE(type, at); buf.writeUInt16BE(1, at + 2);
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
    const query = encodeQuery(host, TYPE_A);
    if (!query) return null;
    const res = await fetchImpl(server.replace(/\{[^}]*\}/g, ''), {
      method: 'POST',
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

// ---------- the resolver ----------

// deps (all injectable for tests):
//   resolveCname(host) -> Promise<string[]>   Node's dns.promises.resolveCname
//   fetch(url, init)   -> Promise<Response>   the DoH request
//   server()           -> the DoH server address when secure DNS is on, '' otherwise (asked on every lookup: the setting can change)
//   now()              -> ms                  the clock
//   file               -> where the cache is kept ('' for none)
//   timeoutMs, ttl (ms for found), negativeTtl, failTtl, max, maxInflight, saveDelayMs
function createResolver(deps = {}) {
  const now = deps.now || Date.now;
  const timeoutMs = deps.timeoutMs ?? TIMEOUT_MS;
  const ttl = deps.ttl ?? POSITIVE_TTL_MS;
  const negativeTtl = deps.negativeTtl ?? NEGATIVE_TTL_MS;
  const failTtl = deps.failTtl ?? FAIL_TTL_MS;
  const max = deps.max ?? MAX_ENTRIES;
  const maxInflight = deps.maxInflight ?? MAX_INFLIGHT;
  const saveDelay = deps.saveDelayMs ?? SAVE_DELAY_MS;
  const cache = new Map(); // host -> { c: canonical name or null, exp, p: kept on disk }
  const fails = new Map(); // host -> time until which a failed lookup is not repeated
  const inflight = new Map(); // host -> { promise, persist }
  let saveTimer = null;
  let dirty = false;
  let saving = Promise.resolve();

  if (deps.file) {
    try {
      const saved = JSON.parse(fs.readFileSync(deps.file, 'utf8'));
      const t = now();
      if (saved && saved.v === 1 && saved.entries && typeof saved.entries === 'object') {
        for (const [host, e] of Object.entries(saved.entries)) {
          if (!validHost(host) || !Array.isArray(e) || typeof e[1] !== 'number' || e[1] <= t || cache.size >= max) continue;
          const c = e[0] === '' ? null : e[0];
          if (c !== null && !validHost(c)) continue;
          cache.set(host, { c, exp: e[1], p: true });
        }
      }
    } catch { /* none yet, or unreadable: starts empty */ }
  }

  // undefined: not known (ask lookup); null: no CNAME (or a failed lookup not worth repeating now); string: the canonical name.
  function peek(host) {
    const e = cache.get(host);
    const t = now();
    if (e) { if (e.exp > t) return e.c; cache.delete(host); }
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
  // Writes the entries meant for disk (a temporary file, then a rename: a crash leaves the old file whole).
  function flush() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (!deps.file || !dirty) return saving;
    dirty = false;
    const t = now();
    const entries = {};
    for (const [host, e] of cache) if (e.p && e.exp > t) entries[host] = [e.c || '', e.exp];
    const tmp = `${deps.file}.tmp`;
    saving = saving.then(() => fs.promises.writeFile(tmp, JSON.stringify({ v: 1, entries }))
      .then(() => fs.promises.rename(tmp, deps.file))).catch(() => {});
    return saving;
  }

  const askOnce = (host) => {
    const server = deps.server ? deps.server() : '';
    // Secure DNS on: only the DoH server is asked. No fallback to the system's resolver if it fails.
    if (server) return dohLookup(server, deps.fetch || globalThis.fetch)(host);
    return systemLookup(deps.resolveCname || ((h) => require('dns').promises.resolveCname(h)))(host);
  };

  // Resolves with the canonical name or null. Never rejects, never waits longer than timeoutMs (the lookup itself goes on and is kept).
  function lookup(host, { persist = false } = {}) {
    const known = peek(host);
    if (known !== undefined) return Promise.resolve(known);
    if (!validHost(host)) return Promise.resolve(null);
    let job = inflight.get(host);
    if (job) job.persist = job.persist || persist;
    else {
      if (inflight.size >= maxInflight) return Promise.resolve(null);
      job = { persist };
      job.promise = Promise.resolve().then(() => askOnce(host)).then(
        (c) => { const name = c ? cleanName(c) : null; store(host, name && validHost(name) && name !== host ? name : null, job.persist); return cache.get(host).c; },
        () => { fails.set(host, now() + failTtl); return null; },
      ).finally(() => { inflight.delete(host); });
      inflight.set(host, job);
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => { if (!cache.has(host)) fails.set(host, now() + failTtl); resolve(null); }, timeoutMs);
      timer.unref?.();
      job.promise.then((c) => { clearTimeout(timer); resolve(c); });
    });
  }

  return { peek, lookup, flush, size: () => cache.size, clear: () => { cache.clear(); fails.clear(); }, _cache: cache };
}

// The resolver adblock.js uses: the cache file in the profile folder, the secure DNS setting (Settings → Network and proxy) read
// on every lookup, Chromium's network stack for the DoH request (its proxy and certificate settings), and, in a test run, the
// stand-in answers of LUMEN_TEST_CNAME (test-mode.js).
function createForApp({ file, readSettings }) {
  const stand = require('../test-mode').standInCname();
  return createResolver({
    file,
    server: () => {
      const s = readSettings() || {};
      const cfg = require('../browser/secure-dns').resolverConfig(s.secureDns, s.secureDnsCustom);
      return cfg && cfg.secureDnsMode === 'secure' ? cfg.secureDnsServers[0] || '' : '';
    },
    fetch: (url, init) => require('../browser/net-fetch').netFetch()(url, init),
    resolveCname: stand
      ? async (host) => { if (stand[host]) return [stand[host]]; const e = new Error('no record'); e.code = 'ENODATA'; throw e; }
      : undefined,
  });
}

module.exports = { createResolver, createForApp, encodeQuery, decodeResponse, canonicalOf, dohLookup, systemLookup, validHost, TIMEOUT_MS, MAX_ENTRIES };
