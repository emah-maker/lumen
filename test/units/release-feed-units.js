// The release feed reader (features/release-feed.js), pure node, no network: the real latest.yml / latest-mac.yml
// shapes of recent releases, version comparison through the controller's isNewer (prerelease included), what is
// refused (a redirect off GitHub, plain http, an oversized or malformed feed, a bad sha512), and that the reader
// never loads electron-updater.
require('../helpers/_tmp-cleanup');
const { EventEmitter } = require('events');
const F = require('../../src/features/release-feed');
const U = require('../../src/features/updates');

let failures = 0;
const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 300)}`}`); };

// Real files from release v0.5.133 (electron-builder output, with the Windows zip added by add-zip-to-latest.js).
const WIN = `version: 0.5.133
files:
  - url: Lumen-Setup-0.5.133.exe
    sha512: uEe3grzhv4RbQcRWS6N5EyBbCOVwDq3hoeXlMeFXvtnU0QOkHKMdPOI2jPsxmerVyGXyvuKm81cGg91er3a2Qw==
    size: 126920926
  - url: Lumen-0.5.133-win-x64.zip
    sha512: qTYIzFUsWYNg63okXFBKRaQdebf//ReNNVeYKiMzA84gxrxwLRm+PIcwDv6h85jBQF0I8D+2bG2194dbqUDd3w==
    size: 158758283
path: Lumen-Setup-0.5.133.exe
sha512: uEe3grzhv4RbQcRWS6N5EyBbCOVwDq3hoeXlMeFXvtnU0QOkHKMdPOI2jPsxmerVyGXyvuKm81cGg91er3a2Qw==
releaseDate: '2026-12-08T05:18:40.167Z'
`;
const MAC = `version: 0.5.133
files:
  - url: Lumen-0.5.133-mac-x64.zip
    sha512: gp9LdqwBQsZZz5C0GbGFV4Bw9xqbMvZ/E9kR06pT20//mYT7WHr3X6SB34qsinPP+QRlweHHWKoP9Hvwx2FnRA==
    size: 135068831
  - url: Lumen-0.5.133-mac-arm64.zip
    sha512: RJAdVYj9vd7HR3RsLQtTN+FG+wQZAE2QnbK64948jAiKMZvvP+w+UEdSDiDFENxVon7E5aNpf/oViE9UnEvQlw==
    size: 128103195
  - url: Lumen-0.5.133-mac-arm64.dmg
    sha512: Zy+QphmSKITj2Lth2rH36uAme8kbBv/aM11+h13SPYjnpoAiN8sUQPFRVE8n4BgdSGL5R2tulvnrUHeKOefDZA==
    size: 131238522
path: Lumen-0.5.133-mac-x64.zip
sha512: gp9LdqwBQsZZz5C0GbGFV4Bw9xqbMvZ/E9kR06pT20//mYT7WHr3X6SB34qsinPP+QRlweHHWKoP9Hvwx2FnRA==
releaseDate: '2026-12-08T05:25:58.145Z'
`;

(async () => {
  // ---- parsing
  const w = F.validate(F.parseYml(WIN));
  check('windows feed: version, date and both files with hash and size', w.version === '0.5.133' && w.releaseDate === '2026-12-08T05:18:40.167Z' && w.files.length === 2
    && w.files[1].url === 'Lumen-0.5.133-win-x64.zip' && w.files[1].sha512.startsWith('qTYIzFUsWYNg') && w.files[1].size === 158758283, JSON.stringify(w));
  const m = F.validate(F.parseYml(MAC));
  check('mac feed: both zips and the dmg', m.files.map((f) => f.url).join() === 'Lumen-0.5.133-mac-x64.zip,Lumen-0.5.133-mac-arm64.zip,Lumen-0.5.133-mac-arm64.dmg', JSON.stringify(m.files));
  check('CRLF line endings, a BOM, comments and double quotes parse the same', JSON.stringify(F.validate(F.parseYml(`\uFEFF# generated\r\n${WIN.replace(/\n/g, '\r\n').replace("'2026", '"2026').replace("Z'", 'Z"')}`))) === JSON.stringify(w), '');
  const rn = F.parseYml(`version: 1.2.3\nreleaseNotes: |\n  Fixed a thing.\n  files: not a list\nfiles:\n  - url: a.zip\n    sha512: x\n    blockMapSize: 5\n    isAdminRightsRequired: false\nreleaseDate: '2026-01-01'\n`);
  check('a block scalar is skipped and unknown file keys are ignored', rn.version === '1.2.3' && rn.files.length === 1 && rn.files[0].url === 'a.zip' && rn.releaseDate === '2026-01-01' && !('releaseNotes' in rn), JSON.stringify(rn));

  // ---- validation
  const bad = (text) => { try { F.validate(F.parseYml(text)); return false; } catch { return true; } };
  check('a missing or malformed version is refused', bad('files:\n') && bad('version: latest\n') && bad('version: 1.0.0; rm -rf\n') && bad(''), '');
  const sha = WIN.match(/sha512: (\S+)/)[1];
  const v = F.validate(F.parseYml(`version: 2.0.0\nfiles:\n  - url: ok.zip\n    sha512: ${sha}\n    size: 5\n  - url: http://github.com/x/y.zip\n    sha512: ${sha}\n  - url: https://evil.example.com/y.zip\n    sha512: ${sha}\n  - url: https://github.com/emah-maker/lumen/releases/download/v2.0.0/full.zip\n    sha512: ${sha}\n  - url: ../up.zip\n    sha512: ${sha}\n  - url: sub/dir.zip\n    sha512: ${sha}\n  - url: short.zip\n    sha512: abc\n`));
  check('only bare names and https GitHub URLs survive; http, other hosts and path tricks are dropped', v.files.map((f) => f.url).join() === 'ok.zip,https://github.com/emah-maker/lumen/releases/download/v2.0.0/full.zip,short.zip', JSON.stringify(v.files));
  check('a malformed sha512 becomes empty, so the zip check fails instead of passing', v.files[2].sha512 === '' && v.files[0].sha512 === sha, JSON.stringify(v.files));
  check('trusted hosts: github.com and *.githubusercontent.com over https only', F.trustedHost('https://github.com/a') && F.trustedHost('https://release-assets.githubusercontent.com/x') && F.trustedHost('https://objects.githubusercontent.com/x')
    && !F.trustedHost('http://github.com/a') && !F.trustedHost('https://github.com.evil.example/a') && !F.trustedHost('https://evilgithubusercontent.com/a') && !F.trustedHost('https://user:pw@github.com/a') && !F.trustedHost('nonsense'), '');
  check('the feed file per platform is pinned to this repo', F.feedUrl('win32') === 'https://github.com/emah-maker/lumen/releases/latest/download/latest.yml'
    && F.feedUrl('darwin').endsWith('/latest-mac.yml') && F.feedUrl('linux').endsWith('/latest-linux.yml'), '');

  // ---- version comparison, as the controller applies it
  const n = U.isNewer;
  check('versions: newer, equal, older, a prerelease before its release, a longer prerelease after a shorter',
    n('0.5.134', '0.5.133') && !n('0.5.133', '0.5.133') && !n('0.5.132', '0.5.133') && n('0.10.0', '0.9.9') && n('1.0.0', '1.0.0-beta.1') && !n('1.0.0-beta.1', '1.0.0') && n('1.0.0-beta.2', '1.0.0-beta.1') && n('v2.0.0', '1.9.9'), '');

  // ---- the check itself, with a scripted fetch
  const res = (body, { status = 200 } = {}) => ({ status, text: body });
  const make = (script, { current = '0.5.132', platform = 'win32' } = {}) => {
    const urls = [];
    const feed = F.createFeed({ getNet: async () => ({ getText: async (u) => { urls.push(u); return script(u); } }), current: () => current, platform, isNewer: U.isNewer });
    const events = [];
    for (const e of ['update-available', 'update-not-available', 'error']) feed.on(e, (x) => events.push([e, x]));
    return { feed, events, urls };
  };
  let t = make(() => res(WIN));
  let r = await t.feed.checkForUpdates();
  check('a newer release emits update-available with the files, and asks for latest.yml', t.events.length === 1 && t.events[0][0] === 'update-available' && t.events[0][1].version === '0.5.133' && r.updateInfo.files.length === 2 && t.urls[0].endsWith('/latest/download/latest.yml'), JSON.stringify(t.events));
  t = make(() => res(MAC), { platform: 'darwin' });
  await t.feed.checkForUpdates();
  check('a Mac reads latest-mac.yml', t.urls[0].endsWith('/latest-mac.yml') && t.events[0][0] === 'update-available', t.urls[0]);
  t = make(() => res(WIN), { current: '0.5.133' });
  await t.feed.checkForUpdates();
  check('the same version emits update-not-available', t.events.length === 1 && t.events[0][0] === 'update-not-available', JSON.stringify(t.events));
  t = make(() => res(WIN), { current: '0.6.0' });
  await t.feed.checkForUpdates();
  check('an older release is never offered (no downgrade)', t.events[0][0] === 'update-not-available', '');

  const fails = async (label, script, re) => {
    const x = make(script);
    let err = null;
    try { await x.feed.checkForUpdates(); } catch (e) { err = e; }
    check(label, err && re.test(err.message) && x.events.length === 1 && x.events[0][0] === 'error', err && err.message);
  };
  await fails('an HTTP error says so', () => res('', { status: 404 }), /HTTP 404/);
  await fails('a feed without a version is refused', () => res('files:\n  - url: a.zip\n'), /no valid version/);
  await fails('a network error passes through', () => { throw new Error('net::ERR_INTERNET_DISCONNECTED'); }, /ERR_INTERNET_DISCONNECTED/);

  // linux publishes no latest-linux.yml: a 404 there is "nothing to offer", elsewhere an error
  t = make(() => res('', { status: 404 }), { platform: 'linux' });
  r = await t.feed.checkForUpdates();
  check('linux: a 404 is update-not-available, not an error', t.events.length === 1 && t.events[0][0] === 'update-not-available' && r.updateInfo.files.length === 0, JSON.stringify(t.events));

  // ---- getText (features/update-net.js): every hop checked, real byte cap, fails closed. A scripted electron.net.request.
  const { getText } = require('../../src/features/update-net');
  let seenOpts = null;
  const fakeNet = (script) => ({ request: (o) => {
    const req = new EventEmitter();
    req.headers = {}; req.setHeader = (k, v) => { req.headers[k] = v; }; req.aborted = false;
    req.abort = () => { req.aborted = true; req.emit('abort'); };
    req.followRedirect = () => { req.hop = (req.hop || 0) + 1; setImmediate(() => script(req, req.hop)); };
    req.end = () => setImmediate(() => script(req, 0));
    req.opts = o; seenOpts = o;
    return req;
  } });
  const respond = (req, body, { headers = {}, status = 200, chunk = 1000 } = {}) => {
    const r = new EventEmitter(); r.statusCode = status; r.headers = headers;
    req.emit('response', r);
    const buf = Buffer.from(body);
    for (let i = 0; i < buf.length && !req.aborted; i += chunk) r.emit('data', buf.subarray(i, i + chunk));
    if (!req.aborted) r.emit('end');
  };
  const trusted = F.trustedHost;
  const getErr = async (script, url = 'https://github.com/a/latest.yml', opts = {}) => { try { await getText(fakeNet(script), {}, url, { trusted, ...opts }); return null; } catch (e) { return e; } };
  let gt = await getText(fakeNet((req, hop) => { if (hop === 0) req.emit('redirect', 302, 'GET', 'https://release-assets.githubusercontent.com/x'); else respond(req, 'version: 1.0.0'); }), { id: 'update-session' }, 'https://github.com/a/latest.yml', { trusted });
  check('getText: a redirect to a trusted GitHub host is followed', gt.status === 200 && gt.text === 'version: 1.0.0', JSON.stringify(gt));
  check('getText asks for manual redirects on the given session without cookies', seenOpts.redirect === 'manual' && seenOpts.useSessionCookies === false && 'session' in seenOpts, JSON.stringify(seenOpts));
  let ge = await getErr((req, hop) => { if (hop === 0) req.emit('redirect', 302, 'GET', 'https://evil.example.com/x'); else respond(req, 'x'); });
  check('getText: a redirect off GitHub is refused and the request aborted', ge && /unexpected address/.test(ge.message), ge && ge.message);
  ge = await getErr((req, hop) => { if (hop === 0) req.emit('redirect', 302, 'GET', 'http://github.com/x'); else respond(req, 'x'); });
  check('getText: a redirect to plain http is refused', ge && /unexpected address/.test(ge.message), ge && ge.message);
  ge = await getErr((req, hop) => { if (hop === 0) req.emit('redirect', 302, 'GET', 'https://github.com.evil.example/x'); else respond(req, 'x'); });
  check('getText: a lookalike host is refused', ge && /unexpected address/.test(ge.message), ge && ge.message);
  ge = await getErr((req, hop) => { if (hop === 0) req.emit('redirect', 302, 'GET', 'https://github.com/ok'); else if (hop === 1) req.emit('redirect', 302, 'GET', 'https://evil.example.com/x'); else respond(req, 'x'); });
  check('getText: every hop is checked, not just the first', ge && /unexpected address/.test(ge.message), ge && ge.message);
  ge = await getErr((req, hop) => req.emit('redirect', 302, 'GET', 'https://github.com/loop'));
  check('getText: a redirect loop ends', ge && /too many times/.test(ge.message), ge && ge.message);
  ge = await getErr((req) => respond(req, 'x'), 'http://github.com/a');
  check('getText: a plain-http or foreign start address is refused before any request', ge && /not a trusted/.test(ge.message), ge && ge.message);
  ge = await getErr((req) => respond(req, 'x'), 'https://evil.example.com/a');
  check('getText: a foreign start address is refused', ge && /not a trusted/.test(ge.message), ge && ge.message);
  ge = await getErr((req) => respond(req, 'x', { headers: { 'content-length': '999999' } }));
  check('getText: a Content-Length over the cap is refused up front', ge && /too large/.test(ge.message), ge && ge.message);
  let aborted = false;
  ge = await getErr((req) => { req.abort = () => { aborted = true; req.aborted = true; }; respond(req, 'y'.repeat(5000), { chunk: 100 }); }, 'https://github.com/a', { maxBytes: 1000 });
  check('getText: a stream with no Content-Length is cut once it passes the cap', ge && /too large/.test(ge.message) && aborted, ge && ge.message);
  ge = await getErr((req) => { req.emit('error', new Error('net::ERR_CONNECTION_RESET')); });
  check('getText: a network error passes through', ge && /ERR_CONNECTION_RESET/.test(ge.message), ge && ge.message);
  ge = await getErr(() => {}, 'https://github.com/a', { timeoutMs: 30 });
  check('getText: a request that never answers times out', ge && /timed out/.test(ge.message), ge && ge.message);

  // ---- through the controller: the info reaches the zip download with its hash
  const os = require('os');
  const app = { isPackaged: false, getVersion: () => '0.5.132', getPath: () => os.tmpdir(), quit() {}, moveToApplicationsFolder() {} };
  process.env.LUMEN_UPDATES_TEST = '1';
  const seen = [];
  const u = U.createUpdates({ app, ipcMain: { handle() {} }, session: {}, ui: () => null, readSettings: () => ({}), writeSettings() {}, prefs: () => ({}), test: true,
    });
  u.testHooks.setKind('zip');
  u.testHooks.useStager({ canReplace: () => true, canWriteDir: () => true, swapPaths: () => ({ staging: '/x' }), stage: (a) => { seen.push(a); return new Promise(() => {}); }, launchSwap() {} });
  u.testHooks.useUpdater(F.createFeed({ getNet: async () => ({ getText: async () => res(WIN) }), current: () => app.getVersion(), platform: 'win32', isNewer: U.isNewer }));
  const snap = await u.check();
  await new Promise((rs) => setImmediate(rs));
  check('the controller finds the update through the reader and hands the zip its sha512', snap.status !== 'error' && seen.length === 1 && seen[0].asset.name === 'Lumen-0.5.133-win-x64.zip' && seen[0].files.find((f) => f.url === seen[0].asset.name).sha512.startsWith('qTYIzFUsWYNg'), JSON.stringify(snap) + JSON.stringify(seen.map((s) => s.asset)));

  // ---- the heavy library is gone
  const pkg = require('../../package.json');
  check('electron-updater is not a dependency and not loaded', !pkg.dependencies['electron-updater'] && !Object.keys(require.cache).some((k) => /node_modules[\\/]electron-updater[\\/]/.test(k)), '');

  if (failures) { console.log(`${failures} FAILED`); process.exit(1); }
  console.log('release feed OK');
})().catch((e) => { console.error(e); process.exit(1); });
