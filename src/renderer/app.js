// ($ and the chat itself live in chat-core.js, loaded before this file.)
/* global snapshotArrival, freezeKeepAlive */ // renderer/snapshot-arrival.js and freeze-keepalive.js, loaded before this file

// ---------- layout: tell main where tab content goes ----------

const viewport = $('viewport');
let lastBounds = '';
// While the sidebar springs, the page view holds its final size: resizing a native page every
// frame makes the site reflow its whole layout each frame, which is what made pages stutter.
let heldRect = null;
// A sidebar that opens or closes without a slide (the new-tab page, reduced motion) tells main its new page size in a set order, so the
// native page view and the sidebar are never both missing from, or both drawn over, the same strip: see applyStill(). Until then the
// size is not reported.
let boundsHeld = false;
function currentBounds() {
  const r = heldRect || viewport.getBoundingClientRect();
  const inset = 0; // (the page meets the sidebar, the toolbar and the window edge, and is the same size before, during and after a run: an inset that came and went with a run resized and reflowed the page at its start and end, and a constant one left a gap at the sidebar. The AI's frame, behind the page, is covered; the tab mark and the toolbar pill show the run)
  const bounds = { x: r.left + inset, y: r.top + inset, width: r.width - inset * 2, height: r.height - inset * 2 };
  // The page area's width with the sidebar closed: the new-tab page keeps laying itself out at this
  // width while the sidebar covers its right side (main.js layout(), features/sidebar-overlay.js).
  bounds.fullWidth = Math.max(bounds.width, Math.round(document.querySelector('.body').getBoundingClientRect().right - r.left - inset * 2));
  return bounds;
}
function sendBounds(bounds) {
  const key = `${Math.round(bounds.x)},${Math.round(bounds.y)},${Math.round(bounds.width)},${Math.round(bounds.height)},${Math.round(bounds.fullWidth)}`;
  if (key === lastBounds) return; // called every frame during animations; only send changes
  lastBounds = key;
  window.browser.setContentBounds(bounds);
}
// A page snapshot is on screen but main has not hidden the live view yet (freezePage): the view keeps its size until it has, or it would
// reflow in plain sight for the two frames the image needs to paint. See freezePage, which opens and closes this gate.
let boundsGate = null;
function reportBounds() {
  if (boundsGate) { boundsGate.then(reportBounds); return; }
  if (!boundsHeld) sendBounds(currentBounds());
}
// sendBounds, resolved once main has resized the page view (never rejects; resolves at once when the size is the one main has).
function sendBoundsAck(bounds) {
  const key = `${Math.round(bounds.x)},${Math.round(bounds.y)},${Math.round(bounds.width)},${Math.round(bounds.height)},${Math.round(bounds.fullWidth)}`;
  if (key === lastBounds) return Promise.resolve();
  lastBounds = key;
  if (!window.browser.setContentBoundsAck) { window.browser.setContentBounds(bounds); return Promise.resolve(); } // (an older main)
  return Promise.resolve(window.browser.setContentBoundsAck(bounds)).catch(() => {});
}
new ResizeObserver(reportBounds).observe(viewport);
window.addEventListener('resize', reportBounds);

// ---------- motion ----------

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
// The system setting, or Settings → Accessibility → Reduce motion (the pref-reduce-motion class):
// the springs and FLIP animations run in JS, so the CSS rule alone didn't stop them.
const motionReduced = () => reduceMotion.matches || document.documentElement.classList.contains('pref-reduce-motion');
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const SPRING_SMOOTH = cssVar('--spring-smooth') || 'cubic-bezier(0.16, 1, 0.3, 1)';
const SPRING_SNAPPY = cssVar('--spring-snappy') || 'cubic-bezier(0.16, 1, 0.3, 1)';

// A damped spring (Apple's response/damping model) stepped per frame. It starts from the current
// value and velocity, so a new target mid-flight redirects the motion instead of restarting it.
function springTo(from, to, { response = 0.34, damping = 1, velocity = 0, onUpdate, onDone }) {
  const w0 = (2 * Math.PI) / response;
  const STEP = 1 / 480; // integrate in small fixed steps: stable however late a frame arrives
  let x = from, v = velocity, last = null, raf = 0;
  const tick = (now) => {
    if (last === null) last = now; // time starts at the first frame, not when the spring was made
    let dt = Math.min(1 / 50, (now - last) / 1000); // a late frame slows the motion, never jumps it
    last = now;
    while (dt > 0) {
      const h = Math.min(STEP, dt);
      v += (-w0 * w0 * (x - to) - 2 * damping * w0 * v) * h;
      x += v * h;
      dt -= h;
    }
    if (Math.abs(x - to) < 0.0015 && Math.abs(v) < 0.02) {
      x = to;
      onUpdate(to);
      onDone?.();
      return;
    }
    onUpdate(x);
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return { stop: () => cancelAnimationFrame(raf), get velocity() { return v; } };
}

// ---------- tabs & navigation ----------

const address = $('address');
let addressDirty = false;
// Per-tab address-bar drafts (omnibox-draft.js): what was typed and not submitted stays with its tab, in memory only.
const addressDrafts = window.omniboxDraft.createDraftStore();
let draftShowing = false; // the field shows a restored draft without focus: tab updates must not rewrite it
let focusOnLeave = false; // a press on the tab strip left the address bar while it had focus (it blurs before the tab switches)
let focusOnLeaveTimer = 0;
let currentUrl = '';
let currentError = false;
let currentSecurity = null; // 'broken' (past a certificate warning) | 'mixed' (http content loaded) | null
let currentLumenPage = false; // Reader mode / View Source: Lumen's own page for a web address
let aiOffTabCtx = { page: false, kept: false }; // [ai off-tab] the tab in front: a web page the AI could act on, and whether it is kept off
let lastActiveId = null;

const GLOBE = '<path d="M8 1.75a6.25 6.25 0 1 0 0 12.5 6.25 6.25 0 0 0 0-12.5ZM1.75 8h12.5M8 1.75c1.7 1.8 2.5 3.9 2.5 6.25S9.7 12.45 8 14.25C6.3 12.45 5.5 10.35 5.5 8S6.3 3.55 8 1.75Z"/>';
const LOCK = '<svg viewBox="0 0 12 12"><rect x="2.5" y="5.25" width="7" height="5" rx="1"/><path d="M4 5.25V4a2 2 0 0 1 4 0v1.25"/></svg>';
const INFO = '<svg viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.75"/><path d="M6 5.4v2.9M6 3.7v.01"/></svg>'; // a page on this computer (http://localhost): neither lock nor warning
const WARN = '<svg viewBox="0 0 12 12"><path d="M6 1.5 11 10.5H1Z"/><path d="M6 5v2.25M6 8.75v.01"/></svg>';

// Lumen's own pages: a gear for Settings, a clock for History.
const PAGE_ICONS = {
  settings: '<circle cx="8" cy="8" r="2.1"/><path d="M8 1.75v1.6M8 12.65v1.6M1.75 8h1.6M12.65 8h1.6M3.58 3.58l1.13 1.13M11.29 11.29l1.13 1.13M3.58 12.42l1.13-1.13M11.29 4.71l1.13-1.13"/><circle cx="8" cy="8" r="4.4"/>',
  history: '<circle cx="8" cy="8" r="6.25"/><path d="M8 4.5V8l2.25 1.5"/>',
  reader: '<path d="M2.5 3.5h4.25A1.25 1.25 0 0 1 8 4.75v8a1.25 1.25 0 0 0-1.25-1.25H2.5Zm11 0H9.25A1.25 1.25 0 0 0 8 4.75v8a1.25 1.25 0 0 1 1.25-1.25h4.25Z"/>',
  source: '<path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5"/>',
  bookmarks: '<path d="M4.25 2.25h7.5v11.5L8 11l-3.75 2.75z"/>',
  downloads: '<path d="M8 2.25v8M4.75 7.25 8 10.5l3.25-3.25M3 13.25h10"/>',
  tasks: '<rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="9" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="2.5" y="9" width="4.5" height="4.5" rx="1"/><rect x="9" y="9" width="4.5" height="4.5" rx="1"/>', // lumen://tasks
  readinglist: '<path d="M2.5 3.5h4.25A1.25 1.25 0 0 1 8 4.75v8a1.25 1.25 0 0 0-1.25-1.25H2.5ZM8 4.75A1.25 1.25 0 0 1 9.25 3.5h4.25v8H9.25A1.25 1.25 0 0 0 8 12.75"/>',
  chat: '<path d="M3.25 3.25h9.5a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1H8L5 13.25v-2.5H3.25a1 1 0 0 1-1-1v-5.5a1 1 0 0 1 1-1Z"/>',
  // A tab that shows a file with no icon of its own (tab.fileKind: features/file-tabs.js iconKind): a page with a folded corner, marked by what the file is.
  'file-file': '<path d="M4 1.75h5.25L12.5 5v9.25H4Z"/><path d="M9.25 1.75V5h3.25"/>',
  'file-pdf': '<path d="M4 1.75h5.25L12.5 5v9.25H4Z"/><path d="M9.25 1.75V5h3.25M6 11.75h4M6 9.5h4"/>',
  'file-slides': '<rect x="2.25" y="3.25" width="11.5" height="7.5" rx="1"/><path d="M8 10.75v2.5M5.5 13.25h5"/>',
  'file-mail': '<rect x="2.25" y="3.5" width="11.5" height="9" rx="1.25"/><path d="m2.75 4.75 5.25 4 5.25-4"/>',
  'file-image': '<rect x="2.25" y="3" width="11.5" height="10" rx="1.25"/><circle cx="5.9" cy="6.3" r="1"/><path d="m2.5 12 3.6-3.4 2.4 2.2 1.7-1.5 3.3 2.7"/>',
  'file-sheet': '<rect x="2.25" y="2.75" width="11.5" height="10.5" rx="1"/><path d="M2.25 6.25h11.5M2.25 9.75h11.5M6.25 2.75v10.5"/>',
  'file-code': '<path d="M4 1.75h5.25L12.5 5v9.25H4Z"/><path d="m6.6 8.2-1.4 1.6 1.4 1.6M9.4 8.2l1.4 1.6-1.4 1.6"/>',
};
const fileIcon = (tab) => (tab.fileKind ? `file-${tab.fileKind}` : null);

function globeIcon(page = null) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', `tab-favicon globe${PAGE_ICONS[page] ? ' page-icon' : ''}`);
  svg.innerHTML = PAGE_ICONS[page] || GLOBE;
  return svg;
}

// A page with no icon of its own: a monogram (the first letter of its site on a color taken from the site), so a row of
// tabs without favicons doesn't read as a row of identical globes. Not for Lumen's own pages (they have their own icons).
function siteHostOf(url) {
  try {
    const u = new URL(String(url || ''));
    const host = u.hostname.replace(/^www\./i, '');
    // An address of numbers (127.0.0.1, [::1]) has no site name to take a letter from: "1" on a green tile reads as a glitch, so it keeps the globe.
    return /^https?:$/.test(u.protocol) && !/^[\d.]+$/.test(host) && !host.startsWith('[') ? host : '';
  } catch { return ''; }
}
function monogramIcon(host) {
  const span = document.createElement('span');
  span.className = 'tab-favicon monogram';
  span.setAttribute('aria-hidden', 'true');
  span.textContent = (host.match(/[\p{L}\p{N}]/u)?.[0] || '?').toUpperCase();
  let hash = 0;
  for (const c of host.split('.').slice(-2).join('.')) hash = (hash * 31 + c.charCodeAt(0)) >>> 0; // subdomains share their site's color
  span.style.setProperty('--mono-hue', String(hash % 360));
  return span;
}

// Unfocused address bar shows a trimmed URL; the full URL returns on focus.
function prettyUrl(url) {
  return url.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');
}

// innerHTML is only touched when the markup differs: tab updates call this on every state push, and a
// rewrite throws away and rebuilds the same icon nodes.
function setMarkup(el, html) {
  if (el.dataset.markup === html) return;
  el.dataset.markup = html;
  el.innerHTML = html;
}

// The indicator collapses to icon-only at narrow or zoomed widths, so it needs a name beyond its tooltip.
// It is a button: it opens the site's page info (connection, permissions, cookies: features/page-info.js).
function setSecurityName(el, name) {
  el.title = t('pageInfo.tooltip', { state: name });
  el.setAttribute('aria-label', name);
  el.setAttribute('role', 'button');
  el.setAttribute('aria-haspopup', 'menu');
  el.tabIndex = 0;
}

function showAddress(keepText = false) { // keepText: refresh the lock only, the field holds a draft
  const security = $('security');
  if (!keepText) {
    if (document.activeElement === address) return;
    address.value = /^https?:/.test(currentUrl) ? prettyUrl(currentUrl) : currentUrl;
  }
  if (currentError || currentLumenPage) {
    security.hidden = true; // an error page (or Lumen's own reader/source page) has no connection to vouch for
  } else if (currentUrl.startsWith('https:') && currentSecurity === 'broken') {
    security.className = 'security danger';
    setMarkup(security, WARN + '<span>' + t('security.notSecureLabel').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]) + '</span>');
    setSecurityName(security, t('security.broken'));
    security.hidden = false;
  } else if (currentUrl.startsWith('https:') && currentSecurity === 'mixed') {
    security.className = 'security insecure';
    setMarkup(security, WARN);
    setSecurityName(security, t('security.mixed'));
    security.hidden = false;
  } else if (currentUrl.startsWith('https:')) {
    security.className = 'security';
    setMarkup(security, LOCK);
    setSecurityName(security, t('security.secure'));
    security.hidden = false;
  } else if (currentUrl.startsWith('http:') && window.chromeHelpers.isLoopbackUrl(currentUrl)) {
    security.className = 'security';
    setMarkup(security, INFO);
    setSecurityName(security, t('security.local'));
    security.hidden = false;
  } else if (currentUrl.startsWith('http:')) {
    security.className = 'security insecure';
    security.dataset.markup = ''; // built by hand below: not what setMarkup last wrote
    security.innerHTML = WARN;
    security.append(Object.assign(document.createElement('span'), { textContent: t('security.notSecure') }));
    setSecurityName(security, t('security.notEncrypted'));
    security.hidden = false;
  } else {
    security.hidden = true;
  }
}

// ---------- tab reordering (pointer drag) ----------

let drag = null; // { el, id, startX, dx, moved, rects, from, to }
let pendingState = null; // tab updates that arrive mid-drag are applied on release
let suppressClick = false;
// A multi-selection (Shift+click, Ctrl/Cmd+click, as in Chrome): the tab ids in it, the active tab
// among them. Empty means only the active tab is selected. See "multi-select" below.
let selectedTabs = new Set();

// A strip still sliding (a tab just closed, opened or dropped): finish that first, so what is measured is where
// the tabs actually are, and the drag's own transform isn't overridden by an animation.
// [side tabs] Tab layout: Side: the list (#tabs) sits in a column on the left (renderer/side-tabs.js). Its drag is vertical and is worked out there.
const sideTabsOn = () => document.body.classList.contains('side-layout');
const settleStripNow = () => { for (const a of $('tabs').getAnimations({ subtree: true })) { try { a.finish(); } catch { /* infinite: leave it */ } } };
function startTabDrag(e, el, id) {
  if (e.button !== 0 || e.target.closest('.tab-close, .tab-audio')) return;
  settleStripNow();
  const tabs = [...$('tabs').querySelectorAll('.tab')];
  drag = { el, id, side: sideTabsOn(), startX: e.clientX, startY: e.clientY, into: e.clientX - el.getBoundingClientRect().left, dx: 0, moved: false, ids: tabs.map((t) => Number(t.dataset.id)), rects: tabs.map((t) => t.getBoundingClientRect()), from: tabs.indexOf(el) };
  drag.to = drag.from;
  el.setPointerCapture(e.pointerId);
  // Losing the pointer (another app or the system took it) cancels the drag: nothing moves on a guess.
  el.addEventListener('lostpointercapture', () => { if (drag?.el === el) endTabDrag({ type: 'lostcapture' }); }, { once: true });
  // Once the tab has left for a window of its own this page may lose the pointer, so the release and
  // Escape are also watched on the window (main.js has its own fallbacks: see "dragging a tab out").
  window.addEventListener('pointerup', endTabDrag, true);
  window.addEventListener('pointercancel', endTabDrag, true);
  window.addEventListener('keydown', dragKey, true);
  window.addEventListener('blur', dragBlur);
}
// A group label pressed: dragged along the strip it moves the whole group there (the group's tabs gather
// under it and a slot shows where it will land); pulled out of the strip, it takes the group to another
// window or a new one.
function startGroupDrag(e, label, groupId) {
  if (e.button !== 0 || !window.browser.dragTabStart || renamingGroup !== null) return;
  settleStripNow();
  const members = (lastTabState?.tabs || []).filter((t) => t.groupId === groupId).map((t) => t.id);
  if (!members.length) return;
  const lead = members.includes(lastTabState.activeId) ? lastTabState.activeId : members[0];
  const first = $('tabs').querySelector('.tab, .group-label');
  drag = { el: label, id: lead, startX: e.clientX, startY: e.clientY, into: e.clientX - label.getBoundingClientRect().left, labelInset: parseFloat(getComputedStyle(label).marginLeft) || 0, dx: 0, moved: false, ids: [], rects: [first.getBoundingClientRect()], from: 0, to: 0, groupId, members, labelRect: label.getBoundingClientRect() };
  drag.side = sideTabsOn();
  label.setPointerCapture(e.pointerId);
  label.addEventListener('lostpointercapture', () => { if (drag?.el === label) endTabDrag({ type: 'lostcapture' }); }, { once: true });
  window.addEventListener('pointerup', endTabDrag, true);
  window.addEventListener('pointercancel', endTabDrag, true);
  window.addEventListener('keydown', dragKey, true);
  window.addEventListener('blur', dragBlur);
}
function moveGroupDrag(e) {
  const dx = e.clientX - drag.startX, dy = e.clientY - drag.startY;
  if (!drag.moved && Math.abs(dx) < 5 && Math.abs(dy) < 5) return;
  if (!drag.moved) { drag.moved = true; hideHoverCard(); drag.el.classList.add('dragging'); $('tabs').classList.add('reordering'); }
  const lift = Math.sign(dy) * Math.min(12, Math.abs(dy) * 0.3);
  // Horizontal intent while the pointer is still inside the strip starts a reorder, even when it
  // drifted down first. (Requiring the vertical move to stay under 14px dropped the gesture: a
  // release inside the strip then did nothing, and continuing out tore the group off.) Tear-off
  // still wins once the pointer is actually outside the strip.
  // The group is every tab of the window: the label drags the window itself right away, like an only tab.
  const whole = drag.members.length >= (lastTabState?.tabs.length || 0);
  if (!drag.along && !whole && Math.abs(dx) > 12 && !draggedOut(e)) {
    // Along the strip: the label and its tabs fold away and the slot shows the group where it would land
    // (the same picture as any tab dragged over a strip).
    drag.along = true;
    drag.el.style.transform = '';
    // The slot takes the group's own place and size in the same frame the label and tabs fold away, so
    // nothing around it moves until the pointer does.
    const strip = $('tabs');
    const parts = [drag.el, ...drag.members.map((x) => strip.querySelector(`.tab[data-id="${x}"]`)).filter(Boolean)];
    drag.slotWidth = parts.reduce((w, el) => w + el.getBoundingClientRect().width, 0) + 4 * (parts.length - 1); // its real width: nothing beside it moves
    const order = (lastTabState?.tabs || []).filter((t) => !t.pinned);
    const lastMember = order.map((t) => t.id).lastIndexOf(drag.members[drag.members.length - 1]);
    drag.slotBefore = order.slice(lastMember + 1).find((t) => !drag.members.includes(t.id))?.id ?? null;
    drag.slotShown = true;
    drag.alongHome = drag.slotBefore;
    const group = (lastTabState?.groups || []).find((g) => g.id === drag.groupId);
    const lr = drag.el.getBoundingClientRect();
    showDropSlot({ beforeId: drag.slotBefore, width: drag.slotWidth, instant: true, ghost: false, tab: { title: group?.name || '', count: drag.members.length, group: group ? { name: group.name, color: group.color } : null } });
    gatherTabs(drag.members, null, null, false);
    // The label (with its count) follows the pointer, as a tab does; its tabs are folded into it.
    drag.el.style.left = `${lr.left}px`;
    drag.el.style.top = `${lr.top}px`;
    drag.el.style.width = `${lr.width}px`;
    drag.el.classList.add('floating');
    drag.labelLeft = lr.left;
  }
  if (drag.along) {
    const sr = $('tabs').getBoundingClientRect();
    drag.el.style.transform = `translate(${Math.max(sr.left - drag.labelLeft, Math.min(sr.right - drag.labelLeft - drag.el.offsetWidth, dx))}px, ${lift}px)`;
  }
  if (!drag.along) drag.el.style.transform = `translate(${Math.sign(dx) * Math.min(12, Math.abs(dx) * 0.3)}px, ${lift}px)`;
  drag.el.classList.toggle('tearing', !drag.along && Math.abs(dy) > 14);
  if (!drag.prepped && window.browser.dragTabPrep && nearEdge(e)) { drag.prepped = true; window.browser.dragTabPrep(drag.id); }
  if (!draggedOut(e) && !whole) {
    if (drag.along) {
      drag.lastX = e.clientX;
      groupRetarget(e.clientX);
      // Held near an edge of an overflowing strip, it scrolls on (and the slot follows), as a single tab does.
      const bar = $('tabs');
      const br = bar.getBoundingClientRect();
      drag.edge = bar.scrollWidth > bar.clientWidth + 1 ? (e.clientX < br.left + 28 ? -1 : e.clientX > br.right - 28 ? 1 : 0) : 0;
      if (drag.edge && !drag.edgeTimer) {
        const d = drag;
        const tick = () => { if (drag !== d || !d.edge || d.handed) { d.edgeTimer = 0; return; } bar.scrollLeft += 9 * d.edge; groupRetarget(d.lastX); d.edgeTimer = requestAnimationFrame(tick); };
        d.edgeTimer = requestAnimationFrame(tick);
      }
    }
    return;
  }
  drag.edge = 0;
  if (drag.edgeTimer) { cancelAnimationFrame(drag.edgeTimer); drag.edgeTimer = 0; }
  if (dropSlot) { closeSlot(dropSlot.el); dropSlot = null; } // on its way out of the strip: no slot here
  drag.handed = true;
  drag.group = drag.members;
  drag.single = (lastTabState?.tabs.length || 0) - drag.members.length < 1; // the whole window: it is what moves
  drag.el.style.transform = '';
  drag.el.classList.remove('tearing');
  if (drag.single) {
    $('tabs').querySelectorAll('.gathered').forEach((t) => t.classList.remove('gathered'));
    drag.el.classList.remove('dragging');
    $('tabs').classList.remove('reordering');
  } else {
    drag.el.classList.add('handed');
    for (const t of $('tabs').querySelectorAll('.tab')) if (drag.members.includes(Number(t.dataset.id))) t.classList.add('handed');
  }
  trackIndicator(320);
  // The label will be the first thing in the new strip. Its viewport left includes the strip's
  // scroll, which would open the window that far from the cursor; layout uses the unscrolled origin.
  const layout = tearOffLayout(drag.el, drag.members, { label: true });
  window.browser.dragTabStart(drag.id, { x: e.clientX, y: e.clientY, stripX: layout.origin + layout.labelInset + layout.into, pressY: drag.startY, ids: drag.members, group: drag.groupId, layout });
}
// A group dragged along its strip: the slot goes where it would land for pointer x.
function groupRetarget(x) {
  if (!drag?.along) return;
  const beforeId = groupDropBefore(x, drag.members);
  if (drag.slotShown && drag.slotBefore === beforeId) return;
  drag.slotShown = true;
  drag.slotBefore = beforeId;
  const group = (lastTabState?.groups || []).find((g) => g.id === drag.groupId);
  showDropSlot({ beforeId, width: drag.slotWidth, ghost: false, tab: { title: group?.name || '', count: drag.members.length, group: group ? { name: group.name, color: group.color } : null } });
}
// Where a group dragged along the strip would land: before the first other tab whose middle is right of
// the cursor, never inside another group (it goes after that group instead). null: at the end.
function groupDropBefore(x, members) {
  const order = (lastTabState?.tabs || []).filter((t) => !members.includes(t.id) && !t.pinned);
  const hit = stripTargets(members, false).find((t) => x < t.mid);
  let i = hit ? order.findIndex((t) => t.id === hit.id) : -1;
  if (i === -1) return null;
  while (i > 0 && i < order.length && order[i].groupId && order[i - 1].groupId === order[i].groupId) i++;
  return i < order.length ? order[i].id : null;
}
// Tabs travelling with the dragged one (a multi-selection, a group's tabs) fold into it: they give up
// their room, and the tabs beside them slide over (FLIP), leaving the dragged tab with a count.
function gatherTabs(ids, keep, extra = null, flip = true) {
  const strip = $('tabs');
  const all = [...strip.querySelectorAll('.tab, .group-label')];
  const before = new Map(all.map((el) => [el, el.getBoundingClientRect().left]));
  for (const t of strip.querySelectorAll('.tab')) if (t !== keep && ids.includes(Number(t.dataset.id))) t.classList.add('gathered');
  extra?.classList.add('gathered');
  if (flip && !motionReduced()) {
    for (const el of all) {
      if (el.classList.contains('gathered') || el === keep || el === drag?.el) continue;
      const d = before.get(el) - el.getBoundingClientRect().left;
      if (Math.abs(d) > 0.5) el.animate([{ translate: `${d}px 0` }, { translate: '0 0' }], { duration: 300, easing: SPRING_SMOOTH });
    }
  }
  trackIndicator(320);
}
// This window lost the focus mid-drag (Alt+Tab, the Windows key, another app popping up): the drag is
// cancelled, as Escape would, rather than left following a pointer that has gone elsewhere.
function dragBlur() {
  if (drag && !drag.single) endTabDrag({ type: 'lostcapture' });
}
function dragKey(e) {
  if (e.key === 'Escape' && drag) { e.preventDefault(); e.stopPropagation(); endTabDrag(e); }
}
// Where every tab and label is on screen now (transforms included), for settleFrom.
function measureStrip() {
  return new Map([...$('tabs').querySelectorAll('.tab, .group-label')].map((el) => [el, el.getBoundingClientRect()]));
}
// After the strip's DOM has been put in its new order: everything glides from where it was on screen to
// where it now sits (FLIP), so a drop settles into place instead of blinking or snapping back first.
// Tabs that had no width before (folded or held) grow in where they land.
function settleFrom(before) {
  if (motionReduced()) { placeIndicator(false); return; }
  for (const el of $('tabs').querySelectorAll('.tab, .group-label')) {
    const a = before.get(el);
    const b = el.getBoundingClientRect();
    if (!a || a.width < 1) { if (!el.classList.contains('arriving')) el.animate([{ opacity: 0, transform: 'scale(0.94)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: SPRING_SNAPPY }); continue; }
    const dx = a.left - b.left, dy = a.top - b.top;
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 340, easing: SPRING_SMOOTH });
  }
  trackIndicator(360);
}
// A move this strip has already drawn, waiting for main to confirm it ('tab:dragdone'): updates wait
// meanwhile (the newest is kept), so a stale one can't put the tabs back where they were for a moment.
let awaitingMove = null;
function expectMove() {
  clearTimeout(awaitingMove);
  awaitingMove = setTimeout(moveConfirmed, 800);
}
function moveConfirmed() {
  if (!awaitingMove) return;
  clearTimeout(awaitingMove);
  awaitingMove = null;
  if (pendingState && !drag) { const state = pendingState; pendingState = null; renderTabsNow(state); }
}
let heldTab = null; // { id, ids, timer }: dropped tabs kept hidden in this strip until main has placed them
function holdDroppedTab(id, ids = [id]) {
  // A second drop while the first is still being placed: both stay hidden (the first mustn't flash back).
  if (heldTab) { clearTimeout(heldTab.timer); ids = [...new Set([...heldTab.ids, ...ids])]; }
  heldTab = { id, ids, timer: setTimeout(releaseHeldTab, 5000) };
  for (const x of ids) $('tabs').querySelector(`.tab[data-id="${x}"]`)?.classList.add('held');
}
function releaseHeldTab(quiet = false) {
  if (!heldTab) return;
  clearTimeout(heldTab.timer);
  heldTab = null;
  const shown = [...$('tabs').querySelectorAll('.held')];
  const landing = !quiet && landingSlot && shown.some((t) => t.classList.contains('tab')); // else they left for another window: the slot closes on its own
  const before = landing ? measureStrip() : null;
  shown.forEach((t) => t.classList.remove('held'));
  if (!landing) return;
  // Dropped back into this strip: the tabs take the slot that stayed open for them (renderTabs keeps it in
  // place until now). The slot is about as wide as what lands; any difference (a group's label, tabs of other
  // widths) is taken up by the neighbours gliding (FLIP) while the tabs grow in, rather than jumping.
  clearTimeout(landingSlot.timer);
  landingSlot.el.remove();
  landingSlot = null;
  settleFrom(before);
  const live = $('tab-live');
  const tabsShown = shown.filter((el) => el.classList.contains('tab'));
  if (live) live.textContent = tabsShown.length > 1 ? t('tabs.movedMany', { n: tabsShown.length }) : t('tabs.moved', { title: (lastTabState?.tabs || []).find((x) => String(x.id) === tabsShown[0]?.dataset.id)?.title || '' });
}
window.browser.onTabDragDone?.(() => { moveConfirmed(); releaseHeldTab(); });
window.browser.onTabDragAbort?.(() => { if (drag) endTabDrag({ type: 'lostcapture' }); });
// Tabs moved here from another window's tab menu: announced, and a multi-selection stays selected.
let selectAfterRender = null;
window.browser.onTabMovedHere?.((info) => {
  const ids = Array.isArray(info?.ids) ? info.ids.filter(Number.isInteger) : [];
  const live = $('tab-live');
  if (live && ids.length && !info.quiet) live.textContent = ids.length > 1 ? t('tabs.movedHereMany', { n: ids.length }) : t('tabs.movedHere', { title: String(info.title || '') });
  if (ids.length > 1) {
    if (ids.every((x) => (lastTabState?.tabs || []).some((t) => t.id === x))) setSelection(ids); // the tabs arrived first: select now
    else selectAfterRender = ids;
  }
});
// This window was just made for dragged tabs: say so to screen readers.
window.browser.onTabArrived?.((info) => {
  const live = $('tab-live');
  if (live) live.textContent = info?.count > 1 ? t('tabs.movedToNewWindowMany', { n: info.count }) : t('tabs.movedToNewWindow');
});
// A dragged tab is over this strip: the tabs part to open a tab-sized slot where it would land, as in
// Chrome and Safari. Moving along the strip closes the old slot while the new one opens, so the tabs
// glide rather than jump. When the tab then arrives here, it takes the slot's place (see animateTabs).
let dropSlot = null; // the open slot: { el, beforeId }
let landingSlot = null; // the slot a just-dropped tab is about to fill: { el, timer }
function trackIndicator(ms) {
  // The slot moves tabs without a re-render: keep the active tab's surface under it meanwhile.
  const end = performance.now() + ms;
  const step = () => { placeIndicator(false); if (performance.now() < end) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
function closeSlot(el) {
  if (!el?.isConnected) return;
  if (motionReduced()) { el.remove(); return; }
  el.classList.remove('open');
  el.addEventListener('transitionend', () => el.remove(), { once: true });
  setTimeout(() => el.remove(), 500);
}
// The inside of a drop slot: a tab's parts, drawn like one but never a real tab (no id, no events).
function createGhostTab(tab) {
  const el = document.createElement('div');
  el.className = 'tab-drop-ghost';
  const inner = Object.assign(document.createElement('div'), { className: 'tab-inner' });
  const urls = (Array.isArray(tab.favicons) ? tab.favicons : []).filter((u) => typeof u === 'string');
  let icon = globeIcon(tab.page || fileIcon(tab));
  if (urls.length) {
    icon = Object.assign(document.createElement('img'), { className: 'tab-favicon', alt: '' });
    let i = 0;
    icon.onerror = () => { if (++i < urls.length) icon.src = urls[i]; else icon.replaceWith(globeIcon()); };
    icon.src = urls[0];
  }
  if (tab.group) {
    // A whole group: its colour and name, as its label shows them.
    el.classList.add('group');
    el.style.setProperty('--group-color', `var(--g-${String(tab.group.color || 'gray').replace(/[^a-z]/g, '')})`);
    inner.append(Object.assign(document.createElement('span'), { className: 'tab-drop-group-dot' }), Object.assign(document.createElement('span'), { className: 'tab-title', textContent: String(tab.group.name || '') }));
  } else {
    inner.append(icon, Object.assign(document.createElement('span'), { className: 'tab-title', textContent: String(tab.title || 'New Tab') }));
  }
  el.append(inner);
  return el;
}
// How wide a group's label is drawn with this name (measured once per name, off screen, as the strip draws it).
const labelWidths = new Map();
function groupLabelWidth(group) {
  const name = String(group?.name || '');
  if (labelWidths.has(name)) return labelWidths.get(name);
  const probe = Object.assign(document.createElement('div'), { className: 'group-label' });
  probe.append(Object.assign(document.createElement('span'), { className: 'group-name', textContent: name }), Object.assign(document.createElement('span'), { className: 'group-count', textContent: '9' }));
  Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', left: '-9999px' });
  $('tabs').append(probe);
  const w = Math.ceil(probe.getBoundingClientRect().width) + 10; // and its margins (4 before, 6 after)
  probe.remove();
  labelWidths.set(name, w);
  return w;
}
function dropSlotWidth() {
  // A group being reordered folds its tabs to nothing (.gathered). Averaging those in collapsed
  // the slot toward the minimum. Only tabs that still have their real width count; with none left
  // (the whole strip is the group) the slot is a resting tab.
  const tabs = [...$('tabs').querySelectorAll('.tab:not(.pinned):not(.handed):not(.held):not(.gathered)')];
  if (!tabs.length) return 200;
  return Math.round(Math.min(200, Math.max(72, tabs.reduce((sum, t) => sum + t.offsetWidth, 0) / tabs.length)));
}
function clearLandingSlot() {
  if (!landingSlot) return;
  clearTimeout(landingSlot.timer);
  closeSlot(landingSlot.el);
  landingSlot = null;
}
function showDropSlot(at) {
  const strip = $('tabs');
  if (!at) {
    if (!dropSlot) return;
    // Left open briefly: if the tab lands here, it arrives in this slot instead of the tabs closing up first.
    clearLandingSlot();
    const el = dropSlot.el;
    dropSlot = null;
    landingSlot = { el, timer: setTimeout(() => { if (landingSlot?.el === el) { landingSlot = null; closeSlot(el); trackIndicator(460); } }, 1200) }; // filled as soon as the tab arrives
    return;
  }
  clearLandingSlot();
  if (dropSlot && dropSlot.beforeId === at.beforeId && dropSlot.outside === Boolean(at.outside) && dropSlot.el.isConnected) return;
  let before = at.beforeId == null ? null : strip.querySelector(`.tab[data-id="${at.beforeId}"]`);
  // The tab it lands before isn't drawn (it is inside a collapsed group): the slot goes before that group's label.
  if (!before && at.beforeId != null) {
    const g = (lastTabState?.tabs || []).find((t) => t.id === at.beforeId)?.groupId;
    before = g ? strip.querySelector(`.group-label[data-group="${g}"]`) : null;
  }
  const pinnedEnd = [...strip.querySelectorAll('.tab.pinned')].pop();
  let ref = before || null;
  // Before a group's first tab means before the group: the slot goes ahead of its label, outside it —
  // unless it is the dragged tab's own group (put back at its start, it stays in). Tabs that are out on the
  // card or folded away don't count as neighbours.
  let label = ref?.classList.contains('tab') ? ref.previousElementSibling : null;
  while (label?.matches('.handed, .held, .gathered, .floating, .tab-drop-slot')) label = label.previousElementSibling;
  const refGroup = (lastTabState?.tabs || []).find((t) => t.id === at.beforeId)?.groupId;
  // A drag in this strip says which side of the label it means (`outside`); a tab from elsewhere lands outside.
  const beforeLabel = 'outside' in at ? Boolean(at.outside) : at.tab?.ownGroup !== refGroup;
  if (label?.classList.contains('group-label') && refGroup === Number(label.dataset.group) && beforeLabel) ref = label;
  if (dropSlot) closeSlot(dropSlot.el);
  const el = document.createElement('div');
  const pinned = Boolean(at.tab?.pinned);
  el.className = `tab-drop-slot${pinned ? ' pinned' : ''}`;
  el.setAttribute('aria-hidden', 'true');
  const count = Math.max(1, Number(at.tab?.count) || 1);
  const labelW = at.tab?.group ? groupLabelWidth(at.tab.group) : 0; // a group brings its label too
  const room = count * dropSlotWidth() + 4 * (count - 1) + labelW;
  const many = count === 1 && !labelW ? room : Math.min(strip.clientWidth / 2, room); // several tabs: their room, at most half the strip
  el.style.setProperty('--slot-w', `${at.width ? Math.round(at.width) : pinned ? 40 * count : many}px`);
  // The tab as it will be here: its icon and title (and how many tabs come with it). An in-strip
  // reorder passes ghost: false — the real tab is already following the pointer, and a second
  // picture of it in the gap would be a double image. The gap itself still opens, labels included.
  if (at.tab && at.ghost !== false) {
    const ghost = createGhostTab(at.tab);
    if (at.tab.count > 1) ghost.querySelector('.tab-inner').append(Object.assign(document.createElement('span'), { className: 'tab-drop-count', textContent: String(at.tab.count) }));
    if (at.tab.group) el.style.setProperty('--group-color', ghost.style.getPropertyValue('--group-color'));
    el.append(ghost);
  }
  // A pinned tab lands among the pinned ones; any other tab never goes in among them.
  const firstLoose = strip.querySelector('.tab:not(.pinned):not(.handed)');
  if (pinned && (!ref || !ref.classList.contains('pinned'))) strip.insertBefore(el, pinnedEnd ? pinnedEnd.nextSibling : firstLoose || null);
  else if (!pinned && ref && pinnedEnd && ref.classList.contains('pinned')) strip.insertBefore(el, pinnedEnd.nextSibling);
  else strip.insertBefore(el, ref);
  dropSlot = { el, beforeId: at.beforeId, outside: Boolean(at.outside) };
  // Inside a group (between two of its tabs, or right after its label): the slot takes the group's colour,
  // since dropping there joins it.
  const inside = !at.tab?.group && slotGroup(el, at.ghost === false ? at.tab?.ownGroup || null : null);
  const color = inside && (lastTabState?.groups || []).find((g) => g.id === inside)?.color;
  if (color) { el.classList.add('in-group'); el.style.setProperty('--group-color', `var(--g-${String(color).replace(/[^a-z]/g, '')})`); }
  // A group moved along its own strip: no ghost (its label follows the pointer), the slot in the group's colour.
  if (at.ghost === false && at.tab?.group) { el.classList.add('in-group'); el.style.setProperty('--group-color', `var(--g-${String(at.tab.group.color || 'gray').replace(/[^a-z]/g, '')})`); }
  // `instant`: opened already at full width, in the same frame the dragged thing leaves the flow, so the
  // tabs around it don't close up and then spring back open.
  if (motionReduced() || at.instant) {
    el.classList.add('open');
    if (at.instant) { el.classList.add('instant'); requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('instant'))); }
  } else requestAnimationFrame(() => el.classList.add('open'));
  trackIndicator(460);
  el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}
// Tabs dropped here from another window arrive invisible while the chip that carries them glides into place, then
// show as it fades (one picture of the tab at a time); a safety timer shows them whatever happens.
let arriving = new Set();
let arrivingTimer = 0;
const showArrived = () => {
  clearTimeout(arrivingTimer);
  arriving = new Set();
  for (const el of $('tabs').querySelectorAll('.tab.arriving, .group-label.arriving')) el.classList.remove('arriving');
};
window.browser.onTabArriving?.(({ ids } = {}) => {
  arriving = new Set((ids || []).map(Number));
  for (const id of arriving) $('tabs').querySelector(`.tab[data-id="${id}"]`)?.classList.add('arriving'); // already here (its own strip)
  markArrivingLabels();
  clearTimeout(arrivingTimer);
  arrivingTimer = setTimeout(showArrived, 700);
});
// A group whose every tab is arriving arrives with its label.
function markArrivingLabels() {
  if (!arriving.size) return;
  const byGroup = new Map();
  for (const t of lastTabState?.tabs || []) if (t.groupId) byGroup.set(t.groupId, [...(byGroup.get(t.groupId) || []), t.id]);
  for (const [g, ids] of byGroup) if (ids.every((id) => arriving.has(id))) $('tabs').querySelector(`.group-label[data-group="${g}"]`)?.classList.add('arriving');
}
window.browser.onTabLanded?.(() => showArrived());
// Where tabs `ids` sit (the first of them, as wide as all), or the slot kept open for them: for main's landing glide.
function landingRect(ids) {
  const strip = $('tabs');
  const want = new Set((ids || []).map(Number));
  const placed = (el) => el && !el.matches('.held, .gathered, .handed') && el.offsetWidth > 0;
  // The first id is the dragged tab: from it, the run of arriving tabs beside it (pinned ones may land elsewhere).
  let first = strip.querySelector(`.tab[data-id="${Number(ids?.[0])}"]`);
  if (!placed(first)) first = null;
  let last = first;
  if (first) {
    // Arriving tabs next to it, and arriving group labels among them (a merged window's groups come too).
    const joins = (el) => placed(el) && (want.has(Number(el.dataset.id)) || el.matches('.group-label.arriving'));
    while (joins(first.previousElementSibling)) first = first.previousElementSibling;
    while (joins(last.nextElementSibling)) last = last.nextElementSibling;
  }
  const el = first || landingSlot?.el || dropSlot?.el;
  if (!el) return null;
  clearTimeout(arrivingTimer); // measured: the chip is on its way, so the safety timer starts now
  arrivingTimer = setTimeout(showArrived, 600);
  const sr = strip.getBoundingClientRect();
  // offsetLeft/offsetWidth: where it is laid out, not where the landing animation's scale and lift draw it now.
  const x = sr.left + el.offsetLeft - strip.scrollLeft;
  const w = last && last !== el ? last.offsetLeft + last.offsetWidth - el.offsetLeft : el.offsetWidth;
  return { x, y: sr.top + el.offsetTop, w, h: el.offsetHeight };
}
window.landingRect = landingRect;
// A tab from another window held near an edge of this (overflowing) strip: it scrolls, as for a drag within it.
let dropEdge = 0;
let dropEdgeTimer = 0;
window.browser.onTabDropAt?.((at) => {
  // The drag was cancelled (Escape, a lost release): the slot just goes, no landing to wait for.
  if (at?.cancel) { dropEdge = 0; clearLandingSlot(); if (dropSlot) { closeSlot(dropSlot.el); dropSlot = null; trackIndicator(460); } return; }
  dropEdge = at?.edge || 0;
  if (dropEdge && !dropEdgeTimer) {
    const tick = () => { if (!dropEdge || !dropSlot) { dropEdgeTimer = 0; return; } $('tabs').scrollLeft += 9 * dropEdge; dropEdgeTimer = requestAnimationFrame(tick); };
    dropEdgeTimer = requestAnimationFrame(tick);
  }
  showDropSlot(at);
});

// Dragged this far outside the strip (or out of the window), releasing the tab hands it to main.js:
// into another window's strip if the cursor is over one, else into a new window of its own.
const TEAR_OFF_PX = 36;
const nearEdge = (e) => { const bar = $('tabs').getBoundingClientRect(); return e.clientY > bar.bottom + 26 || e.clientY < bar.top - 26 || e.clientX < 8 || e.clientX > window.innerWidth - 8; };
function draggedOut(e) {
  const bar = $('tabs').getBoundingClientRect();
  return e.clientY > bar.bottom + TEAR_OFF_PX || e.clientY < bar.top - TEAR_OFF_PX
    || e.clientX < -TEAR_OFF_PX / 2 || e.clientX > window.innerWidth + TEAR_OFF_PX / 2;
}

// How wide the tab strip can be in a window of this size: the bar, minus its padding and the
// buttons that sit beside the tabs. A new window of the same size has the same room.
function tabStripRoom() {
  const bar = $('tabstrip');
  const strip = $('tabs');
  if (!bar) return strip.clientWidth;
  const cs = getComputedStyle(bar);
  const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  const gap = parseFloat(cs.columnGap || cs.gap) || 0;
  let others = 0;
  let count = 0;
  for (const el of bar.children) {
    if (el === strip) { count++; continue; }
    if (el.classList.contains('drag-gutter')) { others += parseFloat(getComputedStyle(el).minWidth) || 0; count++; continue; } // (its room is reserved, not what it grows to)
    if (el.getBoundingClientRect().width > 0) { others += el.getBoundingClientRect().width; count++; }
  }
  return Math.max(80, bar.clientWidth - pad - others - gap * Math.max(0, count - 1));
}
// What main.js needs to open a new window with the grabbed point under the cursor. The strip's
// content start does not move when the strip scrolls (a tab's own left does, by scrollLeft).
// `items` are the tabs that will land in the new window, pinned first, so a grabbed tab that has
// others to its left is not placed as if it were the first.
function tearOffLayout(grabbedEl, movingIds, { label = false } = {}) {
  const strip = $('tabs');
  const box = strip.getBoundingClientRect();
  const css = getComputedStyle(strip);
  const origin = box.left + (parseFloat(css.borderLeftWidth) || 0) + (parseFloat(css.paddingLeft) || 0);
  const gap = parseFloat(css.columnGap || css.gap) || 0;
  const into = drag.into ?? (drag.startX - grabbedEl.getBoundingClientRect().left);
  const room = tabStripRoom();
  if (label) {
    // Measured at the press: once the label folds away its margin is cleared, which would
    // shift the new window by that much.
    const inset = Number.isFinite(drag.labelInset) ? drag.labelInset : (parseFloat(getComputedStyle(grabbedEl).marginLeft) || 0);
    return { origin, into, room, gap, labelInset: inset, items: [], index: 0 };
  }
  const moving = new Set(movingIds);
  const ordered = (lastTabState?.tabs || []).filter((t) => moving.has(t.id));
  const placed = [...ordered.filter((t) => t.pinned), ...ordered.filter((t) => !t.pinned)];
  const index = Math.max(0, placed.findIndex((t) => t.id === drag.id));
  return { origin, into, room, gap, labelInset: 0, items: placed.map((t) => ({ pinned: Boolean(t.pinned) })), index };
}
// Where a single tab dragged along the strip would land: before the first other tab of the same
// kind (pinned among pinned, the rest among the rest) whose middle is right of the cursor.
// null: at the end of that run. Group labels aren't tabs; the slot is placed around them.
// Where something dropped at viewport x would land: the tabs and group labels on show, in strip order,
// each as { id, mid } — a label stands for its group's first tab (so a collapsed group, which shows only
// its label, is a place to drop before too). `skip`: ids being dragged. `pinned`: only pinned tabs count
// (a pinned tab stays among them), else only loose tabs and labels.
function stripTargets(skip = [], pinned = false) {
  const tabsNow = lastTabState?.tabs || [];
  const out = [];
  for (const el of $('tabs').querySelectorAll('.tab, .group-label')) {
    if (el.matches('.floating, .gathered, .handed, .held')) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1) continue;
    let id;
    let outside = false;
    if (el.classList.contains('group-label')) {
      if (pinned) continue;
      id = tabsNow.find((t) => t.groupId === Number(el.dataset.group) && !skip.includes(t.id))?.id;
      outside = true; // before the label: before the group, outside it
    } else {
      id = Number(el.dataset.id);
      if (skip.includes(id) || el.classList.contains('pinned') !== Boolean(pinned)) continue;
      // The one tab a collapsed group shows is part of that folded group: dropping "before" it would slip a tab
      // into the group out of sight. Its label is the place to drop before the group.
      const g = tabsNow.find((t) => t.id === id)?.groupId;
      if (g && (lastTabState?.groups || []).find((x) => x.id === g)?.collapsed) continue;
    }
    if (id != null) out.push({ id, mid: r.left + r.width / 2, outside });
  }
  return out;
}
// For main.js's hit-testing while another window's tab is dragged over this strip (stripGeometry).
function stripDropTargets() { return stripTargets([], false).concat(stripTargets([], true)).sort((a, b) => a.mid - b.mid); } // { id, mid, outside }
// { id, outside } (outside: before that tab's group label, out of the group), or null for the end.
function tabDropBefore(x, skip, pinned) {
  return stripTargets(skip, pinned).find((t) => x < t.mid) || null;
}
// The tab after `id` among the ones that can be dropped before (same pinned kind, not being dragged): where
// its slot opens when it first lifts out, so the strip doesn't change at all in that frame.
// The drop target right after `el` as the strip shows it ({ id, outside }, id null for the end): its own place,
// taken from what is drawn, so a tab alone on show in a collapsed group opens its slot exactly where it is.
function nextTarget(el, skip) {
  let n = el.nextElementSibling;
  while (n && (n.matches('.floating, .gathered, .handed, .held, .tab-drop-slot, .tab-ghost') || (n.classList.contains('tab') && skip.includes(Number(n.dataset.id))))) n = n.nextElementSibling;
  if (!n) return { id: null, outside: false };
  if (n.classList.contains('group-label')) {
    const id = (lastTabState?.tabs || []).find((t) => t.groupId === Number(n.dataset.group) && !skip.includes(t.id))?.id ?? null;
    return { id, outside: id != null };
  }
  return { id: Number(n.dataset.id), outside: false };
}
const targetKey = (t) => `${t?.id ?? 'end'}${t?.outside ? '<' : ''}`;
// The group a slot sits inside, as drawn (between two of its tabs, or right after its label), or null.
// `own`: the group the dragged tab(s) are in. For them the gap right after that group's last tab is still inside it
// (as in Chrome, a tab leaves its group only once it is dragged past a neighbour outside it).
function slotGroup(el, own = null) {
  const groupOf = (n, dir) => {
    while (n && n.matches('.handed, .held, .gathered, .floating, .tab-drop-slot')) n = n[dir];
    if (!n) return null;
    if (n.classList.contains('group-label')) return dir === 'previousElementSibling' ? Number(n.dataset.group) : null;
    return (lastTabState?.tabs || []).find((t) => t.id === Number(n.dataset.id))?.groupId || null;
  };
  const g = groupOf(el.previousElementSibling, 'previousElementSibling');
  if (g && g === groupOf(el.nextElementSibling, 'nextElementSibling')) return g;
  return own && g === own ? own : null;
}
// moveTab's index: where `id` goes in the full order once it has been taken out, so it lands
// before `beforeId` (or at the end).
function indexBefore(beforeId, id) {
  const order = (lastTabState?.tabs || []).map((t) => t.id).filter((x) => x !== id);
  if (beforeId == null) return order.length;
  const i = order.indexOf(beforeId);
  return i === -1 ? order.length : i;
}

// Past the threshold the tab goes to main.js, which moves it into a new window under the cursor (or
// drags this whole window if it is the only tab). The element stays (holding the pointer) but takes no room.
function handOffTabDrag(e) {
  if (dropSlot) { closeSlot(dropSlot.el); dropSlot = null; }
  drag.slotShown = false;
  drag.handed = true;
  // Out of the strip now: its edge scrolling and slot-following stop (main drives the drag from here).
  drag.edge = 0;
  if (drag.edgeTimer) { cancelAnimationFrame(drag.edgeTimer); drag.edgeTimer = 0; }
  drag.floated = false;
  // A multi-selection that includes the dragged tab goes with it (main.js moves them together).
  drag.group = selectedTabs.size > 1 && selectedTabs.has(drag.id) ? stripOrder().filter((x) => selectedTabs.has(x)) : [drag.id];
  // Every tab of the window going: main drags the window itself, which keeps showing its tabs.
  drag.single = (lastTabState?.tabs.length || 0) - drag.group.length < 1;
  drag.el.style.transform = '';
  drag.el.style.left = '';
  drag.el.style.top = '';
  drag.el.style.width = '';
  drag.el.classList.remove('floating');
  [...$('tabs').querySelectorAll('.tab')].forEach((t) => {
    t.style.transform = '';
    t.classList.remove('gathered');
    if (!drag.single && drag.group.includes(Number(t.dataset.id))) t.classList.add('handed');
  });
  if (drag.single) { drag.el.classList.remove('dragging'); $('tabs').classList.remove('reordering'); $('tabs').querySelectorAll('.tab-gather-count').forEach((c) => c.remove()); }
  drag.el.classList.remove('tearing');
  trackIndicator(320); // the tabs close up over the gap
  // x, y: the cursor in this window (it holds its place if the whole window is dragged). pressY:
  // where the tab was grabbed. layout: where that point will sit in the new strip, so the window
  // opens with it under the cursor even when this strip is scrolled or other tabs travel along.
  // (the side list: the new window's list starts where this one's does, so the grab point is the tab's offset into it)
  const layout = drag.side ? null : tearOffLayout(drag.el, drag.group);
  window.browser.dragTabStart?.(drag.id, { x: e.clientX, y: e.clientY, stripX: layout ? layout.origin + layout.into : drag.into + 12, pressY: layout ? drag.startY : window.sideTabs.tearY(drag.el), ids: drag.group, layout });
}

function moveTabDrag(e) {
  if (drag?.handed) { window.browser.dragTabMove?.(); return; } // main moves the card (or window) with it
  if (!drag) return;
  if (drag.side) { window.sideTabs.move(e); return; }
  if (drag.groupId != null) { moveGroupDrag(e); return; }
  drag.dx = e.clientX - drag.startX;
  const dy = e.clientY - drag.startY;
  if (!drag.moved && Math.abs(drag.dx) < 5 && Math.abs(dy) < 5) return;
  if (!drag.moved) {
    drag.moved = true;
    hideHoverCard();
    drag.el.classList.add('dragging');
    $('tabs').classList.add('reordering');
    // Part of a multi-selection: the selected tabs gather into this one and move along the strip together.
    if (selectedTabs.size > 1 && selectedTabs.has(drag.id)) {
      const was = drag.el.getBoundingClientRect().left;
      drag.gathered = stripOrder().filter((x) => selectedTabs.has(x));
      // The room they will take where they land: their widths and the gaps between them (at most half the strip).
      const widths = drag.gathered.map((x) => $('tabs').querySelector(`.tab[data-id="${x}"]`)?.getBoundingClientRect().width || 0);
      drag.slotW = Math.min($('tabs').clientWidth / 2, widths.reduce((a, b) => a + b, 0) + 4 * (widths.length - 1));
      gatherTabs(drag.gathered, drag.el);
      const tabs = [...$('tabs').querySelectorAll('.tab:not(.gathered)')];
      drag.ids = tabs.map((t) => Number(t.dataset.id));
      drag.rects = tabs.map((t) => t.getBoundingClientRect());
      drag.from = drag.to = tabs.indexOf(drag.el);
      drag.startX += drag.rects[drag.from].left - was; // it stays under the cursor
      drag.dx = e.clientX - drag.startX;
      drag.el.querySelector('.tab-inner')?.append(Object.assign(document.createElement('span'), { className: 'tab-drop-count tab-gather-count', textContent: String(drag.gathered.length) }));
    }
    // Every tab of the window is moving (its only tab, or all of them selected): the window itself follows the
    // pointer right away, like its title bar (as in Chrome), with the grabbed point staying under the cursor.
    if (window.browser.dragTabStart && (lastTabState?.tabs.length || 0) - (drag.gathered || [drag.id]).length < 1) { handOffTabDrag(e); return; }
  }
  const { rects, from } = drag;
  // Held within the strip's visible edges; near an edge an overflowing strip scrolls to reach more tabs.
  const bar = $('tabs');
  const br = bar.getBoundingClientRect();
  // Held near an edge of an overflowing strip, it keeps scrolling (not only while the mouse moves).
  drag.edge = bar.scrollWidth > bar.clientWidth + 1 ? (e.clientX < br.left + 28 ? -1 : e.clientX > br.right - 28 ? 1 : 0) : 0;
  if (drag.edge && !drag.edgeTimer) {
    const d = drag;
    // The strip moves under a still pointer, so the slot is worked out again each frame (as Chrome does).
    const tick = () => { if (drag !== d || !d.edge) { d.edgeTimer = 0; return; } bar.scrollLeft += 9 * d.edge; if (d.floated) retarget(d.lastX); d.edgeTimer = requestAnimationFrame(tick); };
    d.edgeTimer = requestAnimationFrame(tick);
  }
  // (A tab of a group may run a little past the strip's right end: that is how it leaves a group that ends the strip.)
  const dx = Math.max(br.left - rects[from].left, Math.min(br.right - rects[from].right + (drag.homeGroup ? rects[from].width * 0.6 : 0), drag.dx));
  // Pulled up or down, the tab follows with resistance, and lifts off as it nears the point where it comes out.
  const lift = Math.sign(dy) * Math.min(12, Math.abs(dy) * 0.3);
  drag.el.style.transform = `translate(${dx}px, ${lift}px)`;
  drag.el.classList.toggle('tearing', Math.abs(dy) > 14 && window.browser.dragTabStart !== undefined);
  // Heading out of the strip: main readies a window (and the drag card) so a drop outside shows at once.
  if (!drag.prepped && window.browser.dragTabPrep && nearEdge(e)) { drag.prepped = true; window.browser.dragTabPrep(drag.id); }
  if (window.browser.dragTabStart && draggedOut(e)) { handOffTabDrag(e); return; }
  // One tab or a gathered selection alike: the tab leaves the flow and follows the pointer, and a slot shows
  // where it (and the tabs folded into it) will land, group labels included.
  const skip = drag.gathered || [drag.id];
  const pinned = drag.el.classList.contains('pinned');
  if (!drag.floated) {
    const r = rects[from];
    // The slot opens at the tab's own place, already full width, in the same frame the tab lifts out.
    const home = nextTarget(drag.el, skip);
    drag.slotShown = true;
    drag.slotBefore = home.id;
    drag.slotKey = drag.homeKey = targetKey(home);
    // A selection spread over the strip is gathered by any drop, even at the dragged tab's own place.
    if (drag.gathered) {
      const order = (lastTabState?.tabs || []).map((t) => t.id);
      const at = drag.gathered.map((x) => order.indexOf(x));
      if (at.some((k, i) => i && k !== at[i - 1] + 1)) drag.homeKey = null;
    }
    // The group(s) the dragged tabs are in now: a drop at home that the slot shows outside it is a move out.
    const inGroups = new Set((drag.gathered || [drag.id]).map((x) => (lastTabState?.tabs || []).find((t) => t.id === x)?.groupId || null));
    drag.homeGroup = inGroups.size === 1 ? [...inGroups][0] : undefined;
    showDropSlot({ beforeId: home.id, outside: home.outside, ghost: false, width: drag.slotW || r.width, instant: true, tab: { pinned, ownGroup: drag.homeGroup || null } });
    drag.el.style.left = `${r.left}px`;
    drag.el.style.top = `${r.top}px`;
    drag.el.style.width = `${r.width}px`;
    drag.el.classList.add('floating');
    drag.floated = true;
    drag.groupColor0 = drag.el.style.getPropertyValue('--group-color');
  }
  drag.lastX = e.clientX;
  retarget(e.clientX);
}
// Where the floating tab (or selection) would land for pointer x: moves the slot there if that changed.
function retarget(x) {
  if (!drag) return;
  const skip = drag.gathered || [drag.id];
  const pinned = drag.el.classList.contains('pinned');
  const hit = tabDropBefore(x, skip, pinned);
  if (!drag.slotShown || drag.slotKey !== targetKey(hit)) {
    drag.slotShown = true;
    drag.slotBefore = hit?.id ?? null;
    drag.slotKey = targetKey(hit);
    const tab = (lastTabState?.tabs || []).find((t) => t.id === drag.id);
    showDropSlot({ beforeId: drag.slotBefore, outside: Boolean(hit?.outside), ghost: false, width: drag.slotW || drag.rects[drag.from].width, tab: tab ? { pinned: Boolean(tab.pinned), ownGroup: ownFor() } : { pinned } });
  }
  // Right after its own group, the tab stays in it until it is pulled clearly past the group's last tab (as in
  // Chrome): then it leaves the group in place, the slot's tint and the tab's group colour going with it.
  const prev = dropSlot?.el ? edgeBefore(dropSlot.el) : null;
  const freeLeft = drag.rects[drag.from].left + (x - drag.startX); // where the pointer puts the tab, unclamped
  const leaving = Boolean(drag.homeGroup && prev && freeLeft > prev.getBoundingClientRect().right + Math.max(16, drag.rects[drag.from].width / 2));
  if (leaving !== Boolean(drag.leaving)) { drag.leaving = leaving; tintSlot(); }
  const staying = dropSlot?.el ? slotGroup(dropSlot.el, ownFor()) : null;
  if (drag.homeGroup && staying !== drag.homeGroup) drag.el.style.setProperty('--group-color', 'transparent');
  else if (drag.groupColor0) drag.el.style.setProperty('--group-color', drag.groupColor0);
  else drag.el.style.removeProperty('--group-color');
}
// The group a drag's own tabs still count as in at its trailing edge: theirs, unless being pulled out past it.
const ownFor = () => (drag && !drag.leaving ? drag.homeGroup || null : null);
// The last drawn tab before a slot (skipping what is folded away), if it is one of the dragged tab's own group.
function edgeBefore(el) {
  let n = el.previousElementSibling;
  while (n && n.matches('.handed, .held, .gathered, .floating, .tab-drop-slot')) n = n.previousElementSibling;
  if (!n?.classList.contains('tab')) return null;
  return (lastTabState?.tabs || []).find((t) => t.id === Number(n.dataset.id))?.groupId === drag?.homeGroup ? n : null;
}
// The open slot's group tint, again (after `leaving` changed): inside a group, or not.
function tintSlot() {
  const el = dropSlot?.el;
  if (!el) return;
  const g = slotGroup(el, ownFor());
  const color = g && (lastTabState?.groups || []).find((x) => x.id === g)?.color;
  el.classList.toggle('in-group', Boolean(color));
  if (color) el.style.setProperty('--group-color', `var(--g-${String(color).replace(/[^a-z]/g, '')})`);
  else el.style.removeProperty('--group-color');
}

function endTabDrag(e) {
  if (!drag) return;
  const { moved, from, id, handed, group, groupId, el: dragEl, gathered, along, slotBefore, slotShown, members, single, slotKey, homeKey, alongHome } = drag;
  // Escape, a cancelled pointer or a lost one: nothing moves.
  const escaped = e?.type === 'keydown' || e?.type === 'pointercancel' || e?.type === 'lostcapture';
  if (drag.side) window.sideTabs.end(drag, escaped); // (a drop in the side list is worked out there; a tab taken out of it ends below as any other)
  const fromIndex = (lastTabState?.tabs || []).findIndex((t) => t.id === id);
  const toIndex = slotShown ? indexBefore(slotBefore ?? null, id) : from;
  // A single tab released over a different slot lands there. The same slot it already occupied is
  // not a move (nothing is marked as placed by hand).
  // Released at its own place (the slot never left it): nothing moves, nothing is marked as placed by hand.
  const sameSpot = along ? (slotBefore ?? null) === (alongHome ?? null)
    : Boolean(homeKey) && slotKey === homeKey && (drag.homeGroup === undefined || (dropSlot?.el?.isConnected ? slotGroup(dropSlot.el, ownFor()) : null) === drag.homeGroup); // (spanning groups: at home, nothing changes)
  const ownGroup = ownFor();
  if (drag.groupColor0 !== undefined) { if (drag.groupColor0) dragEl.style.setProperty('--group-color', drag.groupColor0); else dragEl.style.removeProperty('--group-color'); } // its group colour back as it was
  const slotMove = moved && !handed && !escaped && slotShown && !gathered && !along && fromIndex !== -1 && !sameSpot;
  const floated = drag.floated;
  // Anything lifted out of the flow settles by FLIP: into the slot (a move), or back home (Escape, or let
  // go where it started), from where it was on screen.
  const settling = moved && !handed && (floated || along);
  const before = settling ? measureStrip() : null; // where things are on screen, before they are put in place
  drag = null;
  window.removeEventListener('pointerup', endTabDrag, true);
  window.removeEventListener('pointercancel', endTabDrag, true);
  window.removeEventListener('keydown', dragKey, true);
  window.removeEventListener('blur', dragBlur);
  $('tabs').classList.remove('reordering');
  $('tabs').querySelectorAll('.tab-gather-count').forEach((c) => c.remove());
  const blockMove = moved && !handed && !escaped && (gathered || along) && !sameSpot; // released at its own place: everything unfolds where it was
  if (dropSlot && !settling) { closeSlot(dropSlot.el); dropSlot = null; trackIndicator(460); }
  [...$('tabs').children].forEach((t) => {
    t.style.transform = '';
    if (t === dragEl) { t.style.left = ''; t.style.top = ''; t.style.width = ''; }
    t.classList.remove('dragging', 'tearing', 'handed', 'floating');
    if (!blockMove) t.classList.remove('gathered');
  });
  // Cancelled after it left the strip: the tabs open back up for it rather than popping in.
  if (handed && escaped) { const live = $('tab-live'); if (live) live.textContent = t('tabs.moveCancelled'); }
  if (handed && escaped && !single && !motionReduced()) {
    const back = [...$('tabs').querySelectorAll('.tab, .group-label')].filter((t) => (group || []).includes(Number(t.dataset.id)) || t === dragEl);
    back.forEach((t) => { t.classList.add('handed', 'returning'); void t.offsetWidth; t.classList.remove('handed'); });
    setTimeout(() => back.forEach((t) => t.classList.remove('returning')), 340);
    trackIndicator(340);
  }
  // Released outside the strip: the tab stays hidden until main has put it where it was dropped
  // ('tab:dragdone'), so it doesn't flash back here first. Escape shows it again at once.
  if (handed && !escaped && !single) { holdDroppedTab(id, group); if (groupId != null) dragEl.classList.add('held'); }
  let settled = false;
  if (moved) {
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    if (handed) {
      if (escaped) window.browser.dragTabCancel?.(); else window.browser.dragTabEnd?.();
    } else if (escaped) {
      // Escape before the tab left the strip: it stays where it was.
    } else if (along && !sameSpot) {
      // A group dragged along its strip: its label and tabs take the slot's place, and glide there.
      const strip = $('tabs');
      const at = dropSlot?.el?.isConnected ? dropSlot.el : null;
      for (const el of [dragEl, ...members.map((x) => strip.querySelector(`.tab[data-id="${x}"]`))]) if (el) { el.classList.remove('gathered'); strip.insertBefore(el, at); }
      at?.remove();
      dropSlot = null;
      settleFrom(before);
      settled = true;
      expectMove();
      window.browser.moveTabs?.(members, slotBefore ?? null, groupId);
    } else if (gathered && floated && !sameSpot) {
      // A multi-selection: the tabs land together in the slot, gliding from where they were on screen, in
      // the group the slot showed (its tint), or out of any.
      const strip = $('tabs');
      const at = dropSlot?.el?.isConnected ? dropSlot.el : null;
      const join = at ? slotGroup(at, ownGroup) : null;
      for (const x of gathered) { const el = strip.querySelector(`.tab[data-id="${x}"]`); if (el) { el.classList.remove('gathered'); strip.insertBefore(el, at); } }
      at?.remove();
      dropSlot = null;
      settleFrom(before);
      settled = true;
      expectMove();
      window.browser.moveTabs?.(gathered, slotBefore ?? null, null, join);
    } else if (slotMove) {
      // The tab drops into the slot from where it floated, staying visible; main then confirms the order.
      const at = dropSlot?.el?.isConnected ? dropSlot.el : null;
      const join = at ? slotGroup(at, ownGroup) : null; // exactly the group the slot showed it joining (or none)
      if (at) { at.parentNode.insertBefore(dragEl, at); at.remove(); }
      dropSlot = null;
      settleFrom(before);
      settled = true;
      expectMove();
      if (dragEl.classList.contains('pinned')) window.browser.moveTab?.(id, toIndex, true);
      else window.browser.moveTabs?.([id], slotBefore ?? null, null, join);
    }
  }
  // A reorder by mouse is announced as a keyboard move would be.
  if (settled) {
    const live = $('tab-live');
    const moved1 = (lastTabState?.tabs || []).find((t) => t.id === id);
    if (live) live.textContent = gathered?.length > 1 || along ? t('tabs.movedMany', { n: (along ? members : gathered).length }) : t('tabs.moved', { title: moved1?.title || '' });
  }
  // Escape, or let go where it started: the slot goes and the tab glides back home (it never left its
  // place in the DOM), the tabs around it closing up from where they were.
  if (settling && !settled) {
    dropSlot?.el?.remove();
    dropSlot = null;
    settleFrom(before);
  }
  if (pendingState) {
    const state = pendingState;
    pendingState = null;
    renderTabsNow(state);
  }
}

// One surface that glides to the active tab.
let tabIndicator = null;
let tabsRendered = false;

function placeIndicator(animate) {
  const active = $('tabs').querySelector('.tab.active');
  if (!tabIndicator) return;
  tabIndicator.style.opacity = active ? '' : '0';
  if (!active) return;
  tabIndicator.classList.toggle('instant', !animate);
  tabIndicator.style.transform = `translateX(${active.offsetLeft}px)`;
  tabIndicator.style.width = `${active.offsetWidth}px`;
  if (!animate) requestAnimationFrame(() => tabIndicator.classList.remove('instant'));
}
new ResizeObserver(() => placeIndicator(false)).observe($('tabs'));

// Tabs are rebuilt on every state change; FLIP makes that read as tabs moving, arriving and leaving.
// `landed`: the tabs just dropped into this strip, filling the slot that was open for them.
function animateTabs(before, container, landed = new Set()) {
  const animate = tabsRendered && !motionReduced();
  const seen = new Set();
  for (const el of container.querySelectorAll('.tab, .group-label')) {
    seen.add(el.dataset.id);
    if (!animate) continue;
    const prev = before.get(el.dataset.id);
    if (landed.has(el)) {
      el.animate([{ opacity: 0.4, transform: 'translateY(-4px) scale(0.94)' }, { opacity: 1, transform: 'none' }], { duration: 360, easing: SPRING_SNAPPY });
    } else if (prev) {
      const now = el.getBoundingClientRect();
      const dx = prev.rect.left - now.left;
      const dy = sideTabsOn() ? prev.rect.top - now.top : 0; // (the side list moves tabs up and down)
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 420, easing: SPRING_SMOOTH });
    } else if (el.classList.contains('group-label')) {
      // A new group's chip takes its room in the strip at once while the tabs around it are still sliding in from where they were: it stays
      // invisible (and under them) until they have mostly settled, then fades in, so it never overlaps a tab's icon mid-slide.
      el.style.zIndex = '0';
      const fade = el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, delay: 260, easing: 'ease-out', fill: 'backwards' });
      fade.finished.then(() => { el.style.zIndex = ''; }, () => { el.style.zIndex = ''; });
    } else {
      el.animate([{ opacity: 0, transform: 'translateY(3px) scale(0.86)' }, { opacity: 1, transform: 'none' }], { duration: 480, easing: SPRING_SNAPPY });
    }
  }
  if (!animate) return;
  // Closed tabs leave as ghosts at their old position while the neighbours slide in.
  for (const [id, { el, rect }] of before) {
    if (seen.has(id)) continue;
    el.classList.remove('active');
    el.classList.add('tab-ghost');
    el.setAttribute('aria-hidden', 'true');
    Object.assign(el.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    document.body.append(el);
    el.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.82)' }], { duration: 170, easing: 'cubic-bezier(0.4, 0, 1, 1)' })
      .finished.then(() => el.remove(), () => el.remove());
  }
}

let lastTabState = null;
let renamingGroup = null; // a group label being renamed holds tab-strip updates until it's done

// A group's label in the strip: made once per group, then updated in place (`label`).
function groupLabel(group, count, crowded, label = null) {
  if (!label) {
    label = document.createElement('button');
    label.type = 'button';
    label.setAttribute('role', 'tab'); // a tablist holds only tabs; Enter/Space still toggle the group
    label.setAttribute('aria-selected', 'false');
    label.dataset.id = `g${group.id}`;
    label.dataset.group = String(group.id);
    const name = Object.assign(document.createElement('span'), { className: 'group-name' });
    const badge = Object.assign(document.createElement('span'), { className: 'group-count' });
    label.append(name, badge);
    label.onclick = () => { if (!suppressClick) window.browser.toggleGroup(group.id); };
    // Pulled out of the strip, a label takes its whole group with it (to another window, or a new one).
    label.addEventListener('pointerdown', (e) => startGroupDrag(e, label, group.id));
    label.addEventListener('pointermove', moveTabDrag);
    label.addEventListener('pointerup', endTabDrag);
    label.addEventListener('pointercancel', endTabDrag);
    label.oncontextmenu = (e) => { e.preventDefault(); window.browser.groupMenu(group.id, { x: e.clientX, y: e.clientY }); };
  }
  label.className = 'group-label' + (group.collapsed ? ' collapsed' : '') + (crowded === 'dot' ? ' dot' : crowded ? ' crowded' : '') + (group.ai ? ' ai' : '') + (label.classList.contains('held') && heldTab ? ' held' : '') // (ai: a chat's AI tabs, styles.css: gives up its width before the user's tabs do)
    + (drag?.handed && !drag.single && drag.groupId === group.id ? ' handed' : '')
    + (arriving.size && (lastTabState?.tabs || []).filter((t) => t.groupId === group.id).every((t) => arriving.has(t.id)) ? ' arriving' : '')
    + (group.collapsed && (lastTabState?.tabs || []).some((t) => t.groupId === group.id && t.aiActing) ? ' ai-acting' : ''); // [tab acting] a folded group whose tab the AI acts in now: its label shows it (the tab itself is hidden)
  label.style.setProperty('--group-color', `var(--g-${group.color})`);
  label.setAttribute('aria-expanded', String(!group.collapsed));
  label.setAttribute('aria-label', t(count === 1 ? 'tabs.group.label.one' : 'tabs.group.label.other', { name: group.name, count }));
  label.title = t(group.collapsed ? 'tabs.group.title.expand' : 'tabs.group.title.collapse', { name: group.name });
  // [ai tabs last] "AI · <chat>": the prefix is kept in the text but not drawn (styles.css: the sparkle stands for it), so a narrow label shows the chat's name
  const aiPrefix = group.ai ? t('tabs.aiGroupFor', { task: '' }) : '';
  const nameEl = label.querySelector('.group-name');
  if (aiPrefix && group.name.startsWith(aiPrefix) && group.name.length > aiPrefix.length) nameEl.replaceChildren(Object.assign(document.createElement('span'), { className: 'group-prefix', textContent: aiPrefix }), group.name.slice(aiPrefix.length));
  else nameEl.textContent = group.name;
  label.querySelector('.group-count').textContent = String(count);
  return label;
}

// A tab in the strip: made once per tab id (handlers only need the id), then updated in place.
function createTabEl(id) {
  const el = document.createElement('div');
  el.dataset.id = String(id);
  el.setAttribute('role', 'tab');
  const inner = Object.assign(document.createElement('div'), { className: 'tab-inner' });
  const chatMark = Object.assign(document.createElement('span'), { className: 'tab-chat-mark' }); // [chat per tab] updateTabEl
  chatMark.setAttribute('aria-hidden', 'true');
  const title = Object.assign(document.createElement('span'), { className: 'tab-title' });
  const close = Object.assign(document.createElement('button'), { className: 'tab-close' });
  close.innerHTML = '<svg viewBox="0 0 10 10"><path d="M2 2l6 6M8 2 2 8"/></svg>';
  close.tabIndex = -1; // a tab's parts aren't separate stops: Delete closes it (see the strip keyboard below)
  close.setAttribute('aria-hidden', 'true');
  // The press decides: a press on ✕ closes the tab when it's released anywhere on the tab. The
  // strip can slide under a held button (a tab closing or opening next to it), which moved the
  // release onto the title, and the click then went to the tab instead of the ✕.
  let closePressed = false;
  let closedByPress = false;
  el.addEventListener('pointerdown', (e) => { closePressed = e.button === 0 && Boolean(e.target.closest('.tab-close')); });
  el.addEventListener('pointerup', (e) => {
    if (!closePressed || e.button !== 0) return;
    closePressed = false;
    closedByPress = true; // the click that follows is this close, not a tab switch
    setTimeout(() => { closedByPress = false; }, 0);
    holdTabWidths();
    window.browser.closeTab(id);
  });
  el.addEventListener('pointerleave', () => { closePressed = false; });
  close.onclick = (e) => { e.stopPropagation(); if (e.detail === 0) window.browser.closeTab(id); }; // detail 0: Enter/Space
  // [ai manners] a tab the AI opened: a small sparkle on its favicon's corner (updateTabEl; styles.css .tab-ai-mark)
  const aiMark = Object.assign(document.createElement('span'), { className: 'tab-ai-mark' });
  aiMark.setAttribute('aria-hidden', 'true');
  aiMark.innerHTML = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1l1.2 3.8L11 6 7.2 7.2 6 11 4.8 7.2 1 6l3.8-1.2z"/></svg>';
  // [ai off-tab] a tab the user keeps the AI from acting on: a small shield after the title (styles.css .tab-off-mark)
  const offMark = Object.assign(document.createElement('span'), { className: 'tab-off-mark' });
  offMark.setAttribute('aria-hidden', 'true');
  offMark.innerHTML = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1 10 2.4v3c0 2.3-1.6 3.9-4 5-2.4-1.1-4-2.7-4-5v-3Z"/><path class="off-spark" d="M6 3.7l.5 1.4 1.4.5-1.4.5L6 7.5l-.5-1.4-1.4-.5 1.4-.5Z"/></svg>';
  inner.append(globeIcon(), aiMark, chatMark, title, offMark, close); // (aiMark sits right after the icon: it is drawn over the icon's corner)
  el.append(inner);
  el.onclick = (e) => { if (!suppressClick && !closedByPress) clickTab(e, id); };
  // A middle press would otherwise start Chromium's autoscroll, which swallows the auxclick.
  el.onmousedown = (e) => { if (e.button === 1) e.preventDefault(); };
  el.onauxclick = (e) => { if (e.button === 1) { holdTabWidths(); window.browser.closeTab(id); } };
  el.oncontextmenu = (e) => { e.preventDefault(); window.browser.tabMenu(id, { x: e.clientX, y: e.clientY }); };
  el.addEventListener('pointerdown', (e) => startTabDrag(e, el, id));
  el.addEventListener('pointermove', moveTabDrag);
  el.addEventListener('pointerup', endTabDrag);
  el.addEventListener('pointercancel', endTabDrag);
  return el;
}

// A tab's favicon: the page's candidates in turn, falling through to the next when one doesn't load
// (a page may list a missing icon next to a good one). When none loads, the globe stands in and the
// icons are tried once more a little later, since a failure may be a passing one (a server error,
// the network dropping for a moment); an <img> that failed would otherwise stay a globe for good.
const FAVICON_RETRY_MS = 3000;
function faviconImg(el, key, urls, retried = false, fallback = globeIcon) {
  const img = document.createElement('img');
  img.className = 'tab-favicon';
  let i = 0;
  img.onerror = () => {
    if (++i < urls.length) { img.src = urls[i]; return; }
    const globe = fallback();
    img.replaceWith(globe);
    if (retried) return;
    setTimeout(() => {
      // Only if the tab still wants these icons and still shows the globe that replaced them.
      if (el.dataset.icon !== key || !globe.isConnected) return;
      const again = faviconImg(el, key, urls, true, fallback);
      // Swapped in only once it has loaded, so a second failure doesn't flash an empty image.
      again.addEventListener('load', () => { if (el.dataset.icon === key && globe.isConnected) globe.replaceWith(again); }, { once: true });
    }, FAVICON_RETRY_MS);
  };
  img.src = urls[0];
  return img;
}

// [chat per tab] The glyph for each state (styles.css .tab-chat-mark): a spinner, a ring, a check, an exclamation mark.
const CHAT_MARKS = {
  running: '<svg viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4.5" fill="none" stroke="currentColor" stroke-opacity="0.35" stroke-width="2"/><path class="cm-spin" d="M6 1.5a4.5 4.5 0 0 1 4.5 4.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><g class="cm-still"><circle cx="6" cy="6" r="4.5" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="6" cy="6" r="2" fill="currentColor"/></g></svg>',
  waiting: '<svg viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4.5" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
  done: '<svg viewBox="0 0 12 12" aria-hidden="true"><circle class="cm-on" cx="6" cy="6" r="6"/><path class="cm-glyph" d="M3.4 6.2l1.8 1.8 3.4-3.8"/></svg>',
  approval: '<svg viewBox="0 0 12 12" aria-hidden="true"><circle class="cm-on" cx="6" cy="6" r="6"/><path class="cm-glyph" d="M6 3v3.4M6 8.7v.1"/></svg>',
};
function updateTabEl(el, tab, group, activeId) {
  const active = tab.id === activeId;
  el.className = 'tab' + (heldTab?.ids.includes(tab.id) ? ' held' : '') + (drag?.handed && !drag.single && drag.group?.includes(tab.id) ? ' handed' : '') + (active ? ' active' : '') + (group ? ' grouped' : '') + (tab.sleeping ? ' sleeping' : '') + (tab.pinned ? ' pinned' : '') + (tab.alert ? ' alert' : '') + (tab.aiReading ? ' ai-reading' : '') + (tab.aiActing ? ' ai-acting' : '') + (tab.chat ? ` chat-${tab.chat}` : '')
    + (selectedTabs.has(tab.id) && !active ? ' selected' : '') + (arriving.has(tab.id) ? ' arriving' : '');
  if (group) el.style.setProperty('--group-color', `var(--g-${group.color})`);
  else el.style.removeProperty('--group-color');
  el.setAttribute('aria-selected', String(active));
  // No title tooltip: the hover card (below) shows the title, as in Chrome, and the two would overlap.
  const chatNote = tab.chat ? { running: t('tabs.chat.running'), waiting: t('tabs.chat.waiting'), approval: t('tabs.chat.approval'), done: t('tabs.chat.done') }[tab.chat] : '';
  // The tab's state is part of its name, not only a look: pinned, asleep, muted or playing sound, then the chat and AI notes.
  const stateNote = [tab.pinned ? t('tabs.state.pinned') : '', tab.sleeping ? t('tabs.state.sleeping') : '', tab.split ? t('tabs.state.split') : '', tab.muted ? t('tabs.state.muted') : tab.audible ? t('tabs.state.playing') : ''].filter(Boolean);
  el.setAttribute('aria-label', [tab.aiActing ? t('tabs.aiActing', { title: tab.title }) : tab.aiReading ? t('tabs.aiReading', { title: tab.title }) : tab.title, ...stateNote, chatNote, tab.aiOpened || tab.openedByApp ? openedNote(tab) : '', tab.aiKeepOff ? t('tabs.aiKeptOff') : '', tab.account?.name].filter(Boolean).join(', '));
  if (tab.audible || tab.muted) el.setAttribute('aria-keyshortcuts', 'M'); else el.removeAttribute('aria-keyshortcuts'); // the strip's M key (below) mutes or unmutes it
  el.classList.toggle('ai-opened', Boolean(tab.aiOpened || tab.openedByApp)); // [ai manners] (an outside app's tab is marked the same way)
  el.classList.toggle('ai-kept-off', Boolean(tab.aiKeepOff)); // [ai off-tab]
  el.classList.toggle('split-left', tab.split === 'left'); // [split view] a pair is drawn as joined tabs
  el.classList.toggle('split-right', tab.split === 'right');
  el.classList.toggle('acct', Boolean(tab.account)); // [account tabs] its account's color, as a short line (styles.css); the name is in its label
  if (tab.account) el.style.setProperty('--acct', tab.account.color);
  else el.style.removeProperty('--acct');
  el.dataset.chat = tab.chat || '';
  const chatMark = el.querySelector('.tab-chat-mark');
  if (chatMark && chatMark.dataset.state !== (tab.chat || '')) {
    chatMark.dataset.state = tab.chat || '';
    chatMark.className = `tab-chat-mark${tab.chat ? ` ${tab.chat === 'approval' ? 'needs-ok' : tab.chat}` : ''}`;
    chatMark.innerHTML = CHAT_MARKS[tab.chat] || '';
  }
  // The icon is only swapped when it changes: a new <img> on every update restarted its fade-in.
  const favicons = tab.favicons?.length ? tab.favicons : tab.favicon ? [tab.favicon] : [];
  const monoHost = tab.page || tab.fileKind ? '' : siteHostOf(tab.url);
  const fallbackIcon = () => (monoHost ? monogramIcon(monoHost) : globeIcon(tab.page || fileIcon(tab)));
  const iconKey = tab.loading || tab.aiReading ? 'loading' : favicons.length && !tab.error ? `img:${favicons.join(' ')}` : `page:${tab.page || fileIcon(tab) || ''}:${monoHost}`;
  if (el.dataset.icon !== iconKey) {
    el.dataset.icon = iconKey;
    let icon;
    if (tab.loading || tab.aiReading) {
      icon = document.createElement('span');
      icon.className = 'tab-favicon spinner';
    } else if (favicons.length && !tab.error) {
      icon = faviconImg(el, iconKey, favicons, false, fallbackIcon);
    } else {
      icon = fallbackIcon();
    }
    el.querySelector('.tab-favicon').replaceWith(icon);
  }
  const title = el.querySelector('.tab-title');
  if (title.textContent !== tab.title) title.textContent = tab.title;
  el.querySelector('.tab-close').setAttribute('aria-label', t('tabs.close', { title: tab.title }));
  if (typeof updateTabAudio === 'function') updateTabAudio(el, tab); // tab-search.js: the speaker button
  return el;
}

// A press anywhere on the strip (a tab, its ✕, a middle-click, a group label) holds tab updates
// until it's released and its click has landed, the same way a drag does.
let stripPressed = false;
let stripPressTimer = 0;
function releaseStrip() {
  if (!stripPressed) return;
  clearTimeout(stripPressTimer);
  setTimeout(() => { // after the click that follows pointerup
    stripPressed = false;
    if (pendingState && !drag && renamingGroup === null) {
      const held = pendingState;
      pendingState = null;
      renderTabsNow(held);
    }
  }, 0);
}
$('tabs').addEventListener('pointerdown', () => {
  stripPressed = true;
  lastLayoutSig = null; // a press can become a drag that moves tabs: the next update measures

  clearTimeout(stripPressTimer);
  stripPressTimer = setTimeout(releaseStrip, 4000); // a release that never arrives can't freeze the strip
}, true);
window.addEventListener('pointerup', releaseStrip, true);
window.addEventListener('pointercancel', releaseStrip, true);
window.addEventListener('blur', releaseStrip);

// Tabs past the strip's width: its scrollbar is hidden, so a mouse wheel scrolls it sideways, and
// a fade at either edge shows there is more that way.
function updateOverflow() {
  const strip = $('tabs');
  const max = strip.scrollWidth - strip.clientWidth;
  strip.classList.toggle('more-left', max > 1 && strip.scrollLeft > 1);
  strip.classList.toggle('more-right', max > 1 && strip.scrollLeft < max - 1);
}
$('tabs').addEventListener('scroll', updateOverflow, { passive: true });
$('tabs').addEventListener('wheel', (e) => {
  const strip = $('tabs');
  if (strip.scrollWidth <= strip.clientWidth) return;
  const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
  if (!delta) return;
  e.preventDefault();
  strip.scrollLeft += e.deltaMode === 1 ? delta * 40 : delta; // line-based wheels report lines, not pixels
}, { passive: false });
// A strip that gets narrower (the window shrinks, a button appears beside it) can leave the tab in front scrolled out
// of sight, with nothing to show where it went; it comes back into view, but only when it was visible before, so a strip
// the user scrolled away on purpose stays put.
let stripWidth = 0;
let activeWasVisible = true;
$('tabs').addEventListener('scroll', () => { activeWasVisible = activeTabVisible(); }, { passive: true });
function activeTabVisible() {
  const strip = $('tabs');
  const el = strip.querySelector('.tab.active');
  if (!el) return true;
  const s = strip.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  return r.left >= s.left - 1 && r.right <= s.right + 1;
}
new ResizeObserver(() => {
  updateOverflow();
  const width = $('tabs').clientWidth;
  const shrank = stripWidth && width < stripWidth - 1;
  stripWidth = width;
  if (shrank && activeWasVisible && !activeTabVisible()) $('tabs').querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  activeWasVisible = activeTabVisible();
}).observe($('tabs'));

function startRename(groupId) {
  const label = $('tabs').querySelector(`.group-label[data-group="${groupId}"]`);
  const group = lastTabState?.groups?.find((g) => g.id === groupId);
  if (!label || !group) return;
  renamingGroup = groupId;
  const input = Object.assign(document.createElement('input'), { value: group.name, maxLength: 40 });
  input.setAttribute('aria-label', t('tabs.group.name'));
  label.querySelector('.group-name').replaceWith(input);
  label.onclick = null;
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    renamingGroup = null;
    const name = save && input.value.trim() ? input.value.trim() : group.name;
    window.browser.renameGroup(groupId, name);
    // The label is kept across updates now, so it gets its name and click back here.
    input.replaceWith(Object.assign(document.createElement('span'), { className: 'group-name', textContent: name }));
    label.onclick = () => window.browser.toggleGroup(groupId);
    if (pendingState) {
      const held = pendingState;
      pendingState = null;
      renderTabsNow(held);
    }
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !isImeEnter(e)) { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('click', (e) => e.stopPropagation());
  input.focus();
  input.select();
}
window.browser.onRenameGroup?.((groupId) => requestAnimationFrame(() => startRename(groupId)));

// ---------- tab strip keyboard (the WAI-ARIA tabs pattern) ----------
// The strip is one stop in the Tab order: the tab you last moved to there, else the active tab
// (roving tabindex). Left/Right/Home/End move between tabs and group labels, Enter or Space opens
// the tab, Delete closes it; Ctrl+Shift+PageUp/PageDown (main.js) moves the active tab. Focus only
// moves here: opening a tab stays a separate, deliberate key, as the pattern's manual activation.

let stripFocusId = null; // data-id of the tab or group label keyboard focus is on, while it's in the strip

const stripItems = () => [...$('tabs').querySelectorAll('.tab:not(.tab-ghost), .group-label')];

function syncTabStripKeyboard() {
  const items = stripItems();
  const current = items.find((el) => el.dataset.id === stripFocusId) || items.find((el) => el.classList.contains('active')) || items[0];
  for (const el of items) el.tabIndex = el === current ? 0 : -1;
  for (const close of $('tabs').querySelectorAll('.tab-close')) close.tabIndex = -1; // Delete closes; one stop per tab
  // A tab moved while focused (Ctrl+Shift+PageUp, a reorder) is re-inserted, which drops focus.
  if (stripFocusId !== null && current && document.activeElement === document.body) current.focus({ preventScroll: true });
}

function focusStripItem(el) {
  if (!el) return;
  stripFocusId = el.dataset.id;
  syncTabStripKeyboard();
  el.focus();
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

$('tabs').addEventListener('focusin', (e) => {
  const el = e.target.closest('.tab, .group-label');
  if (!el) return;
  stripFocusId = el.dataset.id;
  syncTabStripKeyboard();
});
$('tabs').addEventListener('focusout', (e) => {
  if ($('tabs').contains(e.relatedTarget)) return;
  // Leaving for good (not a re-insert, which blurs to <body> for a moment): back to the active tab.
  setTimeout(() => {
    if ($('tabs').contains(document.activeElement) || document.activeElement === document.body) return;
    stripFocusId = null;
    syncTabStripKeyboard();
  });
});
$('tabs').addEventListener('keydown', (e) => {
  const el = e.target.closest?.('.tab, .group-label');
  if (!el || e.target.tagName === 'INPUT' || e.altKey || e.ctrlKey || e.metaKey) return;
  const items = stripItems();
  const i = items.indexOf(el);
  const isTab = el.classList.contains('tab');
  const id = Number(el.dataset.id);
  const step = { ArrowRight: 1, ArrowLeft: -1, ...(sideTabsOn() ? { ArrowDown: 1, ArrowUp: -1 } : {}) }[e.key]; // (the side list also steps with Up and Down)
  if (step) focusStripItem(items[(i + step + items.length) % items.length]);
  else if (e.key === 'Home') focusStripItem(items[0]);
  else if (e.key === 'End') focusStripItem(items[items.length - 1]);
  else if (isTab && (e.key === 'Enter' || e.key === ' ')) window.browser.switchTab(id, true);
  else if (isTab && (e.key === 'm' || e.key === 'M') && el.querySelector('.tab-audio')) window.browser.toggleMute(id); // the speaker button isn't a stop of its own
  else if (isTab && e.key === 'Delete') {
    const next = items[i + 1] || items[i - 1];
    if (next) focusStripItem(next);
    window.browser.closeTab(id);
  } else return;
  e.preventDefault();
});

// ---------- multi-select (Chrome) ----------
// Shift+click selects the run of tabs from the anchor (the tab last clicked, else the active tab) to
// the clicked one; Ctrl+click (Cmd+click on macOS) adds a tab to the selection or takes it out. The
// clicked tab becomes the active one, as in Chrome, and a plain click (or switching tabs any other
// way, to a tab outside the selection) ends it. Main hears the selection (setTabSelection) so the
// tab menu and Ctrl+W can act on all of it; until it listens, the selection is only shown.

let selectionAnchor = null;
const isMac = navigator.platform.startsWith('Mac');
const stripOrder = () => [...$('tabs').querySelectorAll('.tab:not(.tab-ghost)')].map((el) => Number(el.dataset.id));

function setSelection(ids) {
  const next = new Set(ids.length > 1 ? ids : []);
  if (next.size === selectedTabs.size && [...next].every((id) => selectedTabs.has(id))) return;
  selectedTabs = next;
  const activeId = lastTabState?.activeId;
  for (const el of $('tabs').querySelectorAll('.tab:not(.tab-ghost)')) {
    const id = Number(el.dataset.id);
    el.classList.toggle('selected', selectedTabs.has(id) && id !== activeId);
  }
  window.browser.setTabSelection?.([...selectedTabs]);
}

function clickTab(e, id) {
  const r = window.tabSelection.selectionAfterClick({
    order: stripOrder(), selected: [...selectedTabs], anchorId: selectionAnchor, activeId: lastTabState?.activeId, id,
    shift: e.shiftKey, toggle: isMac ? e.metaKey : e.ctrlKey,
  });
  selectionAnchor = r.anchor;
  setSelection(r.selection);
  if (r.activate != null) { window.browser.switchTab(r.activate, true); showActiveNow(r.activate); }
}
// The strip answers the click at once; main's state, a moment later, confirms it (or puts the highlight back where the switch did not happen).
function showActiveNow(id) {
  for (const el of $('tabs').querySelectorAll('.tab:not(.tab-ghost)')) el.classList.toggle('active', Number(el.dataset.id) === id);
  placeIndicator(!motionReduced());
}

// Escape ends the selection (when the strip, not a page, has the keyboard).
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && selectedTabs.size && !drag) setSelection([]);
});

// Tabs that closed leave the selection; so does everything, when another tab becomes active some
// other way (the keyboard, a link opening a tab, the tab search).
function pruneSelection(state) {
  if (!selectedTabs.size) return;
  const ids = new Set(state.tabs.map((tab) => tab.id));
  const kept = [...selectedTabs].filter((id) => ids.has(id));
  setSelection(kept.includes(state.activeId) ? kept : []);
}

// ---------- tab hover cards (Chrome) ----------
// Resting on a tab for a moment shows its title and site in a card under it; while one is up,
// moving along the strip carries it from tab to tab at once. A press, a drag, a scroll or leaving
// the strip puts it away. The page view is a native view drawn over this document, so the card has
// to fit in the toolbar row under the strip: the title gets one line here, where Chrome gives two.

const HOVER_CARD_DELAY_MS = 500;
const HOVER_CARD_WARM_MS = 300; // back on the strip within this long: the next card shows at once
let hoverCardEl = null;
let hoverCardTab = null; // the tab element the card is for (or is waiting to show for)
let hoverCardTimer = 0;
let hoverCardWarmUntil = 0;
let hoverCardPressed = null; // a tab pressed while hovered: no card for it until the pointer leaves it

function hoverCardHost(url) {
  if (!url) return '';
  try {
    const u = new URL(url);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.host.replace(/^www\./, '');
    if (u.protocol === 'file:') return decodeURIComponent(u.pathname);
    return `${u.protocol}//${u.host}`; // lumen://settings and the like
  } catch {
    return url;
  }
}

function fillHoverCard(el) {
  const tab = lastTabState?.tabs.find((x) => String(x.id) === el.dataset.id);
  if (!tab) return false;
  hoverCardEl.querySelector('.hover-card-title').textContent = tab.title;
  const host = hoverCardHost(tab.url);
  const hostEl = hoverCardEl.querySelector('.hover-card-host');
  hostEl.textContent = tab.isolated && host ? t('tabs.isolatedHost', { host }) : host; // opened by the AI in its own empty session
  if (tab.aiOpened || tab.openedByApp) hostEl.textContent = [hostEl.textContent, openedNote(tab)].filter(Boolean).join(' · '); // [ai manners]
  if (tab.aiKeepOff) hostEl.textContent = [hostEl.textContent, t('tabs.aiKeptOff')].filter(Boolean).join(' · '); // [ai off-tab]
  if (tab.sleeping) hostEl.textContent = [hostEl.textContent, t('tabs.sleepingHover'), tab.freedMb > 0 ? t('tabs.freedHover', { mb: tab.freedMb }) : ''].filter(Boolean).join(' · '); // asleep: the card says how to wake it, and about how much memory it freed (Settings → Tabs and browsing > Page unloading)
  hostEl.hidden = !host && !tab.aiOpened && !tab.openedByApp && !tab.aiKeepOff && !tab.sleeping;
  return true;
}

function placeHoverCard(el) {
  const r = el.getBoundingClientRect();
  const width = hoverCardEl.offsetWidth;
  const x = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
  // Under the tab, but never past the top of the page view, which would cover it.
  const y = Math.min(r.bottom + 4, viewport.getBoundingClientRect().top - hoverCardEl.offsetHeight - 2);
  hoverCardEl.style.left = `${Math.round(x)}px`;
  hoverCardEl.style.top = `${Math.round(y)}px`;
  return Math.round(y) - r.bottom; // the gap under the tab
}

function showHoverCard(el) {
  if (!hoverCardEl) {
    hoverCardEl = Object.assign(document.createElement('div'), { className: 'tab-hover-card', hidden: true });
    hoverCardEl.setAttribute('aria-hidden', 'true'); // the tab's own label already says all this
    hoverCardEl.append(Object.assign(document.createElement('div'), { className: 'hover-card-title' }), Object.assign(document.createElement('div'), { className: 'hover-card-host' }));
    document.body.append(hoverCardEl);
  }
  if (!el.isConnected || !fillHoverCard(el)) return;
  const moving = !hoverCardEl.hidden;
  hoverCardEl.classList.toggle('moving', moving && !motionReduced()); // slides along the strip
  hoverCardEl.hidden = false;
  const gap = placeHoverCard(el);
  // (it drops in from no higher than the gap above it, so it never covers the tab on the way)
  if (!moving) hoverCardEl.animate(motionReduced() ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: `translateY(-${Math.max(0, Math.min(3, Math.floor(gap)))}px)` }, { opacity: 1, transform: 'none' }], { duration: 150, easing: 'ease-out' });
}

function hideHoverCard() {
  clearTimeout(hoverCardTimer);
  if (hoverCardEl && !hoverCardEl.hidden) {
    hoverCardEl.hidden = true;
    hoverCardWarmUntil = Date.now() + HOVER_CARD_WARM_MS;
  }
  hoverCardTab = null;
}

function hoverTab(el) {
  if (sideTabsOn()) return; // (the list shows the titles; a card would sit under the page view)
  if (el === hoverCardTab || drag?.moved || renamingGroup !== null) return;
  if (el !== hoverCardPressed) hoverCardPressed = null;
  if (hoverCardPressed) return;
  const shown = hoverCardEl && !hoverCardEl.hidden;
  clearTimeout(hoverCardTimer);
  hoverCardTab = el;
  if (shown || Date.now() < hoverCardWarmUntil) showHoverCard(el);
  else hoverCardTimer = setTimeout(() => { if (hoverCardTab === el) showHoverCard(el); }, HOVER_CARD_DELAY_MS);
}

// After a strip update: the card follows its tab's new title and place, or goes with the tab.
function updateHoverCard() {
  if (!hoverCardTab) return;
  if (!hoverCardTab.isConnected) { hideHoverCard(); return; }
  if (hoverCardEl && !hoverCardEl.hidden) {
    hoverCardEl.classList.remove('moving');
    if (fillHoverCard(hoverCardTab)) placeHoverCard(hoverCardTab);
    else hideHoverCard();
  }
}

$('tabs').addEventListener('pointerover', (e) => {
  if (e.pointerType === 'touch') return;
  const el = e.target.closest('.tab');
  // Over the speaker, its own tooltip says what a click does; the card would sit on top of it.
  if (!el || e.target.closest('.tab-audio')) { if (hoverCardTab) hideHoverCard(); return; }
  hoverTab(el);
});
$('tabs').addEventListener('pointerleave', () => { hoverCardPressed = null; hideHoverCard(); });
// Keyboard focus shows the card too (only :focus-visible: a click's focus is not a request for it), and leaving the strip's tab hides it.
$('tabs').addEventListener('focusin', (e) => { const el = e.target.closest?.('.tab'); if (el && e.target === el && el.matches(':focus-visible')) hoverTab(el); });
$('tabs').addEventListener('focusout', (e) => { if (e.target.closest?.('.tab') && !$('tabs').contains(e.relatedTarget)) hideHoverCard(); });
$('tabs').addEventListener('pointerdown', (e) => { hoverCardPressed = e.target.closest('.tab'); hideHoverCard(); }, true);
$('tabs').addEventListener('scroll', hideHoverCard, { passive: true });

// ---------- waking a sleeping tab ahead of the click (main.js, features/tab-wake.js) ----------
// The pointer resting on a sleeping tab (150 ms, timed in main) or pressing it starts the page loading; leaving first cancels. On a loaded tab
// the same two messages keep its renderer out of the operating system's background state for the click that follows (main.js, features/tab-ready.js).
let wakeHoverId = null;
const sleepingTabOf = (target) => { const el = target.closest?.('.tab'); return el && !el.classList.contains('active') ? Number(el.dataset.id) : null; };
$('tabs').addEventListener('pointerover', (e) => {
  if (e.pointerType === 'touch') return;
  const id = sleepingTabOf(e.target);
  if (id === wakeHoverId) return;
  if (wakeHoverId != null) window.browser.tabHover?.(wakeHoverId, false);
  wakeHoverId = id;
  if (id != null) window.browser.tabHover?.(id, true);
});
$('tabs').addEventListener('pointerleave', () => { if (wakeHoverId != null) window.browser.tabHover?.(wakeHoverId, false); wakeHoverId = null; });
$('tabs').addEventListener('pointerdown', (e) => { if (e.button !== 0) return; const id = sleepingTabOf(e.target); if (id != null) window.browser.tabDown?.(id); }, true);

// Backstop for a leave that isn't reported (the window-drag area around the strip takes the mouse).
document.addEventListener('pointermove', (e) => { if (hoverCardTab && !$('tabs').contains(e.target)) hideHoverCard(); }, { passive: true });
window.addEventListener('blur', hideHoverCard);
window.addEventListener('resize', hideHoverCard);

// ---------- closing tabs in a row (Chrome) ----------
// A tab closed with its ✕ (or a middle-click) leaves the other tabs at the widths they had until the
// pointer leaves the strip: the next tab slides in under the pointer, its ✕ where the last one was,
// so a run of tabs can be closed by clicking in one place. Then they widen into the freed room.

let widthsHeld = false;
let widthsFrame = 0;

function holdTabWidths() {
  if (sideTabsOn()) return; // (rows are the list's full width: nothing widens into a gap)
  for (const el of $('tabs').querySelectorAll('.tab:not(.pinned):not(.tab-ghost)')) el.style.flex = `0 0 ${getComputedStyle(el).width}`;
  widthsHeld = true;
}

function releaseTabWidths(animate = !motionReduced()) {
  if (!widthsHeld) return;
  widthsHeld = false;
  const strip = $('tabs');
  cancelAnimationFrame(widthsFrame);
  strip.classList.toggle('reflowing', animate);
  for (const el of strip.querySelectorAll('.tab')) el.style.flex = '';
  if (!animate) { placeIndicator(false); updateOverflow(); return; }
  // The active tab's surface is placed from layout, so it follows the tabs while they widen.
  const end = performance.now() + 460;
  const follow = (now) => {
    placeIndicator(false);
    if (now < end) { widthsFrame = requestAnimationFrame(follow); return; }
    strip.classList.remove('reflowing');
    placeIndicator(false);
    updateOverflow();
  };
  widthsFrame = requestAnimationFrame(follow);
}
$('tabs').addEventListener('pointerleave', () => releaseTabWidths());
document.addEventListener('pointermove', (e) => { if (widthsHeld && !$('tabs').contains(e.target)) releaseTabWidths(); }, { passive: true });
window.addEventListener('resize', () => releaseTabWidths(false));

const organizeBtn = $('organize-tabs');
// busy: true (grouping on this computer), 'refine' (the groups are shown, the AI is refining them: a click cancels), false.
const showOrganizing = (busy) => {
  organizeBtn.classList.toggle('busy', Boolean(busy));
  organizeBtn.disabled = busy === true;
  organizeBtn.querySelector('span').textContent = busy === 'refine' ? t('tabs.refining') : busy ? t('tabs.organizing') : t('tabs.organize');
};
// The click shows "Organizing…" (and disables the button) at once, not after main's round trip: no dead click, no double trigger.
// While the AI refines, a click cancels (main decides); main's own 'organizing' messages then take over.
let organizeGroupsBefore = null; // the groups there were when Organize was clicked: the ones after it that are not in it are the new ones (the toast names them)
organizeBtn.onclick = () => {
  if (organizeBtn.disabled) return;
  organizeGroupsBefore = new Set(((queuedTabState || lastTabState)?.groups || []).map((g) => g.id));
  if (!organizeBtn.classList.contains('busy')) showOrganizing(true);
  window.browser.organizeTabs();
};
window.browser.onOrganizing?.(showOrganizing);
// [gpu health] main (features/gpu-health.js): the GPU is recovering from a driver reset or a display change. For a few seconds nothing is
// captured for the sidebar (it changes without a slide: applyStill) and the new-tab effects pause (those run in the page; main tells them).
let gpuCalm = false;
window.browser.onGpuCalm?.((on) => { gpuCalm = Boolean(on); document.documentElement.toggleAttribute('data-gpu-calm', gpuCalm); window.setBackdropCalm?.(gpuCalm); });
// The one-time notice: a reset left Lumen drawing in software. It has a Restart button (never an automatic restart); same note as Organize's.
window.browser.onGpuLost?.(() => { if (snapshot) thawPage(); });
const showGpuNote = (info) => {
  const safe = info?.kind === 'safe'; // this session started in safe drawing: a strip says so, with a way back to normal
  const unstable = info?.kind === 'unstable'; // the driver keeps failing: offer safe drawing mode (this run only) instead of a plain restart
  const old = document.querySelector('.gpu-note');
  if (old && !safe && old.dataset.kind !== 'safe' && (old.dataset.kind === 'unstable' || !unstable)) return;
  if (old && safe) return;
  old?.remove();
  const note = Object.assign(document.createElement('div'), { className: 'organize-note gpu-note', role: 'status' });
  const words = Object.assign(document.createElement('span'), { className: 'organize-note-text gpu-note-text', textContent: t(safe ? 'gpu.safeOn' : unstable ? 'gpu.unstable' : 'gpu.softwareMode') });
  note.title = words.textContent;
  note.dataset.kind = safe ? 'safe' : unstable ? 'unstable' : 'software';
  const restart = Object.assign(document.createElement('button'), { textContent: t(safe ? 'gpu.safeOff' : unstable ? 'gpu.safeMode' : 'gpu.restart'), title: t(safe ? 'gpu.safeOff.title' : unstable ? 'gpu.safeMode.title' : 'gpu.restart.title'), onclick: () => { restart.disabled = true; window.browser.gpuRestart(unstable); } });
  const dismiss = Object.assign(document.createElement('button'), { textContent: '×', title: t('gpu.dismiss'), onclick: () => note.remove() });
  dismiss.setAttribute('aria-label', t('gpu.dismiss'));
  note.append(words, restart, dismiss);
  (document.querySelector('.organize-note') ? document.querySelector('.organize-note') : organizeBtn).after(note);
};
window.browser.onGpuNote?.(showGpuNote);
window.lumenPrefs?.get().then((p) => { if (p?.safeDrawing) showGpuNote({ kind: 'safe' }); }).catch(() => {}); // (a safe-drawing session says so once the UI is up; Restart normally drops the flag)
// "Organized (no AI needed)", "Grouped your loose tabs while you were away": a short note with Undo.
window.browser.onOrganizeNote?.(({ text, undo, ttl, undoLabel, undoTitle, aiUndo, chatNote, phoneNote }) => {
  document.querySelector('.organize-note')?.remove();
  const note = Object.assign(document.createElement('div'), { className: 'organize-note', role: 'status' });
  const words = Object.assign(document.createElement('span'), { className: 'organize-note-text', textContent: text });
  note.append(words);
  // An organize's note says what it made: "Organized: Nursing, Maui trip, Recipes +3 · 6 loose" (names clipped by the CSS to fit; the full text is the tooltip).
  if (undo && !undoLabel) {
    const summary = () => {
      const state = queuedTabState || lastTabState;
      if (!state || !(state.groups || []).length) return;
      const before = organizeGroupsBefore;
      const all = state.groups;
      const fresh = before ? all.filter((g) => !before.has(g.id)) : all;
      const names = (fresh.length ? fresh : all).map((g) => g.name).filter(Boolean);
      const said = /(\d+) tabs? left loose/.exec(text); // main counts the tabs it could have grouped (not the new-tab page, say)
      const loose = said ? Number(said[1]) : state.tabs.filter((x) => !x.groupId && !x.pinned).length;
      const lead = /^Grouped/.test(text) ? 'Grouped' : t('organize.local');
      const looseWord = t('organize.noteLoose', { count: loose });
      // "Organized: Nursing, Maui trip +3 · 6 loose": at most two names, whole (a name that does not fit is dropped into "+N", never cut mid-word);
      // only the names part ever clips (an ellipsis, for one name wider than the toast), so the "+N", the loose count and Undo always show.
      const part = (cls, text) => Object.assign(document.createElement('span'), { className: cls, textContent: text });
      const build = (count) => {
        const shown = names.slice(0, count);
        const rest = names.length - shown.length;
        words.replaceChildren(part('organize-note-lead', `${lead}: `), part('organize-note-names', shown.join(', ')), ...(rest ? [part('organize-note-more', ` +${rest}`)] : []), ...(loose ? [part('organize-note-loose', ` · ${looseWord === 'organize.noteLoose' ? `${loose} loose` : looseWord}`)] : []));
      };
      const fit = () => {
        for (let count = Math.min(2, names.length); count >= 1; count--) {
          build(count);
          const box = words.querySelector('.organize-note-names');
          if (!note.isConnected || box.scrollWidth <= box.clientWidth + 1) return; // fits (or not on screen yet: measured again once it is)
        }
      };
      build(Math.min(2, names.length));
      summary.fit = fit;
      note.title = `${text}\n${names.join(', ')}`; // the full list, and what main said (which says whether an AI helped)
    };
    summary();
    requestAnimationFrame(() => { if (note.isConnected) summary.fit?.(); }); // measured once it is in the strip
    setTimeout(() => { if (note.isConnected) { summary(); summary.fit?.(); } }, 200); // the tab state with the new groups may arrive just after the note
  }
  if (undo) {
    note.append(Object.assign(document.createElement('button'), { textContent: undoLabel || t('organize.undo'), ...(undoTitle ? { title: undoTitle } : {}), onclick: () => { if (chatNote) window.browser.openChatNote?.(chatNote); else if (phoneNote) window.browser.phoneNoteAction?.(phoneNote); else if (aiUndo) window.browser.undoAiClose?.(aiUndo); else window.browser.undoOrganize(); note.remove(); } })); // ([ai manners] a close of the AI's tabs undoes itself) // (a merge's note brings its own wording)
  }
  organizeBtn.after(note); // in the strip's own row: web pages cover everything below it
  // The note stays while the pointer is over it or focus is inside (someone reading it or reaching for Undo); the clock resumes after, with at least 2 s left.
  let left = Number.isFinite(ttl) ? ttl : 9000; // main's undo window is the same length as the note's life
  let timer = 0, armedAt = 0, hovered = false, focused = false;
  const arm = () => { armedAt = Date.now(); timer = setTimeout(() => note.remove(), left); };
  const sync = () => {
    if (hovered || focused) { if (timer) { clearTimeout(timer); timer = 0; left = Math.max(2000, left - (Date.now() - armedAt)); } } else if (!timer && note.isConnected) arm();
  };
  note.addEventListener('pointerenter', () => { hovered = true; sync(); });
  note.addEventListener('pointerleave', () => { hovered = false; sync(); });
  note.addEventListener('focusin', () => { focused = true; sync(); });
  note.addEventListener('focusout', (e) => { if (!note.contains(e.relatedTarget)) { focused = false; sync(); } });
  arm();
});

// State pushes arrive in bursts (a page loading fires title, favicon and loading updates back to back):
// they are coalesced into one render per frame, the latest state winning.
let queuedTabState = null;
let tabsFrame = 0;
function renderTabs(state) {
  queuedTabState = state;
  if (tabsFrame) return;
  tabsFrame = requestAnimationFrame(() => {
    tabsFrame = 0;
    const next = queuedTabState;
    queuedTabState = null;
    if (next) renderTabsNow(next);
  });
}
// What decides where tabs sit and how wide they are. While it is unchanged, an update is only titles,
// icons, loading flags and the like: those are patched in place, with no measuring and no FLIP.
let lastLayoutSig = null;
function layoutSig(state) {
  const groups = (state.groups || []).map((g) => `${g.id}:${g.name}:${g.color}:${g.collapsed ? 1 : 0}`).join('|');
  const tabs = state.tabs.map((x) => `${x.id}.${x.groupId || 0}.${x.pinned ? 1 : 0}.${x.audible || x.muted ? 1 : 0}.${x.sleeping ? 1 : 0}.${aiHiddenTab(x, state) ? 1 : 0}.${x.aiShown ? 1 : 0}.${x.split || 0}`).join(',');
  return `${state.activeId}#${groups}#${tabs}`;
}

// [ai manners] The sidebar's toggle (ui-prefs.js sets window.lumenHideAiTabs): the tabs the AI opened are left out of the strip, except the one
// in front (and one being dragged), and one playing sound (its speaker button would vanish), so nothing you are using vanishes. They stay open; the toggle shows how many are out of sight.
function aiHiddenTab(tab, state) {
  // [job runs] an automation's tab the user hasn't opened (main.js runTabHidden) is off the strip whatever the toggle says
  if (tab.runTab && !tab.audible && tab.id !== state.activeId && drag?.id !== tab.id && !drag?.group?.includes(tab.id)) return true;
  return window.lumenHideAiTabs === true && Boolean(tab.aiOpened) && !tab.aiForUser && !tab.aiShown && !tab.audible && tab.id !== state.activeId && drag?.id !== tab.id && !drag?.group?.includes(tab.id);
}
const hideAiButton = $('hide-ai-tabs');
// What the toggle reports, counted from the same rule the strip draws by: `hidden` tabs are out of the strip; `shown` are the AI's tabs that are
// in it anyway (the one in front, one playing sound) while the toggle is on. A tab is in exactly one of the two, so the button never says
// "hidden" about a tab the strip is showing, and never counts a shown tab as hidden.
function hideAiSummary(state) {
  const on = window.lumenHideAiTabs === true;
  const ai = (state?.tabs || []).filter((x) => x.aiOpened);
  const hidden = ai.filter((x) => aiHiddenTab(x, state)).length;
  // [ai tabs] A hidden tab that needs you (an approval to answer, a dialog waiting, an error page) must not be invisible: the chip says so and a click shows it.
  const needs = ai.filter((x) => aiHiddenTab(x, state) && aiTabNeedsYou(x)).map((x) => x.id);
  return { on, total: ai.length, hidden, shown: on ? ai.length - hidden : 0, needs };
}
function aiTabNeedsYou(tab) { return tab.chat === 'approval' || Boolean(tab.alert) || Boolean(tab.error); }
function syncHideAiToggle(state) {
  if (!hideAiButton) return;
  const { on, total, hidden: out, shown, needs } = hideAiSummary(state);
  const count = on ? out : total;
  hideAiButton.hidden = !on && total === 0; // nothing to hide: no button (it stays while the toggle is on, so it can be turned off)
  hideAiButton.setAttribute('aria-pressed', String(on));
  const plural = (n) => (n === 1 ? 'one' : 'other');
  const label = !on ? t(`sidebar.hideAiTabs.off.${plural(total)}`, { count: total })
    : needs.length > 0 ? t(`sidebar.hideAiTabs.needs.${plural(needs.length)}`, { count: needs.length })
    : out > 0 && shown > 0 ? t(`sidebar.hideAiTabs.more.${plural(out)}`, { count: out })
      : out > 0 ? t(`sidebar.hideAiTabs.on.${plural(out)}`, { count: out })
        : shown > 0 ? t(`sidebar.hideAiTabs.inView.${plural(shown)}`, { count: shown })
          : t('sidebar.hideAiTabs.on.none');
  hideAiButton.title = label;
  // (the name stays "Hide AI tabs", the state is aria-pressed; only a tab that needs you is spoken as a description)
  if (needs.length > 0) hideAiButton.setAttribute('aria-description', label); else hideAiButton.removeAttribute('aria-description');
  hideAiButton.dataset.needs = needs.join(','); // (the click shows the first of them instead of switching the toggle)
  hideAiButton.classList.toggle('needs-you', needs.length > 0);
  const badge = $('hide-ai-tabs-count');
  // While the toggle is hiding or sparing tabs the button says so in words ("2 hidden", "2 more hidden" beside the AI tab in front, "1 in view"), not just with a number:
  // nothing in the strip says tabs went missing otherwise
  const chip = $('hide-ai-tabs-label');
  const words = on && (out > 0 || shown > 0 || needs.length > 0);
  chip.hidden = !words;
  chip.textContent = !words ? '' : needs.length > 0 ? t(`sidebar.hideAiTabs.chipNeeds.${plural(needs.length)}`, { count: needs.length }) : out > 0 ? t(shown > 0 ? 'sidebar.hideAiTabs.chipMore' : 'sidebar.hideAiTabs.chip', { count: out }) : t('sidebar.hideAiTabs.chipInView', { count: shown });
  hideAiButton.classList.toggle('has-label', words);
  badge.hidden = count === 0 && !(on && shown > 0); // (the stylesheet hides it while the words show, and brings it back in a narrow window)
  badge.textContent = count > 99 ? '99+' : String(count || shown);
}
// Hide, or close them outright. The Menu key and Shift+F10 open the same menu (under the button, since there is no pointer to put it at).
let hideAiMenuKeyAt = 0;
function openHideAiMenu(fromKeyboard) {
  const r = hideAiButton.getBoundingClientRect();
  window.browser.hideAiTabsMenu?.(fromKeyboard ? { x: Math.round(r.left), y: Math.round(r.bottom) } : undefined);
}
hideAiButton?.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (Date.now() - hideAiMenuKeyAt < 500) return; // (the key's own contextmenu event right after its keydown)
  openHideAiMenu(e.clientX === 0 && e.clientY === 0 && e.button !== 2);
});
hideAiButton?.addEventListener('keydown', (e) => {
  if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return;
  e.preventDefault();
  hideAiMenuKeyAt = Date.now();
  openHideAiMenu(true);
});
hideAiButton?.addEventListener('click', async () => {
  const needs = (hideAiButton.dataset.needs || '').split(',').filter(Boolean).map(Number);
  if (needs.length) { window.browser.switchTab(needs[0]); return; } // a hidden tab needs you: show it (it is in front, so the strip then draws it)
  const on = await Promise.resolve(window.browser.hideAiTabs?.(window.lumenHideAiTabs !== true)).catch(() => window.lumenHideAiTabs === true);
  if (typeof on === 'boolean' && window.lumenHideAiTabs !== on) { window.lumenHideAiTabs = on; document.dispatchEvent(new Event('lumen:hide-ai-tabs')); }
});
document.addEventListener('lumen:hide-ai-tabs', () => { if (lastTabState) { syncHideAiToggle(lastTabState); lastLayoutSig = null; renderTabsNow(lastTabState); } });

function renderTabsNow(state) {
  // Updates wait while tabs are being moved here, but not while they are out on the card: the strip then
  // shows the window as it is (the tab beside the dragged one active, say), keeping the dragged tabs folded.
  const out = drag?.handed && !drag.single;
  if (renamingGroup !== null || awaitingMove || (!out && (drag || stripPressed))) {
    pendingState = state;
    return;
  }
  lastTabState = state;
  syncHideAiToggle(state);
  if (!drag?.handed) pruneSelection(state);
  const container = $('tabs');
  const sig = layoutSig(state);
  const patchOnly = tabsRendered && sig === lastLayoutSig && !landingSlot && !dropSlot && !drag && !heldTab && !arriving.size && !widthsHeld && !container.querySelector('.tab-drop-slot');
  lastLayoutSig = sig;
  const before = new Map();
  for (const el of container.querySelectorAll('.tab, .group-label')) before.set(el.dataset.id, { el, rect: patchOnly ? null : el.getBoundingClientRect() });
  // A drop slot left open for a tab that was just released over this strip (onTabDropAt): measured open
  // above, so the tabs close up from there, and the tab that arrives (or, back in its own strip, the one
  // that was held hidden) takes its place.
  // The slot is only used up by the update that fills it: tabs new to this strip, or a block moved along
  // it. Any other update (a title, a stale one held back during the drag) leaves it where it is, and a
  // drop back into this strip fills it when main confirms ('tab:dragdone', releaseHeldTab).
  const landing = landingSlot;
  const fresh = state.tabs.filter((t) => !before.has(String(t.id))).map((t) => String(t.id));
  let landedIds = [];
  let filled = false;
  if (landing && !heldTab && fresh.length) { filled = true; landedIds = fresh; }
  if (filled) { clearTimeout(landing.timer); landing.el.remove(); landingSlot = null; }
  const switched = state.activeId !== lastActiveId;
  const groupsById = new Map((state.groups || []).map((g) => [g.id, g]));
  // Many tabs: a group's label becomes a compact chip, its name kept and clipped with an ellipsis (36px at least, 84px at most; the tabs give way, the
  // strip scrolls). It collapses to a bare dot only when the chips themselves would take most of the strip: so many groups that names cannot all be shown.
  const chipWidth = (g) => Math.min(84, Math.max(36, String(g.name || '').length * 6.6 + 18)) + 6; // (an estimate: the text, the padding and the gap beside it)
  const chips = (state.groups || []).reduce((n, g) => n + chipWidth(g), 0);
  const crowded = state.tabs.length <= 12 || sideTabsOn() ? '' : container.clientWidth > 0 && chips > container.clientWidth * 0.8 ? 'dot' : 'crowded';
  let currentGroup = null;
  // Shown when Organize would do something: 4+ tabs it may regroup (main counts them: not pinned, not in the user's own
  // groups; automatic groups' tabs count). 4 is the bar automatic by-topic grouping uses: fewer is easy to do by hand.
  organizeBtn.hidden = !(state.organizable >= 4) && !organizeBtn.classList.contains('busy');
  if (!tabIndicator) {
    tabIndicator = Object.assign(document.createElement('div'), { className: 'tab-indicator instant' });
    tabIndicator.setAttribute('aria-hidden', 'true');
    container.prepend(tabIndicator);
  }
  // Tabs and group labels are kept and updated in place, keyed by id, rather than rebuilt: a click
  // (on a tab, its ✕, a group label) that straddled an update used to land on an element that had
  // just been thrown away, and did nothing.
  const wanted = [];
  for (const tab of state.tabs) {
    if (aiHiddenTab(tab, state)) continue; // [ai manners] left out of the strip by the sidebar's toggle (still open)
    const group = tab.groupId ? groupsById.get(tab.groupId) : null;
    if (group && currentGroup !== group.id) {
      wanted.push(groupLabel(group, state.tabs.filter((t) => t.groupId === group.id && !aiHiddenTab(t, state)).length, crowded, before.get(`g${group.id}`)?.el));
    }
    currentGroup = group ? group.id : null;
    // The active tab (and one being dragged) stays, and an AI tab the user has been to or a reply named (aiShown, main.js aiTabShown): the folded
    // "AI tabs" label shows those beside it, so the tab the AI pointed you to is still one click away after you switch away from it.
    if (group?.collapsed && tab.id !== state.activeId && !tab.aiShown && drag?.id !== tab.id && !drag?.group?.includes(tab.id)) continue;
    wanted.push(updateTabEl(before.get(String(tab.id))?.el || createTabEl(tab.id), tab, group, state.activeId));
  }
  const keep = new Set(wanted);
  if (patchOnly && wanted.length === before.size && wanted.every((el) => before.get(el.dataset.id)?.el === el)) {
    finishTabsRender(state, before, container, switched);
    return;
  }
  if (patchOnly) for (const v of before.values()) v.rect = v.el.getBoundingClientRect(); // the strip did differ after all
  for (const { el } of before.values()) if (!keep.has(el)) el.remove();
  // Drop slots aren't tabs: they step out while the tabs are put in order (or they'd end up last), and the
  // open one goes back in front of the same tab. A closing one is simply gone.
  const slots = [dropSlot?.el, landingSlot?.el].filter((el) => el?.isConnected).map((el) => {
    let anchor = el.nextElementSibling;
    while (anchor?.classList.contains('tab-drop-slot')) anchor = anchor.nextElementSibling;
    return { el, anchor };
  });
  container.querySelectorAll('.tab-drop-slot').forEach((el) => el.remove());
  // Only elements out of place move, so the rest aren't detached mid-click.
  let cursor = tabIndicator.nextSibling;
  for (const el of wanted) {
    if (el === cursor) cursor = el.nextSibling;
    else container.insertBefore(el, cursor);
  }
  for (const { el, anchor } of slots) container.insertBefore(el, anchor?.parentNode === container ? anchor : null);

  // A tab arriving while widths are held (see holdTabWidths) would be squeezed in beside them.
  if (widthsHeld && wanted.some((el) => el.classList.contains('tab') && !before.has(el.dataset.id))) releaseTabWidths(false);
  const landed = new Set(landedIds.filter((x) => !arriving.has(Number(x))).map((x) => container.querySelector(`.tab[data-id="${x}"]`)).filter(Boolean));
  animateTabs(before, container, landed);
  if (landed.size) {
    for (const el of landed) {
      el.classList.remove('landed');
      void el.offsetWidth; // restart the ring if it was still showing
      el.classList.add('landed');
      setTimeout(() => el.classList.remove('landed'), 1000);
    }
    const live = $('tab-live');
    const first = state.tabs.find((x) => String(x.id) === landedIds[0]);
    if (live) live.textContent = landedIds.length > 1 ? t('tabs.movedHereMany', { n: landedIds.length }) : t('tabs.movedHere', { title: first?.title || '' });
  }
  finishTabsRender(state, before, container, switched);
}

// Everything after the strip itself: the indicator, the toolbar state of the active tab.
function finishTabsRender(state, before, container, switched) {
  updateHoverCard();
  const activeId = container.querySelector('.tab.active')?.dataset.id;
  placeIndicator(tabsRendered && !motionReduced() && [...before.keys()].includes(activeId));
  tabsRendered = true;
  updateOverflow();
  syncTabStripKeyboard();
  if (selectAfterRender) { const ids = selectAfterRender.filter((x) => state.tabs.some((t) => t.id === x)); selectAfterRender = null; if (ids.length > 1) setSelection(ids); }

  // Scrolled into view when the active tab changes, not on every update: a page loading in the
  // active tab kept yanking the strip back while you scrolled it to reach another tab.
  if (switched && window.lumenSwitchTiming) { const shownId = state.activeId; requestAnimationFrame(() => window.browser.switchStripDrawn?.(shownId, performance.timeOrigin + performance.now())); } // (Settings > Advanced > Record tab-switch timings)
  const activeEl = container.querySelector('.tab.active');
  if (activeEl && (switched || !before.has(activeId))) activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: motionReduced() ? 'auto' : 'smooth' });

  const active = state.tabs.find((t) => t.id === state.activeId);
  addressDrafts.prune(state.tabs.map((t) => t.id));
  let restoredDraft = null;
  if (state.activeId !== lastActiveId) {
    saveAddressDraft(lastActiveId); // before the field is rewritten for the tab now in front
    lastActiveId = state.activeId;
    closeFind();
    hideSuggestions();
    restoredDraft = addressDrafts.get(state.activeId);
    draftShowing = false;
    if (!restoredDraft) addressDirty = false; // this tab shows its URL, whatever the last one was doing
  }
  currentError = Boolean(active?.error);
  currentSecurity = active?.security || null;
  const zoom = active?.zoom ?? 100;
  const zoomed = zoom !== (active?.zoomDefault ?? 100); // [settings] the default zoom from Settings isn't "zoomed"
  $('zoom').hidden = !zoomed;
  $('zoom').textContent = `${zoom}%`;
  document.body.classList.toggle('zoomed', zoomed);
  const lumenPage = Boolean(active?.page); // Lumen's own page (Reader, View Source, Settings, History, Bookmarks, Downloads): no connection to vouch for, nothing to bookmark
  currentLumenPage = lumenPage;
  const reader = $('reader');
  reader.hidden = !(active?.readerable || active?.page === 'reader') || currentError;
  reader.setAttribute('aria-pressed', String(active?.page === 'reader'));
  reader.title = t(active?.page === 'reader' ? 'toolbar.reader.leave' : 'toolbar.reader.title');
  // [ai off-tab] The AI control (a shield with a sparkle, filled once on): makes this tab read-only for every AI path (main.js setKeepOff).
  // Always shown on a web page (not on Lumen's own pages); Settings can hide it (prefs.css pref-no-ai-off-button) unless the tab is kept off.
  const offTab = $('ai-off-tab');
  const kept = Boolean(active?.aiKeepOff);
  aiOffTabCtx = { page: Boolean(active?.url) && !currentError && !lumenPage, kept };
  syncAiOffTab();
  offTab.setAttribute('aria-pressed', String(kept));
  offTab.title = t(kept ? 'toolbar.aiOffTab.on' : 'toolbar.aiOffTab.off');
  offTab.setAttribute('aria-label', offTab.title);
  const star = $('bookmark');
  star.hidden = !active?.url || currentError || lumenPage;
  star.setAttribute('aria-pressed', String(Boolean(active?.bookmarked)));
  star.title = active?.bookmarked ? t('bookmark.remove.title') : t('bookmark.add.title');
  star.setAttribute('aria-label', active?.bookmarked ? t('bookmark.remove') : t('bookmark.add'));
  if (active && restoredDraft) {
    // Back on a tab with an unsent edit: its text, caret and (as in Chrome) focus return as they were left.
    currentUrl = active.url;
    address.value = restoredDraft.text;
    addressDirty = true;
    draftShowing = !restoredDraft.focused;
    if (restoredDraft.focused) { window.browser.addressTouched?.(); address.focus(); }
    address.setSelectionRange(restoredDraft.start, restoredDraft.end);
    showAddress(true);
  } else if (active && draftShowing) {
    currentUrl = active.url; // the restored text stays until the user focuses the field or submits
  } else if (active && (!addressDirty || (document.activeElement !== address && !focusOnLeave))) { // (focusOnLeave: a tab switch is under way, its draft is read from the field)
    currentUrl = active.url;
    addressDirty = false;
    // Focused: only rewrite a changed URL, and keep a full selection. Assigning .value (even the same
    // text) drops the selection, so any tab update (a title, a favicon, a page loading) right after a
    // click in the address bar left nothing selected.
    if (document.activeElement === address) {
      if (address.value !== currentUrl) {
        const all = address.selectionStart === 0 && address.selectionEnd === address.value.length && address.value !== '' && !autoFocused();
        address.value = currentUrl;
        if (all) address.select();
      }
    } else showAddress();
  }
  // An address bar that was only autofocused, never touched, and whose tab has opened a page (Settings from a new tab): the page gets the keyboard.
  activeHasPage = Boolean(active && (active.url || active.page));
  handKeyboardToPage();
  $('loadbar').hidden = !active?.loading;
  document.body.classList.toggle('tab-loading', Boolean(active?.loading));
  $('back').disabled = !state.canGoBack;
  $('forward').disabled = !state.canGoForward;
  setMarkup($('reload-icon'), active?.loading
    ? '<path d="M4 4l8 8M12 4l-8 8"/>'
    : '<path d="M13 8a5 5 0 1 1-1.5-3.5M13 2.5V5h-2.5"/>');
  $('reload').title = active?.loading ? t('toolbar.stop') : t('toolbar.reload.title');
  $('reload').setAttribute('aria-label', active?.loading ? t('toolbar.stop') : t('toolbar.reload'));
}

window.browser.onTabs(renderTabs);
// How the address bar got its focus (omnibox data-focus): 'auto' = Lumen put the cursor there (a new tab, an internal page just
// opened), 'key' = a keyboard route (Tab, Ctrl+L, F6, Alt+D, or the first key typed). The accent ring (styles.css) shows only when it is
// not 'auto', so a fresh new tab is not lit up. An 'auto' field is not selected (a highlighted lumen://settings looked like an error)
// and hands the keyboard to the page once it opens one. Ctrl+L on a settled page selects all, with the ring. A click clears it too.
let activeHasPage = false;
const omniEl = $('omnibox');
const setHow = (how) => { if (how) omniEl.dataset.focus = how; else delete omniEl.dataset.focus; };
const autoFocused = () => omniEl.dataset.focus === 'auto';
document.addEventListener('pointerdown', () => setHow(null), true);
document.addEventListener('keydown', (e) => { if (e.key === 'Tab') setHow('key'); }, true);
address.addEventListener('keydown', (e) => { if (autoFocused() && !['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) setHow('key'); });
address.addEventListener('blur', () => setHow(null));
function handKeyboardToPage() { // (called as each tab state arrives: the new tab itself has no page yet, Settings has)
  if (!activeHasPage || !autoFocused() || addressDirty || document.activeElement !== address) return;
  setHow(null);
  address.blur();
  window.browser.takeKeyboard?.();
}
// main says why: { auto: true } is Lumen's own cursor in a new tab; a shortcut or the menu sends nothing (always 'key': ring and select all).
window.browser.onFocusAddress((how) => {
  window.browser.addressTouched?.();
  const auto = how?.auto === true;
  setHow(auto ? 'auto' : 'key'); // before focus(): its listener reads it
  address.focus();
  if (!auto) address.select();
});

// ---------- address bar suggestions (history + inline completion) ----------

// items[0] is always what the field holds (chromeHelpers): selected 0 until an arrow key moves. typed: the text the list is for
// (without a completion); shown: the field's value when the list arrived (with one); inline: the completion in the field, if any.
let suggest = { items: [], selected: 0, typed: '', shown: '', inline: null };
let suggestSeq = 0;
let lastTyped = ''; // what the latest edit left in the field (an arrow key only moves through a list made for it)
let searchEngine = { label: 'Google', url: 'https://www.google.com/search?q=%s' };
const searchUrl = (text) => searchEngine.url.replace('%s', encodeURIComponent(text));

function renderSuggestions() {
  if (!suggest.items.length) {
    window.browser.hideSuggestions();
    return;
  }
  // The view is larger than the list by SUGGEST_PAD on each side (see suggest.html) so the
  // list's shadow isn't clipped; the list itself lines up with the address field.
  const SUGGEST_PAD = { x: 16, top: 6, bottom: 24 };
  const r = $('omnibox').getBoundingClientRect();
  window.browser.showSuggestions(
    {
      x: r.left - SUGGEST_PAD.x,
      y: r.bottom + 4 - SUGGEST_PAD.top,
      width: r.width + SUGGEST_PAD.x * 2,
      height: suggest.items.length * 36 + 10 + SUGGEST_PAD.top + SUGGEST_PAD.bottom,
    },
    { items: suggest.items.map(({ kind, title, detail, badge }) => ({ kind, title, detail, badge })), selected: suggest.selected, listId: ++suggestListId, query: suggest.typed.trim() }, // (query: the dropdown bolds it in each row)
  );
  shownSuggestions = { id: suggestListId, items: suggest.items };
  announceSuggestions();
}

// The dropdown is its own view (another document), so aria-activedescendant cannot point into it: the address field is a combobox that says
// it is expanded, and a polite live region announces how many suggestions there are and, as the arrow keys move, the row they reached.
let suggestLiveTimer = null;
function announceSuggestions(selectedOnly = false) {
  const live = $('suggest-live');
  const n = suggest.items.length;
  address.setAttribute('aria-expanded', String(n > 0));
  if (!live) return;
  const item = suggest.items[suggest.selected];
  const say = selectedOnly ? (item ? `${item.badge ? `${item.badge}: ` : ''}${item.title}` : '') : n ? t(n === 1 ? 'address.suggestions.one' : 'address.suggestions.other', { count: n }) : '';
  clearTimeout(suggestLiveTimer);
  suggestLiveTimer = setTimeout(() => { live.textContent = say; }, 120); // (after the typing settles: one announcement, not one per key)
}

// The list on screen, kept after hideSuggestions() clears `suggest`: a click in the dropdown hides
// it (the address bar loses focus) before the pick's round trip through main arrives, which used
// to find an empty list and drop the click. The id makes sure the pick is from this very list.
let suggestListId = 0;
let shownSuggestions = { id: 0, items: [] };

function hideSuggestions() {
  suggestSeq++;
  suggest = { items: [], selected: 0, typed: '', shown: '', inline: null };
  window.browser.hideSuggestions();
  announceSuggestions();
}

// Open tabs (not the one in front) whose title or address has what was typed: "Switch to tab" rows.
function matchOpenTabs(text) {
  const q = text.toLowerCase();
  const state = lastTabState;
  if (!state || !q) return [];
  return state.tabs.filter((x) => x.id !== state.activeId && /^https?:/i.test(x.url || '') && ((x.title || '').toLowerCase().includes(q) || prettyUrl(x.url).split(/[?#]/)[0].toLowerCase().includes(q))).slice(0, 3);
}

// The list for what the last edit left in the field (inputType, composing: that edit). As in Chrome the first row is the field itself:
// a search for the text exactly as typed, the URL it is, or the site completed in place (main.js offers a completion only for a
// site typed here before). History pages and open tabs that match come after it, to pick with the arrow keys or the mouse.
async function updateSuggestions(typed, inputType = '', composing = false) {
  const seq = ++suggestSeq;
  const text = typed.trim();
  if (!text) return hideSuggestions();
  const { rows = [], top, bangs = [], inline: offered } = (await window.browser.suggest(typed)) || {};
  if (seq !== suggestSeq || document.activeElement !== address) return;

  let inline = null;
  const helpers = window.chromeHelpers;
  if (offered && offered.text.toLowerCase().startsWith(typed.toLowerCase()) && helpers.mayInlineComplete({ value: address.value, typed, selectionStart: address.selectionStart, selectionEnd: address.selectionEnd, inputType, composing })) {
    address.value = typed + offered.text.slice(typed.length);
    address.setSelectionRange(typed.length, address.value.length);
    inline = { text: address.value, url: offered.url };
  } else if (suggest.inline && address.value === suggest.inline.text && address.value.toLowerCase().startsWith(typed.toLowerCase())) {
    inline = suggest.inline; // kept showing while the letters were typed (extendInline): the list catches up to it
  }

  const search = { kind: 'search', title: text, detail: t('address.searchWith', { engine: searchEngine.label }), go: top?.kind === 'search' ? top.url : searchUrl(text) };
  const bangTitle = (b) => (b.query ? t('address.bangSearch', { site: b.site || b.label, query: b.query }) : t('address.bangOpen', { site: b.site || b.label }));
  const first = inline ? { kind: 'site', title: prettyUrl(inline.url).replace(/\/$/, ''), detail: '', go: inline.url }
    : top?.kind === 'bang' ? { kind: 'bang', title: bangTitle(top), detail: `!${top.id}`, go: top.url }
    : top?.kind === 'url' ? { kind: 'site', title: text, detail: '', go: top.url } : search;
  const same = (url) => url.replace(/\/$/, '') === first.go.replace(/\/$/, '');
  const visited = rows.filter((h) => !same(h.url)).map((h) => ({ kind: h.seed ? 'site' : 'history', title: h.title || prettyUrl(h.url), detail: prettyUrl(h.url), go: h.url }));
  // Open tabs that match are "Switch to tab" rows near the top: an arrow key or a click picks one. An address or a completed site
  // still offers the search for the text, second, as Chrome does.
  const tabRows = matchOpenTabs(text).slice(0, 2).map((tab) => ({ kind: 'tab', title: tab.title || prettyUrl(tab.url), detail: prettyUrl(tab.url), go: tab.url, tabId: tab.id, badge: t('address.switchToTab') }));
  const bangRows = bangs.map((b) => ({ kind: 'bang', title: bangTitle(b), detail: b.bang, go: b.text })); // (the bangs "!y" could become, most used first: picking one sends its text, so it counts as a use)
  suggest = { items: [first, ...(first === search ? [] : [search]), ...bangRows, ...tabRows, ...visited], selected: 0, typed, shown: address.value, inline };
  renderSuggestions();
}

// Up / Down: through the rows and round again. Row 0 puts back what the field held (the typed text, its completion selected).
function moveSelection(step) {
  const count = suggest.items.length;
  if (!count) return;
  suggest.selected = (suggest.selected + step + count) % count;
  const item = suggest.items[suggest.selected];
  if (suggest.selected === 0) {
    address.value = suggest.shown;
    if (suggest.inline) address.setSelectionRange(suggest.typed.length, address.value.length);
  } else address.value = window.chromeHelpers.rowValue(item);
  renderSuggestions();
  announceSuggestions(true);
}

// Shift+Delete on a History row: it leaves History (as in Chrome), and the list is made again for what was typed.
async function removeSelectedSuggestion() {
  const item = suggest.items[suggest.selected];
  if (!item || item.kind !== 'history' || !window.browser.removeSuggestion) return;
  const typed = suggest.typed;
  await window.browser.removeSuggestion(item.go);
  if (document.activeElement !== address) return;
  address.value = typed;
  address.setSelectionRange(typed.length, typed.length);
  lastTyped = typed;
  updateSuggestions(typed, 'deleteContent');
}

// Remember the unsent text in the address bar for tab `id` (see addressDrafts). Only an edit counts: the field
// still showing the URL is not a draft.
function saveAddressDraft(id) {
  if (id == null) return;
  if (!addressDirty) { addressDrafts.clear(id); return; } // the field was showing the URL: nothing is left to restore
  const shown = /^https?:/.test(currentUrl) ? prettyUrl(currentUrl) : currentUrl;
  const focused = (document.activeElement === address && document.hasFocus()) || focusOnLeave;
  addressDrafts.save(id, { value: address.value, start: address.selectionStart, end: address.selectionEnd, focused }, shown);
}
function dropAddressDraft() {
  if (lastActiveId != null) addressDrafts.clear(lastActiveId);
  draftShowing = false;
}
// A press on the tab strip is how the address bar usually loses focus to a tab switch: note it was focused.
$('tabs').addEventListener('pointerdown', () => {
  focusOnLeave = document.activeElement === address && document.hasFocus();
  clearTimeout(focusOnLeaveTimer);
  focusOnLeaveTimer = setTimeout(() => { focusOnLeave = false; }, 1500);
}, true);

function navigate(target) {
  hideSuggestions();
  dropAddressDraft();
  addressDirty = false;
  if (target) window.browser.go(target);
  address.blur();
}
// A suggestion row: "Switch to tab" brings that tab forward (if it is still open), any other goes to its address.
function chooseSuggestion(item, fallback) {
  if (item?.tabId != null && lastTabState?.tabs.some((x) => x.id === item.tabId)) {
    hideSuggestions();
    dropAddressDraft();
    addressDirty = false;
    window.browser.switchTab(item.tabId);
    address.blur();
  } else navigate(item ? item.go : fallback);
}

window.browser.onSuggestionPicked(({ index, listId }) => {
  if (listId !== shownSuggestions.id) return; // a pick from a list that has since been replaced
  const item = shownSuggestions.items[index];
  if (item) chooseSuggestion(item);
});

address.addEventListener('input', (e) => {
  addressDirty = true;
  draftShowing = false;
  const inputType = e.inputType || '';
  // The list on screen is for the text before this edit: until the new one arrives, Enter goes to what the field shows, not to a
  // row of the old list. The next letter of a completion that is showing keeps it showing (chromeHelpers.extendInline).
  const atEnd = address.selectionStart === address.value.length && address.selectionEnd === address.value.length;
  const kept = e.isComposing ? null : window.chromeHelpers.extendInline(suggest.inline, address.value, inputType, atEnd);
  const typed = address.value;
  suggest.selected = 0;
  suggest.inline = null;
  if (kept) {
    address.value = kept.text;
    address.setSelectionRange(typed.length, kept.text.length);
    suggest.inline = kept;
  }
  lastTyped = typed;
  updateSuggestions(typed, inputType, Boolean(e.isComposing));
});
address.addEventListener('focus', () => {
  // Focus coming back while you type (a loading page briefly took it) must not select the typed
  // text, or the next key would replace it.
  draftShowing = false;
  if (addressDirty) return;
  address.value = currentUrl;
  if (!autoFocused()) address.select();
});
// A click or typing anywhere in the browser UI (not a shortcut like Ctrl+T) is the user working
// here: a new tab that is still loading must not take the keyboard away (see main.js).
document.addEventListener('pointerdown', () => window.browser.addressTouched?.(), true);
document.addEventListener('keydown', (e) => { if (!e.ctrlKey && !e.metaKey && !e.altKey) window.browser.addressTouched?.(); }, true);
// The first click selects the whole address (as in Chrome and Safari); the mouseup would otherwise
// drop a caret somewhere in it. A drag still selects part of it.
let selectOnMouseUp = false;
address.addEventListener('mousedown', () => { selectOnMouseUp = document.activeElement !== address || !document.hasFocus(); });
address.addEventListener('mouseup', () => {
  if (selectOnMouseUp && address.selectionStart === address.selectionEnd) address.select();
  selectOnMouseUp = false;
});
// A click anywhere in the field (the padding around the text, the security label, the gaps by the buttons) opens the
// address, not only a click on the text itself (the input is only as wide as its text while it isn't focused).
$('omnibox').addEventListener('mousedown', (e) => {
  if (e.button !== 0 || e.target === address || e.target.closest('button, a, [role="button"]')) return;
  e.preventDefault(); // the click would otherwise land on nothing and leave the page holding focus
  const wasFocused = document.activeElement === address && document.hasFocus();
  address.focus();
  if (!wasFocused) address.select();
  else address.setSelectionRange(address.value.length, address.value.length);
});
// Right-click: Cut / Copy / Paste and Paste and Go (main.js 'address:menu'), with the field focused as it is in Chrome.
address.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (document.activeElement !== address) address.focus();
  window.browser.addressMenu?.({ x: e.clientX, y: e.clientY }, address.selectionStart !== address.selectionEnd);
});
address.addEventListener('blur', () => {
  // When the page (another view) takes focus, activeElement stays on the address bar, so check
  // hasFocus too: otherwise the suggestion view stayed up over the page and swallowed clicks.
  setTimeout(() => { if (document.activeElement !== address || !document.hasFocus()) hideSuggestions(); }, 150); // let a dropdown pick land first
  if (!addressDirty) showAddress();
});
window.addEventListener('blur', () => setTimeout(() => { if (!document.hasFocus()) hideSuggestions(); }, 150));
// The user clicked into the tab's page (a tile on the new-tab page, a link): the address bar is done, as in Chrome (main.js 'page:focused').
// The field otherwise stayed :focus here, which keeps the buttons at its end (Reload, the star...) faded and unclickable.
window.browser.onPageFocused?.(() => { if (document.activeElement === address) address.blur(); });
address.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.altKey && !isImeEnter(e)) {
    e.preventDefault();
    const text = address.value.trim();
    hideSuggestions();
    if (text) { showSidebar(true); askInNewChat(text); }
    dropAddressDraft();
    addressDirty = false;
  } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !isImeEnter(e)) {
    // Ctrl+Enter: www. and .com around what was typed (not around a completion), as in Chrome (main.js 'nav:go-com').
    e.preventDefault();
    const typed = suggest.inline && address.value === suggest.inline.text ? suggest.typed : address.value;
    if (!typed.trim()) return;
    hideSuggestions();
    dropAddressDraft();
    addressDirty = false;
    window.browser.goWithCom(typed);
    address.blur();
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!suggest.items.length) return;
    e.preventDefault();
    if (suggest.typed !== lastTyped) return; // the list is still for an earlier keystroke: its rows are about to change
    moveSelection(e.key === 'ArrowDown' ? 1 : -1);
  } else if (e.key === 'Delete' && e.shiftKey && suggest.items[suggest.selected]?.kind === 'history') {
    e.preventDefault();
    removeSelectedSuggestion();
  } else if (e.key === 'Escape') {
    if (suggest.items.length) {
      // What was typed comes back, without the completion or the row the arrow keys reached.
      address.value = suggest.typed;
      address.setSelectionRange(suggest.typed.length, suggest.typed.length);
      hideSuggestions();
      return;
    }
    dropAddressDraft();
    addressDirty = false;
    address.blur();
    showAddress();
  }
});
// The address bar always navigates or searches; the new-tab page's Search | Ask AI choice is its own
// and never reaches here.
$('omnibox').addEventListener('submit', (e) => {
  e.preventDefault();
  const act = window.chromeHelpers.enterAction({ value: address.value, inline: suggest.inline, items: suggest.items, selected: suggest.selected });
  chooseSuggestion(act.item, act.go);
});

$('back').onclick = () => window.browser.back();
$('forward').onclick = () => window.browser.forward();
// Right-click (or the menu key) on Back / Forward: the pages behind / ahead, as in Chrome and Edge.
for (const dir of ['back', 'forward']) {
  $(dir).addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if ($(dir).disabled) return;
    const r = $(dir).getBoundingClientRect();
    window.browser.navMenu?.(dir, { x: r.left, y: r.bottom + 2 });
  });
}
$('reload').onclick = () => window.browser.reload();
$('zoom').onclick = () => window.browser.resetZoom?.();
$('bookmark').onclick = () => window.browser.toggleBookmark?.();
$('reader').onclick = () => window.browser.toggleReader?.();
function syncAiOffTab() {
  const wasHidden = $('ai-off-tab').hidden;
  $('ai-off-tab').hidden = !aiOffTabCtx.page;
  if (wasHidden !== $('ai-off-tab').hidden) $('omnibox').style.setProperty('--omnibox-end-w', `${Math.ceil($('omnibox').querySelector('.omnibox-end').offsetWidth)}px`);
}
// The first time it is turned on, a short note says what it does (once per install: localStorage 'aiOffHintSeen').
function showAiOffHint() {
  try { if (localStorage.getItem('aiOffHintSeen')) return; localStorage.setItem('aiOffHintSeen', '1'); } catch { /* no storage: show it each time */ }
  document.querySelector('.ai-off-hint')?.remove();
  const r = $('ai-off-tab').getBoundingClientRect();
  const note = Object.assign(document.createElement('div'), { className: 'ai-off-hint', textContent: t('toolbar.aiOffTab.hint') });
  note.setAttribute('role', 'status');
  note.style.top = `${Math.round(r.bottom + 6)}px`;
  note.style.right = `${Math.max(8, Math.round(window.innerWidth - r.right - 4))}px`;
  document.body.append(note);
  const close = () => { note.remove(); document.removeEventListener('pointerdown', close, true); };
  setTimeout(close, 7000);
  document.addEventListener('pointerdown', close, true);
}
$('ai-off-tab').onclick = () => {
  if (lastTabState?.activeId == null) return;
  if (!aiOffTabCtx.kept) showAiOffHint(); // about to turn on
  window.browser.toggleAiOffTab?.(lastTabState.activeId); // [ai off-tab]
};
$('new-tab').onclick = () => window.browser.newTab(); // the new tab's search box takes the keyboard
// The lock (or "Not secure") opens the site's page info under it.
function openPageInfo() {
  const r = $('security').getBoundingClientRect();
  window.browser.openPageInfo?.({ x: Math.round(r.left), y: Math.round(r.bottom + 4) });
}
$('security').addEventListener('click', openPageInfo);
$('security').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPageInfo(); } });
$('app-menu').addEventListener('pointerdown', () => window.browser.prepareSettings?.()); // [settings intent] a press is about 100 ms before the click, and Settings is the most common pick
$('app-menu').onclick = () => {
  const r = $('app-menu').getBoundingClientRect();
  // `right` lets main.js right-align the menu to the button, inside the window (app-menu-layout.js).
  window.browser.openAppMenu?.({ x: Math.round(r.left), y: Math.round(r.bottom), right: Math.round(r.right) });
};
// The toolbar's extension buttons, the puzzle button and its menu: renderer/extensions-bar.js.
$('agent-stop').onclick = () => (window.chatStopReply ? window.chatStopReply() : window.assistant.stop());
// The buttons at the address field's right end (zoom, translate, reader, star, reload) are laid over
// it, so the field's padding has to clear however many are showing: styles.css reads their width
// from --omnibox-end-w. A fixed 62px only cleared two, and the URL ran under the rest.
{
  const omnibox = $('omnibox');
  const end = omnibox.querySelector('.omnibox-end');
  new ResizeObserver(() => omnibox.style.setProperty('--omnibox-end-w', `${Math.ceil(end.offsetWidth)}px`)).observe(end);
}

// ---------- find in page ----------

const findbar = $('findbar');
const findInput = $('find-input');

// The bar opens by growing its row, so the page view (which follows the viewport) eases down with it.
let findHideTimer = null;
// Match case (the Aa button): kept while the window is open, for every tab and every time the bar opens. (Chromium's find has no whole-word option.)
let findMatchCase = false;
const findOpts = (forward, findNext) => ({ forward, findNext, matchCase: findMatchCase });

// `opts.step` (F3 / Ctrl+G: 1 next, -1 previous): with the bar open it goes to the next match; closed, it opens the bar on the last search.
// `opts.text` (Ctrl+F with text selected on the page): the bar starts from it, as in Chrome; not while you are typing in the bar.
function openFind(opts) {
  const step = opts && typeof opts === 'object' ? Number(opts.step) || 0 : 0;
  if (step && !findbar.hidden && findbar.classList.contains('open') && findInput.value) { findStep(step > 0); return; }
  const text = opts && typeof opts === 'object' && typeof opts.text === 'string' ? opts.text : '';
  if (text && !(findbar.classList.contains('open') && document.activeElement === findInput)) findInput.value = text;
  clearTimeout(findHideTimer);
  findbar.hidden = false;
  requestAnimationFrame(() => findbar.classList.add('open'));
  syncFindButtons(0);
  findInput.focus();
  findInput.select();
  if (findInput.value) window.browser.find(findInput.value, findOpts(true, false));
}

function closeFind() {
  if (findbar.hidden || !findbar.classList.contains('open')) return;
  findbar.classList.remove('open', 'no-match');
  $('find-count').textContent = '';
  window.browser.stopFind(true); // (keeps the selection and focuses the page)
  clearTimeout(findHideTimer);
  findHideTimer = setTimeout(() => { if (!findbar.classList.contains('open')) findbar.hidden = true; }, motionReduced() ? 0 : 420);
}

// Previous/next do nothing with an empty field or no matches: they say so (disabled) instead of silently ignoring the click.
function syncFindButtons(matches) { const off = !findInput.value || !matches; $('find-prev').disabled = off; $('find-next').disabled = off; }

function findStep(forward) {
  if (findInput.value) window.browser.find(findInput.value, findOpts(forward, true));
}

window.browser.onOpenFind(openFind);
window.browser.onFindResult(({ activeMatchOrdinal, matches }) => {
  $('find-count').textContent = findInput.value ? (matches ? t('find.count', { current: activeMatchOrdinal, total: matches }) : t('find.none')) : '';
  findbar.classList.toggle('no-match', Boolean(findInput.value) && !matches);
  syncFindButtons(matches);
});
findInput.addEventListener('input', () => {
  if (findInput.value) window.browser.find(findInput.value, findOpts(true, false));
  else {
    window.browser.stopFind();
    $('find-count').textContent = '';
    findbar.classList.remove('no-match');
  }
  syncFindButtons(0); // off until the result for this text arrives
});
findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !isImeEnter(e)) { e.preventDefault(); findStep(!e.shiftKey); }
});
findbar.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); closeFind(); } }); // anywhere in the bar (a button focused, say), not only the field
$('find-next').onclick = () => findStep(true);
$('find-prev').onclick = () => findStep(false);
$('find-close').onclick = closeFind;
// Turning Match case on or off searches again from the start, so the count is the new one; the keyboard stays in the field.
$('find-case').onclick = () => {
  findMatchCase = !findMatchCase;
  $('find-case').setAttribute('aria-pressed', String(findMatchCase));
  if (findInput.value) { syncFindButtons(0); window.browser.find(findInput.value, findOpts(true, false)); }
  findInput.focus();
};

// ---------- sidebar ----------

// The sidebar springs open from the window's trailing edge. `reveal` (0–1) drives a transform and an
// opacity on the sidebar element alone (it stays laid out at its final width, floating over the page
// area while body.sidebar-moving), and the native page view keeps its final size (heldRect).
let reveal = document.body.classList.contains('sidebar-hidden') ? 0 : 1;
let revealAnim = null;

// Paint the hidden sidebar once while idle so the first open doesn't pay for building its layers.
if (document.body.classList.contains('sidebar-hidden')) {
  (window.requestIdleCallback || setTimeout)(() => {
    const el = $('sidebar');
    el.classList.add('prewarm');
    setTimeout(() => el.classList.remove("prewarm"), 250); // several painted frames, not just three
    window.browser.warmView?.();
    // Decode a throwaway image the size of the page so the first snapshot's decode is warm too.
    const r = viewport.getBoundingClientRect();
    const canvas = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(r.width)), height: Math.max(1, Math.round(r.height)) });
    const img = new Image();
    img.className = 'page-snapshot';
    img.src = canvas.toDataURL('image/jpeg', 0.5);
    // Show it (under the live page, which covers the viewport) for a few frames: the first
    // full-size image upload is the slow part of the first sidebar animation.
    img.decode().then(() => {
      img.style.cssText = `width:${r.width}px;height:${r.height}px;opacity:0.01`;
      viewport.append(img);
      requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => img.remove())));
    }).catch(() => {});
  }, { timeout: 1500 });
}

// The sidebar's spring state is two inline properties on that one element.
function revealStyles(x) {
  const c = Math.min(1, Math.max(0, x));
  return { transform: c >= 1 ? '' : `translate3d(${((1 - c) * 100).toFixed(3)}%, 0, 0)`, opacity: c >= 1 ? '' : String((0.25 + c * 0.75).toFixed(3)) };
}
function clearReveal() {
  const st = $('sidebar').style;
  st.transform = '';
  st.opacity = '';
}

// While the page is a still image, main's last-resort thaw timer is told every second that motion goes on.
let lastFreezeAlive = -Infinity;
function freezeAlive() {
  const now = performance.now();
  if (now - lastFreezeAlive < 1000) return;
  lastFreezeAlive = now;
  window.browser.freezeAlive?.();
}

function setReveal(x) {
  reveal = x;
  if (snapshot) freezeAlive();
  const st = $('sidebar').style;
  const v = revealStyles(x);
  st.transform = v.transform;
  st.opacity = v.opacity;
  reportBounds();
}

// The page snapshot shown while the sidebar moves (see view:freeze in main.js).
let snapshot = null;
let freezeToken = 0;
let earlyFreeze = null; // a snapshot started on pointerdown

// Average colour of the snapshot's right edge: fills the strip a closing sidebar uncovers. Async: only the 2 px strip is decoded, off the
// main thread (drawing the whole decoded snapshot and reading it back cost ~9 ms inside the frame that shows a freeze).
function edgeColor(img) {
  return createImageBitmap(img, img.naturalWidth - 2, 0, 2, img.naturalHeight, { resizeWidth: 1, resizeHeight: 24, resizeQuality: 'low' }).then((bitmap) => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    ctx.canvas.width = 1;
    ctx.canvas.height = 24;
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const d = ctx.getImageData(0, 0, 1, 24).data;
    let r = 0, g = 0, b = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
    const n = d.length / 4;
    return `rgb(${Math.round(r / n)}, ${Math.round(g / n)}, ${Math.round(b / n)})`;
  }).catch(() => '');
}

// fade: the snapshot eases in over --t-press (a shortcut-started spring, where the capture lands mid-animation).
// The last page edge colour seen: a resize drag shows it in the area the page hasn't caught up with yet,
// before its own snapshot (50-200 ms) is ready.
let lastSnapshotEdge = '';
async function freezePage() {
  const token = ++freezeToken;
  // The area the snapshot fills, in CSS pixels. Main encodes it at DEVICE pixels (CSS size x devicePixelRatio): at 125-200% display scaling a
  // CSS-size image drawn at CSS size is stretched by the screen and reads soft next to the live page (it was the blur on every sidebar slide).
  const r = heldRect || viewport.getBoundingClientRect();
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const bytes = await window.browser.freezeView?.({ width: Math.round(r.width * dpr), height: Math.round(r.height * dpr) });
  if (!bytes || token !== freezeToken) return;
  // The JPEG arrives as bytes (not a base64 data URI): a blob URL costs no giant string to build or parse.
  const url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
  const img = new Image();
  img.className = 'page-snapshot';
  img.alt = '';
  img.src = url;
  img.style.width = `${r.width}px`;
  img.style.height = `${r.height}px`;
  const decoded = await img.decode().then(() => true, () => false);
  const arrival = snapshotArrival({ token, current: freezeToken, decoded });
  if (arrival !== 'show') { // superseded while decoding, or a broken image: never replace the live page with it
    URL.revokeObjectURL(url);
    if (arrival === 'thaw') thawPage();
    return;
  }
  if (snapshot) { snapshot.remove(); URL.revokeObjectURL(snapshot.src); }
  snapshot = img;
  edgeColor(img).then((colour) => { if (!colour || img !== snapshot) return; lastSnapshotEdge = colour; viewport.style.setProperty('--snapshot-edge', colour); });
  viewport.append(img);
  // The image sits under the live page view. Only once it is painted does main hide that view: hiding it as soon as the capture was
  // taken left the page area blank for the few frames the image needed to decode and paint (a white flash on every open and close).
  // The slide does not wait for those frames (showSidebar starts as soon as the image is in): the page view's new size is held back
  // by boundsGate until view:frozen has gone to main, and IPC keeps the order, so the view is hidden before it is resized.
  let open;
  const gate = boundsGate = new Promise((done) => { open = done; });
  gate.then(() => { if (boundsGate === gate) boundsGate = null; });
  snapshotUp();
  try {
    await new Promise((done) => afterPaint(done));
    if (token !== freezeToken) return; // thawed meanwhile
    window.browser.freezeShown?.();
  } finally { open(); }
}
let snapshotWaiters = []; // showSidebar: waiting for the image to be in
function snapshotUp() { const w = snapshotWaiters; snapshotWaiters = []; w.forEach((done) => done()); }
// Runs fn once the UI has painted what it just changed: two frames, or a short timer where no frames are drawn (a minimized window).
function afterPaint(fn) {
  let done = false;
  const run = () => { if (done) return; done = true; clearTimeout(timer); fn(); };
  const timer = setTimeout(run, 80);
  requestAnimationFrame(() => requestAnimationFrame(run));
}

const SNAPSHOT_REMOVE_DELAY_MS = 80; // the live page is back a moment before the still image leaves, so no blank frame shows
function thawPage() {
  freezeToken++;
  const img = snapshot;
  snapshot = null;
  // Swap the live page back a frame after the motion has settled, not on its last frame.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    window.browser.thawView?.();
    if (img) setTimeout(() => { img.remove(); URL.revokeObjectURL(img.src); viewport.style.removeProperty('--snapshot-edge'); }, SNAPSHOT_REMOVE_DELAY_MS);
  }));
}

const SPRING_OPEN_RESPONSE = 0.34, SPRING_CLOSE_RESPONSE = 0.28; // seconds: closing is a little quicker

// [sidebar per tab] Whether the sidebar is open belongs to the tab (main.js sidebar:set, features/sidebar-tabs.js): a toggle,
// Ctrl+J, or an agent feature opening it asks for the tab in front; a tab switch (or a tabs state naming the sidebar of the tab in
// front) only shows that tab's answer (`fromTab`) and tells main nothing. Its width stays one setting for the window.
let sidebarPending = 0; // answers asked of main and not yet confirmed: a tabs state sent before them must not undo them
function reportTabSidebar(open, tabId = null) { // (no tab named: main's front tab, which is what the user acted on even if this window's strip is a moment behind)
  if (!window.assistant.setSidebarOpen) return;
  sidebarPending++;
  Promise.resolve(window.assistant.setSidebarOpen(tabId, open)).catch(() => {}).finally(() => { sidebarPending--; });
}

// visible: the wish. fromTab: following the tab in front (no report to main, the prompt keeps the focus it has).
// instant: no spring (the first state of a window, a full-page chat docking back to a closed tab).
// newTab: the tab in front is the new-tab page (default: look). It never slides: see the rule below.
//
// How the sidebar moves (one source of truth: the page view's bounds are only ever sent from here, in this order):
//   - Web pages: the page becomes a snapshot first (freezePage; main hides the live view only once the snapshot is painted), the
//     sidebar springs over it, then the live view comes back at its final size (one reflow, none per frame). If the snapshot
//     isn't there within STILL_FREEZE_WAIT_MS, the change is made without a slide.
//   - The new-tab page, reduced motion, and anything above that failed: no slide, no snapshot, one instant resize like Chrome's side
//     panel (applyStill). The new-tab page doesn't reflow when its view narrows (main.js layout(): it keeps its full-width layout),
//     so it has nothing to protect with a snapshot, and its cards and widgets are never hidden and brought back.
let showSeq = 0; // each call is numbered: a call that is overtaken while it waits gives way to the newer one
let sidebarWanted = !document.body.classList.contains('sidebar-hidden'); // what was last asked for, set the moment it is asked
const STILL_FREEZE_WAIT_MS = 180; // a snapshot later than this isn't worth waiting for (a heavy page's capture): the change is made at once instead
const activeOnNewTab = () => { const t = lastTabState?.tabs.find((x) => x.id === lastTabState.activeId); return Boolean(t) && !t.url && !t.page && !t.error; };
let settleStill = null; // a no-slide change whose last step waits for the UI's paint; called early when another change arrives first
async function showSidebar(visible, { fromTab = false, instant = false, newTab = activeOnNewTab() } = {}) {
  const body = document.body;
  const seq = ++showSeq;
  sidebarWanted = visible;
  $('sidebar').classList.remove('prewarm'); // never animate from the warm-up layout
  $('toggle-sidebar').setAttribute('aria-pressed', String(visible));
  window.assistant.sidebarState?.(visible); // main: when to notify about a reply, and the unread mark
  if (!fromTab) reportTabSidebar(visible);
  settleStill?.(); // (an earlier no-slide change is finished first, so this one starts from a settled layout)
  const early = earlyFreeze; // a snapshot started on pointerdown
  earlyFreeze = null;
  const still = instant || newTab || motionReduced() || gpuCalm || window.lumenSoftwareGfx === true; // (gpuCalm: no snapshot while the GPU recovers; lumenSoftwareGfx: drawing is in software, a capture is a CPU readback)
  let frozen = false;
  if (!still) {
    const pending = early || (snapshot ? null : freezePage());
    if (pending && !snapshot) await Promise.race([pending, new Promise((done) => snapshotWaiters.push(done)), new Promise((done) => setTimeout(done, STILL_FREEZE_WAIT_MS))]);
    if (seq !== showSeq) return; // toggled again while waiting: that call carries on
    frozen = Boolean(snapshot);
  } else if (early) { // (pressed on a page that no longer slides: drop the snapshot it started)
    await early;
    if (seq !== showSeq) return;
  }
  const velocity = revealAnim?.velocity || 0;
  const interrupted = Boolean(revealAnim);
  revealAnim?.stop();
  revealAnim = null;
  if (!frozen) { // no slide
    applyStill(visible, { fade: !instant && !fromTab && !motionReduced() });
    if (visible && !fromTab) focusPrompt(seq);
    return;
  }
  const wasHidden = body.classList.contains('sidebar-hidden');
  if (visible && wasHidden) body.classList.remove('sidebar-hidden');
  const target = visible ? 1 : 0;
  // Opening: the page takes its narrower size now and the sidebar slides over the space.
  // Closing: the page keeps its size until the sidebar has gone, then widens once.
  // (Interrupted mid-spring, the page area is already floating at full size: keep the size held.)
  // The live view is hidden behind the snapshot by now, so resizing it here shows nothing.
  if (!(interrupted && heldRect)) {
    body.classList.remove('sidebar-moving'); // measure the settled layout
    heldRect = viewport.getBoundingClientRect();
  }
  if (visible && wasHidden) setReveal(0);
  body.classList.add('sidebar-moving'); // styles.css: the sidebar floats and slides by transform
  reportBounds();
  const finish = () => {
    revealAnim = null;
    heldRect = null;
    body.classList.remove('sidebar-moving');
    thawPage();
    clearReveal();
    if (!visible) body.classList.add('sidebar-hidden');
    reveal = target;
    reportBounds();
  };
  revealAnim = springTo(reveal, target, { response: visible ? SPRING_OPEN_RESPONSE : SPRING_CLOSE_RESPONSE, velocity, onUpdate: setReveal, onDone: finish });
  if (visible && !fromTab) focusPrompt(seq);
}
// The message box takes the keyboard when the sidebar opens. A sidebar that was just opened is still visibility:hidden for a frame or two
// after its class comes off (with Reduce motion or Performance mode on, a 10 microsecond transition holds it), and focus() on a hidden
// element is ignored: asked again every 16 ms until it has it (not for long, and not once the sidebar was toggled again).
function focusPrompt(seq) {
  const box = $('prompt');
  box.focus({ preventScroll: true });
  let tries = 0;
  const again = () => {
    if (document.activeElement === box || seq !== showSeq || ++tries > 25 || document.body.classList.contains('sidebar-hidden')) return;
    box.focus({ preventScroll: true });
    setTimeout(again, 16);
  };
  if (document.activeElement !== box) setTimeout(again, 16);
}
// The no-slide change. Opening: the sidebar takes its column in the UI at once and the page view stays full-size for the two frames the
// UI needs to paint it (the sidebar is under the view for that moment, unseen), then the view narrows. Closing is the other way round: the
// view widens first, over the sidebar, and the sidebar leaves the UI two frames later. Either way no frame shows a gap (nothing drawn
// in the strip) or the view over a sidebar that should be showing.
function applyStill(visible, { fade = false } = {}) {
  const body = document.body;
  heldRect = null;
  body.classList.remove('sidebar-moving');
  clearReveal();
  reveal = visible ? 1 : 0;
  if (snapshot) thawPage();
  const hidden = body.classList.contains('sidebar-hidden');
  if (visible === !hidden) { boundsHeld = false; reportBounds(); return; } // (already so)
  const settle = () => {
    if (settleStill !== settle) return;
    settleStill = null;
    boundsHeld = false;
    if (!visible) body.classList.add('sidebar-hidden');
    reportBounds();
    // A short fade, on the sidebar alone (no layout, no page involved): it arrives rather than popping in.
    if (visible && fade) $('sidebar').animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' });
  };
  boundsHeld = false;
  let widened = Promise.resolve();
  if (visible) {
    body.classList.remove('sidebar-hidden');
  } else {
    const b = currentBounds();
    widened = sendBoundsAck({ ...b, width: b.fullWidth }); // the page view's size with the sidebar gone, now
  }
  boundsHeld = true;
  settleStill = settle;
  widened.then(() => afterPaint(settle)); // (closing: the sidebar goes once main has widened the view over it)
}
// [sidebar new chat] The AI button and Ctrl+J, when they open the sidebar, start a new empty chat (Settings → AI "Sidebar button
// starts a new chat"; an already empty chat is reused). Every other way in (showSidebar(true): a chat to show, "Ask AI about
// this", a notification, a task or agent event, a run waiting for an OK) keeps the chat it is asked to show. The chat that was
// open stays in History, and a reply still being written there carries on.
// [sidebar keeps the run] ...except when a chat is working in this tab (its own, or the one whose run drives the tab; the latest if
// several) or waiting for an OK: main (chat:sidebar-target) says so, and that chat shows with its live state, whatever the setting
// says. A chat that only finished unread does not hold the button. Ctrl+J and the menu take the same path.
// [sidebar keeps its chat] ...and before any of that: a tab whose sidebar was closed while it showed a chat opens again on that chat
// (main remembers it per tab, also across a restart), scrolled where it was and with its unsent text. A new chat is for a tab that
// has none of its own yet, or whose chat was deleted since.
let toggleSeq = 0;
async function toggleSidebarByHand() {
  // What the toggle does is decided at the press, from what was last asked for (not from what the button shows yet): five quick
  // presses are five flips, however long opening waits for main's answer below.
  const opening = !sidebarWanted;
  sidebarWanted = opening;
  const mine = ++toggleSeq;
  if (opening) {
    let target = null;
    try { target = await window.assistant.sidebarTarget?.({ liveOnly: true, remembered: true }); } catch { /* an older main: no such question */ } // [sidebar shows the running chat] a run working in this tab, or waiting for an OK, keeps its chat (live); a chat that finished unread stays in History
    if (mine !== toggleSeq || sidebarWanted !== opening) return; // pressed again (or changed by something else) while main answered: that decides
    if (target?.view) window.chatTakeView?.(target.view);
    const plan = window.sidebarOpenPlan({
      setting: window.lumenSidebarNewChat !== false,
      busy: Boolean(target?.view) && target.reason !== 'kept',
      kept: target?.reason === 'kept',
      gone: target?.reason === 'gone',
      empty: !$('empty').hidden,
      intent: $('toggle-sidebar').dataset.attention === 'approval' || $('toggle-sidebar').classList.contains('approval-pending'), // a run is waiting for an OK in its chat
    });
    if (plan === 'new') $('new-chat').click();
  }
  showSidebar(opening);
}
window.showSidebarFor = () => { if (document.body.classList.contains('sidebar-hidden')) showSidebar(true); }; // tasks.js, research.js: opening the sidebar for their panel is not "a new chat"
$('toggle-sidebar').onclick = () => {
  if (chatFull) { exitFull(); return; } // the toggle docks a full chat back rather than closing it
  toggleSidebarByHand();
};
// Start the page snapshot as soon as the button is pressed; the click arrives a little later.
$('toggle-sidebar').addEventListener('pointerdown', (e) => {
  if (e.button === 0 && !revealAnim && !snapshot && !motionReduced() && !gpuCalm && window.lumenSoftwareGfx !== true && !activeOnNewTab()) earlyFreeze = freezePage(); // (the new-tab page never slides: nothing to capture)
});

// Resizable from the sidebar's left edge; the width is remembered. Double-click resets it.
const SIDEBAR_MIN = 300, SIDEBAR_MAX = 560, SIDEBAR_DEFAULT = 360;
let sidebarWish = null; // the width the user chose; a narrow window may hold it smaller for now
function setSidebarWidth(width) {
  sidebarWish = width;
  const max = Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, window.innerWidth - 420 - (sideTabsOn() ? $('side-tabs').offsetWidth : 0))); // the page keeps 420px (the side list, if there is one, comes out of the rest)
  const w = Math.round(Math.min(max, Math.max(SIDEBAR_MIN, width)));
  document.documentElement.style.setProperty('--sidebar-width', `${w}px`);
  reportBounds();
  return w;
}
const savedWidth = Number(localStorage.getItem('sidebarWidth'));
if (savedWidth) setSidebarWidth(savedWidth);
const resizer = $('sidebar-resize');
let lastHandlePress = 0;
resizer.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault(); // (this also suppresses mousedown/dblclick, so double-click is detected here)
  if (e.timeStamp - lastHandlePress < 400) {
    lastHandlePress = 0;
    localStorage.setItem('sidebarWidth', String(setSidebarWidth(SIDEBAR_DEFAULT)));
    return;
  }
  lastHandlePress = e.timeStamp;
  const startX = e.clientX;
  const startWidth = $('sidebar').getBoundingClientRect().width;
  resizer.setPointerCapture(e.pointerId);
  document.body.classList.add('resizing');
  // The live page follows the edge: no still picture stands in for it. Its size goes to main once per frame at most (move waits for
  // the frame, and reportBounds sends only a size that changed), and the area it has not caught up with is the page's own background
  // colour (main.js pageBackground() on the view, the window and the UI's viewport), never the default black.
  let frame = 0;
  const move = (ev) => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => setSidebarWidth(startWidth + (startX - ev.clientX)));
  };
  const up = () => {
    resizer.removeEventListener('pointermove', move);
    document.body.classList.remove('resizing');
    requestAnimationFrame(() => localStorage.setItem('sidebarWidth', String(Math.round($('sidebar').getBoundingClientRect().width)))); // (after the last move's frame)
  };
  resizer.addEventListener('pointermove', move);
  // Fires after pointerup or pointercancel, and if capture is lost any other way: the drag always ends.
  resizer.addEventListener('lostpointercapture', up, { once: true });
});
// A smaller window narrows the sidebar (the page keeps room); a bigger one gives the chosen width back.
window.addEventListener('resize', () => { if (sidebarWish) setSidebarWidth(sidebarWish); });
resizer.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  e.preventDefault();
  const width = setSidebarWidth($('sidebar').getBoundingClientRect().width + (e.key === 'ArrowLeft' ? 20 : -20));
  localStorage.setItem('sidebarWidth', String(width));
});
window.browser.onToggleSidebar(() => toggleSidebarByHand());
// Ctrl+Shift+K: the New chat button, opening the sidebar first (a run in progress keeps going in its own chat).
window.browser.onNewSidebarChat(async () => {
  if ($('toggle-sidebar').getAttribute('aria-pressed') !== 'true') await showSidebar(true);
  // A hidden sidebar can't take focus: wait (briefly) until it is really shown.
  for (let i = 0; i < 40 && document.body.classList.contains('sidebar-hidden'); i++) await new Promise((r) => setTimeout(r, 25));
  $('new-chat').click();
  const focusPrompt = () => $('prompt').focus({ preventScroll: true });
  focusPrompt();
  requestAnimationFrame(focusPrompt); // the new chat's reset can re-render the prompt area
  // A sidebar that was just opened is still visibility:hidden for a frame or two after the class comes off, and focus() on a hidden
  // element is ignored: keep trying until the prompt really has focus (the keyboard shortcut used to leave focus on the toggle button).
  for (let i = 0; i < 30 && document.activeElement !== $('prompt'); i++) { await new Promise((r) => requestAnimationFrame(r)); focusPrompt(); }
});

// ---------- full-page chat ("Ask AI" from the homepage) ----------

// fullChatTabId remembers which tab's chat should fill the whole content area; it survives
// switching to another tab (so switching back re-enters full mode) but is forgotten for good once
// that tab leaves the new-tab page or closes. The conversation itself is one shared chat either
// way — full mode is only ever a layout, never a separate thread.
let fullChatTabId = null;
let chatFull = false;
const isNewTabPage = (tab) => Boolean(tab) && !tab.url && !tab.page && !tab.error;

function enterFull() {
  if (chatFull) return;
  settleStill?.(); // (a sidebar change still waiting for its paint is finished first: it would otherwise hide the sidebar again under the full chat)
  chatFull = true;
  document.body.classList.add('chat-full');
  window.browser.setChatFull?.(true); // main hides the tab's native view; see layout() in main.js
  // Full mode has no docked-sidebar spring of its own; don't leave one (or its frozen-page snapshot) running underneath.
  revealAnim?.stop();
  revealAnim = null;
  heldRect = null;
  document.body.classList.remove('sidebar-moving');
  if (snapshot) thawPage();
  // Full mode ignores the spring (CSS forces width: 100%), but reset it so docking back later — which
  // does nothing but remove the chat-full class — lands on a fully open sidebar, not a stale partial one.
  document.body.classList.remove('sidebar-hidden');
  clearReveal();
  reveal = 1;
  $('toggle-sidebar').setAttribute('aria-pressed', 'true');
  window.assistant.sidebarState?.(true);
  reportTabSidebar(true, fullChatTabId); // [sidebar per tab] a full-page chat is the sidebar open, for its tab
  $('prompt').focus({ preventScroll: true });
}

// tell=false: a tab switch. Main keeps the chat tied to that tab (it shows the other tab's page by
// itself and hides this one again on the way back, with no flash), so it isn't told.
function exitFull(tell = true) {
  if (!chatFull) return;
  chatFull = false;
  document.body.classList.remove('chat-full');
  // Bounds before visibility: main should already have the docked size cached by the time it shows
  // the view again, instead of showing it at whatever (near-zero) size it was hidden at.
  reportBounds();
  // Docked on purpose (button, Escape, toggle): forget the tab too, or the next tab update re-enters.
  if (tell) { fullChatTabId = null; window.browser.setChatFull?.(false); }
}

// Tab switches and navigation leave (or re-enter) full mode from outside the chat; the toggle
// button, Escape and the dock icon below cover leaving it from inside the chat.
function watchFullChatTab(state) {
  if (fullChatTabId === null) return;
  const tab = state.tabs.find((t) => t.id === fullChatTabId);
  if (!tab || !isNewTabPage(tab)) { fullChatTabId = null; exitFull(); return; } // navigated away, or closed
  if (state.activeId === fullChatTabId) enterFull(); // switched back while still on the new-tab page
  else { // a different tab is active: dock back, but keep remembering this one
    if (!state.sidebar) showSidebar(false, { fromTab: true, instant: true }); // [sidebar per tab] that tab's sidebar is closed: no docked flash
    exitFull(false);
  }
}
window.browser.onTabs(watchFullChatTab);

// [sidebar per tab] Every tabs state names whether the sidebar is open on the tab in front. A tab switch (or the first state of a window,
// a tab moved here) shows that tab's answer; a state for the same tab only follows a change made elsewhere (a window showing a tab that
// shares its chat), and not while this window's own answer is on its way to main. A switch applies it at once, with no slide: main has
// already laid the incoming page out for its own sidebar (main.js fitTabSidebar), and a slide would show the tab left's snapshot over it.
let sidebarTabShown = null;
function followTabSidebar(state) {
  const switched = state.activeId !== sidebarTabShown;
  const first = sidebarTabShown === null;
  sidebarTabShown = state.activeId;
  if (chatFull) return; // a full-page chat is the sidebar open (watchFullChatTab docks it back when its tab is left)
  if (sidebarPending > 0 && (!switched || first)) return; // (a state sent before this window's own answer, which it already carries: the welcome, a click before the first state)
  const want = Boolean(state.sidebar);
  if (want !== ($('toggle-sidebar').getAttribute('aria-pressed') === 'true')) showSidebar(want, { fromTab: true, instant: first || switched, newTab: isNewTabPage(state.tabs.find((t) => t.id === state.activeId)) }); // (the state's own front tab: the strip may not have drawn it yet)
}
window.browser.onTabs(followTabSidebar);

$('dock-to-side').onclick = () => exitFull();
// Escape anywhere in the chat docks a full-page chat back, except inside the model picker's own
// search popup, which handles Escape itself (closing the popup, not the chat), and any menu, list or card
// that already used this Escape (closing itself: it prevented the default).
$('sidebar').addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !chatFull || e.defaultPrevented) return;
  if (e.target.closest('.model-picker, .more-menu, .chats-panel, .approval, [role="menu"], [role="dialog"]')) return;
  e.preventDefault();
  exitFull();
});

// "Ask AI" on the new-tab page: that tab's chat opens full-page instead of docking to the side.
window.browser.onAskFromHome?.(({ text, tabId }) => {
  fullChatTabId = tabId ?? lastTabState?.activeId ?? null;
  enterFull();
  askInNewChat(text); // a fresh chat each time; the previous one stays in the chat list
});
window.browser.onAskSelection((text) => {
  showSidebar(true);
  askInFreshChat(t('ask.selection', { text })); // [ask ai new chat] a new chat with that context
});
// [read aloud] Right-click → Read aloud / Read page aloud: read here, where the voice question, the progress and Stop show.
window.browser.onReadAloud?.((req) => {
  showSidebar(true);
  window.loadReadAloud?.().then((ra) => (req?.kind === 'page' ? ra?.readPage() : ra?.readText(String(req?.text || ''), req?.english !== false))).catch(() => {});
});
// [link peek] "Ask AI about it": the peeked page is now the tab in front; the sidebar opens on it with a question ready (selected, so typing replaces it).
window.browser.onPeekAsk?.(() => {
  showSidebar(true);
  if (!prompt.value.trim()) { prompt.value = t('peek.askPrompt'); prompt.dispatchEvent(new Event('input', { bubbles: true })); prompt.select(); }
  prompt.focus();
});

// "Ask AI about this" on a screenshot: the PNG (base64) goes into the sidebar's composer.
window.browser.onAttachImage?.(async (base64) => {
  showSidebar(true);
  try {
    const bytes = Uint8Array.from(atob(String(base64)), (c) => c.charCodeAt(0));
    await addFiles([new File([bytes], 'screenshot.png', { type: 'image/png' })]);
    prompt.focus();
  } catch { /* an unreadable image is skipped, as with a pasted one */ }
});

// [files] The quick picker (Ctrl+Shift+F; files-picker.js and .css, 19 KB) is loaded in an idle moment after start, or by the first key that
// asks for it, instead of being part of the bundle every window parses: the key opens it once it is there.
// Parts of the window loaded after start (here and below): the stylesheet first, then the scripts in order. Resolves true once they ran.
const laterLoads = {};
const loadLater = (css, ...scripts) => (laterLoads[css] ||= new Promise((done) => {
  const mark = (el) => { el.dataset.later = ''; return el; }; // (not part of startup: test/e2e/perf-budget.js leaves it out of the UI size)
  document.head.append(mark(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: css })));
  const next = (i) => (i === scripts.length ? done(true) : document.body.append(mark(Object.assign(document.createElement('script'), { src: scripts[i], onload: () => next(i + 1), onerror: () => done(false) }))));
  next(0);
}));
const loadFilesPicker = () => loadLater('files-picker.css', 'files-picker.js');
window.lumenFiles?.on('picker', () => loadFilesPicker().then((ok) => ok && window.filesPicker.open()));
setTimeout(() => (window.requestIdleCallback ? requestIdleCallback(loadFilesPicker, { timeout: 3000 }) : loadFilesPicker()), 2000);

// [account tabs] The address bar's account chip and the "Use another account" bar (account-tabs.js and .css): loaded the first time main sends
// a state for them (an account tab or a sign-in page in front), not part of the bundle.
window.browser.onAccountState?.((st) => { if (st || laterLoads['account-tabs.css']) loadLater('account-tabs.css', 'account-tabs.js').then(() => window.accountTabs?.draw(st)); });

// [offers] The "New in Lumen" card in the empty chat (offer-card.js and .css): loaded only when main has something to show
// after an update (it answers once startup has decided), not part of the bundle. From then on the card asks for itself.
setTimeout(() => window.assistant?.offers?.get().then((list) => { if (list?.items?.length) loadLater('offer-card.css', 'offer-card.js').then((ok) => ok && window.offerCard?.show(list)); }).catch(() => {}), 600);

// [translate] The address bar's translate button and infobar (translate.js and .css): loaded the first time a tab in front has something to
// show for them (a page in another language, a translation running), not part of the bundle. From then on the file follows the tabs itself.
// (called from the frontPage listener below: one more onTabs listener tips the renderer over its 10-listener warning)
const loadTranslate = (state) => {
  const st = state?.tabs?.find((x) => x.id === state.activeId)?.translate;
  if ((st && st.phase !== 'idle') && !laterLoads['translate.css']) loadLater('translate.css', 'translate.js').then((ok) => ok && window.translateBar?.draw(st));
};

// [media controls] The toolbar's media button and pop-up (media-hub.js and .css): loaded the first time a tab plays sound, not part of the
// bundle (the button stays hidden until then). Once loaded the file asks for the list and follows it itself.
const loadMediaHub = (list) => { if (Array.isArray(list) && list.length) loadLater('media-hub.css', 'media-hub.js'); };
window.browser.onMediaList?.(loadMediaHub);
window.browser.mediaList?.().then(loadMediaHub).catch(() => {});

// [profiles] The toolbar's profile button (profile-button.js and .css): loaded once there is more than one profile, not part of the bundle
// (with one profile the button stays hidden). The file asks for the profile itself and follows changes.
const loadProfileButton = (p) => { if (p?.count > 1) loadLater('profile-button.css', 'profile-button.js'); };
window.browser.profileInfo?.().then(loadProfileButton).catch(() => {});
window.browser.onProfileChanged?.(loadProfileButton);

// The command bar (Ctrl+K; command-bar.js, command-bar-match.js and .css): loaded by the first key that asks for it, not part of the bundle.
// "Ask AI: ..." in it arrives here as an event and goes to the sidebar chat, like "Ask AI about this" on a selection.
const loadCommandBar = () => loadLater('command-bar.css', 'command-bar-match.js', 'command-bar.js');
window.browser.onOpenCommandBar?.(() => loadCommandBar().then((ok) => ok && window.commandBar.toggle()));
document.addEventListener('cmdbar:ask', (e) => {
  const text = String(e.detail || '').trim();
  showSidebar(true);
  if (text) askInFreshChat(text); // [ask ai new chat]
  else if (!$('empty').hidden) $('new-chat').click(); // plain Ask AI: the sidebar opens on a new chat (an empty one is reused)
});

// [files] Alt+Enter in the Files picker (features/files.js): the chosen file goes into the sidebar's composer like a dropped one.
// [phone files] A file from the phone may bring its caption: it goes into an empty composer, never sent on its own.
window.lumenFiles?.on('attach-file', async ({ name, type, data, text }) => {
  showSidebar(true);
  try {
    await addFiles([new File([data], String(name || 'file'), { type: String(type || '') })]);
    if (typeof text === 'string' && text.trim() && !prompt.value.trim()) { prompt.value = text.trim(); prompt.dispatchEvent(new Event('input', { bubbles: true })); }
    prompt.focus();
  } catch { /* an unreadable file is skipped, as with a dropped one */ }
});

// ---------- settings: in lumen://settings; the sidebar keeps the search engine in sync ----------

window.assistant.onSearchEngine?.((engine) => { searchEngine = engine; });
window.assistant.getSettings().then((s) => {
  const current = s.searchEngines?.find((e) => e.id === s.searchEngine);
  if (current) searchEngine = current;
});

// Anything else dropped on the window must never navigate the UI itself (main.js refuses that too):
// a dropped file or web link opens as a new tab; text dropped into a text field still lands there.
const editableTarget = (el) => Boolean(el?.closest?.('input, textarea, [contenteditable=""], [contenteditable="true"]'));
const hasFiles = (dt) => [...(dt?.types || [])].includes('Files');
document.addEventListener('dragover', (e) => {
  if (e.defaultPrevented) return; // the sidebar is taking an image
  if (editableTarget(e.target) && !hasFiles(e.dataTransfer)) return;
  e.preventDefault();
});
document.addEventListener('drop', (e) => {
  if (e.defaultPrevented) return;
  if (editableTarget(e.target) && !hasFiles(e.dataTransfer)) return;
  e.preventDefault();
  if (e.dataTransfer.files.length) { window.browser.openFiles(e.dataTransfer.files); return; }
  const dropped = (e.dataTransfer.getData('text/uri-list') || '').split(/\r?\n/).find((l) => l && !l.startsWith('#'))
    || e.dataTransfer.getData('text/plain').trim();
  if (/^https?:\/\/\S+$/i.test(dropped || '')) window.browser.newTab(dropped);
});

// ---------- downloads indicator ----------

const downloadsBtn = $('downloads');
const RING = 2 * Math.PI * 10;
let downloadStates = new Map();
let pulseTimer = null;
const failedDownloads = new Set(); // ids that failed since the panel was last opened: the button is tinted while any remain

window.browser.onDownloads?.((list) => {
  if (!Array.isArray(list)) return;
  downloadsBtn.hidden = !list.length; // an emptied (cleared) list hides the button again
  if (!list.length) { downloadStates = new Map(); failedDownloads.clear(); downloadsBtn.classList.remove('progressing', 'finished', 'failed'); return; }
  const active = list.filter((d) => d.state === 'progressing');
  const sized = active.filter((d) => d.total > 0);
  const total = sized.reduce((s, d) => s + d.total, 0);
  const received = sized.reduce((s, d) => s + Math.min(d.received, d.total), 0);
  downloadsBtn.classList.toggle('progressing', active.length > 0);
  const fraction = total ? received / total : 0.08; // unknown size: a sliver, so the ring still reads as "working"
  downloadsBtn.querySelector('.ring-bar').style.strokeDashoffset = String(RING * (1 - fraction));

  const justFinished = list.some((d) => d.state === 'completed' && downloadStates.get(d.id) === 'progressing');
  for (const d of list) { if (d.state === 'interrupted' && downloadStates.get(d.id) === 'progressing') failedDownloads.add(d.id); else if (d.state !== 'interrupted') failedDownloads.delete(d.id); }
  downloadsBtn.classList.toggle('failed', failedDownloads.size > 0);
  downloadStates = new Map(list.map((d) => [d.id, d.state]));
  if (justFinished) {
    downloadsBtn.classList.remove('finished');
    void downloadsBtn.offsetWidth; // restart the animation
    downloadsBtn.classList.add('finished');
    clearTimeout(pulseTimer);
    pulseTimer = setTimeout(() => downloadsBtn.classList.remove('finished'), 2000);
  }

  const latest = list[0];
  const status = latest.state === 'progressing'
    ? (latest.total ? `${Math.round((latest.received / latest.total) * 100)}%` : t('downloads.downloading'))
    : latest.state === 'completed' ? t('downloads.done') : ['cancelled', 'interrupted'].includes(latest.state) ? t(`downloads.${latest.state}`) : latest.state;
  downloadsBtn.title = `${latest.name} — ${status}`;
});
for (const type of ['pointerenter', 'focus']) downloadsBtn.addEventListener(type, () => window.browser.warmDownloads?.(), { once: true });
downloadsBtn.onclick = () => {
  failedDownloads.clear();
  downloadsBtn.classList.remove('failed'); // (seen: the panel shows which one failed and why)
  const r = downloadsBtn.getBoundingClientRect();
  window.browser.openDownloadsMenu?.({ right: Math.round(r.right), bottom: Math.round(r.bottom) });
};

// Pause looping indicators (the live dot, the working line) while the window is in the background.
window.browser.onWindowFocus?.((focused) => document.body.classList.toggle('window-inactive', !focused));
window.browser.onWindowFullscreen?.((on) => document.body.classList.toggle('window-fullscreen', Boolean(on)));
// [agents out of sight] The one passive place for an outside agent's approvals: a count in the toolbar. It opens nothing by itself.
window.browser.onAgentsPending?.(({ count } = {}) => {
  const b = $('agents-pending');
  if (!b) return;
  b.hidden = !(count > 0);
  const n = $('agents-pending-count');
  if (n) n.textContent = count > 99 ? '99+' : String(count || 0);
});
$('agents-pending')?.addEventListener('click', () => window.browser.focusPendingAgent?.());
// [agent window] This window is an outside agent's own (Claude Code, Codex…): a badge in the toolbar says whose it is.
window.browser.onAgentWindow?.((info) => {
  const chip = $('agent-window-chip');
  document.body.classList.toggle('agent-window', Boolean(info));
  if (!chip) return;
  chip.hidden = !info;
  chip.textContent = info ? t('agentWindow.badge', { client: info.label }) : '';
  chip.title = info ? t('agentWindow.title', { client: info.label }) : '';
});

// ---------- the chat's hooks into the sidebar (chat-core.js) ----------

chatHost.running = () => reportBounds(); // the AI frame around the page appears and goes with a reply

// The AI working on its own (features/chat-runs.js): a dot on the toolbar button when a reply finished
// while the sidebar was closed, or a run (in any chat) waits for an OK; the Chats button shows the same
// for chats other than the open one. A notification clicked opens the sidebar on its chat.
window.assistant.sidebarState?.(!document.body.classList.contains('sidebar-hidden'));
window.assistant.onAttention?.(({ state } = {}) => {
  for (const id of ['toggle-sidebar', 'chat-history']) {
    const el = $(id);
    if (!el) continue;
    if (state) el.dataset.attention = state;
    else delete el.dataset.attention;
  }
});
window.assistant.onOpenChat?.(async ({ id } = {}) => {
  if (chatFull) exitFull();
  if ($('toggle-sidebar').getAttribute('aria-pressed') !== 'true') await showSidebar(true);
  await window.chatList?.openChat?.(id);
});
window.assistant.setup?.onWelcome?.(() => showSidebar(true)); // a fresh install: the sidebar opens on its welcome (chat-core.js)
// (not over the full-page chat in front: it shows the same card, and opening the sidebar beside it only repeated it)
let frontPage = null;
window.browser.onTabs((state) => { frontPage = state.tabs.find((x) => x.id === state.activeId)?.page || null; loadTranslate(state); });
chatHost.needSidebar = () => { if (frontPage !== 'chat' && document.body.classList.contains('sidebar-hidden')) showSidebar(true); };
chatHost.identity = (who, first) => {
  const button = $('toggle-sidebar');
  const name = who.setup ? t('toolbar.aiSetup') : who.name; // nothing connected: the button says what it is for
  button.title = `${name} (${navigator.platform.startsWith('Mac') ? '⌘J' : 'Ctrl+J'})`;
  button.dataset.assistant = who.name;
  button.classList.toggle('needs-setup', Boolean(who.setup));
  button.setAttribute('aria-label', name);
  button.style.setProperty('--assistant-tint', who.tint);
  const swap = () => {
    button.querySelector('svg')?.remove();
    button.insertAdjacentHTML('afterbegin', who.svg);
  };
  if (first || motionReduced()) swap();
  else {
    // Cross-fade: the old mark shrinks away, the new one springs in.
    button.classList.add('mark-out');
    setTimeout(() => { swap(); button.classList.remove('mark-out'); button.classList.add('mark-in'); setTimeout(() => button.classList.remove('mark-in'), 420); }, 120);
  }
};

// ---------- the full-page chat (lumen://chat, features/chat-page.js) ----------

// The button in the header, the menu item and Ctrl+Shift+L open this chat as a page; main folds the
// sidebar away when it opens and brings it back when the page's "Back to sidebar" closes it.
$('open-chat-page').onclick = () => window.assistant.openFullPage();
$('mission-btn').onclick = () => window.assistant.tasks?.openFull?.(); // lumen://tasks: everything the AI is doing
window.assistant.onSidebar?.((visible) => {
  // aria-pressed is the wish (showSidebar sets it at once), so two quick calls (open, back) end where the last one says.
  if (($('toggle-sidebar').getAttribute('aria-pressed') === 'true') !== Boolean(visible)) showSidebar(Boolean(visible));
});

startChat();

// ---------- AI agents over MCP (session B) ----------
// External agents (Claude Code, Codex, Antigravity…) drive the browser; their calls show here.

const mcpSteps = new Map(); // step id -> row
// "Opened by the AI", or by the app whose window it is in ("Opened by Claude Desktop") where that is known.
const openedNote = (tab) => (tab.openedByApp ? t('tabs.openedByApp', { client: tab.openedByApp }) : tab.aiChat ? t('tabs.aiOpenedFor', { chat: tab.aiChat }) : t('tabs.aiOpened')); // [ai tab finder] which chat

// ---------- other apps using Lumen (features/external-apps.js, Settings → AI → Let other apps use Lumen) ----------
// A pill per app that is working (or paused), with Stop and Take over; and a pill like the update one (Allow this time / Deny) when an app that has not been allowed
// yet wants to connect. Both come from main's external:state (the app's own window gets only its own pill).
(() => {
  const pills = $('external-pills');
  const bar = $('external-bar');
  if (!pills || !bar || !window.assistant.externalApps) return;
  const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls || '', ...(text !== undefined ? { textContent: text } : {}) });
  const button = (cls, label, onclick) => Object.assign(el('button', cls, label), { type: 'button', onclick });
  // A short note that says the app was handed back (the pill goes with it: an idle app has none).
  function toast(text) {
    document.querySelector('.external-toast')?.remove();
    const note = el('div', 'external-toast', text);
    note.setAttribute('role', 'status');
    document.body.append(note);
    setTimeout(() => note.remove(), 3500);
  }
  const pausedBefore = new Map(); // app id -> name, for the apps that were paused at the last state
  function render(state) {
    const active = state?.active || [];
    const nowPaused = new Map(active.filter((a) => a.paused).map((a) => [a.id, a.name]));
    for (const [id, name] of pausedBefore) if (!nowPaused.has(id)) toast(t('external.resumedToast', { client: name }));
    pausedBefore.clear();
    for (const [id, name] of nowPaused) pausedBefore.set(id, name);
    document.body.classList.toggle('external-paused', nowPaused.size > 0);
    const chip = $('agent-window-chip');
    if (chip && document.body.classList.contains('agent-window')) { // (the agent's own window says whose it is, and who is in control)
      chip.dataset.base ||= chip.textContent;
      chip.textContent = nowPaused.size ? t('agentWindow.paused') : chip.dataset.base;
    }
    pills.replaceChildren(...active.map((a) => {
      const pill = el('div', 'external-pill' + (a.paused ? ' paused' : ''));
      pill.setAttribute('role', 'status');
      pill.dataset.appId = a.id;
      pill.dataset.state = a.paused ? 'paused' : 'working';
      const text = el('span', 'external-pill-text', t(a.paused ? 'external.pausedYou' : 'external.working', { client: a.name }));
      pill.title = text.textContent;
      if (!document.body.classList.contains('agent-window')) { // (in its own window it already is where it works)
        pill.classList.add('external-show'); text.setAttribute('role', 'button'); text.tabIndex = 0;
        pill.title = t('external.showTitle', { client: a.name });
        const show = () => window.assistant.externalApps.send('show', a.id);
        pill.addEventListener('click', (ev) => { if (!ev.target.closest('button')) show(); }); // (the whole pill but its buttons: in a compact toolbar the words are hidden)
        text.addEventListener('keydown', (ev) => { if ((ev.key === 'Enter' && !isImeEnter(ev)) || ev.key === ' ') { ev.preventDefault(); show(); } });
      }
      const withIcon = (btn, icon) => { const g = el('span', 'external-btn-icon', icon); g.setAttribute('aria-hidden', 'true'); btn.prepend(g); return btn; };
      pill.append(el('span', 'agent-dot'), text,
        a.paused
          ? withIcon(button('external-resume', t('external.resume'), () => window.assistant.externalApps.send('resume', a.id)), '▶')
          : withIcon(button('external-takeover', t('external.takeOver'), () => window.assistant.externalApps.send('takeover', a.id)), '✋'),
        button('external-stop', t('external.stop'), () => window.assistant.externalApps.send('stop', a.id)));
      const main = pill.querySelector(a.paused ? '.external-resume' : '.external-takeover');
      main.title = t(a.paused ? 'external.resumeTitle' : 'external.takeOverTitle', { client: a.name });
      return pill;
    }));
    pills.hidden = !active.length;
    const ask = (state?.prompts || [])[0];
    if (!ask) { bar.hidden = true; bar.replaceChildren(); delete bar.dataset.promptId; return; }
    if (bar.dataset.promptId === ask.id) return;
    bar.dataset.promptId = ask.id;
    const answer = (decision) => window.assistant.externalApps.answer(ask.id, decision);
    const full = t('external.wants', { client: ask.name }); // (the whole warning: on hover and for screen readers; the pill shows the short form)
    const dot = el('span', 'update-dot'); dot.setAttribute('aria-hidden', 'true');
    // The sentence in three parts around the app's name, so a compact toolbar can keep just the name (external-apps.css).
    const MARK = '⁣'; // (an invisible separator no translation or app name contains)
    const [before = '', after = ''] = t('external.wantsShort', { client: MARK }).split(MARK);
    const words = el('span', 'update-text external-ask-text');
    words.append(el('span', 'ea-rest', before), el('span', 'ea-name', ask.name), el('span', 'ea-rest', after));
    // A Claude Code with no token: the cause is the missing key, so fix that here, once (Settings has the same button).
    const setupKey = !ask.claudeCode || !window.assistant.externalApps.connectClaudeCode ? null : button('external-ask-btn external-setup-key', t('external.setupKey'), async () => {
      setupKey.disabled = true;
      setupKey.textContent = t('external.setupBusy');
      const r = await window.assistant.externalApps.connectClaudeCode().catch((err) => ({ ok: false, error: err.message }));
      setupKey.disabled = false;
      setupKey.textContent = t(r.ok ? 'external.setupDone' : 'external.setupFailed');
      setupKey.title = r.ok ? r.message : r.error || '';
    });
    bar.replaceChildren(dot, words, ...(setupKey ? [setupKey] : []),
      button('primary external-ask-btn', t('external.allow'), () => answer('allow')),
      button('external-ask-btn', t('external.always'), () => answer('always')), // ("Always allow": remembered by name, revocable in Settings; the agent's first tool call waits for this answer)
      button('external-ask-btn', t('external.deny'), () => answer('deny')));
    bar.title = full;
    bar.setAttribute('aria-description', full);
    bar.hidden = false;
  }
  window.assistant.externalApps.on(render);
  window.assistant.externalApps.state().then(render).catch(() => {});
})();
let mcpPillText = null;
// The pill says an outside agent is acting: a tool call of an MCP agent is running, or a CDP client (Playwright)
// is attached. A connected-but-idle MCP agent (Claude Code keeps its session open all day) and Lumen's own
// engine sessions don't count. It holds for a moment after the last call so a run of calls doesn't flicker,
// and the chat gets one line the first time each agent connects in this window, never one per session.
const MCP_PILL_HOLD_MS = 1500;
const mcpRunning = new Set(); // ids of the MCP tool calls in flight
let mcpCdpActive = false;
let mcpWho = '';
let mcpPillTimer = null;
// [quiet MCP] An outside agent works in a window of its own (features/agent-windows.js), and its steps are sent only
// there. In that window they are the pill's text (the latest step, replacing the one before), never rows in a chat; nothing
// of them reaches the window the user is working in. mcpStepNow is the label shown; mcpLastRow lets a repeat collapse.
let mcpStepNow = '';
let mcpLastRow = null;

// The toolbar pill, clicked: where the AI is working. An outside agent ("being driven by"): its own window comes forward. The sidebar's AI
// working in another tab: that tab. (On the tab it works in, the pill is about this page: nothing to go to.)
$('agent-pill')?.addEventListener('click', (ev) => {
  if (ev.target.closest('button') || document.body.classList.contains('agent-window')) return;
  if (document.body.classList.contains('mcp-active')) window.assistant.externalApps.send('show');
  else if (document.body.classList.contains('agent-away')) window.assistant.showAgentTarget?.();
});
function mcpPillRefresh() {
  const driving = mcpCdpActive || mcpRunning.size > 0;
  const showPill = () => {
    document.body.classList.toggle('mcp-active', driving);
    const text = document.querySelector('#agent-pill span:not(.agent-dot)');
    if (!text) return;
    if (mcpPillText === null) mcpPillText = text.textContent;
    text.textContent = driving ? (document.body.classList.contains('agent-window') && mcpStepNow ? mcpStepNow : t('mcp.driving', { client: mcpWho })) : mcpPillText;
    $('agent-pill').title = text.textContent; // (the tooltip carries the full words when a compact toolbar shows only a short label)
  };
  clearTimeout(mcpPillTimer);
  if (driving) showPill();
  else mcpPillTimer = setTimeout(showPill, MCP_PILL_HOLD_MS);
}

function mcpStepRow(event) {
  const label = event.label || (TOOL_LABELS[event.name] || (() => unknownLabel(event)))(event.input || {});
  if (document.body.classList.contains('agent-window')) { mcpStepNow = `${event.clientName}: ${label}`; return; } // the pill says it; no chat row
  const step = document.createElement('div');
  step.className = 'step running mcp-step';
  step.innerHTML = '<span class="step-detail"></span>';
  step.firstChild.textContent = `${event.clientName}: ${label}`;
  step.title = step.firstChild.textContent;
  mcpSteps.set(event.id, step);
  // The same step again straight after itself is one line with a count, not a column of copies.
  const prev = mcpLastRow;
  if (prev && prev.isConnected && prev.dataset.mcpText === step.title && prev === $('messages').lastElementChild) {
    prev.dataset.mcpCount = String(Number(prev.dataset.mcpCount || 1) + 1);
    prev.firstChild.textContent = `${step.title} ×${prev.dataset.mcpCount}`;
    prev.className = 'step running mcp-step';
    mcpSteps.set(event.id, prev);
    return;
  }
  step.dataset.mcpText = step.title;
  mcpLastRow = step;
  append(step);
}

window.assistant.onMcpEvent?.((event) => {
  switch (event.type) {
    case 'session': {
      // MCP sessions carry `engine` (null for an outside agent) and only announce; the CDP proxy's don't and drive the pill.
      if (!('engine' in event)) { mcpCdpActive = Boolean(event.active || event.remaining > 0); if (mcpCdpActive) mcpWho = event.clientName; mcpPillRefresh(); }
      break; // an outside agent connecting says nothing in the user's chat (it has a window of its own; the chip there names it)
    }
    case 'tool':
      mcpStepRow(event);
      mcpRunning.add(event.id);
      mcpWho = event.clientName;
      mcpPillRefresh();
      break;
    case 'tool_update': { // the specific label of a step already shown (an outside agent's usually came in its 'tool' event)
      if (document.body.classList.contains('agent-window')) { if (event.label) { mcpStepNow = `${event.clientName}: ${event.label}`; mcpPillRefresh(); } break; }
      const step = mcpSteps.get(event.id);
      if (!step || !event.label || !step.firstChild || step.dataset.mcpCount) break;
      step.firstChild.textContent = `${event.clientName}: ${event.label}`;
      step.title = step.firstChild.textContent;
      step.dataset.mcpText = step.title;
      break;
    }
    case 'tool_done': {
      mcpRunning.delete(event.id);
      mcpPillRefresh();
      const step = mcpSteps.get(event.id);
      if (!step) break;
      step.className = `step mcp-step ${event.ok ? 'done' : 'failed'}`;
      if (!event.ok && event.error) step.append(Object.assign(document.createElement('span'), { className: 'step-error', textContent: event.error }));
      mcpSteps.delete(event.id);
      break;
    }
    case 'approval': {
      // (An outside agent's card is quiet: with the sidebar closed the AI button carries a badge instead, and the card waits for the user.)
      if (document.body.classList.contains('sidebar-hidden') && !event.quiet) showSidebar(true);
      showApproval(event.approvalId, event.host, { action: event.action, title: event.title, query: event.query, upload: event.upload });
      const card = approvals.get(event.approvalId)?.card;
      const title = card?.querySelector('.approval-title');
      const vars = { client: event.clientName, host: event.host, file: event.host, query: event.query };
      const uploading = event.action === 'upload' || event.action === 'upload-pick'; // [uploads]
      if (title && uploading) title.textContent = t(event.action === 'upload' ? 'mcp.approval.upload' : 'mcp.approval.uploadPick', { ...vars, names: (event.upload?.files || []).map((x) => x.name).join(', ') });
      else if (title) title.textContent = t(event.query !== undefined ? 'mcp.approval.search' : event.action === 'open' ? 'mcp.approval.open' : event.action === 'pdf' ? 'mcp.approval.pdf' : event.action === 'script' ? 'mcp.approval.script' : event.note === 'save-pdf' ? 'mcp.approval.savePdf' : 'mcp.approval.interact', vars); // ([save as pdf] what is saved, and where)
      card?.querySelector('.approval-always')?.remove(); // auto-allow is for the sidebar's AI only
      if (event.action === 'open' && event.query === undefined) { const detail = card?.querySelector('.approval-detail'); if (detail) detail.textContent = t('mcp.approval.detail.open'); }
      card?.setAttribute('aria-label', title?.textContent || '');
      break;
    }
    case 'approval_done':
      resolveApproval(event.approvalId, event.ok, event.names);
      break;
  }
});

// The toolbar's pills (an update, "<AI> is using this tab") never crowd the address field: the end column goes compact in steps,
// data-compact 1 (a dot and a short label), 2 (icons only), 3 and 4 (the start side's spare room, then part of the address's, go to this column; styles.css), as far as it takes to fit. It tries each step from the
// full pills down and keeps the first that leaves every item whole inside the column, clear of the address and inside the window,
// whatever mix of pills, extension icons and window width there is. (Offsets, not rects: the pills slide in with a transform.)
(() => {
  const end = document.querySelector('.toolbar-end');
  const omni = document.querySelector('.omnibox');
  if (!end || !omni) return;
  const fits = () => {
    const kids = [...end.children].filter((c) => c.getClientRects().length);
    if (!kids.length) return true;
    const box = end.getBoundingClientRect();
    const last = kids[kids.length - 1];
    return box.left >= omni.getBoundingClientRect().right - 0.5 && box.right <= innerWidth + 0.5
      && kids[0].offsetLeft >= end.offsetLeft - 0.5 && last.offsetLeft + last.offsetWidth <= end.offsetLeft + end.offsetWidth + 0.5;
  };
  let fitting = false;
  const fitToolbarPills = () => {
    if (fitting) return;
    fitting = true;
    try {
      let level = 0;
      end.dataset.compact = '0';
      while (level < 4 && !fits()) end.dataset.compact = String(++level);
    } finally { fitting = false; }
  };
  const ro = new ResizeObserver(fitToolbarPills);
  ro.observe(end);
  ro.observe(document.querySelector('.toolbar'));
  const mo = new MutationObserver(fitToolbarPills); // (a pill shown or hidden, its words changed, a button toggled)
  mo.observe(end, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
  mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  fitToolbarPills();
})();

// Stop on the pill ends external sessions when the sidebar agent isn't running.
$('agent-stop')?.addEventListener('click', () => {
  if (document.body.classList.contains('mcp-active') && !running) window.assistant.stopMcp?.();
});

// [settings] UI preferences set in lumen://settings, and the accent colour: ui-prefs.js (shared with the chat page).
