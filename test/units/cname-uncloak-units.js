// CNAME uncloaking (features/cname-uncloak.js, and the same-site check in features/adblock.js): the cache (TTL, size bound, kept on disk),
// in-flight de-duplication, the timeout that fails open, the DNS-over-HTTPS wire format on fixed vectors, and that the system's resolver is
// never asked while secure DNS is on. The window-level flow is test/e2e/adblock.js.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createResolver, createExceptions, extractCnameExceptions, encodeQuery, decodeResponse, canonicalOf, dohLookup } = require('../../src/features/cname-uncloak');
const { cnameCandidate } = require('../../src/features/adblock');

let failed = 0;
let total = 0;
const check = (name, ok, detail) => { total++; if (!ok) { failed++; console.log(`FAIL ${name}${detail ? ` -- ${detail}` : ''}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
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
    calls[0].url === 'https://dns.example/dns-query' && calls[0].init.method === 'POST' && calls[0].init.headers['content-type'] === 'application/dns-message' && calls[0].init.body.equals(encodeQuery('metrics.example.com', 1, { pad: true })) && calls[0].init.credentials === 'omit' && calls[0].init.cache === 'no-store', JSON.stringify(calls[0]));
  const padded = encodeQuery('metrics.example.com', 1, { pad: true });
  check('doh: the query is padded to a multiple of 128 bytes (RFC 8467) with one EDNS padding option, whatever the name length', padded.length % 128 === 0 && padded.readUInt16BE(10) === 1 && ['a.b', 'metrics.example.com', `${'x'.repeat(60)}.${'y'.repeat(60)}.com`].every((n) => encodeQuery(n, 1, { pad: true }).length % 128 === 0), '');
  check('doh: the padding record is well formed (root name, type 41, option 12, zeros)', (() => { const q = encodeQuery('a.b', 1, { pad: true }); const at = 12 + 5 + 4; return q[at] === 0 && q.readUInt16BE(at + 1) === 41 && q.readUInt16BE(at + 11) === 12 && q.readUInt16BE(at + 9) === 4 + q.readUInt16BE(at + 13) && q.length === at + 15 + q.readUInt16BE(at + 13) && q.subarray(at + 15).every((b) => b === 0); })(), '');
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
    clock += 7 * 60 * 60 * 1000; // 7 hours on: the found answer (6 h) is old, the "no CNAME" one (12 h) is not
    const n2 = log.length;
    check('ttl: "no CNAME" is kept for 12 hours', r.peek('www.example.com') === null && log.length === n2, '');
    check('ttl: an answer past its time is still returned at once (stale) while a new one is fetched in the background', r.peek('metrics.example.com') === 'collect.tracker.net', '');
    await sleep(20);
    check('ttl: ...and the renewed answer is a fresh entry (asked once more, not again)', r.peek('metrics.example.com') === 'collect.tracker.net' && log.filter((h) => h === 'metrics.example.com').length === 2, log.join());
    clock += 13 * 60 * 60 * 1000 + 8 * 24 * 60 * 60 * 1000;
    check('ttl: an answer more than a week past its time is dropped (unknown again)', r.peek('www.example.com') === undefined, '');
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
    clock += 13 * 60 * 60 * 1000;
    check('disk: answers past their time are loaded (used while renewed)', createResolver({ resolveCname: cname({}), now, file }).size() === 2, '');
    clock += 8 * 24 * 60 * 60 * 1000;
    check('disk: answers a week past their time are not loaded', createResolver({ resolveCname: cname({}), now, file }).size() === 0, '');
    clock -= 8 * 24 * 60 * 60 * 1000 + 13 * 60 * 60 * 1000;
    fs.writeFileSync(file, '{ not json');
    check('disk: an unreadable file starts empty', createResolver({ resolveCname: cname({}), now, file }).size() === 0, '');
    fs.writeFileSync(file, JSON.stringify({ v: 1, entries: { 'ok.example.com': ['t.tracker.net', clock + 1000], 'bad name': ['x.y', clock + 1000], 'x.example.com': ['bad name', clock + 1000], 'y.example.com': 'nope' } }));
    const sane = createResolver({ resolveCname: cname({}), now, file });
    check('disk: bad entries in the file are skipped', sane.size() === 1 && sane.peek('ok.example.com') === 't.tracker.net', `size=${sane.size()}`);
    fs.writeFileSync(file, JSON.stringify({ v: 1, entries: Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`h${i}.example.com`, ['', clock + 1000]])) }));
    check('disk: a file larger than the bound is cut to it', createResolver({ resolveCname: cname({}), now, file, max: 10 }).size() === 10, '');
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // ---------- failures are bounded; a proxy keeps the system resolver out; clearing data forgets ----------
  {
    const r = createResolver({ resolveCname: async () => { const e = new Error('refused'); e.code = 'ECONNREFUSED'; throw e; }, now, max: 5 });
    for (let i = 0; i < 20; i++) await r.lookup(`f${i}.example.com`);
    check('failures: the failure marks are bounded like the cache', r._fails.size === 5, `size=${r._fails.size}`);
  }
  {
    let system = 0;
    const fetched = [];
    let allowed = false;
    let server = '';
    const r = createResolver({ resolveCname: async () => { system++; return ['x.tracker.net']; }, systemAllowed: () => allowed, server: () => server, fetch: async (u, i) => { fetched.push(u); return dohFetch(msg)(u, i); }, now });
    check('proxy: with a proxy set and no secure DNS server, nothing is looked up (no system resolver call), and the answer is "none" at once', (await r.lookup('metrics.example.com')) === null && system === 0 && fetched.length === 0 && r.size() === 0, `system=${system}`);
    check('proxy: ...and it is not cached as a failure either (it works again once the proxy is gone)', r.peek('metrics.example.com') === undefined, '');
    server = 'https://dns.example/dns-query';
    check('proxy: with a secure DNS server the DoH request (through Chromium, which follows the proxy) is used', (await r.lookup('metrics.example.com')) === 'edge.tracker.net' && fetched.length === 1 && system === 0, `system=${system}`);
    server = '';
    allowed = true;
    check('proxy: without a proxy the system resolver is used', (await r.lookup('other.example.com')) === 'x.tracker.net' && system >= 1, `system=${system}`);
    // the app's own rule: which proxy modes allow the system resolver
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'features', 'cname-uncloak.js'), 'utf8');
    check('proxy: the app allows the system resolver only for the system and direct modes', /mode === 'system' \|\| mode === 'direct'/.test(src), '');
  }
  {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-cname-forget-')));
    const file = path.join(dir, 'adblock-cname.json');
    let release;
    const gate = new Promise((res) => { release = res; });
    const none = () => Promise.reject(Object.assign(new Error('none'), { code: 'ENODATA' }));
    const r = createResolver({ resolveCname: async (h) => { if (h === 'slow.example.com') { await gate; return ['late.tracker.net']; } return h === 'metrics.example.com' ? ['t.tracker.net'] : none(); }, now, file });
    await r.lookup('metrics.example.com', { persist: true });
    await r.flush();
    const pending = r.lookup('slow.example.com', { persist: true });
    check('forget: the file is there before', fs.existsSync(file), '');
    await r.forget();
    check('forget: Clear browsing data empties the memory and removes the file', r.size() === 0 && r.peek('metrics.example.com') === undefined && !fs.existsSync(file), '');
    release();
    await pending;
    await r.flush();
    check('forget: a lookup that was under way is not stored afterwards, in memory or on disk', r.size() === 0 && !fs.existsSync(file), '');
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // ---------- $cname exceptions of the lists ----------
  {
    // Real lines of uBlock's unbreak list (uAssets filters/unbreak.txt), with a comment and other rules around them.
    const UNBREAK = [
      '! cname https://github.com/uBlockOrigin/uAssets/issues/7589#issuecomment-687312936',
      '@@||player.fm^$cname', '@@||fhi.no^$cname', '@@||google.*^$cname', '@@||open.spotify.com^$cname', '@@||shahid.mbc.net^$cname', '@@||cibng.ibanking-services.com^$cname',
      '@@||geo.dailymotion.com^$cname', '@@||m.faz.net^$cname',
      '||example.com^$third-party', '@@||example.com^$image', '@@||tracker.example^$cname,domain=a.com', '##.ad', '! @@||commented.com^$cname',
    ].join('\n');
    const list = extractCnameExceptions([UNBREAK, '@@||Extra.ORG^$cname\r\n']);
    check('exceptions: the hosts of @@||host^$cname lines are read (comments, other rules and $cname with other options are not)', J(list) === J(['cibng.ibanking-services.com', 'extra.org', 'fhi.no', 'geo.dailymotion.com', 'google.*', 'm.faz.net', 'open.spotify.com', 'player.fm', 'shahid.mbc.net']), J(list));
    const ex = createExceptions(list);
    check('exceptions: a named host and its subdomains', ex.skips('player.fm') && ex.skips('www.player.fm') && ex.skips('metrics.eu.player.fm') && ex.skips('open.spotify.com') && ex.skips('x.open.spotify.com') && ex.skips('geo.dailymotion.com'), '');
    check('exceptions: ...not the parent of a named subdomain, look-alikes or other hosts', !ex.skips('spotify.com') && !ex.skips('www.spotify.com') && !ex.skips('dailymotion.com') && !ex.skips('notplayer.fm') && !ex.skips('player.fm.evil.example') && !ex.skips('example.com') && !ex.skips('faz.net'), '');
    check('exceptions: google.* is google with any public suffix, and its subdomains', ex.skips('google.com') && ex.skips('www.google.com') && ex.skips('google.co.uk') && ex.skips('metrics.google.de') && ex.skips('accounts.google.com.br'), '');
    check('exceptions: ...and nothing that only contains the word', !ex.skips('notgoogle.com') && !ex.skips('google.evil.example') && !ex.skips('google') && !ex.skips('mygoogle.co.uk'), '');
    check('exceptions: no list means nothing is skipped', !createExceptions([]).skips('google.com') && !createExceptions(null).skips('a.b'), '');
    // adblock-lists.js keeps them beside the engine when it builds one
    const fakeEngine = { parse: () => ({ updateResources() {} }) };
    const lists2 = require('../../src/features/adblock-lists');
    const built = await lists2.buildEngine(fakeEngine, async (url) => ({ ok: true, status: 200, json: async () => ({ revisions: ['r1'] }), text: async () => (url.includes('ublock-unbreak') ? UNBREAK : '||x.test^') }));
    check('exceptions: building an engine reads them from the list text (the engine itself drops $cname rules)', built.lumenCnameExceptions.includes('player.fm') && built.lumenCnameExceptions.includes('google.*'), J(built.lumenCnameExceptions));
  }

  // ---------- which requests are looked up (features/adblock.js cnameCandidate) ----------
  const cand = (url, page) => cnameCandidate(url, page)?.host || null;
  const P = 'https://www.example.com/article';
  check('same-site: a subdomain of the page\'s site is a candidate', cand('https://metrics.example.com/t.js', P) === 'metrics.example.com' && cand('https://a.b.example.com:8443/x?y=1', P) === 'a.b.example.com', '');
  check('same-site: the page\'s own host is not (and its apex is not: an apex cannot be a CNAME)', cand('https://www.example.com/x.js', P) === null && cand('https://example.com/x.js', P) === null, '');
  check('same-site: another site, a look-alike and an address are not (third-party hosts are matched as they are)', cand('https://tracker.net/x', P) === null && cand('https://evil-example.com/x', P) === null && cand('https://example.com.evil.net/x', P) === null && cand('https://1.2.3.4/x', P) === null, '');
  check('same-site: multi-part suffixes use the registrable domain (shop.co.uk vs other.co.uk)', cand('https://m.shop.co.uk/x', 'https://www.shop.co.uk/') === 'm.shop.co.uk' && cand('https://m.other.co.uk/x', 'https://www.shop.co.uk/') === null, '');
  check('same-site: no page, a page that is not a web address, and an address as the page: none', cand('https://m.example.com/x', '') === null && cand('https://m.example.com/x', 'about:blank') === null && cand('https://m.example.com/x', 'http://127.0.0.1:3000/') === null, '');
  check('same-site: the host\'s place in the address is reported, with the page\'s host', (() => { const c = cnameCandidate('wss://m.example.com:9/s', P); return c && 'wss://m.example.com:9/s'.slice(c.start, c.end) === 'm.example.com' && c.page === 'www.example.com'; })(), '');
  check('same-site: userinfo tricks and IPv6 are not candidates', cand('https://www.example.com@evil.net/x', P) === null && cand('https://[::1]/x', P) === null, '');

  clearInterval(alive);
  console.log(failed ? `${failed}/${total} FAILED` : `${total}/${total} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
