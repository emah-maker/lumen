// Link Peek (features/link-peek.js): the card's size and open animation, what may be peeked, and the runtime with stand-in views:
// the page's session, Esc/close muting the page before closing it, "Open in tab" handing over the same view, and the frame's buttons.
const assert = require('assert');
const { EventEmitter } = require('events');
const LP = require('../../src/features/link-peek');

// ---- what may be peeked
for (const ok of ['https://example.com/', 'http://localhost:8080/a?b=1#c']) assert.ok(LP.canPeek(ok), ok);
for (const bad of ['javascript:alert(1)', 'file:///C:/x.html', 'data:text/html,hi', 'blob:https://a.com/1', 'chrome://settings', 'about:blank', '', null, 42, `https://a.com/${'x'.repeat(9000)}`, 'https://']) {
  assert.ok(!LP.canPeek(bad), String(bad).slice(0, 40));
}

// ---- the card: about 80% of the page area's width, under the bar, inside the area
{
  const area = { x: 0, y: 80, width: 1280, height: 720 };
  const c = LP.cardRect(area);
  assert.ok(c.width / area.width > 0.75 && c.width / area.width < 0.9, `width share ${c.width / area.width}`);
  assert.strictEqual(c.x - area.x, area.x + area.width - (c.x + c.width), 'centered');
  assert.ok(c.y - area.y >= LP.BAR, 'room for the bar above the card');
  assert.ok(c.y + c.height <= area.y + area.height - 12, 'a margin under the card');
  // the sidebar open: the area is narrower and starts further right; the card follows it
  const side = LP.cardRect({ x: 0, y: 80, width: 860, height: 720 });
  assert.ok(side.x + side.width < 860, 'never under the sidebar');
  // a tiny area still gives a card (the margins shrink first)
  const tiny = LP.cardRect({ x: 10, y: 10, width: 200, height: 160 });
  assert.ok(tiny.width > 150 && tiny.height > 50 && tiny.x >= 10, JSON.stringify(tiny));
}

// ---- the open animation: from 96%, nudged toward the link, ending exactly on the card, eased (big steps first)
{
  const card = { x: 100, y: 150, width: 1000, height: 600 };
  const s = LP.startRect(card, { x: 1100, y: 750 });
  assert.strictEqual(s.width, 960);
  assert.strictEqual(s.height, 576);
  assert.ok(s.x + s.width / 2 > card.x + card.width / 2, 'moved toward the link (right)');
  assert.ok(s.y + s.height / 2 > card.y + card.height / 2, 'moved toward the link (down)');
  const centered = LP.startRect(card);
  assert.strictEqual(centered.x + centered.width / 2, card.x + card.width / 2, 'no link: grows from the middle');
  const f = LP.frames(s, card);
  assert.strictEqual(f.length, Math.round(LP.OPEN_MS / 16));
  assert.deepStrictEqual(f[f.length - 1], card);
  assert.ok(f[0].width - s.width > f[f.length - 1].width - f[f.length - 2].width, 'ease-out: the first step is the biggest');
}

// ---- the runtime, with stand-in views and a window
class FakeWC extends EventEmitter {
  constructor(prefs) { super(); this.prefs = prefs; this.id = FakeWC.next++; this.destroyed = false; this.muted = false; this.loaded = []; this.sent = []; this.focused = false; this.openHandler = null; this.title = ''; }
  isDestroyed() { return this.destroyed; }
  loadURL(url) { this.loaded.push(url); return Promise.resolve(); }
  loadFile() { setImmediate(() => this.emit('did-finish-load')); return Promise.resolve(); }
  send(channel, payload) { this.sent.push([channel, payload]); }
  focus() { this.focused = true; }
  setAudioMuted(m) { this.muted = m; }
  isAudioMuted() { return this.muted; }
  close() { this.closedMuted = this.muted; this.destroyed = true; this.emit('destroyed'); }
  setWindowOpenHandler(fn) { this.openHandler = fn; }
  getTitle() { return this.title; }
}
FakeWC.next = 1;
class FakeView {
  constructor({ webPreferences }) { this.webContents = new FakeWC(webPreferences); this.bounds = { x: 0, y: 0, width: 0, height: 0 }; this.visible = true; this.radius = 0; this.boundsLog = []; }
  setBounds(b) { this.bounds = b; this.boundsLog.push(b); }
  getBounds() { return this.bounds; }
  setVisible(v) { this.visible = v; }
  setBackgroundColor() {}
  setBorderRadius(r) { this.radius = r; }
}
class FakeWin extends EventEmitter {
  constructor() { super(); this.children = []; this.contentView = { addChildView: (v) => { this.children = this.children.filter((c) => c !== v); this.children.push(v); }, removeChildView: (v) => { this.children = this.children.filter((c) => c !== v); } }; }
  isDestroyed() { return false; }
  getContentSize() { return [1280, 800]; }
}

(async () => {
  const calls = { open: [], keys: [], acts: [], focusBack: 0, visits: [], raised: 0 };
  let reduced = true;
  const area = { x: 0, y: 80, width: 1280, height: 720 };
  const rt = LP.createLinkPeek({
    WebContentsView: FakeView,
    hardenOwnView: () => {},
    preloadPath: 'x',
    webPreferences: (partition) => ({ sandbox: true, ...(partition ? { partition } : {}) }),
    area: () => area,
    reducedMotion: () => reduced,
    raise: () => { calls.raised++; },
    onWindowOpen: (_w, s, d) => calls.open.push({ ...d, partition: s.partition }),
    onKey: (w, _s, _event, input) => { calls.keys.push(input.key); if (input.key === 'Escape') { rt.close(w); return true; } return false; },
    act: (_w, s, action) => calls.acts.push([action, s.url]),
    focusBack: () => { calls.focusBack++; },
    visit: (s, url) => calls.visits.push([url, s.partition]),
  });
  const win = new FakeWin();
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  assert.strictEqual(rt.open(win, { url: 'javascript:alert(1)' }), null, 'not a web page: nothing opens');
  assert.strictEqual(win.children.length, 0);

  // reduced motion: the page lands on the card at once, in the tab's session, focused, frame then page above the tabs
  const wc = rt.open(win, { url: 'https://a.example/', partition: 'persist:lumen-account-2', sourceId: 7 });
  assert.ok(wc, 'opened');
  assert.strictEqual(wc.prefs.partition, 'persist:lumen-account-2', 'the account tab\'s session');
  assert.deepStrictEqual(wc.loaded, ['https://a.example/']);
  assert.ok(wc.focused, 'the peek has the keyboard');
  const st = rt.state(win);
  assert.deepStrictEqual(st.bounds, LP.cardRect(area), 'on the card');
  assert.strictEqual(win.children.length, 2);
  assert.deepStrictEqual(rt.views(win), win.children, 'frame below the page');
  assert.ok(rt.isOpen(win) && rt.isPeek(wc) && rt.winOf(wc) === win);
  assert.strictEqual(rt.partitionOf(wc), 'persist:lumen-account-2');
  assert.strictEqual(rt.partitionOf(new FakeWC()), undefined);
  assert.ok(calls.raised >= 1);
  assert.strictEqual(rt.views(win)[1].radius, LP.RADIUS, 'rounded');

  // a link inside it that opens a tab: refused there, handed to main with the peek's session
  assert.deepStrictEqual(wc.openHandler({ url: 'https://b.example/', disposition: 'foreground-tab' }), { action: 'deny' });
  assert.deepStrictEqual(calls.open[0], { url: 'https://b.example/', disposition: 'foreground-tab', partition: 'persist:lumen-account-2' });
  // a navigation is recorded (History) and reaches the frame's bar
  wc.title = 'B'; wc.emit('did-navigate', {}, 'https://a.example/next');
  assert.deepStrictEqual(calls.visits[0], ['https://a.example/next', 'persist:lumen-account-2']);
  assert.strictEqual(rt.state(win).url, 'https://a.example/next');

  // a second link in the same session navigates the same peek
  const again = rt.open(win, { url: 'https://c.example/', partition: 'persist:lumen-account-2', sourceId: 7 });
  assert.strictEqual(again, wc, 'same page view');
  assert.deepStrictEqual(wc.loaded.slice(-1), ['https://c.example/']);

  // Esc: closed, muted BEFORE it was closed, keyboard back to the tab, views gone
  wc.emit('before-input-event', { preventDefault() { this.prevented = true; } }, { type: 'keyDown', key: 'Escape' });
  assert.ok(!rt.isOpen(win), 'Esc closed it');
  assert.ok(wc.destroyed && wc.closedMuted, 'muted, then closed');
  assert.strictEqual(calls.focusBack, 1);
  assert.strictEqual(win.children.length, 0, 'frame and page removed');
  assert.strictEqual(rt.close(win), false, 'closing twice is a no-op');

  // the open animation (motion allowed): starts at 96%, ends on the card
  reduced = false;
  const wc2 = rt.open(win, { url: 'https://d.example/', partition: null, sourceId: 8, origin: { x: 1200, y: 780 } });
  const pageView = rt.views(win)[1];
  assert.strictEqual(pageView.boundsLog[0].width, Math.round(LP.cardRect(area).width * 0.96), 'starts at 96%');
  assert.strictEqual(wc2.prefs.partition, undefined, 'the main session');
  await wait(LP.OPEN_MS + 120);
  assert.deepStrictEqual(pageView.bounds, LP.cardRect(area), 'ends on the card');
  // the frame's buttons: only the frame view of that window is answered
  const frameWc = rt.frameContents(win);
  await wait(10);
  assert.ok(frameWc.sent.some(([c, p]) => c === 'peek:show' && p.animate === true && p.host === 'd.example'), 'the frame was told where the card is');
  assert.strictEqual(rt.act(new FakeWC(), 'tab'), false, 'another sender is ignored');
  assert.strictEqual(rt.act(frameWc, 'nonsense'), false);
  assert.strictEqual(rt.act(frameWc, 'split'), true);
  assert.deepStrictEqual(calls.acts.pop(), ['split', 'https://d.example/']);

  // "Open in tab": the same view comes out, unrounded, out of the window (main adds it as a tab), not muted or closed
  const d = rt.detach(win);
  assert.strictEqual(d.view, pageView);
  assert.strictEqual(d.sourceId, 8);
  assert.strictEqual(pageView.radius, 0);
  assert.ok(!wc2.destroyed && !wc2.muted, 'the page lives on');
  assert.ok(!rt.isOpen(win) && !win.children.includes(pageView));
  wc2.emit('page-title-updated', {}, 'later'); // its peek listeners are gone: nothing reaches a closed peek
  assert.strictEqual(rt.state(win), null);

  // the page's renderer going away closes the peek quietly
  const wc3 = rt.open(win, { url: 'https://e.example/' });
  wc3.emit('render-process-gone');
  assert.ok(!rt.isOpen(win));
  // a window closing closes its peek
  rt.open(win, { url: 'https://f.example/' });
  win.emit('closed');
  assert.ok(!rt.isOpen(win));

  // no page area (a window with nothing to cover): nothing opens
  const rt2 = LP.createLinkPeek({ WebContentsView: FakeView, hardenOwnView: () => {}, preloadPath: 'x', webPreferences: () => ({}), area: () => null });
  assert.strictEqual(rt2.open(new FakeWin(), { url: 'https://a.example/' }), null);

  console.log('link-peek-units: ok');
})().catch((err) => { console.error(err); process.exit(1); });
