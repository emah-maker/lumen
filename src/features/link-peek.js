// Link Peek: a link opened in a floating card over the tab (Shift+click, "Peek" in the link menu, links in AI replies and the reading list).
// Loaded the first time a link is peeked (main.js peekRt), never at start-up.
//
// Two native views per window, both above the tab views (main.js raiseOverlays puts them there):
//   the frame  renderer/link-peek.html: the dimmed backdrop over the page area, the card's shadow and the bar above the card with
//              "Open in tab", "Open in split view", "Ask AI about it" and Close. A click on the backdrop or Esc closes the peek.
//   the page   a WebContentsView in the session of the page the link came from (an account tab's, a research tab's), rounded, laid
//              over the card. "Open in tab" moves this same view into the tab list (main.js openTab's `view`): nothing reloads, and
//              what was typed, played or scrolled stays.
// The card opens from 96% of its size, shifted a little toward the link, to full size in 180 ms (no animation with reduced motion).
// Closing mutes the page first, then closes it, so nothing plays on for a moment.
//
// [job run cards] A run's view: openRun(win, { view, run }) shows a view that already exists (a background job run's tab, kept off the strip) in
// the same card, so the user can watch it full size or take over. Its bar names the posting and has Close only; closing hands the view back
// as it was (hidden, its size, its window): the page is never muted, closed or moved, and the run goes on.
//
// Pure helpers (test/units/link-peek-units.js): canPeek, cardRect, startRect, frames.
'use strict';

const path = require('path');
const { pathToFileURL } = require('url');

const BAR = 44; // room above the card for its bar (renderer/link-peek.html: a 32 px row of buttons and 12 px under it)
const RADIUS = 12; // --r-xl, the card's corners
const OPEN_MS = 180;
const FRAME_MS = 16;
const START_SCALE = 0.96;
const MAX_URL = 8192;

// Only a web page is peeked: never javascript:, file:, data:, blob:, chrome: or Lumen's own pages.
function canPeek(url) {
  if (typeof url !== 'string' || !url || url.length > MAX_URL) return false;
  try { const u = new URL(url); return (u.protocol === 'https:' || u.protocol === 'http:') && Boolean(u.hostname); } catch { return false; }
}

// The card in window coordinates, inside `area` (the page area: the tab's rectangle, the sidebar left out). About 80% of the area's
// width and most of its height, under the bar. On a small area the margins shrink first.
function cardRect(area) {
  const w = Math.max(0, Math.round(Number(area?.width) || 0));
  const h = Math.max(0, Math.round(Number(area?.height) || 0));
  const x0 = Math.round(Number(area?.x) || 0);
  const y0 = Math.round(Number(area?.y) || 0);
  const side = Math.round(Math.max(12, Math.min(w * 0.1, 160)));
  const bottom = Math.round(Math.max(12, Math.min(h * 0.04, 32)));
  const top = BAR + Math.round(Math.max(8, Math.min(h * 0.02, 16)));
  return { x: x0 + side, y: y0 + top, width: Math.max(1, w - 2 * side), height: Math.max(1, h - top - bottom) };
}

// Where the open animation starts: the card at 96%, its center moved 8% of the way toward the link (`origin`, window coordinates).
function startRect(card, origin = null, scale = START_SCALE) {
  const cx = card.x + card.width / 2;
  const cy = card.y + card.height / 2;
  const ox = origin && Number.isFinite(origin.x) ? origin.x : cx;
  const oy = origin && Number.isFinite(origin.y) ? origin.y : cy;
  const width = Math.round(card.width * scale);
  const height = Math.round(card.height * scale);
  const mx = cx + (ox - cx) * 0.08;
  const my = cy + (oy - cy) * 0.08;
  return { x: Math.round(mx - width / 2), y: Math.round(my - height / 2), width, height };
}

const easeOut = (t) => 1 - (1 - t) ** 3;
// The rectangles of the open animation, one per frame, ending exactly on `to`.
function frames(from, to, ms = OPEN_MS, frameMs = FRAME_MS) {
  const n = Math.max(1, Math.round(ms / frameMs));
  const out = [];
  for (let i = 1; i <= n; i++) {
    const k = easeOut(i / n);
    out.push({
      x: Math.round(from.x + (to.x - from.x) * k), y: Math.round(from.y + (to.y - from.y) * k),
      width: Math.round(from.width + (to.width - from.width) * k), height: Math.round(from.height + (to.height - from.height) * k),
    });
  }
  out[out.length - 1] = { ...to };
  return out;
}

const hostOf = (url) => { try { return new URL(url).host.replace(/^www\./, ''); } catch { return ''; } };
const relative = (r, area) => ({ x: r.x - area.x, y: r.y - area.y, width: r.width, height: r.height });

// deps: {
//   WebContentsView, hardenOwnView(wc, url), preloadPath,
//   webPreferences(partition)  the page view's preferences (a tab's: sandbox, the user's page settings, the session)
//   area(win)                  the page area in window coordinates, or null (nothing to cover)
//   reducedMotion()            no open animation
//   raise(win)                 put the overlays back in order once the views are added
//   onWindowOpen(win, state, { url, disposition })  a link in the peeked page that opens a new tab or window
//   onKey(win, state, event, input) -> true when handled (Lumen's shortcuts)
//   contextMenu(wc, params), visit(state, url, title), act(win, state, action) ('tab' | 'split' | 'ask'), focusBack(win, state)
//   labels()                   the frame's words: { openTab, openSplit, ask, close, toolbar }
// }
function createLinkPeek(deps) {
  const PAGE = path.join(__dirname, '..', 'renderer', 'link-peek.html');
  const PAGE_URL = pathToFileURL(PAGE).href;
  const states = new Map(); // win -> { frame, page, url, title, partition, sourceId, area, card, timer, fullscreen, off: [] }
  const frames_ = new Map(); // win -> { view, ready }

  function frameOf(win) {
    let f = frames_.get(win);
    if (f && !f.view.webContents.isDestroyed()) return f;
    const view = new deps.WebContentsView({ webPreferences: { preload: deps.preloadPath, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    view.setBackgroundColor('#00000000');
    view.setVisible(false);
    deps.hardenOwnView(view.webContents, PAGE_URL);
    f = { view, ready: false, queued: null };
    view.webContents.once('did-finish-load', () => { f.ready = true; if (f.queued) { view.webContents.send('peek:show', f.queued); f.queued = null; } });
    view.webContents.on('before-input-event', (event, input) => {
      const s = states.get(win);
      if (s && input.type === 'keyDown' && deps.onKey?.(win, s, event, input)) event.preventDefault();
    });
    view.webContents.loadFile(PAGE).catch(() => {});
    win.once('closed', () => { close(win, { quiet: true }); frames_.delete(win); try { if (!view.webContents.isDestroyed()) view.webContents.close(); } catch { /* gone */ } });
    frames_.set(win, f);
    return f;
  }

  const sendFrame = (win, channel, payload) => {
    const f = frames_.get(win);
    if (!f || f.view.webContents.isDestroyed()) return;
    if (channel === 'peek:show' && !f.ready) { f.queued = payload; return; }
    if (f.ready) f.view.webContents.send(channel, payload);
  };
  const info = (s) => ({ url: s.url, host: hostOf(s.url), title: s.title || '', loading: Boolean(s.loading), canSplit: s.canSplit !== false, ...(s.run ? { run: s.run } : {}) });
  const withLabels = (msg) => ({ ...msg, labels: deps.labels?.() || null }); // (sent with a show only: the words change only with the language)

  function listen(s, emitter, event, fn) { emitter.on(event, fn); s.off.push(() => { try { emitter.removeListener(event, fn); } catch { /* gone */ } }); }

  function stopAnim(s) { if (s.timer) { clearTimeout(s.timer); s.timer = null; } }

  function place(win, s, { animate = false, origin = null } = {}) {
    const area = deps.area(win);
    if (!area || area.width < 40 || area.height < 80) { close(win); return; }
    s.area = area;
    s.card = cardRect(area);
    const f = frames_.get(win);
    f.view.setBounds(area);
    if (s.fullscreen) {
      stopAnim(s);
      const [width, height] = win.getContentSize();
      s.page.setBounds({ x: 0, y: 0, width, height });
      return;
    }
    const msg = withLabels({ ...info(s), card: relative(s.card, area), animate: Boolean(animate) });
    sendFrame(win, animate ? 'peek:show' : 'peek:layout', msg);
    stopAnim(s);
    if (!animate) { s.page.setBounds(s.card); return; }
    const steps = frames(startRect(s.card, origin), s.card);
    s.page.setBounds(startRect(s.card, origin));
    const next = () => {
      s.timer = null;
      if (states.get(win) !== s || s.page.webContents.isDestroyed()) return;
      s.page.setBounds(steps.shift());
      if (steps.length) { s.timer = setTimeout(next, FRAME_MS); s.timer.unref?.(); }
    };
    s.timer = setTimeout(next, FRAME_MS);
    s.timer.unref?.();
  }

  // Opens `url` in a peek over the window's page area. Another peek in the same session is navigated instead (a second link from the
  // same reply replaces the first). `webContents`: the page Chromium already made for the link (a Shift+click that keeps window.opener):
  // it is shown as it is, and loads its address itself. Returns the page's webContents, or null (nothing peekable, no page area).
  function open(win, { url, partition = null, sourceId = null, origin = null, canSplit = true, webContents = null } = {}) {
    if (!win || win.isDestroyed() || !canPeek(url) || !deps.area(win)) return null;
    const had = states.get(win);
    if (!webContents && had && had.partition === partition && !had.page.webContents.isDestroyed()) {
      had.url = url; had.title = ''; had.sourceId = sourceId; had.canSplit = canSplit;
      had.page.webContents.loadURL(url).catch(() => {});
      sendFrame(win, 'peek:layout', { ...info(had), card: relative(had.card, had.area), animate: false });
      had.page.webContents.focus();
      return had.page.webContents;
    }
    if (had) close(win, { quiet: true });
    const f = frameOf(win);
    const page = webContents ? new deps.WebContentsView({ webContents }) : new deps.WebContentsView({ webPreferences: deps.webPreferences(partition) });
    try { page.setBorderRadius?.(RADIUS); } catch { /* an older shell: square corners */ }
    const s = { page, url, title: '', partition, sourceId, area: null, card: null, timer: null, fullscreen: false, loading: true, canSplit, off: [] };
    states.set(win, s);
    win.contentView.addChildView(f.view);
    win.contentView.addChildView(page);
    f.view.setVisible(true);
    page.setVisible(true);
    const wc = page.webContents;
    wc.setWindowOpenHandler(({ url: target, disposition }) => { deps.onWindowOpen?.(win, s, { url: target, disposition }); return { action: 'deny' }; });
    listen(s, wc, 'before-input-event', (event, input) => { if (input.type === 'keyDown' && !s.fullscreen && deps.onKey?.(win, s, event, input)) event.preventDefault(); });
    listen(s, wc, 'page-title-updated', (_e, title) => { s.title = String(title || ''); sendFrame(win, 'peek:info', info(s)); });
    listen(s, wc, 'did-start-loading', () => { s.loading = true; sendFrame(win, 'peek:info', info(s)); });
    listen(s, wc, 'did-stop-loading', () => { s.loading = false; sendFrame(win, 'peek:info', info(s)); });
    listen(s, wc, 'did-navigate', (_e, navUrl) => { s.url = navUrl; s.title = wc.getTitle(); sendFrame(win, 'peek:info', info(s)); deps.visit?.(s, navUrl, wc.getTitle()); });
    listen(s, wc, 'did-navigate-in-page', (_e, navUrl, isMainFrame) => { if (isMainFrame) { s.url = navUrl; sendFrame(win, 'peek:info', info(s)); } });
    listen(s, wc, 'context-menu', (_e, params) => deps.contextMenu?.(wc, params));
    listen(s, wc, 'enter-html-full-screen', () => { s.fullscreen = true; sendFrame(win, 'peek:hide'); place(win, s); });
    listen(s, wc, 'leave-html-full-screen', () => { s.fullscreen = false; place(win, s); });
    listen(s, wc, 'render-process-gone', () => close(win, { quiet: true }));
    listen(s, wc, 'destroyed', () => { if (states.get(win) === s) close(win, { quiet: true }); });
    const onResize = () => { const now = states.get(win); if (now) place(win, now); };
    listen(s, win, 'resize', onResize);
    place(win, s, { animate: !deps.reducedMotion?.(), origin });
    deps.raise?.(win);
    if (!webContents) wc.loadURL(url).catch(() => {});
    wc.focus();
    return wc;
  }

  // [job run cards] Shows `view` (a run's tab, which goes on running) in the card. `run`: the bar's words { name, note }. Its own listeners
  // (keys, menus, new windows, history) stay the tab's: only the card's title and loading state are followed here. -> its webContents, or null.
  function openRun(win, { view, run = {}, home = null } = {}) {
    const wc = view?.webContents;
    if (!win || win.isDestroyed() || !wc || wc.isDestroyed() || !deps.area(win)) return null;
    if (states.has(win)) close(win, { quiet: true });
    const f = frameOf(win);
    let bounds = null;
    try { bounds = view.getBounds(); } catch { /* none */ }
    try { view.setBorderRadius?.(RADIUS); } catch { /* an older shell: square corners */ }
    const s = { page: view, url: wc.getURL(), title: wc.getTitle?.() || '', partition: null, sourceId: null, area: null, card: null, timer: null, fullscreen: false, loading: wc.isLoading?.() || false, canSplit: false, off: [], kept: { bounds, home }, run: { name: String(run.name || '').slice(0, 160), note: String(run.note || '').slice(0, 160) } };
    states.set(win, s);
    win.contentView.addChildView(f.view);
    win.contentView.addChildView(view);
    f.view.setVisible(true);
    view.setVisible(true);
    listen(s, wc, 'page-title-updated', (_e, title) => { s.title = String(title || ''); sendFrame(win, 'peek:info', info(s)); });
    listen(s, wc, 'did-start-loading', () => { s.loading = true; sendFrame(win, 'peek:info', info(s)); });
    listen(s, wc, 'did-stop-loading', () => { s.loading = false; sendFrame(win, 'peek:info', info(s)); });
    listen(s, wc, 'did-navigate', (_e, navUrl) => { s.url = navUrl; s.title = wc.getTitle(); sendFrame(win, 'peek:info', info(s)); });
    listen(s, wc, 'render-process-gone', () => close(win, { quiet: true }));
    listen(s, wc, 'destroyed', () => { if (states.get(win) === s) close(win, { quiet: true }); });
    const onResize = () => { const now = states.get(win); if (now) place(win, now); };
    listen(s, win, 'resize', onResize);
    place(win, s, { animate: !deps.reducedMotion?.() });
    deps.raise?.(win);
    wc.focus();
    return wc;
  }

  // Takes the page view out of the peek, for a tab (main.js openTab's `view`). The caller adds it to the window again.
  function detach(win) {
    const s = states.get(win);
    if (!s || s.kept) return null;
    stopAnim(s);
    for (const off of s.off.splice(0)) off();
    states.delete(win);
    hideFrame(win);
    const view = s.page;
    try { view.setBorderRadius?.(0); } catch { /* an older shell */ }
    try { if (!win.isDestroyed()) win.contentView.removeChildView(view); } catch { /* gone */ }
    if (!view.webContents.isDestroyed()) view.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); // (until the tab's own handler is set)
    return { view, url: s.url, title: s.title, partition: s.partition, sourceId: s.sourceId };
  }

  function hideFrame(win) {
    const f = frames_.get(win);
    if (!f || f.view.webContents.isDestroyed()) return;
    sendFrame(win, 'peek:hide');
    f.view.setVisible(false);
    try { if (!win.isDestroyed()) win.contentView.removeChildView(f.view); } catch { /* gone */ }
  }

  // Closes the peek: the page is muted, then closed. `quiet`: the keyboard is not handed back (the window is going, or another peek opens).
  function close(win, { quiet = false } = {}) {
    const s = states.get(win);
    if (!s) return false;
    stopAnim(s);
    for (const off of s.off.splice(0)) off();
    states.delete(win);
    const wc = s.page.webContents;
    if (s.kept) { // [job run cards] a run's view: back as it was, still running
      try { s.page.setVisible(false); } catch { /* gone */ }
      try { s.page.setBorderRadius?.(0); } catch { /* an older shell */ }
      try { if (s.kept.bounds) s.page.setBounds(s.kept.bounds); } catch { /* gone */ }
      try { deps.giveBack?.(win, s.page, s.kept); } catch { /* its window is gone */ }
      hideFrame(win);
      if (!quiet) deps.focusBack?.(win, s);
      return true;
    }
    if (!wc.isDestroyed()) {
      try { wc.setAudioMuted(true); } catch { /* gone */ }
      try { s.page.setVisible(false); } catch { /* gone */ }
    }
    try { if (!win.isDestroyed()) win.contentView.removeChildView(s.page); } catch { /* gone */ }
    if (!wc.isDestroyed()) { try { wc.close(); } catch { /* gone */ } }
    hideFrame(win);
    if (!quiet) deps.focusBack?.(win, s);
    return true;
  }

  // The frame's buttons (renderer/link-peek.html): only the frame view of a window with a peek open is answered.
  function fromFrame(sender) {
    for (const [win, f] of frames_) if (f.view.webContents === sender && states.has(win)) return win;
    return null;
  }
  function act(sender, action) {
    const win = fromFrame(sender);
    if (!win) return false;
    const s = states.get(win);
    if (action === 'close') return close(win);
    if (s.kept) return false; // (a run's view has Close only)
    if (action === 'tab' || action === 'split' || action === 'ask') { deps.act?.(win, s, action); return true; }
    return false;
  }

  return {
    open, openRun, close, detach, act,
    keptView: (win) => states.get(win)?.kept ? states.get(win).page : null, // [job run cards] the run's view shown now (a tab's own view)
    isOpen: (win) => states.has(win),
    isPeek: (wc) => [...states.values()].some((s) => s.page.webContents === wc),
    // The session a link from a peeked page opens in (undefined: not a peek).
    partitionOf: (wc) => { for (const s of states.values()) if (s.page.webContents === wc) return s.partition; return undefined; },
    winOf: (wc) => { for (const [win, s] of states) if (s.page.webContents === wc) return win; return null; },
    layout: (win) => { const s = states.get(win); if (s) place(win, s); },
    // The views to keep above the tabs, bottom to top (main.js raiseOverlays).
    views: (win) => { const s = states.get(win); const f = frames_.get(win); return s && f ? [f.view, s.page] : []; },
    state: (win) => { const s = states.get(win); return s ? { url: s.url, title: s.title, partition: s.partition, sourceId: s.sourceId, card: s.card, area: s.area, bounds: s.page.getBounds(), webContentsId: s.page.webContents.id, muted: s.page.webContents.isAudioMuted() } : null; },
    frameContents: (win) => frames_.get(win)?.view.webContents || null,
  };
}

module.exports = { canPeek, cardRect, startRect, frames, createLinkPeek, BAR, RADIUS, OPEN_MS };
