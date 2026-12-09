// New-tab cards and redirects, against a real Lumen (hidden), with no real network: the cards' API calls go through widgets.js
// request() and the real electron net.request (hopFetch). Two local https servers answer as a.test and b.test (names mapped to
// 127.0.0.1 with --host-resolver-rules, self-signed certificates accepted with --ignore-certificate-errors: for this launch only).
//  1. A 302 from a.test to b.test: b.test is reached, and never sees the Authorization header.
//  2. A redirect inside a.test keeps the Authorization header.
//  3. A 307 of a POST (a Todoist quick add) to b.test: b.test is never contacted, the body and the token stay home.
//  4. A redirect to plain http, and a loop of redirects: refused, nothing leaves for another site, the card says so.
//  5. An ordinary answer (no redirect) still arrives whole.
// Temp layout only: the profile is a throwaway folder.
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const https = require('https');
const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

let failures = 0;
const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };
const skip = (label) => console.log(`SKIP  ${label}`);
const ROOT = path.join(__dirname, '..', '..');
const TOKEN = 'tok_secretsecretsecretsecretsecret';

(async () => {
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-widget-redirects-cert-'));
  const key = path.join(certDir, 'k.pem'); const cert = path.join(certDir, 'c.pem');
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
  } catch (err) { skip(`widget redirects: no openssl (${err.message})`); return; }
  const tls = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };

  const hits = []; // { host, method, path, auth, cookie, body }
  const ports = {};
  const handler = (req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const host = req.headers.host.split(':')[0];
      hits.push({ host, method: req.method, path: req.url, auth: req.headers.authorization || '', cookie: req.headers.cookie || '', other: ['x-api-key', 'proxy-authorization', 'x-auth-token'].filter((h) => req.headers[h]), body });
      const to = (status, loc) => { res.writeHead(status, { Location: loc }); res.end(); };
      const json = (v) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
      const mode = req.url.split('/')[1]; // /<mode>/...
      const rest = req.url.replace(`/${mode}`, '');
      if (host === 'a.test' && mode === 'cached') { res.writeHead(200, { 'Cache-Control': 'private, max-age=600', 'Content-Type': 'text/plain' }); return res.end(`n=${hits.length}`); }
      if (host === 'a.test' && mode === 'hang') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.write('partial'); return; } // (headers and a bit of body, then silence)
      if (host === 'a.test' && mode === 'cross302') return to(302, `https://b.test:${ports.b}/landing`);
      if (host === 'a.test' && mode === 'same') return rest.startsWith('/landing') ? json({ results: [], next_cursor: null }) : to(302, `https://a.test:${ports.a}/same/landing`);
      if (host === 'a.test' && mode === 'post307') return req.method === 'POST' ? to(307, `https://b.test:${ports.b}/collect`) : json({ results: [], next_cursor: null });
      if (host === 'a.test' && mode === 'tohttp') return to(302, `http://a.test:${ports.a}/plain`);
      if (host === 'a.test' && mode === 'loop') return to(302, `https://a.test:${ports.a}/loop/${hits.length}`);
      if (host === 'a.test' && mode === 'plain') return json({ results: [{ id: '1', content: 'Pay rent', project_id: 'p1', priority: 1, labels: [], child_order: 1, due: null }], next_cursor: null });
      return json({ results: [], next_cursor: null }); // (b.test: whatever it is asked)
    });
  };
  const servers = {};
  for (const k of ['a', 'b']) {
    servers[k] = https.createServer(tls, handler).listen(0, '127.0.0.1');
    await new Promise((r) => servers[k].once('listening', r));
    ports[k] = servers[k].address().port;
  }

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-widget-redirects-profile-'));
  const missing = path.join(profile, 'no-such-cli');
  const app = await electron.launch({
    args: ['--ignore-certificate-errors', '--host-resolver-rules=MAP a.test 127.0.0.1, MAP b.test 127.0.0.1', ROOT],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing },
  });
  try {
    await app.firstWindow();
    // A Todoist card whose API is `mode` on a.test, driven through the real createWidgets with the real hopFetch.
    const run = (mode, act) => app.evaluate(async (electronMod, [root, base, token, doAct]) => {
      const req = process.mainModule.require('module').createRequire(`${root}/package.json`);
      const { createWidgets, hopFetch } = req(`${root}/src/features/widgets.js`);
      let settings = { homeWidgets: [{ id: 'wtodo0001', type: 'todoist', title: '', span: 2, todo: { source: 'upcoming', days: 7, max: 5, group: 'none' } }] };
      const W = createWidgets({
        readSettings: () => settings, writeSettings: (s) => { settings = JSON.parse(JSON.stringify(s)); },
        fetch: hopFetch(electronMod.net, () => electronMod.session.defaultSession), getSecret: () => token, setSecret: () => {},
        onUpdate: () => {}, endpoints: () => ({ todoist: base }), rateMax: () => 100000, setTimer: () => ({}), clearTimer: () => {},
      });
      let out = {};
      try {
        if (doAct) {
          await W.refresh(W.list()[0], { force: true });
          const a = W.actionFrom('https://newtab.example/?widget=wtodo0001&do=add&text=Buy%20milk');
          out.act = a && !a.invalid ? await W.act(a) : 'bad action';
        } else {
          await W.refresh(W.list()[0], { force: true });
        }
      } catch (e) { out.thrown = String(e.message); }
      for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 20));
      const card = W.forPage()[0];
      return { ...out, error: card?.error || '', rows: card?.data ? JSON.stringify(card.data).length : 0, data: card?.data ? JSON.stringify(card.data).includes('Pay rent') : false };
    }, [ROOT, `https://a.test:${ports.a}/${mode}`, TOKEN, act]);

    await app.evaluate(async ({ session }, port) => { await session.defaultSession.cookies.set({ url: `https://b.test:${port}/`, name: 'sid', value: 'SECRET', secure: true }); }, ports.b);

    // 5. plain answer
    hits.length = 0;
    let r = await run('plain');
    check('plain: an answer with no redirect arrives whole, with the token sent to its own site', r.data && hits.length > 0 && hits.every((h) => h.host === 'a.test' && h.auth === `Bearer ${TOKEN}`), JSON.stringify([r, hits]));

    // 1. cross-origin 302
    hits.length = 0;
    r = await run('cross302');
    const onB = hits.filter((h) => h.host === 'b.test');
    check('302 to another site: the other site is reached (the redirect is followed)', onB.length > 0, JSON.stringify(hits));
    check('302 to another site: it never receives the Authorization header', onB.every((h) => h.auth === ''), JSON.stringify(onB));
    check('302 to another site: no cookie and no other auth header arrives either (even with a cookie for it in the session)', onB.every((h) => h.cookie === '' && h.other.length === 0), JSON.stringify(onB));
    check('302 to another site: the first site did get the token', hits.some((h) => h.host === 'a.test' && h.auth === `Bearer ${TOKEN}`), JSON.stringify(hits));

    // 6. the answer for a token is not cached; a body that stalls ends with the timeout
    const probe = (mode) => app.evaluate(async (electronMod, [root, base, mode]) => {
      const req = process.mainModule.require('module').createRequire(`${root}/package.json`);
      const { hopFetch } = req(`${root}/src/features/widgets.js`);
      const f = hopFetch(electronMod.net, () => electronMod.session.defaultSession);
      const wait = (p, ms) => Promise.race([p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, e: `${e.name} ${e.message}` })), new Promise((r) => setTimeout(() => r({ hung: true }), ms))]);
      if (mode === 'cached') {
        const a = await (await f(`${base}/cached`, { headers: { Authorization: 'Bearer T' }, cache: 'no-store' })).text();
        await new Promise((r) => setTimeout(r, 200));
        const b = await (await f(`${base}/cached`, { headers: { Authorization: 'Bearer T' } })).text();
        return { a, b };
      }
      const ctl = new AbortController();
      const res = await f(`${base}/hang`, { signal: ctl.signal });
      const reader = res.body.getReader();
      const first = await reader.read();
      setTimeout(() => ctl.abort(), 300);
      return { status: res.status, first: Buffer.from(first.value || []).toString(), second: await wait(reader.read(), 4000) };
    }, [ROOT, `https://a.test:${ports.a}`, mode]);
    hits.length = 0;
    const cached = await probe('cached');
    check('cache: two calls of a max-age answer reach the server twice (nothing kept for a token)', hits.filter((h) => h.path === '/cached').length === 2 && cached.a !== cached.b, JSON.stringify([cached, hits.length]));
    const hang = await probe('hang');
    check('a body that stalls after the headers ends with the timeout (the read fails, it does not hang)', hang.status === 200 && hang.first === 'partial' && hang.second.ok === false && /Abort/.test(hang.second.e), JSON.stringify(hang));

    // 2. same-origin redirect keeps the header
    hits.length = 0;
    await run('same');
    const landed = hits.filter((h) => h.host === 'a.test' && h.path.includes('/same/landing'));
    check('redirect inside one site: the Authorization header is kept', landed.length > 0 && landed.every((h) => h.auth === `Bearer ${TOKEN}`), JSON.stringify(hits));

    // 3. 307 POST to another site
    hits.length = 0;
    r = await run('post307', true);
    const post = hits.find((h) => h.host === 'a.test' && h.method === 'POST');
    check('307 of a POST: the POST did go to its own site with the data', Boolean(post) && /Buy milk/.test(post.body), JSON.stringify(hits));
    check('307 of a POST to another site: the other site is never contacted, so the body and token stay home', hits.every((h) => h.host !== 'b.test'), JSON.stringify(hits));

    // 4. plain http and loops
    hits.length = 0;
    r = await run('tohttp');
    check('redirect to plain http: not followed, the card says it needs https', hits.every((h) => h.path.startsWith('/tohttp')) && /https/.test(r.error), JSON.stringify([r, hits]));
    hits.length = 0;
    r = await run('loop');
    check('a redirect loop is cut off after five hops per request', hits.length > 0 && hits.length <= 12 && /too many times/.test(r.error), JSON.stringify([r, hits.length]));
  } finally {
    await app.close().catch(() => {});
    for (const s of Object.values(servers)) s.close();
    fs.rmSync(certDir, { recursive: true, force: true });
  }
  console.log(failures ? `${failures} FAILED` : 'ALL PASS');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
