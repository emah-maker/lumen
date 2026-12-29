// A stand-in for Spotify's Web API and a Spotify card on top of it, for the unit suites (no Electron, no network). A suite gives the
// account's data as `route({ p, u, method, off, opts, world })`, which returns a Response or nothing (404); this file answers what every
// account has in common: the token, the picture hosts, the request log and the ways an answer goes wrong.
//   world: { deny: { path: status }, delay: { path: ms }, hang: Set of paths that never answer, status429, expiredToken }
//     and it is written to: tokenCalls. (A suite's route keeps its own things there too: plays, queued, ...)
//   log: "GET /me/playlists?limit=50", "IMG /image/x" (tokens are not logged)
const { createWidgets } = require('../../src/features/widgets');

const CLIENT = '0123456789abcdef0123456789abcdef';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reply = (status, body, headers = {}) => new Response(status === 204 ? null : JSON.stringify(body ?? {}), { status, headers });
// A PNG by its first bytes, n bytes long. SMALL is one the card takes as it is; Spotify's own are bigger and are made small first.
const picture = (n) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(n - 8, 7)]);
const SMALL = picture(1500);
const img = (id, ws = [640, 300, 64]) => ws.map((w) => ({ url: `https://i.scdn.co/image/${id}${w}`, width: w, height: w }));
// (a playlist's picture comes without a size)
const mosaic = (id) => [{ url: `https://mosaic.scdn.co/640/${id}`, width: null, height: null }];
// What the card draws: a small data: URL.
const small = (r) => Boolean(r) && typeof r.thumb === 'string' && /^data:image\/(?:png|jpeg|webp);base64,/.test(r.thumb) && r.thumb.length < 12000;
// The player's own page, idle and signed in (a Play as Lumen card reads it); `more` adds or replaces calls, `can` is what it says it can do.
const idleEngine = (more = {}, can = { search: true }) => ({
  read: async () => ({ mode: 'status', state: 'idle', title: '', artist: '', album: '', progressMs: 0, durationMs: 0, at: Date.now(), source: 'engine', kind: 'none', reason: '', art: '', signedIn: true, can }),
  warm: () => {}, command: () => true, ...more,
});

function fakeApi(world, route, image = picture(24000)) {
  const log = [];
  const fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const method = opts.method || 'GET';
    if (u.host === 'i.scdn.co' || u.host === 'mosaic.scdn.co') { log.push(`IMG ${u.pathname}`); return new Response(image, { status: 200, headers: { 'content-type': 'image/png' } }); }
    if (u.host === 'accounts.spotify.com') {
      world.tokenCalls = (world.tokenCalls || 0) + 1;
      return reply(200, { access_token: world.expiredToken && world.tokenCalls === 1 ? 'OLD' : 'FRESH', token_type: 'Bearer', expires_in: 3600 });
    }
    if (u.host !== 'api.spotify.com') return reply(404);
    const p = decodeURIComponent(u.pathname.replace(/^\/v1/, ''));
    log.push(`${method} ${p}${u.search}`);
    if (world.hang?.has(p)) return new Promise(() => {}); // (never answers)
    if (world.status429) return reply(429, { error: { status: 429, message: 'rate' } }, { 'retry-after': '30' });
    if (world.expiredToken && (opts.headers?.Authorization || opts.headers?.authorization) === 'Bearer OLD') return reply(401, { error: { status: 401, message: 'The access token expired' } });
    if (world.deny?.[p]) return reply(world.deny[p], world.deny[p] === 403 ? { error: { status: 403, message: 'Insufficient client scope' } } : {});
    if (world.delay?.[p]) await sleep(world.delay[p]);
    return route({ p, u, method, off: Number(u.searchParams.get('offset') || 0), opts, world }) || reply(404);
  };
  return { fetch, log };
}

// One Spotify card, large enough for its tabs. deps replaces or adds createWidgets' own (t, now, libraryListMs, resizeThumb, ...).
function spotifyCard(world, route, { mode = 'api', engine = null, secret = 'REFRESH', image, ...deps } = {}) {
  const api = fakeApi(world, route, image);
  const secrets = new Map(secret ? [['spotify', secret]] : []);
  const id = 'wspot00001';
  const updates = { n: 0 };
  const w = createWidgets({
    readSettings: () => ({ homeWidgets: [{ id, type: 'spotify', mode, clientId: CLIENT, art: false, x: 0, y: 0, w: 8, h: 8 }] }), writeSettings: () => {},
    fetch: api.fetch, getSecret: (n) => secrets.get(n) || null, setSecret: (n, v) => { secrets.set(n, v); }, onUpdate: () => { updates.n++; }, endpoints: () => ({}),
    rateMax: () => 1e6, searchRateMax: () => 1e6, spotifyEngine: engine,
    resizeThumb: (bytes) => (bytes.length > 3000 ? SMALL : null), // (main.js's resizer, about 96 px, makes a picture a few KB)
    ...deps,
  });
  const data = () => w.cache.get(id).data;
  // The next look at the player, now.
  const look = async () => { const e = w.cache.get(id); if (e) e.at = 0; await w.refresh(w.list()[0], { force: true }); return data(); };
  const act = async (a) => { if (!w.cache.get(id)) await look(); await w.act({ id, ...a }); return data(); };
  // One Home shelf, asked for as the page does when it comes into view.
  const shelf = async (key, force = false) => (await act({ do: 'ehome', arg: key, ...(force ? { force: true } : {}) })).home.shelves[key];
  // The Library tab (the first release's), read to its last list.
  const library = async () => { await act({ do: 'etab', arg: 'library', force: true }); return settled(); };
  const settled = async (ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end && data().libraryPending === true) await sleep(25); return data(); };
  return { w, id, api, updates, data, look, act, shelf, library, settled };
}

module.exports = { CLIENT, reply, picture, SMALL, img, mosaic, small, idleEngine, spotifyCard };
