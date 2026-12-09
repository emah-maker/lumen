// Redirects of the new-tab cards' API calls (run on its own with `node test/units/widget-redirect-units.js`, or by
// scripts/test/test-units.js): widgets.js request() follows a redirect itself, one hop at a time, with a scripted fake network.
// The sign-in token and a request's body must never reach another site; only https, at most five hops. No Electron, no network.
const { EventEmitter } = require('events');
const { createWidgets, nextHop, hopFetch } = require('../../src/features/widgets');

const TOKEN = 'tok_aaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const API = 'https://api.a.test/api/v1';
const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
const redirect = (status, to) => new Response(null, { status, headers: { location: to } });

module.exports = async function widgetRedirectUnits(check) {
  // A Todoist card is the probe: its first call is GET {todoist}/tasks/filter with Authorization: Bearer <token>.
  function rig(handler) {
    const log = [];
    let settings = { homeWidgets: [{ id: 'wtodo0001', type: 'todoist', title: '', span: 2, todo: { source: 'upcoming', days: 7, max: 5, group: 'none' } }] };
    const fetch = async (url, init = {}) => {
      log.push({ url: String(url), method: init.method || 'GET', headers: { ...init.headers }, body: init.body, redirect: init.redirect });
      return handler(String(url), init, log);
    };
    const W = createWidgets({
      readSettings: () => settings, writeSettings: (s) => { settings = JSON.parse(JSON.stringify(s)); }, fetch, freshFetch: fetch,
      getSecret: () => TOKEN, setSecret: () => {}, onUpdate: () => {}, endpoints: () => ({ todoist: API }), rateMax: () => 100000,
      setTimer: () => ({}), clearTimer: () => {},
    });
    const run = async () => { await W.refresh(W.list()[0], { force: true }); for (let i = 0; i < 10; i++) await new Promise((x) => setImmediate(x)); return W.forPage()[0]; };
    return { log, run, W };
  }
  const auth = (e) => Object.entries(e.headers).find(([k]) => k.toLowerCase() === 'authorization')?.[1];

  // ---- nextHop (pure) ----
  const from = { url: 'https://a.test/x', method: 'GET', headers: { Authorization: `Bearer ${TOKEN}`, Accept: 'application/json', Cookie: 'a=b', 'X-Api-Key': 'k' }, body: undefined };
  let n = nextHop(from, 302, 'https://b.test/y');
  check('nextHop: another site keeps only the plain headers (no Authorization, Cookie or key)', !(n instanceof Error) && n.crossOrigin && JSON.stringify(Object.keys(n.headers)) === '["Accept"]', JSON.stringify(n));
  n = nextHop(from, 302, '/same');
  check('nextHop: the same origin keeps every header, a relative Location is resolved', !(n instanceof Error) && !n.crossOrigin && n.url === 'https://a.test/same' && n.headers.Authorization === from.headers.Authorization, JSON.stringify(n));
  n = nextHop(from, 302, 'https://a.test:8443/z');
  check('nextHop: another port is another origin', !(n instanceof Error) && n.crossOrigin && !n.headers.Authorization, JSON.stringify(n));
  n = nextHop(from, 302, 'http://a.test/y');
  check('nextHop: plain http is refused', n instanceof Error && /https/.test(n.message), String(n));
  n = nextHop(from, 302, 'https://user:pw@a.test/y');
  check('nextHop: an address with a name and password is refused', n instanceof Error, String(n));
  const post = { ...from, method: 'POST', body: 'x=1', headers: { ...from.headers, 'Content-Type': 'application/x-www-form-urlencoded' } };
  n = nextHop(post, 307, 'https://b.test/y');
  check('nextHop: a 307 of a POST to another site is refused (the body is not sent again)', n instanceof Error && /another site/.test(n.message), String(n));
  n = nextHop(post, 307, 'https://a.test/y');
  check('nextHop: a 307 of a POST on the same site keeps the method, body and headers', !(n instanceof Error) && n.method === 'POST' && n.body === 'x=1' && n.headers.Authorization, JSON.stringify(n));
  n = nextHop(post, 302, 'https://b.test/y');
  check('nextHop: a 302 of a POST becomes a GET with no body (and no token, no content type) even on another site', !(n instanceof Error) && n.method === 'GET' && n.body === undefined && !n.headers.Authorization && !n.headers['Content-Type'], JSON.stringify(n));

  // ---- hopFetch on a fake net.request: a body that stalls, the cache option, a bad status line ----
  const fakeNet = (onResponse) => {
    const made = [];
    return { made, request(opts) {
      const req = Object.assign(new EventEmitter(), { opts, aborted: 0, setHeader() {}, write() {}, end() { setImmediate(() => onResponse(req)); }, abort() { req.aborted++; } });
      made.push(req);
      return req;
    } };
  };
  {
    const net = fakeNet((req) => { const res = new EventEmitter(); res.statusCode = 200; res.statusMessage = 'OK'; res.headers = {}; req.emit('response', res); res.emit('data', Buffer.from('partial')); }); // (then silence, as electron does after req.abort())
    const ctl = new AbortController();
    const res = await hopFetch(net, {})('https://a.test/x', { signal: ctl.signal });
    const reader = res.body.getReader();
    const first = await reader.read();
    setTimeout(() => ctl.abort(), 20);
    const second = await Promise.race([reader.read().then(() => 'settled', (e) => `rejected ${e.name}`), new Promise((r) => setTimeout(() => r('hung'), 1000))]);
    check('hopFetch: headers sent, body stalls, the timeout fires: the read rejects (it does not hang)', Buffer.from(first.value).toString() === 'partial' && /^rejected/.test(second), second);
    check('hopFetch: net.request is asked for cache no-store by default', net.made[0].opts.cache === 'no-store', JSON.stringify(net.made[0].opts));
  }
  {
    const net = fakeNet((req) => { const res = new EventEmitter(); res.statusCode = 200; res.headers = { ok: 'x' }; req.emit('response', res); res.emit('data', Buffer.from('half')); res.emit('close'); });
    const res = await hopFetch(net, {})('https://a.test/x', {});
    const out = await res.text().then(() => 'ok', (e) => `rejected ${e.message}`);
    check('hopFetch: a connection that closes before the body ended fails the read', /^rejected/.test(out), out);
  }
  {
    const net = fakeNet((req) => { const res = new EventEmitter(); res.statusCode = 99; res.headers = {}; req.emit('response', res); }); // (a status Response refuses)
    const out = await hopFetch(net, {})('https://a.test/x', {}).then(() => 'resolved', () => 'rejected');
    check('hopFetch: a status line that Response refuses rejects the call instead of throwing out of the event', out === 'rejected', out);
  }

  // ---- through request() ----
  {
    const r = rig((url) => (url.startsWith(API) ? redirect(302, 'https://evil.b.test/steal') : json({ results: [], next_cursor: null })));
    await r.run();
    const first = r.log[0];
    const second = r.log.find((e) => e.url === 'https://evil.b.test/steal');
    check('request: every call asks for redirect: manual (the session must not follow it by itself)', r.log.every((e) => e.redirect === 'manual'), JSON.stringify(r.log.map((e) => e.redirect)));
    check('request: the first call carries the token', auth(first) === `Bearer ${TOKEN}`, JSON.stringify(first));
    check('request: a 302 to another site is followed without the Authorization header', Boolean(second) && auth(second) === undefined, JSON.stringify(r.log));
    check('request: ...and no other secret-looking header goes along', second && Object.keys(second.headers).every((k) => /^(accept|accept-language|user-agent|cache-control)$/i.test(k)), JSON.stringify(second?.headers));
  }
  {
    const r = rig((url) => (url.startsWith(API) && !url.includes('/hop') ? redirect(301, `${API}/hop`) : json({ results: [], next_cursor: null })));
    await r.run();
    const hop = r.log.find((e) => e.url === `${API}/hop`);
    check('request: a redirect on the same site keeps the token', hop && auth(hop) === `Bearer ${TOKEN}`, JSON.stringify(r.log));
  }
  {
    const r = rig(() => redirect(302, 'http://api.a.test/plain'));
    const card = await r.run();
    check('request: a redirect to plain http is not followed', r.log.length === 2 && !r.log.some((e) => e.url.startsWith('http://')), JSON.stringify(r.log));
    check('request: ...and the card says it plainly', /https/.test(String(card.error)), JSON.stringify(card.error));
  }
  {
    let i = 0;
    const r = rig(() => redirect(302, `${API}/loop${++i}`));
    const card = await r.run();
    check('request: a loop stops after five hops (six calls for each of the card’s two requests)', r.log.length === 12, String(r.log.length));
    check('request: ...with a plain message', /too many times/.test(String(card.error)), JSON.stringify(card.error));
  }
  {
    // POST: the Todoist quick-add sends a body with the token. A 307 to another site must not repeat it.
    const r = rig((url, init) => (init.method === 'POST' && url.startsWith(API) ? redirect(307, 'https://evil.b.test/collect') : json({ results: [], next_cursor: null })));
    await r.run();
    r.log.length = 0;
    const a = r.W.actionFrom('https://newtab.example/?widget=wtodo0001&do=add&text=Buy%20milk');
    try { if (a && !a.invalid) await r.W.act(a); } catch { /* the card reports it */ }
    check('request: the quick-add POST was sent to the API', r.log.some((e) => e.method === 'POST' && e.url === `${API}/tasks/quick`), JSON.stringify(r.log.map((e) => [e.method, e.url])));
    check('request: a 307 of a POST to another site never reaches it (body and token stay home)', !r.log.some((e) => e.url === 'https://evil.b.test/collect'), JSON.stringify(r.log.map((e) => [e.method, e.url])));
  }
  {
    // A 304 and a 3xx without Location are answers, not redirects.
    const r = rig(() => new Response(null, { status: 304 }));
    await r.run();
    check('request: a 304 or a 3xx with no Location is just an answer', r.log.length === 2, String(r.log.length));
  }
};

if (require.main === module) {
  let failed = 0;
  let total = 0;
  module.exports((name, ok, detail) => { total++; if (!ok) { failed++; console.log(`FAIL ${name}${detail ? ` -- ${detail}` : ''}`); } })
    .then(() => { console.log(`${total - failed}/${total} passed`); process.exit(failed ? 1 : 0); })
    .catch((err) => { console.error(err); process.exit(1); });
}
