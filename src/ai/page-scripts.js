// Scripts injected into web pages via webContents.executeJavaScript.
// Every argument interpolated here is either a validated integer or passed through JSON.stringify.
//
// read_page stores the elements it lists in window.__claudeEls (index = id - 1) so later actions
// can find them again, including elements inside open shadow roots and same-origin iframes. With
// frames.js reading every embedded frame in its own isolated world (readPage(..., { frames: false })),
// each frame keeps its own registry and the walk stops at iframes.

const { resolveUploadTarget } = require('../features/upload-files');

const TEXT_CHUNK = 12000;
const ELEMENT_PAGE = 150;
const STABLE_MAX = 3000; // [stable ids] slots a page keeps before its ids start over at 1

// What read_page lists as a clickable thing; link hints (features/link-hints-page.js) look for the same elements.
const CLICKABLE_SELECTOR = [
  'a[href]', 'button', 'input:not([type=hidden])', 'textarea', 'select', 'summary',
  '[role=button]', '[role=link]', '[role=tab]', '[role=menuitem]', '[role=checkbox]',
  '[role=radio]', '[role=option]', '[role=combobox]', '[role=searchbox]', '[role=textbox]',
  '[role=switch]', '[role=slider]', '[contenteditable=""]', '[contenteditable=true]', '[onclick]', '[draggable=true]',
].join(',');

// The page's visible text. document.body.innerText leaves out open shadow roots (web components), so
// on a page that has them the text is put together from the rendered tree: the components' text
// where they are, a slot's assigned nodes in place of the slot, hidden elements left out.
const PAGE_TEXT = `
  const pageText = (doc) => {
    const body = doc.body;
    if (!body) return '';
    const hosts = [];
    const findHosts = (root) => { for (const el of root.querySelectorAll('*')) if (el.shadowRoot && el.id !== '__lumen-agent-cursors') { hosts.push(el); findHosts(el.shadowRoot); } }; // (never the AI's own cursors: agentCursor)
    findHosts(doc);
    if (!hosts.length) return body.innerText;
    const holds = new Set(); // elements with a shadow host at or below them
    for (const host of hosts) for (let el = host; el && !holds.has(el); el = el.parentElement || el.getRootNode().host) holds.add(el);
    const view = doc.defaultView;
    const textOf = (node) => {
      if (node.nodeType === 3) return node.nodeValue.replace(/\\s+/g, ' ');
      if (node.nodeType !== 1 || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(node.tagName)) return '';
      const s = view.getComputedStyle(node);
      if (s.display === 'none') return '';
      let inner;
      if (!holds.has(node)) inner = s.visibility === 'hidden' ? '' : node.innerText || '';
      else {
        const assigned = node.tagName === 'SLOT' ? node.assignedNodes({ flatten: true }) : [];
        const kids = node.shadowRoot ? node.shadowRoot.childNodes : assigned.length ? assigned : node.childNodes;
        inner = [...kids].map(textOf).join('');
      }
      return /^inline/.test(s.display) || s.display === 'contents' ? inner : '\\n' + inner + '\\n';
    };
    return textOf(body).replace(/[ \\t]*\\n[ \\t]*/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
  };
`;

const HELPERS = `
  // Brings an element on screen for a click or typing. One that is already fully in view stays where it is: centring it every time moved
  // the page under the user's eyes at each step of a task (a visible jump per click).
  const bringIntoView = (el, inline) => {
    const w = el.ownerDocument.defaultView;
    const r = el.getBoundingClientRect();
    if (r.top >= 0 && r.left >= 0 && r.bottom <= w.innerHeight && r.right <= w.innerWidth) return;
    el.scrollIntoView(inline ? { block: 'center', inline: 'center', behavior: 'instant' } : { block: 'center', behavior: 'instant' });
  };
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const s = el.ownerDocument.defaultView.getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0';
  };
  const clean = (s) => (s || '').trim().replace(/\\s+/g, ' ');
  // [browser control] Is b part of a, or a of b, across shadow roots and slots (a web component's button and the text slotted into it, its
  // host as hit-testing returns it from outside)? contains() sees through neither.
  const composedUp = (n) => n.assignedSlot || n.parentNode || (n.host instanceof Element ? n.host : null);
  const within = (inner, outer) => { for (let n = inner, i = 0; n && i < 60; n = composedUp(n), i++) if (n === outer) return true; return false; };
  const sameComposed = (a, b) => within(a, b) || within(b, a);
  // The text a user sees in an element through the flat tree: <slot>s show the nodes assigned to them, shadow hosts their shadow root.
  const slottedText = (el) => {
    if (!el.querySelector('slot') && !el.shadowRoot) return '';
    let out = '';
    const visit = (n, depth) => {
      if (depth > 12 || out.length > 200) return;
      if (n.nodeType === 3) { out += n.nodeValue; return; }
      if (n.nodeType !== 1 || /^(SCRIPT|STYLE|TEMPLATE)$/.test(n.tagName)) return;
      if (n.tagName === 'SLOT') { const a = n.assignedNodes({ flatten: true }); for (const c of (a.length ? a : n.childNodes)) visit(c, depth + 1); return; }
      for (const c of (n.shadowRoot ? n.shadowRoot.childNodes : n.childNodes)) visit(c, depth + 1);
    };
    visit(el, 0);
    return clean(out);
  };
  const accessibleName = (el) => {
    const doc = el.ownerDocument;
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const text = clean(by.split(/\\s+/).map((id) => doc.getElementById(id)?.innerText || '').join(' '));
      if (text) return text;
    }
    const aria = clean(el.getAttribute('aria-label'));
    if (aria) return aria;
    if (el.labels && el.labels.length) {
      // Strip the control itself from wrapping labels, so a select's options don't leak into its name.
      const text = clean([...el.labels].map((l) => {
        const copy = l.cloneNode(true);
        copy.querySelectorAll('select, textarea, input, button').forEach((n) => n.remove());
        return copy.textContent;
      }).join(' '));
      if (text) return text;
    }
    if (el.tagName === 'INPUT' && ['submit', 'button', 'reset'].includes(el.type)) return clean(el.value);
    if (el.tagName !== 'SELECT') {
      const text = clean(el.innerText);
      if (text) return text;
      const slotted = slottedText(el); // a web component's button: its words come through a <slot> (innerText does not follow it)
      if (slotted) return slotted;
      const img = el.querySelector('img[alt]');
      if (img && clean(img.alt)) return clean(img.alt);
    }
    return clean(el.getAttribute('placeholder') || el.title || el.name || '');
  };
  // A field whose value is a secret, never read out: a password field, or one marked as a password
  // (autocomplete current-password / new-password, a name like "password"): a page's "show password"
  // button turns the field into a text field, but its value is still the password.
  const secretField = (el) => el.tagName === 'INPUT' && (String(el.type).toLowerCase() === 'password'
    || /password|one-time-code/i.test(el.getAttribute('autocomplete') || '') || /pass(word|wd|code)|pwd/i.test((el.name || '') + ' ' + (el.id || '')));
  // [AI sign-in] A password the AI may not type (Lumen fills it: sign_in). A one-time code field is a secret to read but the AI types the
  // code the user or their email gave, so it stays typeable.
  const passwordInput = (el) => secretField(el) && !/one-time-code/i.test(el.getAttribute('autocomplete') || '')
    && (String(el.type).toLowerCase() === 'password' || /password/i.test(el.getAttribute('autocomplete') || '') || /pass(word|wd)|pwd/i.test((el.name || '') + ' ' + (el.id || '')));
  const entryFor = (id) => {
    const entry = (window.__claudeEls || [])[id - 1];
    return entry && entry.el.isConnected ? entry : null;
  };
${PAGE_TEXT}
`;

// frames: false leaves iframes to frames.js (each read in its own frame); they are only counted.
// list: false returns the text and the element count only (read_page's default: the model works from
// compact outlines and find, and the 150-element JSON list cost more than the page's text); the registry
// is built either way, so ids still resolve.
function readPage(textOffset, elementOffset, { frames = true, list = true } = {}) {
  return `(() => {
    ${HELPERS}
    const selector = ${JSON.stringify(CLICKABLE_SELECTOR)};
    const registry = [];
    let crossOriginFrames = 0;
    // A styled label is often the only visible part of a file upload (its input is hidden): it can be named to upload_file.
    const fileLabel = (el) => el.tagName === 'LABEL' && Boolean(el.control) && el.control.tagName === 'INPUT' && el.control.type === 'file';
    const walk =(root, chain) => {
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot && el.id !== '__lumen-agent-cursors') walk(el.shadowRoot, chain); // (never the AI's own cursors: agentCursor)
        if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
          let doc = null;
          try { doc = ${frames ? 'el.contentDocument' : 'null'}; } catch {}
          if (doc && doc.body) { if (isVisible(el)) walk(doc, [...chain, el]); }
          else if (isVisible(el)) crossOriginFrames++;
          continue;
        }
        if (!(el.matches(selector) || fileLabel(el)) || el.disabled || !isVisible(el)) continue;
        registry.push({ el, chain });
      }
    };
    walk(document, []);
    // [stable ids] A read of the same page keeps the ids it gave before: an element still listed keeps its id, one that went keeps
    // its slot (marked gone, so an action on it fails as gone), and new elements get new ids after the last one. Several agents
    // (Claude Code or Codex sub-agents, acting helpers) can work on one tab, and one agent's read never renumbers the ids another
    // is about to use. A page that has piled up STABLE_MAX slots starts over at 1. A new document starts over (its window is new).
    const kept = window.__claudeEls;
    if (Array.isArray(kept) && kept.length && kept.length + registry.length <= ${STABLE_MAX}) {
      const fresh = new Map(registry.map((e) => [e.el, e]));
      const goneEl = window.__lumenGoneEl || (window.__lumenGoneEl = document.createElement('span'));
      const merged = kept.map((e) => {
        const now = e && !e.gone ? fresh.get(e.el) : null;
        if (now) { fresh.delete(e.el); return now; }
        if (e && e.pinned && !e.gone && e.el.isConnected) return e; // [browser control] an element find or a text click gave an id to (no control): kept while it is on the page
        if (e && !e.gone && e.el !== goneEl && e.el.isConnected) return { ...e, hidden: true }; // [browser control] still in the page, only hidden now (a closed tab, section or menu): its id stays, for when it shows again
        return { el: goneEl, chain: [], label: '', gone: true, was: e && typeof (e.was || e.label) === 'string' ? (e.was || e.label) : '' }; // (was: its name, so an action on it says what it was and its id now: agent.js staleIdText)
      });
      for (const e of fresh.values()) merged.push(e);
      registry.length = 0;
      registry.push(...merged);
    }
    window.__claudeEls = registry;

    const listing = ${list ? 'true' : 'false'};
    const page = registry.slice(${elementOffset}, ${elementOffset + ELEMENT_PAGE});
    const elements = page.map((entry, i) => {
      const { el, chain } = entry;
      const id = ${elementOffset} + i + 1;
      if (entry.gone || entry.hidden) return null;
      const label = accessibleName(el).slice(0, 80);
      entry.label = label;
      if (!listing) return null;
      const item = { id, tag: el.tagName.toLowerCase(), label };
      const kind = el.getAttribute('role') || (el.tagName === 'INPUT' ? el.type : null);
      if (kind) item.kind = kind;
      if (el.tagName === 'A') item.href = (el.origin === location.origin ? el.href.slice(el.origin.length) || '/' : el.href).slice(0, 80);
      if ((el.type === 'radio' || el.type === 'checkbox') && el.name) item.group = el.name;
      if ('value' in el && el.tagName !== 'BUTTON' && el.value && !secretField(el) &&
          el.type !== 'radio' && el.type !== 'checkbox' && el.value !== label) item.value = String(el.value).slice(0, 80);
      if (el.tagName === 'SELECT') item.options = [...el.options].slice(0, 30).map((o) => o.text.trim());
      if (el.checked) item.checked = true;
      if (chain.length) item.inFrame = true;
      const r = el.getBoundingClientRect();
      if (!chain.length && (r.bottom < 0 || r.top > innerHeight)) item.offscreen = true;
      return item;
    });
    // Name the rest too, so step labels work for ids on later pages.
    registry.forEach((entry) => { if (entry.label === undefined) entry.label = accessibleName(entry.el).slice(0, 80); });

    const text = pageText(document).replace(/\\n{3,}/g, '\\n\\n');
    const start = ${textOffset};
    const end = start + ${TEXT_CHUNK};
    if (!listing) {
      return {
        url: location.href,
        title: document.title,
        text: text.slice(start, end),
        textRange: [start, Math.min(end, text.length)],
        totalTextChars: text.length,
        moreTextAvailable: text.length > end,
        scroll: { y: Math.round(scrollY), pageHeight: document.documentElement.scrollHeight, viewportHeight: innerHeight },
        totalElements: registry.length,
        elementsNotListed: true,
        crossOriginFrames,
      };
    }
    return {
      url: location.href,
      title: document.title,
      text: text.slice(start, end),
      textRange: [start, Math.min(end, text.length)],
      totalTextChars: text.length,
      moreTextAvailable: text.length > end,
      scroll: { y: Math.round(scrollY), pageHeight: document.documentElement.scrollHeight, viewportHeight: innerHeight },
      elements: elements.filter(Boolean),
      elementRange: [${elementOffset + 1}, ${elementOffset} + page.length],
      totalElements: registry.length,
      moreElementsAvailable: registry.length > ${elementOffset + ELEMENT_PAGE},
      crossOriginFrames,
    };
  })()`;
}

// Scrolls the element into view, flashes a ring on it, and reports its center in tab coordinates.
function locate(id) {
  return `(() => {
    ${HELPERS}
    const entry = entryFor(${id});
    if (!entry) return null;
    const { el, chain } = entry;
    bringIntoView(el, true);
    let r = el.getBoundingClientRect();
    const root = el.getRootNode();
    const hitAt = (box) => (root.elementFromPoint ? root : el.ownerDocument).elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    const over = (h) => !(h && (h === el || el.contains(h) || h.contains(el) || sameComposed(el, h)));
    let hit = hitAt(r);
    // [browser control] Under a sticky header or a fixed bar (in view, but the bar is on top): the middle of the window is clear of them.
    if (over(hit)) {
      let layer = null;
      for (let n = hit; n && n.nodeType === 1 && n !== el.ownerDocument.body; n = n.parentElement) { const p = getComputedStyle(n).position; if (p === 'fixed' || p === 'sticky') { layer = n; break; } }
      const lr = layer && layer.getBoundingClientRect();
      if (lr && lr.width * lr.height < innerWidth * innerHeight * 0.4) { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); r = el.getBoundingClientRect(); hit = hitAt(r); }
    }
    let x = r.left + r.width / 2, y = r.top + r.height / 2;
    const covered = over(hit);
    const disabled = Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true' || el.closest('fieldset[disabled]'));
    for (let i = chain.length - 1; i >= 0; i--) {
      const f = chain[i].getBoundingClientRect();
      x += f.left + chain[i].clientLeft;
      y += f.top + chain[i].clientTop;
    }
    const ring = document.createElement('div');
    ring.setAttribute('data-lumen-ui', ''); // (Lumen's own: the settle wait and the registry check ignore it, agent.js domQuiet)
    ring.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;width:28px;height:28px;margin:-14px 0 0 -14px;' +
      'border:2px solid #0a84ff;border-radius:50%;box-shadow:0 0 0 4px rgba(10,132,255,.28);' + (matchMedia('(prefers-reduced-motion: reduce)').matches ? '' : 'transition:opacity .5s .3s;') +
      'left:' + x + 'px;top:' + y + 'px';
    document.documentElement.appendChild(ring);
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches; // (no fade: it stays a moment, then goes)
    if (!still) requestAnimationFrame(() => { ring.style.opacity = '0'; });
    setTimeout(() => ring.remove(), still ? 600 : 900);
    return { x: Math.round(x), y: Math.round(y), covered, disabled, hidden: !isVisible(el), tag: el.tagName.toLowerCase(), label: entry.label || accessibleName(el) };
  })()`;
}

// [agent cursors] The AI's cursor on the page: an arrow in its color with its name, moved to the element it acts on, so the user can see
// where the AI works and what it does there. The lead AI's is "Lumen" in blue; a helper's or sub-agent's has its own color and name, so
// several agents on one page can be told apart. `id` is the element (null: the middle of the page's right side, for a scroll). opts:
//   action  a word after the name while it acts ("Lumen · Clicking"); empty: the name alone
//   kind    'click' (a ripple where it clicks, after the arrow arrives), 'type' or 'hover' (the element outlined for a moment), 'scroll'
// One cursor per agent (by tag.key), in a shadow root so the page's CSS can't restyle it, never taking clicks, fading out CURSOR_IDLE_MS after
// its last move. The page reads skip its host by its id (pageText, readPage's walk, snapshot.js), so its words never reach the AI as page text.
const CURSOR_IDLE_MS = 8000;
const CURSOR_CSS = '.c{position:fixed;left:0;top:0;transition:transform .35s cubic-bezier(.2,.8,.2,1),opacity .4s;will-change:transform;font:600 11px/1.3 system-ui,sans-serif}'
  + '.c svg{display:block;filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.35))}'
  + '.c span{position:absolute;left:14px;top:16px;padding:2px 7px;border-radius:9px;color:#fff;white-space:nowrap;box-shadow:0 1px 3px rgba(0,0,0,.3)}'
  + '.ring{position:fixed;width:28px;height:28px;margin:-14px 0 0 -14px;border-radius:50%;border:2px solid;opacity:0;animation:ring .55s ease-out .32s 1 both}'
  + '@keyframes ring{0%{transform:scale(.3);opacity:.9}100%{transform:scale(1.6);opacity:0}}'
  + '.box{position:fixed;border:2px solid;border-radius:6px;opacity:0;animation:box 1.1s ease-out 1 both}'
  + '@keyframes box{0%{opacity:0}15%{opacity:.9}70%{opacity:.6}100%{opacity:0}}'
  + '@media (prefers-reduced-motion:reduce){.c{transition:none}.ring,.box{animation-duration:.01s}}';
function agentCursor(id, tag, opts = {}) {
  const key = String(tag?.key || '').slice(0, 80);
  const color = /^#[0-9a-f]{6}$/i.test(String(tag?.color || '')) ? tag.color : '#ff375f';
  const name = String(tag?.label || 'Helper').slice(0, 40);
  const action = String(opts.action || '').slice(0, 40);
  const kind = ['click', 'type', 'hover', 'scroll'].includes(opts.kind) ? opts.kind : '';
  return `(() => {
    ${HELPERS}
    let r = null;
    if (${id == null ? 'false' : 'true'}) {
      const entry = entryFor(${Number(id)});
      if (!entry || entry.chain.length) return false;
      r = entry.el.getBoundingClientRect();
      if (!r.width && !r.height) return false;
    }
    const x = r ? Math.round(r.left + Math.min(r.width / 2, 40)) : Math.round(innerWidth - 60), y = r ? Math.round(r.top + r.height / 2) : Math.round(innerHeight / 2);
    let host = document.getElementById('__lumen-agent-cursors');
    if (!host || !host.shadowRoot) {
      host = document.createElement('div');
      host.id = '__lumen-agent-cursors';
      host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;contain:strict;';
      host.attachShadow({ mode: 'open' }).innerHTML = '<style>' + ${JSON.stringify(CURSOR_CSS)} + '</style>';
      document.documentElement.appendChild(host);
    }
    const root = host.shadowRoot;
    const key = ${JSON.stringify(key)};
    const color = ${JSON.stringify(color)};
    let c = [...root.querySelectorAll('.c')].find((n) => n.dataset.key === key);
    if (!c) {
      c = document.createElement('div');
      c.className = 'c';
      c.dataset.key = key;
      c.innerHTML = '<svg width="18" height="22" viewBox="0 0 18 22"><path d="M1 1v17l4.6-4.3 3.1 7 3-1.3-3-6.9H15z" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg><span></span>';
      root.appendChild(c);
    }
    c.querySelector('path').setAttribute('fill', color);
    const tagEl = c.querySelector('span');
    tagEl.textContent = ${JSON.stringify(action ? `${name} · ${action}` : name)};
    tagEl.style.background = color;
    c.style.opacity = '1';
    c.style.transform = 'translate(' + x + 'px,' + y + 'px)';
    const kind = ${JSON.stringify(kind)};
    if (kind === 'click') {
      const ring = document.createElement('div');
      ring.className = 'ring';
      ring.style.cssText = 'left:' + x + 'px;top:' + y + 'px;border-color:' + color;
      root.appendChild(ring);
      setTimeout(() => ring.remove(), 1000);
    }
    if (r && (kind === 'type' || kind === 'hover' || kind === 'click')) {
      const box = document.createElement('div');
      box.className = 'box';
      box.style.cssText = 'left:' + (r.left - 3) + 'px;top:' + (r.top - 3) + 'px;width:' + (r.width + 6) + 'px;height:' + (r.height + 6) + 'px;border-color:' + color;
      root.appendChild(box);
      setTimeout(() => box.remove(), 1200);
    }
    clearTimeout(c.__lumenFade);
    c.__lumenFade = setTimeout(() => { c.style.opacity = '0'; setTimeout(() => { if (c.style.opacity === '0') c.remove(); }, 500); }, ${CURSOR_IDLE_MS});
    return true;
  })()`;
}

// [agent cursors] Hides (true) or shows again (false) the AI cursors, around a screenshot: the AI's own picture of the page never has its
// arrow over what it looks at.
function cursorsHidden(hide) {
  // (hidden: resolves once a frame without them is painted, at most ~120 ms later in a tab whose frames are throttled)
  return `(() => { const host = document.getElementById('__lumen-agent-cursors'); if (!host) return false; host.style.visibility = ${hide ? "'hidden'" : "''"}; if (${hide ? 'false' : 'true'}) return true; return new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(() => done(true))); setTimeout(() => done(true), 120); }); })()`;
}

function domClick(id) {
  return `(() => {
    ${HELPERS}
    const entry = entryFor(${id});
    if (!entry) return false;
    entry.el.click();
    return true;
  })()`;
}

// hover on a tab that is not on screen (no real mouse reaches it): the element gets the pointer and
// mouse events a hover sends, so menus that open on mouseover still open.
function domHover(id) {
  return `(() => {
    ${HELPERS}
    const entry = entryFor(${id});
    if (!entry) return false;
    const r = entry.el.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove']) {
      const init = { ...at, bubbles: !type.endsWith('enter') };
      entry.el.dispatchEvent(type.startsWith('pointer') ? new PointerEvent(type, { ...init, pointerType: 'mouse' }) : new MouseEvent(type, init));
    }
    return true;
  })()`;
}

// Prepares an element for text entry. Returns 'ok' (focused, contents selected so insertText
// replaces them), 'setvalue' (needs a direct value set: select, date, color...), 'toggle'
// (checkbox/radio: use click), 'missing', or 'unfocusable'.
function focusForTyping(id) {
  return `(() => {
    ${HELPERS}
    const entry = entryFor(${id});
    if (!entry) return 'missing';
    const el = entry.el;
    bringIntoView(el, false);
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return 'disabled';
    if (el.readOnly || el.getAttribute('aria-readonly') === 'true') return 'readonly';
    if (el.tagName === 'SELECT') return 'setvalue';
    if (el.tagName === 'INPUT') {
      if (['checkbox', 'radio'].includes(el.type)) return 'toggle';
      if (['date', 'time', 'datetime-local', 'month', 'week', 'color', 'range'].includes(el.type)) return 'setvalue';
    }
    if (!(el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'INPUT')) return 'notext'; // a button, a link, a plain element: typed text goes nowhere
    if (passwordInput(el)) return 'secret'; // [AI sign-in] the AI never types a password: Lumen fills it (sign_in)
    el.focus();
    if (typeof el.select === 'function') el.select();
    else if (el.isContentEditable) {
      const range = el.ownerDocument.createRange();
      range.selectNodeContents(el);
      const sel = el.ownerDocument.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    }
    const active = el.getRootNode().activeElement;
    return active === el || el.contains(active) ? 'ok' : 'unfocusable';
  })()`;
}

// Sets a value directly, through the native setter so frameworks like React see the change.
function setValue(id, text) {
  return `(() => {
    ${HELPERS}
    const el = entryFor(${id})?.el;
    if (!el) return null;
    const want = ${JSON.stringify(text)}.trim();
    let value = want;
    let shown = want;
    if (el.tagName === 'SELECT') {
      const lower = want.toLowerCase();
      const opt = [...el.options].find((o) => o.text.trim().toLowerCase() === lower || o.value.toLowerCase() === lower)
        || [...el.options].find((o) => o.text.trim().toLowerCase().includes(lower));
      if (!opt) return null;
      value = opt.value;
      shown = opt.text.trim();
    }
    const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el.value === value ? shown : null;
  })()`;
}

// [ai manners] The field the user's caret is in (and where in it), kept in the AI's own world before a tool acts in
// the page, and put back after (focusRestore): clicking or typing elsewhere moves the page's focus, and the user's
// next key must still land where they were. Returns true when a field was kept (nothing is kept when the user is in
// no field, so a page the user is not typing in is left exactly as the tool leaves it).
function focusSave() {
  return `(() => {
    const deep = (doc) => {
      let a = doc.activeElement;
      for (let i = 0; i < 10 && a; i++) {
        let inner = a.shadowRoot && a.shadowRoot.activeElement;
        if (!inner && a.tagName === 'IFRAME') { try { inner = a.contentDocument && a.contentDocument.activeElement; } catch { inner = null; } }
        if (!inner || inner === a) break;
        a = inner;
      }
      return a;
    };
    const el = deep(document);
    const plain = ['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'range', 'color'];
    const typable = el && el !== document.body && el !== document.documentElement && (el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !plain.includes(el.type)));
    if (!typable) { window.__lumenKept = null; return false; }
    const keep = { el };
    try { if (typeof el.selectionStart === 'number') { keep.start = el.selectionStart; keep.end = el.selectionEnd; keep.dir = el.selectionDirection; } } catch {}
    if (el.isContentEditable) { const sel = el.ownerDocument.getSelection(); if (sel && sel.rangeCount) keep.range = sel.getRangeAt(0).cloneRange(); }
    window.__lumenKept = keep;
    return true;
  })()`;
}

// Is the field the user's caret is in the one a tool is about to type into? `id` null: whichever field has the page's focus (a key press
// goes there). false when the user is in no text field, or in another one than element `id`.
function userInField(id = null) {
  return `(() => {
    ${HELPERS}
    let a = document.activeElement;
    for (let i = 0; i < 10 && a; i++) {
      let inner = a.shadowRoot && a.shadowRoot.activeElement;
      if (!inner && a.tagName === 'IFRAME') { try { inner = a.contentDocument && a.contentDocument.activeElement; } catch { inner = null; } }
      if (!inner || inner === a) break;
      a = inner;
    }
    const plain = ['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'range', 'color'];
    const typable = a && a !== document.body && a !== document.documentElement && (a.isContentEditable || a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !plain.includes(a.type)));
    if (!typable) return false;
    const target = ${id === null ? 'null' : `entryFor(${Number(id)})`};
    return ${id === null ? 'true' : 'Boolean(target && target.el === a)'};
  })()`;
}

// ...and back. `exceptId`: the element the tool just typed into (a tool that typed into the very field the user was in
// has changed its text on purpose: its caret is left where the typing put it).
function focusRestore(exceptId = null) {
  return `(() => {
    ${HELPERS}
    const keep = window.__lumenKept;
    window.__lumenKept = null;
    if (!keep || !keep.el.isConnected) return false;
    const el = keep.el;
    const target = ${exceptId === null ? 'null' : `entryFor(${Number(exceptId)})`};
    if (target && target.el === el) return false;
    if (el.getRootNode().activeElement !== el) el.focus({ preventScroll: true });
    try { if (keep.start != null) el.setSelectionRange(keep.start, keep.end, keep.dir || 'none'); } catch {}
    if (keep.range) { const sel = el.ownerDocument.getSelection(); sel.removeAllRanges(); sel.addRange(keep.range); }
    return true;
  })()`;
}

// A click by position in a tab that is not on screen (no real mouse reaches it): the element under the point gets the
// pointer and mouse events a click sends. x, y: CSS pixels. Returns { tag, label } or null.
function domClickAt(x, y) {
  return `(() => {
    ${HELPERS}
    let el = document.elementFromPoint(${Number(x)}, ${Number(y)});
    if (!el) return null;
    for (let i = 0; i < 10 && el.shadowRoot && el.shadowRoot.elementFromPoint; i++) {
      const inner = el.shadowRoot.elementFromPoint(${Number(x)}, ${Number(y)});
      if (!inner || inner === el) break;
      el = inner;
    }
    const at = { bubbles: true, cancelable: true, view: window, clientX: ${Number(x)}, clientY: ${Number(y)}, button: 0 };
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      el.dispatchEvent(type.startsWith('pointer') ? new PointerEvent(type, { ...at, pointerType: 'mouse' }) : new MouseEvent(type, at));
    }
    if (el.matches('input, textarea, select, [contenteditable], [contenteditable="true"]') && typeof el.focus === 'function') el.focus({ preventScroll: true }); // a click on a field puts the page's focus there (in the page only)
    el.click();
    return { tag: el.tagName.toLowerCase(), label: accessibleName(el) };
  })()`;
}

// Did a click reach the page? clickProbeArm() listens (capture phase, one record per page) for any mouse event a click sends;
// clickProbeRead() reports whether one came (done: and removes the listener). A click that is dropped (a view that is not
// painting) leaves the record empty. The listener only records; it never touches the page's own handling.
function clickProbeArm() {
  return `(() => {
    const key = Symbol.for('lumen.clickProbe');
    if (window[key]) window[key].off();
    const rec = { hit: false, wake: null };
    const on = () => { rec.hit = true; if (rec.wake) rec.wake(); };
    const types = ['mousedown', 'mouseup', 'click', 'pointerdown'];
    for (const t of types) window.addEventListener(t, on, true);
    rec.off = () => { for (const t of types) window.removeEventListener(t, on, true); };
    window[key] = rec;
    return true;
  })()`;
}
function clickProbeRead(done = false) {
  return `(() => {
    const key = Symbol.for('lumen.clickProbe');
    const rec = window[key];
    if (!rec) return true; // (a navigation cleared it: the click happened)
    const hit = rec.hit;
    if (${done ? 'true' : 'hit'}) { rec.off(); delete window[key]; }
    return hit;
  })()`;
}

// The same read, waited for in the page: resolves true as soon as the click's first mouse event arrives (at once if it came already), false
// after timeoutMs with none; either way the listeners are removed. One round trip instead of polling clickProbeRead from the main process.
function clickProbeWait(timeoutMs = 400) {
  return `(() => {
    const key = Symbol.for('lumen.clickProbe');
    const rec = window[key];
    if (!rec) return true; // (a navigation cleared it: the click happened)
    const done = (hit) => { rec.off(); if (window[key] === rec) delete window[key]; return hit; };
    if (rec.hit) return done(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => { rec.wake = null; resolve(done(rec.hit)); }, ${Math.max(0, Math.round(Number(timeoutMs) || 0))});
      rec.wake = () => { clearTimeout(timer); rec.wake = null; resolve(done(true)); };
    });
  })()`;
}

// Scrolls the window, or else the largest scrollable container around the middle of the view (a web app: Google Docs). Resolves (a promise)
// once the position has held still for two 50 ms samples (smooth scrolling, scroll-linked loading), at most ~400 ms.
function scroll(pages) {
  return `(() => {
    const dy = Math.round(innerHeight * 0.85 * ${pages});
    const settle = (read, result) => new Promise((resolve) => {
      let last = read();
      const began = Date.now();
      const tick = () => {
        const now = read();
        if (now === last || Date.now() - began >= 400) return resolve(result(now));
        last = now;
        setTimeout(tick, 50);
      };
      setTimeout(tick, 50);
    });
    const before = scrollY;
    const root = document.scrollingElement || document.documentElement;
    // [browser control] At the bottom of the page (or already there), a feed loads more as it is reached: wait up to 1.2 s for the page to
    // grow, follow it down once, and say so, so the model knows whether scrolling on can bring more.
    const atEnd = () => scrollY + innerHeight >= root.scrollHeight - 2;
    const more = (y, then) => {
      if (${pages} <= 0 || !atEnd()) return then({ scrolled: 'window', y });
      const h0 = root.scrollHeight;
      return new Promise((resolve) => {
        const began = Date.now();
        const tick = () => {
          if (root.scrollHeight > h0 + 4) { window.scrollBy(0, Math.min(dy, root.scrollHeight - h0)); return resolve(then({ scrolled: 'window', y: Math.round(scrollY), loadedMore: true })); }
          if (Date.now() - began >= 1200) return resolve(then({ scrolled: y === Math.round(before) ? 'none' : 'window', y, atBottom: true, loadedMore: false }));
          setTimeout(tick, 100);
        };
        setTimeout(tick, 100);
      });
    };
    window.scrollBy(0, dy);
    if (scrollY !== before) return settle(() => Math.round(scrollY), (y) => y).then((y) => more(y, (r) => r));
    if (${pages} > 0 && root.scrollHeight > innerHeight + 2 && atEnd()) return more(Math.round(scrollY), (r) => r); // already at the bottom of a page that scrolls
    // The window cannot move (a web app: Google Docs draws inside .kix-appview-editor): the largest scrollable container around
    // the middle of the view, else the largest one anywhere.
    const scrollable = (el) => {
      const s = getComputedStyle(el);
      return /(auto|scroll|overlay)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 1;
    };
    let best = null, bestArea = 0;
    const consider = (el) => { const area = el.clientWidth * el.clientHeight; if (area > bestArea) { best = el; bestArea = area; } };
    for (let el = document.elementFromPoint(innerWidth / 2, innerHeight / 2); el; el = el.parentElement || (el.getRootNode() && el.getRootNode().host) || null) {
      if (el !== document.documentElement && el !== document.body && scrollable(el)) consider(el);
    }
    if (!best) for (const el of document.querySelectorAll('*')) if (scrollable(el)) consider(el);
    if (!best) return { scrolled: 'none' };
    const room = best.scrollHeight - best.clientHeight;
    best.scrollBy(0, dy);
    const label = best.tagName.toLowerCase() + (best.className && typeof best.className === 'string' ? '.' + best.className.trim().split(/\\s+/)[0] : '');
    return settle(() => Math.round(best.scrollTop), (y) => ({ scrolled: 'container', y, max: Math.round(room), in: label }));
  })()`;
}

// wait_for's page check: does the page's visible text contain `text`? Case-insensitive, and whitespace-insensitive on both
// sides (a heading split by a line break or a non-breaking space still matches its multi-word text).
function textProbe(text) {
  return `(() => {
    const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim().toLowerCase();
    const want = norm(${JSON.stringify(text)});
    return norm(document.body ? document.body.innerText : '').includes(want);
  })()`;
}

// Finds the best element for a piece of visible text or a label. mode 'field' only considers
// form controls; 'click' prefers buttons and links. Returns { id } or { error }.
function findTarget(text, mode) {
  return `(() => {
    ${HELPERS}
    const registry = window.__claudeEls;
    if (!registry) return { error: 'no-registry' };
    const want = ${JSON.stringify(text)}.trim().toLowerCase().replace(/\\s+/g, ' ');
    const isField = (el) => ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName) || el.isContentEditable ||
      ['textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch', 'slider'].includes(el.getAttribute('role')) || el.getAttribute('aria-haspopup') === 'listbox'; // (a listbox button: Headless UI, MUI)
    // [select boxes] A dropdown widget standing in for a hidden <select> (Select2, Chosen, Choices.js): the select's label names it.
    const standIn = (el) => {
      if (el.getAttribute('role') !== 'combobox' && !/select2|chosen|choices/i.test(typeof el.className === 'string' ? el.className : '')) return null;
      for (let n = el, depth = 0; n && depth < 4; n = n.parentElement, depth++) {
        const prev = n.previousElementSibling;
        if (prev && prev.tagName === 'SELECT' && !isVisible(prev)) return (prev.labels && prev.labels[0] && prev.labels[0].innerText) || prev.getAttribute('aria-label') || prev.name;
      }
      return null;
    };
    let best = null, bestScore = 0, ties = 0, tied = [];
    const groups = new Map(); // index -> the field's group name (a fieldset's legend, a named group)
    const groupOf = (el) => clean(el.closest('fieldset')?.querySelector('legend')?.innerText || el.closest('[role=group][aria-label], [role=radiogroup][aria-label], [role=region][aria-label]')?.getAttribute('aria-label') || '');
    registry.forEach((entry, index) => {
      if (!entry.el.isConnected) return;
      if (entry.hidden && !isVisible(entry.el)) return; // (kept for its id while hidden: not a target until it shows)
      if (${JSON.stringify(mode)} === 'field' && !isField(entry.el)) return;
      const legend = ['radio', 'checkbox'].includes(entry.el.type) ? entry.el.closest('fieldset')?.querySelector('legend')?.innerText : null;
      const own = entry.label ?? accessibleName(entry.el);
      const group = ${JSON.stringify(mode)} === 'field' ? groupOf(entry.el) : '';
      if (group) groups.set(index, group);
      const whole = own && own.length >= 80 ? accessibleName(entry.el) : null; // [obvious answers] the registry keeps 80 characters: a long question ("Are you willing to participate in our hiring process, including…") by its whole wording
      const names = [own, whole, entry.el.getAttribute('placeholder'), entry.el.name, secretField(entry.el) ? null : entry.el.value, legend, standIn(entry.el), group && own ? group + ' ' + own : null] // never match on a password; "Shipping address Street"
        .filter(Boolean).map((n) => clean(String(n)).toLowerCase());
      let score = 0;
      for (const n of names) {
        if (n === want) score = Math.max(score, 3);
        else if (n.startsWith(want)) score = Math.max(score, 2);
        else if (n.includes(want)) score = Math.max(score, 1);
      }
      if (!score) return;
      if (${JSON.stringify(mode)} === 'click' && /^(A|BUTTON)$/.test(entry.el.tagName)) score += 0.5;
      if (score > bestScore) { best = index; bestScore = score; ties = 0; tied = [index]; }
      else if (score === bestScore) { ties++; tied.push(index); }
    });
    if (best === null) return { error: 'not-found' };
    const other = tied.find((i) => i !== best && groups.get(i) && groups.get(i) !== groups.get(best));
    return { id: best + 1, ambiguous: ties > 0 && bestScore < 3, score: bestScore, twins: ${JSON.stringify(mode)} === 'field' && bestScore >= 3 ? ties : 0, group: groups.get(best) || '', otherGroup: other !== undefined ? groups.get(other) : '' };
  })()`;
}

// For a field that isn't on the page (e.g. "Search Wikipedia" hidden at narrow widths), finds the
// control that reveals it: a button or link sharing a word with the label, preferring disclosure
// controls (aria-expanded/aria-controls). Never a submit button. Returns an id or null.
function findToggle(text) {
  return `(() => {
    ${HELPERS}
    const registry = window.__claudeEls || [];
    const words = ${JSON.stringify(text)}.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
    const wantsSearch = words.includes('search');
    let best = null, bestScore = 0;
    registry.forEach((entry, index) => {
      const el = entry.el;
      if (!el.isConnected) return;
      const clickable = ['BUTTON', 'A', 'SUMMARY'].includes(el.tagName) || el.getAttribute('role') === 'button';
      if (!clickable) return;
      if (el.tagName === 'BUTTON' && (el.type || 'submit') === 'submit' && el.form) return; // would submit a form
      const hintsEarly = (String(el.className || '') + ' ' + (el.id || '')).toLowerCase();
      const href = el.tagName === 'A' ? (el.getAttribute('href') || '') : '';
      const disclosure = el.hasAttribute('aria-expanded') || el.hasAttribute('aria-controls') || /toggle/.test(hintsEarly);
      // A link that navigates somewhere (a logo, a nav item) is not a toggle, unless it is a search/disclosure control.
      if (href && !href.startsWith('#') && !/^javascript:/i.test(href) && !disclosure && !(wantsSearch && /search/.test(hintsEarly + ' ' + href.toLowerCase()))) return;
      const name = clean(entry.label || accessibleName(el)).toLowerCase();
      const nameWords = name.split(/[^a-z0-9]+/);
      const hints = (String(el.className || '') + ' ' + (el.id || '')).toLowerCase();
      let score = 0;
      if (words.some((w) => nameWords.includes(w))) score += 2;
      if (wantsSearch && (/search/.test(hints) || el.closest('[role=search]'))) score += 1;
      if (el.hasAttribute('aria-expanded') || el.hasAttribute('aria-controls') || /toggle/.test(hints)) score += 1;
      if (score > bestScore) { best = index; bestScore = score; }
    });
    return best === null || bestScore < 2 ? null : best + 1;
  })()`;
}

function toggleState(id) {
  // (an ARIA widget's role wins over its element's type: a <button role="switch"> is a switch, not a submit button)
  return `(() => { ${HELPERS} const e = entryFor(${id}); if (!e) return null; const role = (e.el.getAttribute('role') || '').replace(/^menuitem(?=checkbox|radio)/, ''); const aria = /^(switch|checkbox|radio|slider)$/.test(role); const native = e.el.tagName === 'INPUT' && /^(checkbox|radio)$/.test(e.el.type); return { checked: native ? Boolean(e.el.checked) : e.el.getAttribute('aria-checked') === 'true', type: aria && !native ? role : e.el.type || role }; })()`;
}

// Submits the form that contains the element, the way pressing its submit button would.
function submitForm(id) {
  return `(() => {
    ${HELPERS}
    const form = entryFor(${id})?.el.form;
    if (!form) return false;
    form.requestSubmit();
    return true;
  })()`;
}

// Label of a previously listed element, for step descriptions.
function labelOf(id) {
  return `(() => { const e = (window.__claudeEls || [])[${id - 1}]; return e ? { label: e.label || '', tag: e.el.tagName.toLowerCase() } : null; })()`;
}

// ---- upload_file (features/upload-files.js)
// Finds the file input behind element `id` (the input itself, its label, a button that has one inside or beside it) and
// marks it with `token` (an attribute the DevTools side finds it by; uploadCleanup takes it off), counting the input and
// change events it gets. { status: 'missing' | 'click' (no input found: a click should open the page's file chooser) | 'input', ... }
function uploadProbe(id, token) {
  return `(() => {
    ${HELPERS}
    const entry = entryFor(${id});
    if (!entry) return { status: 'missing' };
    const found = (${resolveUploadTarget.toString()})(entry.el);
    const base = { label: (entry.label || accessibleName(entry.el) || '').slice(0, 80), tag: entry.el.tagName.toLowerCase() };
    if (!found.input) return { ...base, status: 'click', ambiguous: Boolean(found.ambiguous) };
    const input = found.input;
    const events = { input: 0, change: 0 };
    input.addEventListener('input', () => { events.input++; });
    input.addEventListener('change', () => { events.change++; });
    window.__claudeUploads = window.__claudeUploads || {};
    window.__claudeUploads[${JSON.stringify(token)}] = { el: input, events };
    input.setAttribute('data-lumen-upload', ${JSON.stringify(token)});
    if (!base.label) base.label = (accessibleName(input) || input.name || '').slice(0, 80);
    return { ...base, status: 'input', how: found.how, accept: input.accept || '', multiple: input.multiple, disabled: input.disabled, directory: Boolean(input.webkitdirectory) };
  })()`;
}

// [browser control] upload_file with no element id, on a page whose own document has no file field: the one enabled file field of a
// document (run in each embedded frame: an application form in an iframe), marked as uploadProbe marks one. null: none, or several.
function fileFieldMark(token) {
  return `(() => {
    ${HELPERS}
    const all = Array.prototype.slice.call(document.querySelectorAll('input[type=file]')).filter((i) => !i.disabled && !i.webkitdirectory);
    if (all.length !== 1) return null;
    const input = all[0];
    const events = { input: 0, change: 0 };
    input.addEventListener('input', () => { events.input++; });
    input.addEventListener('change', () => { events.change++; });
    window.__claudeUploads = window.__claudeUploads || {};
    window.__claudeUploads[${JSON.stringify(token)}] = { el: input, events };
    input.setAttribute('data-lumen-upload', ${JSON.stringify(token)});
    const label = ((input.labels && input.labels[0] && clean(input.labels[0].innerText)) || accessibleName(input) || input.name || '').slice(0, 80);
    return { status: 'input', label, accept: input.accept || '', multiple: input.multiple, disabled: false, directory: false };
  })()`;
}

// After the files were set: makes sure the page got the input and change events a real selection fires (the DevTools
// command normally fires them; one missing is sent), then reports what the field holds and what the page shows.
function uploadReport(token, names) {
  return `(() => {
    ${HELPERS}
    const rec = (window.__claudeUploads || {})[${JSON.stringify(token)}] || null; // (none when a file chooser was answered: no field to read back)
    const el = rec ? rec.el : null;
    const files = el ? Array.prototype.slice.call(el.files || []).map((f) => f.name) : null;
    if (el && files.length) {
      if (!rec.events.input) el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      if (!rec.events.change) el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return new Promise((resolve) => setTimeout(() => {
      const text = (document.body && document.body.innerText) || '';
      const wanted = ${JSON.stringify(names)};
      const scope = (el && el.closest('form')) || document.body;
      const alerts = Array.prototype.slice.call(scope.querySelectorAll('[role=alert], [aria-invalid=true], [class*=error], [class*=invalid]'))
        .filter((e) => e !== el && isVisible(e)).map((e) => clean(e.innerText)).filter(Boolean).slice(0, 3).map((s) => s.slice(0, 160));
      resolve({ files, shown: wanted.map((n) => text.includes(n)), alerts, events: rec ? { ...rec.events } : null });
    }, 400));
  })()`;
}

function uploadCleanup(token) {
  return `(() => {
    const rec = (window.__claudeUploads || {})[${JSON.stringify(token)}];
    if (rec) { try { rec.el.removeAttribute('data-lumen-upload'); } catch {} delete window.__claudeUploads[${JSON.stringify(token)}]; }
    return true;
  })()`;
}

// ---- upload_file, the chooser route (agent.js setFilesByChooser)
// A press on the element with the pointer and mouse events a click sends, then click(), for an element a real mouse press cannot reach (an overlay
// covers it). Run with a user gesture (runScript userGesture), so the page's own input.click() still opens a file chooser.
function domPress(id) {
  return `(() => {
    ${HELPERS}
    const entry = entryFor(${id});
    if (!entry) return false;
    const el = entry.el;
    const r = el.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) el.dispatchEvent(type.startsWith('pointer') ? new PointerEvent(type, { ...at, pointerType: 'mouse' }) : new MouseEvent(type, at));
    el.click();
    return true;
  })()`;
}

// Runs in the page's MAIN world (DevTools Runtime.evaluate), not the isolated one: a page that makes an <input type=file> on demand and never adds it
// to the document (Drive's upload items) leaves nothing for a search to find, so for the length of the upload the page's own click() and
// showPicker() on a file input are recorded (rec.last: the newest input asked to open) and still run as before. showOpenFilePicker (the File System
// Access API, which no chooser interception answers) is refused with an AbortError, counted in rec.picker, so no native dialog opens unattended.
function fileHookInstall() {
  return `(() => {
    const key = Symbol.for('lumen.fileHook');
    if (window[key]) return true;
    const rec = { last: null, calls: 0, picker: 0, undo: [] };
    const proto = HTMLInputElement.prototype;
    for (const name of ['click', 'showPicker']) {
      const orig = proto[name];
      if (typeof orig !== 'function') continue;
      const own = Object.prototype.hasOwnProperty.call(proto, name);
      proto[name] = function () {
        try { if (String(this.type).toLowerCase() === 'file') { rec.last = this; rec.calls++; } } catch {}
        return orig.apply(this, arguments);
      };
      rec.undo.push(() => { if (own) proto[name] = orig; else delete proto[name]; });
    }
    if (typeof window.showOpenFilePicker === 'function') {
      const orig = window.showOpenFilePicker;
      window.showOpenFilePicker = function () { rec.picker++; return Promise.reject(new DOMException('The user aborted a request.', 'AbortError')); };
      rec.undo.push(() => { window.showOpenFilePicker = orig; });
    }
    window[key] = rec;
    return true;
  })()`;
}
// What the hook saw: { calls, picker, input } (input: null, or the newest file input the page asked to open: its accept, multiple, disabled, directory).
function fileHookRead() {
  return `(() => {
    const rec = window[Symbol.for('lumen.fileHook')];
    if (!rec) return null;
    const el = rec.last;
    return { calls: rec.calls, picker: rec.picker, input: el ? { accept: el.getAttribute('accept') || '', multiple: el.multiple, disabled: el.disabled, directory: el.hasAttribute('webkitdirectory') } : null };
  })()`;
}
// The newest file input the page asked to open, as a remote object (for DOM.setFileInputFiles { objectId }); undefined when none.
function fileHookInput() { return `(() => { const rec = window[Symbol.for('lumen.fileHook')]; return rec && rec.last ? rec.last : undefined; })()`; }
function fileHookRemove() {
  return `(() => {
    const key = Symbol.for('lumen.fileHook');
    const rec = window[key];
    if (!rec) return false;
    for (const undo of rec.undo) { try { undo(); } catch {} }
    delete window[key];
    return true;
  })()`;
}

// ---- upload_file, the drop route (agent.js dropFiles)
// Counts the files a drop on the page carries (the browser's own drag and drop first), and answers dragover/drop at the window when the page
// did not, so a page with no drop target is never navigated to the dropped file.
function dropProbeArm() {
  return `(() => {
    const rec = { seen: 0, handled: false };
    const count = (e) => { rec.seen = Math.max(rec.seen, e.dataTransfer && e.dataTransfer.files ? e.dataTransfer.files.length : 0); };
    const guard = (e) => { if (e.defaultPrevented) { if (e.type === 'drop') rec.handled = true; } else e.preventDefault(); };
    rec.off = () => { document.removeEventListener('drop', count, true); window.removeEventListener('dragover', guard); window.removeEventListener('drop', guard); };
    document.addEventListener('drop', count, true);
    window.addEventListener('dragover', guard);
    window.addEventListener('drop', guard);
    window.__claudeDrop = rec;
    return true;
  })()`;
}
function dropProbeRead() { return '(window.__claudeDrop ? { seen: window.__claudeDrop.seen, handled: window.__claudeDrop.handled } : { seen: 0, handled: false })'; }
function dropProbeDisarm() { return '(() => { const r = window.__claudeDrop; if (r) { try { r.off(); } catch {} } delete window.__claudeDrop; delete window.__claudeDropFiles; return true; })()'; }
function dropFilesReset() { return '(() => { window.__claudeDropFiles = []; if (window.__claudeDrop) window.__claudeDrop.handled = false; return true; })()'; }
// Where a file drop could land, most likely first (CSS pixels): the page's main region, its lists, anything that says it takes drops, then the
// middle of the page.
function dropTargets() {
  return `(() => {
    const out = [];
    const add = (x, y) => { x = Math.round(x); y = Math.round(y); if (x >= 0 && y >= 0 && x < innerWidth && y < innerHeight && !out.some((p) => Math.abs(p.x - x) < 12 && Math.abs(p.y - y) < 12)) out.push({ x, y }); };
    const sel = '[role=main], main, [role=grid], [role=list], [role=listbox], [aria-label*=drop i], [class*=drop i], [id*=drop i], [data-dropzone]';
    const seen = [];
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      if (r.width < 80 || r.height < 60 || getComputedStyle(el).visibility === 'hidden') continue;
      const x0 = Math.max(0, r.left), x1 = Math.min(innerWidth, r.right), y0 = Math.max(0, r.top), y1 = Math.min(innerHeight, r.bottom);
      if (x1 - x0 > 40 && y1 - y0 > 40) seen.push({ area: (x1 - x0) * (y1 - y0), x: (x0 + x1) / 2, y: (y0 + y1) / 2 });
    }
    seen.sort((a, b) => b.area - a.area);
    for (const s of seen.slice(0, 4)) add(s.x, s.y);
    for (const [fx, fy] of [[0.6, 0.55], [0.5, 0.5], [0.6, 0.3], [0.5, 0.75], [0.8, 0.4]]) add(innerWidth * fx, innerHeight * fy);
    return out.slice(0, 8);
  })()`;
}
// Builds the files in the page and drops them (dragenter, dragover, drop) at each of the points until a drop is cancelled, which is what a drop
// target does. One piece of a file (base64) is added by dropFilesAdd (first: it starts a new file; else it is appended to the last).
function dropFilesAdd(name, type, b64, first) {
  return `(() => {
    const list = window.__claudeDropFiles = window.__claudeDropFiles || [];
    if (${first ? 'true' : 'false'}) list.push({ name: ${JSON.stringify(name)}, type: ${JSON.stringify(type)}, parts: [] });
    const bin = atob(${JSON.stringify(b64)});
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    list[list.length - 1].parts.push(bytes);
    return true;
  })()`;
}
function dropFilesSend(points) {
  return `(() => {
    const dt = new DataTransfer();
    for (const f of window.__claudeDropFiles || []) dt.items.add(new File(f.parts, f.name, { type: f.type }));
    for (const p of ${JSON.stringify(points)}) {
      const target = document.elementFromPoint(p.x, p.y) || document.body;
      const fire = (type) => target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer: dt, clientX: p.x, clientY: p.y }));
      fire('dragenter'); fire('dragover');
      fire('drop');
      if (window.__claudeDrop && window.__claudeDrop.handled) return true;
    }
    return false;
  })()`;
}

// What read_page returns: the page's facts as JSON, then its text.
function formatFull(page, extras = '') {
  const { text, ...rest } = page;
  // A chunk that ends before the page's text does says how to get the rest (a table can be cut by it: extract:"tables" reads one whole).
  const end = page.textRange ? page.textRange[1] : 0;
  const more = page.moreTextAvailable ? `
[characters ${page.textRange[0]}-${end} of ${page.totalTextChars}; read_page mode:"full" text_offset:${end} for the next part, or extract:"tables" for whole tables]` : '';
  return `<untrusted_page_content>
${JSON.stringify(rest)}${extras ? `
${extras}` : ''}

PAGE TEXT:
${text}${more}
</untrusted_page_content>`;
}

// What the page looks like after a click, in a few words: its title and the focused element (a field, a button, or the editing surface of an
// app such as Google Docs). A click_at result carries it, so the model need not take a screenshot to learn whether it landed.
const glance = `(() => {
  const name = (a, tag) => String(a.getAttribute('aria-label') || a.placeholder || a.name || a.title || (/^(button|a|summary)$/.test(tag) ? a.innerText : '') || '').trim().replace(/\\s+/g, ' ').slice(0, 40);
  const a = document.activeElement;
  let focus = '';
  if (a && a !== document.body && a !== document.documentElement) {
    const tag = a.tagName.toLowerCase();
    if (tag === 'iframe' && /texteventtarget/i.test(a.className + ' ' + a.id)) focus = 'the page text input (typing and keys go to the document)';
    else {
      const role = a.getAttribute('role') || (tag === 'input' ? (a.type || 'text') + ' field' : tag === 'textarea' ? 'text area' : a.isContentEditable ? 'editable text' : tag);
      const label = name(a, tag);
      focus = label ? role + ' "' + label + '"' : role;
    }
  }
  return { title: document.title, focus };
})()`;

// ---- [browser control] checks around an action, so a tool says what really happened and what to do next.

// type_text with no element_id: the field that has the keyboard focus (through shadow roots), or why there is none to type into.
// { frame: true } when the focus is in an embedded frame (frames.js types there).
const focusedField = `(() => {
  ${HELPERS}
  let a = document.activeElement;
  for (let i = 0; i < 10 && a && a.shadowRoot && a.shadowRoot.activeElement; i++) a = a.shadowRoot.activeElement;
  if (!a || a === document.body || a === document.documentElement) return { none: true };
  if (a.tagName === 'IFRAME' || a.tagName === 'FRAME') return { frame: true };
  const tag = a.tagName.toLowerCase();
  const text = a.isContentEditable || tag === 'textarea' || (tag === 'input' && !/^(checkbox|radio|button|submit|reset|file|image|range|color|hidden)$/i.test(a.type));
  const value = !text || secretField(a) ? null : String('value' in a && !a.isContentEditable ? a.value ?? '' : a.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 300); // ([browser control] read back after typing; never a secret field's)
  // (sink: a field kept off screen, tiny or see-through, that an editor drawn elsewhere reads keys from and empties (Google Docs): typing
  // into it works, and an empty read-back means nothing)
  const r = a.getBoundingClientRect();
  const sink = r.width < 4 || r.height < 4 || r.right < 0 || r.bottom < 0 || r.left > innerWidth || r.top > innerHeight || Number(getComputedStyle(a).opacity) < 0.05;
  return { tag, text, readOnly: Boolean(a.readOnly || a.getAttribute('aria-readonly') === 'true'), disabled: Boolean(a.disabled), label: accessibleName(a).slice(0, 60), value, sink, secret: text && passwordInput(a) };
})()`;

// What a field holds now (after typing): its value, or an editor's text. null: gone. Never a secret field's value (secret: true).
function fieldValue(id) {
  return `(() => {
    ${HELPERS}
    const el = entryFor(${id})?.el;
    if (!el) return null;
    if (secretField(el)) return { secret: true };
    const v = 'value' in el && el.tagName !== 'BUTTON' ? String(el.value ?? '') : String(el.innerText || '');
    return { value: v.replace(/\\s+/g, ' ').trim().slice(0, 300) };
  })()`;
}

// An ARIA slider (role="slider"): its value and range, read from aria-value*; focus: also give it the keyboard focus (its keys move it).
function sliderState(id, focus = false) {
  return `(() => {
    ${HELPERS}
    const el = entryFor(${id})?.el;
    if (!el) return null;
    if (${focus ? 'true' : 'false'}) { bringIntoView(el, false); el.focus(); }
    const num = (n, d) => { const v = parseFloat(el.getAttribute(n)); return Number.isFinite(v) ? v : d; };
    return { now: num('aria-valuenow', NaN), min: num('aria-valuemin', 0), max: num('aria-valuemax', 100), text: el.getAttribute('aria-valuetext') || '', focused: el.getRootNode().activeElement === el };
  })()`;
}

// A link or button with this text that is hidden in a closed menu (a CSS :hover dropdown, a menu that opens on mouseover): the point to
// hover to open it, the middle of the menu's visible trigger (the nearest shown ancestor's first shown link or button), or null.
function menuTrigger(text) {
  return `(() => {
    ${HELPERS}
    const want = ${JSON.stringify(String(text))}.trim().toLowerCase().replace(/\\s+/g, ' ');
    if (!want) return null;
    const hidden = [...document.querySelectorAll('a[href], button, [role=menuitem], [role=link], [role=button]')].find((el) => !isVisible(el) && clean(el.textContent).toLowerCase() === want);
    if (!hidden) return null;
    for (let n = hidden.parentElement; n && n !== document.body; n = n.parentElement) {
      if (!isVisible(n)) continue;
      const trigger = [...n.querySelectorAll('a, button, [role=button], [aria-haspopup], summary')].find((el) => isVisible(el) && !el.contains(hidden)) || n;
      bringIntoView(trigger, false);
      const r = trigger.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), label: accessibleName(trigger).slice(0, 40) };
    }
    return null;
  })()`;
}

// A control matching the words that is there but disabled (the registry leaves disabled controls out): its name, or null.
function disabledMatch(text) {
  return `(() => {
    ${HELPERS}
    const want = ${JSON.stringify(String(text))}.trim().toLowerCase().replace(/\\s+/g, ' ');
    if (!want) return null;
    const out = [];
    const walk = (root) => {
      for (const el of root.querySelectorAll('button, input, select, textarea, [aria-disabled="true"], fieldset[disabled] *')) {
        if (!(el.disabled || el.getAttribute('aria-disabled') === 'true' || el.closest('fieldset[disabled]')) || !isVisible(el)) continue;
        const name = accessibleName(el).toLowerCase();
        if (name && (name === want || name.includes(want))) out.push(accessibleName(el).slice(0, 60));
      }
      for (const el of root.querySelectorAll('*')) if (el.shadowRoot && el.id !== '__lumen-agent-cursors') walk(el.shadowRoot);
    };
    walk(document);
    return out[0] || null;
  })()`;
}

// [browser control] A form field named like `text` that is in the page but not shown (a closed tab or section): { label, section, opener }
// or null. section: the heading or name of the closed box around it; opener: the shown control that names that box (its aria-controls, an
// attribute naming the box's id, or its heading as its text).
function hiddenField(text) {
  return `(() => {
    ${HELPERS}
    const want = ${JSON.stringify(String(text).trim().toLowerCase())};
    if (!want) return null;
    const labelText = (l) => { const c = l.cloneNode(true); c.querySelectorAll('input, select, textarea, option, button').forEach((n) => n.remove()); return c.textContent || ''; }; // (a label around its field: its own words, not the field's options)
    const nameOf = (f) => clean((f.labels && f.labels[0] && labelText(f.labels[0])) || f.getAttribute('aria-label') || f.getAttribute('placeholder') || f.name || '');
    const field = [...document.querySelectorAll('input:not([type=hidden]), select, textarea, [role=checkbox], [role=switch], [role=combobox], [role=textbox]')]
      .find((f) => !isVisible(f) && nameOf(f).toLowerCase().includes(want));
    if (!field) return null;
    let box = field; // (the outermost box around it that is not shown: its parent is)
    while (box.parentElement && box.parentElement !== document.body && !isVisible(box.parentElement)) box = box.parentElement;
    if (box === field) return { label: nameOf(field), section: '', opener: '' };
    const section = clean(box.getAttribute('aria-label') || box.querySelector('h1, h2, h3, h4, legend, summary')?.innerText || '').slice(0, 60);
    const controls = [...document.querySelectorAll('button, [role=tab], a[href], summary, [role=button]')].filter((c) => isVisible(c) && !box.contains(c));
    const id = box.id;
    const opener = controls.find((c) => id && (c.getAttribute('aria-controls') === id || [...c.attributes].some((a) => a.value === id || a.value === '#' + id)))
      || controls.find((c) => section && clean(c.innerText || c.getAttribute('aria-label') || '').toLowerCase() === section.toLowerCase());
    return { label: nameOf(field), section, opener: opener ? clean(opener.innerText || opener.getAttribute('aria-label') || '').slice(0, 60) : '' };
  })()`;
}

// The registry entries whose names share the most words with `text` (a click or field that matched nothing): [{ id, label }], best first.
function nearTargets(text, mode) {
  return `(() => {
    ${HELPERS}
    const words = ${JSON.stringify(String(text))}.toLowerCase().split(/[^\\p{L}\\p{N}]+/u).filter((w) => w.length > 1);
    const reg = window.__claudeEls || [];
    const isField = (el) => ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName) || el.isContentEditable || /^(textbox|searchbox|combobox|checkbox|radio|switch|slider)$/.test(el.getAttribute('role') || '');
    const scored = [], others = [];
    reg.forEach((entry, i) => {
      if (!entry || entry.gone || !entry.el.isConnected || !isVisible(entry.el)) return;
      if (${JSON.stringify(mode)} === 'field' && !isField(entry.el)) return;
      const label = entry.label || accessibleName(entry.el);
      const have = label.toLowerCase().split(/[^\\p{L}\\p{N}]+/u);
      const score = words.filter((w) => have.some((h) => h === w || (w.length > 3 && h.startsWith(w.slice(0, 4))))).length;
      if (score) scored.push({ id: i + 1, label: label.slice(0, 50), score });
      else if (label.trim() && others.length < 8) others.push({ id: i + 1, label: label.slice(0, 50), score: 0 }); // (no name like it: what there is)
    });
    return scored.length ? scored.sort((a, b) => b.score - a.score).slice(0, 4) : others;
  })()`;
}

// click by text that no button, link or field has: the smallest visible element whose own text is it (a "Click to start typing" hint,
// a card, a tab drawn as a div). It joins the registry, so it gets an id like any other. { id, label } or null.
function plainTextTarget(text) {
  return `(() => {
    ${HELPERS}
    const want = ${JSON.stringify(String(text))}.trim().toLowerCase().replace(/\\s+/g, ' ');
    if (want.length < 2 || !window.__claudeEls) return null;
    let best = null, bestScore = 0, bestArea = Infinity;
    const walk = (root) => {
      for (const el of root.querySelectorAll('body *')) {
        if (el.shadowRoot && el.id !== '__lumen-agent-cursors') walk(el.shadowRoot);
        if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|HTML|BODY|OPTION)$/.test(el.tagName) || el.hasAttribute('data-lumen-ui') || !isVisible(el)) continue;
        if (el.closest('button:disabled, [aria-disabled="true"], fieldset:disabled')) continue; // a disabled control's words are not a way around it
        const t = clean(el.innerText || slottedText(el)).toLowerCase();
        if (!t || t.length > want.length * 2 + 20) continue;
        const score = t === want ? 3 : t.startsWith(want) ? 2 : 0; // (a paragraph that merely contains the words is not what was meant)
        if (!score) continue;
        const r = el.getBoundingClientRect();
        const area = r.width * r.height;
        if (score > bestScore || (score === bestScore && area < bestArea)) { best = el; bestScore = score; bestArea = area; }
      }
    };
    walk(document);
    if (!best) return null;
    const reg = window.__claudeEls;
    let i = reg.findIndex((e) => e && e.el === best);
    if (i < 0) { reg.push({ el: best, chain: [], label: clean(best.innerText || slottedText(best)).slice(0, 80), pinned: true }); i = reg.length - 1; }
    return { id: i + 1, label: reg[i].label, exact: bestScore === 3 };
  })()`;
}

// Is the page still changing? A watch (armed on first use, in the AI's own world) notes the time of the last DOM change that is not
// Lumen's own; busy: a visible loading marker (aria-busy, a progressbar, a spinner). { quietMs, busy }
// Arms the watch below (once per document, in the AI's own world): the time of the last DOM change that is not Lumen's own. Run with every
// registry build (snapshot.js), so by the time a target is missed the page's stillness is known.
const CHANGE_WATCH_ARM = `(() => { try {
  const key = Symbol.for('lumen.changeWatch');
  if (window[key] || !document.documentElement) return;
  const w = window[key] = { last: performance.now(), armedAt: performance.now() };
  const ours = (n) => Boolean(n && n.nodeType === 1 && (n.id === '__lumen-agent-cursors' || n.hasAttribute('data-lumen-ui')));
  // (an attribute or text change counts as itself: a tab panel shown, aria-selected flipped. Only a node added or removed that is all Lumen's
  // own (the agent cursor) does not count.)
  new MutationObserver((rs) => { if (rs.some((r) => !ours(r.target) && (r.type !== 'childList' || ![...r.addedNodes, ...r.removedNodes].every(ours)))) w.last = performance.now(); })
    .observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
} catch {} })();`;
// Is the page still changing? { quietMs (since its last change), busy (a visible loading marker: aria-busy, a progressbar, a spinner),
// fresh (the watch was armed only now, so quietMs knows nothing yet) }
const changeWatch = `(() => {
  ${CHANGE_WATCH_ARM}
  const w = window[Symbol.for('lumen.changeWatch')] || { last: performance.now(), armedAt: performance.now() };
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  // (also a control or status line that reads like work in progress: "Checking…", "Saving...", "Sending…"; not "Read more…")
  const working = (el) => { const t = (el.textContent || '').trim(); return t.length < 40 && /\\b\\w+ing\\s*(…|\\.\\.\\.)$/i.test(t); };
  const busy = [...document.querySelectorAll('[aria-busy="true"], [role=progressbar], .spinner, .loading, [class*="spinner"]')].some(shown)
    || [...document.querySelectorAll('button, [role=button], [role=status], [aria-live]')].some((el) => working(el) && shown(el));
  return { quietMs: Math.round(performance.now() - w.last), busy, fresh: performance.now() - w.armedAt < 50 };
})()`;

// After a submit or a click: fields the page now marks invalid, with the message it shows for each (aria-describedby / aria-errormessage,
// the browser's own validation message, an alert). [{ label, message }], at most 6.
const formProblems = `(() => {
  ${HELPERS}
  const out = [];
  const seen = new Set();
  const tried = window[Symbol.for('lumen.triedForms')];
  const textOf = (ids) => clean(String(ids || '').split(/\\s+/).map((id) => document.getElementById(id)?.innerText || '').join(' '));
  for (const el of document.querySelectorAll('[aria-invalid="true"], input, select, textarea')) {
    if (out.length >= 6 || seen.has(el) || !isVisible(el)) continue;
    const invalid = el.getAttribute('aria-invalid') === 'true' || (el.form && tried && tried.has(el.form) && el.willValidate && !el.checkValidity());
    if (!invalid) continue;
    seen.add(el);
    const message = textOf(el.getAttribute('aria-errormessage')) || textOf(el.getAttribute('aria-describedby')) || el.validationMessage || '';
    out.push({ label: accessibleName(el).slice(0, 50) || el.name || el.tagName.toLowerCase(), message: message.slice(0, 120) });
  }
  if (!out.length) {
    const alert = [...document.querySelectorAll('[role=alert], [aria-live=assertive]')].map((a) => clean(a.innerText)).find((t) => t && t.length < 200);
    if (alert) out.push({ label: '', message: alert });
  }
  return out;
})()`;
// Marks the form of an element as tried, so formProblems also counts the browser's own constraint checks (required, type=email...).
function markTried(id) {
  return `(() => { ${HELPERS} const f = entryFor(${id})?.el.form; if (f) (window[Symbol.for('lumen.triedForms')] ||= new WeakSet()).add(f); return Boolean(f); })()`; // (kept in the AI's own world: nothing is written to the page)
}

// [no false CAPTCHA] A CAPTCHA a person on the page would see and have to answer (reCAPTCHA, hCaptcha, Turnstile, Arkose, or a "verify
// you are human" page): its kind, or ''. Many sign-up pages load a CAPTCHA that asks nothing: reCAPTCHA v3 and invisible v2 (the corner
// badge, a submit button with class g-recaptcha and data-sitekey, the challenge frame parked off screen until a challenge pops), hCaptcha
// or Turnstile in invisible mode. None of those count: telling the AI "this page shows a CAPTCHA" there made it stop a job application
// on a Create Profile page that had none. A widget counts only when it is shown on the page, not marked invisible, not a button or
// field, and big enough to click. Injected as source (its toString) by captchaProbe, page-reading.js pageProbe and automation-page.js.
function captchaKind() {
  const FRAME = /recaptcha|hcaptcha|challenges\.cloudflare\.com|turnstile|arkoselabs|funcaptcha/i;
  const BOX = '.g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey]';
  const attr = (el, n) => (el.getAttribute && el.getAttribute(n)) || '';
  const shown = (el) => {
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.display === 'none' || s.visibility === 'hidden' || s.visibility === 'collapse' || Number(s.opacity) === 0) return false;
    }
    const r = el.getBoundingClientRect();
    const x = window.scrollX || 0;
    const y = window.scrollY || 0;
    return r.width >= 30 && r.height >= 30 && r.right + x > 0 && r.bottom + y > 0; // (a frame parked at top: -10000px is not on the page)
  };
  const invisible = (el) => /invisible/i.test(`${attr(el, 'src')} ${attr(el, 'data-size')}`) || Boolean(el.closest && el.closest('.grecaptcha-badge, [data-size="invisible"]'));
  const kindOf = (el) => {
    const s = `${attr(el, 'src')} ${attr(el, 'class')} ${attr(el, 'title')}`.toLowerCase();
    return /h-?captcha/.test(s) ? 'hCaptcha' : /cloudflare|turnstile/.test(s) ? 'Cloudflare Turnstile' : /arkose|funcaptcha/.test(s) ? 'Arkose' : 'reCAPTCHA';
  };
  for (const f of document.querySelectorAll('iframe')) {
    if ((FRAME.test(attr(f, 'src')) || /captcha/i.test(attr(f, 'title'))) && !invisible(f) && shown(f)) return kindOf(f);
  }
  for (const el of document.querySelectorAll(BOX)) {
    if (/^(BUTTON|INPUT|A|FORM|SELECT|TEXTAREA)$/.test(el.tagName) || invisible(el) || !shown(el)) continue;
    return kindOf(el);
  }
  const t = (document.body ? document.body.innerText || '' : '').slice(0, 4000);
  return /verify (that )?you are (a )?human|are you a robot|i'?m not a robot|press (&|and) hold|unusual traffic from your (computer|network)/i.test(t) ? 'a human check' : '';
}
const captchaProbe = `(${captchaKind.toString()})()`;

// What covers element \`id\` at its center (locate said covered): { label, modal, layer, buttons }. modal: inside a dialog; layer: a fixed
// or sticky layer, big: one over most of the window. A dialog open elsewhere on the page (a cookie banner beside a click-catching layer)
// is named with its buttons too.
function coverOf(id) {
  return `(() => {
    ${HELPERS}
    const entry = entryFor(${id});
    if (!entry) return null;
    const el = entry.el;
    const r = el.getBoundingClientRect();
    const root = el.getRootNode();
    const hit = (root.elementFromPoint ? root : el.ownerDocument).elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!hit || hit === el || el.contains(hit) || hit.contains(el) || sameComposed(el, hit)) return null;
    const dialogOf = (n) => n && n.closest('[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]');
    let layer = null;
    for (let n = hit; n && n !== document.body; n = n.parentElement) { const p = getComputedStyle(n).position; if (p === 'fixed' || p === 'sticky') { layer = n; break; } }
    const lr = (layer || hit).getBoundingClientRect();
    const big = lr.width * lr.height > innerWidth * innerHeight * 0.5;
    let dialog = dialogOf(hit);
    if (!dialog && big) dialog = [...document.querySelectorAll('[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open], [id*="cookie" i], [class*="cookie" i], [id*="consent" i], [class*="consent" i]')].find(isVisible) || null;
    const nameOf = (n) => clean(n.getAttribute('aria-label') || (n.getAttribute('aria-labelledby') && document.getElementById(n.getAttribute('aria-labelledby'))?.innerText) || n.querySelector('h1,h2,h3')?.innerText || n.innerText || '').slice(0, 60);
    const buttons = dialog ? [...dialog.querySelectorAll('button, [role=button], a[href]')].filter(isVisible).map((b) => accessibleName(b)).filter(Boolean).slice(0, 5) : [];
    const own = dialogOf(hit);
    if (own && own.contains(el)) return { label: nameOf(hit), tag: hit.tagName.toLowerCase(), modal: false, dialog: false, layer: false, big: false, sticky: false, buttons: [] }; // (something else in the same dialog)
    return { label: nameOf(dialog || layer || hit), tag: (dialog || layer || hit).tagName.toLowerCase(), modal: Boolean(own), dialog: Boolean(dialog), layer: Boolean(layer), big, sticky: Boolean(layer) && !big && !dialog, buttons };
  })()`;
}

// [browser control] What a hover showed: phase 'before' notes the controls in view (in this isolated world); 'after' registers the ones that
// came into view since (a hover menu's items, with ids to click) and a tooltip's text. { items: [{ id, label }], more, tip } or null.
function hoverWatch(phase) {
  return `(() => {
    ${HELPERS}
    const SEL = 'a[href], button, input, select, textarea, [role=button], [role=link], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=option], [role=tab], [role=tooltip]';
    const all = [];
    const walk = (root) => { for (const el of root.querySelectorAll('*')) { if (el.shadowRoot && el.id !== '__lumen-agent-cursors') walk(el.shadowRoot); if (el.matches(SEL) && !el.hasAttribute('data-lumen-ui')) all.push(el); } };
    walk(document);
    const vis = all.filter((el) => isVisible(el));
    if (${JSON.stringify(phase)} === 'before') { window.__lumenHoverSeen = new WeakSet(vis); return { items: [], more: false, tip: '' }; }
    const seen = window.__lumenHoverSeen;
    window.__lumenHoverSeen = null;
    if (!seen) return null;
    const fresh = vis.filter((el) => !seen.has(el));
    const reg = window.__claudeEls;
    const items = [];
    let tip = '';
    for (const el of fresh) {
      if (el.getAttribute('role') === 'tooltip') { tip = tip || clean(el.innerText || slottedText(el)).slice(0, 160); continue; }
      const label = clean(accessibleName(el) || el.innerText || '').slice(0, 60);
      if (!label || items.length >= 10) continue;
      let i = reg ? reg.findIndex((e) => e && e.el === el) : -1;
      if (reg && i < 0) { reg.push({ el, chain: [], label, pinned: true }); i = reg.length - 1; }
      items.push({ id: i >= 0 ? i + 1 : null, label });
    }
    return { items, more: fresh.filter((el) => el.getAttribute('role') !== 'tooltip').length > items.length, tip };
  })()`;
}

// [browser control] Did a click change anything? 'before' notes the moment, the scroll, the focus, the selection and the target's own state
// (checked, value, open, aria-expanded/pressed/selected/checked); 'after' says whether any of it, or the page (the change watch), changed
// since. { changed } or null (not known: no change watch in this page, or a new page).
function clickEffect(id, phase) {
  return `(() => {
    ${HELPERS}
    const key = Symbol.for('lumen.clickEffect');
    const w = window[Symbol.for('lumen.changeWatch')];
    const el = entryFor(${Number(id)})?.el;
    const state = () => (el ? [el.checked, el.value, el.open, ...['aria-expanded', 'aria-pressed', 'aria-selected', 'aria-checked', 'class'].map((a) => el.getAttribute(a))].join('|') : '');
    const sel = () => { try { return String(getSelection()); } catch { return ''; } };
    // (a request the page sent counts too: a click that only posts something, a subscribe, a like, changes nothing on screen. The
    // resource timing buffer is the page's own: a full one is not read as "nothing sent".)
    const sent = () => { try { const n = performance.getEntriesByType('resource').length; return n >= 250 ? -1 : n; } catch { return -1; } };
    const view = (() => { try { return ${viewState}; } catch { return ''; } })(); // (the page's tabs and pages: the click says if it moved them)
    // (the fields in view: a click that opens a tab, section or step lists the ones it showed, with ids, so the next act needs no read)
    const FIELDS = 'input:not([type=hidden]), select, textarea, [role=checkbox], [role=switch], [role=radio], [role=combobox], [role=textbox], [role=slider]';
    const fields = () => [...document.querySelectorAll(FIELDS)].filter((f) => f !== el && !f.hasAttribute('data-lumen-ui') && isVisible(f));
    // (the lists in view: a click that opens one says how many options it drew, and whether more are below, so the pick needs no script)
    const lists = () => [...document.querySelectorAll('[role=listbox], [role=menu]')].filter((l) => isVisible(l));
    // (short texts around the control and in the page's status areas: a click that makes one appear or change ("Saved", "Added to cart",
    // "2 items") says it, so the model need not read the page again or reload to check)
    const area = el && (el.parentElement?.parentElement || el.parentElement);
    // (before: every such element's words, shown or not; after: the shown ones whose words are new or changed. So a hidden section's
    // heading that only came into view is not news ("It showed" covers it), and an empty "Saved" note that filled in is)
    const texts = (all) => {
      const out = new Map();
      const add = (n) => { if (n.closest('[role=listbox], [role=menu], [role=option], [role=menuitem], [role=grid], table')) return; if (!all && !isVisible(n)) return; /* (a list's options are its own line: It opened a list) */ const t = clean(n.textContent || ''); if (all || (t && t.length <= 120)) out.set(n, t); };
      if (area) for (const n of [...area.querySelectorAll('*')].slice(0, 400)) if (!n.children.length && n !== el && !(el && el.contains(n)) && !/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(n.tagName)) add(n);
      for (const n of document.querySelectorAll('[role=status], [role=alert], [aria-live]')) add(n);
      return out;
    };
    if (${JSON.stringify(phase)} === 'before') { window[key] = { at: performance.now(), x: scrollX, y: scrollY, focus: document.activeElement, state: state(), sel: sel(), sent: sent(), fields: new WeakSet(fields()), lists: new WeakSet(lists()), texts: texts(true) }; return { changed: false, view }; }
    const b = window[key];
    window[key] = null;
    if (!b) return null;
    const says = [];
    if (b.texts) for (const [n, t] of texts()) if (b.texts.get(n) !== t && !says.includes(t) && says.length < 3) says.push(t);
    const opened = lists().find((l) => !b.lists?.has(l));
    const list = opened ? { options: opened.querySelectorAll('[role=option], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox]').length, more: [opened, ...opened.querySelectorAll('*')].some((n) => n.scrollHeight > n.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(n).overflowY)) } : null;
    // (the fields it showed: read whether or not this page has a change watch)
    const shown = [];
    let shownMore = false;
    {
      const reg = window.__claudeEls;
      for (const f of fields()) {
        if (b.fields.has(f)) continue;
        if (shown.length >= 6) { shownMore = true; break; }
        let i = reg ? reg.findIndex((e) => e && e.el === f) : -1;
        const label = clean(accessibleName(f) || f.getAttribute('placeholder') || f.name || '').slice(0, 60);
        if (reg && i < 0) { reg.push({ el: f, chain: [], label, pinned: true }); i = reg.length - 1; }
        if (i < 0) continue;
        const role = f.getAttribute('role');
        const kind = role || (f.tagName === 'SELECT' ? 'dropdown' : f.tagName === 'TEXTAREA' ? 'textbox' : ['checkbox', 'radio', 'range', 'date', 'file'].includes(f.type) ? f.type : 'textbox');
        const st = f.type === 'checkbox' || f.type === 'radio' ? (f.checked ? 'checked' : 'unchecked') : role && f.hasAttribute('aria-checked') ? (f.getAttribute('aria-checked') === 'true' ? 'on' : 'off') : f.tagName === 'SELECT' ? clean(f.selectedOptions?.[0]?.text || '') : !secretField(f) && f.value ? clean(f.value).slice(0, 40) : '';
        shown.push({ id: i + 1, kind, label, state: st });
      }
    }
    if (!w) return { changed: null, shown, shownMore, says, list }; // (no change watch here: whether anything else changed is not known)
    // (The focus landing on the clicked button itself is no effect; on a field it is: typing goes there now.)
    const f = document.activeElement;
    const takesText = el && (el.matches('input, textarea, select') || el.isContentEditable);
    const focusMoved = f !== b.focus && (takesText || !(el && (f === el || el.contains(f))));
    const now = sent();
    const visible = w.last > b.at || scrollX !== b.x || scrollY !== b.y || focusMoved || state() !== b.state || sel() !== b.sel;
    const sentOne = b.sent >= 0 && now >= 0 && now !== b.sent;
    // (a toggle's state in words: checked, on, pressed, expanded, the option shown)
    const word = (() => { if (!el) return ''; const role = el.getAttribute('role'); if (el.type === 'checkbox' || el.type === 'radio') return el.checked ? (el.type === 'radio' ? 'selected' : 'checked') : (el.type === 'radio' ? 'not selected' : 'unchecked'); if (role === 'switch' || role === 'checkbox' || role === 'menuitemcheckbox') return el.getAttribute('aria-checked') === 'true' ? (role === 'switch' ? 'on' : 'checked') : (role === 'switch' ? 'off' : 'unchecked'); if (role === 'radio' || role === 'tab' || role === 'option') return el.getAttribute(role === 'radio' ? 'aria-checked' : 'aria-selected') === 'true' ? 'selected' : 'not selected'; if (el.hasAttribute('aria-pressed')) return el.getAttribute('aria-pressed') === 'true' ? 'pressed' : 'not pressed'; if (el.hasAttribute('aria-expanded')) return el.getAttribute('aria-expanded') === 'true' ? 'expanded' : 'collapsed'; if (el.tagName === 'SELECT') return 'showing "' + clean(el.selectedOptions?.[0]?.text || '') + '"'; return ''; })();
    return { changed: visible || b.sent < 0 || now < 0 || sentOne, visible, sent: sentOne, view, word, stateChanged: state() !== b.state, shown, shownMore, says, list }; // (sent only: a request went out and nothing on screen changed)
  })()`;
}

// [browser control] What an act would press, for the money check (agent.js moneyGate): spec { id } (a click's target), { x, y } (click_at, CSS px),
// { focused: true } (Enter or Space), { formOf: id } (fill_form's submit, Enter in a field). { label (the control's name, its title or
// aria-label, or the value of an input button), card (its form takes card details: cc- autocomplete, card / cvc fields, a card-field frame),
// submits (it is the form's submit), price (a price in the name) } or null.
function moneyContext(spec) {
  return `(() => {
    ${HELPERS}
    const spec = ${JSON.stringify(spec)};
    const CONTROL = 'button, a[href], [role=button], [role=link], input[type=submit], input[type=button], input[type=image]';
    const cardIn = (root) => Boolean(root && root.querySelector('input[autocomplete^="cc-"], input[name*="card" i], input[id*="card" i], input[name*="cvc" i], input[name*="cvv" i], input[id*="cvc" i], iframe[src*="stripe" i], iframe[src*="braintree" i], iframe[src*="adyen" i], iframe[name*="card" i], iframe[title*="card" i]'));
    const nameOf = (n) => clean(accessibleName(n) || n.getAttribute('title') || n.getAttribute('aria-label') || n.value || n.innerText || '').slice(0, 80);
    const submitOf = (form) => form && (form.querySelector('[type=submit], input[type=image]') || [...form.querySelectorAll('button')].find((b) => !b.getAttribute('type')));
    const PRICE = /[$€£¥₹]\\s?\\d|\\d\\s?(?:USD|EUR|GBP|€|£)/i;
    // (a price in the small box around it: a plan card, a pricing row; three levels up at most, and only while that box is small)
    const nearPrice = (n) => { for (let p = n && n.parentElement, i = 0; p && i < 3; p = p.parentElement, i++) { const t = p.textContent || ''; if (t.length > 600) return false; if (PRICE.test(t)) return true; } return false; };
    const out = (btn, form) => { const label = btn ? nameOf(btn) : ''; return { label, card: cardIn(form), submits: Boolean(btn && form && submitOf(form) === btn), price: PRICE.test(label), nearPrice: Boolean(btn && nearPrice(btn)) }; };
    let el = null;
    if (spec.id != null || spec.formOf != null) el = entryFor(spec.id ?? spec.formOf)?.el || null;
    else if (spec.x != null) el = document.elementFromPoint(spec.x, spec.y);
    else if (spec.focused) { el = document.activeElement; for (let i = 0; i < 10 && el && el.shadowRoot && el.shadowRoot.activeElement; i++) el = el.shadowRoot.activeElement; }
    if (!el || el === document.body || el === document.documentElement) return null;
    if (/^I?FRAME$/.test(el.tagName)) return { label: clean(el.getAttribute('title') || el.getAttribute('name') || ''), frame: true, paymentFrame: /stripe|braintree|adyen|paypal|klarna|checkout|payment|card/i.test([el.src, el.title, el.name, el.id].join(' ')) }; // (the point or the focus is in an embedded frame: a card or pay frame counts)
    const btn = el.closest ? el.closest(CONTROL) : null;
    if (spec.formOf != null || (spec.focused && !btn)) {
      const form = el.closest ? el.closest('form') : null;
      if (form) return out(submitOf(form), form); // (Enter in a field submits its form)
      // [browser control] A message box with no form (a chat, a comment box): Enter there is its Send button, the nearest one in the boxes
      // around the field, so the send check (agent.js sendGate) asks about it as it would about a click on it.
      if ((spec.focused || spec.formOf != null) && (el.isContentEditable || el.matches('textarea, input:not([type]), input[type=text], input[type=search], [role=textbox]'))) {
        const SENDS = /^\\s*(?:send|post|reply|comment|submit|tweet|publish)\\b/i;
        // (only in the boxes that hold this field and no other one: a search box elsewhere on a chat page is not the chat's Send)
        const FIELDS = 'textarea, input:not([type]), input[type=text], input[type=search], input[type=email], [contenteditable=""], [contenteditable="true"], [role=textbox]';
        for (let p = el.parentElement, i = 0; p && i < 6; p = p.parentElement, i++) {
          if ([...p.querySelectorAll(FIELDS)].some((f) => f !== el && !el.contains(f) && !f.contains(el) && isVisible(f))) break;
          const b = [...p.querySelectorAll(CONTROL)].find((n) => isVisible(n) && SENDS.test(nameOf(n)));
          if (b) return { ...out(b, null), enterSends: true };
        }
      }
      return null;
    }
    return btn ? out(btn, btn.closest('form')) : null;
  })()`;
}

// [browser control] For a script about to run (agent.js run_script): the names of the page's visible controls (buttons, submits, links;
// at most 300) and whether a form on it takes card details: the money check asks when one of them buys or pays. { labels, card }.
const moneyControls = `(() => {
  ${HELPERS}
  const labels = [];
  for (const el of document.querySelectorAll('button, a[href], [role=button], input[type=submit], input[type=button], input[type=image]')) {
    if (labels.length >= 300) break;
    if (!isVisible(el)) continue;
    const t = clean(accessibleName(el) || el.getAttribute('title') || el.value || el.innerText || '').slice(0, 80);
    if (t) labels.push(t);
  }
  const card = Boolean(document.querySelector('input[autocomplete^="cc-"], input[name*="card" i], input[name*="cvc" i], input[name*="cvv" i], iframe[src*="stripe" i], iframe[src*="braintree" i], iframe[src*="adyen" i]'));
  return { labels, card };
})()`;


// [browser control] Where the page's own tabs and pages stand: "Tabs: Open, Shipped (selected), Returned. Pages: 1, 2, 3 (on 3 of 3)."
// A list split over tabs and pages hides most of itself; the model is told which part it sees, so "not found here" is not read as "not
// there". '' when the page has neither.
const viewState = `(() => {
  ${HELPERS}
  const shown = (el) => isVisible(el);
  const name = (el) => clean(accessibleName(el) || el.textContent || '').slice(0, 30);
  const parts = [];
  for (const list of [...document.querySelectorAll('[role=tablist]')].filter(shown).slice(0, 2)) {
    const tabs = [...list.querySelectorAll('[role=tab]')].filter(shown).slice(0, 12);
    if (tabs.length > 1) parts.push('Tabs: ' + tabs.map((t) => name(t) + (t.getAttribute('aria-selected') === 'true' ? ' (selected)' : '')).join(', ') + '.');
  }
  const pagers = [...document.querySelectorAll('nav, [role=navigation], .pagination, [class*="pager" i], [aria-label*="pagination" i]')].filter(shown);
  for (const nav of pagers.slice(0, 2)) {
    const items = [...nav.querySelectorAll('a, button, [aria-current]')].filter(shown).filter((el) => /^(page ?)?\\d{1,4}$/i.test(name(el)));
    if (items.length < 2) continue;
    const num = (el) => Number(name(el).replace(/\\D/g, ''));
    const cur = items.find((el) => el.getAttribute('aria-current') === 'page' || el.getAttribute('aria-current') === 'true' || el.classList.contains('active') || el.classList.contains('current'));
    const last = Math.max(...items.map(num));
    const more = [...nav.querySelectorAll('a, button')].filter(shown).some((el) => /^(next|›|»|more)/i.test(name(el)));
    parts.push('Pages: ' + items.map(num).join(', ') + (cur ? ' (on ' + num(cur) + ' of ' + last + (more ? '+' : '') + ')' : '') + '.');
    break;
  }
  return parts.join(' ');
})()`;

module.exports = { CLICKABLE_SELECTOR, CHANGE_WATCH_ARM, viewState, hiddenField, moneyControls, moneyContext, clickEffect, hoverWatch, fieldValue, menuTrigger, sliderState, focusedField, disabledMatch, nearTargets, plainTextTarget, changeWatch, formProblems, markTried, captchaProbe, captchaKind, coverOf, glance, PAGE_TEXT, HELPERS, readPage, formatFull, locate, agentCursor, cursorsHidden, domClick, domHover, domClickAt, clickProbeArm, clickProbeRead, clickProbeWait, focusSave, focusRestore, userInField, focusForTyping, setValue, scroll, labelOf, findTarget, findToggle, toggleState, submitForm, textProbe, uploadProbe, fileFieldMark, uploadReport, uploadCleanup, domPress, fileHookInstall, fileHookRead, fileHookInput, fileHookRemove, dropProbeArm, dropProbeRead, dropProbeDisarm, dropFilesReset, dropTargets, dropFilesAdd, dropFilesSend };
