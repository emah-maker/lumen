// [widgets] Where the cards sit, and how they move: a 12-column grid over the whole page (the centre
// column with the search box is an obstacle they never overlap; features/widget-layout.js does the
// arithmetic, this file draws it and handles the pointer and keyboard).
//
// Cards are positioned with transforms only and never reordered in the DOM (a moved frame would
// reload). Dragging follows the pointer with a transform; the other cards slide out of the way and a
// ghost shows where the card will land. Edit mode ("Edit layout", or a long press on a card) lets a
// card be dragged from anywhere, resized from every corner and edge, snapped to a side, resized to a
// preset, configured (the gear) or removed. Drops are sent as one layout (do=layout).
// The page's own sections (Favorites, the search box, ...) are cards here too while they are free or
// Edit layout is on (newtab-system.js); the toolbar, Add widget, undo and snap guides are in
// newtab-edit.js, which this file calls through window.widgetEditUI.
(() => {
  const WL = window.WidgetLayout;
  const WE = window.WidgetEdit;
  const WS = window.WidgetSystem;
  const strings = window.lumenI18n?.strings;
  const txt = (key, vars) => WE.text(key, vars, strings);
  const body = document.body;
  const mainEl = document.querySelector('main');
  const boxEl = () => document.getElementById('widgets');
  let cardsById = new Map();
  let items = []; // [{ id, type, title, x, y, w, h, snap? }] as the browser has them (or as just sent)
  let view = []; // the same, as drawn now (obstacle, packing, window size applied)
  let m = null; // WL.metrics()
  let o = null; // { cols, obstacle, packed, rows }
  let drag = null;
  let editing = false;
  let optimistic = null; // { map, at }: what we just sent, until the browser's list agrees
  let deferred = null;
  let mainMargin = 0;
  let firstLayout = true;
  let suppress = false;
  let resyncTimer = 0;
  const layoutHooks = [];
  let lastBlockers = []; // the cards that stopped the last centre-column resize (centreFits)
  const blockTimers = new Map();
  let floorOb; // the smallest centre column's obstacle (see floor below)
  const centreBottom = () => { const f = mainEl.querySelector('form'); return f.offsetTop + f.offsetHeight - mainMargin; };
  // Row 0 sits at a fixed place (the page margin), not wherever the centre column happens to end: the clock's size or
  // style, the greeting or the date being shown or hidden then change the centre column only, never the grid that
  // every other card sits on. (The centre column still keeps a gutter above the cards below it: obstacleFor rounds up.)
  const gridBottom = () => undefined;

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const say = (t) => window.widgetAnnounce?.(t);
  const SNAP_WORDS = { left: 'the left side', right: 'the right side', top: 'the top', tl: 'the top left', tr: 'the top right', bl: 'the bottom left', br: 'the bottom right' };
  const titleOf = (card) => card.getAttribute('aria-label') || 'Widget';
  const stacked = () => !m || m.cols === 1;

  // ---- drawing ----
  // The clock's digits can run wider than the column (a big Thin clock beside a narrow search bar): their width.
  const clockRange = document.createRange();
  function clockTextWidth() {
    const c = document.getElementById('clock');
    if (!c || c.hidden || !c.getClientRects().length) return 0;
    clockRange.selectNodeContents(c);
    return Math.ceil(clockRange.getBoundingClientRect().width);
  }
  function measure(quiet = false) {
    const width = document.documentElement.clientWidth;
    // The centre column's blocks, measured on the page (offsetTop is the page's, not the transform-animated box): the
    // search block (header, search box, its mode row) sets where the rows start, the sections docked below add to the
    // obstacle only while they are docked. mainMargin is the banner's shift, which is whole rows.
    const formEl = mainEl.querySelector('form');
    const bottomOf = (n) => n.offsetTop + n.offsetHeight - mainMargin;
    const formBottom = bottomOf(formEl);
    const sectionsEl = document.getElementById('sections');
    const contentBottom = sectionsEl && sectionsEl.offsetHeight > 0 ? bottomOf(sectionsEl) : formBottom;
    m = WL.metrics(width, gridBottom(formBottom));
    // The centre column is only an obstacle while something is docked in it (every section may have become a card).
    const docked = window.newtabSystem ? window.newtabSystem.dockedCount() > 0 : true;
    const obstacle = docked ? WL.obstacleFor(contentBottom, m, WL.centreSpan(m, Math.max(mainEl.offsetWidth, clockTextWidth()))) : null;
    // While the clock or search bar is being resized, packing holds off: cards don't move up and back during the drag.
    o = { cols: m.cols, obstacle, packed: body.dataset.wpack === '1', rows: WL.pageRows(window.innerHeight, m) };
    body.classList.toggle('w-stacked', m.cols === 1);
    if (m.cols === 1 && editing) setEditing(false);
    if (!quiet) announceMode();
  }
  // The toolbar (newtab-edit.js) follows: editing or not, and whether the window is too narrow to edit.
  function announceMode() {
    document.dispatchEvent(new CustomEvent('w-mode', { detail: { editing, stacked: stacked() } }));
  }
  function setBox(card, px) {
    const key = `${px.left},${px.top},${px.width},${px.height}`;
    if (card._pos === key) return;
    if (!card._pos) { // never placed (a card just added): it appears in its place, it does not slide there from the grid's corner
      card.classList.add('w-placing');
      requestAnimationFrame(() => requestAnimationFrame(() => card.classList.remove('w-placing')));
    }
    card._pos = key;
    card.style.transform = `translate3d(${px.left}px, ${px.top}px, 0)`;
    card.style.width = `${px.width}px`;
    card.style.height = `${px.height}px`;
  }
  function setCell(card, it) {
    const key = WL.encode([it]);
    if (card._cell === key) return;
    card._cell = key;
    card.dataset.cell = `${it.x},${it.y},${it.w},${it.h}`;
    const mir = WL.mirror(it.type, it);
    card.dataset.span = String(mir.span);
    if (it.snap) card.dataset.snap = it.snap; else delete card.dataset.snap;
    const frame = card.querySelector('.w-frame');
    if (frame && mir.height) frame.dataset.h = mir.height;
    const title = titleOf(card);
    card.querySelector('.w-grip')?.setAttribute('aria-label', `Move ${title}: now column ${it.x + 1}, row ${it.y + 1}. Arrow keys move it, Shift and arrows resize it, Control Alt and arrows snap it to a side.`);
    card.querySelector('.w-resize')?.setAttribute('aria-label', `Resize ${title}: ${it.w} by ${it.h} cells. Arrow keys change it.`);
  }
  function shiftMain(rows) {
    const px = rows * m.pitchY;
    if (px === mainMargin) return;
    mainMargin = px;
    mainEl.style.marginTop = px ? `${px}px` : '';
  }
  // Put every card where `list` says (except one that is being dragged), and size the page for them.
  function place(list, except) {
    let bottom = 0;
    for (const it of list) {
      const px = WL.cellToPx(it, m);
      bottom = Math.max(bottom, px.top + px.height);
      const card = cardsById.get(it.id);
      if (!card) continue;
      setCell(card, it);
      if (it.id !== except) setBox(card, px);
    }
    // In Edit layout the page runs half a window past the lowest card, so a card can be dropped into a row far below the rest.
    const slack = editing ? Math.round(window.innerHeight * 0.5) : 0;
    const lowest = bottom + slack;
    boxEl().style.height = list.length ? `${Math.ceil(lowest + WL.pageRoom(lowest, document.documentElement.clientHeight, 32))}px` : '';
    shiftMain(WL.bannerRows(list, o));
  }
  // Edit layout frees the page's sections into cards, so the centre column's obstacle shrinks to the header and search
  // box: the cards are held where they were drawn when it began (WE.holdBase / holdItems), until a change is saved.
  let editBase = null;
  const heldItems = () => WE.holdItems(items, editBase);
  function instantly() {
    const box = boxEl();
    box.classList.add('w-instant');
    requestAnimationFrame(() => requestAnimationFrame(() => box.classList.remove('w-instant')));
  }
  function layoutNow() {
    view = WL.resolve(heldItems(), o);
    place(view);
    if (firstLayout && items.length) {
      firstLayout = false;
      const box = boxEl();
      box.classList.add('w-instant'); // no sliding into place on the first draw
      requestAnimationFrame(() => requestAnimationFrame(() => box.classList.remove('w-instant')));
    }
    for (const fn of layoutHooks) fn();
  }
  let scheduled = 0;
  let laidOutSize = window.innerWidth + 'x' + window.innerHeight; // the window size the cards were last placed for
  function relayout() {
    if (scheduled) return;
    scheduled = requestAnimationFrame(() => {
      scheduled = 0;
      if (drag || !items.length) return;
      // The window (or the view) changed size: the cards are placed for the new size at once, as their widths and heights are (those
      // never slide). Sliding only their corners made a page shown after a resize (another tab, a spare page made at another size)
      // open with its cards in the old places and glide to the new ones.
      const size = window.innerWidth + 'x' + window.innerHeight;
      if (size !== laidOutSize) instantly();
      laidOutSize = size;
      if (window.newtabSize?.held?.()) { measure(); place(view); return; } // a clock or search-bar drag: the cards keep their cells (new px for a new window) until it ends
      // A new window width: the column's sizes fitted to it first, so the cards are never drawn pushed meanwhile.
      if (!window.newtabSize?.held?.()) window.newtabSize?.fitNow?.();
      measure();
      layoutNow();
    });
  }
  addEventListener('resize', relayout);
  if (window.ResizeObserver) new ResizeObserver(relayout).observe(mainEl);

  // The browser's list -> layout items (a card without a valid place goes in the first free spot).
  function sync(valid, cards) {
    cardsById = cards;
    const taken = [];
    const incoming = valid.map((w) => {
      const r = WL.cleanRect(w.type, w.layout);
      let rect = r;
      if (!rect) { const size = WL.defaultSize(w.type, m && m.cols > 1 ? Math.floor((m.cols - WL.centreSpan(m, mainEl.offsetWidth)) / 2) : undefined); rect = { ...WL.firstFit(taken, size), ...size }; }
      taken.push(rect);
      const snap = r ? WL.cleanSnap(w.layout?.snap) : undefined;
      return { id: w.id, type: w.type, title: w.title, ...rect, ...(snap ? { snap } : {}) };
    });
    items = incoming;
    clearTimeout(resyncTimer);
    if (optimistic) {
      // What we just sent is what is drawn until the browser's list agrees; if it never does (something else changed
      // the layout at the same moment), the browser's list wins once the echo window is over.
      const agrees = incoming.every((it) => !optimistic.map.has(it.id) || WL.encode([it]) === WL.encode([optimistic.map.get(it.id)]));
      const age = Date.now() - optimistic.at;
      if (agrees || age > 900) optimistic = null;
      else {
        items = incoming.map((it) => (optimistic.map.has(it.id) ? { ...it, ...optimistic.map.get(it.id) } : it));
        resyncTimer = setTimeout(() => sync(valid, cards), 950 - age);
      }
    }
    if (!incoming.length && editing) setEditing(false);
    measure();
    // The column's sizes fitted to these cards before they are drawn, so a card is never drawn pushed and then put back.
    if (items.length && !drag) { window.newtabSize?.fitNow?.(); measure(); }
    layoutNow();
  }

  // ---- the ghost: where a dragged card will land ----
  function makeGhost() {
    const g = el('div', 'w-ghost');
    g.setAttribute('aria-hidden', 'true');
    boxEl().append(g);
    return g;
  }
  function ghostTo(g, it, snap) {
    const px = WL.cellToPx(it, m);
    g.style.transform = `translate3d(${px.left}px, ${px.top}px, 0)`;
    g.style.width = `${px.width}px`;
    g.style.height = `${px.height}px`;
    if (snap) g.dataset.snap = snap; else delete g.dataset.snap;
    g.classList.toggle('snap', Boolean(snap));
  }

  // ---- committing ----
  // A section card nobody has changed is not sent (it stays in the centre column when Edit layout ends).
  const untouched = (it) => Boolean(window.newtabSystem?.isPristine(it.id));
  function send(list, id, dock) {
    if (!list.length) return;
    const extra = { l: WL.encode(list) };
    if (dock?.length) extra.d = dock.join(',');
    window.widgetAct(id, 'layout', extra);
  }
  const titleOfId = (id) => cardsById.get(id)?.getAttribute('aria-label') || 'Widget';
  // What Undo needs to know about the layout as it is now (before a change).
  function snapshot(id) {
    return { kind: 'layout', before: view.map((i) => ({ ...i })), id, title: id ? titleOfId(id) : '', pristine: new Set(view.filter(untouched).map((i) => i.id)), at: Date.now() };
  }
  // o: { history: false } for an undo, { items, dock } the cards to send instead of the whole layout, { local } send nothing.
  function commit(next, id, message, o = {}) {
    const sys = window.newtabSystem;
    if (o.history !== false) {
      const entry = snapshot(id);
      for (const it of next) {
        if (!WS.isSystemId(it.id)) continue;
        const was = entry.before.find((b) => b.id === it.id);
        if (it.id === id || !was || WE.rectKey(was) !== WE.rectKey(it)) sys?.touch([it.id]); // now the browser is told about it
      }
      window.widgetEditUI?.recordLayout(entry);
    }
    items = next.map((it) => ({ ...it }));
    optimistic = { map: new Map(next.map((it) => [it.id, { x: it.x, y: it.y, w: it.w, h: it.h, ...(it.snap ? { snap: it.snap } : {}) }])), at: Date.now() };
    view = next;
    place(next);
    if (message) say(message);
    if (!o.local) send(o.items || next.filter((it) => !untouched(it)), id, o.dock);
    for (const fn of layoutHooks) fn();
  }
  // Undo of a layout change (newtab-edit.js keeps the stack): back to entry.before, sending only what differs.
  function undoLayout(entry) {
    if (stacked() || drag || !entry?.before) return false;
    const sys = window.newtabSystem;
    const touched = new Set(view.filter((i) => WS.isSystemId(i.id) && sys && !sys.isPristine(i.id)).map((i) => i.id));
    const plan = WE.undoPlan(entry.before, view, { isSystem: WS.isSystemId, pristine: entry.pristine, touched });
    if (!plan) return false;
    const next = view.map((v) => entry.before.find((b) => b.id === v.id) || v).map((i) => ({ ...i }));
    sys?.untouch(plan.dock);
    commit(next, plan.items[0]?.id || next[0].id, null, { history: false, items: plan.items, dock: plan.dock, local: plan.local });
    return true;
  }
  function describe(card, before, after) {
    const t = titleOf(card);
    if (after.snap && after.snap !== before.snap) return `${t} snapped to ${SNAP_WORDS[after.snap]}`;
    if (after.w !== before.w || after.h !== before.h) return `${t} resized to ${after.w} by ${after.h} cells`;
    return `${t} moved to column ${after.x + 1}, row ${after.y + 1}`;
  }
  // A keyboard or preset change: fn(view) -> the next layout.
  function keyOp(card, fn) {
    if (stacked() || drag) return;
    const id = card.dataset.id;
    const before = view.find((i) => i.id === id);
    const next = fn(view, before);
    const after = next.find((i) => i.id === id);
    if (!before || !after || WL.encode(next) === WL.encode(view)) { say(`${titleOf(card)} can’t go further that way`); return; }
    commit(next, id, describe(card, before, after));
  }

  // ---- dragging and resizing ----
  const upFns = [];
  function listen(kind) {
    const mv = (e) => onMove(e);
    const up = (e) => end(e.type === 'pointercancel');
    addEventListener('pointermove', mv);
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
    upFns.push(() => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); });
    return kind;
  }
  function begin(kind, card, e, dir) {
    if (drag || stacked()) return false;
    const id = card.dataset.id;
    const it = view.find((i) => i.id === id);
    if (!it) return false;
    drag = { kind, dir, id, card, pointerId: e.pointerId, start: { x: e.clientX, y: e.clientY }, scroll0: window.scrollY, from: WL.cellToPx(it, m), base: view.map((i) => ({ ...i })), last: e, raf: 0, key: '', preview: null, snap: null, moving: false, ghost: null };
    try { card.setPointerCapture(e.pointerId); } catch { /* a synthetic pointer: window listeners still get it */ }
    listen(kind);
    return true;
  }
  function onMove(ev) {
    if (!drag) return;
    if (ev.buttons === 0 && ev.pointerType !== 'touch' && ev.isTrusted) { end(false); return; } // released where the page didn't see it
    drag.last = ev;
    if (!drag.raf) drag.raf = requestAnimationFrame(tick);
  }
  function tick() {
    const d = drag;
    if (!d) return;
    d.raf = 0;
    const ev = d.last;
    const dx = ev.clientX - d.start.x;
    const dy = ev.clientY - d.start.y + (window.scrollY - d.scroll0);
    if (!d.moving) {
      if (Math.hypot(dx, dy) < 5) return;
      d.moving = true;
      body.classList.add('w-dragging');
      d.card.classList.add(d.kind === 'move' ? 'lifted' : 'resizing');
      d.ghost = makeGhost();
      document.activeElement?.blur?.();
    }
    const id = d.id;
    const it = d.base.find((i) => i.id === id);
    let preview;
    let snap = null;
    if (d.kind === 'move') {
      const left = d.from.left + dx;
      const top = d.from.top + dy;
      d.card.style.transform = `translate3d(${left}px, ${top}px, 0)`;
      const zone = WL.detectSnap({ x: ev.clientX, y: ev.clientY }, { width: window.innerWidth, height: window.innerHeight });
      const onto = stackTarget(d, ev);
      d.onto = onto ? onto.id : null;
      if (onto) {
        preview = d.base; // held over the middle of a card: dropping stacks them, nothing moves
      } else if (zone && window.scrollY < m.pitchY && WL.snapRectFor(zone, it, o)) {
        snap = zone;
        preview = WL.snapMove(d.base, id, { snap: zone, frac: ev.clientY / window.innerHeight }, o);
      } else {
        preview = WL.move(d.base, id, { x: Math.round((left - m.pad) / m.pitchX), y: Math.round((top - m.top) / m.pitchY) }, o);
      }
    } else {
      let { left, top } = d.from;
      let right = left + d.from.width;
      let bottom = top + d.from.height;
      if (d.dir.includes('e')) right += dx;
      if (d.dir.includes('w')) left += dx;
      if (d.dir.includes('s')) bottom += dy;
      if (d.dir.includes('n')) top += dy;
      const minW = 2 * m.cw + WL.GAP;
      const minH = 2 * WL.ROW + WL.GAP;
      if (right - left < minW) { if (d.dir.includes('w')) left = right - minW; else right = left + minW; }
      if (bottom - top < minH) { if (d.dir.includes('n')) top = bottom - minH; else bottom = top + minH; }
      left = Math.max(m.pad, left);
      top = Math.max(m.top, top);
      right = Math.min(m.width - m.pad, right);
      d.card._pos = null; // sized by hand: the next place() must write it
      d.card.style.transform = `translate3d(${left}px, ${top}px, 0)`;
      d.card.style.width = `${right - left}px`;
      d.card.style.height = `${bottom - top}px`;
      const x1 = Math.round((left - m.pad) / m.pitchX);
      const x2 = Math.round((right - m.pad + WL.GAP) / m.pitchX);
      const y1 = Math.round((top - m.top) / m.pitchY);
      const y2 = Math.round((bottom - m.top + WL.GAP) / m.pitchY);
      preview = WL.resize(d.base, id, { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }, o);
    }
    const key = `${WL.encode(preview)}|${d.onto || ''}`;
    if (key !== d.key) {
      d.key = key;
      d.preview = preview;
      d.snap = snap;
      place(preview, id);
      ghostTo(d.ghost, d.onto ? d.base.find((i) => i.id === d.onto) : preview.find((i) => i.id === id), snap);
      d.ghost.classList.toggle('stack', Boolean(d.onto));
      window.widgetEditUI?.guides(preview.find((i) => i.id === id), preview, o.obstacle, m);
    }
    // Near the top or bottom edge of the window while dragging: scroll.
    if (d.kind === 'move' && !snap) {
      const step = ev.clientY > window.innerHeight - 48 ? 14 : ev.clientY < 48 && window.scrollY > 0 ? -14 : 0;
      if (step) { window.scrollBy(0, step); d.raf = requestAnimationFrame(tick); }
    }
  }
  // A move held over the middle half of another card of any size (and not already in one stack with
  // it): that card, which a drop stacks it onto; the card adopts the stack's size (newtab-stacks.js, features/widget-stacks.js).
  function stackTarget(d, ev) {
    const stacks = window.newtabStacks;
    if (!stacks || WS.isSystemId(d.id)) return null;
    const r = boxEl().getBoundingClientRect();
    const px = ev.clientX - r.left;
    const py = ev.clientY - r.top;
    for (const it of d.base) {
      if (it.id === d.id || WS.isSystemId(it.id)) continue;
      const b = WL.cellToPx(it, m);
      if (px < b.left + b.width / 4 || px > b.left + (b.width * 3) / 4 || py < b.top + b.height / 4 || py > b.top + (b.height * 3) / 4) continue;
      return stacks.canStack(d.id, it.id) ? it : null;
    }
    return null;
  }
  function cleanup() {
    while (upFns.length) upFns.pop()();
    const d = drag;
    if (d?.raf) cancelAnimationFrame(d.raf);
    d?.ghost?.remove();
    window.widgetEditUI?.clearGuides();
    body.classList.remove('w-dragging');
    d?.card.classList.remove('lifted', 'resizing');
    try { d?.card.releasePointerCapture(d.pointerId); } catch { /* not captured */ }
    drag = null;
    return d;
  }
  function end(cancelled) {
    const d = drag;
    if (!d) return;
    if (!d.moving) { cleanup(); flushDeferred(); return; }
    suppress = true;
    setTimeout(() => { suppress = false; }, 60);
    const next = d.preview || d.base;
    cleanup();
    if (d.onto && !cancelled) {
      // Stacked: the card settles onto the other one's cells until the browser's list (with the stack) arrives.
      const target = d.base.find((i) => i.id === d.onto);
      place(d.base, d.id);
      d.card._pos = null;
      setBox(d.card, WL.cellToPx(target, m));
      window.newtabStacks.join(d.id, d.onto); // records Undo, says so and asks the browser
      deferred = null;
      setTimeout(() => { d.card._pos = null; relayout(); }, 1200); // if the browser said no, the card goes back to its place
      return;
    }
    if (cancelled || WL.encode(next) === WL.encode(d.base)) {
      d.card._pos = null;
      place(d.base);
      if (cancelled) say(txt('newtab.edit.cancelled'));
      flushDeferred();
      return;
    }
    const before = d.base.find((i) => i.id === d.id);
    d.card._pos = null;
    commit(next, d.id, describe(d.card, before, next.find((i) => i.id === d.id)));
    deferred = null;
  }
  function cancelDrag() {
    const d = drag;
    if (!d) return;
    cleanup();
    d.card._pos = null;
    place(d.base);
    say(txt('newtab.edit.cancelled'));
    flushDeferred();
  }
  function flushDeferred() {
    if (!deferred) return;
    const list = deferred;
    deferred = null;
    window.renderWidgets(list);
  }
  // A click that ends a drag is not a click on whatever was under the pointer.
  document.addEventListener('click', (e) => { if (suppress) { e.preventDefault(); e.stopPropagation(); suppress = false; } }, true);

  // ---- edit mode ----
  function setEditing(on) {
    measure();
    if (on === editing || (on && stacked())) return;
    editBase = on ? WE.holdBase(view, items, WS.isSystemId) : null;
    if (on) window.newtabSystem?.freeAll(); // every section becomes a card where it stands
    editing = on;
    relayout(); // the page's extra room below the cards comes and goes with Edit layout
    body.classList.toggle('w-editing', on);
    for (const card of cardsById.values()) card.tabIndex = on ? 0 : -1;
    if (!on) window.newtabSystem?.settle(); // the sections nobody changed go back to the centre column
    window.widgetEditUI?.editingChanged(on);
    announceMode();
    say(txt(on ? 'newtab.edit.entered' : 'newtab.edit.left'));
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (window.widgetSetup?.isOpen?.()) return; // a card's form is open: Escape is for it (newtab-setup.js), not for leaving Edit layout
      if (drag) { e.preventDefault(); e.stopPropagation(); cancelDrag(); } else if (editing && !document.querySelector('.w-picker')) { e.preventDefault(); setEditing(false); }
      return;
    }
    // Ctrl+Z (Cmd+Z): undo the last move, resize, removal or reset.
    if (editing && !drag && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z' && !WE.isTypingTarget(document.activeElement)) {
      e.preventDefault();
      window.widgetEditUI?.undo();
    }
  }, true);
  document.addEventListener('pointerdown', (e) => {
    if (editing && !drag && !e.target.closest?.('.w-card, .w-edit-btn, .w-ui, .ws-back')) setEditing(false);
  });

  // ---- one card's controls and gestures ----
  const DIRS = ['n', 's', 'e', 'w', 'ne', 'nw', 'sw'];
  function attach(card) {
    const head = card.querySelector('.w-head');
    const title = titleOf(card);
    const grip = el('button', 'w-grip');
    grip.type = 'button';
    grip.innerHTML = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 3h.01M7.5 3h.01M4.5 6h.01M7.5 6h.01M4.5 9h.01M7.5 9h.01"/></svg>';
    grip.setAttribute('aria-label', `Move ${title}`);
    grip.title = 'Drag to move';
    head.prepend(grip);
    const corner = el('button', 'w-resize');
    corner.type = 'button';
    corner.innerHTML = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M10 5.5 5.5 10M10 8.5 8.5 10"/></svg>';
    corner.title = 'Drag to resize';
    corner.dataset.dir = 'se';
    card.append(corner);
    for (const dir of DIRS) { const h = el('div', 'w-h'); h.dataset.dir = dir; card.append(h); }
    const sysCard = Boolean(card.dataset.sys);
    const remove = el('button', 'w-remove');
    remove.type = 'button';
    remove.innerHTML = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="m3 3 6 6M9 3 3 9"/></svg>';
    remove.setAttribute('aria-label', sysCard ? `Hide ${title}` : `Remove ${title}`);
    // One press removes it; Undo (the toolbar, the toast that appears, Ctrl+Z) brings it back with its settings.
    remove.addEventListener('click', () => {
      const id = card.dataset.id;
      const name = titleOf(card);
      window.widgetEditUI?.removed({ id, title: name, system: sysCard, at: Date.now() });
      say(txt(sysCard ? 'newtab.edit.hidden' : 'newtab.edit.removed', { title: name }));
      window.widgetAct(id, 'remove');
    });
    const gear = el('button', 'w-gear');
    gear.type = 'button';
    gear.innerHTML = '<svg viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="1.8"/><path d="M6 1v1.4M6 9.6V11M1 6h1.4M9.6 6H11M2.5 2.5l1 1M8.5 8.5l1 1M9.5 2.5l-1 1M3.5 8.5l-1 1"/></svg>';
    gear.setAttribute('aria-label', `Settings for ${title}`);
    gear.title = 'Settings';
    gear.addEventListener('click', () => {
      if (card.dataset.id === 'wsyshead') { window.widgetSetup?.openLook(); return; } // the clock and greeting: its own small panel
      const w = window.widgetSetupTarget?.(card.dataset.id); // kinds the page edits itself (renderer/newtab-setup.js)
      if (w) window.widgetSetup.open(w); else window.widgetAct(card.dataset.id, 'configure');
    });
    const presets = el('div', 'w-presets');
    presets.setAttribute('role', 'group');
    presets.setAttribute('aria-label', `Size of ${title}`);
    for (const name of Object.keys(WL.PRESETS)) {
      const b = el('button', null, name[0].toUpperCase() + name.slice(1));
      b.type = 'button';
      b.addEventListener('click', () => keyOp(card, (list, it) => WL.resize(list, it.id, { x: it.x, y: it.y, ...WL.PRESETS[name] }, o)));
      presets.append(b);
    }
    if (card.dataset.keep !== '1') card.append(remove); // the search box can't be removed
    if (!sysCard || card.dataset.id === 'wsyshead') card.append(gear); // the other sections' settings are their toggle in Settings, reached from Edit layout's picker
    card.append(presets);
    card.tabIndex = editing ? 0 : -1;

    card.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const t = e.target;
      if (t.closest('.w-h, .w-resize')) { e.preventDefault(); begin('resize', card, e, t.closest('[data-dir]').dataset.dir); return; }
      if (t.closest('.w-remove, .w-gear, .w-presets, .w-stack-edit')) return;
      if (editing) { e.preventDefault(); begin('move', card, e); return; }
      if (t.closest('.w-head') && !(t.closest('a, button') && !t.closest('.w-grip'))) { begin('move', card, e); return; }
      if (t.closest('a, button, input, iframe, select, textarea')) return;
      longPress(card, e);
    });
    card.addEventListener('keydown', (e) => cardKey(e, card));
    corner.addEventListener('keydown', (e) => {
      const dx = { ArrowLeft: -1, ArrowRight: 1 }[e.key] || 0;
      const dy = { ArrowUp: -1, ArrowDown: 1 }[e.key] || 0;
      if (!dx && !dy) return;
      e.preventDefault();
      e.stopPropagation();
      keyOp(card, (list, it) => WL.resize(list, it.id, { x: it.x, y: it.y, w: it.w + dx, h: it.h + dy }, o));
    });
  }
  // Hold ~400 ms on a card: edit mode, and the same touch can start dragging at once.
  function longPress(card, e) {
    if (stacked() || drag) return;
    const start = { x: e.clientX, y: e.clientY, id: e.pointerId };
    card.classList.add('pressing');
    let timer = 0;
    const stop = () => {
      clearTimeout(timer);
      card.classList.remove('pressing');
      removeEventListener('pointermove', mv);
      removeEventListener('pointerup', stop);
      removeEventListener('pointercancel', stop);
    };
    const mv = (ev) => { if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 6) stop(); };
    addEventListener('pointermove', mv);
    addEventListener('pointerup', stop);
    addEventListener('pointercancel', stop);
    timer = setTimeout(() => {
      stop();
      setEditing(true);
      suppress = true;
      setTimeout(() => { suppress = false; }, 700);
      begin('move', card, { pointerId: start.id, clientX: start.x, clientY: start.y });
    }, 400);
  }
  function cardKey(e, card) {
    const grip = e.target.classList?.contains('w-grip');
    if (e.target !== card && !grip) return;
    if (e.key === 'Delete' && editing && e.target === card) { e.preventDefault(); card.querySelector('.w-remove')?.click(); return; }
    const dx = { ArrowLeft: -1, ArrowRight: 1 }[e.key] || 0;
    const dy = { ArrowUp: -1, ArrowDown: 1 }[e.key] || 0;
    if (!dx && !dy) return;
    if (!editing && !grip) return;
    e.preventDefault();
    if (e.ctrlKey && e.altKey) {
      keyOp(card, (list, it) => {
        const snap = WL.keySnap(e.key, it.snap);
        return snap ? WL.snapMove(list, it.id, { snap, frac: snap === 'bl' || snap === 'br' ? 1 : 0 }, o) : list;
      });
    } else if (e.shiftKey) {
      keyOp(card, (list, it) => WL.resize(list, it.id, { x: it.x, y: it.y, w: it.w + dx, h: it.h + dy }, o));
    } else {
      keyOp(card, (list, it) => WL.move(list, it.id, { x: it.x + dx, y: it.y + dy }, o));
    }
  }

  // A stack's switch, in place (newtab-stacks.js): `to` ({ id, type, title }) is shown, at the cells `fromId` had, and
  // `card` is its card. The grid's records follow; nothing is drawn again but the layout hooks (the hidden members'
  // places), which write nothing that has not changed.
  function swapShown(fromId, to, card) {
    const i = items.findIndex((it) => it.id === fromId);
    if (i < 0 || !card || !to?.id) return false;
    items[i] = { ...items[i], id: to.id, type: to.type || items[i].type, title: to.title ?? items[i].title };
    if (cardsById) { cardsById.delete(fromId); cardsById.set(to.id, card); }
    layoutNow();
    return true;
  }

  window.widgetGrid = { attach, sync, swapShown, setEditing, isEditing: () => editing, snapshot, undoLayout, onLayout: (fn) => layoutHooks.push(fn), geometry: () => ({ m, o, view, stacked: stacked() }), metrics: () => WL.metrics(document.documentElement.clientWidth, gridBottom(centreBottom())),
    // Does the centre column, at the size it has right now (a clock or search-bar resize being previewed), leave every
    // card where it is? False when it would run into one: the resize stops short instead of pushing cards around.
    // (Measured into copies: the grid's own state is left as it was, so a size that was tried and put back can't leave a
    // phantom, bigger centre column behind for the next card move.) A banner snapped to the top pushes the centre
    // column down, so the check uses the column where it is actually drawn.
    // The cards that block: those the column, at this size, lays out anywhere other than the smallest column does
    // (WL.movedBy, packed or not as the page is). Docked cards fill the room beside the column by design and never
    // block; a card the smallest column already pushes doesn't either, but one it knocks further does.
    centreFits: () => {
      if (!items.length || stacked()) return true;
      const keep = { m, o };
      measure(true);
      const now = o;
      ({ m, o } = keep);
      const floor = floorOb === undefined ? null : floorOb;
      lastBlockers = now.obstacle ? WL.movedBy(heldItems(), now, now.obstacle, floor) : [];
      return lastBlockers.length === 0;
    },
    // The column at its smallest (newtab-system paints it, then calls this): what "moved" is measured against.
    floor: () => { if (!items.length || stacked()) { floorOb = null; return; } const keep = { m, o }; measure(true); floorOb = o.obstacle || null; ({ m, o } = keep); },
    // Outline, for a moment, the cards that stopped the last clock or search-bar resize.
    flashBlockers: () => {
      for (const id of lastBlockers) {
        const card = cardsById.get(id);
        if (!card) continue;
        card.classList.add('w-blocking');
        clearTimeout(blockTimers.get(id)); // held at the limit: one steady outline, not a flicker
        blockTimers.set(id, setTimeout(() => { card.classList.remove('w-blocking'); blockTimers.delete(id); }, 1100));
      }
    },
    blockers: () => [...lastBlockers],
    signature: () => `${WL.encode(items)}|${o?.packed ? 1 : 0}|${stacked() ? 1 : 0}`, // what a fit depends on, from the cards
    relayout: () => relayout(), items: () => view.map((i) => ({ ...i })), busy: () => Boolean(drag), defer: (list) => { deferred = list; }, state: () => ({ dragging: Boolean(drag), deferred: Boolean(deferred), optimisticAge: optimistic ? Date.now() - optimistic.at : null, editing, items: items.length }) };
})();
