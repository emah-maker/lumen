// ---------- the network the update download uses (used by features/updates.js) ----------
// The release zip is fetched through its own in-memory session, never the browsing one. The default session carries
// everything that exists for web pages: the ad blocker's and Safe Browsing's onBeforeRequest listeners (they see every
// request the main process makes through `net.fetch` too, and cancel what a filter matches), the request-header hooks,
// Do Not Track / language rewriting. None of that has any business with a download of Lumen itself: a filter-list entry
// that happened to match the release host would stop every update with a bare "net::ERR_BLOCKED_BY_CLIENT". So this
// session is never handed to the ad blocker, Safe Browsing or settings-backend, and nothing registers a webRequest
// listener on it (test/e2e/updater-session.js checks both ends: a request the ad blocker cancels in the default session
// goes through here).
// The one thing it does follow is the profile's proxy setting, so a user behind a proxy can still update.
const PARTITION = 'lumen-updater'; // no "persist:" prefix: in memory, no cookies or cache kept

// The Electron proxy config for the profile's proxy preference ({ mode, rules, pacUrl, bypass }), as settings-backend
// applies it to the browsing session.
function proxyConfig(p = {}) {
  const config = { mode: p.mode || 'system' };
  if (config.mode === 'fixed_servers') Object.assign(config, { proxyRules: p.rules, proxyBypassRules: p.bypass });
  if (config.mode === 'pac_script') config.pacScript = p.pacUrl;
  return config;
}

// A small GET for a text file (the release's latest.yml), nothing else. Every address, the first and each redirect hop,
// must be https and pass `trusted(url)`, or the request is aborted (fails closed). The body is read with a hard byte cap:
// a Content-Length over it is refused up front, and the stream is cut as soon as it counts past it.
// `netMod` is electron's `net`, `ses` the update session. Resolves { status, text }; rejects otherwise.
function getText(netMod, ses, url, { trusted, maxBytes = 262144, timeoutMs = 30e3, headers = {}, maxHops = 5 } = {}) {
  return new Promise((resolve, reject) => {
    const ok = (u) => { try { return new URL(u).protocol === 'https:' && trusted(u); } catch { return false; } };
    if (!ok(url)) return reject(new Error('The release feed address is not a trusted https address.'));
    const req = netMod.request({ url, session: ses, redirect: 'manual', useSessionCookies: false });
    let done = false;
    let hops = 0;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) { try { req.abort(); } catch { /* already finished */ } reject(err); } else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('The release feed timed out.')), timeoutMs);
    for (const [k, v] of Object.entries(headers)) req.setHeader(k, v);
    req.on('redirect', (_status, _method, to) => {
      if (++hops > maxHops) return finish(new Error('The release feed redirected too many times.'));
      if (!ok(to)) return finish(new Error('The release feed redirected to an unexpected address.'));
      req.followRedirect();
    });
    req.on('error', (err) => finish(err));
    req.on('abort', () => finish(new Error('The release feed request was cancelled.')));
    req.on('response', (res) => {
      const raw = res.headers['content-length'];
      const len = Number(Array.isArray(raw) ? raw[0] : raw);
      if (Number.isFinite(len) && len > maxBytes) return finish(new Error('The release feed is too large.'));
      const parts = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) return finish(new Error('The release feed is too large.'));
        parts.push(Buffer.from(chunk));
      });
      res.on('error', (err) => finish(err));
      res.on('end', () => finish(null, { status: res.statusCode, text: Buffer.concat(parts).toString('utf8') }));
    });
    req.end();
  });
}

// deps: { electron, proxy: () => the proxy preference }. get() resolves a `net` for zip-update.stage():
// { fetch(url, init), online }.
function createUpdateNet(deps) {
  let ses = null;
  const session = () => (ses ||= deps.electron.session.fromPartition(PARTITION));
  return {
    session,
    async get() {
      const s = session();
      try { await s.setProxy(proxyConfig(deps.proxy?.())); } catch { /* the system setting stands */ }
      return {
        fetch: (url, init) => s.fetch(url, init),
        // A small GET that checks every redirect hop (session.fetch reports no final URL, so it can't): see getText().
        getText: (url, opts) => getText(deps.electron.net, s, url, opts),
        get online() { return deps.electron.net.online; },
      };
    },
  };
}

module.exports = { PARTITION, proxyConfig, createUpdateNet, getText };
