// [load events] The browser tells the AI when something loads, so it never sleeps or polls to find out. Pure (no Electron), so
// test/units/load-events-units.js covers it in plain Node; agent.js feeds it the tabs' webContents events and reads it back.
//
// One LoadWatch per run (a sidebar or engine chat, an outside agent's MCP session: agent.js runKey). It watches only the tabs that run
// acted on or that its actions opened, for WATCH_MS after its last action there, so loads in the user's own tabs never reach it.
// A load that finishes in a watched tab becomes one event:
//   load    the main frame committed a new document and finished loading it (a link, a form, a redirect chain: one event, the last page)
//   reload  the same address loaded again
//   route   a single-page app changed its address (pushState, not a #fragment jump), and the network then went quiet (agent.js)
//   tab     a tab the AI's action opened finished its first load
//   failed  the main frame's load failed (not one the page or the AI cancelled)
// What happens to an event:
//   - a load that finishes WHILE one of the run's own calls acts on that tab is dropped: that call's result already reports the page
//     as it left it (discardDuring);
//   - one that finishes between calls is added to the run's next tool result, whatever the tool ("Loaded: tab 4 “Results” <url>"), once
//     (take);
//   - wait_for {loaded:true} returns it at once if it is waiting, else wakes the moment the next one arrives (next).
// Deduped: a tab keeps only its latest event (three redirects and a reload are one line, the last), and at most MAX_LINES lines go out.
const WATCH_MS = 3 * 60 * 1000;
const MAX_LINES = 4;
const KINDS = new Set(['load', 'reload', 'route', 'tab', 'failed']);

const clip = (s, max) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };

// One line for the model. url is already the address as the AI may see it (agent.js agentUrl).
function lineOf(e) {
  if (!e) return '';
  const title = e.title ? ` “${clip(e.title, 80)}”` : '';
  const where = clip(e.url, 200);
  if (e.kind === 'failed') return `Load failed: tab ${e.tabId} ${where}${e.error ? ` (${clip(e.error, 60)})` : ''}.`;
  const what = e.kind === 'reload' ? ' (reloaded)' : e.kind === 'route' ? ' (the app changed page)' : e.kind === 'tab' ? ' (the new tab is ready)' : '';
  return `Loaded: tab ${e.tabId}${title} ${where}${what}.`;
}

class LoadWatch {
  constructor({ now = () => Date.now(), watchMs = WATCH_MS } = {}) {
    this.now = now;
    this.watchMs = watchMs;
    this.tabs = new Map(); // tabId -> last time the run acted there (or opened it)
    this.pending = new Map(); // tabId -> event (the latest only)
    this.acting = new Map(); // tabId -> number of the run's calls acting there now
    this.waiters = new Set(); // { tabId|null, resolve }
  }

  // The run acted on (or opened) this tab: watch it from now on.
  watch(tabId) { if (tabId !== null && tabId !== undefined) this.tabs.set(tabId, this.now()); }
  unwatch(tabId) { this.tabs.delete(tabId); this.pending.delete(tabId); }
  watching(tabId) {
    const at = this.tabs.get(tabId);
    if (at === undefined) return false;
    if (this.now() - at > this.watchMs && !this.acting.get(tabId)) { this.tabs.delete(tabId); return false; }
    return true;
  }
  watchedTabs() { return [...this.tabs.keys()].filter((id) => this.watching(id)); }

  // A call of this run acts on these tabs from now until the returned end() (loads that finish meanwhile are its result's to report).
  begin(tabIds) {
    const ids = [...new Set((tabIds || []).filter((id) => id !== null && id !== undefined))];
    for (const id of ids) { this.watch(id); this.acting.set(id, (this.acting.get(id) || 0) + 1); }
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      for (const id of ids) { const n = (this.acting.get(id) || 1) - 1; if (n > 0) this.acting.set(id, n); else this.acting.delete(id); this.watch(id); }
    };
  }

  // A load finished in a tab: { tabId, kind, url, title?, error? }. Returns true when it was kept (the tab is watched).
  record(event) {
    if (!event || !KINDS.has(event.kind) || !this.watching(event.tabId)) return false;
    const e = { ...event, at: this.now() };
    const waiter = [...this.waiters].find((w) => w.tabId === null || w.tabId === e.tabId);
    if (waiter) { this.waiters.delete(waiter); waiter.resolve(e); return true; } // (a wait_for loaded takes it: told there, not again)
    if (this.acting.get(e.tabId)) return false; // the acting call's own result reports it
    const prev = this.pending.get(e.tabId);
    // (a new tab's first page that then redirects is still "the new tab is ready"; a failure after a load is the failure)
    if (prev?.kind === 'tab' && e.kind === 'load') e.kind = 'tab';
    this.pending.delete(e.tabId);
    this.pending.set(e.tabId, e);
    return true;
  }

  // The events waiting to be told (oldest first), now marked told. tabId: only that tab's.
  take({ tabId = null, limit = MAX_LINES } = {}) {
    const out = [];
    for (const [id, e] of this.pending) {
      if (tabId !== null && id !== tabId) continue;
      if (!this.watching(id)) { this.pending.delete(id); continue; }
      out.push(e);
      this.pending.delete(id);
    }
    return out.slice(-limit);
  }
  lines(opts) { return this.take(opts).map(lineOf); }
  has(tabId = null) { return tabId === null ? this.pending.size > 0 : this.pending.has(tabId); }

  // The next load event (of tabId, or of any watched tab): one already waiting at once, else when it arrives, else null after timeoutMs
  // or when signal aborts.
  next({ tabId = null, timeoutMs = 10000, signal = null } = {}) {
    const ready = this.take({ tabId, limit: 1 })[0];
    if (ready) return Promise.resolve(ready);
    if (tabId !== null) this.watch(tabId);
    return new Promise((resolve) => {
      let timer = null;
      const w = { tabId, resolve: (e) => { clearTimeout(timer); signal?.removeEventListener?.('abort', stop); resolve(e); } };
      const stop = () => { this.waiters.delete(w); w.resolve(null); };
      this.waiters.add(w);
      timer = setTimeout(stop, Math.max(0, timeoutMs));
      if (signal) { if (signal.aborted) stop(); else signal.addEventListener?.('abort', stop, { once: true }); }
    });
  }
}

// Which load event a finished main-frame load is: prevUrl is the address the tab had committed before this load began.
function kindOf({ prevUrl = '', url = '', opened = false } = {}) {
  if (opened) return 'tab';
  return prevUrl && url && prevUrl === url ? 'reload' : 'load';
}

// A did-navigate-in-page that is a route change worth telling (not a #fragment-only jump on the same page).
function isRoute(prevUrl, url) {
  if (!prevUrl || !url || prevUrl === url) return false;
  const strip = (u) => String(u).split('#')[0];
  return strip(prevUrl) !== strip(url);
}

// Did a main-frame did-fail-load fail for real? -3 (ERR_ABORTED) is a load the page or the AI replaced or stopped.
const realFailure = (code) => Number(code) !== -3 && Number(code) < 0;

// A tool result that is JSON (list_tabs, which a macro's tabs() and outside clients parse): agent.js adds no load lines to it, so it still
// parses; they wait for the run's next text result.
function isJsonText(s) {
  const t = String(s || '').trimStart();
  if (t[0] !== '[' && t[0] !== '{') return false;
  try { JSON.parse(t); return true; } catch { return false; }
}

module.exports = { WATCH_MS, MAX_LINES, LoadWatch, lineOf, kindOf, isRoute, realFailure, isJsonText };
