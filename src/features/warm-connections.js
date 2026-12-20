// [warm connections] Open the connection to a link's site a moment before the click (DNS, TCP and TLS only: no request is sent,
// no page body is fetched), as instant.page does on hover and Chrome does for the address bar's top suggestion.
// Loaded the first time a link is hovered or the address bar is typed in (never at startup). Plain Node: the Electron session is
// passed in (`session.preconnect({ url, numSockets })`), so the rules below are unit-tested.
const HOVER_MS = 65; // the pointer rests on a link this long (a sweep across the page opens nothing); instant.page's delay
const ADDRESS_MS = 100; // the address bar's top suggestion holds this long (a fast typist opens nothing)
const AGAIN_MS = 10000; // an unused pre-connected socket is closed after ~10 s: the same origin is skipped inside that window
const MAX_PER_WINDOW = 6; // at most this many preconnects per tab (or address bar) per AGAIN_MS
const MAX_ORIGINS = 200; // remembered origins per session

// The origin to open for a link, or '' when it is not worth it: not http(s), or the page already has a connection to it.
function originToWarm(pageUrl, linkUrl) {
  let link;
  try { link = new URL(String(linkUrl)); } catch { return ''; }
  if (link.protocol !== 'https:' && link.protocol !== 'http:') return '';
  try { if (new URL(String(pageUrl)).origin === link.origin) return ''; } catch { /* a page with no address (about:blank): nothing to compare */ }
  return link.origin;
}

// opts: now, setTimer, clearTimer (for tests), isOn() (the setting, read at the moment of use).
function createWarmer({ now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, isOn = () => true } = {}) {
  const seen = new WeakMap(); // session -> Map(origin -> time)
  const spent = new Map(); // key (a tab, or 'address:<window>') -> [times]
  const timers = new Map(); // key -> timer
  const stats = { opened: 0, skipped: 0 };

  const cancel = (key) => { const t = timers.get(key); if (t !== undefined) { clearTimer(t); timers.delete(key); } };

  // Opens one connection now unless the rules say no. Returns true when it did.
  function warm(key, session, origin) {
    if (!origin || !session || typeof session.preconnect !== 'function' || !isOn()) { stats.skipped++; return false; }
    const t = now();
    let byOrigin = seen.get(session);
    if (!byOrigin) { byOrigin = new Map(); seen.set(session, byOrigin); }
    if (byOrigin.has(origin) && t - byOrigin.get(origin) < AGAIN_MS) { stats.skipped++; return false; }
    const recent = (spent.get(key) || []).filter((x) => t - x < AGAIN_MS);
    if (recent.length >= MAX_PER_WINDOW) { spent.set(key, recent); stats.skipped++; return false; }
    try { session.preconnect({ url: origin, numSockets: 1 }); } catch { stats.skipped++; return false; }
    byOrigin.set(origin, t);
    if (byOrigin.size > MAX_ORIGINS) for (const [o, at] of byOrigin) if (t - at >= AGAIN_MS) byOrigin.delete(o);
    recent.push(t);
    spent.set(key, recent);
    stats.opened++;
    return true;
  }

  // The pointer is over `linkUrl` (or left it: an empty url). Warms after HOVER_MS of rest.
  function hover(key, session, pageUrl, linkUrl) {
    cancel(key);
    if (!linkUrl || !isOn()) return;
    const origin = originToWarm(pageUrl, linkUrl);
    if (!origin) return;
    timers.set(key, setTimer(() => { timers.delete(key); warm(key, session, origin); }, HOVER_MS));
  }

  // The address bar's top suggestion became `url` (debounced). `key` is per window.
  function address(key, session, url) {
    const k = `address:${key}`;
    cancel(k);
    const origin = originToWarm('', url);
    if (!origin || !isOn()) return;
    timers.set(k, setTimer(() => { timers.delete(k); warm(k, session, origin); }, ADDRESS_MS));
  }

  // A tab closed or its page changed: nothing pending for it.
  const forget = (key) => { cancel(key); spent.delete(key); };

  return { hover, address, warm, forget, originToWarm, stats, HOVER_MS, ADDRESS_MS, AGAIN_MS, MAX_PER_WINDOW };
}

module.exports = { createWarmer, originToWarm, HOVER_MS, ADDRESS_MS, AGAIN_MS, MAX_PER_WINDOW };
