// [link hints] Click any link or button from the keyboard (Ctrl+Shift+. / Cmd+Shift+., the command bar's "Link hints", or F with the
// setting "Press F for link hints when not typing"). Every visible clickable gets a short home-row label; typing it clicks the
// element (a field gets the focus). Shift on the last letter opens a link in a new background tab. Esc, a click, scrolling, a
// key that is not a label letter, or a navigation puts the labels away. Idea from Vimium (github.com/philc/vimium, MIT).
//
// The page side is link-hints-page.js (an isolated world, a closed shadow root); this file keeps the typed text and the keys:
// while hints show, the tab's before-input-event (main.js) gives every key to key() here. Loaded on first use.
const page = require('./link-hints-page');

const ALPHABET = 'asdfghjkl'; // home row, no ; (its shifted key is a colon on most layouts)

// n labels from ALPHABET, none the start of another (so the last letter always decides), as short as they can be.
// (Vimium's way: start from the empty label and keep replacing the first label by its extensions until there are enough.)
function assignLabels(n, alphabet = ALPHABET) {
  const count = Math.max(0, Math.floor(n));
  if (!count) return [];
  let queue = [''];
  let head = 0;
  while (queue.length - head < count || queue.length === 1) {
    const base = queue[head++];
    for (const ch of alphabet) queue.push(base + ch);
  }
  // Keep the shorter labels first in the list (page order), the longer ones last.
  return queue.slice(head, head + count);
}

// The labels that still fit what has been typed: indexes.
function matching(labels, typed) {
  const out = [];
  labels.forEach((l, i) => { if (l.startsWith(typed)) out.push(i); });
  return out;
}

// The typed text for a list of labels. type(ch) -> { typed, done: index | null, ignored }; back() -> typed or null at the start.
function createTyping(labels, alphabet = ALPHABET) {
  let typed = '';
  return {
    get typed() { return typed; },
    type(ch) {
      const c = String(ch || '').toLowerCase();
      if (c.length !== 1 || !alphabet.includes(c) || !matching(labels, typed + c).length) return { typed, done: null, ignored: true };
      typed += c;
      const exact = labels.indexOf(typed);
      return { typed, done: exact === -1 ? null : exact, ignored: false };
    },
    back() { if (!typed) return null; typed = typed.slice(0, -1); return typed; },
  };
}

// deps: { eligible(wc) -> bool, colors() -> { bg, fg }, openBackground(wc, url), now? }
function create(deps) {
  const live = new Map(); // webContents id -> session
  const TIMEOUT_MS = 1500; // a page that never settles: no hints, no wait

  const run = (wc, code) => {
    let timer;
    return Promise.race([
      wc.executeJavaScriptInIsolatedWorld(page.WORLD, [{ code }]),
      new Promise((resolve) => { timer = setTimeout(() => resolve(undefined), TIMEOUT_MS); timer.unref?.(); }),
    ]).finally(() => clearTimeout(timer));
  };
  const queue = (s, fn) => { s.chain = s.chain.then(fn).catch(() => {}); return s.chain; };

  const active = (wc) => Boolean(wc && live.has(wc.id));

  function cancel(wc) {
    const s = wc && live.get(wc.id);
    if (!s) return false;
    live.delete(wc.id);
    for (const [event, fn] of s.listeners) { try { wc.removeListener(event, fn); } catch { /* gone */ } }
    if (!wc.isDestroyed()) queue(s, () => run(wc, page.clear()));
    return true;
  }
  const cancelAll = () => { for (const s of [...live.values()]) cancel(s.wc); };

  async function start(wc) {
    if (!wc || wc.isDestroyed()) return false;
    if (live.has(wc.id)) { cancel(wc); return false; } // pressed again: puts them away
    if (!deps.eligible(wc)) return false;
    const items = await run(wc, page.collect());
    if (!Array.isArray(items) || !items.length || wc.isDestroyed() || live.has(wc.id)) return false;
    const labels = assignLabels(items.length);
    const s = { wc, items, labels, typing: createTyping(labels), chain: Promise.resolve(), listeners: [] };
    live.set(wc.id, s);
    const gone = () => cancel(wc);
    for (const [event, fn] of [['did-start-navigation', (e) => { if (e.isMainFrame !== false) gone(); }], ['did-navigate-in-page', gone], ['destroyed', () => live.delete(wc.id)]]) { wc.on(event, fn); s.listeners.push([event, fn]); }
    const drawn = await run(wc, page.render(labels, deps.colors()));
    if (drawn !== true) { cancel(wc); return false; }
    return true;
  }

  // Redraws for what is typed; labels the page already took away (it scrolled or resized) end the mode.
  const mark = (s) => queue(s, async () => { if ((await run(s.wc, page.mark(s.typing.typed))) === false) cancel(s.wc); });

  // A key while hints show. Returns true when the key is used up here (the page must not see it).
  function key(wc, input) {
    const s = wc && live.get(wc.id);
    if (!s) return false;
    const k = String(input.key || '');
    if (input.type !== 'keyDown') return k.length === 1 || k === 'Backspace' || k === 'Escape'; // the release of a key we took
    if (input.isAutoRepeat && (k.length === 1 || k === 'Backspace')) return true;
    if (k === 'Shift' || k === 'CapsLock') return false;
    if (input.control || input.meta || input.alt) { cancel(wc); return false; } // Ctrl+T, Ctrl+W...: not ours
    if (k === 'Escape') { cancel(wc); return true; }
    if (k === 'Backspace') {
      if (s.typing.back() === null) cancel(wc);
      else mark(s);
      return true;
    }
    if (k.length !== 1 || k === ' ') { cancel(wc); return false; } // Enter, arrows, Space, Tab, Page Down: scrolling or moving on ends it, and the page gets the key
    const r = s.typing.type(k);
    if (r.ignored) return true; // a letter that is on no label
    if (r.done === null) { mark(s); return true; }
    live.delete(wc.id);
    for (const [event, fn] of s.listeners) { try { wc.removeListener(event, fn); } catch { /* gone */ } }
    finish(s, r.done, Boolean(input.shift));
    return true;
  }

  function finish(s, index, shift) {
    const { wc } = s;
    const item = s.items[index];
    queue(s, async () => {
      const at = await run(wc, page.activate(index));
      if (!at || wc.isDestroyed()) return;
      if (shift && item && item.href) { deps.openBackground(wc, item.href); return; }
      if (at.focused) return;
      const z = wc.getZoomFactor();
      const x = Math.round(at.x * z), y = Math.round(at.y * z);
      wc.sendInputEvent({ type: 'mouseMove', x, y });
      wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    });
  }

  const labelsOf = (wc) => (live.get(wc && wc.id) || {}).labels || []; // (the tests type the label of the link they mean)
  return { start, key, cancel, cancelAll, active, labelsOf };
}

module.exports = { ALPHABET, assignLabels, matching, createTyping, create };
