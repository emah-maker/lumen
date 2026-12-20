// [link hints] The scripts link hints run in the page (features/link-hints.js drives them from the main process).
//
// They run in an isolated world of their own (the page sees the same DOM but none of these globals) and keep their state in
// window.__lumenHints of that world. Nothing is added to the page's own world: the labels live in a closed shadow root on one
// host element, at the top of the stack, taking no clicks.
//
// Which elements count: the ones read_page lists (ai/page-scripts.js CLICKABLE_SELECTOR) plus [tabindex] and anything the
// page shows with a pointer cursor whose parent does not (a div the site made into a button). Idea and the home-row labels
// from Vimium (github.com/philc/vimium, MIT, content_scripts/link_hints.js): visibility by size and styles, then an
// elementFromPoint check that nothing sits on top of it.
// Reached: the page, open shadow roots and same-origin iframes. Not reached: cross-origin iframes (their script cannot be
// read from here) and anything a closed shadow root hides.
const WORLD = 1091; // an isolated world of our own (1001 the AI, 1002 reader, 1010 translator, 1051 macros, 1061 automations, 1077 passwords, 1083 humanize)
const MAX_HINTS = 500; // more than this on one screen is a feed of thumbnails: the first 500 in page order are enough to reach by keyboard

// Finds what can be clicked in the visible window. Returns [{ x, y, w, h, kind, href }] in window coordinates, in page order;
// the elements stay in window.__lumenHints for the later calls.
function collect() {
  const { HELPERS, CLICKABLE_SELECTOR } = require('../ai/page-scripts');
  return `(() => {
    ${HELPERS}
    const old = window.__lumenHints;
    if (old && old.host) old.host.remove();
    const vw = innerWidth, vh = innerHeight;
    const SEL = ${JSON.stringify(`${CLICKABLE_SELECTOR},[tabindex]:not([tabindex^="-"])`)};
    const found = [];
    const seen = new Set();
    const budget = Date.now() + 400; // a page with a hundred thousand nodes still answers
    const textLike = (el) => el.tagName === 'TEXTAREA' || el.isContentEditable || (el.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|reset|image|file|color|range)$/i.test(el.type));
    const consider = (el, doc, ox, oy, clip) => {
      if (seen.has(el)) return;
      const r0 = el.getBoundingClientRect();
      if (!r0.width && !r0.height) return;
      const left = r0.left + ox, top = r0.top + oy, right = r0.right + ox, bottom = r0.bottom + oy;
      const L = Math.max(left, clip.l, 0), T = Math.max(top, clip.t, 0), R = Math.min(right, clip.r, vw), B = Math.min(bottom, clip.b, vh);
      if (R - L < 3 || B - T < 3) return; // off screen or a sliver
      if (!isVisible(el)) return;
      if (el.disabled || el.getAttribute('aria-disabled') === 'true' || el.closest('fieldset[disabled]')) return;
      // Nothing may sit on top of it: one of a few points inside must hit the element itself (or a part of it).
      const root = el.getRootNode();
      const top0 = root && root.elementFromPoint ? root : doc;
      const points = [[(L + R) / 2, (T + B) / 2], [L + 3, T + 3], [R - 3, B - 3]];
      let seenAt = null;
      for (const [px, py] of points) {
        const hit = top0.elementFromPoint(px - ox, py - oy);
        if (hit && (hit === el || el.contains(hit) || hit.contains(el) || sameComposed(el, hit))) { seenAt = [px, py]; break; }
      }
      if (!seenAt) return;
      seen.add(el);
      // The first line of the element (a link that wraps has one box per line): where its text starts, for the label's place.
      let fr = { l: L, t: T, w: R - L, h: B - T };
      for (const q of el.getClientRects()) {
        if (q.width < 1 || q.height < 1) continue;
        const c = { l: q.left + ox, t: q.top + oy, w: q.width, h: q.height };
        if (c.l >= clip.l && c.t >= Math.max(clip.t, 0) && c.l + c.w <= Math.min(clip.r, vw) + 1 && c.t + c.h <= Math.min(clip.b, vh) + 1) fr = c;
        break;
      }
      const href = el.tagName === 'A' ? el.href : '';
      found.push({ el, doc, ox, oy, fr, l: L, t: T, w: R - L, h: B - T, kind: href ? 'link' : textLike(el) ? 'field' : 'button', href: /^https?:/i.test(href) ? href : '' });
    };
    const walk = (root, doc, ox, oy, clip, depth) => {
      for (const el of root.querySelectorAll('*')) {
        if (Date.now() > budget || found.length >= ${MAX_HINTS * 2}) return;
        if (el.shadowRoot && el.id !== '__lumen-agent-cursors') walk(el.shadowRoot, doc, ox, oy, clip, depth);
        if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
          let inner = null;
          try { inner = el.contentDocument; } catch {}
          if (inner && inner.body && depth < 3 && isVisible(el)) {
            const fr = el.getBoundingClientRect();
            const nx = ox + fr.left + el.clientLeft, ny = oy + fr.top + el.clientTop;
            walk(inner, inner, nx, ny, { l: Math.max(clip.l, nx), t: Math.max(clip.t, ny), r: Math.min(clip.r, nx + el.clientWidth), b: Math.min(clip.b, ny + el.clientHeight) }, depth + 1);
          }
          continue;
        }
        if (el.hasAttribute('data-lumen-ui')) continue;
        if (el.matches(SEL)) { consider(el, doc, ox, oy, clip); continue; }
        // A div or span the page made into a button: a pointer cursor its parent does not have.
        const parent = el.parentElement;
        if (parent && /^(DIV|SPAN|LI|IMG|SVG|P|TD|I|B|LABEL)$/i.test(el.tagName)) {
          const r = el.getBoundingClientRect();
          if (r.width < 4 || r.height < 4 || r.bottom + oy < 0 || r.top + oy > vh || r.right + ox < 0 || r.left + ox > vw) continue;
          const view = el.ownerDocument.defaultView;
          if (view.getComputedStyle(el).cursor === 'pointer' && view.getComputedStyle(parent).cursor !== 'pointer') consider(el, doc, ox, oy, clip);
        }
      }
    };
    walk(document, document, 0, 0, { l: 0, t: 0, r: vw, b: vh }, 0);
    // A link wrapping a button or an icon that fills it is one target: the inner element keeps the label.
    const drop = new Set();
    for (const f of found) {
      let up = f.el.parentElement;
      for (let i = 0; up && i < 3; up = up.parentElement, i++) {
        const o = found.find((g) => g.el === up);
        if (o && Math.abs(o.l - f.l) <= 4 && Math.abs(o.t - f.t) <= 4 && Math.abs(o.w - f.w) <= 8 && Math.abs(o.h - f.h) <= 8) drop.add(o);
      }
    }
    const items = found.filter((f) => !drop.has(f)).slice(0, ${MAX_HINTS});
    window.__lumenHints = { items, host: null };
    const cancel = () => { const s = window.__lumenHints; if (s && s.host) { s.host.remove(); s.host = null; s.gone = true; } };
    window.__lumenHints.cancel = cancel;
    window.addEventListener('scroll', cancel, { capture: true, once: true, passive: true });
    window.addEventListener('resize', cancel, { once: true });
    return items.map((f) => ({ x: Math.round(f.l), y: Math.round(f.t), w: Math.round(f.w), h: Math.round(f.h), kind: f.kind, href: f.href }));
  })()`;
}

// Where one label goes, as { x, y, mode } in window coordinates (a pure function: the page script below carries its source, the unit
// tests call it). `box` is the element's visible box, `first` its first line, `size` the label's, `others` the other hinted elements' boxes
// and `taken` the labels already placed. First choice: just left of the first line, 2px off it, centred on it, so the words stay readable.
// Then above the top-left corner (the label's bottom 2px into the element), then over the top-left corner. A spot has to be inside the
// window and clear of the others (the last one only has to be inside).
function placeLabel(box, first, size, vw, vh, others, taken) {
  const hit = (a, b) => a.x < b.l + b.w && a.x + a.w > b.l && a.y < b.t + b.h && a.y + a.h > b.t;
  const clear = (c) => c.x >= 0 && c.y >= 0 && c.x + size.w <= vw && c.y + size.h <= vh
    && !others.some((o) => hit({ x: c.x, y: c.y, w: size.w, h: size.h }, o)) && !taken.some((t) => hit({ x: c.x, y: c.y, w: size.w, h: size.h }, { l: t.x, t: t.y, w: t.w, h: t.h }));
  const left = { x: Math.round(first.l - 2 - size.w), y: Math.round(first.t + first.h / 2 - size.h / 2), mode: 'left' };
  if (clear(left)) return left;
  const above = { x: Math.round(box.l), y: Math.round(box.t + 2 - size.h), mode: 'above' };
  if (clear(above)) return above;
  const inside = { x: Math.round(box.l), y: Math.round(box.t), mode: 'inside' };
  inside.x = Math.max(0, Math.min(inside.x, vw - size.w - 2));
  inside.y = Math.max(0, Math.min(inside.y, vh - size.h - 2));
  return inside;
}

// Draws the labels. colors: { bg, fg } (Lumen's accent button fill and the text colour that is readable on it).
function render(labels, colors) {
  const css = `:host{all:initial}
.h{position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;padding:1px 3px;border-radius:5px;font:700 13px/1.15 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.04em;text-transform:uppercase;white-space:nowrap;background:${colors.bg};color:${colors.fg};border:1px solid ${colors.fg};box-shadow:0 1px 4px rgb(0 0 0 / .4)}
.h[hidden]{display:none}`;
  return `(() => {
    const s = window.__lumenHints;
    if (!s || s.gone) return false;
    const labels = ${JSON.stringify(labels)};
    const host = document.createElement('div');
    host.setAttribute('data-lumen-ui', '');
    host.style.cssText = 'all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(css)};
    root.appendChild(style);
    const vw = innerWidth, vh = innerHeight;
    ${placeLabel.toString()}
    s.nodes = s.items.map((f, i) => {
      const n = document.createElement('div');
      n.className = 'h';
      n.textContent = labels[i];
      root.appendChild(n);
      return n;
    });
    s.labels = labels;
    document.documentElement.appendChild(host);
    // Each label's size is known now: place them one by one, off the words, clear of the other elements and labels.
    const boxes = s.items.map((f) => ({ l: f.l, t: f.t, w: f.w, h: f.h }));
    const taken = [];
    s.pos = s.nodes.map((n, i) => {
      const r = n.getBoundingClientRect();
      const size = { w: r.width, h: r.height };
      const at = placeLabel(boxes[i], s.items[i].fr, size, vw, vh, boxes.filter((_b, j) => j !== i), taken);
      n.style.left = at.x + 'px';
      n.style.top = at.y + 'px';
      taken.push({ x: at.x, y: at.y, w: size.w, h: size.h });
      return { mode: at.mode, right: at.x + size.w };
    });
    s.host = host;
    return true;
  })()`;
}

// What has been typed: labels that do not start with it go away, the others show only the letters still to type.
function mark(typed) {
  return `(() => {
    const s = window.__lumenHints;
    if (!s || !s.nodes) return false;
    const typed = ${JSON.stringify(typed)};
    s.nodes.forEach((n, i) => {
      const l = s.labels[i];
      if (l.startsWith(typed)) { n.hidden = false; n.textContent = l.slice(typed.length); if (s.pos[i].mode === 'left') n.style.left = (s.pos[i].right - n.getBoundingClientRect().width) + 'px'; } else n.hidden = true; // (a shorter label keeps its right edge by the words)
    });
    return true;
  })()`;
}

// Takes the labels away and forgets the elements.
function clear() {
  return `(() => {
    const s = window.__lumenHints;
    if (s && s.host) s.host.remove();
    window.__lumenHints = null;
    return true;
  })()`;
}

// The chosen element: where to click it (window coordinates), or { focused: true } when a field was focused here. The labels go.
function activate(index) {
  return `(() => {
    const s = window.__lumenHints;
    const f = s && s.items[${Number(index) | 0}];
    if (s && s.host) { s.host.remove(); s.host = null; }
    window.__lumenHints = null;
    if (!f || !f.el.isConnected) return null;
    const el = f.el;
    if (f.kind === 'field') { el.focus({ preventScroll: true }); return { focused: true }; }
    const r = el.getBoundingClientRect();
    const x = Math.max(0, Math.min(innerWidth - 1, r.left + f.ox + r.width / 2)), y = Math.max(0, Math.min(innerHeight - 1, r.top + f.oy + r.height / 2));
    return { x: Math.round(x), y: Math.round(y) };
  })()`;
}

module.exports = { WORLD, MAX_HINTS, placeLabel, collect, render, mark, clear, activate };
