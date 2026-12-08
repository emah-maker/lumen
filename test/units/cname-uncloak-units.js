// CNAME uncloaking (features/cname-uncloak.js, and the same-site check in features/adblock.js): the cache (TTL, size bound, kept on disk),
// in-flight de-duplication, the timeout that fails open, the DNS-over-HTTPS wire format on fixed vectors, and that the system's resolver is
// never asked while secure DNS is on. The window-level flow is test/e2e/adblock.js.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createResolver, encodeQuery, decodeResponse, canonicalOf, dohLookup } = require('../../src/features/cname-uncloak');
const { cnameCandidate } = require('../../src/features/adblock');

let failed = 0;
let total = 0;
const check = (name, ok, detail) => { total++; if (!ok) { failed++; console.log(`FAIL ${name}${detail ? ` -- ${detail}` : ''}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (s) => Buffer.from(s.replace(/\s+/g, ''), 'hex');

(async () => {
  const alive = setInterval(() => {}, 1000); // (the resolver's timers don't hold a process open; the app has other things that do)
  // ---------- wire format ----------
  // A query for metrics.example.com, type A: id 0, RD, one question.
  const Q = '0000 0100 0001 0000 0000 0000 07 6d657472696373 07 6578616d706c65 03 636f6d 00 0001 0001';
  check('wire: query for metrics.example.com (A, id 0, RD)', encodeQuery('metrics.example.com').equals(hex(Q)), encodeQuery('metrics.example.com').toString('hex'));
  check('wire: a trailing dot is dropped, the type is a parameter', encodeQuery('a.b.', 5).equals(hex('0000 0100 0001 0000 0000 0000 01 61 01 62 00 0005 0001')), '');
  check('wire: names that cannot be sent give null', encodeQuery('') === null && encodeQuery('a..b') === null && encodeQuery(`${'x'.repeat(64)}.com`) === null && encodeQuery('sp ace.com') === null, '');

  // The answer: metrics.example.com CNAME collect.tracker.net, collect.tracker.net CNAME edge.tracker.net, edge.tracker.net A 1.2.3.4.
  // Names after the first are compressed (c00c: the question's name at offset 12, c031: collect.tracker.net at 49, c039: tracker.net at 57, c052: edge.tracker.net at 82).
  const msg = hex([
    '0000 8180 0001 0003 0000 0000',
    '07 6d657472696373 07 6578616d706c65 03 636f6d 00 0001 0001', // question, ends at offset 37
    'c00c 0005 0001 0000012c 0015 07 636f6c6c656374 07 747261636b6572 03 6e6574 00', // answer 1 (rdata at 49)
    'c031 0005 0001 0000012c 0007 04 65646765 c039', // answer 2 (rdata at 82)
    'c052 0001 0001 0000012c 0004 01020304', // answer 3
  ].join(' '));
  const decoded = decodeResponse(msg);
  check('wire: the answer decodes (rcode 0, two CNAMEs, compression followed)', decoded && decoded.rcode === 0 && decoded.cnames.size === 2 && decoded.cnames.get('metrics.example.com') === 'collect.tracker.net' && decoded.cnames.get('collect.tracker.net') === 'edge.tracker.net', JSON.stringify(decoded && [...decoded.cnames]));
  check('wire: the canonical name is the end of the chain', canonicalOf(decoded.cnames, 'metrics.example.com') === 'edge.tracker.net' && canonicalOf(decoded.cnames, 'collect.tracker.net') === 'edge.tracker.net', '');
  check('wire: a name with no CNAME has no canonical name', canonicalOf(decoded.cnames, 'www.example.com') === null && canonicalOf(new Map(), 'a.b') === null, '');
  check('wire: a loop of CNAMEs ends', canonicalOf(new Map([['a.b', 'c.d'], ['c.d', 'a.b']]), 'a.b') !== undefined, '');
  check('wire: NXDOMAIN decodes with rcode 3', decodeResponse(hex('0000 8183 0000 0000 0000 0000')).rcode === 3, '');
  check('wire: malformed answers are null (short, not a response, pointer loop, truncated record)',
    decodeResponse(hex('0000')) === null && decodeResponse(hex('0000 0100 0000 0000 0000 0000')) === null
    && decodeResponse(hex('0000 8180 0001 0000 0000 0000 c00c 0001 0001')) === null
    && decodeResponse(msg.subarray(0, msg.length - 7)) === null, '');

  // ---------- the DoH client ----------
  const calls = [];
  const dohFetch = (answer, status = 200) => async (url, init) => { calls.push({ url, init }); return { ok: status === 200, status, arrayBuffer: async () => answer.buffer.slice(answer.byteOffset, answer.byteOffset + answer.length) }; };
  const doh = dohLookup('https://dns.example/dns-query{?dns}', dohFetch(msg));
  check('doh: the canonical name comes back from the answer', (await doh('metrics.example.com')) === 'edge.tracker.net', '');
  check('doh: POST of the query to the server, the template variable dropped, DNS message content type',
    calls[0].url === 'https://dns.example/dns-query' && calls[0].init.method === 'POST' && calls[0].init.headers['content-type'] === 'application/dns-message' && calls[0].init.body.equals(encodeQuery('metrics.example.com')), JSON.stringify(calls[0]));
  check('doh: NXDOMAIN is "no CNAME"', (await dohLookup('https://dns.example/q', dohFetch(hex('0000 8183 0000 0000 0000 0000')))('x.example.com')) === null, '');
  const threw = async (p) => { try { await p; return false; } catch { return true; } };
  check('doh: an HTTP error, SERVFAIL or garbage throws (a failure, not an answer)',
    await threw(dohLookup('https://dns.example/q', dohFetch(msg, 500))('a.example.com')) && await threw(dohLookup('https://dns.example/q', dohFetch(hex('0000 8182 0000 0000 0000 0000')))('a.example.com')) && await threw(dohLookup('https://dns.example/q', dohFetch(hex('0102')))('a.example.com')), '');

  // ---------- the resolver ----------
  const cname = (map, log = []) => async (host) => { log.push(host); if (map[host]) return [map[host]]; const e = new Error('no data'); e.code = 'ENODATA'; throw e; };
  let clock = 1_000_000;
  const now = () => clock;

  {
    const log = [];
    const r = createResolver({ resolveCname: cname({ 'metrics.example.com': 'collect.tracker.net.' }, log), now });
    check('cache: unknown until asked', r.peek('metrics.example.com') === undefined, '');
    check('lookup: the canonical name, lowercased, no trailing dot', (await r.lookup('metrics.example.com')) === 'collect.tracker.net', '');
    check('cache: a hit answers at once (sync), nothing asked again', r.peek('metrics.example.com') === 'collect.tracker.net' && (await r.lookup('metrics.example.com')) === 'collect.tracker.net' && log.filter((h) => h === 'metrics.example.com').length === 1, log.join());
    check('cache: no CNAME is remembered as null (not "unknown")', (await r.lookup('www.example.com')) === null && r.peek('www.example.com') === null, '');
    const n = log.length;
    await r.lookup('www.example.com');
    check('cache: ...and not asked again', log.length === n, '');
    clock += 61 * 60 * 1000; // an hour on: the "none" answer is old, the found one is not
    check('ttl: a "no CNAME" answer expires after an hour, a found one lasts longer', r.peek('www.example.com') === undefined && r.peek('metrics.example.com') === 'collect.tracker.net', '');
    clock += 6 * 60 * 60 * 1000;
    check('ttl: a found answer expires too', r.peek('metrics.example.com') === undefined, '');
  }

  {
    const r = createResolver({ resolveCname: cname({}), now, max: 3 });
    for (const h of ['a.x.com', 'b.x.com', 'c.x.com', 'd.x.com']) await r.lookup(h);
    check('size: the cache stays within its bound, the oldest entry goes first', r.size() === 3 && r.peek('a.x.com') === undefined && r.peek('d.x.com') === null, `size=${r.size()}`);
  }

  {
    let calls2 = 0;
    let release;
    const gate = new Promise((res) => { release = res; });
    const r = createResolver({ resolveCname: async (h) => { if (h === 'm.example.com') calls2++; await gate; if (h === 'm.example.com') return ['t.tracker.net']; const e = new Error('none'); e.code = 'ENODATA'; throw e; }, now });
    const a = r.lookup('m.example.com');
    const b = r.lookup('m.example.com');
    release();
    check('in flight: two requests for one host share one lookup', (await a) === 't.tracker.net' && (await b) === 't.tracker.net' && calls2 === 1, `calls=${calls2}`);
  }

  {
    // A lookup that never answers: the request is let through after the timeout, and the host is not waited on again for a while.
    let calls3 = 0;
    const r = createResolver({ resolveCname: () => { calls3++; return new Promise(() => {}); }, now, timeoutMs: 30 });
    const t0 = Date.now();
    const out = await r.lookup('slow.example.com');
    check('timeout: fails open (null) after the timeout', out === null && Date.now() - t0 < 1000, `${Date.now() - t0} ms`);
    const t1 = Date.now();
    check('timeout: the same host is not waited on again at once', r.peek('slow.example.com') === null && (await r.lookup('slow.example.com')) === null && Date.now() - t1 < 20 && calls3 === 1, `calls=${calls3}`);
    clock += 61 * 1000;
    check('timeout: ...for a minute', r.peek('slow.example.com') === undefined, '');
  }

  {
    // A slow answer that arrives after the timeout is still kept.
    let answer;
    const r = createResolver({ resolveCname: (h) => (h === 'late.example.com' ? new Promise((res) => { answer = () => res(['late.tracker.net']); }) : Promise.reject(Object.assign(new Error('none'), { code: 'ENODATA' }))), now, timeoutMs: 20 });
    check('late: the request is let through...', (await r.lookup('late.example.com')) === null, '');
    answer();
    await sleep(50);
    check('late: ...and the answer that comes later is kept', r.peek('late.example.com') === 'late.tracker.net', String(r.peek('late.example.com')));
  }

  {
    const r = createResolver({ resolveCname: async () => { const e = new Error('refused'); e.code = 'ECONNREFUSED'; throw e; }, now });
    check('failure: a resolver error fails open and is not cached as "no CNAME" for long', (await r.lookup('a.example.com')) === null && r.peek('a.example.com') === null && r.size() === 0, '');
    const none = createResolver({ resolveCname: cname({}), now, maxInflight: 1 });
    const slow = createResolver({ resolveCname: () => new Promise(() => {}), now, maxInflight: 1, timeoutMs: 20 });
    slow.lookup('one.example.com');
    check('flood: lookups beyond the in-flight limit let the request through at once', (await slow.lookup('two.example.com')) === null, '');
    void none;
  }

  {
    // Hosts that are not names are never asked about.
    const log = [];
    const r = createResolver({ resolveCname: cname({}, log), now });
    for (const h of ['1.2.3.4', 'localhost', '', 'a b.com', 'x.com/path']) await r.lookup(h);
    check('hosts: addresses, single labels and junk are never looked up', log.length === 0, log.join());
  }

  {
    // A chain: the system resolver is asked a hop at a time and the end of the chain is the canonical name.
    const log = [];
    const r = createResolver({ resolveCname: cname({ 'a.example.com': 'b.cdn.net', 'b.cdn.net': 'c.tracker.net' }, log), now });
    check('system: the end of a CNAME chain is the canonical name', (await r.lookup('a.example.com')) === 'c.tracker.net' && log.join() === 'a.example.com,b.cdn.net,c.tracker.net', log.join());
  }

  // ---------- secure DNS: the system's resolver is never used ----------
  {
    let system = 0;
    let secure = 'https://dns.example/dns-query';
    const fetches = [];
    const r = createResolver({
      resolveCname: async (h) => { system++; if (h !== 'plain.example.com') { const e = new Error('none'); e.code = 'ENODATA'; throw e; } return ['sys.tracker.net']; },
      server: () => secure,
      fetch: async (url, init) => { fetches.push(url); return dohFetch(msg)(url, init); },
      now,
    });
    check('secure DNS on: the answer comes from the DoH server', (await r.lookup('metrics.example.com')) === 'edge.tracker.net' && fetches.length === 1 && system === 0, `system=${system}`);
    const down = createResolver({ resolveCname: async () => { system++; return ['sys.tracker.net']; }, server: () => secure, fetch: async () => { throw new Error('offline'); }, now });
    check('secure DNS on: when the DoH server fails the request is let through, the system resolver is still not asked', (await down.lookup('other.example.com')) === null && system === 0, `system=${system}`);
    const stalled = createResolver({ resolveCname: async () => { system++; return ['sys.tracker.net']; }, server: () => secure, fetch: () => new Promise(() => {}), now, timeoutMs: 20 });
    check('secure DNS on: a DoH server that never answers is not replaced by the system resolver either', (await stalled.lookup('third.example.com')) === null && system === 0, `system=${system}`);
    secure = '';
    check('secure DNS off: the system resolver is used', (await r.lookup('plain.example.com')) === 'sys.tracker.net' && system === 2, `system=${system}`);
  }
  {
    // The app's resolver reads Settings: providers and a custom server count as "on", off and automatic do not.
    const { resolverConfig } = require('../../src/browser/secure-dns');
    const on = (s) => { const c = resolverConfig(s.secureDns, s.secureDnsCustom); return Boolean(c && c.secureDnsMode === 'secure'); };
    check('settings: a provider or a custom server is secure DNS, off and automatic are not', on({ secureDns: 'cloudflare' }) && on({ secureDns: 'google' }) && on({ secureDns: 'quad9' }) && on({ secureDns: 'custom', secureDnsCustom: 'https://dns.example/q' }) && !on({ secureDns: 'auto' }) && !on({ secureDns: 'off' }) && !on({ secureDns: 'custom', secureDnsCustom: '' }), '');
    const app = require('../../src/features/cname-uncloak').createForApp;
    check('app: createForApp builds a resolver (no electron needed)', typeof app({ file: '', readSettings: () => ({}) }).lookup === 'function', '');
  }

  // ---------- kept on disk ----------
  {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-cname-')));
    const file = path.join(dir, 'adblock-cname.json');
    const r = createResolver({ resolveCname: cname({ 'metrics.example.com': 'collect.tracker.net' }), now, file, saveDelayMs: 10 });
    await r.lookup('metrics.example.com', { persist: true });
    await r.lookup('www.example.com', { persist: true });
    await r.lookup('private.example.com', { persist: false });
    await r.flush();
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    check('disk: host -> canonical name is kept, "none" as an empty name', saved.entries['metrics.example.com'][0] === 'collect.tracker.net' && saved.entries['www.example.com'][0] === '', JSON.stringify(saved));
    check('disk: a lookup made for a private window is not written', !('private.example.com' in saved.entries), JSON.stringify(Object.keys(saved.entries)));
    const log = [];
    const again = createResolver({ resolveCname: cname({}, log), now, file });
    check('disk: the next launch starts with the answers', again.peek('metrics.example.com') === 'collect.tracker.net' && again.peek('www.example.com') === null && again.peek('private.example.com') === undefined, '');
    clock += 7 * 60 * 60 * 1000;
    check('disk: answers past their time are not loaded', createResolver({ resolveCname: cname({}), now, file }).size() === 0, '');
    clock -= 7 * 60 * 60 * 1000;
    fs.writeFileSync(file, '{ not json');
    check('disk: an unreadable file starts empty', createResolver({ resolveCname: cname({}), now, file }).size() === 0, '');
    fs.writeFileSync(file, JSON.stringify({ v: 1, entries: { 'ok.example.com': ['t.tracker.net', clock + 1000], 'bad name': ['x.y', clock + 1000], 'x.example.com': ['bad name', clock + 1000], 'y.example.com': 'nope' } }));
    const sane = createResolver({ resolveCname: cname({}), now, file });
    check('disk: bad entries in the file are skipped', sane.size() === 1 && sane.peek('ok.example.com') === 't.tracker.net', `size=${sane.size()}`);
    fs.writeFileSync(file, JSON.stringify({ v: 1, entries: Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`h${i}.example.com`, ['', clock + 1000]])) }));
    check('disk: a file larger than the bound is cut to it', createResolver({ resolveCname: cname({}), now, file, max: 10 }).size() === 10, '');
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // ---------- which requests are looked up (features/adblock.js cnameCandidate) ----------
  const cand = (url, page) => cnameCandidate(url, page)?.host || null;
  const P = 'https://www.example.com/article';
  check('same-site: a subdomain of the page\'s site is a candidate', cand('https://metrics.example.com/t.js', P) === 'metrics.example.com' && cand('https://a.b.example.com:8443/x?y=1', P) === 'a.b.example.com', '');
  check('same-site: the page\'s own host is not (and its apex is not: an apex cannot be a CNAME)', cand('https://www.example.com/x.js', P) === null && cand('https://example.com/x.js', P) === null, '');
  check('same-site: another site, a look-alike and an address are not (third-party hosts are matched as they are)', cand('https://tracker.net/x', P) === null && cand('https://evil-example.com/x', P) === null && cand('https://example.com.evil.net/x', P) === null && cand('https://1.2.3.4/x', P) === null, '');
  check('same-site: multi-part suffixes use the registrable domain (shop.co.uk vs other.co.uk)', cand('https://m.shop.co.uk/x', 'https://www.shop.co.uk/') === 'm.shop.co.uk' && cand('https://m.other.co.uk/x', 'https://www.shop.co.uk/') === null, '');
  check('same-site: no page, a page that is not a web address, and an address as the page: none', cand('https://m.example.com/x', '') === null && cand('https://m.example.com/x', 'about:blank') === null && cand('https://m.example.com/x', 'http://127.0.0.1:3000/') === null, '');
  check('same-site: the host\'s place in the address is reported', (() => { const c = cnameCandidate('wss://m.example.com:9/s', P); return c && 'wss://m.example.com:9/s'.slice(c.start, c.end) === 'm.example.com'; })(), '');
  check('same-site: userinfo tricks and IPv6 are not candidates', cand('https://www.example.com@evil.net/x', P) === null && cand('https://[::1]/x', P) === null, '');

  clearInterval(alive);
  console.log(failed ? `${failed}/${total} FAILED` : `${total}/${total} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
