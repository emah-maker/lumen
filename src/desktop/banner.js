// [desktop apps] The "The AI is using Word · Stop" banner: a small always-on-top window near the top of the screen while the AI operates another
// app. Frameless, see-through, never focused, and just the size of the bar, so it takes every click on it (and hardly gets in the way of the app below).
// It can be dragged anywhere by its text (or by a button, once the pointer has left it), and made small (the "–" button) into a pill with just the dot, the app's name and Stop; a click on
// the pill makes it full size again. Where it was put and how big it is are kept until Lumen quits, so the next run shows it the same way.
// Created on first use, hidden between runs. In a test run (LUMEN_TEST_BACKGROUND) it is never shown on screen; a test presses its buttons
// through press(), or loads the page unshown (load()) and clicks it (test/e2e/desktop-pill.js).
'use strict';

const path = require('path');

const WIDTH = 480;
const SMALL_WIDTH = 270;
const HEIGHT = 44;
const DRAG_PX = 4; // a press on the pill that moves less than this is a click (make it full size), not a drag

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
  html, body { margin: 0; background: transparent; overflow: hidden; font: 13px/1 "Segoe UI", system-ui, sans-serif; -webkit-user-select: none; user-select: none; }
  #bar { box-sizing: border-box; display: flex; align-items: center; gap: 10px; height: 36px; margin: 4px; padding: 0 6px 0 14px; border-radius: 18px; color: #fff; background: rgba(28, 28, 32, .94); box-shadow: 0 2px 10px rgba(0, 0, 0, .35); border: 1px solid rgba(255, 255, 255, .14); cursor: grab; }
  #bar.dragging { cursor: grabbing; }
  #dot { width: 8px; height: 8px; border-radius: 50%; background: #4ade80; flex: none; animation: pulse 1.4s ease-in-out infinite; }
  .paused #dot { background: #fbbf24; animation: none; }
  #text, #name { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #name { display: none; }
  button { font: inherit; color: #fff; border: 0; border-radius: 14px; padding: 6px 12px; cursor: pointer; background: rgba(255, 255, 255, .16); flex: none; }
  button:hover { background: rgba(255, 255, 255, .28); }
  button:active { transform: scale(.94); filter: brightness(.85); }
  button:disabled { opacity: .55; cursor: default; }
  button:focus-visible { outline: 2px solid #93c5fd; outline-offset: 1px; }
  #stop { background: #dc2626; }
  #stop:hover { background: #ef4444; }
  #resume { display: none; background: #2563eb; }
  .paused #resume { display: inline-block; }
  #small { padding: 6px 9px; }
  .small { gap: 8px; padding-left: 12px; }
  .small #text, .small #small { display: none; }
  .small #name { display: block; }
  .small button { padding: 6px 10px; }
  @keyframes pulse { 50% { opacity: .35; } }
  @media (prefers-reduced-motion: reduce) { #dot { animation: none; } }
</style></head><body>
<div id="bar" role="status" aria-live="polite" title="Drag to move"><span id="dot"></span><span id="text"></span><span id="name"></span><button id="resume" type="button">Resume</button><button id="stop" type="button">Stop</button><button id="small" type="button" title="Make smaller" aria-label="Make smaller">&#8211;</button></div>
<script>
  const api = window.desktopBanner;
  const bar = document.getElementById('bar');
  const text = document.getElementById('text');
  const name = document.getElementById('name');
  let drag = null;
  let inside = false;
  bar.addEventListener('mouseenter', () => { inside = true; api.hover(true); });
  bar.addEventListener('mouseleave', () => { inside = false; if (!drag) api.hover(false); });
  // A press anywhere on the bar can start a drag, the buttons included (Resume, Stop, the small button). On a button the drag starts only once the
  // pointer has left that button: a press that wobbles inside it is a click (a few pixels of movement used to start a drag and swallow the
  // click, so Resume and Stop seemed dead). After a drag the click that follows is swallowed.
  let press = null;
  let swallow = false;
  const begin = (e) => {
    drag = press;
    bar.setPointerCapture(e.pointerId);
    bar.classList.add('dragging');
    api.drag('start', press.x, press.y);
  };
  bar.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    swallow = false;
    press = { x: e.screenX, y: e.screenY, moved: false, onButton: Boolean(e.target.closest('button')) };
    press.button = e.target.closest('button');
    if (!press.onButton) begin(e);
  });
  window.addEventListener('pointermove', (e) => { // (the window, not the bar: a press on a button may first move somewhere off the bar)
    if (!press) return;
    const r = press.button && !drag && press.button.getBoundingClientRect();
    const inside = r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    if (!inside && Math.abs(e.screenX - press.x) + Math.abs(e.screenY - press.y) >= ${DRAG_PX}) press.moved = true;
    if (press.moved && !drag) begin(e);
    if (drag && drag.moved) api.drag('move', e.screenX, e.screenY);
  });
  bar.addEventListener('click', (e) => { if (swallow) { swallow = false; e.stopImmediatePropagation(); e.preventDefault(); } }, true);
  const end = (e) => {
    const was = press; press = null;
    if (!drag) return;
    drag = null;
    bar.classList.remove('dragging');
    api.drag('end', e.screenX, e.screenY);
    if (was.moved && was.onButton) { swallow = true; setTimeout(() => { swallow = false; }, 0); }
    if (!was.moved && bar.classList.contains('small')) api.size(false); // a click on the pill: full size again
    if (!inside) api.hover(false);
  };
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
  // A press shows at once; main answers with the state as it then is (or hides the bar), which gives the buttons back.
  const buttons = () => document.querySelectorAll('#resume, #stop');
  const act = (what, saying) => { text.textContent = saying; name.textContent = saying; for (const b of buttons()) b.disabled = true; api.action(what); };
  document.getElementById('stop').addEventListener('click', () => act('stop', 'Stopping\u2026'));
  document.getElementById('resume').addEventListener('click', () => act('resume', 'Resuming\u2026'));
  document.getElementById('small').addEventListener('click', () => api.size(true));
  api.onState((s) => {
    text.textContent = s.text; name.textContent = s.app;
    for (const b of buttons()) b.disabled = false;
    bar.classList.toggle('paused', Boolean(s.paused)); bar.classList.toggle('small', Boolean(s.small));
    bar.title = s.small ? 'Click to make bigger, drag to move' : 'Drag to move';
  });
</script></body></html>`;

// deps: electron ({ BrowserWindow, screen, ipcMain }), preload (path), hidden (never show: test runs), onAction(name: 'stop' | 'resume').
function createBanner(deps) {
  const { BrowserWindow, screen, ipcMain } = deps.electron;
  const hidden = deps.hidden === true;
  const preload = deps.preload || path.join(__dirname, 'banner-preload.js');
  let win = null;
  let loaded = null;
  let state = { visible: false, text: '', paused: false, app: '', small: false };
  let spot = null; // { x, y }: where the person dragged it (kept until Lumen quits); null: top middle of the main screen
  let grab = null; // a drag in progress: where the pointer and the window started
  let listener = null;

  const own = (event) => Boolean(win && !win.isDestroyed() && event.sender === win.webContents); // only the banner's own page
  const width = () => (state.small ? SMALL_WIDTH : WIDTH);

  // Keeps the bar on a screen: inside the work area of the screen nearest to where it would go.
  function clamp(x, y, w = width()) {
    let area = null;
    try { area = screen.getDisplayNearestPoint({ x: Math.round(x + w / 2), y: Math.round(y + HEIGHT / 2) }).workArea; } catch { /* below */ }
    if (!area) { try { area = screen.getPrimaryDisplay().workArea; } catch { return { x: Math.round(x), y: Math.round(y) }; } }
    return {
      x: Math.round(Math.min(Math.max(x, area.x), area.x + area.width - w)),
      y: Math.round(Math.min(Math.max(y, area.y), area.y + area.height - HEIGHT)),
    };
  }

  function listen() {
    if (listener) return;
    listener = (event, what) => {
      if (!own(event)) return;
      if (what === 'stop' || what === 'resume') { deps.onAction?.(what); push(); } // (whatever came of it, the page shows how things are now)
    };
    ipcMain.on('desktop-banner:action', listener);
    ipcMain.on('desktop-banner:hover', (event, on) => {
      if (!own(event)) return;
      win.setIgnoreMouseEvents(false); // (it never goes click-through again: see ensure())
    });
    ipcMain.on('desktop-banner:drag', (event, phase, x, y) => {
      if (!own(event) || !Number.isFinite(x) || !Number.isFinite(y)) return;
      if (phase === 'start') { const [wx, wy] = win.getPosition(); grab = { x, y, wx, wy }; return; }
      if (!grab) return;
      const at = { x: grab.wx + (x - grab.x), y: grab.wy + (y - grab.y) };
      if (phase === 'move') { win.setPosition(Math.round(at.x), Math.round(at.y), false); return; }
      if (phase === 'end') {
        const g = grab;
        grab = null;
        const [wx, wy] = win.getPosition();
        if (wx === g.wx && wy === g.wy) return; // (a click, not a drag: it stays where it is)
        spot = clamp(wx, wy);
        win.setPosition(spot.x, spot.y, false);
      }
    });
    ipcMain.on('desktop-banner:size', (event, small) => { if (own(event)) resize(Boolean(small)); });
  }

  function ensure() {
    if (win && !win.isDestroyed()) return loaded;
    listen();
    // Never backgroundThrottling: false here. With it, Chromium leaves the page's own child window hidden once this window has been hidden and shown
    // again. Windows then asks the outer window about each press, and one that cannot be focused has it thrown away (MA_NOACTIVATEANDEAT): from
    // the second time on, the bar showed but Resume, Stop and "–" never got a press (test/e2e/desktop-pill-clicks.js).
    win = new BrowserWindow({
      width: width(), height: HEIGHT, show: false, frame: false, transparent: true, resizable: false, movable: false, minimizable: false, maximizable: false,
      fullscreenable: false, focusable: false, acceptFirstMouse: true, skipTaskbar: true, hasShadow: false, alwaysOnTop: true, title: 'Lumen: the AI is using an app',
      webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false, spellcheck: false },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    // (The window is the size of the bar, so it takes clicks everywhere. It was click-through until the pointer was seen over the bar, which
    // relied on forwarded mouse moves reaching a window that cannot be focused: on some Windows setups they never came, so Resume, Stop and "–" did nothing.)
    win.setIgnoreMouseEvents(false);
    BANNERS.add(win.webContents); // [ipc gate] main.js lets only these pages send desktop-banner:* (isBanner)
    win.on('closed', () => { win = null; loaded = null; grab = null; });
    const made = win;
    win.webContents.on?.('render-process-gone', () => { // a dead page's buttons do nothing: a new one takes its place
      if (win !== made) return;
      win = null; loaded = null; grab = null;
      try { made.destroy(); } catch { /* gone */ }
      if (state.visible) Promise.resolve(banner.show(state.app, { paused: state.paused })).catch(() => {});
    });
    loaded = win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(HTML)}`).catch(() => {});
    return loaded;
  }

  // Where it goes: where the person left it (still on a screen), or the top middle of the main screen.
  function where() {
    if (spot) return clamp(spot.x, spot.y);
    try {
      const area = screen.getPrimaryDisplay().workArea;
      return { x: Math.round(area.x + (area.width - width()) / 2), y: area.y + 6 };
    } catch { return null; }
  }

  function place() {
    const at = where();
    if (!at) return;
    try { win.setBounds({ x: at.x, y: at.y, width: width(), height: HEIGHT }, false); } catch { /* the window keeps where it is */ }
  }

  const push = () => { if (win && !win.isDestroyed()) win.webContents.send('desktop-banner:state', { text: state.text, paused: state.paused, app: state.app, small: state.small }); };
  const words = (app, paused) => (paused ? `You took over ${app}. Resume?` : `The AI is using ${app}`);

  // Small <-> full size. The bar keeps its middle where it was (so the pill opens up around itself), then is kept on the screen.
  function resize(small) {
    if (state.small === small) return;
    const before = width();
    state = { ...state, small };
    if (!win || win.isDestroyed()) return;
    let at = null;
    try { const [x, y] = win.getPosition(); at = clamp(x + (before - width()) / 2, y); } catch { /* place() below */ }
    if (at) { if (spot) spot = at; try { win.setBounds({ x: at.x, y: at.y, width: width(), height: HEIGHT }, false); } catch { /* gone */ } } else place();
    push();
  }

  const banner = {
    async show(app, { paused = false } = {}) {
      state = { ...state, visible: true, app, paused, text: words(app, paused) };
      if (hidden) { push(); return; } // (a test may have loaded the page)
      await ensure();
      if (!state.visible || !win || win.isDestroyed()) return; // hidden while the page was still loading: showing it now would leave buttons with nothing behind them
      if (!win.isVisible()) place(); // (a run going on keeps the bar where it is)
      push();
      if (!win.isVisible()) win.showInactive();
    },
    async update({ app = state.app, paused = state.paused } = {}) {
      state = { ...state, app, paused, text: words(app, paused) };
      push();
    },
    hide() {
      state = { ...state, visible: false };
      grab = null;
      if (win && !win.isDestroyed() && win.isVisible()) win.hide();
    },
    // A test presses a button of the banner (the window itself is never shown in a test run).
    press(what) {
      if (!state.visible) return;
      if (what === 'stop' || what === 'resume') deps.onAction?.(what);
      else if (what === 'small' || what === 'big') resize(what === 'small');
    },
    // Tests: the page loaded and up to date in its window, which is not shown. -> the window.
    async load() { await ensure(); push(); return win; },
    // Is this screen point (DIP) on the bar as it shows now?
    covers(p) {
      if (!p || !win || win.isDestroyed() || !win.isVisible()) return false;
      const b = win.getBounds();
      return p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
    },
    state: () => ({ ...state, spot: spot ? { ...spot } : null }),
    visible: () => state.visible,
    destroy() { try { if (win && !win.isDestroyed()) win.destroy(); } catch { /* gone */ } win = null; loaded = null; },
  };
  return banner;
}

const BANNERS = new WeakSet(); // every banner page's webContents
const isBanner = (wc) => Boolean(wc) && BANNERS.has(wc);

module.exports = { createBanner, isBanner, HTML, WIDTH, SMALL_WIDTH, HEIGHT, DRAG_PX, esc };
