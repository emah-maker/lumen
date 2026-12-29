// lumen://settings: a sidebar of categories with search, and one category per page (#category in the URL),
// like System Settings: a large title, then grouped lists of rows. Deep things open as sub-pages.
// Everything goes through window.lumenSettings (settings-preload.js); the backend is
// settings-backend.js.
const S = window.settingsEarly ? window.settingsEarly(window.lumenSettings) : window.lumenSettings; // (renderer/settings-early.js)
const $ = (id) => document.getElementById(id);

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'style' && typeof v === 'string') el.style.cssText = v; // setAttribute('style') breaks the page's CSP
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}

let st = null; // prefs:get state
// A string from the page's table (renderer/i18n.js), or the English given here when it has none.
const tr = (key, english, vars) => {
  const text = window.t ? window.t(key, vars) : key;
  return text === key ? (vars ? english.replace(/\{(\w+)\}/g, (w, n) => (n in vars ? String(vars[n]) : w)) : english) : text;
};

const errText = (err) => String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
// A failed save says so where the person is looking: in the row of the control (`host`), or in a bar at the bottom of the page when the
// caller has no row. The caller puts its control back (toggle, select) because the saved value did not change.
function saveError(host, err) {
  const message = tr('settings.saveFailed', 'Couldn’t save: {reason}', { reason: errText(err) });
  const text = host?.closest?.('.row')?.querySelector('.text');
  if (text) {
    const note = text.querySelector(':scope > .save-error') || text.appendChild(h('span', { class: 'note error save-error', role: 'alert' }));
    note.textContent = message;
    return;
  }
  const bar = $('save-error-bar') || document.body.appendChild(h('div', { id: 'save-error-bar', class: 'save-error-bar', role: 'alert' }));
  bar.textContent = message;
  clearTimeout(saveError.timer);
  saveError.timer = setTimeout(() => bar.remove(), 8000);
}
// Resolves to the new state, or null when the save failed (the error is shown; st is unchanged).
async function save(key, value, host) {
  try {
    st = await S.set(key, value);
    window.dispatchEvent(new CustomEvent('lumen-pref', { detail: { key } })); // another row for the same setting (Settings → AI → AI providers) follows
    host?.closest?.('.row')?.querySelector(':scope > .text > .save-error')?.remove();
    applyPageClasses();
    refreshRestartNotes();
    return st;
  } catch (err) {
    console.error(err);
    saveError(host, err);
    return null;
  }
}

// ---------- row builders ----------

// A description of more than a line or two is clamped to two lines; fitDescs() adds a quiet "Show more" only where the text really is clipped.
const CLAMP_FROM = 60;
// A caution or a promise about secrets is read in full, never behind "Show more" (a row that gives a program the computer, a key kept in the keychain, a list that can miss something).
const KEEP_WHOLE = /only turn this on|trust it|trick|no list is perfect|can[’']t be undone|cannot be undone|without asking|can[’']t read|keychain|never in private/i;
// The CSS clamp cuts the last line wherever the ellipsis fits ("clipboar…"); the cut text is made here instead, at a word, and the whole text kept in data-full.
function cutAtWord(d) {
  const full = d.textContent; const line = d.clientHeight / 2;
  let at = full.lastIndexOf(' ', Math.floor(full.length * 2 / Math.max(3, Math.round(d.scrollHeight / line)))); // (a guess by the share of lines, then back a word at a time until it fits)
  for (let n = 0; at > 0 && n < 14; n++) {
    d.textContent = full.slice(0, at).replace(/[\s,;:.–—-]+$/, '') + '…';
    if (d.scrollHeight <= d.clientHeight + 1) break;
    at = full.lastIndexOf(' ', at - 1);
  }
  // What is seen is the cut text; a screen reader (and the row's aria-describedby) still gets the whole of it.
  d.replaceChildren(h('span', { 'aria-hidden': 'true', text: d.textContent }), h('span', { class: 'sr-only', text: full }));
  d.dataset.full = full; d.dataset.w = String(d.clientWidth);
}
function restoreDesc(d) { if (d.dataset.full === undefined) return; d.textContent = d.dataset.full; delete d.dataset.full; delete d.dataset.w; }
function fitDescs() {
  const todo = [];
  const searching = document.body.classList.contains('searching');
  for (const d of document.querySelectorAll('.desc[data-full]')) if (searching || d.dataset.w !== String(d.clientWidth)) restoreDesc(d); // (a new width cuts again; a search shows every description whole)
  for (const d of document.querySelectorAll('.desc.clamp')) { // (reads first: a write in between would make the next read lay the page out again)
    if (d.closest('.row.warn')) { d.classList.remove('clamp'); continue; } // (a switch that gives a program the computer: its warning is never cut)
    if (!d.offsetParent || d.classList.contains('open')) continue; // on another page, filtered out, or already opened
    if (d.checkVisibility && !d.checkVisibility({ contentVisibilityAuto: true })) continue; // (in a list below the screen that is not laid out yet: asking its size would lay it out; it is looked at when it nears the screen)
    const has = d.nextElementSibling?.classList.contains('more') ? d.nextElementSibling : null;
    todo.push([d, has, d.dataset.full !== undefined || d.scrollHeight > d.clientHeight + 1]);
  }
  for (const [d, has, clipped] of todo) {
    if (clipped && d.dataset.full === undefined && !d.classList.contains('open') && !searching) cutAtWord(d);
    if (clipped && !has) {
      const more = h('button', { type: 'button', class: 'more', 'aria-expanded': 'false', text: tr('settings.showMore', 'Show more') });
      more.addEventListener('click', () => {
        const open = d.classList.toggle('open');
        if (open) restoreDesc(d);
        more.setAttribute('aria-expanded', String(open));
        more.textContent = open ? tr('settings.showLess', 'Show less') : tr('settings.showMore', 'Show more');
        if (!open) requestAnimationFrame(fitDescs);
      });
      d.after(more);
    } else if (!clipped && has) has.remove();
  }
}
let fitTimer = 0;
const fitSoon = () => { clearTimeout(fitTimer); fitTimer = setTimeout(fitDescs, 80); };

// Search hits: the matched words are wrapped in <mark class="hit"> in the visible labels and descriptions.
function highlight(words) {
  if (words.length) for (const d of document.querySelectorAll('.desc[data-full]')) restoreDesc(d); // (a hit may sit in the part the clamp cut off)
  const parents = new Set();
  for (const m of document.querySelectorAll('mark.hit')) { parents.add(m.parentNode); m.replaceWith(document.createTextNode(m.textContent)); }
  for (const el of parents) el.normalize();
  if (!words.length) return;
  const source = `(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`;
  const split = new RegExp(source, 'gi');
  const has = new RegExp(source, 'i');
  for (const el of document.querySelectorAll('.row:not(.filtered) .label, .row:not(.filtered) .desc')) {
    if (!el.offsetParent) continue;
    for (const node of [...el.childNodes]) {
      if (node.nodeType !== 3 || !has.test(node.data)) continue;
      const frag = document.createDocumentFragment();
      node.data.split(split).forEach((part, i) => { if (!part) return; frag.append(i % 2 ? h('mark', { class: 'hit', text: part }) : document.createTextNode(part)); });
      node.replaceWith(frag);
    }
  }
}

// A row is its label and its control. A line of up to INLINE_DESC characters stays under the label as a quiet caption; anything longer is not
// read on the page: it opens from a small (i) button next to the label (one popover for the whole page), and stays in the row for a screen
// reader (the control's aria-describedby points at it), for search and for anything that reads the row's `.desc`. A caution that has to be read
// before the switch is flipped (KEEP_WHOLE) always stays on the page, in full.
const INLINE_DESC = 64;
const INLINE_WARN = /only turn this on|trust it|trick|can[’']t be undone|cannot be undone/i; // (a caution about handing over the computer: read on the page, before the switch)
let infoPop = null; // the one popover
let infoBtn = null; // the (i) button it is open for
function closeInfo(restoreFocus) {
  if (!infoPop || infoPop.hidden) return;
  infoPop.hidden = true;
  infoBtn?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) infoBtn?.focus();
  infoBtn = null;
}
function openInfo(btn, label, text) {
  if (!infoPop) {
    infoPop = h('div', { id: 'info-pop', class: 'info-pop', role: 'dialog', hidden: true, tabindex: '-1' });
    document.body.append(infoPop);
    document.addEventListener('pointerdown', (e) => { if (!infoPop.hidden && !infoPop.contains(e.target) && !e.target.closest?.('.info')) closeInfo(false); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !infoPop.hidden) { e.stopPropagation(); closeInfo(true); } }, true);
    window.addEventListener('hashchange', () => closeInfo(false));
    window.addEventListener('resize', () => closeInfo(false));
  }
  if (infoBtn === btn && !infoPop.hidden) { closeInfo(true); return; }
  closeInfo(false);
  infoBtn = btn;
  btn.setAttribute('aria-expanded', 'true');
  infoPop.setAttribute('aria-label', label);
  infoPop.replaceChildren(h('strong', { class: 'info-title', text: label }), h('p', { text }));
  infoPop.hidden = false;
  const r = btn.getBoundingClientRect();
  const w = infoPop.offsetWidth;
  const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
  const below = r.bottom + 8 + infoPop.offsetHeight <= window.innerHeight || r.top < infoPop.offsetHeight + 16;
  infoPop.style.left = `${left + window.scrollX}px`;
  infoPop.style.top = `${(below ? r.bottom + 8 : r.top - infoPop.offsetHeight - 8) + window.scrollY}px`;
}
function infoButton(label, text) {
  const b = h('button', { type: 'button', class: 'info plain', 'aria-label': tr('settings.moreAbout', 'About {label}', { label }), 'aria-expanded': 'false', 'aria-controls': 'info-pop' }, h('span', { 'aria-hidden': 'true', text: 'i' }));
  b.addEventListener('click', (e) => { e.stopPropagation(); openInfo(b, label, text); });
  return b;
}
function row(label, desc, ...controls) {
  const long = typeof desc === 'string' && desc.length > INLINE_DESC && !INLINE_WARN.test(desc);
  const bare = !controls.length; // (a row with nothing to set says what it is about: two lines of its words show, Show more has the rest)
  const el = h('div', { class: 'row' },
    h('div', { class: 'text' },
      h('div', { class: 'head' }, h('span', { class: 'label', text: label }), long && !bare ? infoButton(label, desc) : null),
      desc ? h('span', { class: `desc${long ? (bare ? ' clamp' : ' sr-only info-text') : ''}`, text: desc }) : null),
    controls.length ? h('div', { class: 'controls' }, controls) : null);
  el.dataset.search = `${label} ${desc || ''}`.toLowerCase();
  if (typeof desc === 'string' && desc.length > CLAMP_FROM && desc.length <= INLINE_DESC && !KEEP_WHOLE.test(desc)) el.querySelector('.desc').classList.add('clamp');
  describeControl(el);
  return el;
}
// A row's description is read after its control's name: the first control (or radio group) of the row points at it.
let descSeq = 0;
function describeControl(el) {
  const desc = el.querySelector(':scope > .text > .desc');
  const control = desc && el.querySelector('[role="radiogroup"], input:not([type="hidden"]), select, textarea');
  if (!control || control.hasAttribute('aria-describedby')) return;
  desc.id ||= `row-desc-${++descSeq}`;
  control.setAttribute('aria-describedby', desc.id);
}
// Extra words a row is found by (scored like the names of its choices): "default search" finds the search engine picker.
function withKeywords(el, words) {
  el.dataset.keywords = `${el.dataset.keywords || ''} ${words}`.trim().toLowerCase();
  return el;
}
// A button that asks twice: the first click changes its label to `confirmLabel` and the second click, within 4 seconds, runs `action`.
// For actions that can't be undone. The button's name stays put; a live region says "click again" for screen readers.
function armedButton(label, confirmLabel, action, cls = 'danger', id) {
  const b = h('button', { class: cls, text: label, 'aria-label': label, ...(id ? { id } : {}) });
  const announce = h('span', { class: 'sr-only', role: 'status', 'aria-live': 'polite' });
  const wrap = h('span', { class: 'confirm-delete' }, b, announce);
  wrap.style.display = 'contents';
  let timer = 0;
  const reset = () => { clearTimeout(timer); timer = 0; b.textContent = label; b.removeAttribute('data-armed'); announce.textContent = ''; };
  b.addEventListener('click', () => {
    if (!timer) { b.textContent = confirmLabel; b.dataset.armed = '1'; announce.textContent = confirmLabel; timer = setTimeout(reset, 4000); return; }
    reset();
    action();
  });
  wrap.button = b;
  return wrap;
}
function stackRow(label, desc, ...content) {
  const el = row(label, desc);
  el.classList.add('stack');
  el.append(...content);
  describeControl(el);
  return el;
}
// `invert`: the setting is stored the other way round (aiHandsOff is true when the AI is *kept off* the pages), so the switch shows the
// positive wording ("Let the AI act on my pages") and the stored key and its meaning stay as they were.
function toggle(key, label, desc, after, { id = `pref-${key}`, fallback = false, invert = false } = {}) {
  const input = h('input', { type: 'checkbox', class: 'switch', id, role: 'switch', 'aria-label': label });
  const shown = () => (st.prefs[key] === undefined ? fallback : Boolean(st.prefs[key])) !== invert;
  input.checked = shown();
  window.addEventListener('lumen-pref', (e) => { if (e.detail.key === key) input.checked = shown(); });
  input.addEventListener('change', async () => {
    if (await save(key, input.checked !== invert, input)) after?.(input.checked);
    else input.checked = shown(); // not saved: the switch goes back to what is stored
  });
  const r = row(label, desc, input);
  r.querySelector('.label').addEventListener('click', () => input.click());
  return r;
}
// [full access] "Give all command-line AIs full access to this computer" and one switch per CLI (renderer/cli-access.js).
// The master switch is derived from the three (never stored): half-way when they differ.
const CLI_ACCESS_EXTRA = {
  claudeCodeFullAccess: ', and use your own MCP servers, skills and slash commands',
  grokBuildFullAccess: ', with its own tools and without the limits Lumen otherwise puts on them',
  antigravityFullAccess: ', with its terminal sandbox off',
  codexFullAccess: ', with its sandbox off and its own shell, patch and web search tools',
};
const cliAccessDesc = (name, extra) => `${name} in the sidebar works as in your terminal: it can run commands and read and change any of your files${extra}, without asking first. Lumen’s approval cards still cover its browser tools, not ${name}’s own. Only turn this on if you trust it: a page it reads could try to trick it. Applies from the next message.`;
function syncCliAccess() {
  const CA = window.cliAccess;
  const state = CA.masterState(st.prefs);
  const master = $('pref-cliFullAccess');
  if (master) { master.checked = state === 'on'; master.indeterminate = state === 'mixed'; master.setAttribute('aria-checked', state === 'mixed' ? 'mixed' : String(state === 'on')); }
  for (const key of CA.KEYS) { const input = $(`pref-${key}`); if (input) input.checked = st.prefs[key] === true; }
}
function cliAccessRows() {
  const CA = window.cliAccess;
  const label = tr('settings.ai.cliFullAccess', 'Give all command-line AIs full access to this computer');
  const input = h('input', { type: 'checkbox', class: 'switch', id: 'pref-cliFullAccess', role: 'switch', 'aria-label': label });
  input.addEventListener('change', async () => {
    const value = CA.masterNext(CA.masterState(st.prefs)); // (a click on the half-way state clears all)
    for (const key of CA.KEYS) await save(key, value);
    syncCliAccess();
  });
  const master = row(label, tr('settings.ai.cliFullAccessDesc', 'Turns full access on or off for Claude Code, Grok Build, Antigravity and Codex together. Half-way means only some are on; clicking it then turns them all off.'), input);
  master.querySelector('.label').addEventListener('click', () => input.click());
  const rows = CA.CLI_ACCESS.map(({ key, name }) => toggle(key, tr(`settings.ai.${key}`, `Give ${name} full access to this computer`), tr(`settings.ai.${key}Desc`, cliAccessDesc(name, CLI_ACCESS_EXTRA[key])), syncCliAccess));
  queueMicrotask(syncCliAccess);
  for (const r of rows) r.classList.add('warn');
  master.classList.add('warn');
  return [master, collapsible(tr('settings.ai.perProgram', 'Choose per program'), rows, tr('settings.ai.perProgramDesc', 'Turn full access on or off for one program at a time.'))];
}
function select(key, label, desc, options, { number = false, after, id = `pref-${key}` } = {}) {
  const el = h('select', { id, 'aria-label': label },
    options.map(([value, text]) => h('option', { value: String(value), text })));
  el.value = String(st.prefs[key]);
  window.addEventListener('lumen-pref', (e) => { if (e.detail.key === key) el.value = String(st.prefs[key]); });
  el.addEventListener('change', async () => {
    if (await save(key, number ? Number(el.value) : el.value, el)) after?.(el.value);
    else el.value = String(st.prefs[key]); // not saved: the choice goes back to what is stored
  });
  const r = row(label, desc, el);
  r.dataset.keywords = options.map(([, text]) => text).join(' ').toLowerCase(); // "dark" finds Theme (the names of its choices)
  return r;
}
const status = (id) => h('span', { class: 'note', id });
// An Add button pressed with nothing typed says what to type, in the row, and puts the cursor in the box (same wording everywhere).
const needSite = (note, input) => { flash(note, tr('settings.needSite', 'Type a site first, for example example.com.'), 'err'); input.focus(); };
// Where each provider hands out API keys (Settings → AI → API keys and sign-ins, "Get a key").
const KEY_PAGES = {
  anthropic: 'https://console.anthropic.com/settings/keys',
  openai: 'https://platform.openai.com/api-keys',
  xai: 'https://console.x.ai/',
  gemini: 'https://aistudio.google.com/apikey',
  openrouter: 'https://openrouter.ai/keys',
};
// (r.warning: one part could not be read, e.g. 'history-locked'; the same words as the import dialog)
const importWarning = (r) => (r.warning ? ` ${tr(r.warning.endsWith('access') ? 'import.warning.access' : r.warning.endsWith('locked') ? 'import.warning.locked' : 'import.warning.failed', r.warning.endsWith('access') ? 'The {part} could not be read. In System Settings → Privacy & Security → Full Disk Access, turn on Lumen, then import again.' : r.warning.endsWith('locked') ? 'The {part} could not be read. Close that browser and import again to add it.' : 'The {part} could not be read.', { part: tr(r.warning.startsWith('history') ? 'import.part.history' : 'import.part.bookmarks', r.warning.startsWith('history') ? 'history' : 'bookmarks') })}` : '');
const importSummary = (r) => tr('settings.import.done', 'Imported from {browser}: {bookmarks} and {history}.', {
  browser: r.label,
  bookmarks: tr(r.bookmarks === 1 ? 'import.bookmarks.one' : 'import.bookmarks.other', r.bookmarks === 1 ? '{count} bookmark' : '{count} bookmarks', { count: r.bookmarks.toLocaleString() }),
  history: tr(r.history === 1 ? 'import.history.one' : 'import.history.other', r.history === 1 ? '{count} history entry' : '{count} history entries', { count: r.history.toLocaleString() }),
}) + importWarning(r);
const flash = (el, text, cls = 'ok') => { el.textContent = text; el.className = `note ${cls}`; };
const langName = (() => {
  let names; // (made on first use: loading the language data takes 6 ms the page doesn't need to open)
  return (tag) => { try { names ||= new Intl.DisplayNames([navigator.language], { type: 'language' }); return names.of(tag) || tag; } catch { return tag; } };
})();
const bytes = (n) => (n == null ? '—' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);

// ---------- sections ----------

// Topics in the sidebar (like System Settings): each is a short page of grouped lists. A topic is made of slots (filled by the builders below)
// that show as lists; a slot with { page: <links slot> } is not on the topic's page but is its own page, opened from a row (label, value, chevron)
// in that links slot, with a Back button. Pages can hold pages. [id, list title, options]: a builder appends to its slot and calls
// card.group('Title') to start another list.
const CATEGORIES = [
  { id: 'general', title: 'General', slots: [['quick', ''], ['default-browser', ''], ['browser-links', ''], ['behavior', ''],
    ['languages', 'Language and spelling', { page: 'browser-links', more: 'language languages spelling spell check translate translation accept-language' }],
    ['sync', 'Sync', { page: 'browser-links', more: 'sync folder cloud passphrase backup devices' }],
    ['focus', 'Focus mode', { page: 'browser-links', more: 'focus block sites schedule distraction study' }]] },
  { id: 'appearance', title: 'Appearance', slots: [['appearance', '']] },
  { id: 'accessibility', title: 'Accessibility', slots: [['accessibility', '']] },
  { id: 'ai', title: 'AI', slots: [['ai-model', ''], ['ai-links', 'Settings for the AI'], ['ai-tools', 'Tools and agents'],
    ['ai-answers', 'Models and answers', { page: 'ai-links', more: 'answers fractions auto model image generation fallback limits steps compact grok codex claude code' }],
    ['ai-keys-page', 'API keys and sign-ins', { page: 'ai-links', more: 'api key anthropic claude openai grok xai gemini google openrouter sign in console cli account' }],
    ['ai-setup', 'Set up a coding agent', { page: 'ai-links', desc: 'Install Claude Code, Codex, Grok Build or Antigravity, step by step.', more: 'install setup how to claude code codex grok build antigravity agy gemini cli terminal command sign in login docs guide' }],
    ['ai-providers', 'AI providers', { page: 'ai-links', more: 'provider effort reasoning thinking claude code grok codex antigravity openai gemini openrouter version path menu offer' }],
    ['ai-memory', 'Instructions and memory', { page: 'ai-links', more: 'custom instructions memory remember projects folder about me' }],
    ['ai-approvals', 'Asking before it acts', { page: 'ai-links', more: 'approvals permission ask bypass auto-allow hands off act pages' }],
    ['ai-tabs', 'Tabs the AI opens', { page: 'ai-links', more: 'ai tabs group hide close finish front' }],
    ['ai-helpers', 'Helpers and research', { page: 'ai-links', more: 'helpers subagents parallel research tabs acting' }],
    ['ai-chat', 'Chat box and voice', { page: 'ai-links', more: 'chat box voice input dictation microphone plan mode autocomplete one chat per tab sidebar saved chats delete old chats automatically history clean up' }],
    ['ai-computer', 'Computer access', { page: 'ai-links', more: 'files computer apps terminals word full access command line cli desktop' }],
    ['ai-privacy', 'What the AI can see', { page: 'ai-links', more: 'sites ai off signed-in files apps couldn’t do list revoke' }],
    ['ai-agents', 'Let agents use Lumen', { page: 'ai-tools', more: 'agents mcp connect claude code codex grok antigravity telegram phone incoming' }],
    ['routines', 'Routines', { page: 'ai-tools', more: 'routine routines schedule scheduled repeat quiet hours templates run history' }],
    ['skills', 'Skills', { page: 'ai-tools', more: 'prompts commands' }],
    ['macros', 'Macros', { page: 'ai-tools', more: 'automation record replay steps shortcut script' }],
    ['usage', 'Usage', { page: 'ai-tools', more: 'plan limits tokens claude grok codex antigravity openai gemini openrouter cost budget rate' }]] },
  { id: 'apps', title: 'Apps and connections', slots: [['apps', 'Services'], ['apps-links', ''],
    ['mcp-servers', 'Custom MCP servers', { page: 'apps-links', more: 'mcp tools servers custom model context protocol add' }]] },
  { id: 'home', title: 'New tab page', slots: [['home-links', ''], ['home-page', 'On the page'], ['home',  ''],
    ['home-background', 'Background', { page: 'home-links', more: 'background wallpaper picture gradient shuffle daily' }],
    ['home-effect', 'Animated effect', { page: 'home-links', more: 'animated effect particles stars snow bubbles music reactive' }],
    ['widgets', 'Widgets', { page: 'home-links', more: 'widgets cards add weather clock world feed headlines notes countdown timer pomodoro stocks crypto tradingview custom web page files routines ai status gmail calendar todoist github spotify slack muse' }]] },
  { id: 'tabs', title: 'Tabs and browsing', slots: [['tabs-strip', ''], ['tabs-links', ''],
    ['tabs-groups', 'Group tabs automatically', { page: 'tabs-links', more: 'group tabs organize site topic idle' }],
    ['tabs-sleep', 'Sleeping tabs', { page: 'tabs-links', more: 'sleep unload memory freeze performance discard' }]] },
  { id: 'privacy', title: 'Privacy and security', slots: [['privacy-links', ''], ['privacy', ''],
    ['privacy-clear', 'Clear browsing data', { page: 'privacy-links', more: 'clear history cookies cache downloads delete' }],
    ['privacy-tracking', 'Tracking protection', { page: 'privacy-links', more: 'tracking cookies do not track gpc fingerprint webrtc https utm pings' }],
    ['privacy-adblock', 'Ad blocker', { page: 'privacy-links', more: 'ads adblock trackers allow sites' }],
    ['privacy-passwords', 'Passwords and passkeys', { page: 'privacy-links', more: 'passwords passkeys windows hello security keys logins import' }],
    ['privacy-safe', 'Safe Browsing', { page: 'privacy-links', more: 'safe browsing phishing malware google api key' }],
    ['site-permissions', 'Site permissions', { page: 'privacy-links', more: 'camera microphone location notifications popups clipboard devices block allow' }],
    ['site-data', 'Site data', { page: 'privacy-links', more: 'cookies storage website data remove manage' }],
    ['extensions-page', 'Extensions', { page: 'privacy-links', more: 'extensions chrome web store add-ons remove options toolbar pin unpin hide show puzzle' }]] },
  { id: 'downloads', title: 'Downloads and files', slots: [['downloads', ''], ['downloads-links', ''], ['files', 'Files'],
    ['downloads-recent', 'Recent downloads', { page: 'downloads-links', more: 'recent downloads list clear show in folder' }]] },
  { id: 'updates', title: 'Updates and about', slots: [['about', ''], ['about-links', ''],
    ['about-lumen', 'About Lumen', { page: 'about-links', more: 'version build report problem copy details' }]] },
  { id: 'advanced', title: 'Advanced', slots: [['advanced-links', ''], ['experimental', 'Experimental'], ['reset', ''],
    ['system', 'Performance and graphics', { page: 'advanced-links', more: 'performance graphics acceleration visual effects memory energy lag slow gpu' }],
    ['adv-network', 'Network and proxy', { page: 'advanced-links', more: 'proxy vpn network pac dns secure dns doh dns over https cloudflare' }],
    ['automation', 'Remote control for developers', { page: 'advanced-links', more: 'automation cdp devtools playwright puppeteer remote debugging port developer' }],
    ['adv-diagnostics', 'Diagnostics', { page: 'advanced-links', more: 'diagnostics timing record switch export tab' }],
    ['task-manager', 'Task manager', { page: 'adv-diagnostics', more: 'processes memory cpu restart tab developer energy power' }],
    ['internals', 'Internals', { page: 'adv-diagnostics', more: 'gpu graphics session cache cookies user agent developer debug' }]] },
];
// A small gap in the sidebar before these (the groups of System Settings).
const NAV_GAPS = new Set(['ai', 'tabs', 'updates']);
// Sidebar icon glyphs (16px, drawn white on a colored rounded square; the color is in settings.css).
const CATEGORY_ICONS = {
  general: '<path d="M3 5h10M3 11h10"/><circle cx="6" cy="5" r="1.7"/><circle cx="10.5" cy="11" r="1.7"/>',
  appearance: '<circle cx="8" cy="8" r="5.2"/><path d="M8 2.8a5.2 5.2 0 0 0 0 10.4z" fill="currentColor"/>',
  accessibility: '<circle cx="8" cy="3.6" r="1.4"/><path d="M3 6.2c3.4 1 6.6 1 10 0M8 6.6V10M8 10l-2.2 4M8 10l2.2 4"/>',
  home: '<path d="M2.5 7.6 8 3l5.5 4.6M4 6.8V13h8V6.8"/>',
  tabs: '<rect x="2" y="4.5" width="12" height="8.5" rx="2"/><path d="M2 7.6h12M5 4.5V3"/>',
  privacy: '<path d="M8 2 3.4 4v3.8c0 2.8 2 4.8 4.6 5.8 2.6-1 4.6-3 4.6-5.8V4z"/><path d="m6 8 1.6 1.6L10.2 6.8"/>',
  ai: '<path d="M8 1.8l1.4 3.7 3.8 1.5-3.8 1.5L8 12.2 6.6 8.5 2.8 7l3.8-1.5z"/><path d="M12.5 11.5l.5 1.3 1.3.5-1.3.5-.5 1.3-.5-1.3-1.3-.5 1.3-.5z"/>',
  apps: '<rect x="2.5" y="2.5" width="4.6" height="4.6" rx="1.2"/><rect x="8.9" y="2.5" width="4.6" height="4.6" rx="1.2"/><rect x="2.5" y="8.9" width="4.6" height="4.6" rx="1.2"/><rect x="8.9" y="8.9" width="4.6" height="4.6" rx="1.2"/>',
  downloads: '<path d="M8 2.8v7.4M5 7.6l3 3 3-3M3.4 13h9.2"/>',
  updates: '<path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.6v2.7h-2.7"/>',
  advanced: '<circle cx="8" cy="8" r="2"/><path d="M8 2v1.8M8 12.2V14M2 8h1.8M12.2 8H14M3.8 3.8l1.3 1.3M10.9 10.9l1.3 1.3M12.2 3.8l-1.3 1.3M5.1 10.9l-1.3 1.3"/>',
};
// Old section ids (lumen://settings/<id>, and links from elsewhere in Lumen) -> where they live now.
// A category id opens that topic; `sub` opens that page; `focus` scrolls to a list inside it; `focusEl` focuses a control.
const ALIASES = {
  'you-and-ai': { cat: 'ai' }, providers: { cat: 'ai', sub: 'ai-providers' }, 'hands-off': { cat: 'ai', sub: 'ai-approvals', focusEl: '#pref-aiHandsOff' }, memory: { cat: 'ai', sub: 'ai-memory', focusEl: '#pref-aiMemory' }, 'voice-input': { cat: 'ai', sub: 'ai-chat', focusEl: '#pref-dictationProvider' }, 'ask-before-acting': { cat: 'ai', sub: 'ai-approvals', focusEl: '#pref-aiPermissionMode' }, antigravity: { cat: 'ai', sub: 'ai-agents' }, 'cli-setup': { cat: 'ai', sub: 'ai-setup' }, 'ai-keys': { cat: 'ai', sub: 'ai-keys-page', focusEl: '#ai-keys button' },
  'default-browser': { cat: 'general', focus: 'default-browser', focusEl: '#default-browser-button' }, startup: { cat: 'general', focus: 'quick', focusEl: '#startup-select' }, languages: { cat: 'general', sub: 'languages' },
  'visual-effects': { cat: 'advanced', sub: 'system', focusEl: '#pref-graphicsMode' },
  reset: { cat: 'advanced', focus: 'reset' }, about: { cat: 'updates' },
  // Natural names people (and other pages) might use; additive, no id above changes.
  permissions: { cat: 'privacy', sub: 'site-permissions' }, proxy: { cat: 'advanced', sub: 'adv-network' }, performance: { cat: 'advanced', sub: 'system' }, diagnostics: { cat: 'advanced', sub: 'adv-diagnostics' }, language: { cat: 'general', sub: 'languages' },
  cookies: { cat: 'privacy', sub: 'privacy-tracking' }, security: { cat: 'privacy', sub: 'privacy-safe' }, theme: { cat: 'appearance' }, newtab: { cat: 'home' }, 'new-tab': { cat: 'home' },
  engine: { cat: 'general', focus: 'quick', focusEl: '#pref-searchEngine' }, extensions: { cat: 'privacy', sub: 'extensions-page' }, search: { cat: 'general', focus: 'quick', focusEl: '#pref-searchEngine' }, files: { cat: 'downloads', focus: 'files' }, focus: { cat: 'general', sub: 'focus' }, keys: { cat: 'ai', sub: 'ai-keys-page', focusEl: '#ai-keys button' }, update: { cat: 'updates' }, updates: { cat: 'updates' },
  // Connectors and Widgets were two lists; they are one topic now.
  connectors: { cat: 'apps' },
};
const DEFAULT_CATEGORY = 'general';
const categories = new Map(); // id -> { ...def, pane, link }
const slots = new Map(); // slot or sub-page id -> Slot
// Probes that start a process in main (is the CLI there, is it signed in, which version) wait until the page has painted and is idle.
let paintedResolve = () => {};
const painted = new Promise((resolve) => { paintedResolve = resolve; });
// (one at a time, 40 ms apart: each starts a program, and two together hold the main process for over 20 ms)
let laterChain = painted;
const later = (fn) => {
  const turn = laterChain.then(() => new Promise((resolve) => (window.requestIdleCallback ? requestIdleCallback(() => resolve(), { timeout: 400 }) : setTimeout(resolve, 50))));
  laterChain = turn.then(() => new Promise((resolve) => setTimeout(resolve, 40)));
  return turn.then(fn);
};
let isBuilt = () => true; // set up by init(): is the builder (by id) done
let neededBuilds = () => []; // ...the builders a page needs before it is shown
let buildOne = () => Promise.resolve();
let buildAll = () => Promise.resolve();
let allDone = false;
window.__settingsPerf = { visibleDone: false }; // (read by test/settings-open-perf.js)
let forceRoute = null; // a widget's gear on the new-tab page opens its card editor, whatever hash it used

// A row that opens another page (a topic, or a place on this one): label, an optional value on the right ("Auto", "3 connected") and a chevron.
// `value` is a text or a function that is asked again whenever a setting changes (see refreshValues).
const valueRows = new Set();
function linkRow(label, { href, desc, value, more = '', icon, onOpen } = {}) {
  const val = h('span', { class: 'value' });
  const link = row(label, desc, val, h('span', { class: 'chev', 'aria-hidden': 'true' }));
  link.classList.add('link');
  link.dataset.search += ` ${more}`.toLowerCase();
  link.tabIndex = 0;
  link.setAttribute('role', 'link');
  if (icon) link.querySelector('.text').before(icon);
  const open = () => { if (onOpen) onOpen(); else if (href) openHash(href); };
  link.addEventListener('click', open);
  link.addEventListener('keydown', (e) => { if (e.target === link && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(); } });
  link.setValue = (v) => { link.valueSource = v; paintValue(link); };
  link.valueEl = val;
  if (value !== undefined) link.setValue(value);
  return link;
}
// Opens the page a hash names. The hash it already has fires no hashchange (a search over the page it is on): route() by hand.
function openHash(hash) { if (location.hash === hash) route(); else location.hash = hash; }
function paintValue(link) {
  const v = typeof link.valueSource === 'function' ? link.valueSource() : link.valueSource;
  link.valueEl.textContent = v || '';
  link.classList.toggle('has-value', Boolean(v));
  if (v) valueRows.add(link);
}
function refreshValues() { for (const link of valueRows) if (link.isConnected && typeof link.valueSource === 'function') paintValue(link); }
window.addEventListener('lumen-pref', () => refreshValues());

// A run of grouped lists inside a topic (or a page). Builders append rows to it; the first append
// starts a list (titled `title`), and group() starts the next one.
class Slot {
  constructor(id, title, cat) {
    this.id = id; this.title = title; this.cat = cat; this.pending = title; this.card = null; this.groups = []; this.parent = null;
    this.el = h('div', { class: 'slot', id: `sec-${id}` });
  }
  group(title) { this.pending = title || ''; this.card = null; return this; }
  append(...nodes) {
    if (!this.card) {
      this.card = h('div', { class: 'card' });
      const shown = this.pending && this.pending.toLowerCase() !== categories.get(this.cat).title.toLowerCase() && !(this.isSub && this.pending === this.title);
      const g = h('div', { class: 'group', 'data-title': this.pending || '' }, shown ? h('h2', { class: 'group-title', text: this.pending }) : null, this.card);
      this.el.append(g);
      this.groups.push(g);
    }
    this.card.append(...nodes);
  }
  // A quiet line under the list that is open now (one line at most; the longer explanations are (i) buttons on their rows).
  foot(text) {
    const g = this.groups[this.groups.length - 1];
    if (g && text) g.append(h('p', { class: 'group-foot', text }));
    return this;
  }
  querySelector(sel) { return this.el.querySelector(sel); }
  at(id) { return slots.get(id); }
  // This slot becomes a page: its own pane (title, Back button), opened from a row in the list `this` is showing.
  attachPage(sub, label, desc, more = '', value, icon) {
    sub.pending = ''; sub.isSub = true;
    sub.parent = this.isSub ? this : null;
    sub.host = this; // (the list its row is in)
    if (slots.has(sub.id) && !slots.get(sub.id).isSub) { slots.get(sub.id).el.id = `sec-${sub.id}-parent`; slots.set(`${sub.id}~parent`, slots.get(sub.id)); } // (the old slot and the page share an id: the slot's element gets another, the page keeps sec-<id>)
    slots.set(sub.id, sub);
    const catTitle = categories.get(this.cat).title;
    const backTo = this.isSub ? this.title : catTitle;
    const back = h('button', { class: 'back', type: 'button', 'aria-label': `${tr('settings.back', 'Back')}: ${backTo}`, onclick: () => { location.hash = `#${this.isSub ? this.id : this.cat}`; } }, // (finishRoute puts the page back where the link was)
      h('span', { class: 'chev', 'aria-hidden': 'true' }), backTo);
    const crumb = this.isSub ? `${catTitle} › ${this.title}` : catTitle;
    sub.pane = h('div', { class: 'pane subpane', id: `sub-${sub.id}`, hidden: true }, h('div', { class: 'subhead' }, back), h('h1', { class: 'pane-title', 'data-crumb': crumb, text: label }), sub.el);
    $('sections').append(sub.pane);
    const short = desc && desc.length <= INLINE_DESC ? desc : '';
    const link = linkRow(label, { desc: short, more: `${desc && !short ? desc : ''} ${more}`, value, icon, onOpen: () => { returnTo = { cat: this.cat, sub: sub.id, y: window.scrollY }; openHash(`#${sub.id}`); } });
    link.dataset.sub = sub.id;
    sub.link = link;
    sub.setValue = (v) => link.setValue(v);
    this.append(link);
    return sub;
  }
  // A new page, opened from a row here.
  subpage(id, label, desc, more = '', { value, icon } = {}) { return this.attachPage(new Slot(id, label, this.cat), label, desc, more, value, icon); }
  // Empty the lists again (a page that is drawn afresh from new state).
  clear() { this.el.replaceChildren(); this.groups = []; this.card = null; this.pending = ''; return this; }
}
let returnTo = null; // the page and scroll position a sub-page link was followed from: Back (or the browser's) restores it
let lastSub = null; // the sub-page shown by the previous route
let focusTimers = []; // the retries that look for a link's target row; a later route cancels them
let routedEl = null; // the element the last route focused
const visibleNow = (el) => el.offsetParent !== null; // on screen now (not in a hidden category or filtered out)

// A summary line that folds a handful of rows away. Searching opens it when one of its rows matches (see show()).
function collapsible(title, rows, desc) {
  const d = h('details', { class: 'adv-rows' }, h('summary', {}, h('span', { class: 'adv-text' }, h('span', { class: 'adv-title', text: title }), desc ? h('span', { class: 'adv-desc', text: desc }) : null)), ...rows);
  d.querySelector('summary').addEventListener('click', () => { d.dataset.pinned = d.open ? '' : '1'; });
  return d;
}let gmailWatch = null; // the open Gmail editor's redraw on a connection change elsewhere (see gmailFields)
let gmailWatchOn = false;
let slackWatch = null; // the open Slack editor's redraw when a sign-in finishes by itself (see slackFields)
let slackWatchOn = false;
let githubWatch = null; // the open GitHub editor's redraw when a sign-in finishes by itself (see githubFields)
let githubWatchOn = false;
async function buildAi(card) {
  let ai = await S.ai.get();
  // Rebuilt whenever the connected models change (a key added or removed, a sign-in), not just once.
  const modelOptions = () => [...new Set(ai.models.map((m) => m.group))].map((g) => h('optgroup', { label: g },
    ai.models.filter((m) => m.group === g).map((m) => { const o = h('option', { value: m.id, text: m.label, title: m.detail || '', selected: m.id === ai.model }); if (m.more) o.dataset.more = '1'; if (m.name) o.dataset.name = m.name; if (m.provider) o.dataset.provider = m.provider; if (m.detail) o.dataset.detail = m.detail; if (m.title) o.title = m.title; if (m.badges?.length) o.dataset.badges = m.badges.join(','); if (m.lastUsed) o.dataset.lastUsed = m.lastUsed; if (m.auto) o.dataset.auto = '1'; if (Number.isFinite(m.price)) o.dataset.price = String(m.price); if (m.context) o.dataset.context = String(m.context); return o; })));
  card.append(
    row(tr('settings.row.model', 'Model'), tr('settings.ai.modelDesc', 'The model the assistant in the sidebar uses: the same menu, the same choice. Auto picks the best connected model for each message.'), h('select', {
      id: 'ai-model',
      'aria-label': 'Model',
      onchange: async (e) => { if (!(await S.ai.setModel(e.target.value).catch(() => false))) await refreshModels(); },
    }, modelOptions())),
  );
  const modelPicker = card.querySelector('#ai-model');
  modelPicker.parentElement.classList.add('picker-host');
  // "More models…" opens OpenRouter's whole catalog here too (renderer/model-catalog.js).
  let catalog = null;
  const openCatalog = (q = '') => {
    catalog ||= window.lumenModelCatalog({ mainSelect: modelPicker, anchor: settingsPicker.button, host: modelPicker.parentElement, fetchModels: () => S.ai.openRouterModels(), onBack: (q) => settingsPicker.open(q || ''), onFail: (text) => { const n = modelPicker.parentElement.querySelector('.catalog-fail') || modelPicker.parentElement.appendChild(h('span', { class: 'catalog-fail', role: 'status' })); flash(n, text, 'err'); } });
    catalog.open(q);
  };
  const settingsPicker = window.lumenPicker(modelPicker, {
    recentKey: 'model',
    extra: (q) => (q && [...modelPicker.options].some((o) => o.dataset.more) ? [{ label: tr('models.searchFor', 'Look for “{q}” on OpenRouter', { q }), detail: tr('models.more.detail', 'Every model OpenRouter has'), run: (text) => openCatalog(text) }] : []),
    onMore: () => openCatalog(),
  });
  // One chevron on the button's centre line, a real element (the sidebar's picker draws its own).
  const chevron = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  chevron.setAttribute('class', 'picker-chevron'); chevron.setAttribute('viewBox', '0 0 10 6'); chevron.setAttribute('aria-hidden', 'true'); chevron.setAttribute('focusable', 'false');
  chevron.innerHTML = '<path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>';
  settingsPicker.button.append(chevron);
  // Nothing connected: say so and put the way in right here (the keys and sign-ins page), not somewhere below.
  const noModels = h('p', { class: 'note empty-model', id: 'ai-model-empty' }, h('span', { text: tr('settings.ai.noModels', 'No AI connected yet.') }), h('button', { type: 'button', class: 'primary', id: 'ai-model-connect', text: tr('settings.ai.connect', 'Connect an AI'), onclick: () => { location.hash = '#ai-keys-page'; } }));
  modelPicker.parentElement.append(noModels);
  const showEmpty = () => { noModels.hidden = ai.models.length > 0; modelPicker.hidden = !ai.models.length; settingsPicker.button?.toggleAttribute('hidden', !ai.models.length); };
  let autoUseRender = () => {};
  // [image routing] "Make pictures with": an API provider with no key, or its key switched off, is marked (Grok Build is checked when a
  // picture is asked for). Redrawn when the keys change (refreshModels).
  const IMAGE_ENGINES = ['auto', 'off', 'grokbuild', 'antigravity', 'xai', 'gemini', 'openai', 'openrouter'];
  const imageEngineText = (v) => {
    const text = tr(`settings.ai.imageGen.${v}`, { auto: 'Automatic', off: 'Off', grokbuild: 'Grok Build', antigravity: 'Antigravity (agy)', xai: 'Grok (API key)', gemini: 'Gemini', openai: 'OpenAI', openrouter: 'OpenRouter' }[v]);
    const k = ai.providerKeys?.[v];
    return k && (k.off || !(k.stored || k.env)) ? `${text} ${tr('settings.ai.imageGen.notSetUp', '(not set up)')}` : text;
  };
  const imageEngineRender = () => { for (const o of $('pref-imageGen')?.options || []) o.textContent = imageEngineText(o.value); };
  const refreshModels = async () => {
    ai = await S.ai.get();
    autoUseRender();
    imageEngineRender();
    showEmpty();
    modelPicker.replaceChildren(...modelOptions());
    if (ai.model) modelPicker.value = ai.model;
    modelPicker.pickerSync?.();
  };
  showEmpty();
  S.ai.onModelsUpdated?.(() => { refreshModels(); catalog?.refreshOpen(); }); // picked in the sidebar, or a fresher catalog: Settings shows it too
  const adhd = h('input', { type: 'checkbox', class: 'switch', id: 'ai-adhd', role: 'switch', 'aria-label': 'Short, focused answers', checked: ai.adhdMode, onchange: (e) => S.ai.setAdhdMode(e.target.checked) });
  const grouping = h('select', { id: 'ai-grouping', 'aria-label': 'Group tabs automatically', onchange: (e) => { S.ai.setTabGrouping(e.target.value); topicRow.hidden = e.target.value !== 'topic'; } },
    [['off', 'Off'], ['site', 'By site'], ['topic', 'By topic']].map(([value, text]) => h('option', { value, text, selected: ai.tabGrouping === value })));
  const topicAi = h('input', { type: 'checkbox', class: 'switch', id: 'ai-topic-ai', role: 'switch', 'aria-label': 'Use AI to name and group topics', checked: ai.topicAi, onchange: (e) => S.ai.setTopicAi(e.target.checked) });
  const topicRow = row(tr('settings.row.useAiToName', 'Use AI to name and group topics'), tr('settings.row.sendsOnlyTabTitles', 'Sends only tab titles and site names (never full addresses) to your chat’s cheapest model. Off: topics are found on this computer.'), topicAi);
  topicRow.classList.add('sub-row');
  topicRow.hidden = ai.tabGrouping !== 'topic';
  const idleOrganize = h('input', { type: 'checkbox', class: 'switch', id: 'ai-organize-idle', role: 'switch', 'aria-label': 'Organize tabs automatically', checked: ai.organizeWhenIdle, onchange: (e) => S.ai.setOrganizeIdle(e.target.checked) });
  const idleRow = row(tr('settings.row.organizeTabsAutomatically', 'Organize tabs automatically'), tr('settings.row.aFewSecondsAfter', 'A few seconds after your tabs change, Lumen groups loose tabs on this computer (never with AI) and offers Undo. Only when they are a mix: tabs that are all one topic are left alone.'), idleOrganize);
  // [auto model] Which connected providers Auto may choose from (the model picker's first row; docs/auto-model.md).
  const autoUseBox = h('div', { class: 'auto-use', id: 'ai-auto-use', role: 'group', 'aria-label': tr('settings.ai.autoUse', 'Auto may use') });
  const renderAutoUse = () => {
    const off = new Set(st.prefs.autoExclude || []);
    autoUseBox.replaceChildren(...(ai.autoProviders || []).map((p) => {
      const input = h('input', { type: 'checkbox', id: `auto-use-${p.key}`, checked: !off.has(p.key) });
      input.addEventListener('change', async () => {
        const next = new Set(st.prefs.autoExclude || []);
        if (input.checked) next.delete(p.key); else next.add(p.key);
        await save('autoExclude', [...next]);
      });
      return h('label', { class: 'auto-use-item' }, input, h('span', { text: p.label }));
    }));
  };
  renderAutoUse();
  autoUseRender = renderAutoUse;
  const forgetBtn = h('button', { id: 'ai-forget-organize', text: 'Forget organize learning', onclick: async () => { await S.ai.forgetOrganizeLearning(); forgetBtn.textContent = 'Forgotten'; setTimeout(() => { forgetBtn.textContent = 'Forget organize learning'; }, 2000); } });
  const forgetRow = row(tr('settings.row.whatOrganizeLearned', 'What Organize learned'), tr('settings.row.whenYouDragA', 'When you drag a tab into or out of a group, or rename a group, Lumen remembers which sites and words go with which group name, on this computer only, so the next Organize prefers them.'), forgetBtn);
  card.append(row(tr('settings.row.shortFocusedAnswers', 'Short, focused answers'), tr('settings.row.answersLeadWithThe', 'Answers lead with the next step and stay brief (ADHD mode). Applies to new chats.'), adhd));
  const answers = slots.get('ai-answers');
  answers.append(
    toggle('aiPreferFractions', tr('settings.ai.preferFractions', 'Prefer fractions'), tr('settings.ai.preferFractionsDesc', 'Write exact values as fractions (4/3, not 1.333) and keep √ and π, unless you ask for decimals. Fractions show stacked. Applies to new chats.')),
    stackRow(tr('settings.ai.autoUse', 'Auto may use'), tr('settings.ai.autoUseDesc', 'Auto picks by task: quick chat and page questions go to a small, fast model, browsing to a reliable mid-size one, hard code and deep research to the strongest. Models out of usage are skipped. A model you pick is always used.'), autoUseBox),
    toggle('ccUserSettings', tr('settings.ai.ccUserSettings', 'Use my Claude Code settings in Lumen chats'), tr('settings.ai.ccUserSettingsDesc', 'Off: Lumen’s Claude Code chats skip your CLAUDE.md, rules, memory and hooks, which saves tokens and startup time. Turn it on if you rely on them, or on proxy or environment settings in ~/.claude/settings.json. Full access always uses them, but with this off it skips your other MCP servers, extra tools and skills, and long chats compact sooner: about half the tokens.')),
    select('imageGen', tr('settings.ai.imageGen', 'Make pictures with'), tr('settings.ai.imageGenDesc', 'When you or the AI ask for a picture, Lumen sends the request to a provider you have already connected that makes pictures, even if the chat is on a model that can’t (Claude, Claude Code, Codex). Automatic tries the chat’s own provider first (an Antigravity chat’s pictures are made by agy, on your Antigravity plan), then your other connected ones, Antigravity last. Pick one to have it make every picture; when it isn’t set up, is out of usage or fails, your other connected providers take over and the picture says which one made it, and why. A provider that refuses the picture on content grounds is not retried elsewhere. Your prompt goes to that provider, and it may count against its usage or your API key’s billing. Lumen never uses a provider you haven’t connected, or a key you switched off.'),
      IMAGE_ENGINES.map((v) => [v, imageEngineText(v)])),
    toggle('autoModel', tr('settings.ai.autoModel', 'Pick the model for me when I choose an engine’s Default'), tr('settings.ai.autoModelDesc', 'On Claude Code, Codex, Grok Build and Antigravity, Default picks per message: quick chat and one-step browsing use the small model (Haiku, Luna, Flash-Lite), multi-step browsing, research and code the mid-size one (Sonnet, Sol, Flash), hard debugging and proofs the strongest (Opus, Astra, Pro). A model you pick is always used.')),
    toggle('aiGapLog', tr('settings.ai.aiGapLog', 'Keep a list of what the AI couldn’t do'), tr('settings.ai.aiGapLogDesc', 'Notes, on this computer only, the times the AI still handed a task back to you after a second try: date, site, what was missing, the tool error. Never page content. See the list under Privacy below.')),
    toggle('usageSaver', tr('settings.ai.usageSaver', 'Usage saver'), tr('settings.ai.usageSaverDesc', 'Turns long chats off to use less of your plan or credits: every chat is summarized for the AI at about 100k tokens. It stays on for all chats, new and old, until you turn it off. Off, the AI remembers more of a long chat word for word, and each message in one uses more. Your messages stay on screen either way. Antigravity keeps its own limit.')), // [usage saver]
    toggle('autoFallback', tr('settings.ai.autoFallback', 'Switch models automatically when one is unavailable'), tr('settings.ai.autoFallbackDesc', 'When the model you picked hits its usage limit or can’t be reached, Lumen can continue with another model you’ve connected (a lighter one from the same provider first, then your other providers) and goes back on its own once the first one recovers. The conversation so far, including page text and images, may then be sent to that provider (for example OpenAI or xAI). Off: you get the error and choose.')),
  );
  // [bypass permissions] Ask / Auto-allow actions / Bypass permissions; a warning shows under the row while Bypass is on.
  const permWarn = h('span', { class: 'note error', id: 'perm-warn' });
  const showPermWarn = (v) => { permWarn.textContent = v === 'bypass' ? tr('sidebar.perm.bypass.desc', 'Skips every card: no asking before acting, sending email, saving to memory, reading PDFs or using your accounts.') : ''; };
  const permissionRow = select('aiPermissionMode', tr('settings.ai.permissionMode', 'Asking before it acts'), tr('settings.ai.permissionModeDesc', 'Ask, Auto-allow actions, or Bypass permissions (the AI never asks).'),
    ['ask', 'auto', 'bypass'].map((v) => [v, tr(`settings.ai.permissionMode.${v}`, { ask: 'Ask', auto: 'Auto-allow actions', bypass: 'Bypass permissions' }[v])]), { after: (v) => { showPermWarn(v); window.dispatchEvent(new CustomEvent('lumen-pref', { detail: { key: 'bypassBackground' } })); } }); // (leaving Bypass switches the background option off: its row follows)
  permissionRow.querySelector('.text').append(permWarn);
  showPermWarn(st.prefs.aiPermissionMode);
  // [approvals] Bypass in background tasks only means something while Bypass is the chosen mode, so its row shows only then.
  const bypassRow = toggle('bypassBackground', tr('settings.ai.bypassBackground', 'Bypass in background tasks and routines too'), tr('settings.ai.bypassBackgroundDesc', ''));
  const syncBypassRow = () => { bypassRow.hidden = st.prefs.aiPermissionMode !== 'bypass'; };
  syncBypassRow();
  window.addEventListener('lumen-pref', (e) => { if (e.detail.key === 'aiPermissionMode') syncBypassRow(); });
  // Custom instructions: two standing notes the AI gets in every new chat (ai/custom-instructions.js).
  const instructionBox = (key, id, label, placeholder) => {
    const box = h('textarea', { id, rows: 4, maxlength: 1500, spellcheck: 'true', 'aria-label': label, placeholder });
    box.value = st.prefs[key] || '';
    box.addEventListener('change', () => save(key, box.value));
    return stackRow(label, '', box);
  };
  const memoryPage = slots.get('ai-memory');
  memoryPage.group(tr('settings.ai.groupInstructions', 'Custom instructions')).append(
    toggle('aiInstructionsOn', tr('settings.ai.instructionsOn', 'Use custom instructions'), tr('settings.ai.instructionsOnDesc', 'Sent to the AI at the start of every new chat, as your preferences. Off keeps what you wrote but does not send it.'), undefined, { fallback: true }),
    instructionBox('aiInstructionsAbout', 'ai-instructions-about', tr('settings.ai.instructionsAbout', 'What should Lumen know about you?'), tr('settings.ai.instructionsAboutHint', 'For example: I am a nursing student; I use Windows; I live in Boston.')),
    instructionBox('aiInstructionsStyle', 'ai-instructions-style', tr('settings.ai.instructionsStyle', 'How should Lumen respond?'), tr('settings.ai.instructionsStyleHint', 'For example: plain language, no bullet lists, show code in Python.')),
  );
  // [memory] Saved memory across chats (ai/memory.js; docs/memory.md): the switch, past-chat search, and the entries with Edit / Delete.
  if (S.memory) buildMemory(memoryPage.group(tr('settings.ai.groupMemory', 'Memory')));
  // [schedule] The schedule the AI keeps (ai/schedule.js; docs/schedule.md): the switch, and the items with Edit / Delete.
  if (S.playbooks) buildPlaybooks(memoryPage.group(tr('settings.ai.groupPlaybooks', 'Site playbooks')));
  if (S.schedule) buildSchedule(memoryPage.group(tr('settings.ai.groupSchedule', 'Schedule')));
  // [projects] Where new projects' folders are made (a project's chats are saved there as Markdown: features/project-folders.js).
  const projectsWhere = h('span', { class: 'mono desc', id: 'projects-dir' });
  const showProjectsDir = () => { projectsWhere.textContent = st.prefs.projectsDir || tr('settings.ai.projectsDirDefault', 'Documents/Lumen Projects'); };
  showProjectsDir();
  const projectsRow = row(tr('settings.ai.projectsDir', 'Projects folder'), tr('settings.ai.projectsDirDesc', 'New projects get their own folder here. Chats in a project are also saved in it as Markdown files (not encrypted); chats outside projects never are.'),
    h('button', { id: 'projects-dir-change', text: tr('settings.ai.projectsDirChange', 'Change…'), onclick: async () => { st = await S.pickProjectsDir(); showProjectsDir(); } }),
    h('button', { id: 'projects-dir-reset', text: tr('settings.ai.projectsDirReset', 'Use Documents'), onclick: async () => { await save('projectsDir', ''); showProjectsDir(); } }));
  projectsRow.querySelector('.text').append(projectsWhere);
  memoryPage.group(tr('settings.ai.groupProjects', 'Projects')).append(projectsRow,
    // [job add-on] the job features as an add-on: the Job applications project type, its dashboard and tracker, About you, Automations (main.js jobsOn)
    withKeywords(toggle('jobAddon', tr('settings.ai.jobAddon', 'Job applications'), tr('settings.ai.jobAddonDesc', 'Adds the Job applications project type (a dashboard, an applications tracker, tailored résumé copies and job rules for the AI), About you, and Automations, which fill job forms from your profile. Off: they are hidden. A job project you already have shows as a standard one, and its tracker, profile and automations are kept for when you turn it back on.')), 'job jobs application applications apply resume résumé tracker automations co-op internship add-on addon'));
  // [ai tabs] one group for the tabs the AI opened: fold them into one tab group, hide them, what happens when it finishes, and whether it may bring them to the front
  slots.get('ai-tabs').append(
    toggle('groupAiTabs', tr('settings.ai.foldAiTabs', 'Group tabs the AI opens'), tr('settings.ai.foldAiTabsDesc', 'Puts every tab the AI opens in a window into one folded "AI tabs" group, so the tab strip gets one label instead of a row of tabs. Click the label to unfold it. A tab you start using leaves the group. Research tabs keep their own "AI: …" groups.'), undefined, { fallback: true }),
    toggle('hideAiTabs', tr('settings.ai.hideAiTabs', 'Hide AI tabs'), tr('settings.ai.hideAiTabsDesc', 'Leaves the tabs the AI opened out of the tab strip, in every window. They stay open; the one you are on and one playing sound stay shown. A tab that needs you (an approval, a dialog, an error) shows as "needs you" so it is never lost.')),
    toggle('aiStayOnMyTab', tr('settings.ai.stayOnMyTab', 'Bring tabs the AI opened to the front'), tr('settings.ai.stayOnMyTabDesc', 'On: the AI can bring a tab to the front when you ask to see it (“go to”, “show me”, “switch to”) while you are on its chat’s tab. Off: it keeps working in background tabs and never brings one to the front; the tab you are on stays in view.'), undefined, { invert: true }),
    select('closeAiTabs', tr('settings.ai.closeAiTabs', 'When the AI finishes'), tr('settings.ai.closeAiTabsDesc', 'Leave open keeps them: a Close button under the reply, the tab menu and the chat list still close them. Ask puts the question under the reply. Close (the default) closes them as soon as the AI is done, with Undo, but keeps the tab you are looking at, one playing sound, one holding text you typed, and one the AI said you still need. A tab you clicked in, typed in, navigated, pinned or moved by hand is yours and stays, and so does the tab a chat lives in.'),
      ['off', 'ask', 'always'].map((v) => [v, tr(`settings.ai.closeAiTabs.${v}`, { off: 'Leave open', ask: 'Ask', always: 'Close' }[v])])),
    toggle('aiTabsTidy', tr('settings.ai.aiTabsTidy', 'Tidy up the AI’s tabs'), tr('settings.ai.aiTabsTidyDesc', 'Lumen cleans up after the AI by itself, so the AI spends nothing on closing tabs. Tabs left over from a finished task close. Tabs its answer links to stay in a “Kept from …” group, sleep after 15 minutes, then close after the time below. A chat keeps about 8 tabs: opening more closes its oldest idle one. Tabs you clicked, typed in, pinned or moved, ones playing sound, holding text or downloading always stay. Everything closed has Undo.')), // [ai tab tidy] features/ai-tab-tidy.js
    select('aiTabsGrace', tr('settings.ai.aiTabsGrace', 'Keep result tabs for'), tr('settings.ai.aiTabsGraceDesc', 'How long a tab the AI’s answer linked to stays open if no one uses it.'),
      ['15m', '1h', '4h'].map((v) => [v, tr(`settings.ai.aiTabsGrace.${v}`, { '15m': '15 minutes', '1h': '1 hour', '4h': '4 hours' }[v])])),
    toggle('keepViewedAiTabs', tr('settings.ai.keepViewedAiTabs', 'Keep AI tabs I click on'), tr('settings.ai.keepViewedAiTabsDesc', 'A tab the AI opened stays open after it finishes if you clicked it to look at it.')),
    toggle('automationsKeepTabs', tr('settings.ai.automationsKeepTabs', 'Keep automation tabs open'), tr('settings.ai.automationsKeepTabsDesc', 'Each page an automation works on stays open in its tab group after it is done, so you can look back at what was sent. Off: a page’s tab closes when it is done or skipped (one that failed stays).')), // [automations] lumen://automations
  );
  // [approvals] every question about asking first, in one list: how the AI asks, the background option, hands-off, and agents' own windows
  slots.get('ai-approvals').append(
    permissionRow,
    bypassRow,
    toggle('aiHandsOff', tr('settings.ai.handsOff', 'Let the AI act on my pages'), tr('settings.ai.handsOffDesc', 'On: the AI can click, type and navigate in your tabs. Off: it can read pages you share but won’t click, type or navigate in them; it works in tabs it opens itself. The Automation server follows the same rule (Settings → Advanced). A command-line AI with full access is not limited.'), undefined, { invert: true }),
    toggle('agentsNoAsk', tr('settings.ai.agentsNoAsk', 'Ask before agents act in their own window'), tr('settings.ai.agentsNoAskDesc', 'On: a connected agent asks you before it clicks, types or opens a site in its own Lumen window. Off: it acts without asking, so it keeps working while Lumen is in the background. Sites where you turned AI off and tabs you keep the AI off are still out of reach either way.'), null, { fallback: true, invert: true }),
  );
  slots.get('ai-chat').group(tr('settings.ai.groupBrowser', 'Chat box')).append(
    toggle('planModeDefault', tr('settings.ai.planModeDefault', 'Start new chats in plan mode'), tr('settings.ai.planModeDefaultDesc', '')), // [plan mode]
    toggle('sidebarNewChat', tr('settings.ai.sidebarNewChat', 'Sidebar button starts a new chat'), tr('settings.ai.sidebarNewChatDesc', 'Opening the sidebar on a tab with no chat yet starts an empty chat. Reopening it brings that tab’s chat back.'), undefined, { fallback: true }),
    toggle('autoNewChat', tr('settings.ai.autoNewChat', 'Start a new chat for a new topic'), tr('settings.ai.autoNewChatDesc', ''), undefined, { fallback: true }), // [new topic] chat-core.js askOnNewTopic
    toggle('replySuggestions', tr('settings.ai.replySuggestions', 'Suggest replies'), tr('settings.ai.replySuggestionsDesc', ''), undefined, { fallback: true }), // [reply suggestions]
    toggle('chatAutocomplete', tr('settings.ai.autocomplete', 'Tab to finish what I’m typing'), tr('settings.ai.autocompleteDesc', ''), undefined, { fallback: true }), // [autocomplete]
    toggle('oneChatPerTab', tr('settings.ai.oneChatPerTab', 'One chat per tab'), tr('settings.ai.oneChatPerTabDesc', 'Off: when you switch to a tab with no chat of its own (a new tab, or one the AI opened), the sidebar keeps your chat, and your next message works in that tab. A tab that already has its own chat still shows it. On: every tab starts with an empty chat.')),
  );
  slots.get('ai-chat').group(tr('settings.ai.groupSavedChats', 'Saved chats')).append( // [auto-delete chats] (features/chat-auto-delete.js; main.js autoDeleteSweep)
    select('chatAutoDeleteDays', tr('settings.ai.chatAutoDelete', 'Delete chats not in a project after'), tr('settings.ai.chatAutoDeleteDesc', 'A saved chat that is not in a project and that you haven’t used for this long is deleted for good, with its pictures and attached files. Pinned chats and chats open in a tab or still working are kept, and archived chats count like the rest. Counted from the last message, not from when the chat was started. Checked a few minutes after Lumen starts and then every hour.'),
      [0, 1, 7, 14, 30, 60, 90, 180, 365].map((n) => [n, tr(`settings.ai.chatAutoDelete.${n}`, { 0: 'Never', 1: '1 day', 180: '6 months', 365: '1 year' }[n] || `${n} days`)]), { number: true }),
  );
  slots.get('ai-chat').group(tr('settings.ai.groupVoice', 'Voice input')).append( // [dictation] the chat box's mic (ai/dictation.js)
    select('dictationProvider', tr('settings.ai.dictationProvider', 'Voice input'), tr('settings.ai.dictationProviderDesc', ''),
      ['auto', 'local', 'openai', 'gemini', 'off'].map((v) => [v, tr(`settings.ai.dictationProvider.${v}`, { auto: 'Automatic', local: 'On this device (no key)', openai: 'OpenAI', gemini: 'Google Gemini', off: 'Off' }[v])])),
    toggle('dictationAutoSend', tr('settings.ai.dictationAutoSend', 'Send voice messages at once'), tr('settings.ai.dictationAutoSendDesc', '')),
  );
  slots.get('ai-chat').group(tr('settings.ai.groupReadAloud', 'Read aloud')).append( // [read aloud] a reply's Read aloud and Reader's Listen (ai/local-tts.js, features/read-aloud.js)
    select('readAloudVoices', tr('settings.ai.readAloudVoices', 'Read aloud voice'), tr('settings.ai.readAloudVoicesDesc', ''),
      ['auto', 'natural', 'system'].map((v) => [v, tr(`settings.ai.readAloudVoices.${v}`, { auto: 'Automatic', natural: 'Natural (on this computer)', system: 'This computer\'s voices' }[v])])),
  );
  slots.get('ai-helpers').append(
    select('aiSubagents', tr('settings.ai.subagents', 'Helpers that work in parallel'), tr('settings.ai.subagentsDesc', 'For jobs with several independent parts (reading many sites, comparing items), the AI can hand each part to a helper that runs at the same time and report back. Auto offers helpers only when your request looks like that, so short questions stay cheap and quick. Helpers only read pages and search the web, never click or type, and ask before visiting new sites just as the AI does. Also a row in the sidebar.'),
      ['auto', 'on', 'off'].map((v) => [v, tr(`settings.ai.subagents.${v}`, { auto: 'Auto', on: 'On', off: 'Off' }[v])])),
    select('aiSubagentModel', tr('settings.ai.subagentModel', 'Model for helpers'), tr('settings.ai.subagentModelDesc', 'Faster and cheaper is the default (for example Claude Haiku, GPT mini or Gemini Flash where your provider has one). Helpers’ tokens count in the chat’s usage.'),
      ['auto', 'same'].map((v) => [v, tr(`settings.ai.subagentModel.${v}`, { auto: 'Faster, cheaper model', same: 'Same as the chat' }[v])])),
    toggle('aiCursor', tr('settings.ai.cursor', 'Show the AI’s cursor'), tr('settings.ai.cursorDesc', 'While the AI works in a tab, its own arrow shows on the page: it moves to what the AI clicks, types into or scrolls, says what it is doing (“Lumen · Clicking”), and fades out a few seconds after it stops. It never takes your clicks and is left out of the AI’s own screenshots.')),
    toggle('actingHelpers', tr('settings.ai.actingHelpers', 'Let helpers act in tabs'), tr('settings.ai.actingHelpersDesc', 'For browser jobs with independent parts (filling in the same form on three sites, checking three accounts), the AI can hand each part to a helper that clicks and types in a background tab of its own, up to 3 at a time. Helpers ask before acting on a new site just as the AI does, and never buy, send or submit. Each one shows in the chat with a Stop button. Only with an API key model; Claude Code, Grok Build, Antigravity and Codex have helpers of their own.')),
    toggle('researchTabs', tr('settings.ai.researchTabs', 'Show AI research in tabs'), tr('settings.ai.researchTabsDesc', 'When the assistant searches the web or reads pages, open them as background tabs in one group so you can watch and keep the sources. Sites where you turned AI off are never opened. Your current tab is left alone.')),
  );
  // [computer access] what the AI may use outside the browser: files, other programs, terminals, Word. The lists of what you allowed are under Privacy.
  slots.get('ai-computer').append(
    toggle('aiDeviceAccess', tr('settings.ai.deviceAccess', 'Let the AI use files on this computer'), tr('settings.ai.deviceAccessDesc', 'The AI (and agents connected through the Automation server) can look in your folders, such as Desktop and Downloads, upload a file from them to a site you asked it to, and read the clipboard. The first upload to a site in a chat still asks unless you chose Auto-allow or Bypass. Lumen’s own profile, ssh, cloud and keychain folders and .env files stay out of reach.')),
    toggle('aiDesktopControl', tr('settings.ai.desktopControl', 'Let the AI use other apps on this computer'), tr('settings.ai.desktopControlDesc', 'Windows and macOS. The AI can read and operate programs such as Word, File Explorer, Finder or MATLAB, one app at a time.')), // [desktop apps]
    toggle('aiDesktopTerminals', tr('settings.ai.desktopTerminals', 'Also allow terminals'), tr('settings.ai.desktopTerminalsDesc', 'Warning: a terminal can run anything on this computer.')),
    select('aiFilesInApps', tr('settings.ai.filesInApps', 'Work on files in their apps'), tr('settings.ai.filesInAppsDesc', 'In the app opens a document in Word, Excel, PowerPoint or the app that owns it, and reads and edits it there so you can watch (needs the matching switch on). From the file reads and edits the file’s own data and does not open apps. Automatic lets the AI choose.'),
      ['app', 'auto', 'file'].map((v) => [v, tr(`settings.ai.filesInApps.${v}`, { app: 'In the app', auto: 'Automatic', file: 'From the file' }[v])])), // [desktop apps] [word]
    toggle('aiWordControl', tr('settings.ai.wordControl', 'Let the AI use Microsoft Word'), tr('settings.ai.wordControlDesc', 'The AI can read and write Word documents directly (Windows, with Word installed; a .docx file can be read and added to without Word). It asks before it changes a document and shows the file before it saves. Nothing starts until you ask it to work with a document.')), // [word]
    row(tr('settings.ai.computerLists', 'Apps and files you allowed'), tr('settings.ai.computerListsDesc', 'Apps and files you chose Always for are listed under Privacy, further down this page, where you can revoke them.'),
      h('button', { type: 'button', id: 'ai-computer-lists', text: tr('settings.ai.computerListsGo', 'Show lists'), onclick: () => { location.hash = '#ai-privacy'; setTimeout(() => { const t = $('ai-desktop-apps'); t?.scrollIntoView({ block: 'center' }); t?.closest('.row')?.querySelector('button')?.focus({ preventScroll: true }); }, 60); } })),
  );
  // Rarely changed limits and housekeeping, folded away (opened by search when a word matches).
  const advancedRows = [
    select('maxSteps', tr('settings.ai.maxSteps', 'Max steps per task'), tr('settings.ai.maxStepsDesc', 'How many steps the assistant may take on one request before it wraps up with an answer. Unlimited still stops if it gets stuck in a loop, and you can always press Stop.'),
      [[0, tr('settings.ai.maxSteps.unlimited', 'Unlimited')], ...[30, 60, 120, 250].map((n) => [n, String(n)])], { number: true }),
    select('maxChatRuns', tr('settings.ai.maxChatRuns', 'Chats working at once'), tr('settings.ai.maxChatRunsDesc', 'Each tab has its own sidebar chat, and chats in different tabs can work at the same time. With a limit, once this many are working the next one waits its turn.'),
      [[0, tr('settings.ai.maxChatRuns.unlimited', 'No limit')], ...[1, 2, 3, 4, 6, 8].map((n) => [n, String(n)])], { number: true }),
    toggle('autoCompact', tr('settings.ai.autoCompact', 'Compact long chats automatically'), tr('settings.ai.autoCompactDesc', 'When a chat with an API model (Claude, OpenAI, Grok, Gemini, OpenRouter) gets close to what the model can take in one request, its earlier part is summarized by the same model and the AI goes on from that summary, instead of the oldest messages being left out. The messages stay on screen. Type /compact to do it yourself at any time. Claude Code, Grok Build and Antigravity compact their own sessions.')),
    toggle('codexSidebar', tr('settings.ai.codexSidebar', 'Offer Codex in the model menu'), tr('settings.ai.codexSidebarDesc', 'Lets the sidebar chat answer with your own Codex sign-in (the Codex CLI), using only Lumen’s browser tools: no shell, no file writes.')),
    toggle('grokTerminal', tr('settings.ai.grokTerminal', 'Let Grok Build ask to run terminal commands'), tr('settings.ai.grokTerminalDesc', 'Grok Build in the sidebar can ask to run a command on this computer, and runs it only if you approve. Off: it is told no every time, without asking you. Turning it off can also stop antivirus warnings about Grok’s chat logs.'), null, { fallback: true }),
    toggle('grokWarmup', tr('settings.ai.grokWarmup', 'Warm up Grok Build when Lumen starts'), tr('settings.ai.grokWarmupDesc', 'Starts Grok Build’s setup in the background so your first message starts faster. Only while Grok Build is connected or chosen; nothing is sent to Grok.')),
    toggle('grokKeepConnected', tr('settings.ai.grokKeepConnected', 'Keep Grok Build connected'), tr('settings.ai.grokKeepConnectedDesc', 'Each chat that uses Grok Build keeps its own Grok Build running between messages, so replies start sooner. Each one uses about 70 MB of memory while it waits. Messages with images, and Grok Build with full access, still start Grok Build each time.')),
    toggle('codexKeepConnected', tr('settings.ai.codexKeepConnected', 'Keep Codex connected'), tr('settings.ai.codexKeepConnectedDesc', 'Each chat that uses Codex keeps its own Codex running between messages, so replies start sooner and stream as they are written. Each one uses about 80 MB of memory while it waits.')),
    select('grokKeepIdleMinutes', tr('settings.ai.grokKeepIdle', 'Stop an idle Grok Build, Codex or Claude Code after'), tr('settings.ai.grokKeepIdleDesc', 'A kept Grok Build or Codex, or the Claude Code a chat keeps running between messages, that hasn’t been used this long is stopped; the chat’s next message starts it again. It also stops when its chat’s tab closes or the chat is deleted.'),
      [[5, tr('settings.ai.grokKeepIdle.5', '5 minutes')], [15, tr('settings.ai.grokKeepIdle.15', '15 minutes')], [30, tr('settings.ai.grokKeepIdle.30', '30 minutes')], [60, tr('settings.ai.grokKeepIdle.60', '1 hour')], [0, tr('settings.ai.grokKeepIdle.never', 'Never')]], { number: true }),
  ];
  answers.append(collapsible(tr('settings.ai.more', 'More options'), advancedRows, tr('settings.ai.moreDesc', 'Step and chat limits, and how long Grok Build, Codex and Claude Code stay running between messages.')));
  // Control of the whole computer is its own group, apart from the everyday switches above.
  slots.get('ai-computer').group(tr('settings.ai.groupFullAccess', 'Full access (advanced)')).append(...cliAccessRows());
  card.at('tabs-groups').append(
    row(tr('settings.row.groupTabsAutomatically', 'Group tabs automatically'), tr('settings.row.bySite3Or', 'By site: 3 or more tabs from one site. By topic: related tabs, once 4 or more are loose. Tabs you group by hand stay put.'), grouping),
    topicRow,
    idleRow,
    toggle('organizeOnlyMixed', tr('settings.row.onlyWhenTopicsAre', 'Only when topics are mixed'), tr('settings.row.leaveLooseTabsAlone', 'Leave loose tabs alone when they are all about one thing. Off: those get a group too.')),
    select('organizeDelaySeconds', tr('settings.row.organizeAfter', 'Organize after'), tr('settings.row.howLongAfterYour', 'How long after your tabs change Lumen waits before grouping them.'), [2, 5, 10, 30, 60].map((n) => [n, n < 60 ? `${n} seconds` : '1 minute']), { number: true }),
    forgetRow,
  );

  // [ai controls] Sites where the AI (the sidebar's and outside agents) can't read or act.
  const offList = h('div', { class: 'list', id: 'ai-off-sites' });
  const offInput = h('input', { type: 'text', class: 'grow', id: 'ai-off-add', placeholder: 'example.com', 'aria-label': 'Site to turn AI off on' });
  const renderOff = async (sites) => {
    sites ||= await S.ai.aiSites();
    offList.replaceChildren(...(sites.length ? sites.map((site) => h('div', { class: 'item', 'data-site': site },
      h('span', { class: 'grow', text: site }),
      h('button', { text: 'Turn on AI', onclick: async () => renderOff(await S.ai.setAiSite(site, false)) })))
      : [h('span', { class: 'note', text: 'None. The AI can work on any site you allow.' })]));
  };
  const offNote = h('span', { class: 'note', role: 'status', 'aria-live': 'polite' });
  card.at('ai-privacy').append(stackRow(tr('settings.row.sitesWhereAiIs', 'Sites where AI is off'), tr('settings.row.theAiCanT', 'The AI can’t read, click or type on these sites, and outside agents are refused too. Also in the sidebar and a tab’s right-click menu.'), offList,
    h('div', { class: 'controls' }, offInput, h('button', {
      text: 'Turn off AI',
      onclick: async () => { const site = offInput.value.trim(); if (!site) return needSite(offNote, offInput); offNote.textContent = ''; offInput.value = ''; renderOff(await S.ai.setAiSite(site, true)); },
    }), offNote)));
  offInput.addEventListener('input', () => { offNote.textContent = ''; });
  renderOff();

  // [signed-in sites] Hosts the AI may always read with your signed-in session (features/signed-in-sites.js).
  // Added only from the AI's approval card ("Always for <site>"); removed here.
  const signedList = h('div', { class: 'list', id: 'ai-signed-in-sites' });
  const clearSigned = h('button', { id: 'ai-signed-in-clear', text: 'Remove all', onclick: async () => renderSigned(await S.ai.clearSignedInSites()) });
  const renderSigned = async (sites) => {
    sites ||= await S.ai.signedInSites();
    clearSigned.hidden = !sites.length;
    signedList.replaceChildren(...(sites.length ? sites.map(({ host, added }) => h('div', { class: 'item', 'data-host': host },
      h('span', { class: 'grow', text: host }),
      added ? h('span', { class: 'note', text: `Added ${new Date(added).toLocaleDateString()}` }) : null,
      h('button', { text: 'Remove', 'aria-label': `Remove ${host}`, onclick: async () => renderSigned(await S.ai.removeSignedInSite(host)) })))
      : [h('span', { class: 'note', text: 'None. The AI reads pages signed out unless you allow a site when it asks.' })]));
  };
  card.at('ai-privacy').append(stackRow(tr('settings.row.signedInSitesThe', 'Signed-in sites the AI can use'), tr('settings.row.whenTheAiAsks', 'When the AI asks to read a page as you, you can allow it once or always for that site. Nothing is clicked or submitted there without the usual approvals. Banks, payments and password managers are only ever allowed once; outside agents never get this.'), signedList,
    h('div', { class: 'controls' }, clearSigned)));
  renderSigned();

  // [desktop apps] Apps the AI may always use (src/desktop/): added only from its approval card (Always); revoked here.
  const appList = h('div', { class: 'list', id: 'ai-desktop-apps' });
  const clearApps = h('button', { id: 'ai-desktop-apps-clear', text: 'Revoke all', onclick: async () => renderApps(await S.ai.clearDesktopApps()) });
  const renderApps = async (apps) => {
    apps ||= await S.ai.desktopApps();
    clearApps.hidden = !apps.length;
    appList.replaceChildren(...(apps.length ? apps.map(({ app, name, added }) => h('div', { class: 'item', 'data-app': app },
      h('span', { class: 'grow', text: name, title: app }),
      added ? h('span', { class: 'note', text: `Added ${new Date(added).toLocaleDateString()}` }) : null,
      h('button', { text: 'Revoke', 'aria-label': `Revoke ${name}`, onclick: async () => renderApps(await S.ai.removeDesktopApp(app)) })))
      : [h('span', { class: 'note', text: 'None. The AI asks before it uses any app.' })]));
  };
  card.at('ai-privacy').append(stackRow(tr('settings.ai.desktopApps', 'Apps the AI can use'), tr('settings.ai.desktopAppsDesc', 'Apps you chose Always for.'), appList,
    h('div', { class: 'controls' }, clearApps)));
  renderApps();

  // [word] Word documents the AI changes or reads without asking (src/word/always.js): added only from the cards (Always); removed here.
  const docList = h('div', { class: 'list', id: 'ai-word-always' });
  const clearDocs = h('button', { id: 'ai-word-always-clear', text: 'Remove all', onclick: async () => renderDocs(await S.ai.clearWordAlways()) });
  const renderDocs = async (docs) => {
    docs ||= await S.ai.wordAlways();
    clearDocs.hidden = !docs.length;
    docList.replaceChildren(...(docs.length ? docs.map(({ key, name, added, kind }) => h('div', { class: 'item', 'data-doc': key },
      h('span', { class: 'grow', text: name || key, title: key }),
      h('span', { class: 'note', text: kind === 'read' ? 'Reading' : 'Reading and changes' }),
      added ? h('span', { class: 'note', text: `Added ${new Date(added).toLocaleDateString()}` }) : null,
      h('button', { text: 'Remove', 'aria-label': `Remove ${name || key}`, onclick: async () => renderDocs(await S.ai.removeWordAlways(key)) })))
      : [h('span', { class: 'note', text: 'None. The AI asks before it changes a Word document, and before it reads one after reading a page or an email.' })]));
  };
  card.at('ai-privacy').append(stackRow(tr('settings.ai.wordAlways', 'Word documents the AI can read or change'), tr('settings.ai.wordAlwaysDesc', 'Documents you chose Always allow for: the AI reads them (Reading) or reads and edits them (Reading and changes) without asking, in every chat, even after it read a page or an email. Saving to disk still asks. Remove one to be asked again.'), docList,
    h('div', { class: 'controls' }, clearDocs)));
  renderDocs();

  // [screen context] Files on this computer the AI may always see: added only from its card ("Allow always for this file"); removed here.
  const sharedList = h('div', { class: 'list', id: 'ai-shared-files' });
  const clearShared = h('button', { id: 'ai-shared-files-clear', text: 'Remove all', onclick: async () => renderShared(await S.ai.clearSharedFiles()) });
  const renderShared = async (files) => {
    files ||= await S.ai.sharedFiles();
    clearShared.hidden = !files.length;
    sharedList.replaceChildren(...(files.length ? files.map(({ url, name }) => h('div', { class: 'item', 'data-file': name },
      h('span', { class: 'grow', text: name, title: decodeURI(url).replace(/^file:\/\/\//, '') }),
      h('button', { text: 'Remove', 'aria-label': `Remove ${name}`, onclick: async () => renderShared(await S.ai.removeSharedFile(url)) })))
      : [h('span', { class: 'note', text: 'None. The AI asks before it looks at a file on your computer.' })]));
  };
  card.at('ai-privacy').append(stackRow(tr('settings.row.filesOnThisComputer', 'Files on this computer the AI can see'), tr('settings.row.whenYouAskAbout', 'When you ask about a file in front of you ("what does this say?"), Lumen asks once; choosing Allow always for this file lists it here. Turn AI off for local files under Sites where AI is off to stop it for every file.'), sharedList,
    h('div', { class: 'controls' }, clearShared)));
  renderShared();

  // [no handoff] What the AI still couldn't do after its automatic second try: a private list on this computer (ai/capability-gaps.js).
  const gapList = h('div', { class: 'list', id: 'ai-gaps' });
  const gapClear = h('button', { id: 'ai-gaps-clear', text: 'Clear list', onclick: async () => renderGaps(await S.ai.clearAiGaps()) });
  const gapCopy = h('button', { id: 'ai-gaps-copy', text: 'Copy to send to us' });
  const renderGaps = async (data) => {
    data ||= await S.ai.aiGaps();
    const entries = data?.entries || [];
    gapClear.hidden = gapCopy.hidden = !entries.length;
    gapCopy.onclick = async () => { try { await navigator.clipboard.writeText(data.report || ''); gapCopy.textContent = 'Copied'; } catch { gapCopy.textContent = 'Copy failed'; } setTimeout(() => { gapCopy.textContent = 'Copy to send to us'; }, 1400); };
    gapList.replaceChildren(...(entries.length ? entries.slice(0, 50).map((e) => h('div', { class: 'item', 'data-gap': e.date },
      h('span', { class: 'grow', text: `${e.site || 'No site'}: ${e.missing}${e.tool ? ` (${e.tool}${e.error ? `: ${e.error}` : ''})` : ''}` }),
      h('span', { class: 'note', text: e.date })))
      : [h('span', { class: 'note', text: 'Nothing yet. When the AI still hands a task back to you after a second try, it is noted here.' })]));
  };
  card.at('ai-privacy').append(stackRow(tr('settings.row.showWhatTheAi', 'Show what the AI couldn’t do'), tr('settings.row.whenTheAiHands', 'When the AI hands a task back to you even after Lumen asks it to try another way, Lumen notes the date, the site, what was missing and the tool error. No page content or personal data. It stays on this computer; copy it and send it to us if you like. Turn it off with the switch above.'), gapList,
    h('div', { class: 'controls' }, gapCopy, gapClear)));
  renderGaps();

  // API keys: one line per provider; Edit opens the field in place.
  const keys = h('div', { class: 'list', id: 'ai-keys' });
  const renderKeys = () => {
    const entries = [['anthropic', { label: 'Anthropic (Claude)', stored: ai.hasStoredKey, env: ai.hasEnvKey, off: ai.anthropicKeyOff }], ...Object.entries(ai.providerKeys)];
    keys.replaceChildren(...entries.map(([provider, info]) => {
      const line = h('div', { class: 'item key', 'data-provider': provider });
      if (info.off) line.dataset.off = '1';
      const state = info.off ? tr('settings.ai.keyOff', 'Off') : info.stored ? 'Saved' : info.env ? 'From environment' : 'Not set';
      // [key switches] A set key can be switched off: it stays saved, but Lumen offers none of its models and never calls it (keysOff).
      const onOff = () => {
        const input = h('input', { type: 'checkbox', class: 'switch key-switch', role: 'switch', checked: !info.off, 'aria-label': tr('settings.ai.keyUse', 'Use the {name} key', { name: info.label }) });
        input.addEventListener('change', async () => {
          const next = new Set(st.prefs.keysOff || []);
          if (input.checked) next.delete(provider); else next.add(provider);
          if (!(await save('keysOff', [...next], input))) { input.checked = !info.off; return; }
          info.off = !input.checked;
          if (provider === 'anthropic') ai.anthropicKeyOff = info.off;
          await refreshModels();
          renderKeys();
          keys.querySelector(`[data-provider="${provider}"] .key-switch`)?.focus();
        });
        return input;
      };
      const rowNote = status();
      const view = (message = '', cls = 'ok') => { line.replaceChildren(...[
        h('span', { class: 'grow' }, info.label, KEY_PAGES[provider] && !info.stored && !info.env ? h('a', { class: 'key-get', href: KEY_PAGES[provider], text: tr('settings.ai.getKey', 'Get a key'), onclick: (e) => { e.preventDefault(); S.openUrl(KEY_PAGES[provider]); } }) : null),
        h('span', { class: `note key-state${(info.stored || info.env) && !info.off ? ' set' : ''}`, text: state }),
        info.stored || info.env ? onOff() : null,
        h('button', { text: info.stored ? 'Change' : 'Add', 'aria-label': `${info.stored ? 'Change' : 'Add'} ${info.label} key`, onclick: edit }),
        provider === 'openrouter' && !info.stored ? h('button', {
          class: 'primary', text: 'Sign in with OpenRouter', 'aria-label': 'Sign in with OpenRouter',
          // While the sign-in tab is open this is a Cancel button (closing that tab cancels too).
          onclick: async (e) => {
            const btn = e.target;
            if (btn.dataset.pending) { S.ai.cancelOpenRouterSignIn?.(); return; }
            btn.dataset.pending = '1';
            btn.textContent = 'Cancel';
            btn.classList.remove('primary');
            let r;
            try { r = await S.ai.openRouterSignIn(); } catch (err) { r = { ok: false, message: `OpenRouter sign-in failed: ${err.message}` }; }
            await refreshModels();
            renderKeys();
            if (!r.ok && !r.cancelled) keys.querySelector(`[data-provider="openrouter"]`)?.showMessage?.(r.message, 'err');
          },
        }) : null,
        message ? (flash(rowNote, message, cls), rowNote) : null,
      ].filter(Boolean)); };
      line.showMessage = (text, cls) => view(text, cls);
      const edit = () => {
        const input = h('input', { type: 'password', class: 'grow', autocomplete: 'off', placeholder: `${info.label} API key`, 'aria-label': `${info.label} API key` });
        const note = status();
        const put = async (value) => {
          try {
            flash(note, value ? 'Checking the key…' : '', '');
            const r = provider === 'anthropic' ? await S.ai.setKey(value) : await S.ai.setProviderKey(provider, value);
            await refreshModels();
            renderKeys();
            if (r?.unverified) keys.querySelector(`[data-provider="${provider}"]`)?.showMessage?.(`Saved. ${info.label} couldn’t be reached to check the key, so it’s checked on your first message.`, 'warn');
          } catch (err) { flash(note, String(err.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err'); }
        };
        const saveKey = () => { if (input.value.trim()) put(input.value.trim()); else input.focus(); };
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !isImeEnter(e)) saveKey(); else if (e.key === 'Escape') view(); });
        line.replaceChildren(...[
          h('span', { class: 'key-name', text: info.label }), input,
          h('button', { text: 'Save', onclick: saveKey }),
          info.stored ? h('button', { class: 'danger', text: 'Remove', onclick: () => put('') }) : null,
          h('button', { class: 'plain', text: 'Cancel', onclick: () => view() }),
          note,
        ].filter(Boolean));
        input.focus();
      };
      view();
      return line;
    }));
  };
  renderKeys();
  const accounts = slots.get('ai-keys-page');
  accounts.group('API keys').append(stackRow(tr('settings.row.apiKeys', 'API keys'), tr('settings.ai.keysDesc', 'Any one is enough. Keys are encrypted with your OS keychain and sent only to their provider. Switch a key off to stop Lumen using it without removing it: its models leave the model menu and nothing is sent with it until you switch it back on.'), keys));

  // Anthropic CLI sign-in: status sits under the description, the button on the right.
  const cliNote = status('ai-cli-status');
  const cliButtons = h('div', { class: 'controls' });
  const renderCli = (s) => {
    cliNote.textContent = s.signedIn ? `Signed in${s.profile ? ` (profile “${s.profile}”)` : ''}.${s.shadowedBy ? ` Your ${s.shadowedBy} is used first.` : ''}` : s.installed ? 'Not signed in.' : 'The Anthropic CLI installs on first sign-in.';
    cliButtons.replaceChildren(s.signedIn
      ? h('button', { id: 'ai-cli-button', text: 'Sign out', onclick: async () => { renderCli(await S.ai.cliLogout()); await refreshModels(); } })
      : h('button', {
        id: 'ai-cli-button', class: 'primary', text: 'Sign in', 'aria-label': 'Sign in with Anthropic',
        // While the browser sign-in is waiting, this is a Cancel button.
        onclick: async (e) => {
          const btn = e.target;
          if (btn.dataset.pending) { S.ai.cliCancel?.(); return; }
          btn.dataset.pending = '1';
          btn.textContent = 'Cancel';
          btn.classList.remove('primary');
          flash(cliNote, 'Starting…', '');
          let r;
          try { r = await S.ai.cliLogin(); } catch (err) { r = { ok: false, message: err.message, signedIn: false }; }
          renderCli(r);
          await refreshModels();
          if (!r.ok && r.message) flash(cliNote, r.message, r.cancelled ? '' : 'err');
        },
      }));
  };
  S.ai.onCliProgress((text) => { cliNote.textContent = text; });
  const cliRow = row(tr('settings.ai.cli.title', 'Sign in with your Anthropic account'), tr('settings.ai.cli.desc', 'For Anthropic API access without copying a key: the Anthropic CLI signs you in to your Console account (pay as you go). To use a Claude Pro or Max plan instead, choose Claude Code in the model menu.'), cliButtons);
  cliRow.querySelector('.text').append(cliNote);
  accounts.group(tr('settings.ai.cli.group', 'Anthropic account')).append(cliRow);
  later(() => S.ai.cliStatus()).then(renderCli).catch(() => {});

  // AI agents over MCP, and automation tools over CDP
  const mcp = await S.ai.mcpInfo();
  const mcpToggle = h('input', { type: 'checkbox', class: 'switch', id: 'ai-mcp', role: 'switch', 'aria-label': 'Allow AI agents to connect', checked: mcp.enabled, onchange: (e) => S.ai.setMcpEnabled(e.target.checked) });
  const agents = card.at('ai-agents');
  // [incoming] everything that lets a program or agent outside Lumen use it, in one list. Keep the rows simple: another branch adds a one-click Connect Claude Code button here.
  agents.group(tr('settings.ai.groupLetAgents', 'Let agents use Lumen'));
  agents.append(row(tr('settings.row.allowAiAgentsTo', 'Allow AI agents to connect'), tr('settings.row.letsClaudeCodeCodex', 'Lets Claude Code, Codex, Grok Build and other MCP clients on this computer drive Lumen. Each agent works in a Lumen window of its own. Programs that use Chrome DevTools instead (Playwright) are under Advanced.'), mcpToggle));
  const snippets = h('div', { class: 'list', id: 'ai-snippets' }, mcp.snippets.map((snip) => {
    const copy = h('button', { text: 'Copy', onclick: async () => { await navigator.clipboard.writeText(snip.text).catch(() => {}); copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy'; }, 1400); } });
    const note = status();
    // snip.addButton is the agent id ('claude' | 'codex' | 'grok' | 'antigravity'); 'json' (other clients) has none.
    const addLabel = `Add to ${snip.label}`;
    const add = snip.addButton ? h('button', {
      text: addLabel,
      onclick: async () => {
        add.disabled = true;
        add.textContent = 'Adding…';
        const r = await S.ai.addToAgent(snip.addButton).catch((err) => ({ ok: false, text: err.message }));
        add.textContent = r.already ? 'Already connected' : r.ok ? 'Added' : addLabel;
        if (snip.id === 'codex') refreshCodex(true);
        add.disabled = Boolean(r.ok);
        if (r.ok) mcpToggle.checked = true; // connecting an agent turns agent connections on
        if (!r.already) flash(note, r.text, r.ok ? 'ok' : 'err');
      },
    }) : null;
    // Claude Code's own row also shows install/sign-in state, so "not signed in" doesn't look like
    // a broken Add button (the CLI itself gates sign-in; Lumen only checks, never reads, its status).
    const ccState = snip.id === 'claude' ? status() : null;
    const usageChipFor = usageChip({ claude: 'claudecode', codex: 'codex', grok: 'grokbuild' }[snip.id]);
    if (ccState) {
      later(() => S.ai.claudeCodeStatus()).then((s) => {
        ccState.textContent = !s.installed ? 'Not installed' : s.signedIn === false ? 'Installed · not signed in' : s.signedIn === true ? 'Installed · signed in' : 'Installed · sign-in unknown';
        ccState.className = `note${s.installed && s.signedIn === false ? ' err' : ''}`;
      }).catch(() => {});
    }
    // Codex CLI is found however it was installed (npm, winget, the standalone .exe, Homebrew, an app…): its row says what Lumen
    // found, whether it is signed in and whether Lumen is already in its config, and offers "Locate codex…" when it can't be found.
    const cxState = snip.id === 'codex' ? status() : null;
    const cxActions = snip.id === 'codex' ? h('div', { class: 'controls', id: 'codex-actions' }) : null;
    const SIGN = { chatgpt: ' with ChatGPT', apikey: ' with an API key' };
    const CONNECTED = { same: 'connected to Lumen', stale: 'Lumen’s entry is out of date (click Add to update it)', disabled: 'Lumen is switched off in its config', absent: 'not connected to Lumen yet' };
    function renderCodex(s) {
      if (!cxState) return;
      const parts = s.installed
        ? [`Codex ${s.version || ''}`.trim(), s.signedIn === true ? `signed in${SIGN[s.method] || ''}` : s.signedIn === false ? 'not signed in (run codex login in a terminal)' : 'sign-in unknown', CONNECTED[s.connected] || null]
        : [s.reason || 'Codex wasn’t found'];
      cxState.textContent = parts.filter(Boolean).join(' · ');
      cxState.className = `note${!s.installed || s.signedIn === false ? ' err' : ''}`;
      cxState.title = s.path || '';
      const buttons = [];
      if (!s.installed && s.links) {
        buttons.push(h('button', { text: 'Download Codex', onclick: () => S.openUrl(s.links.github) }), h('button', { text: 'Install guide', onclick: () => S.openUrl(s.links.docs) }));
      }
      buttons.push(h('button', { id: 'codex-locate', text: 'Locate codex…', onclick: async () => {
        const r = await S.ai.codexLocate().catch((err) => ({ rejected: err.message }));
        if (r.rejected) flash(note, r.rejected, 'err');
        else if (!r.canceled) flash(note, r.installed ? `Using ${r.path}` : 'That file isn’t Codex.', r.installed ? 'ok' : 'err');
        renderCodex(r);
      } }));
      if (s.custom) buttons.push(h('button', { text: 'Use automatic detection', onclick: async () => renderCodex(await S.ai.codexLocate(true).catch(() => s)) }));
      cxActions.replaceChildren(...buttons);
    }
    function refreshCodex(refresh) { S.ai.codexStatus(refresh).then(renderCodex).catch(() => {}); }
    if (cxState) later(() => S.ai.codexStatus(false)).then(renderCodex).catch(() => {});
    return h('div', { class: 'snippet', 'data-snippet': snip.id },
      h('div', { class: 'item' }, h('span', { class: 'grow' }, snip.label, h('span', { class: 'note', text: ` · ${snip.hint}` })), usageChipFor, ccState, add, copy),
      cxState ? h('div', { class: 'item' }, cxState) : null,
      cxActions,
      h('pre', { class: 'mono code', text: snip.text }),
      snip.secondary ? h('p', { class: 'note', text: snip.secondary }) : null,
      note);
  }));
  agents.subpage('connect-agents', tr('settings.connectAgents', 'Connect an AI agent'), 'Add Lumen to Claude Code, Codex, Grok Build, Antigravity and other MCP clients.', 'mcp claude codex gemini antigravity agy grok').append(stackRow(tr('settings.row.connectAnAiAgent', 'Connect an AI agent'), tr('settings.row.addLumenToAn', 'Add Lumen to an agent’s MCP settings.'), snippets));

  agents.subpage('external-apps', tr('settings.ea.title', 'Let other apps use Lumen'), tr('settings.ea.titleDesc', 'Claude Desktop, Cursor, VS Code and Claude Code, outside Lumen: a token for each, and a list you can revoke from.'), 'mcp claude desktop cursor vscode visual studio code copilot continue external apps token connect').append(buildExternalApps()); // settings-external-apps.js

  // [outgoing] services the AI uses once connected (Canvas, Gmail, GitHub, any MCP server)
  agents.group(tr('settings.ai.groupOtherTools', 'Other tools'));

  buildAntigravity(agents, refreshModels);
  buildTelegram(agents);

  const auto = await S.ai.automationInfo();
  const autoToggle = h('input', { type: 'checkbox', class: 'switch', id: 'ai-automation', role: 'switch', 'aria-label': 'Allow automation tools', checked: auto.enabled });
  const port = h('input', { type: 'number', id: 'ai-automation-port', min: '1024', max: '65535', placeholder: '9222', 'aria-label': 'Automation port', value: String(auto.port) });
  const autoNote = status('ai-automation-status');
  let running = auto.running;
  let token = auto.token;
  // The address includes the proxy's secret token: without it every request is refused.
  const endpointFor = (p) => `http://127.0.0.1:${p}/${token}`;
  const copyUrl = h('button', { id: 'ai-automation-copy', text: 'Copy address', onclick: async () => { await navigator.clipboard.writeText(endpointFor(Number(port.value) || 9222)).catch(() => {}); copyUrl.textContent = 'Copied'; setTimeout(() => { copyUrl.textContent = 'Copy address'; }, 1400); } });
  const autoRestart = h('button', { class: 'primary', id: 'ai-automation-restart', text: tr('settings.restart', 'Restart'), hidden: true, onclick: () => S.relaunch() });
  const describe = (enabled, p) => {
    const endpoint = endpointFor(p);
    autoNote.className = 'note';
    if (!enabled) autoNote.textContent = running ? 'Turned off. The port is closed.' : '';
    else if (running?.error) flash(autoNote, running.error, 'err');
    else if (running?.listening && running.port === p) autoNote.textContent = `Listening on ${endpoint}. Playwright: chromium.connectOverCDP('${endpoint}')`;
    else autoNote.textContent = `Restart Lumen to open ${endpoint}.`;
    autoRestart.hidden = !(enabled && !running?.error && !(running?.listening && running.port === p)); // the same Restart button as every setting that needs one
  };
  const portRow = row(tr('settings.row.portLocalhostOnly', 'Port (localhost only)'), tr('settings.row.anyProgramOnThis', 'Any program on this computer that has this address (it includes a secret key) can control your tabs and read what’s in them, including sites you’re signed in to. Turn it off when you’re done: turning it back on makes a new address.'), port, copyUrl, autoRestart);
  portRow.querySelector('.text').append(autoNote);
  const saveAuto = async () => {
    const asked = Number(port.value);
    await S.ai.setAutomation({ enabled: autoToggle.checked, port: asked || 9222 });
    const p = (await S.ai.automationInfo()).port; // as saved: a number outside 1024 to 65535 comes back corrected
    port.value = String(p);
    portRow.hidden = !autoToggle.checked;
    if (!autoToggle.checked) running = null;
    token = (await S.ai.automationInfo()).token; // turning it off and on again makes a new one
    describe(autoToggle.checked, p);
    if (autoToggle.checked && asked && asked !== p) autoNote.textContent = `Ports run from 1024 to 65535, so Lumen uses ${p}. ${autoNote.textContent}`;
  };
  autoToggle.addEventListener('change', saveAuto);
  port.addEventListener('change', saveAuto);
  portRow.hidden = !auto.enabled;
  portRow.classList.add('sub-row');
  describe(auto.enabled, auto.port);
  card.at('automation').append(withKeywords(row(tr('settings.row.allowAutomationToolsChrome', 'Allow automation tools (Chrome DevTools Protocol)'), tr('settings.row.automationToolsDesc', 'A separate, lower-level way in than “Allow AI agents to connect” (Settings → AI): for Playwright, Playwright MCP and other CDP tools. They see only your tabs, and unlike the AI in the sidebar they don’t ask before acting on a site.{port} Takes effect after a restart.', { port: auto.internalPort ? tr('settings.row.automationToolsPort', ' While on, other programs on this computer can reach Lumen’s internal debugging port too.') : '' }), autoToggle), 'developer developers devtools debugging debugger remote debugging cdp playwright puppeteer'), portRow);

}

// [passwords] Import a passwords export (the main process shows the preview and offers to delete the file), then
// says what happened in `note`. -> true when something may have changed.
const PASSWORD_IMPORT_ERRORS = {
  columns: 'That file has no url, username and password columns. Export a CSV from Google Password Manager (passwords.google.com → Settings → Export passwords) or Safari (File → Export → Passwords).',
  empty: 'That file is empty.', none: 'That file has no web site logins Lumen can save (only apps, or sites without https).',
  'too-big': 'That file is too big for a passwords export.', unreadable: 'Lumen couldn’t read that file.',
  unavailable: 'Your system’s secure storage isn’t available, so nothing was imported.',
};
async function importPasswords(note) {
  const r = await S.passwords.importCsv().catch((e) => ({ error: 'save', message: String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }));
  if (r.cancelled) return false;
  if (r.error) { flash(note, PASSWORD_IMPORT_ERRORS[r.error] || r.message || 'Import failed.', 'err'); return false; }
  const parts = [`${r.added} new`, r.updated && `${r.updated} updated`, r.unchanged && `${r.unchanged} already saved`, r.kept && `${r.kept} kept as saved in Lumen`,
    r.duplicates && `${r.duplicates} duplicates merged`, r.skipped && `${r.skipped} skipped (apps, or sites without https)`].filter(Boolean);
  flash(note, `Imported passwords: ${parts.join(', ')}.${r.turnedOn ? ' Save passwords is on.' : ''} ${r.deleted ? `${r.file} was moved to the Trash.` : `Delete ${r.file} when you can: it isn’t encrypted.`}`, r.deleted ? 'ok' : '');
  return true;
}

// General > Import and Default browser. (Its own builder: the General page, which opens first, needs these two and not the AI page's rows.)
function buildImport(card) {
  // Import
  const importRow = h('div', { class: 'controls', id: 'ai-import' });
  const importEl = row(tr('settings.row.importBookmarksAndHistory', 'Import bookmarks and history'), tr('settings.row.fromAnotherBrowserOn', 'From another browser on this computer. Cookies are not imported; passwords come from a file you export (below).'), importRow);
  S.ai.importBrowsers().then((found) => {
    const note = status('import-status');
    note.setAttribute('role', 'status');
    importRow.replaceChildren(...(found.length ? found.map((b) => h('button', {
      text: b.label,
      onclick: async (e) => {
        const btn = e.target;
        btn.disabled = true;
        flash(note, tr('welcome.import.running', 'Importing from {browser}…', { browser: b.label }), '');
        const r = S.ai.importQuiet ? await S.ai.importQuiet(b.id) : (await S.ai.importFrom(b.id), null);
        btn.disabled = false;
        if (r) flash(note, r.ok ? importSummary(r) : tr('settings.import.failed', 'Couldn’t import from {browser}: {error}', { browser: b.label, error: r.error }), r.ok ? 'ok' : 'err');
        else note.textContent = '';
      },
    })) : [h('span', { class: 'note', text: tr('welcome.import.none', 'No other browsers found on this computer.') })]), found.length ? note : '');
  }).catch(() => {});

  // Default browser (features/setup.js): what the system says now, and a button that asks it.
  const defaultNote = status('default-browser-status');
  const defaultButton = h('button', { id: 'default-browser-button', class: 'primary', text: tr('settings.default.button', 'Make default') });
  const renderDefault = async (cachedFirst) => { // (opening Settings may show the last answer; coming back to the page asks again)
    const yes = await S.ai.isDefaultBrowser?.({ cached: cachedFirst === true }).catch(() => null);
    defaultButton.hidden = yes === true;
    flash(defaultNote, yes ? tr('welcome.default.done', 'Lumen is your default browser.') : tr('settings.default.not', 'Another browser is the default.'), '');
  };
  defaultButton.onclick = async () => {
    const r = await S.ai.makeDefaultBrowser?.().catch(() => null);
    if (r?.devBuild) { flash(defaultNote, tr('welcome.default.devBuild', 'This copy runs from source: use an installed Lumen to make it the default.'), ''); return; }
    if (r?.opened === 'windows-settings') flash(defaultNote, tr(r.ok ? 'welcome.default.windows' : 'welcome.default.windowsManual', 'In the Windows Settings window that opened, set Lumen as the default for HTTP and HTTPS links.'), '');
    else if (r?.isDefault) renderDefault();
    else if (r?.opened === 'system-prompt') flash(defaultNote, tr('welcome.default.confirm', 'Confirm in the dialog your system opened.'), '');
    else flash(defaultNote, r ? tr('welcome.default.notTaken', 'Your system didn’t make Lumen the default. Choose it in your system’s default-apps settings.') : tr('welcome.default.failed', 'Lumen couldn’t ask your system to make it the default. Try again, or choose it in your system’s default-apps settings.'), 'err');
  };
  window.addEventListener('focus', renderDefault); // (back from the system's settings)
  const defaultRow = row(tr('settings.default.title', 'Default browser'), tr('settings.default.desc', 'Links you open in other apps (mail, chat, documents) open in your default browser.'), defaultButton);
  defaultRow.querySelector('.text').append(defaultNote);
  // [passwords] Import passwords: the same flow as Saved passwords → Import (features/passwords.js importFile).
  const pwNote = status('import-passwords-status');
  pwNote.setAttribute('role', 'status');
  const pwRow = row(tr('settings.import.passwords', 'Import passwords'), tr('settings.import.passwordsDesc', 'From a file you exported: Google Password Manager or Chrome (passwords.google.com → Settings → Export passwords), or Safari (File → Export → Passwords) and iCloud Passwords. You see what’s in it before anything is saved.'),
    h('button', { id: 'import-passwords', text: tr('settings.import.passwordsButton', 'Choose File…'), onclick: () => importPasswords(pwNote) }));
  pwRow.querySelector('.text').append(pwNote);
  card.append(defaultRow, importEl, pwRow);
  renderDefault(true);
}

// A Restart button in the row of a setting that only takes effect at launch; shown while that
// setting differs from what Lumen was started with (refreshRestartNotes).
function withRelaunch(row, key, id) {
  const button = h('button', { class: 'primary relaunch', text: tr('settings.restart', 'Restart'), hidden: true, onclick: () => S.relaunch() });
  button.dataset.key = key;
  if (id) button.id = id;
  row.querySelector('.controls').prepend(button);
  return row;
}

function buildAppearance(card) {
  card.group('Theme and color');
  card.append(select('theme', tr('settings.row.theme', 'Theme'), tr('settings.row.lumenAndTheWebsites', 'Lumen and the websites you visit follow this (websites see it as prefers-color-scheme). Open Google results reload to match.'), [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']]));
  buildLook(card);
  card.group('Page display').append(
    select('defaultZoom', tr('settings.row.pageZoom', 'Page zoom'), tr('settings.row.theDefaultForEvery', 'The default for every site. Sites you zoom by hand keep their own level.'), st.zooms.map((z) => [z, `${Math.round(z * 100)}%`]), { number: true }),
    toggle('pinchZoom', tr('settings.row.pinchToZoom', 'Pinch to zoom'), tr('settings.row.pinchOnATrackpad', 'Pinch on a trackpad or touch screen to magnify part of a page, as in Chrome. The page keeps its layout; Ctrl/Cmd + and − still change the page zoom.')),
    select('fontSize', tr('settings.row.fontSize', 'Font size'), tr('settings.row.theDefaultTextSize', 'The default text size websites start from. Applies to new tabs.'), st.fontSizes.map((s) => [s, { 9: 'Very small', 12: 'Small', 16: 'Medium (recommended)', 20: 'Large', 24: 'Very large' }[s]]), { number: true }),
  );
  card.group('Toolbar').append(
    toggle('showBookmarkButton', tr('settings.row.showBookmarkButton', 'Show bookmark button'), tr('settings.row.theStarInThe', 'The star in the address bar. Ctrl+D bookmarks either way.')),
    select('bookmarksBar', tr('settings.row.showBookmarksBar', 'Show bookmarks bar'), tr('settings.row.yourBookmarksUnderThe', 'Your bookmarks under the toolbar, as in Chrome. Ctrl+Shift+B switches between always and the new tab page only.'), [['newtab', 'On the new tab page'], ['always', 'Always'], ['never', 'Never']]), // [bookmarks bar]
    toggle('showAiOffButton', tr('settings.row.showTheAiRead', 'Show the AI read-only button in the address bar'), tr('settings.row.theShieldThatKeeps', 'The shield that keeps the AI from acting on a tab. The tab menu has the same choice, and a tab already kept off keeps its shield.')),
  );
  // [side tabs] icons only does nothing on the Top layout, so its row shows only while the layout is Side
  const collapsedRow = toggle('sideTabsCollapsed', tr('settings.row.sideTabsIconsOnly', 'Side tabs: icons only'), tr('settings.row.shrinksTheSideList', 'Shrinks the side list to icons. It opens out while the pointer is over it.'));
  const syncCollapsedRow = () => { collapsedRow.hidden = st.prefs.tabLayout !== 'side'; };
  syncCollapsedRow();
  window.addEventListener('lumen-pref', (e) => { if (e.detail.key === 'tabLayout') syncCollapsedRow(); });
  card.at('tabs-strip').append(
    select('tabLayout', tr('settings.row.tabLayout', 'Tab layout'), tr('settings.row.topPutsTheTabs', 'Top puts the tabs across the top of the window. Side lists them down the left, with groups you can fold, pinned tabs first and a list you can resize. You can also right-click the empty part of the tab strip to switch.'), [['top', 'Top'], ['side', 'Side']]),
    collapsedRow,
    toggle('compactTabs', tr('settings.row.compactTabs', 'Compact tabs'), tr('settings.row.shorterTabsInThe', 'Shorter tabs in the tab strip.')),
  );
  // [link peek] features/link-peek.js
  card.at('tabs-links').append(withKeywords(toggle('linkPeek', tr('settings.row.linkPeek', 'Peek at links'), tr('settings.row.linkPeekDesc', 'Shift+click a link, or choose Peek in its menu, to open it in a card over the tab instead of a new tab. Links in AI replies and the reading list open the same way (Ctrl+click opens a tab). Esc or a click outside closes it; Open in tab keeps the page as it is.')), 'peek preview glance link popup card shift click'));
  // Expert: Chromium's forced dark mode for pages.
  card.at('experimental').append(withRelaunch(toggle('forceDarkWebsites', tr('settings.row.darkModeForAll', 'Dark mode for all websites (experimental)'), tr('settings.row.chromiumDarkensSitesThat', 'Chromium darkens sites that have no dark theme of their own. Takes effect after a restart.')), 'forceDarkWebsites'));
}

// ---------- [look] accent color and the new-tab page ----------
// The accent colours (features/theme-colors.js) and the backgrounds and effects (features/backgrounds.js) are the same lists the browser uses.
const TC = window.ThemeColors;
const BG = window.Backgrounds;
// The animated effect's look: a color (automatic, the accent, rainbow, a preset or any), how many,
// how fast, how big, and whether the pointer moves them.
const EFFECT_SWATCHES = [['#ffffff', 'White'], ['#64d2ff', 'Cyan'], ['#bf5af2', 'Purple'], ['#ff6482', 'Pink'], ['#ffd60a', 'Gold'], ['#30d158', 'Green']];
function buildEffectOptions() {
  const box = h('div', { class: 'effect-options', id: 'effect-options' });
  const modes = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Effect color' });
  const swatches = h('div', { class: 'swatches' });
  const custom = h('input', { type: 'color', class: 'swatch-custom', id: 'effect-color-custom', 'aria-label': 'Custom effect color', title: 'Any color' });
  const render = () => {
    const current = st.prefs.newTabEffectColor;
    for (const b of box.querySelectorAll('[data-color]')) b.setAttribute('aria-checked', String(b.dataset.color === current));
    custom.classList.toggle('on', /^#/.test(current) && !EFFECT_SWATCHES.some(([v]) => v === current));
    if (/^#/.test(current)) custom.value = current;
  };
  const pickColor = async (value) => { await save('newTabEffectColor', value); render(); };
  for (const [value, label] of [['auto', 'Automatic'], ['accent', 'Accent'], ['rainbow', 'Rainbow']]) {
    modes.append(h('button', { type: 'button', role: 'radio', 'data-color': value, text: label, onclick: () => pickColor(value) }));
  }
  for (const [value, label] of EFFECT_SWATCHES) {
    const b = h('button', { type: 'button', role: 'radio', class: 'swatch', 'data-color': value, title: label, 'aria-label': label, onclick: () => pickColor(value) });
    b.style.background = value; // (the page's CSP has no inline style attributes)
    swatches.append(b);
  }
  custom.addEventListener('change', () => pickColor(custom.value.toLowerCase()));
  swatches.append(custom);
  box.append(
    stackRow(tr('settings.row.effectColor', 'Effect color'), tr('settings.row.automaticIsWhiteOver', 'Automatic is white over a background and your text color on Plain.'), modes, swatches),
    select('newTabEffectAmount', tr('settings.row.amount', 'Amount'), null, [['few', 'Few'], ['normal', 'Normal'], ['many', 'Many']]),
    select('newTabEffectSpeed', tr('settings.row.speed', 'Speed'), null, [['slow', 'Slow'], ['normal', 'Normal'], ['fast', 'Fast']]),
    select('newTabEffectSize', tr('settings.row.size', 'Size'), null, [['small', 'Small'], ['normal', 'Normal'], ['large', 'Large']]),
    toggle('newTabEffectInteract', tr('settings.row.reactToThePointer', 'React to the pointer'), tr('settings.row.particlesReachForIt', 'Particles reach for it, stars light up, bubbles and snow move aside.')),
  );
  render();
  return box;
}
function buildLook(card) {
  // Accent: one swatch per colour (each drawn in the shade it will really have, light or dark), "Match wallpaper", and any colour.
  const swatches = h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': 'Accent color' });
  const custom = h('input', { type: 'color', class: 'swatch-custom', 'aria-label': 'Custom accent color', title: 'Any color' });
  const scheme = matchMedia('(prefers-color-scheme: dark)');
  const shade = (id) => { const [l, d] = TC.ACCENTS[id]; return scheme.matches ? TC.tokensFor(d, 'dark').accent : TC.tokensFor(l, 'light').accent; };
  const paintSwatches = () => { for (const btn of swatches.querySelectorAll('button[data-shade]')) { const c = shade(btn.dataset.value); btn.style.background = c; btn.style.color = c; } };
  const renderSwatches = () => {
    const current = st.prefs.accentColor;
    for (const btn of swatches.querySelectorAll('button')) btn.setAttribute('aria-checked', String(btn.dataset.value === current));
    custom.classList.toggle('on', /^#/.test(current));
    custom.value = /^#/.test(current) ? current : st.accent?.light || TC.accentOf(TC.DEFAULT_ACCENT).light;
  };
  for (const id of TC.ACCENT_IDS) {
    const label = TC.ACCENT_LABELS[id];
    swatches.append(h('button', { type: 'button', role: 'radio', class: 'swatch', 'data-value': id, 'data-shade': '1', title: label, 'aria-label': label,
      onclick: async () => { await save('accentColor', id); renderSwatches(); } }));
  }
  swatches.append(h('button', { type: 'button', role: 'radio', class: 'swatch swatch-wallpaper', id: 'accent-wallpaper', 'data-value': TC.MATCH_WALLPAPER, title: 'Match wallpaper: the accent comes from the new-tab background', 'aria-label': 'Match wallpaper',
    onclick: async () => { await save('accentColor', TC.MATCH_WALLPAPER); renderSwatches(); } }));
  custom.addEventListener('change', async () => { await save('accentColor', custom.value); renderSwatches(); });
  swatches.append(custom);
  scheme.addEventListener('change', paintSwatches);
  card.append(row(tr('settings.row.accentColor', 'Accent color'), tr('settings.row.buttonsLinksAndFocus', 'Buttons, links and focus rings across Lumen. Each color is fitted to stay readable in light and dark; the last swatch takes it from the new-tab background.'), swatches));
  paintSwatches();
  renderSwatches();
}

// Tiles in even rows: one row while they fit (7 across), else halves; on a narrow page 3 or 4 across.
function evenRows(grid, n) {
  const narrow = n <= 4 ? n : 4;
  grid.style.setProperty('--cols', String(n <= 7 ? n : Math.ceil(n / 2)));
  grid.style.setProperty('--cols-narrow', String(narrow));
  // On a narrow page the last tile stretches over the free cells of its row (7 tiles: 4 + 2 + 1 wide).
  const shown = [...grid.querySelectorAll('button:not([hidden])')];
  for (const b of grid.querySelectorAll('button')) b.classList.remove('last-tile');
  shown.at(-1)?.classList.add('last-tile');
  grid.style.setProperty('--last-span', String(n % narrow === 0 ? 1 : narrow - (n % narrow) + 1));
}
// [look] A row of choices for one setting (radio buttons, arrow keys move between them), saved at once.
// `content(value, label)` draws a choice; `after` runs once one is saved.
function choices(key, label, cls, options, content, after) {
  const group = h('div', { class: cls, role: 'radiogroup', 'aria-label': label, id: `pref-${key}` });
  const buttons = options.map(([value, text]) => h('button', { type: 'button', role: 'radio', 'data-value': String(value), 'aria-label': text, title: text,
    onclick: async () => { paint(String(value)); await save(key, value); after?.(value); } }, content(value, text)));
  const paint = (v) => { for (const b of buttons) { const on = b.dataset.value === v; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; } };
  group.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const i = buttons.findIndex((b) => b.getAttribute('aria-checked') === 'true');
    const next = buttons[(i + step + buttons.length) % buttons.length];
    next.click();
    next.focus();
  });
  group.append(...buttons);
  evenRows(group, buttons.length);
  paint(String(st.prefs[key]));
  group.repaint = () => paint(String(st.prefs[key]));
  return group;
}
// [look] The clock's styles and the greeting's fonts (features/clock-styles.js lists them; newtab.html draws them),
// each previewed in its own face; settings.css has the same font stacks.
function buildClockStyle() {
  const styles = (st.clockStyles || []).map((s) => [s.id, s.label]);
  const fonts = (st.greetingFonts || []).map((f) => [f.id, f.label]);
  const greetingFace = (v) => (v === 'match' ? (st.prefs.newTabClockStyle === 'bold' ? 'classic' : st.prefs.newTabClockStyle) : v);
  let greetingTiles = null;
  const clockTiles = choices('newTabClockStyle', 'Clock style', 'clock-tiles', styles, (v, text) => [
    h('span', { class: `ct-face cs-${v}`, 'aria-hidden': 'true' }, v === 'bold' ? [h('span', { text: '09' }), h('span', { text: '41' })] : '9:41'),
    h('span', { class: 'ct-label', text }),
  ], () => { // "Match clock" follows the new face
    const match = greetingTiles?.querySelector('[data-value="match"] .ct-face');
    if (match) match.className = `ct-face gf-${greetingFace('match')}`;
  });
  greetingTiles = fonts.length ? choices('newTabGreetingFont', 'Greeting font', 'clock-tiles greeting-tiles', fonts, (v, text) => [
    h('span', { class: `ct-face gf-${greetingFace(v)}`, 'aria-hidden': 'true', text: 'Hello' }),
    h('span', { class: 'ct-label', text }),
  ]) : null;
  const seg = (key, label, options) => choices(key, label, 'segctl', options, (v, text) => text);
  return { clock: [
    stackRow(tr('settings.row.clockStyle', 'Clock style'), tr('settings.row.theClockSTypeface', 'The clock’s typeface and layout. Classic is the original look.'), clockTiles),
    row(tr('settings.row.hours', 'Hours'), tr('settings.row.automaticFollowsYourSystem', 'Automatic follows your system language.'), seg('newTabClockHours', 'Hours', [['auto', 'Automatic'], ['12', '12-hour'], ['24', '24-hour']])),
    toggle('newTabClockSeconds', tr('settings.row.showSeconds', 'Show seconds'), null),
    toggle('newTabClockDate', tr('settings.row.showTheDate', 'Show the date'), tr('settings.row.theDateWithThe', 'The date with the clock. In Thin it sits above the time.')),
    row(tr('settings.row.behindTheClock', 'Behind the clock'), tr('settings.row.aCardBehindThe', 'A card behind the clock and date. Glass blurs the background behind it.'), seg('newTabClockCard', 'Behind the clock', [['none', 'None'], ['soft', 'Soft'], ['glass', 'Glass']])),
    toggle('newTabClockShadow', tr('settings.row.strongerTextShadow', 'Stronger text shadow'), tr('settings.row.makesTheClockAnd', 'Makes the clock and greeting easier to read over a background or picture.')),
  ], greeting: greetingTiles ? [stackRow(tr('settings.row.greetingFont', 'Greeting font'), tr('settings.row.theTypefaceOfGood', 'The typeface of “Good evening”. Match clock uses the clock’s.'), greetingTiles)] : [] };
}

// Home: the new-tab page's background, clock, greeting and sections, and its widgets (a sub-page).
async function buildHome(card) {

  // The new-tab page: background, clock, greeting, sections.
  // The picker: a live preview that follows the pointer or the keyboard over the tiles, the backgrounds in groups (Gradients, Solids, Your picture)
  // and the animated effects. A tile's art is the same CSS the new-tab page uses (features/backgrounds.js; the older ones are classes in settings.css).
  const sections = h('div', { class: 'bg-sections', role: 'radiogroup', 'aria-label': 'New tab background', id: 'pref-newTabBackground' });
  // The preview shows the whole new-tab page as chosen (renderer/settings-preview.js); pointing at a tile swaps only that background or effect.
  const preview = window.NewTabPreview.create({ state: () => st, picture: () => S.wallpaperPreview() });
  const showPreview = (item, effect) => preview.hover(effect ? { effect: item.id } : { background: item.id });
  const shuffled = () => st.prefs.newTabShuffle === true;
  const currentId = () => (shuffled() ? BG.dailyPick() : st.prefs.newTabBackground);
  const picture = h('div', { class: 'controls' });
  const tileOf = (item) => {
    const btn = h('button', { type: 'button', role: 'radio', class: `bg-tile bg-${item.id}${item.tone === 'light' ? ' tone-light' : item.tone === 'auto' ? ' tone-auto' : ''}`, 'data-value': item.id, 'aria-label': item.label, title: item.label,
      onclick: async () => { if (shuffled()) await save('newTabShuffle', false); await save('newTabBackground', item.id); renderTiles(); } }, h('span', { text: item.label }));
    if (item.art) btn.style.background = item.art;
    if (item.tone === 'auto') btn.style.setProperty('--art-dark', item.dark); // a Studio tile shows its light and its dark version, split corner to corner
    const show = () => showPreview(item);
    const back = () => preview.hover(null);
    btn.addEventListener('pointerenter', show); btn.addEventListener('focus', show);
    btn.addEventListener('pointerleave', back); btn.addEventListener('blur', back);
    return btn;
  };
  const gridOf = (items) => h('div', { class: 'bg-tiles dense' }, items.map(tileOf));
  const sectionOf = (title, id, grid) => h('div', { class: 'bg-section', 'data-group': id }, h('h4', { class: 'bg-group', text: title }), grid);
  for (const g of BG.GROUPS.filter((x) => x.id !== 'image')) sections.append(sectionOf(g.label, g.id, gridOf(BG.BACKGROUNDS.filter((x) => x.group === g.id))));
  const imageSection = sectionOf('Your picture', 'image', h('div', { class: 'bg-tiles dense' }, tileOf(BG.IMAGE)));
  sections.append(imageSection);
  const allTiles = () => [...sections.querySelectorAll('.bg-tile:not([hidden])')];
  sections.addEventListener('keydown', (e) => { // arrow keys move through every tile
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step || !e.target.matches?.('.bg-tile')) return;
    e.preventDefault();
    const list = allTiles(); const at = list.indexOf(e.target);
    const next = list[(at + step + list.length) % list.length];
    next.focus();
  });
  const shuffleNote = h('p', { class: 'bg-note', id: 'bg-shuffle-note', hidden: true });
  const renderTiles = () => {
    const current = currentId();
    for (const t of sections.querySelectorAll('.bg-tile')) { const on = t.dataset.value === current; t.setAttribute('aria-checked', String(on)); t.tabIndex = on || (!sections.querySelector('.bg-tile[aria-checked="true"]') && t.dataset.value === 'plain') ? 0 : -1; }
    const has = Boolean(st.prefs.newTabImage);
    picture.replaceChildren(...[
      h('button', { id: 'pick-wallpaper', text: has ? 'Change picture…' : 'Use a picture…', onclick: async () => { try { st = await S.pickWallpaper(); } catch (err) { alertLine(picture, err.message); } renderTiles(); } }),
      has ? h('button', { text: 'Remove picture', onclick: async () => { st = await S.removeWallpaper(); renderTiles(); } }) : null,
    ].filter(Boolean));
    imageSection.hidden = !has;
    sections.classList.toggle('shuffled', shuffled());
    shuffleNote.hidden = !shuffled();
    shuffleNote.textContent = shuffled() ? `Today: ${BG.byId(BG.dailyPick())?.label}. Pick a background to stop shuffling.` : '';
    preview.refresh();
    for (const t of fxTiles.querySelectorAll('button')) { const on = t.dataset.value === st.prefs.newTabEffect; t.setAttribute('aria-checked', String(on)); t.tabIndex = on ? 0 : -1; }
  };
  // The animated effects, one still picture each.
  const fxTiles = h('div', { class: 'bg-tiles dense', role: 'radiogroup', 'aria-label': 'Animated effect', id: 'pref-newTabEffect' });
  const effectOptions = buildEffectOptions();
  for (const fx of BG.EFFECTS) {
    const btn = h('button', { type: 'button', role: 'radio', class: `bg-tile fx-tile fx-${fx.id}`, 'data-value': fx.id, 'aria-label': fx.label, title: fx.label,
      onclick: async () => { await save('newTabEffect', fx.id); effectOptions.hidden = fx.id === 'none'; renderTiles(); } }, h('span', { text: fx.label }));
    if (fx.art) btn.style.background = fx.art;
    btn.addEventListener('pointerenter', () => showPreview(fx, true)); btn.addEventListener('focus', () => showPreview(fx, true));
    const back = () => preview.hover(null);
    btn.addEventListener('pointerleave', back); btn.addEventListener('blur', back);
    fxTiles.append(btn);
  }
  fxTiles.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const list = [...fxTiles.querySelectorAll('button')]; const at = list.indexOf(document.activeElement);
    list[(at + step + list.length) % list.length].click(); list[(at + step + list.length) % list.length].focus();
  });
  slots.get('home-background').append(
    toggle('newTabShuffle', tr('settings.row.shuffleDaily', 'Shuffle daily'), tr('settings.row.aNewGradientEvery', 'A new gradient every day: the same one all day, never the same twice in a row.'), () => renderTiles()),
    stackRow(tr('settings.row.newTabBackground', 'New tab background'), tr('settings.row.behindTheNewTab', 'Behind the new-tab page. Gradients and solids are drawn by Lumen (nothing is downloaded). A picture is resized and kept in your Lumen profile; it never leaves this computer.'), preview.el, shuffleNote, sections, picture),
  );
  slots.get('home-page').append(select('newTabWidgetGlass', tr('settings.row.widgetCards', 'Widget cards'), tr('settings.row.howSeeThroughThe', 'How see-through the widget cards are. Clear is as transparent as possible while text stays readable; it looks best on a gradient or your own picture.'),
    [['solid', 'Solid'], ['frosted', 'Frosted glass'], ['clear', 'Clear']]));
  slots.get('home-effect').append(stackRow(tr('settings.row.animatedEffect', 'Animated effect'), tr('settings.row.lightOnPurposeFew', 'Light on purpose: few shapes, at most 30 frames a second, paused while the tab is hidden, a single still frame with Reduce motion or Performance mode. It never covers the search box or the cards.'), fxTiles), effectOptions);
  effectOptions.hidden = st.prefs.newTabEffect === 'none';
  const name = h('input', { type: 'text', id: 'pref-newTabName', class: 'grow', placeholder: 'Your name', maxlength: '40', 'aria-label': 'Name for the greeting' });
  name.value = st.prefs.newTabName || '';
  name.addEventListener('change', () => save('newTabName', name.value));
  const clockStyle = buildClockStyle();
  // Clock and greeting: its own page. The header switch comes first; everything under it is greyed out while it is off.
  const page = slots.get('home-page');
  const clockPage = slots.get('home-links').subpage('clock-greeting', 'Clock and greeting', 'The clock, the date and the “Good evening” line at the top of the new-tab page.', 'clock time date seconds hours 12-hour 24-hour greeting name font header');
  const dependents = [];
  const syncHeader = (on) => { for (const r of dependents) { r.classList.toggle('off', !on); for (const el of r.querySelectorAll('input, select, button')) el.disabled = !on; } };
  const dep = (...rows) => { dependents.push(...rows); return rows; };
  clockPage.group('Header').append(
    toggle('newTabHeader', tr('settings.row.showTheHeader', 'Show the header'), tr('settings.row.theClockDateAnd', 'The clock, date and greeting at the top of the page. Turn off to hide all of it.'), syncHeader),
    ...dep(toggle('newTabClock', tr('settings.row.showTheClock', 'Show the clock'), tr('settings.row.offKeepsTheDate', 'Off keeps the date and the greeting.'))),
  );
  clockPage.group('Clock').append(...dep(
    select('newTabClockSize', tr('settings.row.clockSize', 'Clock size'), tr('settings.row.itGrowsIntoThe', 'It grows into the space above the search box; where cards leave no room it is drawn a step smaller. In Edit layout you can also drag its corner.'), [['s', 'Small'], ['m', 'Medium'], ['l', 'Large'], ['xl', 'Extra large']]),
    ...clockStyle.clock, // [look]
  ));
  clockPage.group('Greeting').append(...dep(
    row(tr('settings.row.name', 'Name'), tr('settings.row.goodEveningOnThe', '“Good evening, …” on the new-tab page. Leave it empty for no name.'), name),
    ...clockStyle.greeting, // [look]
  ));
  syncHeader(Boolean(st.prefs.newTabHeader));
  page.append(
    select('newTabSearchWidth', tr('settings.row.searchBarWidth', 'Search bar width'), tr('settings.row.automaticFillsTheColumn', 'Automatic fills the column. A wider bar is only drawn as wide as the cards beside it allow. In Edit layout you can also drag its edges.'), [...new Set([480, 560, 640, 720, 800, 960, st.prefs.newTabSearchWidth])].sort((x, y) => (x === 640 ? -1 : y === 640 ? 1 : x - y)).map((w) => [w, w === 640 ? 'Automatic' : `${w} px`]), { number: true }),
    toggle('newTabFavorites', tr('settings.row.showFavorites', 'Show favorites'), tr('settings.row.yourBookmarksOnThe', 'Your bookmarks on the new-tab page.')),
    toggle('newTabFrequent', tr('settings.row.showFrequentlyVisitedSites', 'Show frequently visited sites'), null),
    toggle('newTabPrivacy', tr('settings.row.showAdsAndTrackers', 'Show ads and trackers blocked'), null),
    toggle('newTabWidgetsPacked', tr('settings.row.keepWidgetsPacked', 'Keep widgets packed'), tr('settings.row.onCardsSlideUp', 'On: cards slide up into gaps as you move and resize them. Off (default): a card stays where you put it.')),
  );
  renderTiles();
}

// ---------- [widgets] cards on the new-tab page (features/widgets.js) ----------
// Lumen fetches their data itself; the page gets display data only, and tokens stay encrypted in
// the browser (they are sent in, never read back). Places, Todoist filters and colours are chosen here
// (and from a card's gear in edit mode on the new-tab page, which opens this editor).
const WIDGET_ICONS = {
  weather: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="6" cy="6" r="2.6"/><path d="M6 1.2v1M1.2 6h1M2.6 2.6l.7.7M9.4 2.6l-.7.7"/><path d="M6.5 14h5.3a2.6 2.6 0 0 0 .3-5.2 3.5 3.5 0 0 0-6.6 1A2.2 2.2 0 0 0 6.5 14z"/></svg>',
  worldclock: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M8 4.2V8l2.6 1.6M2 8h12M8 2c-2 1.8-2 10.2 0 12M8 2c2 1.8 2 10.2 0 12"/></svg>',
  calendar: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="3" width="12" height="11" rx="2.2"/><path d="M2 6.5h12M5.5 1.6v2.6M10.5 1.6v2.6"/></svg>',
  todoist: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="m5.4 8.1 1.8 1.8 3.5-3.7"/></svg>',
  spotify: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M4.9 6.2c2.2-.7 4.7-.5 6.6.6M5.3 8.3c1.8-.5 3.7-.3 5.2.5M5.7 10.3c1.4-.4 2.7-.2 3.9.4"/></svg>',
  applemusic: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 11.5V3.8l6-1.3v7.7"/><circle cx="4.5" cy="11.6" r="1.7"/><circle cx="10.5" cy="10.3" r="1.7"/></svg>',
  gmail: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.8" y="3.2" width="12.4" height="9.6" rx="2"/><path d="m2.4 4.4 5.6 4.2 5.6-4.2"/></svg>',
  slack: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.2 2 5 14M11 2l-1.2 12M2.6 5.6h11.2M2.2 10.4h11.2"/></svg>',
  github: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="4.5" cy="3.5" r="1.7"/><circle cx="4.5" cy="12.5" r="1.7"/><circle cx="11.5" cy="6" r="1.7"/><path d="M4.5 5.2v5.6M11.5 7.7c0 2.4-3.2 2-6 3.4"/></svg>',
  feed: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3.5a9.5 9.5 0 0 1 9.5 9.5M3 7.5a5.5 5.5 0 0 1 5.5 5.5"/><circle cx="3.8" cy="12.2" r="1"/></svg>',
  muse: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.8l1.4 3.7 3.8 1.5-3.8 1.5L8 12.2 6.6 8.5 2.8 7l3.8-1.5z"/><path d="M12.5 11.5l.5 1.3 1.3.5-1.3.5-.5 1.3-.5-1.3-1.3-.5 1.3-.5z"/></svg>',
  stocks: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 12.5 6 8l2.6 2.6L14 4.5M10.5 4.5H14V8"/></svg>',
  crypto: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M6.4 5v6M6.4 5h2.3a1.5 1.5 0 0 1 0 3H6.4m0 0h2.6a1.5 1.5 0 0 1 0 3H6.4M7.6 4v1M7.6 11v1"/></svg>',
  notes: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 2.5h7.5L13 5v8.5H3z"/><path d="M5.5 7h5M5.5 9.5h5M5.5 12h3"/></svg>',
  countdown: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 1.8h6M5 14.2h6M5.5 1.8c0 3.4 5 3.8 5 6.2s-5 2.8-5 6.2M10.5 1.8c0 3.4-5 3.8-5 6.2s5 2.8 5 6.2"/></svg>',
  timer: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="9" r="5.2"/><path d="M8 9V6.2M6.5 1.8h3M12.2 4.4l1-1"/></svg>',
  files: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 4.5a1.2 1.2 0 0 1 1.2-1.2h3L7.6 5h5.2A1.2 1.2 0 0 1 14 6.2v6.1a1.2 1.2 0 0 1-1.2 1.2H3.2A1.2 1.2 0 0 1 2 12.3z"/></svg>',
  routines: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8.5" r="5.2"/><path d="M8 5.6v3.2l2 1.2M6 1.8h4"/></svg>',
  aistatus: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="4" cy="4.5" r="1.3"/><circle cx="4" cy="11.5" r="1.3"/><path d="M7.5 4.5h6M7.5 11.5h6"/></svg>',
  custom: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 3.5 2 8l3.5 4.5M10.5 3.5 14 8l-3.5 4.5"/></svg>',
  tradingview: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 3v10M4 5.5h-1.2M4 10h1.2M8 2v12M8 4.5H6.8M8 11h1.2M12 4v8M12 6h-1.2M12 9.5h1.2"/></svg>',
  embed: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.8" y="2.5" width="12.4" height="11" rx="2.2"/><path d="M1.8 5.8h12.4M4 4.2h.01M5.6 4.2h.01"/></svg>',
};
const WIDGET_HEIGHTS = [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large'], ['tall', 'Tall']];
const WIDGET_SPANS = [['2', 'A third'], ['3', 'Half'], ['4', 'Two thirds'], ['6', 'Full width']];
const WIDGET_COLORS = [['calendar', 'Default'], ['match', 'Match screen'], ['accent', 'Accent only'], ['mono', 'Monochrome']];
const TODO_SOURCES = [['todayOverdue', 'Today and overdue'], ['today', 'Today'], ['upcoming', 'Upcoming'], ['inbox', 'Inbox'], ['project', 'A project'], ['label', 'A label'], ['all', 'All tasks'], ['custom', 'A Todoist filter']];
const TODO_FIELDS = [['due', 'Due date and time'], ['project', 'Project name and color'], ['labels', 'Labels'], ['priority', 'Priority color'], ['description', 'Description'], ['subtasks', 'Subtask count'], ['recurring', 'Repeat icon']];
function widgetIcon(type) {
  const span = h('span', { class: `widget-icon wi-${type}` });
  span.innerHTML = WIDGET_ICONS[type] || ''; // constant markup
  return span;
}
async function buildWidgets(card) {
  let ws = await S.widgets.state();
  const WS = window.WidgetSummary;
  // Widgets only say how a service shows; the account is a connector (Apps and connections). A card of a service is offered once that service is connected.
  let conns = (await S.ai.connectors.list().catch(() => ({ connectors: [] }))).connectors;
  const serviceFor = (type) => {
    const id = APP_OF_TYPE[type];
    if (!id) return null;
    const c = conns.find((x) => x.id === id);
    const only = APP_CARD_ONLY.find((x) => x.id === id);
    const on = c ? c.status === 'connected' : id === 'slack' ? Boolean(ws.slack?.connected && !ws.slack?.reconnect) : id === 'muse' ? Boolean(ws.secrets?.muse) : true; // (Spotify and Apple Music play in Lumen without an account; logging in is optional)
    return { id, name: (c?.name || only?.name || id).replace(/\s*\(.*\)$/, ''), on, status: c?.status || '' }; // ("Calendar (secret address)" is the Calendar a widget uses)
  };
  const list = h('div', { class: 'card widget-list', id: 'widget-list' });
  const formHost = h('div', { class: 'widget-form-host' });
  const catalog = h('div', { class: 'card widget-catalog', id: 'widget-catalog' });
  const listNote = h('span', { class: 'note', role: 'status', id: 'widget-list-note' });
  const clean = (err) => String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  let formReturn = null; // the page an editor was opened from (a service's page): Back and Save go there
  // The widgets on the page: icon, name, what it shows, and a chevron to its editor (display only). One whose service was disconnected is greyed and says Reconnect.
  const renderList = () => {
    const open = Boolean(formHost.firstChild);
    home.hidden = open;
    const mine = ws.widgets;
    renderCatalog();
    if (!mine.length) { list.replaceChildren(h('div', { class: 'row widget-empty' }, h('div', { class: 'text' }, h('span', { class: 'label', text: 'No widgets yet' }), h('span', { class: 'desc', text: 'Add one below. Widgets appear as cards on the new tab page.' })))); return; }
    list.replaceChildren(...mine.map((w, i) => {
      const acct = WS.accountStatus(w, ws);
      const svc = serviceFor(w.type);
      const off = svc && !svc.on;
      const move = (dir) => (e) => { e.stopPropagation(); S.widgets.move(w.id, dir).then((next) => { ws = next; renderList(); }); };
      const summary = off ? `${svc.name} isn’t connected. Reconnect` : WS.widgetSummary(w, ws);
      const item = h('div', { class: `row link widget-item${off ? ' off' : ''}`, 'data-id': w.id, 'data-type': w.type, tabindex: '0', role: 'link', 'aria-label': `${w.title}. ${summary}. ${off ? 'Open its connection' : 'Open its settings'}` },
        widgetIcon(w.type),
        h('div', { class: 'text widget-text' }, h('span', { class: 'label widget-title', text: w.title }), h('span', { class: `desc${(acct && !acct.connected) || off ? ' needs' : ''}`, text: summary })),
        h('div', { class: 'widget-actions' },
          h('button', { class: 'plain icon', text: '↑', 'aria-label': `Move ${w.title} up`, title: 'Move up', disabled: i === 0, onclick: move(-1) }),
          h('button', { class: 'plain icon', text: '↓', 'aria-label': `Move ${w.title} down`, title: 'Move down', disabled: i === mine.length - 1, onclick: move(1) }),
          h('span', { class: 'chev', 'aria-hidden': 'true' })));
      const go = () => { if (off) openHash(`#app-${svc.id}`); else openForm(w); };
      item.addEventListener('click', go);
      item.addEventListener('keydown', (e) => { if (e.target === item && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); go(); } });
      return item;
    }));
  };
  // What can be added: a row per kind. One that needs an account is offered when its service is connected; else it says Connect it first and goes to that service.
  function renderCatalog() {
    const full = ws.widgets.length >= ws.max;
    catalog.replaceChildren(...[...ws.types].sort((a, b) => WS.ORDER.indexOf(a.type) - WS.ORDER.indexOf(b.type)).map((t) => {
      const svc = serviceFor(t.type);
      const need = svc && !svc.on;
      const control = need
        ? h('button', { type: 'button', class: 'plain connect-first', id: `widget-connect-${t.type}`, text: `Connect ${svc.name} first`, onclick: () => { location.hash = `#app-${svc.id}`; } }, h('span', { class: 'chev', 'aria-hidden': 'true' }))
        : h('button', { type: 'button', class: 'primary', id: `widget-add-${t.type}`, text: 'Add', 'aria-label': `Add ${WS.kindName(t.type)}`, disabled: full, title: full ? `The page holds up to ${ws.max} widgets. Remove one to add another.` : '', onclick: () => openForm(null, t.type) });
      const r = h('div', { class: 'row widget-kind', 'data-type': t.type },
        widgetIcon(t.type),
        h('div', { class: 'text' }, h('div', { class: 'head' }, h('span', { class: 'label', text: WS.kindName(t.type) })), h('span', { class: 'desc', text: svc && svc.on && svc.status === 'connected' ? `${WS.kindHint(t.type)} · ${svc.name} is connected` : WS.kindHint(t.type) })),
        h('div', { class: 'controls' }, control));
      r.dataset.search = `${WS.kindName(t.type)} ${WS.kindHint(t.type)} widget add`.toLowerCase();
      return r;
    }));
  }
  const closeForm = () => {
    formGuard = null; formHost.replaceChildren(); renderList();
    const back = formReturn; formReturn = null;
    if (back) { location.hash = back; return; }
    window.scrollTo?.({ top: 0 });
  };
  // The open form's "are there unsaved changes?" (null when no form is open): closing the Settings tab asks first.
  let formGuard = null;
  window.addEventListener('beforeunload', (e) => { if (formGuard?.()) { e.preventDefault(); e.returnValue = ''; } });
  const sel = (id, label, options, value) => {
    const s = h('select', { id, 'aria-label': label }, options.map(([v, t]) => h('option', { value: String(v), text: t })));
    s.value = String(value);
    return s;
  };
  // A segmented control for two to four choices. Reads and writes .value like a select, and fires "change".
  const segment = (id, label, options, value) => {
    const el = h('div', { class: 'segctl', id, role: 'radiogroup', 'aria-label': label });
    let cur = String(value);
    const buttons = options.map(([v, t]) => h('button', { type: 'button', role: 'radio', 'data-value': String(v), text: t, onclick: () => { paint(String(v)); el.dispatchEvent(new Event('change', { bubbles: true })); } }));
    const paint = (v) => { cur = v; for (const b of buttons) { const on = b.dataset.value === v; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; } };
    Object.defineProperty(el, 'value', { get: () => cur, set: (v) => { paint(String(v)); } });
    el.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const next = buttons[(buttons.findIndex((b) => b.dataset.value === cur) + step + buttons.length) % buttons.length];
      next.click();
      next.focus();
    });
    paint(cur);
    el.append(...buttons);
    return el;
  };
  // An on/off row (a switch). .querySelector('input').checked is its value.
  const tog = (id, label, checked, desc) => {
    const input = h('input', { type: 'checkbox', class: 'switch', id, role: 'switch', 'aria-label': label, checked: Boolean(checked) });
    const r = row(label, desc, input);
    r.querySelector('.label').addEventListener('click', () => input.click());
    return r;
  };
  const chk = (id, label, checked) => h('label', { class: 'check' }, h('input', { type: 'checkbox', id, checked: Boolean(checked) }), label);

  // Add or edit: a type, its fields, and Check before Save.
  function openForm(existing = null, initialType = null, opts = {}) {
    let type = existing?.type || initialType || 'weather';
    const note = h('span', { class: 'note', role: 'status', id: 'widget-note' });
    const fields = h('div', { class: 'widget-fields' });
    const title = h('input', { type: 'text', id: 'widget-title', placeholder: 'Automatic', maxlength: '60', 'aria-label': 'Card title' });
    title.value = existing?.customTitle || '';
    const inputs = {};
    // Grouped sections of rows, like the rest of Settings: setting = label (and a muted line) with its control on the right;
    // block = label with the content below it; section = a titled inset list; advanced = the same, collapsed.
    const setting = (label, control, hint, ...more) => row(label, hint, control, ...more);
    const block = (label, hint, ...content) => stackRow(label, hint, ...content);
    const section = (title, rows, foot) => h('div', { class: `group wf-section${/^account$/i.test(title || '') ? ' wf-account' : ''}` }, title ? h('h2', { class: 'group-title', text: title }) : null, h('div', { class: 'card' }, rows.filter(Boolean)), foot ? h('p', { class: 'wf-foot', text: foot }) : null);
    const advanced = (rows, foot, open = false) => h('details', { class: 'group wf-advanced', ...(open ? { open: '' } : {}) }, h('summary', { text: 'Advanced' }), h('div', { class: 'card' }, rows.filter(Boolean)), foot ? h('p', { class: 'wf-foot', text: foot }) : null);
    // "Where do I get this?" under a row's muted line; opens one fixed page by name.
    const helpLink = (r, key, text) => { r.querySelector('.text').append(h('button', { type: 'button', class: 'linkish', text, onclick: () => S.widgets.help(key) })); return r; };
    let places = (existing?.type === 'weather' && existing.wx?.places ? existing.wx.places : []).map((p) => ({ ...p }));
    const CAL_COLORS = ['#4f8ef7', '#e5604d', '#35a974', '#e0a030', '#9b6bd6', '#25a9b8', '#d6609a', '#7d8896']; // features/calendar-sources.js PALETTE
    const MAX_CALS = 8;
    // The calendars of a Calendar card: { name, url, color ('' = the calendar's own), enabled }. An older card has only its url.
    let calRows = (existing?.type === 'calendar' ? (Array.isArray(existing.cals) && existing.cals.length ? existing.cals : [{ name: existing.name || '', url: existing.url || '' }]) : [{}])
      .map((c) => ({ name: c.name || '', url: c.url || '', color: c.color || '', enabled: c.enabled !== false }));
    let projects = [];
    let clockPlaces = (existing?.type === 'worldclock' && existing.wc?.places ? existing.wc.places : []).map((p) => ({ ...p }));
    const colors = sel('widget-colors', 'Card colors', WIDGET_COLORS, existing?.colors || 'calendar');

    // ---- weather: places, units, sections ----
    function weatherFields(same) {
      const wx = same?.wx || {};
      const placesBox = h('div', { class: 'wx-edit-places', id: 'widget-places' });
      const results = h('div', { class: 'wx-edit-results', id: 'widget-results' });
      const drawPlaces = () => {
        placesBox.replaceChildren(...places.map((p, i) => h('div', { class: 'item wx-edit-place' },
          h('span', { class: 'grow', text: p.here ? `My location${p.name && p.name !== 'My location' ? ` (${p.name})` : ''}` : p.name }),
          h('input', { type: 'text', class: 'wx-nick', maxlength: '30', placeholder: 'Nickname (optional)', 'aria-label': `Nickname for ${p.name}`, value: p.nick || '', onchange: (e) => { places[i] = { ...places[i], nick: e.target.value.trim() || undefined }; } }),
          h('button', { class: 'plain icon', text: '↑', 'aria-label': `Move ${p.name} up`, disabled: i === 0, onclick: () => { [places[i - 1], places[i]] = [places[i], places[i - 1]]; drawPlaces(); } }),
          h('button', { class: 'plain icon', text: '↓', 'aria-label': `Move ${p.name} down`, disabled: i === places.length - 1, onclick: () => { [places[i + 1], places[i]] = [places[i], places[i + 1]]; drawPlaces(); } }),
          h('button', { class: 'danger', text: 'Remove', 'aria-label': `Remove ${p.name}`, onclick: () => { places.splice(i, 1); drawPlaces(); } }))));
        if (!places.length) placesBox.append(h('p', { class: 'note', text: 'No places yet. Search for a city below, or use your location.' }));
        const saved = (ws.savedPlaces || []).filter((s) => !places.some((p) => !p.here && Math.abs(p.lat - s.lat) < 0.01 && Math.abs(p.lon - s.lon) < 0.01));
        results.replaceChildren(...saved.map((s) => h('button', { class: 'plain', text: `+ ${s.nick || s.name}`, title: 'A place you used before', onclick: () => { if (places.length < 6) { places.push({ ...s }); drawPlaces(); } } })));
      };
      inputs.city = h('input', { type: 'text', id: 'widget-city', placeholder: 'City or ZIP code', maxlength: '80', 'aria-label': 'Search for a place' });
      inputs.city.value = places.length ? '' : same?.place || '';
      const found = h('div', { class: 'wx-edit-found', id: 'widget-found' });
      const search = async () => {
        const q = inputs.city.value.trim();
        if (q.length < 2) return;
        found.replaceChildren(h('span', { class: 'note', text: 'Searching…' }));
        try {
          const out = await S.widgets.search(q);
          found.replaceChildren(...(out.length ? out.map((r) => h('button', { class: 'plain', text: `+ ${r.name}`, onclick: () => { if (places.length < 6 && !places.some((p) => !p.here && Math.abs(p.lat - r.lat) < 0.01 && Math.abs(p.lon - r.lon) < 0.01)) places.push({ name: r.name, lat: r.lat, lon: r.lon }); found.replaceChildren(); inputs.city.value = ''; drawPlaces(); } })) : [h('span', { class: 'note', text: `No place called “${q}” was found.` })]));
        } catch (err) { found.replaceChildren(h('span', { class: 'note error', text: String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') })); }
      };
      inputs.city.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !isImeEnter(e)) { e.preventDefault(); search(); } });
      const here = h('button', { id: 'widget-here', text: 'Use my location', onclick: () => { if (places.length < 6 && !places.some((p) => p.here)) places.push({ here: true, name: 'My location' }); drawPlaces(); } });
      const consentNote = h('span', { class: 'note', id: 'widget-location-note' });
      const drawConsent = () => {
        const loc = ws.location || { consent: 'unset', service: 'an IP service', here: '' };
        consentNote.textContent = loc.consent === 'granted' ? `My location is on: Lumen asks ${loc.service} which city your network is in${loc.here ? ` (last answer: ${loc.here})` : ''}.`
          : loc.consent === 'denied' ? 'My location is off.' : `Lumen asks ${loc.service} which city your network is in. ${loc.service} sees your IP address; nothing else is sent. Nothing is asked until you allow it.`;
        consent.replaceChildren(
          loc.consent === 'granted' ? null : h('button', { id: 'widget-location-allow', text: 'Allow', onclick: async () => { ws = await S.widgets.location('allow'); drawConsent(); } }),
          loc.consent === 'denied' ? null : h('button', { id: 'widget-location-deny', text: loc.consent === 'granted' ? 'Turn off' : 'Not now', onclick: async () => { ws = await S.widgets.location('deny'); drawConsent(); } }),
        );
      };
      const consent = h('span', { class: 'widget-consent' });
      drawConsent();
      inputs.units = segment('widget-units', 'Temperature', [['f', '°F'], ['c', '°C']], same?.units || wx.units || (/^en-US$/i.test(navigator.language) ? 'f' : 'c'));
      inputs.wind = segment('widget-wind', 'Wind speed', [['auto', 'Auto'], ['mph', 'mph'], ['kmh', 'km/h'], ['ms', 'm/s']], wx.wind || 'auto');
      inputs.clock = segment('widget-clock', 'Time format', [['auto', 'System'], ['12', '12-hour'], ['24', '24-hour']], wx.clock || 'auto');
      inputs.days = segment('widget-days', 'Days in the forecast', [[7, '7 days'], [10, '10 days']], wx.days || 7);
      inputs.hours = segment('widget-hours', 'Hours in the hourly strip', [[12, '12 hours'], [24, '24 hours']], wx.hours || 12);
      inputs.view = segment('widget-view', 'When there are several places', [['auto', 'Automatic'], ['cycle', 'One at a time'], ['list', 'List']], wx.view || 'auto');
      const show = wx.show || {};
      inputs.show = {
        now: tog('widget-show-now', 'Current conditions', show.now !== false),
        hourly: tog('widget-show-hourly', 'Hourly forecast', show.hourly !== false),
        daily: tog('widget-show-daily', 'Daily forecast', show.daily !== false),
        details: tog('widget-show-details', 'Details', show.details !== false, 'Wind, humidity, UV index, sunrise and sunset.'),
      };
      drawPlaces();
      const addBar = h('div', { class: 'widget-inline' }, inputs.city, h('button', { id: 'widget-search', text: 'Search', onclick: search }), here);
      const locRow = setting('Use my location', consent);
      locRow.querySelector('.text').append(consentNote);
      fields.replaceChildren(
        section('Places', [
          h('div', { class: 'row stack' }, placesBox),
          block('Add a place', 'Up to 6. With more than one, the card can step through them or list them. Forecasts come from Open-Meteo (free, no account); only the place is sent.', addBar, found, results),
          locRow,
        ]),
        section('Show', Object.values(inputs.show), 'The card also shows more or less depending on its size.'),
        section('Units', [setting('Temperature', inputs.units), setting('Wind speed', inputs.wind), setting('Time format', inputs.clock)]),
        section('Forecast', [setting('Days shown', inputs.days), setting('Hours in the hourly strip', inputs.hours), setting('When there are several places', inputs.view, 'Automatic chooses by the card’s size.')]));
    }
    // ---- world clock: places, clock format, what each row shows ----
    function clockFields(same) {
      const wc = same?.wc || {};
      const placesBox = h('div', { class: 'wx-edit-places', id: 'widget-places' });
      const found = h('div', { class: 'wx-edit-found', id: 'widget-found' });
      const drawPlaces = () => {
        placesBox.replaceChildren(...clockPlaces.map((p, i) => h('div', { class: 'item wx-edit-place' },
          h('span', { class: 'grow', text: p.tz ? `${p.name} (${p.tz})` : p.name }),
          h('input', { type: 'text', class: 'wx-nick', maxlength: '30', placeholder: tr('widgets.worldclock.nickname', 'Nickname'), 'aria-label': tr('widgets.worldclock.nicknameFor', 'Nickname for {name}', { name: p.name }), value: p.nick || '', onchange: (e) => { clockPlaces[i] = { ...clockPlaces[i], nick: e.target.value.trim() || undefined }; } }),
          h('button', { class: 'plain icon', text: '↑', 'aria-label': `Move ${p.name} up`, disabled: i === 0, onclick: () => { [clockPlaces[i - 1], clockPlaces[i]] = [clockPlaces[i], clockPlaces[i - 1]]; drawPlaces(); } }),
          h('button', { class: 'plain icon', text: '↓', 'aria-label': `Move ${p.name} down`, disabled: i === clockPlaces.length - 1, onclick: () => { [clockPlaces[i + 1], clockPlaces[i]] = [clockPlaces[i], clockPlaces[i + 1]]; drawPlaces(); } }),
          h('button', { class: 'danger', text: 'Remove', 'aria-label': `Remove ${p.name}`, onclick: () => { clockPlaces.splice(i, 1); drawPlaces(); } }))));
        if (!clockPlaces.length) placesBox.append(h('p', { class: 'note', text: tr('widgets.worldclock.noPlaces', 'No places yet: search below.') }));
      };
      inputs.city = h('input', { type: 'text', id: 'widget-city', placeholder: tr('widgets.worldclock.search', 'City or ZIP code'), maxlength: '80', 'aria-label': tr('widgets.worldclock.searchLabel', 'Search for a place') });
      const search = async () => {
        const q = inputs.city.value.trim();
        if (q.length < 2) return;
        found.replaceChildren(h('span', { class: 'note', text: 'Searching…' }));
        try {
          const out = await S.widgets.search(q);
          found.replaceChildren(...(out.length ? out.map((r) => h('button', { class: 'plain', text: `+ ${r.name}`, onclick: () => { if (clockPlaces.length < 8 && !clockPlaces.some((p) => Math.abs(p.lat - r.lat) < 0.01 && Math.abs(p.lon - r.lon) < 0.01)) clockPlaces.push({ name: r.name, lat: r.lat, lon: r.lon, ...(r.tz ? { tz: r.tz } : {}) }); found.replaceChildren(); inputs.city.value = ''; drawPlaces(); } })) : [h('span', { class: 'note', text: `No place called “${q}” was found.` })]));
        } catch (err) { found.replaceChildren(h('span', { class: 'note error', text: String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') })); }
      };
      inputs.city.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !isImeEnter(e)) { e.preventDefault(); search(); } });
      inputs.clock = segment('widget-clock', 'Time format', [['auto', 'System'], ['12', '12-hour'], ['24', '24-hour']], wc.clock || 'auto');
      const show = wc.show || {};
      inputs.seconds = tog('widget-show-seconds', tr('widgets.worldclock.seconds', 'Seconds'), wc.seconds === true);
      inputs.show = {
        date: tog('widget-show-date', tr('widgets.worldclock.date', 'Date'), show.date !== false),
        offset: tog('widget-show-offset', tr('widgets.worldclock.offset', 'Hours ahead or behind you'), show.offset !== false),
        sun: tog('widget-show-sun', tr('widgets.worldclock.sun', 'Sunrise and sunset'), show.sun !== false),
      };
      drawPlaces();
      fields.replaceChildren(
        section(tr('widgets.worldclock.places', 'Places'), [
          h('div', { class: 'row stack' }, placesBox),
          block('Add a place', tr('widgets.worldclock.hint', 'Sunrise and sunset come from Open-Meteo (free, no account); only the place goes to it. The time itself is worked out on the page and needs no network.'),
            h('div', { class: 'widget-inline' }, inputs.city, h('button', { id: 'widget-search', text: 'Search', onclick: search })), found),
        ]),
        section(tr('widgets.worldclock.show', 'Show'), [setting('Time format', inputs.clock), inputs.seconds, ...Object.values(inputs.show)]));
    }
    // ---- todoist: what to show ----
    function todoFields(same) {
      const t = same?.todo || {};
      const f = t.fields || {};
      inputs.token = h('input', { type: 'password', id: 'widget-token', autocomplete: 'off', spellcheck: 'false', placeholder: ws.secrets.todoist ? 'Saved. Paste a new token to replace it' : 'Paste your API token', 'aria-label': 'Todoist API token' });
      inputs.source = sel('widget-source', 'Which tasks', TODO_SOURCES, t.source || 'todayOverdue');
      inputs.days = h('input', { type: 'number', id: 'widget-tdays', min: '1', max: '30', value: String(t.days || 7), 'aria-label': 'Days ahead' });
      inputs.project = sel('widget-project', 'Project', [[t.projectId || '', t.projectName || 'Load projects…']], t.projectId || '');
      inputs.label = h('input', { type: 'text', id: 'widget-label', maxlength: '60', placeholder: 'label', value: t.label || '', 'aria-label': 'Label name' });
      inputs.query = h('input', { type: 'text', id: 'widget-query', maxlength: '200', placeholder: 'e.g. (today | overdue) & p1', value: t.query || '', 'aria-label': 'Todoist filter' });
      const load = h('button', { id: 'widget-load-projects', text: 'Load projects', onclick: async () => {
        try {
          projects = await S.widgets.projects(inputs.token.value);
          inputs.project.replaceChildren(...projects.map((p) => h('option', { value: p.id, text: p.name })));
          inputs.project.value = t.projectId && projects.some((p) => p.id === t.projectId) ? t.projectId : projects[0]?.id || '';
          inputs.quickProject.replaceChildren(h('option', { value: '', text: 'Inbox (Todoist’s default)' }), ...projects.map((p) => h('option', { value: p.id, text: p.name })));
          inputs.quickProject.value = t.quickProjectId || '';
          flash(note, `${projects.length} projects loaded.`, 'ok');
        } catch (err) { flash(note, clean(err), 'err'); }
      } });
      const daysRow = setting('Days ahead', inputs.days);
      const projectRow = setting('Project', inputs.project, 'Needs your token: press Load projects to fill the list.', load);
      const labelRow = setting('Label', inputs.label, 'The label’s name, without the @.');
      const queryRow = setting('Filter', inputs.query, 'Todoist’s own filter language, like “today & p1”.');
      const syncSource = () => {
        const v = inputs.source.value;
        daysRow.hidden = v !== 'upcoming';
        projectRow.hidden = v !== 'project';
        labelRow.hidden = v !== 'label';
        queryRow.hidden = v !== 'custom';
      };
      inputs.source.addEventListener('change', syncSource);
      syncSource();
      inputs.group = sel('widget-group', 'Group by', [['none', 'No grouping'], ['project', 'Project'], ['due', 'Due date'], ['priority', 'Priority'], ['label', 'Label']], t.group || 'none');
      inputs.sort = sel('widget-sort', 'Sort by', [['due', 'Due date'], ['priority', 'Priority'], ['project', 'Project'], ['manual', 'Todoist’s own order'], ['created', 'Date added']], t.sort || 'due');
      inputs.density = segment('widget-density', 'Spacing', [['comfortable', 'Comfortable'], ['compact', 'Compact']], t.density || 'comfortable');
      inputs.max = sel('widget-max', 'Tasks shown', [[5, '5'], [10, '10'], [20, '20'], [50, '50'], [0, 'All (scrolls)']], t.max ?? 10);
      inputs.fields = Object.fromEntries(TODO_FIELDS.map(([k, label]) => [k, tog(`widget-field-${k}`, label, f[k] ?? ({ due: true, priority: true, recurring: true }[k] || false))]));
      inputs.showDone = tog('widget-showdone', 'Tasks completed today', t.showDone, 'Keep them on the card, crossed out.');
      inputs.overdueRed = tog('widget-overdue', 'Overdue in red', t.overdueRed !== false);
      inputs.showCount = tog('widget-showcount', 'Task count in the title', t.showCount);
      inputs.quick = segment('widget-quick', 'Add-task box', [['off', 'Button'], ['top', 'Top'], ['bottom', 'Bottom']], t.quick || 'top');
      inputs.quickProject = sel('widget-quickproject', 'New tasks go to', [['', 'Inbox (Todoist’s default)'], ...(t.quickProjectId ? [[t.quickProjectId, 'The chosen project']] : [])], t.quickProjectId || '');
      const tokenRow = helpLink(setting('API token', inputs.token, ws.secrets.todoist ? 'Connected: a token is saved. Paste a new one only to replace it.' : 'Not connected yet. Paste your personal API token.'), 'todoist', 'Where do I find it?');
      fields.replaceChildren(
        section('Account', [tokenRow], 'Stored encrypted by your system. It never reaches the new-tab page.'),
        section('Tasks', [setting('Show', inputs.source), daysRow, projectRow, labelRow, queryRow, setting('Tasks shown', inputs.max), setting('Sort by', inputs.sort), setting('Group by', inputs.group)]),
        section('Each task shows', Object.values(inputs.fields)),
        section('Also', [inputs.showDone, inputs.overdueRed, inputs.showCount, setting('Spacing', inputs.density)]),
        advanced([setting('Add-task box', inputs.quick, 'Add tasks from the card, typed like Todoist’s quick add: “Pay rent tomorrow 9am”. Top and Bottom keep the box open; Button shows a “+ Add task” row that opens it.'), setting('New tasks go to', inputs.quickProject, 'Press Load projects above to pick a project.')]));
    }
    // ---- spotify: the user's own Client ID, then Connect (OAuth PKCE in a tab; the token stays in the browser) ----
    function spotifyFields(same) {
      const sp = () => ws.spotify || {};
      inputs.clientId = h('input', { type: 'text', id: 'widget-clientid', autocomplete: 'off', spellcheck: 'false', maxlength: '64', placeholder: '32-character Client ID', value: same?.clientId || '', 'aria-label': 'Your own Spotify app’s Client ID' });
      inputs.art = tog('widget-spotify-art', 'Album art', same ? same.art !== false : true);
      // 'status' plays Spotify inside Lumen (a hidden page) and shows a now-playing card; 'web' shows Spotify's own site in the card; 'api' is the
      // now-playing card driven by Spotify's API with your own app (a widget saved before modes existed stays 'api').
      inputs.mode = segment('widget-spotify-mode', 'How Spotify is shown', [['status', 'Plays in Lumen'], ['web', 'Web player'], ['api', 'Now playing (API)']], same ? same.mode || 'api' : 'status');
      const modeRow = block('How to show Spotify', 'Plays in Lumen: Spotify plays in a hidden page inside Lumen and the card shows what is playing, with controls and a search (recommended). You sign in on Spotify’s site once. Web player: Spotify’s own site in the card. Now playing (API): Lumen’s own card driven by Spotify’s API with your own Spotify app, for music playing on your other devices.', inputs.mode);
      const status = h('span', { class: 'sp-status', role: 'status', id: 'widget-spotify-status' });
      const login = h('button', { id: 'widget-spotify-connect', class: 'primary big', text: 'Log in with Spotify' });
      const disconnect = h('button', { id: 'widget-spotify-disconnect', class: 'danger', text: 'Disconnect' });
      const oneLine = h('span', { class: 'note', text: 'Lumen opens Spotify’s sign-in in your browser; you approve, and you’re back here.' });
      const premium = h('span', { class: 'note', text: 'Play, pause, next and previous need Spotify Premium.' });
      const loginRow = h('div', { class: 'row stack sp-login' }, h('div', { class: 'sp-actions' }, login, disconnect), status, oneLine, premium);
      // Own-app path, in plain steps: create the app, register the address, paste its Client ID.
      const redirect = sp().redirect || '';
      const copy = h('button', { type: 'button', id: 'widget-spotify-copy', text: 'Copy', onclick: async () => { try { await navigator.clipboard.writeText(redirect); copy.textContent = 'Copied'; } catch { copy.textContent = 'Select it to copy'; } setTimeout(() => { copy.textContent = 'Copy'; }, 1800); } });
      const loginOwn = h('button', { id: 'widget-spotify-login-own', text: 'Log in', title: 'Log in through your own app' });
      const steps = h('div', { class: 'row stack sp-steps' },
        h('span', { class: 'note', text: 'Lumen’s own Spotify app works for accounts on its list (Spotify limits it to 25 people). Your own free app has no such limit for you. No client secret is needed.' }),
        h('div', { class: 'widget-inline' }, h('button', { type: 'button', id: 'widget-spotify-dashboard', text: 'Open Spotify Developer Dashboard', onclick: () => S.widgets.help('spotify') })),
        h('ol', { class: 'sp-list' },
          h('li', { text: 'Create an app there. Any name and description will do.' }),
          h('li', {}, 'Add this Redirect URI and tick “Web API”: ', h('code', { class: 'sp-redirect', text: redirect }), ' ', copy),
          h('li', {}, 'Paste the app’s Client ID: ', h('span', { class: 'widget-inline' }, inputs.clientId, loginOwn))));
      const ownId = () => /^[0-9a-fA-F]{32}$/.test(inputs.clientId.value.trim());
      let waited = false;
      const drawStatus = () => {
        const on = Boolean(ws.secrets.spotify);
        const name = sp().name;
        status.textContent = on ? (name ? `Connected as ${name}` : 'Connected') : 'Not logged in';
        status.className = `sp-status${on ? ' on' : ''}`;
        login.hidden = on;
        disconnect.hidden = !on;
        oneLine.hidden = on;
        if (on && !name && !waited) { waited = true; setTimeout(async () => { try { ws = await S.widgets.state(); drawStatus(); } catch { /* the name is only nice to have */ } }, 1500); }
      };
      const start = async () => {
        if (!sp().shared && !ownId()) { flash(note, 'Paste your app’s Client ID in step 3 first.', 'warn'); inputs.clientId.focus(); return; }
        login.disabled = loginOwn.disabled = true;
        flash(note, 'Waiting for Spotify in the tab that just opened…', 'ok');
        try {
          const r = await S.widgets.spotifySignIn(inputs.clientId.value);
          ws = await S.widgets.state();
          drawStatus();
          flash(note, r.message || (r.ok ? 'Spotify is connected.' : 'Spotify sign-in did not finish.'), r.ok ? 'ok' : 'warn');
        } catch (err) { flash(note, clean(err), 'err'); }
        login.disabled = loginOwn.disabled = false;
      };
      login.addEventListener('click', start);
      loginOwn.addEventListener('click', () => { if (!ownId()) { flash(note, 'That doesn’t look like a Client ID: it is 32 letters and digits.', 'warn'); inputs.clientId.focus(); return; } start(); });
      disconnect.addEventListener('click', async () => { await S.widgets.spotifyDisconnect(); ws = await S.widgets.state(); drawStatus(); flash(note, 'Spotify is disconnected.', 'ok'); });
      drawStatus();
      const apiBox = h('div', { class: 'wf-mode-api' },
        section('Account', [loginRow]),
        section('Can’t sign in? Use your own Spotify app', [steps]));
      const showBox = section('Show', [inputs.art]);
      const statusNote = h('p', { class: 'wf-foot', text: 'Spotify plays in a hidden page inside Lumen (open.spotify.com, in your normal Lumen session), so the music keeps playing when you leave the new-tab page. Sign in on Spotify’s site once; Lumen never sees your Spotify password. The card also shows what is playing on your other devices (Spotify Connect) and drives them. Log in with Spotify below as well to get the Home tab, faster search and your library.' });
      const webNote = h('p', { class: 'wf-foot wf-mode-web', text: 'The card shows open.spotify.com. Sign in there once; Lumen never sees your Spotify password or token.' });
      const syncMode = () => { apiBox.hidden = inputs.mode.value === 'web'; /* (Plays in Lumen needs the account too, for Home, search and your library) */ webNote.hidden = inputs.mode.value !== 'web'; statusNote.hidden = inputs.mode.value !== 'status'; showBox.hidden = inputs.mode.value === 'web'; };
      inputs.mode.addEventListener('change', syncMode);
      syncMode();
      fields.replaceChildren(section('Mode', [modeRow]), webNote, statusNote, apiBox, showBox);
    }
    // ---- gmail: your Google sign-in in Lumen (default), or your own Google Cloud client (Advanced) ----
    function gmailFields(same) {
      const g = same || {};
      inputs.mode = segment('widget-gmail-mode', tr('settings.gmail.mode', 'How Lumen reads Gmail'), [['google', tr('settings.gmail.modeGoogle', 'My Google sign-in in Lumen')], ['oauth', tr('settings.gmail.modeOauth', 'Advanced: my own Google Cloud client')]], same ? (g.mode === 'oauth' ? 'oauth' : 'google') : (ws.connections?.gmail ? 'oauth' : 'google')); // (a new card uses the connector's sign-in when it has one)
      inputs.account = h('select', { id: 'widget-gmail-account', 'aria-label': tr('settings.gmail.accountPick', 'Google account') });
      inputs.clientId = h('input', { type: 'text', id: 'widget-clientid', autocomplete: 'off', spellcheck: 'false', maxlength: '300', placeholder: '1234567890-abc.apps.googleusercontent.com', 'aria-label': tr('settings.gmail.clientId', 'Google OAuth Client ID'), value: g.clientId || '' });
      inputs.clientSecret = h('input', { type: 'password', id: 'widget-clientsecret', autocomplete: 'off', spellcheck: 'false', maxlength: '300', placeholder: ws.secrets?.gmail ? tr('settings.gmail.secretSaved', 'Saved. Paste a new secret to replace it.') : tr('settings.gmail.secretHint', 'Client secret'), 'aria-label': tr('settings.gmail.clientSecret', 'Google OAuth client secret') });
      inputs.count = sel('widget-gmail-count', tr('settings.gmail.count', 'Messages shown'), [3, 4, 5, 6, 8, 10].map((n) => [n, String(n)]), g.count || 5);
      inputs.snippets = tog('widget-gmail-snippets', tr('settings.gmail.snippets', 'Show a short preview under each subject'), g.snippets !== false);
      const isGoogle = () => inputs.mode.value !== 'oauth';

      // ---- Google sign-in in Lumen (default): nothing to set up ----
      const gStatus = h('span', { class: 'sp-status', role: 'status', id: 'widget-gmail-gstatus' });
      const gSignIn = h('button', { type: 'button', id: 'widget-gmail-signin', class: 'primary big', text: tr('settings.gmail.signInLumen', 'Sign in to Gmail') });
      const gCheck = h('button', { type: 'button', id: 'widget-gmail-recheck', text: tr('settings.gmail.checkAgain', 'Check again') });
      // (which signed-in Google account the card reads is how the card shows, so its row is under Show, not in the sign-in that moved to Apps and connections)
      const accountPickRow = setting(tr('settings.gmail.accountPick', 'Google account'), inputs.account, tr('settings.gmail.accountPickHint', 'Which signed-in Google account the card reads (Gmail’s account list, in the order Google gives it).'));
      const googleRow = h('div', { class: 'row stack sp-login', id: 'widget-gmail-google' },
        h('div', { class: 'sp-actions' }, gSignIn, gCheck), gStatus,
        h('span', { class: 'note', text: tr('settings.gmail.googleHow', 'Uses the Google sign-in you already have in Lumen. Nothing to set up, no Google Cloud project, no key. Lumen only reads Gmail’s unread list: sender, subject and a preview. It cannot send, delete or change anything.') }),
        h('span', { class: 'note', id: 'widget-gmail-limits', text: tr('settings.gmail.googleLimits', 'This way shows unread messages only (up to the newest 20), not read mail or other labels. For more, use your own Google Cloud client under Advanced.') }));
      let signedIn = ws.gmailGoogle?.signedIn;
      let accounts = [];
      const fillAccounts = () => {
        const want = Number(inputs.account.value || g.account || 0);
        const nth = (n) => (n === 0 ? tr('settings.gmail.firstAccount', 'First signed-in account') : tr('settings.gmail.accountN', 'Google account {n}', { n: n + 1 }));
        const opts = accounts.length ? accounts.map((a) => [a.index, a.email]) : [[want, nth(want)]];
        if (!opts.some(([i]) => i === want)) opts.push([want, nth(want)]);
        inputs.account.replaceChildren(...opts.map(([v, t]) => h('option', { value: String(v), text: t })));
        inputs.account.value = String(want);
      };
      const loadAccounts = async () => {
        gCheck.disabled = true;
        flash(gStatus, tr('settings.gmail.looking', 'Looking for your Google sign-in…'), 'ok');
        try {
          const r = await S.widgets.gmailAccounts();
          accounts = r.accounts || [];
          signedIn = Boolean(r.signedIn);
        } catch { accounts = []; signedIn = null; }
        gCheck.disabled = false;
        fillAccounts();
        if (signedIn) {
          flash(gStatus, accounts.length > 1 ? tr('settings.gmail.signedInMany', 'Signed in to Google in Lumen: {n} accounts.', { n: accounts.length }) : tr('settings.gmail.signedInAs', 'Signed in as {email}.', { email: accounts[0]?.email || '' }), 'ok');
          gStatus.className = 'sp-status on';
        } else {
          gStatus.className = 'sp-status';
          gStatus.textContent = signedIn === false ? tr('settings.gmail.notSignedIn', 'Not signed in to Google in Lumen yet. Press Sign in to Gmail; this updates when you’re done.') : tr('settings.gmail.couldNotCheck', 'Couldn’t check the Google sign-in right now.');
        }
      };
      fillAccounts();
      gSignIn.addEventListener('click', async () => {
        try { await S.widgets.gmailSignIn(); flash(gStatus, tr('settings.gmail.signInOpened', 'Finish signing in, in the tab Lumen opened. This updates when you’re done.'), 'ok'); } catch (err) { flash(gStatus, clean(err), 'err'); }
      });
      gCheck.addEventListener('click', loadAccounts);

      // ---- Advanced: your own Google Cloud client, with a guided setup ----
      const status = h('span', { class: 'sp-status', role: 'status', id: 'widget-gmail-status' });
      const connected = () => Boolean(ws.connections?.gmail);
      // builtin: this copy of Lumen was built with its own Google client, so Connect works with no Client ID typed.
      const builtin = Boolean(ws.gmailClient?.builtin);
      const own = () => Boolean(inputs.clientId.value.trim());
      const connectLabel = () => (connected() || ws.gmailSignedOut ? tr('settings.gmail.signInAgain', 'Sign in again') : builtin && !own() ? tr('settings.gmail.signIn', 'Sign in with Google') : tr('settings.gmail.connect', 'Connect Gmail'));
      const connect = h('button', { id: 'widget-gmail-connect', class: 'primary big', text: connectLabel() });
      const cancel = h('button', { id: 'widget-gmail-cancel', text: tr('settings.gmail.cancel', 'Cancel'), hidden: true });
      const disconnect = h('button', { class: 'danger', id: 'widget-gmail-disconnect', text: tr('settings.gmail.disconnect', 'Disconnect') });
      const step = (n, key, label, hint) => h('div', { class: 'row stack' }, h('span', { class: 'note' }, h('strong', { text: `${n}. ` }), `${hint} `, h('button', { type: 'button', class: 'linkish', 'data-help': key, text: label, onclick: () => S.widgets.help(key) })));
      const found = h('span', { class: 'note', role: 'status', id: 'widget-gmail-found' });
      const dropLabel = tr('settings.gmail.dropHere', 'Drop the downloaded client JSON file here, or paste its text');
      const dropBox = h('textarea', { id: 'widget-gmail-json', rows: '3', spellcheck: 'false', autocomplete: 'off', placeholder: dropLabel, 'aria-label': dropLabel });
      const readClient = async (text) => {
        const r = await S.widgets.gmailParseClient(text);
        if (r?.error) { flash(found, r.error, 'warn'); return; }
        inputs.clientId.value = r.clientId;
        inputs.clientSecret.value = r.clientSecret;
        inputs.clientId.dispatchEvent(new Event('input'));
        dropBox.value = '';
        flash(found, tr('settings.gmail.clientFound', 'Got the client {id}. Now press Connect Gmail.', { id: `${r.clientId.slice(0, 12)}…` }), 'ok');
      };
      dropBox.addEventListener('paste', (e) => { const t = e.clipboardData?.getData('text'); if (t) { e.preventDefault(); readClient(t); } });
      dropBox.addEventListener('change', () => { if (dropBox.value.trim()) readClient(dropBox.value); });
      dropBox.addEventListener('dragover', (e) => e.preventDefault());
      dropBox.addEventListener('drop', async (e) => {
        e.preventDefault();
        const f = e.dataTransfer?.files?.[0];
        if (f) { if (f.size > 20000) flash(found, tr('settings.gmail.notClientFile', 'That is too big to be a Google client file.'), 'warn'); else readClient(await f.text()); return; }
        const t = e.dataTransfer?.getData('text');
        if (t) readClient(t);
      });
      const oauthRow = h('div', { class: 'row stack sp-login', id: 'widget-gmail-oauth' },
        h('span', { class: 'note', text: tr('settings.gmail.advancedHow', 'Uses the Gmail API with your own Google Cloud project: it also works when you are not signed in to Google in Lumen, and it sees read mail too. A few steps in Google’s console, then one paste:') }),
        step(1, 'gmailProject', tr('settings.gmail.step1Link', 'Create a project'), tr('settings.gmail.step1', 'Make a Google Cloud project (any name).')),
        step(2, 'gmailApi', tr('settings.gmail.step2Link', 'Turn on the Gmail API'), tr('settings.gmail.step2', 'Press Enable on the Gmail API page.')),
        step(3, 'gmailConsent', tr('settings.gmail.step3Link', 'Set up the consent screen'), tr('settings.gmail.step3', 'User type External, and add your own Google address as a test user.')),
        step(4, 'gmailClient', tr('settings.gmail.step4Link', 'Create the client'), tr('settings.gmail.step4', 'Application type Desktop app, then Download JSON.')),
        dropBox, found,
        setting(tr('settings.gmail.clientId', 'Google OAuth Client ID'), inputs.clientId, builtin ? tr('settings.gmail.leaveEmpty', 'Leave empty to use Lumen’s own Google sign-in.') : tr('settings.gmail.filledByJson', 'Filled in for you when you drop the JSON file; or type it.')),
        setting(tr('settings.gmail.clientSecret', 'Google OAuth client secret'), inputs.clientSecret, tr('settings.gmail.secretHelp', 'From the same client. Stored encrypted by your system.')),
        h('div', { class: 'sp-actions' }, connect, cancel, disconnect), status,
        h('span', { class: 'note', text: tr('settings.gmail.readOnly', 'Read-only: Lumen can see sender, subject and a preview, and cannot send, delete or change anything. Google’s sign-in opens in your browser.') }),
        h('span', { class: 'note', text: tr('settings.gmail.limits', 'Because you use your own Google Cloud project, Google’s limits for unverified apps apply: while the project is in Testing, only test users you add can connect, Google shows a “hasn’t verified this app” warning, and the connection ends every 7 days, so you connect again then. Publishing the project removes the 7-day limit.') }),
        builtin && !ws.gmailClient?.verified ? h('span', { class: 'note', id: 'widget-gmail-unverified', text: tr('settings.gmail.unverified', 'Google is still reviewing Lumen’s sign-in. If Google says Lumen “hasn’t verified this app”, choose Advanced › Go to Lumen. If it says “Access blocked”, use your own Google Cloud client under Advanced.') }) : null);
      inputs.clientId.addEventListener('input', () => { connect.textContent = connectLabel(); const n = oauthRow.querySelector('#widget-gmail-unverified'); if (n) n.hidden = own(); }); // the review note is about Lumen's client only
      const draw = () => {
        disconnect.hidden = !connected();
        connect.textContent = connectLabel();
        connect.className = connected() ? '' : 'primary big';
        if (!status.textContent) {
          status.textContent = connected() ? (ws.gmailAccount ? tr('settings.gmail.connectedAs', 'Connected as {email}.', { email: ws.gmailAccount }) : tr('settings.gmail.connected', 'A Google account is connected.'))
            : ws.gmailSignedOut ? tr('settings.gmail.signedOut', 'Google signed Lumen out of {email}. Sign in again to see your inbox.', { email: ws.gmailSignedOut }) : tr('settings.gmail.notConnected', 'Not connected yet.');
          status.className = `sp-status${connected() ? ' on' : ''}`;
        }
      };
      connect.addEventListener('click', async () => {
        if (!builtin && !own()) { flash(status, tr('settings.gmail.needClient', 'First drop the client JSON file above, or type your Client ID and secret.'), 'warn'); dropBox.focus(); return; }
        connect.disabled = true;
        cancel.hidden = false;
        flash(status, tr('settings.gmail.waiting', 'Finish signing in, in your browser. Lumen is waiting…'), 'ok');
        // After a minute, what may have happened (Google never comes back when it blocks the sign-in).
        const hint = setTimeout(() => flash(status, builtin && !own() && !ws.gmailClient?.verified ? tr('settings.gmail.stillWaiting', 'Still waiting. If Google says Lumen “hasn’t verified this app”, choose Advanced › Go to Lumen. If it says “Access blocked”, use your own Google Cloud client under Advanced.') : tr('settings.gmail.stillWaitingOwn', 'Still waiting. Finish signing in, in your browser, or Cancel and try again.'), 'warn'), 60000);
        try {
          const r = await S.widgets.gmailConnect({ clientId: inputs.clientId.value, clientSecret: inputs.clientSecret.value });
          ws = r.state;
          inputs.clientSecret.value = '';
          inputs.clientSecret.placeholder = tr('settings.gmail.secretSaved', 'Saved. Paste a new secret to replace it.');
          status.textContent = '';
          flash(status, r.message, 'ok');
        } catch (err) {
          if (/cancel/i.test(clean(err))) status.textContent = ''; // the user's own Cancel: back to how it was
          else flash(status, clean(err), 'err');
        }
        clearTimeout(hint);
        connect.disabled = false;
        cancel.hidden = true;
        draw();
      });
      cancel.addEventListener('click', () => S.widgets.gmailCancel());
      // Two steps: the first click asks, a second within 4 s disconnects.
      let armed = 0;
      disconnect.addEventListener('click', async () => {
        if (!armed) {
          disconnect.textContent = tr('settings.gmail.disconnectConfirm', 'Disconnect? Click again');
          armed = setTimeout(() => { armed = 0; disconnect.textContent = tr('settings.gmail.disconnect', 'Disconnect'); }, 4000);
          return;
        }
        clearTimeout(armed);
        armed = 0;
        disconnect.textContent = tr('settings.gmail.disconnect', 'Disconnect');
        ws = await S.widgets.gmailDisconnect();
        status.textContent = '';
        flash(status, ws?.gmailClient?.revoked === false
          ? tr('settings.gmail.disconnectedLocal', 'Disconnected on this computer. Google didn’t confirm the revoke; remove Lumen at myaccount.google.com/permissions to be sure.')
          : tr('settings.gmail.disconnected', 'Disconnected. Google confirmed Lumen no longer has access.'), 'ok');
        draw();
      });
      draw();
      // Only the chosen way shows.
      const showMode = () => { googleRow.hidden = !isGoogle(); oauthRow.hidden = isGoogle(); accountPickRow.hidden = !isGoogle(); };
      inputs.mode.addEventListener('change', () => { showMode(); if (isGoogle() && signedIn == null) loadAccounts(); });
      showMode();
      if (isGoogle()) loadAccounts();
      // A connection that changed elsewhere (Google ended it, the card signed in) shows here at once.
      gmailWatch = async () => {
        if (!googleRow.isConnected) return;
        if (isGoogle()) { if (!gCheck.disabled) loadAccounts(); return; } // a Google sign-in began or ended in a tab
        if (connect.disabled || armed) return; // a sign-in or a confirm is under way
        const next = await S.widgets.state();
        const was = `${Boolean(ws.connections?.gmail)}|${ws.gmailAccount || ''}|${ws.gmailSignedOut || ''}`;
        const now = `${Boolean(next.connections?.gmail)}|${next.gmailAccount || ''}|${next.gmailSignedOut || ''}`;
        ws = next;
        if (was === now) return; // nothing about this account changed: its message stays
        status.textContent = '';
        draw();
      };
      if (!gmailWatchOn) { gmailWatchOn = true; S.widgets.onChanged?.(() => gmailWatch?.()); } // one listener per page, whatever editor is open
      fields.replaceChildren(
        section(tr('settings.gmail.account', 'Account'), [h('div', { class: 'row stack' }, inputs.mode), googleRow, oauthRow]),
        section(tr('settings.gmail.show', 'Show'), [accountPickRow, setting(tr('settings.gmail.count', 'Messages shown'), inputs.count), inputs.snippets]));
    }
    // ---- slack: guided setup (create the app from a prefilled link, copy one token), then what to show ----
    function slackFields(same) {
      const sc = same?.slack || {};
      let st = ws.slack || {};
      let sawLast = '';
      const picked = new Map((sc.channels || []).map((c) => [c.id, c.name]));
      inputs.token = h('input', { type: 'password', id: 'widget-token', autocomplete: 'off', spellcheck: 'false', placeholder: 'xoxp-… (optional)', 'aria-label': 'Slack user token' });
      const clientId = h('input', { type: 'text', id: 'slack-client-id', autocomplete: 'off', spellcheck: 'false', placeholder: '1234567890.1234567890', value: st.clientId || '', 'aria-label': 'Slack app Client ID' });
      const clientSecret = h('input', { type: 'password', id: 'slack-client-secret', autocomplete: 'off', spellcheck: 'false', placeholder: st.hasSecret ? 'Saved. Paste a new secret to replace it' : 'Client Secret', 'aria-label': 'Slack app Client Secret' });
      const redirect = h('input', { type: 'url', id: 'slack-redirect', spellcheck: 'false', value: st.redirect || '', 'aria-label': 'Slack redirect URL' });
      const pasted = h('input', { type: 'text', id: 'slack-pasted', autocomplete: 'off', spellcheck: 'false', placeholder: 'Paste the address you landed on', 'aria-label': 'Address after approving' });
      const pasteAll = h('input', { type: 'password', id: 'slack-paste', autocomplete: 'off', spellcheck: 'false', placeholder: 'Paste the token (xoxp-…) here', 'aria-label': 'Slack token, or Client ID and Client Secret' });
      const status = h('span', { class: 'sp-status', role: 'status', id: 'slack-status' });
      const steps = h('ol', { class: 'wf-steps', id: 'slack-steps' });
      const drawStatus = () => {
        st = ws.slack || st;
        if (st.last && st.last.message !== sawLast) { sawLast = st.last.message; flash(status, st.last.message, st.last.ok ? 'ok' : 'err'); }
        else if (st.connected && st.reconnect) flash(status, `Slack no longer accepts the sign-in${st.team ? ` for ${st.team}` : ''}. Set it up again to reconnect.`, 'warn');
        else if (st.connected) flash(status, `Connected${st.team ? ` to ${st.team}` : ''}${st.user ? ` as ${st.user}` : ''}${st.canRefresh ? ' (renews itself)' : ''}. Read-only.`, 'ok');
        else if (st.waiting) flash(status, 'Approve in the Slack window; Lumen finishes by itself.', 'note');
        else if (st.draft) flash(status, 'Got one half. Paste the other (Client ID and Client Secret) to continue.', 'note');
        else { status.textContent = 'Not connected.'; status.className = 'sp-status'; }
        disconnect.hidden = !st.connected;
        create.textContent = st.connected ? 'Set up again' : 'Create the Lumen app in Slack';
        create.classList.toggle('primary', !st.connected);
        steps.hidden = Boolean(st.connected);
        viaBrowser.hidden = Boolean(st.connected);
        pasteRow.hidden = Boolean(st.connected);
        pastedRow.hidden = !st.waiting;
        open.textContent = st.connected ? 'Log in again' : 'Log in with Slack';
      };
      const run = async (fn) => { try { const r = await fn(); if (r?.state) ws = r.state; else if (r && r.slack) ws = r; drawStatus(); return r; } catch (err) { flash(status, clean(err), 'err'); return null; } };
      const create = h('button', { type: 'button', id: 'slack-create', class: 'primary big', text: 'Create the Lumen app in Slack', onclick: () => run(async () => { const r = await S.widgets.slackCreateApp(); flash(status, 'Slack opened in a small window. Follow the steps below; Lumen connects when you copy the token.', 'note'); return r; }) });
      const viaBrowser = h('button', { type: 'button', class: 'linkish', id: 'slack-browser', text: 'Slack won’t let me sign in there: use my browser instead', onclick: () => run(() => S.widgets.slackCreateApp({ browser: true })) });
      const connectPasted = async () => {
        const r = await run(() => S.widgets.slackPaste(pasteAll.value));
        if (!r) return;
        pasteAll.value = '';
        if (r.kind === 'connected') flash(status, r.message, 'ok');
        else if (r.kind === 'partial') flash(status, `Got it. Now paste the ${r.missing}.`, 'note');
        else if (r.kind === 'approve') flash(status, 'Approve in the Slack window; Lumen finishes by itself.', 'note');
      };
      const connect = h('button', { type: 'button', id: 'slack-connect', text: 'Connect', onclick: connectPasted });
      pasteAll.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !isImeEnter(e)) { e.preventDefault(); connectPasted(); } });
      steps.append(
        h('li', {}, h('b', { text: 'Create the app. ' }), 'The button above opens Slack with the name, read-only permissions and redirect already filled in. Pick your workspace, press Next, then Create.'),
        h('li', {}, h('b', { text: 'Install it. ' }), 'On the page that follows press Install to Workspace, then Allow.'),
        h('li', {}, h('b', { text: 'Copy the token. ' }), 'Press Copy next to User OAuth Token. Lumen notices it and connects by itself; or paste it below.'));
      const pasteRow = setting('Paste it instead', pasteAll, 'The token, or the Client ID and Client Secret from Basic Information (copied together is fine). Stored encrypted by your system.', connect);
      const open = h('button', { type: 'button', id: 'slack-open', text: 'Log in with Slack', onclick: async () => {
        if (!clientId.value.trim() && !st.clientId) { adv.open = true; flash(status, 'First add your Slack app’s Client ID and secret.', 'warn'); clientId.focus(); return; }
        run(() => S.widgets.slackStart({ clientId: clientId.value, clientSecret: clientSecret.value, redirect: redirect.value })).then(() => { clientSecret.value = ''; });
      } });
      const finish = h('button', { type: 'button', id: 'slack-finish', text: 'Finish', onclick: async () => {
        const r = await run(() => S.widgets.slackFinish(pasted.value));
        if (r) { pasted.value = ''; flash(status, r.message, 'ok'); }
      } });
      const disconnect = h('button', { type: 'button', class: 'danger', id: 'slack-disconnect', text: 'Disconnect', onclick: () => run(async () => S.widgets.slackDisconnect()) });
      const pastedRow = setting('Finish signing in', pasted, 'Only if the Slack window was closed before it finished: paste the address it ended on.', finish);
      // A connection that finished by itself (the window caught the redirect, the clipboard held the token) shows here at once.
      slackWatch = async () => { if (!status.isConnected) return; ws = await S.widgets.state(); drawStatus(); };
      if (!slackWatchOn) { slackWatchOn = true; S.widgets.onChanged?.(() => slackWatch?.()); }
      const chBox = h('div', { class: 'widget-checks', id: 'slack-channels' });
      const drawChannels = (items) => {
        chBox.replaceChildren(...items.map((c) => {
          const l = chk(`slack-ch-${c.id}`, `${c.private ? '🔒 ' : '#'}${c.name}`, picked.has(c.id));
          l.querySelector('input').dataset.id = c.id;
          l.querySelector('input').dataset.name = c.name;
          l.querySelector('input').addEventListener('change', (e) => { if (e.target.checked) picked.set(c.id, c.name); else picked.delete(c.id); });
          return l;
        }));
      };
      drawChannels([...picked].map(([id, name]) => ({ id, name, private: false })));
      const load = h('button', { type: 'button', id: 'slack-load', text: 'Load my channels', onclick: async () => {
        try { drawChannels(await S.widgets.slackChannels()); } catch (err) { flash(status, clean(err), 'err'); }
      } });
      inputs.slackPicked = picked;
      inputs.dms = tog('widget-slack-dms', 'Unread direct messages', sc.dms !== false);
      inputs.mentions = tog('widget-slack-mentions', 'Mentions of you', sc.mentions !== false, 'In the channels chosen below.');
      inputs.count = segment('widget-slack-count', 'Recent messages', [[3, '3'], [5, '5'], [8, '8'], [10, '10']], sc.count || 5);
      const accountRow = h('div', { class: 'row stack sp-login' }, h('div', { class: 'sp-actions' }, create, disconnect), status,
        h('span', { class: 'note', text: 'Read-only: nothing can be posted. The app is yours; Lumen only ever shows slack.com in its setup window.' }), viaBrowser);
      const adv = advanced([
        setting('Slack app Client ID', clientId, 'From the app’s Basic Information page, if you made the app yourself.'),
        setting('Client Secret', clientSecret, 'The same page. Stored encrypted by your system.'),
        setting('Redirect URL', redirect, 'Add this address under OAuth & Permissions. Slack requires https. The setup link already does.'),
        setting('Sign in with them', open, 'Opens Slack’s approval in the setup window and finishes by itself. Renews itself if the app has token rotation on.'),
        setting('Or a user token', inputs.token, 'Skip signing in: paste the User OAuth Token. It doesn’t renew itself. (Saved with the card.)'),
      ], 'User Token Scopes the app needs: ' + ((st.scopes || []).join(', ') || 'channels:read, channels:history, im:read, im:history, users:read') + '. Everything is stored encrypted by your system and never reaches the new-tab page.', Boolean(st.draft));
      drawStatus();
      fields.replaceChildren(
        section('Account', [accountRow, steps, pasteRow, pastedRow]),
        section('Show', [inputs.dms, inputs.mentions, setting('Recent messages', inputs.count)]),
        section('Channels', [block('Channels to follow', 'Up to 4 channels you are in; their recent messages show on the card.', h('div', { class: 'widget-inline' }, load), chBox)]),
        adv);
    }
    // ---- github: sign in (device flow, the GitHub CLI, or a pasted token) and which lists ----
    function githubFields(same) {
      const g = same?.gh || {};
      const gs = () => ws.github || {};
      inputs.token = h('input', { type: 'password', id: 'widget-token', autocomplete: 'off', spellcheck: 'false', placeholder: tr('settings.widgets.github.tokenPlaceholder', 'Paste your GitHub token'), 'aria-label': tr('settings.widgets.github.tokenLabel', 'GitHub access token') });
      inputs.reviews = tog('widget-gh-reviews', tr('settings.widgets.github.reviews', 'Review requests'), g.reviews !== false);
      inputs.assigned = tog('widget-gh-assigned', tr('settings.widgets.github.assigned', 'Assigned issues and pull requests'), g.assigned !== false);
      inputs.notifications = tog('widget-gh-notifications', tr('settings.widgets.github.notifications', 'Unread notification count'), g.notifications !== false, tr('settings.widgets.github.notificationsHelp', 'Needs the notifications permission, which signing in with GitHub asks for.'));
      inputs.hideDrafts = tog('widget-gh-drafts', tr('settings.widgets.github.hideDrafts', 'Hide draft pull requests in review requests'), g.hideDrafts);
      inputs.max = segment('widget-gh-max', tr('settings.widgets.github.max', 'Items per list'), [[5, '5'], [10, '10'], [20, '20']], g.max ?? 10);
      const status = h('span', { class: 'note', role: 'status', id: 'github-status' });
      const code = h('div', { class: 'row stack', id: 'github-code-row', hidden: '' });
      const codeText = h('strong', { id: 'github-code', class: 'gh-user-code', text: '', style: 'font-size:1.6em;letter-spacing:.12em;font-variant-numeric:tabular-nums;user-select:all' });
      const codeNote = h('span', { class: 'note', text: tr('settings.widgets.github.codeNote', 'Enter this code on github.com/login/device, in the tab Lumen opened, then approve. This fills in when you do.') });
      const openDevice = h('button', { type: 'button', id: 'github-open', text: tr('settings.widgets.github.openDevice', 'Open github.com/login/device'), onclick: () => { const u = gs().pending?.url; if (u) S.openUrl(u); } });
      const cancel = h('button', { type: 'button', id: 'github-cancel', text: tr('settings.widgets.github.cancel', 'Cancel'), onclick: () => run(() => S.widgets.githubCancel()) });
      code.append(codeText, codeNote, h('div', { class: 'sp-actions' }, openDevice, cancel));
      const priv = tog('github-private', tr('settings.widgets.github.private', 'Include private repositories'), gs().wantPrivate, tr('settings.widgets.github.privateHelp', 'Without this, Lumen asks GitHub only to read who you are and your notifications, so the card shows public repositories. Turning it on also asks for GitHub’s “repo” permission, which GitHub offers only as read and write. The card only reads; with it the AI’s GitHub connector can also comment and open issues, each only after you allow it.'));
      const privBox = () => priv.querySelector('input');
      const signin = h('button', { type: 'button', id: 'github-signin', class: 'primary big', text: tr('settings.widgets.github.signIn', 'Sign in with GitHub'), onclick: () => run(() => S.widgets.githubStart({ privateRepos: privBox().checked })) });
      const switchBtn = h('button', { type: 'button', id: 'github-switch', text: tr('settings.widgets.github.switch', 'Switch account'), onclick: () => run(() => S.widgets.githubStart({ privateRepos: privBox().checked })) });
      const cliBtn = h('button', { type: 'button', id: 'github-cli', text: tr('settings.widgets.github.cli', 'Use GitHub CLI sign-in'), onclick: () => run(() => S.widgets.githubCli()) });
      const signout = h('button', { type: 'button', id: 'github-signout', class: 'danger', text: tr('settings.widgets.github.signOut', 'Sign out'), onclick: () => run(() => S.widgets.githubSignOut()) });
      const via = { device: tr('settings.widgets.github.viaDevice', 'with GitHub'), cli: tr('settings.widgets.github.viaCli', 'through the GitHub CLI'), paste: tr('settings.widgets.github.viaPaste', 'with a pasted token') };
      const draw = () => {
        const s = gs();
        const waiting = Boolean(s.pending);
        code.hidden = !waiting;
        codeText.textContent = s.pending?.code || '';
        if (waiting) flash(status, tr('settings.widgets.github.waiting', 'Waiting for you to approve it on GitHub…'), 'note');
        else if (s.signedIn && s.expired) flash(status, tr('settings.widgets.github.expired', 'GitHub no longer accepts this sign-in. Sign in again.'), 'warn');
        else if (s.last && !s.last.ok) flash(status, s.last.message, 'err');
        else if (s.signedIn) flash(status, tr('settings.widgets.github.signedInAs', 'Signed in as {login} {how}.', { login: s.login ? '@' + s.login : tr('settings.widgets.github.you', 'you'), how: via[s.via] || '' }) + (s.notifications === false ? ' ' + tr('settings.widgets.github.noNotifications', 'Unread notifications aren’t included: sign in with GitHub to add them.') : ''), 'ok');
        else if (!s.device && !s.cli) flash(status, tr('settings.widgets.github.noDevice', 'GitHub sign-in isn’t set up in this build yet. Paste a token under Advanced for now.'), 'note');
        else { status.textContent = tr('settings.widgets.github.notSignedIn', 'Not signed in.'); status.className = 'note'; }
        signin.hidden = waiting || !s.device || (s.signedIn && !s.expired);
        signin.textContent = s.expired ? tr('settings.widgets.github.signInAgain', 'Sign in again') : tr('settings.widgets.github.signIn', 'Sign in with GitHub');
        switchBtn.hidden = waiting || !s.device || !s.signedIn || s.expired;
        cliBtn.hidden = waiting || !s.cli || (s.signedIn && s.via === 'cli' && !s.expired);
        signout.hidden = !s.signedIn || waiting;
        priv.hidden = !s.device;
      };
      const run = async (fn) => {
        try { const r = await fn(); if (r?.state) ws = r.state; else if (r?.github) ws = r; draw(); return r; } catch (err) { flash(status, clean(err), 'err'); return null; }
      };
      githubWatch = async () => { ws = await S.widgets.state(); draw(); }; // a sign-in that finished by itself (or ended) shows here at once
      if (!githubWatchOn) { githubWatchOn = true; S.widgets.onChanged?.(() => githubWatch?.()); }
      const accountRow = h('div', { class: 'row stack sp-login' }, h('div', { class: 'sp-actions' }, signin, cliBtn, switchBtn, signout), status, priv, code);
      draw();
      const tokenRow = helpLink(setting(tr('settings.widgets.github.token', 'Access token'), inputs.token, tr('settings.widgets.github.tokenHint', 'Only if you can’t sign in above. Saving replaces the current sign-in.')), 'github', tr('settings.widgets.github.createToken', 'Create a token on GitHub'));
      fields.replaceChildren(
        section(tr('settings.widgets.github.account', 'Account'), [accountRow], tr('settings.widgets.github.accountFoot', 'One sign-in covers this card and the GitHub connector for the AI. Stored encrypted by your system. It is sent only to GitHub and never reaches the new-tab page. A GitHub connector connected with its own token keeps that token.')),
        section(tr('settings.widgets.github.show', 'Show'), [inputs.reviews, inputs.assigned, inputs.notifications, inputs.hideDrafts, setting(tr('settings.widgets.github.max', 'Items per list'), inputs.max)], tr('settings.widgets.github.showHelp', 'Lists are refreshed every few minutes. If GitHub’s rate limit is reached, Lumen waits until it resets.')),
        advanced([
          tokenRow,
          block(tr('settings.widgets.github.tokenPermsLabel', 'Token permissions'), null, h('span', { class: 'note', text: tr('settings.widgets.github.tokenHelp', 'Create a fine-grained personal access token at github.com/settings/personal-access-tokens: pick the repositories to include (or All repositories) and grant read-only Issues and Pull requests (Metadata: read is added automatically). No write permissions are needed. Unread notifications work only with a classic token that has the notifications scope, because GitHub doesn’t offer notifications to fine-grained tokens; without one, the card shows the two lists and says so. Stored encrypted by your system; it never reaches the new-tab page and is sent only to api.github.com.') })),
          block(tr('settings.widgets.github.privacyLabel', 'Private repositories'), null, h('span', { class: 'note', text: tr('settings.widgets.github.privacy', 'Titles of issues and pull requests from private repositories are fetched too, and Lumen keeps them in memory (they are not written to settings.json) and passes them to your new-tab pages to show them, so they can appear in a new tab’s history on this device. To keep a repository off the card, don’t give the token access to it.') })),
        ]));
    }
    // ---- muse: Meta's model: key, saved prompt, model, web search ----
    function museFields(same) {
      const m = same?.muse || {};
      inputs.token = h('input', { type: 'password', id: 'widget-token', autocomplete: 'off', spellcheck: 'false', placeholder: ws.secrets.muse ? tr('widgets.muse.keySaved', 'Saved. Paste a new key to replace it.') : tr('widgets.muse.keyPaste', 'Paste your Meta API key'), 'aria-label': tr('widgets.muse.key', 'Meta API key') });
      inputs.prompt = h('textarea', { id: 'widget-muse-prompt', rows: '3', maxlength: '1000', 'aria-label': tr('widgets.muse.prompt', 'Saved prompt') });
      inputs.prompt.value = m.prompt || 'Give me a short daily brief: three or four bullet points on what matters today in technology and world news, one line each.';
      inputs.model = h('input', { type: 'text', id: 'widget-muse-model', maxlength: '64', spellcheck: 'false', placeholder: 'muse-spark-1.3', 'aria-label': tr('widgets.muse.model', 'Model') });
      inputs.model.value = m.model || 'muse-spark-1.3';
      inputs.search = tog('widget-muse-search', 'Web search', m.search, tr('widgets.muse.searchHelp', 'Web search uses a different Meta endpoint and can cost more.'));
      const tokenRow = helpLink(setting(tr('widgets.muse.key', 'Meta API key'), inputs.token, ws.secrets.muse ? 'Connected: a key is saved. Paste a new one only to replace it.' : 'Not connected yet. Create a key in Meta’s developer console (Meta Model API).'), 'muse', 'Get a key at dev.meta.ai');
      fields.replaceChildren(
        section('Account', [tokenRow], 'Stored encrypted by your system. It never reaches the new-tab page or your settings file.'),
        section('Question', [block(tr('widgets.muse.prompt', 'Saved prompt'), tr('widgets.muse.promptHelp', 'Answered on the card. Keep it short: answers are capped at a few hundred words.'), inputs.prompt), inputs.search]),
        advanced([
          setting(tr('widgets.muse.model', 'Model'), inputs.model, tr('widgets.muse.modelHelp', 'Default muse-spark-1.3. Other names from dev.meta.ai work too (muse-spark-1.2, muse-spark-1.1).')),
          block(tr('widgets.muse.privacy', 'What is sent, and the cost'), null, h('span', { class: 'note', text: tr('widgets.muse.privacyHelp', 'Your prompt and every question you type go to Meta, and so do the answers it returns. Each answer uses your key’s credit (about $1.25 per million tokens in and $4.25 per million out, at the time of writing). The card asks about every six hours at most, or when you press Refresh or Ask; check Meta’s current terms and limits.') })),
        ]));
    }
    // ---- stocks and crypto: a watchlist, the data provider's key, the paper portfolio's starting cash ----
    function marketFields(same) {
      const crypto = type === 'crypto';
      const provider = crypto ? 'CoinGecko' : 'Twelve Data';
      const saved = ws.secrets[crypto ? 'coingecko' : 'twelvedata'];
      inputs.token = h('input', { type: 'password', id: 'widget-token', autocomplete: 'off', spellcheck: 'false', placeholder: saved ? 'Saved. Paste a new key to replace it.' : crypto ? 'Optional: a free Demo API key' : 'Paste your API key', 'aria-label': `${provider} API key` });
      inputs.list = h('input', { type: 'text', id: 'widget-watchlist', maxlength: '400', placeholder: crypto ? 'bitcoin, ethereum, solana' : 'AAPL, MSFT, NVDA', 'aria-label': crypto ? 'Coin ids' : 'Stock symbols', value: crypto ? (same?.mk?.coins || []).map((c) => `${c.id}=${c.sym}`).join(', ') : (same?.mk?.symbols || []).join(', ') });
      const hasTrades = Boolean(same?.pf?.trades?.length);
      inputs.startCash = h('input', { type: 'number', id: 'widget-startcash', min: '1000', max: '1000000000', step: '1000', value: String(same?.pf?.cash0 || 100000), disabled: hasTrades, 'aria-label': 'Starting paper cash in dollars' });
      const keyLabel = crypto ? 'CoinGecko API key' : 'Twelve Data API key';
      const keyRow = helpLink(setting(keyLabel, inputs.token, crypto
        ? (saved ? 'A key is saved. Paste a new one only to replace it.' : 'Optional. Without a key the request limit is lower; a free Demo key raises it.')
        : (saved ? 'Connected: a key is saved. Paste a new one only to replace it.' : 'Not connected yet. A free account gives you a key.')), crypto ? 'coingecko' : 'twelvedata', crypto ? 'Get a free Demo key' : 'Get a free key at twelvedata.com');
      const listRow = block(crypto ? 'Coins' : 'Symbols', crypto
        ? 'Up to 12. CoinGecko ids separated by commas, like “bitcoin, ethereum”. Add =TICKER to name one: “ethereum=ETH”. Refreshed every 2 minutes.'
        : 'Up to 8 tickers separated by commas. Refreshed every 15 minutes, hourly while the market is closed. The free plan allows 8 requests a minute and 800 a day, one per symbol.', inputs.list);
      const cashRow = setting('Starting paper cash', inputs.startCash, hasTrades ? 'Reset the portfolio on the card to change it.' : 'Dollars, for the simulated portfolio. Default $100,000.');
      const about = block('About the data', null, h('span', { class: 'note', text: `The symbols on the watchlist are sent to ${provider}, from Lumen, to get prices${crypto ? '' : ' (along with your key)'}. Your use of the data is under ${provider}’s terms for your own ${crypto ? 'key or keyless access' : 'account and key'}, not Lumen’s. Paper trading is simulated: no real orders, nothing is bought or sold anywhere. Not investment advice. Quotes ${crypto ? 'can lag by a minute or more' : 'on the free plan are delayed'}.` }));
      fields.replaceChildren(...(crypto
        ? [section('Watchlist', [listRow]), section('Paper portfolio', [cashRow]), advanced([keyRow, about], 'The key is stored encrypted by your system and never reaches the new-tab page.')]
        : [section('Account', [keyRow], 'Stored encrypted by your system. It never reaches the new-tab page.'), section('Watchlist', [listRow]), section('Paper portfolio', [cashRow]), advanced([about])]));
    }
    // ---- calendar: one or several, shown together ----
    function calendarFields() {
      const box = h('div', { class: 'cal-edit-list', id: 'widget-cals' });
      const addBtn = h('button', { type: 'button', id: 'widget-cal-add', text: 'Add another calendar', onclick: () => { calRows.push({ name: '', url: '', color: '', enabled: true }); draw(); box.lastElementChild?.querySelector('input[type="text"]')?.focus(); } });
      const nameOf = (r, i) => r.name.trim() || (() => { try { return new URL(r.url.trim().replace(/^webcals?:/i, 'https:')).hostname.replace(/^www\./, ''); } catch { return ''; } })() || `Calendar ${i + 1}`;
      const draw = (focusKey) => {
        box.replaceChildren(...calRows.map((r, i) => {
          const label = nameOf(r, i);
          const result = h('span', { class: 'note cal-test', role: 'status' });
          const test = h('button', { type: 'button', class: 'plain', text: 'Test', 'aria-label': `Test ${label}`, title: 'Try this calendar without saving', onclick: async () => {
            if (!r.url.trim()) { flash(result, 'Paste its address first.', 'warn cal-test'); return; }
            result.textContent = 'Testing…';
            result.className = 'note cal-test';
            const out = await S.widgets.test({ type: 'calendar', cals: [{ name: r.name, url: r.url, enabled: true }] }).catch((err) => ({ ok: false, error: true, message: clean(err) }));
            flash(result, out.message, (out.ok ? 'ok' : out.error ? 'err' : 'warn') + ' cal-test');
          } });
          const up = h('button', { type: 'button', class: 'plain icon', text: '↑', 'data-k': `up${i}`, 'aria-label': `Move ${label} up`, title: 'Move up', disabled: i === 0, onclick: () => { [calRows[i - 1], calRows[i]] = [calRows[i], calRows[i - 1]]; draw(`up${i - 1}`); } });
          const down = h('button', { type: 'button', class: 'plain icon', text: '↓', 'data-k': `down${i}`, 'aria-label': `Move ${label} down`, title: 'Move down', disabled: i === calRows.length - 1, onclick: () => { [calRows[i + 1], calRows[i]] = [calRows[i], calRows[i + 1]]; draw(`down${i + 1}`); } });
          const gone = h('button', { type: 'button', class: 'danger', text: 'Remove', 'aria-label': `Remove ${label}`, disabled: calRows.length === 1, onclick: () => { calRows.splice(i, 1); draw('add'); } });
          return h('div', { class: 'cal-edit', role: 'group', 'aria-label': `Calendar ${i + 1}: ${label}` },
            h('input', { type: 'color', class: 'cal-color', value: r.color || CAL_COLORS[i % CAL_COLORS.length], 'aria-label': `Color for ${label}`, title: 'Color', oninput: (e) => { r.color = e.target.value; } }),
            h('input', { type: 'text', class: 'cal-name', maxlength: '60', placeholder: i === 0 ? 'School' : 'Other', 'aria-label': `Name of calendar ${i + 1}`, value: r.name, oninput: (e) => { r.name = e.target.value; } }),
            h('label', { class: 'check cal-on' }, h('input', { type: 'checkbox', checked: r.enabled, 'aria-label': `Show ${label} on the card`, onchange: (e) => { r.enabled = e.target.checked; } }), 'Show'),
            h('input', { type: 'url', class: 'cal-url', maxlength: '2000', placeholder: 'webcal://… or https://….ics', spellcheck: 'false', autocomplete: 'off', 'aria-label': `Address of calendar ${i + 1} (ICS)`, value: r.url, oninput: (e) => { r.url = e.target.value; } }),
            h('div', { class: 'cal-actions' }, test, up, down, gone, result));
        }));
        addBtn.disabled = calRows.length >= MAX_CALS;
        addBtn.title = addBtn.disabled ? `Up to ${MAX_CALS} calendars.` : '';
        if (focusKey) (focusKey === 'add' ? addBtn : box.querySelector(`[data-k="${focusKey}"]`) || addBtn).focus();
      };
      draw();
      inputs.cals = box;
      fields.replaceChildren(
        section('Calendars', [
          h('div', { class: 'row stack' }, box),
          helpLink(block('Add a calendar', 'Up to 8. Paste the “subscribe” or “secret address in iCal format” link from Google Calendar, Outlook, iCloud, Fantastical or Muse. Events from every calendar that is turned on are merged into one list, soonest first, each with its calendar’s color. A color you don’t change follows the calendar’s own. Turn a calendar off to keep it but hide it.', addBtn), 'calendar', 'Where do I find the link?'),
        ], 'Lumen fetches the calendars itself; the new-tab page never goes online. If one calendar can’t be reached, the others still show, with a note on the card.'));
    }
    const renderFields = () => {
      for (const b of types.querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset.type === type));
      note.textContent = '';
      note.className = 'note';
      for (const k of Object.keys(inputs)) delete inputs[k];
      const same = existing?.type === type ? existing : null;
      if (type === 'weather') {
        weatherFields(same);
      } else if (type === 'worldclock') {
        clockFields(same);
      } else if (type === 'calendar') {
        calendarFields();
      } else if (type === 'todoist') {
        todoFields(same);
      } else if (type === 'spotify') {
        spotifyFields(same);
      } else if (type === 'gmail') {
        gmailFields(same);
      } else if (type === 'slack') {
        slackFields(same);
      } else if (type === 'github') {
        githubFields(same);
      } else if (type === 'feed') {
        const presets = ws.feedPresets || [];
        const custom = same && !same.preset;
        inputs.preset = sel('widget-feed', tr('settings.widgets.feed.pick', 'Feed'), [...presets.map((p) => [p.id, p.name]), ['', tr('settings.widgets.feed.custom', 'Custom address…')]], same ? same.preset || '' : presets[0]?.id || '');
        inputs.url = h('input', { type: 'url', id: 'widget-url', placeholder: 'https://example.com/feed.xml', maxlength: '2000', 'aria-label': tr('settings.widgets.feed.url', 'Feed address (RSS or Atom)') });
        inputs.url.value = custom ? same.url : '';
        inputs.count = sel('widget-feed-count', tr('settings.widgets.feed.count', 'Headlines shown'), [3, 5, 8, 10, 12].map((n) => [n, String(n)]), same?.count || 8);
        const urlRow = setting(tr('settings.widgets.feed.url', 'Feed address (RSS or Atom)'), inputs.url, tr('settings.widgets.feed.urlHint', 'Only used with Custom address. Must be https://.'));
        const syncRow = () => { urlRow.hidden = inputs.preset.value !== ''; };
        inputs.preset.addEventListener('change', syncRow);
        syncRow();
        fields.replaceChildren(section('Headlines', [setting(tr('settings.widgets.feed.pick', 'Feed'), inputs.preset), urlRow, setting(tr('settings.widgets.feed.count', 'Headlines shown'), inputs.count)], tr('settings.widgets.feed.pickHint', 'Lumen fetches the feed itself; the new-tab page never goes online. Headlines open in a new tab.')));
      } else if (type === 'muse') {
        museFields(same);
      } else if (type === 'stocks' || type === 'crypto') {
        marketFields(same);
      } else if (type === 'notes') {
        fields.replaceChildren(section('Note', [h('div', { class: 'row' }, h('span', { class: 'note', text: 'Type straight on the card. It saves as you go, stays on this computer and never goes online.' }))]));
      } else if (type === 'applemusic') {
        inputs.mode = segment('widget-applemusic-mode', 'How Apple Music is shown', [['status', 'Status card'], ['web', 'Web player']], same?.mode === 'web' ? 'web' : 'status');
        inputs.art = tog('widget-applemusic-art', 'Album art', same ? same.art !== false : true);
        inputs.app = tog('widget-applemusic-app', 'Also show the Apple Music app', same ? same.app !== false : true, 'When nothing is playing inside Lumen but the Apple Music app on this computer is (iTunes on Windows too), show it, with its own buttons. On a Mac, macOS asks once to let Lumen control Music.');
        const modeRow = block('How to show Apple Music', 'Status card: Apple Music plays inside Lumen, and the card shows what is playing with play, pause, next, previous and seek, your recent plays and playlists, and a search. You sign in on Apple’s site once. Web player: Apple’s own site in the card.', inputs.mode);
        const statusNote = h('p', { class: 'wf-foot', text: 'Apple Music plays in a hidden page inside Lumen (Apple’s own MusicKit), in your normal Lumen session, so the music keeps playing when you leave the new-tab page. Search works without signing in (30-second previews); sign in for your library and full songs. Lumen never sees your Apple ID or password.' });
        const showBox = section('Show', [inputs.art, inputs.app]);
        const syncMode = () => { statusNote.hidden = showBox.hidden = inputs.mode.value !== 'status'; };
        inputs.mode.addEventListener('change', syncMode);
        syncMode();
        fields.replaceChildren(section('Mode', [modeRow]), statusNote, showBox);
      } else if (type === 'files') {
        fields.replaceChildren(section(tr('settings.files.group', 'Files'), [h('div', { class: 'row' }, h('span', { class: 'note', text: tr('widgets.files.desc', 'Shows the files and folders you pin and the ones you opened lately. Click one to open it. It stays on this computer; Lumen keeps only names and places, never what is inside.') }))]));
      } else if (type === 'routines') {
        fields.replaceChildren(section('Routines', [h('div', { class: 'row' }, h('span', { class: 'note', text: 'Shows what your routines run next and what they did last. It updates by itself and uses only what Lumen already knows on this computer: nothing is sent anywhere.' }))]));
      } else if (type === 'aistatus') {
        fields.replaceChildren(section('AI status', [h('div', { class: 'row' }, h('span', { class: 'note', text: 'Shows which of your AIs are ready, working or at a limit. It updates by itself and uses only what Lumen already knows on this computer: nothing is sent anywhere.' }))]));
      } else if (type === 'countdown') {
        const cd = same?.cd || {};
        inputs.label = h('input', { type: 'text', id: 'widget-cd-label', maxlength: '60', placeholder: 'Vacation', 'aria-label': 'What it counts to', value: cd.label || '' });
        inputs.date = h('input', { type: 'date', id: 'widget-cd-date', 'aria-label': 'Date', value: cd.date || '' });
        inputs.time = h('input', { type: 'time', id: 'widget-cd-time', 'aria-label': 'Time (optional)', value: cd.time || '' });
        fields.replaceChildren(section('Countdown', [setting('Name', inputs.label, 'Shown under the number, like “days until Vacation”.'), setting('Date', inputs.date), setting('Time', inputs.time, 'Optional. With a time, the last day counts down in hours, minutes and seconds.')], 'Counted on this computer; nothing goes online.'));
      } else if (type === 'timer') {
        const tm = same?.tm || {};
        inputs.mode = sel('widget-tm-mode', 'Kind', [['pomodoro', 'Pomodoro (focus, then a break)'], ['timer', 'Plain timer']], tm.pomodoro === false ? 'timer' : 'pomodoro');
        inputs.work = h('input', { type: 'number', id: 'widget-tm-work', min: '1', max: '180', step: '1', value: String(tm.work || 25), 'aria-label': 'Minutes' });
        inputs.rest = h('input', { type: 'number', id: 'widget-tm-rest', min: '1', max: '60', step: '1', value: String(tm.rest || 5), 'aria-label': 'Break minutes' });
        const restRow = setting('Break minutes', inputs.rest);
        const sync = () => { restRow.hidden = inputs.mode.value !== 'pomodoro'; };
        inputs.mode.addEventListener('change', sync);
        sync();
        fields.replaceChildren(section('Timer', [setting('Kind', inputs.mode), setting('Minutes', inputs.work, 'How long a focus session (or the timer) lasts.'), restRow], 'It keeps running while the new-tab page is closed: it counts to a moment, not in the page.'));
      } else if (type === 'custom') {
        const examples = ws.recipeExamples || [];
        inputs.recipe = h('textarea', { id: 'widget-recipe', rows: '12', spellcheck: 'false', class: 'code', 'aria-label': 'Recipe (JSON)', placeholder: '{ "name": "…", "url": "https://…", "view": "stats", "stats": [ { "label": "…", "path": "…" } ] }' });
        inputs.recipe.value = same?.recipe ? JSON.stringify(same.recipe, null, 2) : examples[0] ? JSON.stringify(examples[0], null, 2) : '';
        const pickers = h('div', { class: 'seg' }, examples.map((ex) => h('button', { type: 'button', text: ex.name, onclick: () => { inputs.recipe.value = JSON.stringify(ex, null, 2); inputs.recipe.dispatchEvent(new Event('input', { bubbles: true })); } })));
        fields.replaceChildren(section('Recipe', [
          block('Start from an example', null, pickers),
          block('Recipe (JSON)', 'One https address that answers JSON, and what to show from it: "stats" (up to 6 numbers or words, each a path like rates.EUR) or a "list" (a path to an array, and each item’s title, detail and link). Test checks it against the real answer. The format is in docs/custom-widgets.md, so recipes can be shared as plain text.', inputs.recipe),
        ], 'Lumen fetches the address itself, without your cookies, and shows only text from it: a recipe can’t run code.'));
      } else if (type === 'tradingview') {
        const tv = same?.tv || {};
        inputs.symbol = h('input', { type: 'text', id: 'widget-tv-symbol', maxlength: '52', spellcheck: 'false', autocomplete: 'off', placeholder: 'NASDAQ:AAPL', 'aria-label': 'Symbol', value: tv.view === 'watchlist' ? '' : tv.symbol || '' });
        inputs.view = sel('widget-tv-view', 'Style', [['chart', 'Full chart'], ['mini', 'Mini chart'], ['watchlist', 'Watchlist']], tv.view || 'chart');
        inputs.interval = sel('widget-tv-interval', 'Interval', [['1', '1 minute'], ['5', '5 minutes'], ['15', '15 minutes'], ['30', '30 minutes'], ['60', '1 hour'], ['240', '4 hours'], ['D', '1 day'], ['W', '1 week'], ['M', '1 month']], tv.interval || 'D');
        inputs.theme = sel('widget-tv-theme', 'Theme', [['auto', 'Follow light and dark mode'], ['light', 'Light'], ['dark', 'Dark']], tv.theme || 'auto');
        // Watchlist: the symbols as TradingView's own "Export list" writes them, one "###Name" line per section.
        inputs.symbols = h('textarea', { id: 'widget-tv-symbols', rows: '8', spellcheck: 'false', class: 'code', 'aria-label': 'Symbols', placeholder: '###Indices\nSPCFD:SPX\nTVC:NDQ\n###Stocks\nNASDAQ:AAPL\nNASDAQ:TSLA' });
        inputs.symbols.value = Array.isArray(tv.symbols) ? tv.symbols.join('\n') : '';
        inputs.chart = h('input', { type: 'checkbox', class: 'switch', id: 'widget-tv-chart', role: 'switch', 'aria-label': 'Chart on top', checked: tv.chart === true });
        inputs.sync = h('input', { type: 'checkbox', class: 'switch', id: 'widget-tv-sync', role: 'switch', 'aria-label': 'Keep in sync with TradingView', checked: tv.sync !== false });
        let linked = tv.list || null; // { id, name } of the account list these symbols came from
        inputs.tvLinked = () => linked;
        const lists = h('select', { id: 'widget-tv-lists', 'aria-label': 'Your TradingView watchlists', hidden: true });
        const tvNote = h('span', { class: 'note', role: 'status', id: 'widget-tv-note', text: linked ? `From “${linked.name}” in your TradingView account.` : '' });
        let got = [];
        let filling = false; // the import writing the box, not the person typing in it
        const use = (l) => {
          linked = l ? { id: l.id, name: l.name } : null;
          if (l) inputs.symbols.value = l.symbols.join('\n');
          flash(tvNote, l ? `${l.count} symbols from “${l.name}”.` : '', 'ok');
          filling = true;
          inputs.symbols.dispatchEvent(new Event('input', { bubbles: true })); // autosave sees the change
          filling = false;
        };
        lists.addEventListener('change', () => use(got.find((l) => String(l.id) === lists.value)));
        const signIn = h('button', { type: 'button', id: 'widget-tv-signin', text: 'Sign in to TradingView', hidden: true, onclick: () => S.openUrl('https://www.tradingview.com/accounts/signin/') });
        const load = h('button', { type: 'button', id: 'widget-tv-import', text: 'Import from TradingView', onclick: async () => {
          load.disabled = true;
          flash(tvNote, 'Reading your TradingView watchlists…', '');
          try {
            const r = await S.widgets.tvLists();
            got = r.lists || [];
            signIn.hidden = r.signedIn;
            if (!r.signedIn) { lists.hidden = true; flash(tvNote, 'You’re not signed in to TradingView in Lumen. Sign in, then press Import again.', 'err'); return; }
            if (!got.length) { lists.hidden = true; flash(tvNote, 'Your TradingView account has no watchlists with symbols yet.', 'err'); return; }
            lists.replaceChildren(...got.map((l) => h('option', { value: String(l.id), text: `${l.name} (${l.count})` })));
            lists.hidden = got.length < 2;
            const pickOne = got.find((l) => linked && l.id === linked.id) || got.find((l) => l.active) || got[0];
            lists.value = String(pickOne.id);
            use(pickOne);
          } catch (err) { flash(tvNote, clean(err), 'err'); } finally { load.disabled = false; }
        } });
        // Typing over an imported list unlinks it: the card then shows exactly what's typed.
        inputs.symbols.addEventListener('input', () => { if (!filling && linked) { linked = null; flash(tvNote, 'Edited here, so it no longer syncs with TradingView. Import again to link it.', ''); } });
        const symbolRow = block('Symbol', 'As TradingView writes it: NASDAQ:AAPL, NYSE:SPY, BINANCE:BTCUSDT, FX:EURUSD, or just AAPL. You can also change it on the chart itself.', inputs.symbol);
        const listRows = [
          block('Symbols', 'One per line or separated by commas, up to 60. A line like ###Tech starts a section (each section is a tab). You can paste the .txt from TradingView’s “Export list”, or import a list straight from your account.', inputs.symbols, h('div', { class: 'sp-actions' }, load, lists, signIn), tvNote),
          setting('Keep in sync', inputs.sync, 'For an imported list: Lumen reads it from your TradingView account every 15 minutes, so symbols you add or remove there show up here.'),
          setting('Chart on top', inputs.chart, 'A chart of the row you pick above the list. Off, it’s just the list, like TradingView’s home-screen widget.'),
        ];
        const intervalRow = setting('Interval', inputs.interval, 'The bar size the full chart opens with (the mini chart and the watchlist pick a date range near it).');
        const syncView = () => { const w = inputs.view.value === 'watchlist'; symbolRow.hidden = w; for (const r of listRows) r.hidden = !w; };
        inputs.view.addEventListener('change', syncView);
        fields.replaceChildren(
          section('Chart', [
            symbolRow, ...listRows,
            setting('Style', inputs.view, 'The full chart has TradingView’s tools and date ranges; the mini chart is a small price line; the watchlist is rows of symbols with price and change.'),
            intervalRow,
            setting('Theme', inputs.theme),
          ], 'No key. The chart is TradingView’s own page in a frame: TradingView sees that you opened it, and its quotes come under TradingView’s terms. Importing reads only your watchlists’ names and symbols, with your TradingView sign-in in Lumen. Not investment advice.'));
        syncView();
      } else {
        inputs.url = h('input', { type: 'url', id: 'widget-url', placeholder: 'https://…', 'aria-label': 'Web page address' });
        inputs.url.value = same?.url || '';
        inputs.height = segment('widget-height', 'Card height', WIDGET_HEIGHTS, same?.height || 'medium');
        fields.replaceChildren(section('Page', [setting('Address', inputs.url, 'Any https page, like a dashboard or your Muse board. Sites that refuse to be shown in a frame get an Open button instead.'), setting('Height', inputs.height)]));
      }
    };
    const width = h('select', { id: 'widget-span', 'aria-label': 'Card width' }, WIDGET_SPANS.map(([v, t]) => h('option', { value: v, text: t })));
    const syncWidth = () => { width.value = String(existing?.type === type ? existing.span : type === 'embed' ? 6 : 3); };
    const val = (c) => c?.querySelector?.('input')?.checked;
    const same0 = () => (existing?.type === type ? existing : null); // Notes: editing the card's title keeps the text
    const input = () => {
      const base = { type, title: title.value, span: width.value, colors: colors.value };
      if (type === 'weather') {
        return { ...base, city: inputs.city?.value, units: inputs.units.value, wx: { places, units: inputs.units.value, wind: inputs.wind.value, clock: inputs.clock.value, days: Number(inputs.days.value), hours: Number(inputs.hours.value), view: inputs.view.value, show: Object.fromEntries(Object.entries(inputs.show).map(([k, c]) => [k, val(c)])) } };
      }
      if (type === 'worldclock') {
        return { ...base, city: inputs.city?.value, wc: { places: clockPlaces, clock: inputs.clock.value, seconds: val(inputs.seconds), show: Object.fromEntries(Object.entries(inputs.show).map(([k, c]) => [k, val(c)])) } };
      }
      if (type === 'muse') return { ...base, token: inputs.token.value, muse: { prompt: inputs.prompt.value, model: inputs.model.value, search: val(inputs.search) } };
      if (type === 'todoist') {
        const p = inputs.project.selectedOptions[0];
        const q = inputs.quickProject.selectedOptions[0];
        return { ...base, token: inputs.token.value, todo: {
          source: inputs.source.value, days: Number(inputs.days.value), projectId: inputs.project.value, projectName: p?.value ? p.textContent : '', label: inputs.label.value, query: inputs.query.value,
          group: inputs.group.value, sort: inputs.sort.value, density: inputs.density.value, max: Number(inputs.max.value), fields: Object.fromEntries(Object.entries(inputs.fields).map(([k, c]) => [k, val(c)])),
          showDone: val(inputs.showDone), overdueRed: val(inputs.overdueRed), showCount: val(inputs.showCount), quick: inputs.quick.value, quickProjectId: q?.value || '',
        } };
      }
      if (type === 'spotify') return { ...base, mode: inputs.mode.value, clientId: inputs.clientId.value, art: val(inputs.art) };
      if (type === 'applemusic') return { ...base, mode: inputs.mode.value, art: val(inputs.art), app: val(inputs.app) };
      if (type === 'gmail') {
        const own = inputs.mode.value === 'oauth';
        return { ...base, mode: own ? 'oauth' : 'google', account: Number(inputs.account.value) || 0, clientId: own ? inputs.clientId.value : '', clientSecret: own ? inputs.clientSecret.value : '', count: Number(inputs.count.value), snippets: val(inputs.snippets) };
      }
      if (type === 'slack') {
        return { ...base, token: inputs.token.value, slack: { channels: [...inputs.slackPicked].map(([id, name]) => ({ id, name })), dms: val(inputs.dms), mentions: val(inputs.mentions), count: Number(inputs.count.value) } };
      }
      if (type === 'github') {
        return { ...base, token: inputs.token.value, gh: { reviews: val(inputs.reviews), assigned: val(inputs.assigned), notifications: val(inputs.notifications), hideDrafts: val(inputs.hideDrafts), max: Number(inputs.max.value) } };
      }
      if (type === 'calendar') return { ...base, cals: calRows.map((r) => ({ name: r.name, url: r.url, color: r.color, enabled: r.enabled })) };
      if (type === 'feed') return { ...base, feed: inputs.preset.value, url: inputs.url.value, count: Number(inputs.count.value) };
      if (type === 'stocks' || type === 'crypto') {
        return { ...base, token: inputs.token.value, mk: { [type === 'crypto' ? 'coins' : 'symbols']: inputs.list.value, startCash: Number(inputs.startCash.value) } };
      }
      if (type === 'notes') return { ...base, note: same0()?.note };
      if (type === 'countdown') return { ...base, cd: { label: inputs.label.value, date: inputs.date.value, time: inputs.time.value } };
      if (type === 'timer') return { ...base, tm: { pomodoro: inputs.mode.value === 'pomodoro', work: Number(inputs.work.value), rest: Number(inputs.rest.value) } };
      if (type === 'custom') return { ...base, recipe: inputs.recipe.value };
      if (type === 'tradingview') {
        const tv = { symbol: inputs.symbol.value, view: inputs.view.value, interval: inputs.interval.value, theme: inputs.theme.value };
        if (tv.view === 'watchlist') Object.assign(tv, { symbols: inputs.symbols.value, chart: inputs.chart.checked, list: inputs.tvLinked() || undefined, sync: inputs.sync.checked });
        return { ...base, tv };
      }
      return { ...base, url: inputs.url?.value, height: inputs.height?.value };
    };
    // Disable every button while a check or save runs, and put back exactly the ones that were already off.
    const busy = (on) => {
      for (const b of form.querySelectorAll('button')) {
        if (on) { b.dataset.wasOff = b.disabled ? '1' : ''; b.disabled = true; } else { b.disabled = b.dataset.wasOff === '1'; delete b.dataset.wasOff; }
      }
    };
    const check = h('button', { id: 'widget-check', text: 'Test', title: 'Try these settings without saving', onclick: async () => {
      busy(true);
      note.textContent = 'Testing…';
      note.className = 'note';
      const r = await S.widgets.test(input()).catch((err) => ({ ok: false, error: true, message: err.message }));
      busy(false);
      flash(note, r.message, r.ok ? 'ok' : r.error ? 'err' : 'warn');
    } });
    const save = h('button', { class: 'primary', id: 'widget-save', text: existing ? 'Save' : 'Add to page', onclick: async () => {
      busy(true);
      note.textContent = 'Saving…';
      note.className = 'note';
      try {
        const r = await S.widgets.save(input(), existing?.id || null);
        ws = r.state;
        closeForm();
        flash(listNote, /^Saved/i.test(r.message || '') ? r.message : `Saved. ${r.message || ''}`.trim(), 'ok');
      } catch (err) {
        busy(false);
        flash(note, clean(err), 'err');
      }
    } });
    // Picking a kind: its name and what it does, one row each (the settings for it appear below).
    const types = h('div', { class: 'seg type-list', role: 'radiogroup', 'aria-label': 'Kind of widget' },
      [...ws.types].filter((t) => !SERVICE_TYPES.has(t.type) || t.type === initialType).sort((a, b) => WS.ORDER.indexOf(a.type) - WS.ORDER.indexOf(b.type)).map((t) => h('button', { type: 'button', role: 'radio', 'data-type': t.type, onclick: () => { type = t.type; renderFields(); syncWidth(); } },
        widgetIcon(t.type), h('span', { class: 'type-text' }, h('span', { class: 'type-name', text: WS.kindName(t.type) }), h('span', { class: 'type-hint', text: WS.kindHint(t.type) })))));
    let removeArmed = null;
    const removeBtn = existing ? h('button', { class: 'danger', id: 'widget-remove', text: 'Remove widget', onclick: async () => {
      if (!removeArmed) { removeBtn.textContent = 'Click again to remove'; removeArmed = setTimeout(() => { removeArmed = null; removeBtn.textContent = 'Remove widget'; }, 3500); return; }
      clearTimeout(removeArmed);
      ws = await S.widgets.remove(existing.id);
      closeForm();
      flash(listNote, `${existing.title} removed.`, 'ok');
    } }) : null;
    const fromService = SERVICE_TYPES.has(type); // (a service's card: how it looks and what it shows; its sign-in is in Apps and connections)
    const backName = formReturn ? WS.kindName(type) : 'Widgets';
    const back = h('button', { class: 'back', type: 'button', 'aria-label': `Back to ${backName}`, onclick: () => requestClose() }, h('span', { class: 'chev', 'aria-hidden': 'true' }), backName);
    const leave = h('div', { class: 'leave-bar', role: 'alertdialog', 'aria-label': 'Unsaved changes', hidden: '' },
      h('span', { class: 'grow', text: existing ? 'These changes couldn’t be saved yet.' : 'This widget isn’t on your page yet.' }),
      h('button', { class: 'primary', text: existing ? 'Try saving again' : 'Add to page', onclick: () => { leave.hidden = true; save.click(); } }),
      h('button', { class: 'danger', text: 'Discard', onclick: () => closeForm() }),
      h('button', { text: 'Keep editing', onclick: () => { leave.hidden = true; } }));
    const form = h('div', { class: `widget-form${fromService ? ' service' : ''}`, id: 'widget-form' },
      h('div', { class: 'subhead' }, back),
      h('div', { class: 'widget-head' }, existing ? widgetIcon(existing.type) : null, h('div', { class: 'grow' },
        h('h2', { class: 'sub-label', text: existing ? `Edit ${existing.title}` : 'New widget' }),
        h('span', { class: 'note', text: existing ? `${WS.kindName(existing.type)} · ${WS.widgetSummary(existing, ws)}` : 'Pick what to show, then set it up.' }))),
      // The new-tab page's Add widget sent us here for a kind that needs a key or a sign-in: say what to paste, and where to get it.
      !existing && initialType && WS.setupNote(initialType) ? h('p', { class: 'note wf-setup-note', id: 'widget-setup-note', role: 'status', text: `Setting up ${WS.kindName(initialType)}. ${WS.setupNote(initialType)}` }) : null,
      existing || initialType ? null : section('Choose a widget', [h('div', { class: 'row stack' }, types)]),
      fromService ? h('p', { class: 'note wf-service-note' }, 'This is how the card looks and what it shows. The account is on ', h('button', { type: 'button', class: 'linkish', id: 'widget-open-service', text: `${APP_OF_TYPE[type] ? (serviceFor(type)?.name || type) : type} in Apps and connections`, onclick: () => { location.hash = `#app-${APP_OF_TYPE[type]}`; } }), '.') : null,
      fields,
      section('Card', [
        setting('Title', title, 'Shown at the top of the card. Leave empty to use the widget’s name.'),
        setting('Width', width, 'You can also drag its edges in Edit layout on the new-tab page.'),
        setting('Card colors', colors, 'Default, or tinted from your accent color and background. Colors inside the card, like priorities, stay.'),
      ]),
      removeBtn ? section(null, [h('div', { class: 'row' }, h('div', { class: 'text' }, h('span', { class: 'label', text: 'Remove this widget' }), h('span', { class: 'desc', text: 'Takes it off the new-tab page. Any saved token stays until you sign out of the service.' })), removeBtn)]) : null,
      h('div', { class: 'widget-buttons' }, note, h('span', { class: 'grow' }), h('button', { text: 'Cancel', onclick: () => requestClose() }), check, save), leave);
    if (opts.accountOnly) { // the sign-in part of a card's editor, shown by its service's page in Apps and connections (Slack's guided setup)
      renderFields();
      return { nodes: [...fields.querySelectorAll(':scope > .wf-account, :scope > .wf-advanced')], note };
    }
    formHost.replaceChildren(form);
    renderFields();
    syncWidth();
    // ---- autosave (a widget already on the page) and the unsaved-changes prompt ----
    // What the form would save, as text: changed means different from what was last saved (or opened).
    const snapshot = () => { try { return JSON.stringify({ type, ...input() }); } catch { return ''; } };
    let baseline = snapshot();
    const dirty = () => snapshot() !== baseline;
    let autoTimer = null;
    let autoRun = null; // the save in flight
    const autoSave = () => {
      clearTimeout(autoTimer);
      autoTimer = null;
      if (!existing || !dirty()) return Promise.resolve(true);
      if (autoRun) return autoRun.then(() => autoSave());
      const sent = snapshot();
      note.textContent = 'Saving…';
      note.className = 'note';
      autoRun = S.widgets.save(input(), existing.id).then((r) => {
        ws = r.state;
        baseline = sent;
        existing = ws.widgets.find((x) => x.id === existing.id) || existing;
        renderList();
        flash(note, 'Saved automatically.', 'ok');
        return true;
      }, (err) => { flash(note, `Not saved yet: ${clean(err)}`, 'err'); return false; }).finally(() => { autoRun = null; });
      return autoRun;
    };
    const later = (ms) => { if (!existing) return; clearTimeout(autoTimer); autoTimer = setTimeout(autoSave, ms); };
    // Typing waits a moment; a picked option or a switch saves at once. Keys and secrets save when you leave the field,
    // so a half-pasted key is never sent to the service.
    form.addEventListener('input', (e) => { if (e.target.type !== 'password') later(1000); });
    form.addEventListener('change', () => later(250));
    form.addEventListener('click', (e) => { if (e.target.closest('button') && !e.target.closest('.widget-buttons, .leave-bar, .subhead')) later(600); }); // added or removed places, example recipes
    formGuard = () => dirty();
    // Leaving with changes that aren't saved: save them, throw them away, or stay.
    async function requestClose() {
      if (existing && dirty()) { if (await autoSave()) { closeForm(); flash(listNote, 'Saved.', 'ok'); return; } }
      if (!dirty()) { closeForm(); return; }
      leave.hidden = false;
      leave.querySelector('button')?.focus();
    }
    renderList();
    if (!existing) (inputs.city || inputs.url || inputs.cals?.querySelector('.cal-url') || inputs.list || inputs.symbol || inputs.label || inputs.recipe || inputs.token || inputs.clientId)?.focus();
    window.scrollTo?.({ top: 0 });
  }

  const reset = h('button', { id: 'widget-reset', text: 'Reset layout', title: 'Every widget its default size, packed in order, and every section back in the center', onclick: async () => { ws = await S.widgets.resetLayout(); renderList(); flash(listNote, 'Layout reset.', 'ok'); } });
  const home = h('div', { class: 'widget-home' },
    h('div', { class: 'group' }, h('h2', { class: 'group-title', text: 'On your new tab page' }), list, h('p', { class: 'group-foot' }, listNote)),
    h('div', { class: 'group' }, h('h2', { class: 'group-title', text: 'Add a widget' }), catalog, h('p', { class: 'group-foot', text: 'Widgets show a service; they never hold its sign-in. Connect a service under Apps and connections first.' })),
    h('div', { class: 'group' }, h('h2', { class: 'group-title', text: 'Layout' }), h('div', { class: 'card' }, row(tr('settings.row.resetLayout', 'Reset layout'), tr('settings.row.everyWidgetBackTo', 'Every widget back to its default size, packed in order. To move or resize cards, use Edit layout on the new-tab page.'), reset))));
  card.el.append(home, formHost);
  renderList();
  // A service connected or disconnected elsewhere (its page, a sign-in tab): the offers and the greyed widgets follow.
  const refreshAll = async () => {
    try { [ws, conns] = await Promise.all([S.widgets.state(), S.ai.connectors.list().then((d) => d.connectors)]); } catch { return; }
    if (!formHost.firstChild) renderList();
  };
  S.widgets.onChanged?.(() => { refreshAll(); });
  window.addEventListener('hashchange', () => { if (location.hash === '#widgets') refreshAll(); });
  window.addEventListener('focus', () => { if (!document.hidden && !card.pane?.hidden) refreshAll(); });
  // A card's gear on the new-tab page opens that widget's editor; its Add widget picker opens the form for a new one.
  // Returns whether it opened one (the page was built with a request pending, or Settings was already open and was told).
  const applyEdit = (state) => {
    const target = state.edit && state.widgets.find((w) => w.id === state.edit);
    let goto = 'widgets';
    if (target) { formReturn = null; openForm(target); }
    else if (state.create && state.types.some((t) => t.type === state.create)) {
      if (serviceFor(state.create) && !serviceFor(state.create).on) goto = `app-${APP_OF_TYPE[state.create]}`; // (a service that is not connected: its page first)
      else openForm(null, state.create);
    } else return false;
    forceRoute = goto;
    applyEdit.goto = goto;
    return true;
  };
  // The service pages open a card's editor (Card options) and come back (settings-apps.js).
  window.__cards = {
    edit: (w, returnHash) => { formReturn = returnHash || null; openForm(w); location.hash = '#widgets'; },
    create: (type, returnHash) => { formReturn = returnHash || null; openForm(null, type); location.hash = '#widgets'; },
    accountPanel: (type) => openForm(null, type, { accountOnly: true }), // (settings-apps.js shows it on the service's page)
  };
  applyEdit(ws);
  // Settings already open: the new-tab page's gear sends this instead of reloading the tab (and the tab is reused, never duplicated).
  S.widgets.onEdit?.(async () => {
    const fresh = await S.widgets.state().catch(() => null);
    if (!fresh) return;
    ws = fresh;
    renderList();
    if (!applyEdit(fresh)) return;
    if (location.hash === `#${applyEdit.goto}`) route(); else location.hash = `#${applyEdit.goto}`; // (hashchange routes)
    const form = applyEdit.goto === 'widgets' && formHost.firstElementChild;
    if (form) { form.classList.remove('flash-target'); void form.offsetWidth; form.classList.add('flash-target'); setTimeout(() => form.classList.remove('flash-target'), 1800); }
  });
  window.__widgetEditRoute = { applyEdit }; // (the units drive this)
}
function alertLine(host, text) {
  host.querySelector('.note.error')?.remove();
  host.append(h('span', { class: 'note error', role: 'alert', text }));
}

// General's first list: the few things people actually change. Theme here is the same setting as Appearance → Theme (a shortcut: left out of search so
// it is not found twice); the search engine and what to open on startup live only here; the AI and the apps are rows with their current value.
async function buildQuick(card) {
  const engines = await S.ai.searchEngines();
  const theme = select('theme', tr('settings.quick.theme', 'Theme'), tr('settings.row.lumenAndTheWebsites', 'Lumen and the websites you visit follow this (websites see it as prefers-color-scheme). Open Google results reload to match.'), [['system', tr('settings.theme.system', 'System')], ['light', tr('settings.theme.light', 'Light')], ['dark', tr('settings.theme.dark', 'Dark')]], { id: 'pref-theme-quick' });
  theme.dataset.nosearch = '1'; // (Appearance has the real row)
  const engine = h('select', { id: 'pref-searchEngine', 'aria-label': tr('settings.search.label', 'Search engine'), onchange: (e) => S.ai.setSearchEngine(e.target.value) },
    engines.searchEngines.map((e) => h('option', { value: e.id, text: e.label, selected: e.id === engines.searchEngine })));
  const engineRow = withKeywords(row(tr('settings.search.label', 'Search engine'), tr('settings.search.desc', 'What the address bar and the new tab page search with. Also used by “Search for…” in the right-click menu.'), engine), 'default search engine google bing duckduckgo brave ecosia yahoo address bar omnibox');

  // Search keywords: a short table of the user's own (name, keyword, address with %s). "yt cats" or "!yt cats" in the address bar searches that site (browser/bangs.js).
  const kwList = h('div', { class: 'list', id: 'keyword-list' });
  const kwName = h('input', { type: 'text', id: 'keyword-name', class: 'grow', placeholder: tr('settings.keywords.name', 'Name'), 'aria-label': tr('settings.keywords.name', 'Name'), maxlength: '40' });
  const kwKey = h('input', { type: 'text', id: 'keyword-key', placeholder: tr('settings.keywords.keyword', 'Keyword'), 'aria-label': tr('settings.keywords.keyword', 'Keyword'), maxlength: '17', spellcheck: 'false', autocapitalize: 'off' });
  const kwUrl = h('input', { type: 'text', id: 'keyword-url', class: 'grow', inputmode: 'url', placeholder: 'https://example.com/search?q=%s', 'aria-label': tr('settings.keywords.url', 'Address with %s'), spellcheck: 'false' });
  kwName.style.flex = '1 1 120px'; kwUrl.style.flex = '3 1 280px'; kwUrl.style.minWidth = '0';
  const kwNote = h('span', { class: 'note', id: 'keyword-status', role: 'status' });
  let kwEditing = null;
  const kwSaved = () => st.prefs.searchKeywords || [];
  const kwAdd = h('button', { id: 'keyword-add', text: tr('settings.keywords.add', 'Add keyword'), onclick: () => addKeyword() });
  const kwClear = () => { kwName.value = ''; kwKey.value = ''; kwUrl.value = ''; kwEditing = null; kwAdd.textContent = tr('settings.keywords.add', 'Add keyword'); };
  const renderKeywords = () => kwList.replaceChildren(...kwSaved().map((k) => h('div', { class: 'item' },
    h('span', { class: 'mono', text: k.keyword }),
    h('span', { class: 'grow', text: `${k.name} · ${k.url}`, title: k.url }),
    h('button', { text: tr('settings.keywords.edit', 'Edit'), 'aria-label': `${tr('settings.keywords.edit', 'Edit')} ${k.keyword}`, onclick: () => { kwName.value = k.name; kwKey.value = k.keyword; kwUrl.value = k.url; kwEditing = k.keyword; kwAdd.textContent = tr('settings.keywords.save', 'Save keyword'); kwNote.textContent = ''; kwKey.focus(); } }),
    h('button', { text: tr('settings.remove', 'Remove'), 'aria-label': `${tr('settings.remove', 'Remove')} ${k.keyword}`, onclick: async () => { await save('searchKeywords', kwSaved().filter((x) => x.keyword !== k.keyword)); if (kwEditing === k.keyword) kwClear(); renderKeywords(); } }))));
  async function addKeyword() {
    const keyword = kwKey.value.trim().replace(/^!/, '').toLowerCase();
    const url = kwUrl.value.trim();
    let ok = false;
    try { ok = new URL(url.replace(/%s/g, 'x')).protocol === 'https:'; } catch {}
    if (!/^[a-z0-9_-]{1,16}$/.test(keyword)) { flash(kwNote, tr('settings.keywords.badKeyword', 'A keyword is 1 to 16 letters, numbers, - or _.'), 'err'); return; }
    if (!ok) { flash(kwNote, tr('settings.keywords.badUrl', 'The address must start with https://.'), 'err'); return; }
    if (!url.includes('%s')) { flash(kwNote, tr('settings.keywords.noPercent', 'Put %s in the address where the search words go.'), 'err'); return; }
    if (keyword !== kwEditing && kwSaved().some((k) => k.keyword === keyword)) { flash(kwNote, tr('settings.keywords.taken', 'That keyword is already in the list.'), 'err'); return; }
    const entry = { name: kwName.value.trim() || keyword, keyword, url };
    const list = kwEditing ? kwSaved().map((k) => (k.keyword === kwEditing ? entry : k)) : [...kwSaved(), entry];
    if (!await save('searchKeywords', list)) return;
    kwClear(); kwNote.textContent = '';
    renderKeywords();
  }
  for (const input of [kwName, kwKey, kwUrl]) {
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !isImeEnter(e)) { e.preventDefault(); addKeyword(); } });
    input.addEventListener('input', () => { kwNote.textContent = ''; });
  }
  renderKeywords();
  const keywordsRow = withKeywords(stackRow(tr('settings.keywords.label', 'Search keywords'), tr('settings.keywords.desc', 'Your own shortcuts for searching a site from the address bar: type the keyword, then your words ("yt cats" or "!yt cats"). Lumen already knows about 30 sites with "!": !w for Wikipedia, !yt for YouTube, !gh for GitHub. A keyword of yours beats a built-in one with the same name. Not used in the AI’s own searches.'), kwList,
    h('div', { class: 'controls' }, kwName, kwKey, kwUrl, kwAdd, h('button', { text: tr('settings.keywords.clear', 'Clear'), onclick: () => { kwClear(); kwNote.textContent = ''; } }), kwNote)), 'search keywords bangs shortcuts custom search engine yt wikipedia address bar omnibox site search');
  keywordsRow.id = 'row-searchKeywords';

  // On startup: one choice; the list of pages shows only when it is “A specific page or set of pages”.
  const list = h('div', { class: 'list', id: 'startup-pages' });
  const input = h('input', { type: 'text', inputmode: 'url', class: 'grow', id: 'startup-add', placeholder: 'example.com', 'aria-label': tr('settings.startup.addPage', 'Page to open on startup') });
  const renderPages = () => list.replaceChildren(...st.prefs.startupPages.map((url, i) => h('div', { class: 'item' },
    h('span', { class: 'grow mono', text: url }),
    h('button', { text: tr('settings.remove', 'Remove'), 'aria-label': `${tr('settings.remove', 'Remove')} ${url}`, onclick: async () => { await save('startupPages', st.prefs.startupPages.filter((_, j) => j !== i)); renderPages(); } }))));
  renderPages();
  const addNote = h('span', { class: 'note', id: 'startup-add-status', role: 'status' });
  // A bare "example.com" is fine (https:// is added); anything that isn't a web address says so instead of doing nothing.
  const addPage = async () => {
    let url = input.value.trim();
    if (!url) { flash(addNote, 'Type the address of a page first.', 'err'); return; }
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = `https://${url}`;
    let ok = false;
    try { const u = new URL(url); ok = /^https?:$/.test(u.protocol) && (u.hostname.includes('.') || u.hostname === 'localhost'); } catch {}
    if (!ok) { flash(addNote, 'That isn’t a web address. Try something like example.com.', 'err'); return; }
    if (st.prefs.startupPages.includes(url)) { flash(addNote, 'That page is already in the list.', 'err'); return; }
    await save('startupPages', [...st.prefs.startupPages, url]);
    input.value = '';
    addNote.textContent = '';
    renderPages();
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !isImeEnter(e)) { e.preventDefault(); addPage(); } });
  input.addEventListener('input', () => { addNote.textContent = ''; });
  const pagesRow = stackRow(tr('settings.startup.pages', 'Pages to open'), null, list, h('div', { class: 'controls' }, input, h('button', { text: tr('settings.startup.add', 'Add page'), onclick: addPage }), addNote));
  pagesRow.classList.add('sub-row');
  const startup = select('startup', tr('settings.startup.label', 'On startup'), tr('settings.startup.desc', 'What Lumen opens when it starts.'),
    [['restore', tr('settings.startup.restore', 'Continue where you left off')], ['newtab', tr('settings.startup.newtab', 'Open the New Tab page')], ['pages', tr('settings.startup.pages.choice', 'Open specific pages')]],
    { id: 'startup-select', after: (v) => { pagesRow.hidden = v !== 'pages'; } });
  pagesRow.hidden = st.prefs.startup !== 'pages';

  // The AI and the apps: where they are, and how they stand now.
  const aiLink = linkRow(tr('settings.quick.ai', 'Default AI'), { href: '#ai', more: 'model assistant default ai claude openai grok gemini choose' });
  aiLink.dataset.nosearch = '1';
  const appsLink = linkRow(tr('settings.quick.apps', 'Apps and connections'), { href: '#apps', more: 'connect sign in gmail calendar github todoist services widgets' });
  appsLink.dataset.nosearch = '1';
  card.append(theme, engineRow, keywordsRow, startup, pagesRow, aiLink, appsLink);
  later(() => S.ai.get()).then((ai) => {
    const name = (id) => ai.models.find((m) => m.id === id)?.label || '';
    aiLink.setValue(ai.models.length ? name(ai.model) || tr('settings.quick.aiAuto', 'Auto') : tr('settings.quick.aiNone', 'Not connected'));
  }).catch(() => {});
  S.ai.onModelsUpdated?.(() => S.ai.get().then((ai) => { aiLink.setValue(ai.models.find((m) => m.id === ai.model)?.label || ''); }).catch(() => {}));
  later(() => S.ai.connectors.list()).then((data) => {
    const on = data.connectors.filter((c) => c.status !== 'off').length;
    appsLink.setValue(on ? tr(on === 1 ? 'settings.quick.apps.one' : 'settings.quick.apps.other', on === 1 ? '{n} connected' : '{n} connected', { n: on }) : tr('settings.quick.apps.none', 'None connected'));
  }).catch(() => {});
}

async function buildPrivacy(card) {
  const passwordsAsked = S.passwords.state(); // (asked before the rows above it are made: its answer is waited for further down)
  passwordsAsked.catch(() => {});
  // Clear browsing data
  const range = h('select', { id: 'clear-range', 'aria-label': 'Time range' },
    [['hour', 'Last hour'], ['day', 'Last 24 hours'], ['week', 'Last 7 days'], ['month', 'Last 4 weeks'], ['all', 'All time']].map(([v, t]) => h('option', { value: v, text: t })));
  const box = (id, text, checked) => h('label', { class: 'check' }, h('input', { type: 'checkbox', id, checked }), text);
  const result = status('clear-status');
  slots.get('privacy-clear').append(stackRow(tr('settings.row.clearBrowsingData', 'Clear browsing data'), tr('settings.row.removesCookiesAndSite', 'Removes cookies and site data for sites used in the range. Cached files are always cleared completely.'),
    h('div', { class: 'controls start' }, h('span', { class: 'note', text: 'Time range' }), range),
    box('clear-history', 'Browsing history', true), box('clear-cookies', 'Cookies and other site data', false),
    box('clear-cache', 'Cached images and files', true), box('clear-downloads', 'Download list', false),
    h('div', { class: 'controls' }, result, armedButton(tr('settings.clear.go', 'Clear data'), tr('settings.clear.sure', 'Clear it? Click again'), async () => {
        flash(result, '');
        const done = await S.clearData({ range: range.value, history: $('clear-history').checked, cookies: $('clear-cookies').checked, cache: $('clear-cache').checked, downloads: $('clear-downloads').checked });
        const parts = [];
        if (done.history !== undefined) parts.push(`${done.history} history entr${done.history === 1 ? 'y' : 'ies'}`);
        if (done.cookies) parts.push(done.sites !== undefined ? `cookies and site data of ${done.sites} site${done.sites === 1 ? '' : 's'}` : 'cookies and site data');
        if (done.cache) parts.push('cache');
        if (done.downloads !== undefined) parts.push(`${done.downloads} download${done.downloads === 1 ? '' : 's'}`);
        flash(result, parts.length ? `Cleared ${parts.join(', ')}.` : 'Nothing selected.');
      }, 'primary', 'clear-go'))));

  card.group(tr('settings.private.group', 'Private windows')).append(withKeywords(row(tr('settings.private.label', 'Private windows (incognito)'), tr('settings.private.desc', 'Press Ctrl+Shift+N, or use New Private Window in the menu. A private window doesn’t save history, cookies, passwords or its tabs, and forgets everything when you close it. Downloads stay in your Downloads folder, and sites and your network can still see you.')), 'incognito inprivate private browsing window shortcut ctrl+shift+n'));
  slots.get('privacy-tracking').append(
    toggle('blockThirdPartyCookies', tr('settings.row.blockThirdPartyCookies', 'Block third-party cookies (best effort)'), tr('settings.row.lumenStopsSendingCookies', 'Lumen stops sending cookies with requests to other sites embedded in a page. Those sites can still set cookies, and scripts inside their frames can still read them, so this reduces tracking but does not end it.')),
    toggle('sendDoNotTrack', tr('settings.row.sendADoNot', 'Send a “Do Not Track” request'), tr('settings.row.addsDnt1To', 'Adds DNT: 1 to every request. Most sites ignore it.')),
    toggle('sendGpc', tr('settings.row.sendGlobalPrivacyControl', 'Send Global Privacy Control'), tr('settings.row.addsSecGpc1', 'Adds Sec-GPC: 1 to every request. In some places (e.g. California) sites must honor it as an opt-out of data sale.')),
    withKeywords(toggle('hideTabActivity', tr('settings.privacy.hideTab', 'Hide when you leave the tab'), tr('settings.privacy.hideTabDesc', '')), 'visibility focus blur switch tab window away exit intent proctoring track'),
    withKeywords(toggle('hideWindowSize', tr('settings.privacy.hideSize', 'Hide your window size'), tr('settings.privacy.hideSizeDesc', '')), 'split screen window size screen resolution fingerprint'),
    withKeywords(toggle('fingerprintProtection', tr('settings.privacy.fingerprint', 'Protect against fingerprinting'), tr('settings.privacy.fingerprintDesc', '')), 'fingerprint canvas webgl audio battery tracking unique identify'),
    withKeywords(toggle('webrtcIpProtection', tr('settings.privacy.webrtc', 'Hide your IP address from WebRTC'), tr('settings.privacy.webrtcDesc', '')), 'webrtc ip address leak vpn local network'),
    withKeywords(toggle('stripTrackingParams', tr('settings.privacy.stripParams', 'Remove tracking from links'), tr('settings.privacy.stripParamsDesc', '')), 'utm fbclid gclid query parameters url clean'),
    withKeywords(toggle('blockTrackingPings', tr('settings.privacy.pings', 'Block tracking pings'), tr('settings.privacy.pingsDesc', '')), 'beacon sendbeacon ping hyperlink auditing analytics'),
    withKeywords(toggle('warmConnections', tr('settings.row.warmConnections', 'Connect to links before you click'), tr('settings.row.warmConnectionsDesc', 'When the pointer rests on a link, or the address bar suggests a site, Lumen opens a connection to that site so the page loads sooner. Nothing is requested and no page is loaded, but the site can see your IP address before you click. Off: nothing is contacted until you open the page.')), 'preconnect prefetch speed faster hover link connection dns'),
    withKeywords(toggle('httpsOnly', tr('settings.row.alwaysUseSecureConnections', 'Always use secure connections'), tr('settings.row.upgradesHttpAddressesTo', 'Upgrades http:// addresses to https:// and warns before loading a site that has no secure version. Local addresses are left alone.')), 'https only ssl tls certificate encryption insecure http'),
  );

  // [files] The remembered files live in Downloads and files > Files (buildFiles); a pointer here, for people who look for them under Privacy.
  card.group(tr('settings.files.group', 'Files')).append(
    withKeywords(row(tr('settings.files.privacyRef', 'Recent files'), tr('settings.files.privacyRefDesc', 'Files you open are listed on the new-tab page and in the Ctrl+Shift+F picker, on this computer only. Turn that off or clear the list in Downloads and files > Files.'),
      h('button', { id: 'files-privacy-link', text: tr('settings.files.privacyRefGo', 'Open Files settings'), onclick: () => { location.hash = '#files'; } })), 'files recent opened pdf documents pinned folder remember'),
  );

  // [passwords] Saved passwords (features/passwords.js): off by default, encrypted with the OS keychain.
  await buildPasswords(slots.get('privacy-passwords'), passwordsAsked);
  buildPasskeys(slots.get('privacy-passwords'));

  // Safe Browsing (features/safe-browsing.js)
  const sbNote = status('safe-browsing-status');
  const sbKey = h('div', { class: 'controls' });
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
  const renderSb = (s) => {
    if (!s.enabled) sbNote.textContent = 'Off.';
    else if (!s.hasKey) sbNote.textContent = 'Inactive: add a Google Safe Browsing API key below.';
    else if (s.error) sbNote.textContent = `Couldn’t update the lists: ${s.error}. Pages still load; Lumen will try again.`;
    else if (!s.entries) sbNote.textContent = s.syncing ? 'Downloading Google’s lists…' : 'Waiting for Google’s lists.';
    else sbNote.textContent = `Active. ${s.entries.toLocaleString()} entries, updated ${ago(s.lastUpdate)}.`;
    sbNote.className = `note${s.enabled && (!s.hasKey || s.error) ? ' err' : ''}`;
    const input = h('input', { type: 'password', class: 'grow', id: 'safe-browsing-key', autocomplete: 'off', placeholder: s.keyStored ? 'Key saved' : s.keyEnv ? 'From GOOGLE_SAFE_BROWSING_API_KEY' : 'Google API key', 'aria-label': 'Google Safe Browsing API key' });
    const keyNote = status();
    const put = async (value) => {
      try { renderSb(await S.ai.setSafeBrowsingKey(value)); } catch (err) { flash(keyNote, String(err.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err'); }
    };
    sbKey.replaceChildren(...[input,
      h('button', { text: 'Save key', id: 'safe-browsing-save', onclick: () => { if (input.value.trim()) put(input.value.trim()); else { flash(keyNote, tr('settings.needKey', 'Paste the key first.'), 'err'); input.focus(); } } }),
      s.keyStored ? h('button', { class: 'danger', text: 'Remove', onclick: () => put('') }) : null,
      keyNote].filter(Boolean));
  };
  slots.get('privacy-safe').append(
    toggle('safeBrowsing', tr('settings.row.warnAboutDangerousSites', 'Warn about dangerous sites (Google Safe Browsing)'),
      tr('settings.row.pagesAreCheckedOn', 'Pages are checked on your computer against Google’s lists of phishing and malware sites. Only a partial hash of a matching address is sent, never the address or your cookies. Needs your own Google API key (free for non-commercial use). No list is perfect.'),
      async () => renderSb(await S.ai.safeBrowsing())),
    stackRow(tr('settings.row.safeBrowsingApiKey', 'Safe Browsing API key'), tr('settings.row.encryptedWithYourOs', 'Encrypted with your OS keychain. Create one in the Google Cloud console.'), sbNote, sbKey),
  );
  S.ai.safeBrowsing().then(renderSb).catch(() => {});

  // Ad blocker
  const allowList = h('div', { class: 'list', id: 'adblock-allow' });
  const allowNote = h('span', { class: 'note', role: 'status', 'aria-live': 'polite' });
  const allowInput = h('input', { type: 'text', class: 'grow', id: 'adblock-add', placeholder: 'example.com', 'aria-label': tr('settings.adblock.addSite', 'Site to allow ads on') });
  const renderAllow = () => allowList.replaceChildren(...(st.prefs.adblockAllow.length ? st.prefs.adblockAllow.map((host) => h('div', { class: 'item' },
    h('span', { class: 'grow', text: host }),
    h('button', { text: 'Remove', onclick: async () => { await save('adblockAllow', st.prefs.adblockAllow.filter((x) => x !== host)); renderAllow(); } })))
    : [h('span', { class: 'note', text: 'No sites. Ads are blocked everywhere.' })]));
  renderAllow();
  // [uBlock mode] Which blocker runs (features/ublock-mode.js). Choosing uBlock Origin Lite (Chrome Web Store) or uBlock Origin (its GitHub releases) installs it
  // and turns Lumen's off, in one step; choosing Lumen's removes it again. Lumen's own switch and allow list apply to Lumen's blocker only, so they hide while
  // an extension is chosen.
  const blockerNote = status('ad-blocker-status');
  const blockerSel = h('select', { id: 'pref-adBlocker', 'aria-label': 'Ad blocker' },
    ...Object.entries({ lumen: 'Lumen’s built-in blocker', ...UBLOCK_NAMES }).map(([value, text]) => h('option', { value, text })));
  const inUse = () => (UBLOCK_NAMES[st.prefs.adBlocker] ? st.prefs.adBlocker : 'lumen');
  const ublockMode = () => inUse() !== 'lumen';
  blockerSel.value = inUse();
  // What steps aside while an extension blocks, named for the one in use (made again when it changes).
  const aboutRow = (mode) => {
    const el = row(tr('settings.row.whileIsOn', 'While {name} is on', { name: UBLOCK_NAMES[mode] }), tr('settings.row.ublockOnDesc', 'It blocks in normal windows; its toolbar button pauses it on a site and opens its settings. Private windows keep Lumen’s blocker (extensions don’t run there). Lumen’s other protections keep working, with these differences: {differences}.{note}', { differences: ublockDifferences().map((d) => d.charAt(0).toLowerCase() + d.slice(1, -1)).join('; '), note: mode === 'ublock-origin' ? ` ${ublockOriginNote()}` : '' }));
    el.id = 'ad-blocker-ublock-note';
    el.classList.add('warn');
    el.dataset.mode = mode;
    return el;
  };
  let ublockAbout = aboutRow(ublockMode() ? inUse() : 'ublock');
  const lumenRows = [
    toggle('adblock', tr('settings.row.blockAdsAndTrackers', 'Block ads and trackers'), tr('settings.row.builtInBlockerUsing', 'Built-in blocker using uBlock Origin-compatible filter lists.')),
    withKeywords(toggle('adblockCname', tr('settings.row.adblockCname', 'Block trackers hiding behind a site’s own name'), tr('settings.row.adblockCnameDesc', 'Some trackers use a name under the site you are on (metrics.example.com) that points to the tracker. Lumen looks up where that name points and blocks it if the tracker is on the lists. Needs a DNS lookup for those names: it goes through your secure DNS server when one is chosen. Lumen’s blocker only; uBlock Origin keeps its own behavior.')), 'cname uncloak first-party subdomain dns tracker cloaking'),
    stackRow(tr('settings.row.sitesAllowedToShow', 'Sites allowed to show ads'), tr('settings.row.theBlockerIsOff', 'The blocker is off on these sites.'), allowList,
      h('div', { class: 'controls' }, allowInput, h('button', {
        text: 'Add site',
        onclick: async () => { const host = allowInput.value.trim(); if (!host) return needSite(allowNote, allowInput); allowNote.textContent = ''; await save('adblockAllow', [...st.prefs.adblockAllow, host], allowInput); allowInput.value = ''; renderAllow(); },
      }), allowNote)),
  ];
  const paintBlocker = () => {
    for (const r of lumenRows) r.hidden = ublockMode();
    if (ublockMode() && ublockAbout.dataset.mode !== inUse()) { const next = aboutRow(inUse()); ublockAbout.replaceWith(next); ublockAbout = next; }
    ublockAbout.hidden = !ublockMode();
  };
  blockerSel.addEventListener('change', async () => {
    const want = blockerSel.value;
    const was = inUse();
    if (UBLOCK_NAMES[want] && !(await confirmUblock(want))) { blockerSel.value = was; return; }
    blockerSel.disabled = true;
    blockerNote.textContent = UBLOCK_NAMES[want] ? `Installing ${UBLOCK_NAMES[want]}…` : `Removing ${UBLOCK_NAMES[was]}…`;
    const saved = await save('adBlocker', want, blockerSel);
    blockerSel.disabled = false;
    blockerSel.value = inUse(); // (not saved: back to what is in use)
    blockerNote.textContent = saved ? (ublockMode() ? `${UBLOCK_NAMES[inUse()]} is on. Its button is in the toolbar.` : 'Lumen’s blocker is on.') : '';
    paintBlocker();
  });
  window.addEventListener('lumen-pref', (e) => { if (e.detail.key === 'adBlocker') { blockerSel.value = inUse(); paintBlocker(); } });
  paintBlocker();
  slots.get('privacy-adblock').append(
    withKeywords(row(tr('settings.row.adBlocker', 'Ad blocker'), tr('settings.row.lumenSOwnBlocker', 'Lumen’s own blocker, or uBlock Origin Lite or uBlock Origin installed as an extension for you. Open pages reload with the one you choose.'), blockerSel, blockerNote), 'ublock ublock origin lite extension'),
    ublockAbout,
    ...lumenRows,
    // [cookie pop-ups] works with either blocker, so it is not one of the rows uBlock mode hides
    withKeywords(toggle('cookieConsent', tr('settings.row.cookieConsent', 'Refuse cookie pop-ups'), tr('settings.row.cookieConsentDesc', 'When a site asks about cookies, Lumen clicks “Reject all” or “Only necessary” for you, so the pop-up goes away and the site gets only the cookies it needs. It never accepts. It uses rules that ship with Lumen (DuckDuckGo’s autoconsent) and sends nothing anywhere. A site in Sites allowed to show ads is left as it is.')), 'cookie consent banner popup gdpr reject decline autoconsent'),
  );

  // Site permissions
  const defaults = h('div', { class: 'list' });
  for (const [perm, label] of Object.entries(st.permissions)) {
    const sel = h('select', { id: `perm-default-${perm}`, 'aria-label': `${label} default` },
      h('option', { value: 'ask', text: 'Ask' }), h('option', { value: 'block', text: 'Block' }));
    sel.value = st.prefs.permissionDefaults[perm] || 'ask';
    sel.addEventListener('change', () => save('permissionDefaults', { ...st.prefs.permissionDefaults, [perm]: sel.value }));
    defaults.append(h('div', { class: 'item' }, h('span', { class: 'grow', text: label }), sel));
  }
  const granted = h('div', { class: 'list', id: 'site-permissions' });
  const renderGranted = async () => {
    const list = await S.sitePermissions();
    granted.replaceChildren(...(list.length ? list.map((p) => h('div', { class: 'item', 'data-origin': p.origin, 'data-permission': p.permission },
      h('span', { class: 'grow' }, p.origin, h('span', { class: 'note', text: ` · ${p.label}: ${p.allowed ? 'Allowed' : 'Blocked'}` })),
      h('button', { text: 'Revoke', class: 'revoke', onclick: async () => { await S.revokePermission(p.origin, p.permission); renderGranted(); } })))
      : [h('span', { class: 'note', text: 'No sites have asked yet.' })]));
  };
  const permissions = slots.get('site-permissions');
  permissions.link.dataset.search += ' camera microphone mic location geolocation gps notifications alerts popups pop-ups clipboard revoke devices hid usb serial bluetooth keyboard gamepad hardware block allow permission';
  withKeywords(permissions.link, 'camera microphone mic webcam location geolocation notifications alerts popups pop-ups clipboard usb bluetooth hid serial keyboard gamepad hardware devices block allow');
  permissions.append(withKeywords(stackRow(tr('settings.row.defaultForNewSites', 'Default for new sites'), tr('settings.row.askShowsAPrompt', 'Ask shows a prompt the first time a site asks; Block refuses without asking.'), defaults), 'camera microphone location notifications clipboard permission ask block'));
  permissions.append(withKeywords(stackRow(tr('settings.perm.allowedLabel', 'Allowed and blocked sites'), tr('settings.row.whatYouAllowedOr', 'What you allowed or blocked. Revoke to be asked again.'), granted), 'camera microphone location notifications alerts popups clipboard permission revoke'));
  renderGranted();
  // [devices] The hardware picked in a site's chooser (WebHID, WebUSB, Web Serial), with Remove (features/device-chooser.js).
  const devices = h('div', { class: 'list', id: 'device-grants' });
  const renderDevices = async () => {
    const list = await S.deviceGrants();
    devices.replaceChildren(...(list.length ? list.map((g) => {
      const name = g.name || tr('device.unknown', 'Unknown device');
      return h('div', { class: 'item', 'data-origin': g.origin, 'data-key': g.key },
        h('span', { class: 'grow' }, g.origin, h('span', { class: 'note', text: ` · ${name} (${tr(`settings.devices.type.${g.type}`, g.type.toUpperCase())})` })),
        h('button', { text: tr('settings.devices.remove', 'Remove'), class: 'revoke', 'aria-label': tr('settings.devices.removeFor', 'Remove {device} for {site}', { device: name, site: g.origin }), onclick: async () => { await S.removeDeviceGrant(g.origin, g.key); renderDevices(); } }));
    }) : [h('span', { class: 'note', text: tr('settings.devices.none', 'No devices yet.') })]));
  };
  permissions.append(withKeywords(stackRow(tr('settings.devices.label', 'Devices sites can use'), tr('settings.devices.desc', 'Keyboards and other hardware you let a site connect to. Remove to be asked again.'), devices), 'usb hid serial bluetooth keyboard gamepad controller hardware'));
  renderDevices();

  // [site data] Every site that keeps cookies, with Remove (features/site-data.js).
  const sites = h('div', { class: 'list', id: 'site-data' });
  const filter = h('input', { type: 'search', id: 'site-data-filter', placeholder: 'Filter sites', 'aria-label': 'Filter sites' });
  let siteList = [];
  const renderSites = () => {
    const q = filter.value.trim().toLowerCase();
    const shown = siteList.filter((s) => !q || s.site.includes(q));
    sites.replaceChildren(...(shown.length ? shown.map((s) => h('div', { class: 'item', 'data-site': s.site },
      h('span', { class: 'grow' }, s.site, h('span', { class: 'note', text: ` · ${s.cookies === 1 ? '1 cookie' : `${s.cookies} cookies`}` })),
      h('button', { text: 'Remove', class: 'revoke', 'aria-label': `Remove cookies and site data for ${s.site}`, onclick: async () => { siteList = (await S.clearSite(s.site)).list; renderSites(); } })))
      : [h('span', { class: 'note', text: q ? 'No sites match.' : 'No sites have stored cookies.' })]));
  };
  filter.addEventListener('input', renderSites);
  const loadSites = async () => { siteList = await S.siteData(); renderSites(); };
  const data = slots.get('site-data');
  data.append(stackRow(tr('settings.row.sitesWithCookies', 'Sites with cookies'), tr('settings.row.removeDeletesASite', 'Remove deletes a site’s cookies (you’ll be signed out of it) and what it stored on this computer. Clear browsing data removes everything at once.'), filter, sites));
  loadSites();
}

// [passwords] Privacy and security → Passwords: the Save passwords switch, and a sub-page listing saved
// logins (site and username; Show and Copy ask for Touch ID or a confirmation first), with Edit, Delete,
// Import from a CSV export and Delete all. Passwords stay in the main process except the one being shown.
// [passkeys] Passkeys, Windows Hello and security keys (features/passkeys.js): Windows draws the prompt and keeps the
// credentials. On where Windows' WebAuthn is there; off (or anywhere else), sites see no passkey API and offer a
// password or a code instead.
function buildPasskeys(card) {
  const info = st.passkeys || {};
  const label = tr('settings.passkeys.label', 'Use passkeys and security keys (Windows Hello)');
  const desc = tr('settings.passkeys.desc', 'Sites can ask you to sign in or register with a passkey: Windows Security asks for your face, fingerprint or PIN, a security key, or your phone. Windows keeps the passkeys; Lumen stores nothing, and the AI can’t start or approve a passkey prompt. Off: sites offer a password or a code instead.');
  let note = '';
  if (info.platform && info.platform !== 'win32') note = tr('settings.passkeys.otherPlatform', 'Not available in Lumen on this system yet. Sites offer a password or a code instead.');
  else if (info.available === false) note = tr('settings.passkeys.unavailable', 'Not available on this computer (needs Windows 10 version 1903 or later). Sites offer a password or a code instead.');
  else if (info.available && !info.uvpaa) note = tr('settings.passkeys.noHello', 'Windows Hello isn’t set up here: security keys and passkeys on your phone still work. Set up Windows Hello in Windows Settings to keep passkeys on this computer.');
  const r = toggle('passkeys', label, desc);
  if (note) r.querySelector('.text').append(h('span', { class: 'note', id: 'passkeys-status', text: note }));
  if (info.platform && info.platform !== 'win32') r.querySelector('input').disabled = true;
  card.group(tr('settings.passkeys.group', 'Passkeys')).append(r);
}

async function buildPasswords(card, asked) {
  const P = S.passwords;
  let pw = await (asked || P.state());
  const WHY = {
    unavailable: 'Your system’s secure storage (the Keychain on macOS, data protection on Windows) isn’t available, so Lumen can’t keep passwords safely. Saving passwords stays off.',
    'basic-text': 'No system keyring (GNOME Keyring or KWallet) was found, so Lumen can’t keep passwords safely. Saving passwords stays off.',
  };
  const note = status('passwords-status');
  const renderNote = () => {
    const why = pw.refused || pw.unavailable;
    if (why) flash(note, WHY[why] || WHY.unavailable, 'err');
    else if (pw.error) flash(note, pw.error, 'err');
    else flash(note, pw.count ? `${pw.count} saved password${pw.count === 1 ? '' : 's'}.` : 'No saved passwords.', '');
  };
  const input = h('input', { type: 'checkbox', class: 'switch', id: 'pref-savePasswords', role: 'switch', 'aria-label': 'Save passwords' });
  input.checked = pw.enabled;
  input.addEventListener('change', async () => {
    input.disabled = true;
    try { pw = await P.setEnabled(input.checked); } finally { input.disabled = false; }
    input.checked = pw.enabled;
    renderNote();
    renderLogins();
  });
  const toggleRow = withKeywords(row(tr('settings.row.savePasswords', 'Save passwords'), tr('settings.row.offersToSaveA', 'Offers to save a password when you sign in, and fills it in from the key in the address bar. Never in private windows. Encrypted with your system’s keychain; the AI and outside agents can’t read them.'), input), 'autofill auto fill sign-in login logins credentials keychain');
  toggleRow.querySelector('.label').addEventListener('click', () => input.click());
  toggleRow.querySelector('.text').append(note); // how many are saved, or why it can't turn on
  // [email codes] features/email-codes.js: after the AI's sign_in, the code or link a site emails, from the mailbox in Apps and connections
  const codesRow = withKeywords(toggle('signInEmailCodes', tr('settings.row.signInEmailCodes', 'Enter email codes for me'), tr('settings.row.signInEmailCodesDesc', 'When the AI signs in for you and the site emails a code or a link, Lumen reads that one email and enters the code itself. It needs your mailbox connected in Apps and connections (Gmail, or Email (IMAP) for any other address). Only mail from that site, from the last few minutes; the AI never sees it.'), null, { fallback: true }), 'email code verification verify one-time otp passcode magic link inbox gmail imap');
  card.group('Passwords').append(toggleRow, codesRow);
  renderNote();

  const page = card.subpage('passwords', 'Saved passwords', 'See, edit and delete saved passwords, or import them.', 'passwords logins keychain import csv username');
  const search = h('input', { type: 'search', class: 'grow', id: 'passwords-search', placeholder: 'Search sites and usernames', 'aria-label': 'Search saved passwords' });
  const list = h('div', { class: 'list', id: 'passwords-list' });
  const result = status('passwords-result');
  const errText = (err) => String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const MASK = '••••••••';
  let logins = [];
  const item = (l) => {
    const secret = h('span', { class: 'mono', text: MASK, 'aria-label': 'Password hidden' });
    let hideTimer = null;
    const hide = () => { clearTimeout(hideTimer); secret.textContent = MASK; secret.setAttribute('aria-label', 'Password hidden'); showBtn.textContent = 'Show'; };
    const showBtn = h('button', {
      text: 'Show', 'aria-label': `Show the password for ${l.site}`,
      onclick: async () => {
        if (secret.textContent !== MASK) { hide(); return; }
        const value = await P.reveal(l.id).catch(() => null);
        if (value == null) return;
        secret.textContent = value;
        secret.removeAttribute('aria-label');
        showBtn.textContent = 'Hide';
        hideTimer = setTimeout(hide, 30000); // shown for 30 seconds at most
      },
    });
    // A saved login can't be got back, so Delete asks twice (a second click within 4 seconds), like Delete all.
    const deleteLogin = (l) => {
      const w = armedButton(tr('settings.passwords.delete', 'Delete'), tr('settings.passwords.deleteSure', 'Delete? Click again'), async () => { logins = await P.remove(l.id); renderLogins(false); }, 'danger');
      w.button.setAttribute('aria-label', tr('settings.passwords.deleteLogin', 'Delete the login for {site}', { site: l.site }));
      return w;
    };
    const el = h('div', { class: 'item', 'data-site': l.site },
      h('span', { class: 'grow' }, l.site, h('span', { class: 'note', text: ` · ${l.username || 'no username'}` })),
      secret, showBtn,
      h('button', { text: 'Copy', 'aria-label': `Copy the password for ${l.site}`, onclick: async () => { if (await P.copy(l.id).catch(() => false)) flash(result, 'Copied. The clipboard is cleared in 30 seconds.'); } }),
      h('button', { text: 'Edit', 'aria-label': `Edit the login for ${l.site}`, onclick: () => el.replaceWith(editor(l)) }),
      deleteLogin(l));
    return el;
  };
  const editor = (l) => {
    const user = h('input', { type: 'text', class: 'grow', value: l.username, autocomplete: 'off', 'aria-label': 'Username' });
    const pass = h('input', { type: 'password', class: 'grow', autocomplete: 'new-password', placeholder: 'New password (empty: keep it)', 'aria-label': 'New password' });
    const err = status();
    return h('div', { class: 'item', 'data-site': l.site },
      h('span', { text: l.site }), user, pass,
      h('button', { class: 'primary', text: 'Save', onclick: async () => {
        try { logins = await P.update(l.id, { username: user.value, ...(pass.value ? { password: pass.value } : {}) }); renderLogins(false); } catch (e) { flash(err, errText(e), 'err'); }
      } }),
      h('button', { text: 'Cancel', onclick: () => renderLogins(false) }), err);
  };
  async function renderLogins(reload = true) {
    if (reload) logins = await P.list().catch(() => []);
    const q = search.value.trim().toLowerCase();
    const shown = logins.filter((l) => !q || l.site.includes(q) || l.username.toLowerCase().includes(q));
    deleteAll.button.disabled = logins.length === 0; // nothing to delete
    list.replaceChildren(...(shown.length ? shown.map(item) : [h('span', { class: 'note', text: logins.length ? 'No saved passwords match.' : 'No saved passwords.' })]));
    pw = await P.state();
    renderNote();
    renderNever();
  }
  search.addEventListener('input', () => renderLogins(false));
  const never = h('div', { class: 'list', id: 'passwords-never' });
  const renderNever = () => never.replaceChildren(...(pw.never.length ? pw.never.map((site) => h('div', { class: 'item' },
    h('span', { class: 'grow', text: site }),
    h('button', { text: 'Remove', 'aria-label': `Remove ${site}`, onclick: async () => { pw = await P.removeNever(site); renderNever(); } })))
    : [h('span', { class: 'note', text: 'None.' })]));
  const deleteAll = armedButton(tr('settings.passwords.deleteAll', 'Delete all saved passwords'), tr('settings.passwords.deleteAllSure', 'Delete all? Click again'), async () => { pw = await P.removeAll(); renderLogins(); }, 'danger', 'passwords-delete-all');
  page.append(stackRow(tr('settings.row.savedPasswords', 'Saved passwords'), tr('settings.row.onlyOnThisComputer', 'Only on this computer, encrypted with your system’s keychain. Show and Copy ask you to confirm first (Touch ID, Windows Hello or your system password).'),
    h('div', { class: 'controls' }, search), list,
    h('div', { class: 'controls' }, result,
      h('button', { id: 'passwords-import', text: 'Import from Google or Safari…', onclick: async () => {
        if (await importPasswords(result)) renderLogins();
      } }),
      deleteAll)));
  page.append(buildPasswordGenerator(P));
  page.append(buildPasswordManager(P)); // [password managers]
  page.append(stackRow(tr('settings.row.neverSavedFor', 'Never saved for'), tr('settings.row.sitesWhereYouChose', 'Sites where you chose “Never for this site”. Remove one to be asked again.'), never));
  renderLogins();
}

// [password managers] Saved passwords → Password manager (features/password-managers.js): 1Password, Bitwarden, Proton Pass or
// KeePassXC, for the job-site sign-ins of Job applications automations (and a copy of Lumen's strong-password suggestions). Its
// states, one at a time: pick a manager; its CLI to install (Install, only when pressed); its fields to fill (secrets cleared once
// sent; no call gives one back); the vault to pick (when it can see several); connected (Disconnect), or Bitwarden locked (Unlock).
function buildPasswordManager(P) {
  const body = h('div', { class: 'pm-card', id: 'pm' });
  const note = status('pm-status');
  let picked = '';
  let name = '';
  const ERR = {
    'bad-token': () => tr('settings.pm.err.badToken', 'Something in that isn’t right: check each field.'),
    token: () => tr('settings.pm.err.token', '{name} didn’t accept that. Check it, or make a new one.', { name }),
    'bad-master': () => tr('settings.pm.err.badMaster', 'That master password didn’t unlock Bitwarden.'),
    locked: () => tr('settings.pm.err.locked', '{name} is locked.', { name }),
    'no-cli': () => tr('settings.pm.err.noCli', '{name}’s command-line tool isn’t installed.', { name }),
    'no-vault': () => tr('settings.pm.err.noVault', 'It can’t see any vault. Give it read and write access to one.'),
    permission: () => tr('settings.pm.err.permission', '{name} refused: it needs read and write access to the vault.', { name }),
    rate: () => tr('settings.pm.err.rate', '{name}’s limit for now was reached. Try again later.', { name }),
    timeout: () => tr('settings.pm.err.timeout', '{name} didn’t answer in time. Check your connection and try again.', { name }),
    encryption: () => tr('settings.pm.err.encryption', 'Your system’s secure storage isn’t available, so Lumen can’t keep the connection safely.'),
    install: () => tr('settings.pm.err.install', 'It didn’t install.'),
    'no-installer': () => tr('settings.pm.err.noInstaller', 'Lumen can’t install it on this computer. Install it with its maker’s instructions, then press Check again.'),
    connected: () => tr('settings.pm.err.connected', 'Disconnect the password manager that’s connected first.'),
  };
  const sayError = (e) => (e ? flash(note, [(ERR[e.code] || (() => tr('settings.pm.err.failed', 'That didn’t work.')))(), e.text].filter(Boolean).join(' '), 'err') : flash(note, '', ''));
  const help = (which, label) => h('button', { type: 'button', text: label, onclick: () => P.pmHelp({ provider: picked, which }) });
  const LABEL = {
    token: () => (picked === 'protonpass' ? tr('settings.pm.field.token.protonpass', 'Personal access token') : tr('settings.pm.field.token.onepassword', 'Service account token')),
    clientId: () => tr('settings.pm.field.clientId', 'API key client_id'),
    clientSecret: () => tr('settings.pm.field.clientSecret', 'API key client_secret'),
    master: () => tr('settings.pm.field.master', 'Master password (used once to unlock; not kept)'),
    server: () => tr('settings.pm.field.server', 'Server (blank for bitwarden.com; https://vault.bitwarden.eu or your own)'),
    database: () => tr('settings.pm.field.database', 'Database file (.kdbx)'),
    password: () => tr('settings.pm.field.password', 'Database password'),
    keyFile: () => tr('settings.pm.field.keyFile', 'Key file (optional)'),
  };
  const HOW = {
    onepassword: () => tr('settings.pm.how.onepassword', 'Make a service account on 1Password.com with read and write access to one vault (not your Personal vault), then paste its token.'),
    bitwarden: () => tr('settings.pm.how.bitwarden', 'In the Bitwarden web vault: Account settings → Security → Keys → View API key. Uses your own vault.'),
    protonpass: () => tr('settings.pm.how.protonpass', 'Make a personal access token in Proton Pass (Settings → Personal access tokens), then paste it.'),
    keepassxc: () => tr('settings.pm.how.keepassxc', 'Pick your KeePassXC database on this computer. New logins go in its “Lumen” group.'),
  };
  const SECRET = new Set(['token', 'clientSecret', 'master', 'password']);
  const PLACEHOLDER = { token: () => (picked === 'protonpass' ? 'pst_…' : 'ops_…'), clientId: () => 'user.…', server: () => 'https://…' };
  function chooser(s) {
    const sel = h('select', { id: 'pm-provider', 'aria-label': tr('settings.pm.provider', 'Password manager') },
      h('option', { value: '', text: tr('settings.pm.none', 'Choose one…') }), ...s.providers.map((p) => h('option', { value: p.id, text: p.name })));
    sel.value = picked;
    sel.onchange = () => { picked = sel.value; flash(note, '', ''); draw(); };
    return sel;
  }
  async function draw(s, keepNote = false) {
    s ||= await P.pmState(picked || undefined).catch(() => null);
    if (!s) { body.replaceChildren(h('span', { class: 'note', text: tr('settings.pm.unreadable', 'Lumen couldn’t read the password manager connection.') })); return; }
    if (s.provider && (s.connected || s.vaults?.length)) picked = s.provider;
    name = s.name || '';
    if (!keepNote) sayError(s.error);
    const off = () => armedButton(tr('settings.pm.disconnect', 'Disconnect'), tr('settings.pm.disconnectSure', 'Disconnect? Click again'), async () => { picked = ''; draw(await P.pmDisconnect()); }, 'danger', 'pm-disconnect');
    if (s.connected && s.locked) {
      const master = h('input', { type: 'password', class: 'grow', id: 'pm-master', autocomplete: 'off', spellcheck: false, 'aria-label': LABEL.master() });
      const go = h('button', { class: 'primary', id: 'pm-unlock', text: tr('settings.pm.unlock', 'Unlock') });
      go.onclick = async () => { go.disabled = true; const r = await P.pmUnlock(master.value).catch(() => null); master.value = ''; go.disabled = false; if (r && !r.locked) await draw(r); else sayError(r?.error || { code: 'failed' }); };
      master.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !isImeEnter(e)) go.click(); });
      body.replaceChildren(h('p', { class: 'note', id: 'pm-locked', text: tr('settings.pm.locked', '{name} is locked. Enter your master password to unlock it (it isn’t kept).', { name }) }), h('div', { class: 'controls' }, master, go, off()));
      return;
    }
    if (s.connected) {
      body.replaceChildren(h('div', { class: 'controls' }, h('span', { class: 'grow', id: 'pm-connected', text: tr('settings.pm.connected', 'Connected to {name}, vault “{vault}”. Job-site sign-ins use its logins first and save new accounts there.', { name, vault: s.vault?.name || '' }) }), off()));
      return;
    }
    if (s.vaults?.length) {
      const pick = h('select', { id: 'pm-vault', 'aria-label': tr('settings.pm.vault', 'Vault') }, ...s.vaults.map((v) => h('option', { value: v.id, text: v.name })));
      body.replaceChildren(h('p', { class: 'note', text: tr('settings.pm.pickVault', 'It can see more than one vault. Which one keeps job-site logins?') }),
        h('div', { class: 'controls' }, pick, h('button', { class: 'primary', id: 'pm-use-vault', text: tr('settings.pm.useVault', 'Use this vault'), onclick: async () => draw(await P.pmVault(pick.value)) }), off()));
      return;
    }
    const top = h('div', { class: 'controls' }, chooser(s));
    const icloud = h('p', { class: 'note', text: tr('settings.pm.icloud', 'iCloud Keychain can’t be connected: Apple doesn’t let other apps use it. You can import an Apple Passwords export (Import above).') });
    if (!picked) { body.replaceChildren(top, icloud); return; }
    if (!s.cli) {
      const install = h('button', { class: 'primary', id: 'pm-install', text: s.installing ? tr('settings.pm.installing', 'Installing…') : tr('settings.pm.install', 'Install {name}’s CLI', { name }), disabled: s.installing || !s.canInstall });
      install.onclick = async () => { install.disabled = true; install.textContent = tr('settings.pm.installing', 'Installing…'); flash(note, tr('settings.pm.installNote', 'Installing {name}’s command-line tool. This can take a few minutes.', { name }), ''); await draw(await P.pmInstall(picked).catch(() => null)); };
      body.replaceChildren(top,
        h('p', { class: 'note', text: tr('settings.pm.needCli', 'Lumen talks to {name} through its own command-line tool. It’s installed only if you use this, and only when you press Install.', { name }) }),
        h('div', { class: 'controls' }, s.canInstall ? install : null, h('button', { id: 'pm-recheck', text: tr('settings.pm.recheck', 'Check again'), onclick: () => draw() }), help('cli', tr('settings.pm.cliHelp', 'Install it yourself'))));
      return;
    }
    const inputs = {};
    const rows = s.fields.map((f) => {
      const input = h('input', { type: SECRET.has(f) ? 'password' : 'text', class: 'grow mono', id: `pm-field-${f}`, autocomplete: 'off', spellcheck: false, placeholder: PLACEHOLDER[f]?.() || '', 'aria-label': LABEL[f]() });
      inputs[f] = input;
      const choose = f === 'database' || f === 'keyFile' ? h('button', { type: 'button', id: `pm-pick-${f}`, text: tr('settings.pm.choose', 'Choose…'), onclick: async () => { const file = await P.pmPick(f).catch(() => null); if (file) input.value = file; } }) : null;
      return h('label', { class: 'pm-field' }, h('span', { class: 'note', text: LABEL[f]() }), h('div', { class: 'controls' }, input, choose));
    });
    const go = h('button', { class: 'primary', id: 'pm-connect', text: tr('settings.pm.connect', 'Connect') });
    go.onclick = async () => {
      go.disabled = true;
      flash(note, tr('settings.pm.checking', 'Checking with {name}…', { name }), '');
      const fields = Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value]));
      const r = await P.pmConnect({ provider: picked, fields }).catch(() => null);
      for (const [k, i] of Object.entries(inputs)) if (SECRET.has(k)) i.value = ''; // (sent once; never shown again)
      go.disabled = false;
      if (r?.connected || r?.vaults?.length) await draw(r); else sayError(r?.error || { code: 'failed' });
    };
    for (const i of Object.values(inputs)) i.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !isImeEnter(e)) go.click(); });
    body.replaceChildren(top, h('p', { class: 'note', text: HOW[picked]?.() || '' }), ...rows, h('div', { class: 'controls' }, go, help('help', tr('settings.pm.help', 'How to set it up'))));
  }
  draw();
  return withKeywords(stackRow(tr('settings.pm.title', 'Password manager'), tr('settings.pm.intro', 'Connect the password manager you use. Job applications automations then sign in with its logins and save the accounts they make there, each with a strong new password. Lumen’s strong-password suggestions also leave a copy there.'), body, h('div', { class: 'controls' }, note)), 'password manager 1password one password bitwarden proton pass keepassxc keepass icloud keychain vault service account token cli job sites');
}

// [passwords] Saved passwords → Generate a password: one made in the main process (features/password-generator.js,
// crypto.randomBytes) for a site Lumen can't fill, with its length (8 to 64) and symbols on or off. Copy clears the
// clipboard after 30 seconds. Nothing here is saved.
function buildPasswordGenerator(P) {
  const out = h('input', { type: 'text', class: 'grow mono', id: 'passwords-generated', readOnly: true, spellcheck: false, autocomplete: 'off', 'aria-label': tr('settings.passwords.generated', 'Generated password') });
  const length = h('input', { type: 'range', id: 'passwords-gen-length', min: '8', max: '64', step: '1', value: '20', 'aria-label': tr('settings.passwords.genLength', 'Length') });
  const lengthText = h('span', { class: 'note', id: 'passwords-gen-length-text' });
  const symbols = h('input', { type: 'checkbox', id: 'passwords-gen-symbols', checked: true });
  const note = status('passwords-gen-status');
  const make = async () => {
    lengthText.textContent = tr('settings.passwords.genLengthText', '{n} characters', { n: length.value });
    out.value = (await P.generate({ length: Number(length.value), symbols: symbols.checked }).catch(() => '')) || '';
  };
  length.addEventListener('input', make);
  symbols.addEventListener('change', make);
  make();
  return stackRow(tr('settings.passwords.genTitle', 'Generate a password'), tr('settings.passwords.genDesc', 'A strong random password for a site, without look-alike characters like 0 and O. Sign-up forms offer one by themselves (“Use a strong password”) and Lumen saves it for you.'),
    h('div', { class: 'controls' }, out,
      h('button', { id: 'passwords-gen-new', text: tr('settings.passwords.genNew', 'New password'), onclick: make }),
      h('button', { id: 'passwords-gen-copy', class: 'primary', text: tr('settings.passwords.genCopy', 'Copy'), onclick: async () => {
        if (out.value && await P.copyGenerated(out.value).catch(() => false)) flash(note, tr('settings.passwords.genCopied', 'Copied. The clipboard is cleared in 30 seconds.'));
      } })),
    h('div', { class: 'controls' }, length, lengthText,
      h('label', { class: 'note', for: 'passwords-gen-symbols' }, symbols, ' ', tr('settings.passwords.genSymbols', 'Symbols (like ! and #)')), note));
}

// [memory] Settings → AI → Instructions and memory. The entries live in memory.json in the profile (encrypted); this page lists them, edits
// and deletes them. The AI adds them only in chats, from what you tell it.
function buildMemory(group) {
  const M = S.memory;
  const list = h('div', { class: 'list', id: 'memory-list' });
  const result = status('memory-result');
  const errText = (err) => String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  let view = { entries: [] };
  const KIND = { 'about-you': tr('settings.ai.memoryKindAbout', 'About you'), note: tr('settings.ai.memoryKindNote', 'Note') };
  const item = (e) => {
    const el = h('div', { class: 'item', 'data-id': e.id },
      h('span', { class: 'grow' }, e.text, h('span', { class: 'note', text: ` · ${KIND[e.kind] || KIND.note}` })),
      h('button', { text: tr('settings.ai.memoryEdit', 'Edit'), 'aria-label': tr('settings.ai.memoryEditOne', 'Edit this memory'), onclick: () => el.replaceWith(editor(e)) }),
      h('button', { class: 'danger', text: tr('settings.ai.memoryDelete', 'Delete'), 'aria-label': tr('settings.ai.memoryDeleteOne', 'Delete this memory'), onclick: async () => { try { view = await M.remove(e.id); render(); } catch (err) { flash(result, errText(err), 'err'); } } }));
    return el;
  };
  const editor = (e) => {
    const box = h('input', { type: 'text', class: 'grow', value: e.text, maxlength: 300, 'aria-label': tr('settings.ai.memoryEditOne', 'Edit this memory') });
    const err = status();
    return h('div', { class: 'item', 'data-id': e.id }, box,
      h('button', { class: 'primary', text: tr('settings.ai.memorySave', 'Save'), onclick: async () => { try { view = await M.update(e.id, box.value); render(); } catch (x) { flash(err, errText(x), 'err'); } } }),
      h('button', { text: tr('settings.ai.memoryCancel', 'Cancel'), onclick: () => render() }), err);
  };
  // [memory] Shown only while the file can't be read: it is renamed memory.json.bad (kept) and memory starts empty.
  const startOver = armedButton(tr('settings.ai.memoryStartOver', 'Start over'), tr('settings.ai.memoryStartOverSure', 'Start over? Click again'), async () => { try { view = await M.startOver(); render(); } catch (err) { flash(result, errText(err), 'err'); } }, 'danger', 'memory-start-over');
  const deleteAll = armedButton(tr('settings.ai.memoryDeleteAll', 'Delete all memory'), tr('settings.ai.memoryDeleteAllSure', 'Delete all? Click again'), async () => { try { view = await M.removeAll(); render(); } catch (err) { flash(result, errText(err), 'err'); } }, 'danger', 'memory-delete-all');
  function render() {
    const entries = view.entries || [];
    deleteAll.button.disabled = entries.length === 0;
    list.replaceChildren(...(entries.length ? entries.map(item) : [h('span', { class: 'note', text: tr('settings.ai.memoryEmpty', 'Nothing saved yet. With Memory on, tell the AI “remember that …”.') })]));
    startOver.button.hidden = !view.readOnly;
    if (view.readOnly) flash(result, tr('settings.ai.memoryReadOnly', 'Your saved memory can’t be read on this computer (the system keychain, or a damaged file), so it can’t be changed. Start over sets the file aside and starts empty.'), 'err');
    else if (result.classList.contains('err')) flash(result, '', '');
  }
  const load = async (open) => { if (!open) return; view = await M.list().catch(() => ({ entries: [] })); render(); };
  group.append(
    toggle('aiMemory', tr('settings.ai.memory', 'Let the AI remember things between chats'), tr('settings.ai.memoryDesc', 'When you tell the AI something about yourself or ask it to remember something, it saves a short note, shown in the chat with Undo. The AI is not sent your notes up front: it searches them when a task needs them, and what it finds goes to the model you use. Kept on this computer only, encrypted. Never in temporary chats or private windows. Passwords and card numbers are never saved.')),
    toggle('aiMemoryChatSearch', tr('settings.ai.memoryChatSearch', 'Search past chats'), tr('settings.ai.memoryChatSearchDesc', 'While Memory is on, the AI can look through the titles and text of your saved chats when you refer to an earlier conversation. It gets short snippets, not whole chats.'), undefined, { fallback: true }),
  );
  const details = collapsible(tr('settings.ai.memoryEntries', 'Saved memory'), [stackRow(tr('settings.ai.memoryEntries', 'Saved memory'), tr('settings.ai.memoryEntriesDesc', 'What the AI has saved. Up to 200 notes, searched when a task needs them.'), list, h('div', { class: 'controls' }, result, startOver, deleteAll))], tr('settings.ai.memoryEntriesSummary', 'See, edit or delete the notes the AI has kept.'));
  details.addEventListener('toggle', () => load(details.open)); // (read again when opened: the AI may have saved something since)
  group.append(details);
  M.list().then((v) => { view = v; render(); }).catch(() => render());
}

// [site playbooks] Settings → AI → Instructions and memory → Site playbooks. The notes live in site-playbooks.json in the profile (encrypted);
// this page lists them by site, shows their steps and deletes them. Lumen writes them itself after a task (features/site-playbooks.js).
function buildPlaybooks(group) {
  const P = S.playbooks;
  const list = h('div', { class: 'list', id: 'playbooks-list' });
  const result = status('playbooks-result');
  const errText = (err) => String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  let view = { sites: [] };
  const open = new Set(); // the sites whose steps are shown, kept over a redraw
  const change = async (run) => { try { view = await run(); render(); } catch (err) { flash(result, errText(err), 'err'); } };
  const when = (ms) => new Date(ms).toLocaleDateString(undefined, { dateStyle: 'medium' });
  const note = (e) => h('div', { class: 'item', 'data-id': e.id },
    h('div', { class: 'grow' },
      h('div', { class: 'note', text: [e.host, tr('settings.ai.playbooksWorked', 'worked {n}×, last {date}', { n: e.worked, date: when(e.updated) }), ...(e.failed ? [tr('settings.ai.playbooksFailed', 'a step has failed since')] : [])].join(' · ') }),
      ...e.lines.map((text) => h('div', { text }))),
    h('button', { class: 'danger', text: tr('settings.ai.memoryDelete', 'Delete'), 'aria-label': tr('settings.ai.playbooksDeleteOne', 'Delete this playbook'), onclick: () => change(() => P.remove(e.id)) }));
  const site = (s) => {
    const steps = h('div', { class: 'list', hidden: !open.has(s.site) }, s.items.map(note));
    const view1 = h('button', { text: '', onclick: () => { if (!open.delete(s.site)) open.add(s.site); label(); } });
    const label = () => { const on = open.has(s.site); steps.hidden = !on; view1.textContent = on ? tr('settings.ai.playbooksHide', 'Hide') : tr('settings.ai.playbooksView', 'View'); view1.setAttribute('aria-expanded', String(on)); view1.setAttribute('aria-label', `${view1.textContent}: ${s.site}`); };
    label();
    return [h('div', { class: 'item', 'data-site': s.site },
      h('span', { class: 'grow' }, s.site, h('span', { class: 'note', text: ` · ${s.items.length === 1 ? tr('settings.ai.playbooksCountOne', '1 playbook') : tr('settings.ai.playbooksCount', '{n} playbooks', { n: s.items.length })}` })),
      view1,
      h('button', { class: 'danger', text: tr('settings.ai.memoryDelete', 'Delete'), 'aria-label': tr('settings.ai.playbooksDeleteSite', 'Delete the playbooks for {site}', { site: s.site }), onclick: () => change(() => P.removeSite(s.site)) })), steps];
  };
  // Shown only while the file can't be read: it is renamed site-playbooks.json.bad (kept) and the list starts empty.
  const startOver = armedButton(tr('settings.ai.memoryStartOver', 'Start over'), tr('settings.ai.memoryStartOverSure', 'Start over? Click again'), () => change(() => P.startOver()), 'danger', 'playbooks-start-over');
  const deleteAll = armedButton(tr('settings.ai.playbooksDeleteAll', 'Delete all playbooks'), tr('settings.ai.memoryDeleteAllSure', 'Delete all? Click again'), () => change(() => P.removeAll()), 'danger', 'playbooks-delete-all');
  function render() {
    const sites = view.sites || [];
    deleteAll.button.disabled = sites.length === 0;
    list.replaceChildren(...(sites.length ? sites.flatMap(site) : [h('span', { class: 'note', text: tr('settings.ai.playbooksEmpty', 'Nothing saved yet. After the AI finishes a task on a site, the steps that worked appear here.') })]));
    startOver.button.hidden = !view.readOnly;
    if (view.readOnly) flash(result, tr('settings.ai.playbooksReadOnly', 'Your site playbooks can’t be read on this computer (the system keychain, or a damaged file), so they can’t be changed. Start over sets the file aside and starts empty.'), 'err');
    else if (result.classList.contains('err')) flash(result, '', '');
  }
  const load = async () => { view = await P.list().catch(() => ({ sites: [] })); render(); };
  group.append(toggle('sitePlaybooks', tr('settings.ai.playbooks', 'Learn what works on each site'), tr('settings.ai.playbooksDesc', 'After the AI finishes a task on a site, Lumen saves the steps that worked, with a Saved line and Undo in the chat, and the AI can look them up the next time it works there. What you type, passwords and full addresses are not saved. Kept on this computer only, encrypted. Never in temporary chats or private windows, or on sites with AI off.')));
  const details = collapsible(tr('settings.ai.playbooksEntries', 'Saved sites'), [stackRow(tr('settings.ai.playbooksEntries', 'Saved sites'), tr('settings.ai.playbooksEntriesDesc', 'Up to 8 playbooks a site and 200 in all; the ones that worked longest ago go first. One whose steps keep failing is dropped.'), list, h('div', { class: 'controls' }, result, startOver, deleteAll))]);
  details.addEventListener('toggle', () => { if (details.open) load(); }); // (read again when opened: a task may have saved something since)
  group.append(details);
  load();
}

// [schedule] Settings → AI → Instructions and memory → Schedule. The items live in schedule.json in the profile (encrypted); this page lists them,
// edits their name, day, time and reminder, and deletes them. The AI adds them in chats, from what you tell it.
function buildSchedule(group) {
  const C = S.schedule;
  const list = h('div', { class: 'list', id: 'schedule-list' });
  const result = status('schedule-result');
  const errText = (err) => String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  let view = { items: [] };
  const KIND = { class: tr('settings.ai.scheduleKindClass', 'Class'), deadline: tr('settings.ai.scheduleKindDeadline', 'Deadline'), event: tr('settings.ai.scheduleKindEvent', 'Event'), routine: tr('settings.ai.scheduleKindRoutine', 'Routine'), reminder: tr('settings.ai.scheduleKindReminder', 'Reminder') };
  const REMIND = [[-1, tr('settings.ai.scheduleRemindNone', 'No reminder')], [0, tr('settings.ai.scheduleRemindAt', 'At the time')], [10, tr('settings.ai.scheduleRemind10', '10 minutes before')], [30, tr('settings.ai.scheduleRemind30', '30 minutes before')], [60, tr('settings.ai.scheduleRemind60', '1 hour before')], [1440, tr('settings.ai.scheduleRemind1440', '1 day before')]];
  const row = (i) => {
    const el = h('div', { class: 'item', 'data-id': i.id },
      h('span', { class: 'grow' }, i.title, h('span', { class: 'note', text: ` · ${KIND[i.kind] || KIND.event} · ${i.when}${i.where ? ` · ${i.where}` : ''}` })),
      h('button', { text: tr('settings.ai.memoryEdit', 'Edit'), 'aria-label': tr('settings.ai.scheduleEditOne', 'Edit this item'), onclick: () => el.replaceWith(editor(i)) }),
      h('button', { class: 'danger', text: tr('settings.ai.memoryDelete', 'Delete'), 'aria-label': tr('settings.ai.scheduleDeleteOne', 'Delete this item'), onclick: async () => { try { view = await C.remove(i.id); render(); } catch (err) { flash(result, errText(err), 'err'); } } }));
    return el;
  };
  const editor = (i) => {
    const title = h('input', { type: 'text', class: 'grow', value: i.title, maxlength: 120, 'aria-label': tr('settings.ai.scheduleTitle', 'What it is') });
    const date = h('input', { type: 'date', value: i.date, 'aria-label': i.repeat === 'none' ? tr('settings.ai.scheduleDate', 'Day') : tr('settings.ai.scheduleFirstDate', 'First day') });
    const time = h('input', { type: 'time', value: i.time, 'aria-label': tr('settings.ai.scheduleTime', 'Time (empty: all day)') });
    const choices = REMIND.some(([m]) => m === (i.remind ?? -1)) ? REMIND : [...REMIND, [i.remind, i.when.replace(/^.*, reminder /, '')]];
    const remind = h('select', { 'aria-label': tr('settings.ai.scheduleRemind', 'Reminder') }, choices.map(([m, text]) => h('option', { value: String(m), text, selected: m === (i.remind ?? -1) })));
    const err = status();
    return h('div', { class: 'item', 'data-id': i.id }, title, date, time, remind,
      h('button', { class: 'primary', text: tr('settings.ai.memorySave', 'Save'), onclick: async () => { try { view = await C.update(i.id, { title: title.value, date: date.value, time: time.value, remind: Number(remind.value) }); render(); } catch (x) { flash(err, errText(x), 'err'); } } }),
      h('button', { text: tr('settings.ai.memoryCancel', 'Cancel'), onclick: () => render() }), err);
  };
  const deleteAll = armedButton(tr('settings.ai.scheduleDeleteAll', 'Delete the whole schedule'), tr('settings.ai.memoryDeleteAllSure', 'Delete all? Click again'), async () => { try { view = await C.removeAll(); render(); } catch (err) { flash(result, errText(err), 'err'); } }, 'danger', 'schedule-delete-all');
  function render() {
    const items = view.items || [];
    deleteAll.button.disabled = items.length === 0;
    list.replaceChildren(...(items.length ? items.map(row) : [h('span', { class: 'note', text: tr('settings.ai.scheduleEmpty', 'Nothing saved yet. Tell the AI your classes, deadlines or routines, or type /assistant in the chat.') })]));
    if (view.readOnly) flash(result, tr('settings.ai.scheduleReadOnly', 'Your schedule can’t be read on this computer (the system keychain, or a damaged file), so it can’t be changed.'), 'err');
    else if (result.classList.contains('err')) flash(result, '', '');
  }
  const load = async (open) => { if (!open) return; view = await C.list().catch(() => ({ items: [] })); render(); };
  group.append(toggle('aiSchedule', tr('settings.ai.schedule', 'Keep my schedule'), tr('settings.ai.scheduleDesc', 'When you tell the AI about a class, a deadline, an appointment or a routine, it saves it here with its day and time, answers “what’s on today?”, and shows a notification when you ask to be reminded. Type /assistant for one ongoing chat that keeps it. Upcoming items go to the AI at the start of every chat. Kept on this computer only, encrypted. Never in temporary chats or private windows.')));
  const details = collapsible(tr('settings.ai.scheduleEntries', 'Saved schedule'), [stackRow(tr('settings.ai.scheduleEntries', 'Saved schedule'), tr('settings.ai.scheduleEntriesDesc', 'Up to 300 items. Times are this computer’s local time.'), list, h('div', { class: 'controls' }, result, deleteAll))], tr('settings.ai.scheduleEntriesSummary', 'See, edit or delete what the AI keeps in your schedule.'));
  details.addEventListener('toggle', () => load(details.open)); // (read again when opened: the AI may have saved something since)
  group.append(details);
  C.list().then((v) => { view = v; render(); }).catch(() => render());
}

// Settings → AI → Let agents use Lumen: the Antigravity CLI (Google's coding agent, which replaces Gemini CLI). Installed? The official install
// command is shown, and runs only on the click.
function buildAntigravity(slot, refreshModels) {
  const agyNote = status('ai-agy-status');
  const agyCommand = h('pre', { class: 'mono code', id: 'ai-agy-command', text: '' });
  const agyButtons = h('div', { class: 'controls' });
  const renderAgy = (s) => {
    agyNote.className = 'note';
    agyNote.textContent = !s.installed ? tr('settings.ai.agyMissing', 'Not installed. The install command is Google’s own and runs only when you click the button.') : s.enabled ? tr('settings.ai.agyOn', 'Installed and offered in the model menu. If it asks you to sign in, run agy in a terminal and sign in with your Google account.') : tr('settings.ai.agyFound', 'Installed. Not offered in the model menu yet.');
    agyCommand.textContent = s.installCommand || '';
    agyCommand.hidden = Boolean(s.installed);
    const buttons = [];
    if (!s.installed) {
      buttons.push(h('button', {
        id: 'ai-agy-install', class: 'primary', text: tr('settings.ai.agyInstall', 'Run this command'),
        onclick: async (e) => {
          const btn = e.target;
          btn.disabled = true;
          btn.textContent = tr('settings.ai.agyInstalling', 'Installing…');
          const r = await S.ai.antigravityInstall().catch((err) => ({ ok: false, output: err.message }));
          renderAgy(await S.ai.antigravityStatus(true));
          if (!r.ok) flash(agyNote, r.output || tr('settings.ai.agyInstallFailed', 'The installer did not finish.'), 'err');
          await refreshModels();
        },
      }));
    } else if (!s.enabled) {
      buttons.push(h('button', { id: 'ai-agy-use', class: 'primary', text: tr('settings.ai.agyUse', 'Use in the sidebar'), onclick: async () => { await S.ai.useAntigravity(); renderAgy(await S.ai.antigravityStatus(true)); await refreshModels(); } }));
    }
    buttons.push(h('button', { id: 'ai-agy-check', text: tr('settings.ai.agyCheck', 'Check again'), onclick: async () => { renderAgy(await S.ai.antigravityStatus(true)); await refreshModels(); } }));
    agyButtons.replaceChildren(...buttons);
  };
  const agyRow = row(tr('settings.ai.agy', 'Antigravity'), tr('settings.ai.agyDesc', 'Google’s coding agent (replaces Gemini CLI), signed in with your own Google account; Lumen never sees the login.'), agyButtons);
  agyRow.querySelector('.text').append(agyCommand, agyNote);
  later(() => S.ai.antigravityStatus(false)).then(renderAgy).catch(() => {});
  slot.append(agyRow);
}

// [telegram] Settings → AI → Let agents use Lumen → Phone (Telegram) (features/telegram.js): the switch, the bot token (goes in, never comes back), pairing.
function buildTelegram(slot) {
  const page = slot.subpage('telegram', tr('settings.telegram.page', 'Phone (Telegram)'), tr('settings.telegram.pageDesc', 'Send requests to Lumen from your phone through your own Telegram bot.'), 'telegram phone mobile bot botfather message chat remote pair');
  const stateNote = status('telegram-state');
  const botNote = status('telegram-bot');
  const tokenControls = h('div', { class: 'controls' });
  const pairNote = status('telegram-pair-status');
  const pairControls = h('div', { class: 'controls' });
  const errText = (err) => String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  let timer = 0;
  const render = (s) => {
    stateNote.textContent = tr(`settings.telegram.state.${s.state}`, s.state);
    stateNote.className = `note${['retrying', 'conflict', 'bad-token'].includes(s.state) ? ' err' : ''}`;
    botNote.textContent = s.bot ? tr('settings.telegram.bot', 'Bot: @{bot}', { bot: s.bot.username }) : tr('settings.telegram.noBot', 'No bot yet.');
    const input = h('input', { type: 'password', class: 'grow', id: 'telegram-token', autocomplete: 'off', placeholder: s.hasToken ? tr('settings.telegram.tokenSaved', 'Token saved') : tr('settings.telegram.tokenPlaceholder', '123456789:AA…'), 'aria-label': tr('settings.telegram.token', 'Bot token') });
    const tokenNote = status();
    const save = h('button', { id: 'telegram-save', text: tr('settings.telegram.save', 'Save token'), onclick: async () => {
      if (!input.value.trim()) { flash(tokenNote, tr('settings.telegram.needToken', 'Paste the bot token first.'), 'err'); input.focus(); return; }
      save.disabled = true;
      try { render(await S.ai.telegram.setToken(input.value.trim())); } catch (err) { save.disabled = false; flash(tokenNote, errText(err), 'err'); }
    } });
    const remove = s.hasToken ? armedButton(tr('settings.telegram.remove', 'Remove bot'), tr('settings.telegram.removeSure', 'Remove? Click again'), async () => render(await S.ai.telegram.remove()), 'danger', 'telegram-remove') : null;
    tokenControls.replaceChildren(...[input, save, remove, tokenNote].filter(Boolean));
    const pairing = s.pairing;
    pairNote.className = 'note';
    pairNote.textContent = pairing ? tr('settings.telegram.pairCode', 'Send /pair {code} to @{bot} in Telegram. The code works for 10 minutes.', { code: pairing.code, bot: s.bot?.username || '' })
      : s.owner ? tr('settings.telegram.pairedWith', 'Paired with {name}.', { name: s.owner.name }) : tr('settings.telegram.notPaired', 'Not paired.');
    const pairErr = status();
    const buttons = [];
    if (pairing) buttons.push(h('button', { id: 'telegram-pair-cancel', text: tr('settings.telegram.cancel', 'Cancel'), onclick: async () => render(await S.ai.telegram.cancelPair()) }));
    else if (s.hasToken) {
      // A paired chat is unpaired first: a new pairing never replaces it on its own.
      if (!s.owner) buttons.push(h('button', { id: 'telegram-pair', class: 'primary', text: tr('settings.telegram.pair', 'Pair'), onclick: async () => {
        try { render(await S.ai.telegram.pair()); } catch (err) { flash(pairErr, errText(err), 'err'); }
      } }));
      else buttons.push(h('button', { id: 'telegram-unpair', class: 'danger', text: tr('settings.telegram.unpair', 'Unpair'), onclick: async () => render(await S.ai.telegram.unpair()) }));
    }
    pairControls.replaceChildren(...buttons, pairErr);
    // While a code is shown, look again every 2 s so "Paired with …" appears as soon as the phone sends it.
    clearTimeout(timer);
    if (pairing) timer = setTimeout(() => S.ai.telegram.status().then(render).catch(() => {}), 2000);
  };
  const refresh = () => S.ai.telegram.status().then(render).catch(() => {});
  const channel = toggle('telegramChannel', tr('settings.telegram.channel', 'Take requests from my Telegram bot'), tr('settings.telegram.channelDesc', ''), refresh);
  channel.querySelector('.text').append(stateNote);
  const tokenRow = stackRow(tr('settings.telegram.token', 'Bot token'), tr('settings.telegram.tokenDesc', ''), botNote, tokenControls);
  const pairRow = stackRow(tr('settings.telegram.pairing', 'Paired chat'), tr('settings.telegram.pairingDesc', ''), pairNote, pairControls);
  // [phone files] Photos and files sent to the bot go to the phone inbox (features/phone-inbox.js).
  const inboxNote = status('telegram-inbox');
  const files = toggle('telegramFiles', tr('settings.telegram.files', 'Save photos and files I send to the bot'), tr('settings.telegram.filesDesc', ''), null, { fallback: true });
  files.querySelector('.text').append(inboxNote);
  files.querySelector('.controls')?.prepend(h('button', { id: 'telegram-show-inbox', text: tr('settings.telegram.showInbox', 'Show in Finder'), onclick: () => S.ai.telegram.showInbox().catch(() => {}) }));
  later(() => S.ai.telegram.status()).then((s) => { if (s?.inboxDir) inboxNote.textContent = tr('settings.telegram.inbox', 'Phone inbox: {dir}', { dir: s.inboxDir }); }).catch(() => {});
  page.append(channel, toggle('telegramSignedIn', tr('settings.telegram.signedIn', 'Use my sign-ins in these tasks'), tr('settings.telegram.signedInDesc', '')), withKeywords(files, 'photo picture image file upload transfer send phone inbox airdrop'), tokenRow, pairRow);
  later(refresh);
}

// [files] The Files widget and Ctrl+Shift+F (features/files.js): only names, places, sizes and times are kept, never what is inside a file.
async function buildFiles(card) {
  const filesNote = status('files-clear-status');
  card.append(
    withKeywords(toggle('filesRemember', tr('settings.files.remember', 'Remember files I open'), tr('settings.files.rememberDesc', 'Lumen remembers names and places of files you open, on this computer only. Never their contents.')), 'files recent opened history pdf documents pinned folder'),
    withKeywords(row(tr('settings.files.clear', 'Clear Files list'), tr('settings.files.clearDesc', 'Forgets the recent files and the pinned ones. The files themselves are not touched.'),
      filesNote, armedButton(tr('settings.files.clearGo', 'Clear Files list'), tr('settings.files.clearSure', 'Clear it? Click again'), async () => {
        flash(filesNote, '');
        try { await S.files.clear(); flash(filesNote, tr('settings.files.cleared', 'Cleared.')); } catch (err) { flash(filesNote, String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err'); }
      }, 'danger', 'files-clear')), 'files recent pinned forget clear remove list'),
  );
}

async function buildDownloads(card) {
  const where = h('span', { class: 'mono desc', id: 'download-dir' });
  const showDir = () => { where.textContent = st.prefs.downloadDir || st.defaultDownloadDir; };
  showDir();
  // The folder under the label, its two buttons on the same line at the right.
  const locationRow = row(tr('settings.row.location', 'Location'), null, h('button', { text: 'Change…', onclick: async () => { st = await S.pickDownloadDir(); showDir(); } }),
    h('button', { text: 'Use Downloads folder', onclick: async () => { await save('downloadDir', ''); showDir(); } }));
  locationRow.querySelector('.text').append(where);
  card.append(
    locationRow,
    toggle('askWhereToSave', tr('settings.row.askWhereToSave', 'Ask where to save each file before downloading'), null),
    withKeywords(row(tr('settings.print.label', 'Printing'), tr('settings.print.desc', 'Press Ctrl+P (⌘P on macOS) on a page, or choose Print in the ⋯ menu, to open the print preview. There you pick a printer or Save as PDF, the pages, the layout and the margins; Lumen remembers your choices. Ctrl+Shift+P prints with the system dialog.')), 'print printer printing pdf paper page ctrl+p save as pdf'),
    select('pdfViewer', tr('settings.row.openPdfsWith', 'Open PDFs with'), tr('settings.row.lumenSViewerShows', 'Lumen’s viewer shows the text, links and zoom like a page, and the AI can read, scroll and draw on it. Chrome’s viewer is the browser’s built-in one. PDFs inside a page always use Chrome’s.'), [['lumen', 'Lumen’s viewer'], ['chrome', 'Chrome’s viewer']]),
  );
  const list = h('div', { class: 'list', id: 'downloads-list' });
  const render = async () => {
    const items = await S.downloads();
    list.replaceChildren(...(items.length ? items.map((d) => h('div', { class: 'item' },
      h('span', { class: 'grow', text: d.name }),
      h('span', { class: 'note', text: d.state === 'progressing' ? (d.total ? `${Math.round((d.received / d.total) * 100)}%` : 'Downloading') : d.state === 'completed' ? bytes(d.total || d.received) : d.state }),
      d.state === 'completed' ? h('button', { text: 'Show in folder', onclick: () => S.showDownload(d.id) }) : null))
      : [h('span', { class: 'note', text: 'No downloads yet.' })]));
  };
  slots.get('downloads-recent').append(stackRow(tr('settings.row.recentDownloads', 'Recent downloads'), tr('settings.row.keptAcrossRestartsThe', 'Kept across restarts. The toolbar’s download button shows them too, and you can drag files out of it.'), list, h('div', { class: 'controls' },
    armedButton(tr('settings.downloads.clear', 'Clear list'), tr('settings.downloads.clearSure', 'Clear the list? Click again'), async () => { await S.clearDownloads(); render(); }, '', 'downloads-clear'))));
  render();
}

// ---------- [usage] Usage: the plan's limits and Lumen's share (features/usage.js) ----------
const tokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n || 0));
const dollars = (n) => (n >= 1 ? `$${n.toFixed(2)}` : n > 0 ? `$${n.toFixed(3)}` : '$0');
const ENGINE_NAMES = { claudecode: 'Claude Code', grokbuild: 'Grok Build', codex: 'Codex CLI', antigravity: 'Antigravity', anthropic: 'Claude (API key)', openai: 'OpenAI', xai: 'Grok (API key)', gemini: 'Gemini', openrouter: 'OpenRouter', local: 'Local (Ollama / LM Studio)' };
function meterRow(label, percent, note) {
  const p = Math.max(0, Math.min(100, Number(percent) || 0));
  const fill = h('i');
  fill.style.width = `${p}%`; // through the CSSOM: the page's CSP drops inline style attributes
  const bar = h('div', { class: 'meter', role: 'meter', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(p)), 'aria-label': label }, fill);
  bar.classList.toggle('high', p >= 80);
  return stackRow(label, note, h('div', { class: 'meter-line' }, bar, h('span', { class: 'meter-value', text: `${Math.round(p)}%` })));
}
// Grok Build: it publishes no plan limits, so these rows are Lumen's own use (from its log), an optional
// budget the user sets, and Grok's own limit-reached message. None of it is "plan remaining".
function grokUsageRows(u, refresh) {
  const g = u.grok;
  if (!g) return [];
  const rows = [];
  rows.push(row(tr('settings.row.grokBuild', 'Grok Build'), tr('settings.row.grokDoesnTShare', 'Grok doesn’t share your plan’s limits, so this shows Lumen’s own use; set a budget to get a progress bar.')));
  if (g.limit) {
    const when = g.limit.resetsAt ? `resets at ${new Date(g.limit.resetsAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : 'no reset time was given';
    rows.push(row(tr('settings.row.grokLimitReached', 'Grok limit reached'), `${when}. ${g.limit.text || ''} This clears after your next Grok reply that works.`.trim()));
  }
  const line = (label, w) => `${label}: ${w.turns} turn${w.turns === 1 ? '' : 's'} · ${tokens(w.tokens)} tokens · ${dollars(w.costUSD)} at API prices`;
  rows.push(row(tr('settings.row.lumenSGrokUse', 'Lumen’s Grok use'), g.windows?.d7?.turns
    ? `${line('Last 5 hours', g.windows.h5)}. ${line('Last 7 days', g.windows.d7)}. This is Lumen’s own use, not what’s left of your plan.`
    : 'No Grok chats in Lumen in the last 7 days.'));
  const cfg = g.budget?.config || { unit: 'usd', daily: 0, weekly: 0 };
  for (const p of g.budget?.status?.periods || []) {
    const fmt = g.budget.status.unit === 'tokens' ? (n) => `${tokens(Math.round(n))} tokens` : dollars;
    rows.push(meterRow(p.kind === 'daily' ? tr('settings.row.grokDailyBudget', 'Grok daily budget') : tr('settings.row.grokWeeklyBudget', 'Grok weekly budget'), p.percent, tr('settings.row.usedOfResets', '{used} of {limit} · resets {when}', { used: fmt(p.used), limit: fmt(p.limit), when: new Date(p.resetsAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) })));
  }
  const unit = h('select', { id: 'usage-budget-unit', 'aria-label': 'Budget unit' }, h('option', { value: 'usd', text: 'Dollars (API prices)' }), h('option', { value: 'tokens', text: 'Tokens' }));
  unit.value = cfg.unit;
  const amount = (id, label, value) => h('input', { type: 'number', id, min: '0', step: 'any', placeholder: 'None', 'aria-label': label, value: value ? String(value) : '' });
  const daily = amount('usage-budget-daily', 'Daily budget', cfg.daily);
  const weekly = amount('usage-budget-weekly', 'Weekly budget', cfg.weekly);
  rows.push(stackRow(tr('settings.row.grokBudgetOptional', 'Grok budget (optional)'), tr('settings.row.countsLumenSOwn', 'Counts Lumen’s own Grok use. The sidebar bar becomes a progress bar toward it (a day ends at midnight, a week on Monday), turns amber at 80% and red at 100%, and never blocks anything. Leave both empty for none.'),
    h('div', { class: 'controls' }, unit, h('label', { class: 'note', text: 'Daily' }), daily, h('label', { class: 'note', text: 'Weekly' }), weekly,
      h('button', { id: 'usage-budget-save', text: 'Save budget', onclick: async () => { await S.setUsageBudget({ unit: unit.value, daily: daily.value, weekly: weekly.value }); refresh(); } }))));
  return rows;
}
// Codex CLI: what Codex itself reports (its session logs; ai/codex-usage.js): the plan's 5-hour and weekly windows and token totals.
// It reports no price, and an API-key sign-in has no plan windows: those cases say so instead of showing made-up numbers.
function codexUsageRows(u) {
  const c = u.codex;
  if (!c) return [];
  const when = (t) => (window.usageBars?.clockOf ? window.usageBars.clockOf(t, Date.now()) : new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })); // a date for a reset weeks away
  const rows = [row(tr('settings.row.codexCli', 'Codex CLI'), tr('settings.row.readFromCodexS', 'Read from Codex’s own session logs on this computer (numbers only, never your prompts). Codex doesn’t report a price, so there is no dollar figure.'))];
  if (c.reached) rows.push(row(tr('settings.row.codexLimitReached', 'Codex limit reached'), c.reached.resetsAt ? `Resets ${when(c.reached.resetsAt)}.` : 'Codex didn’t say when it resets.'));
  const plan = c.planType ? ` (${c.planType[0].toUpperCase()}${c.planType.slice(1)} plan)` : '';
  const win = (label, w) => (w ? (w.expired ? row(label, tr('settings.row.resetSinceTheLast', 'Reset since the last reading; the next Codex reply shows the new one.')) : meterRow(label, w.percent, w.resetsAt ? `Resets ${when(w.resetsAt)}` : null)) : null);
  // Every window Codex reported, named by its length (5-hour, weekly, or a free plan's single 30-day one); the plan on the first.
  const label = (w, fallback) => `Codex ${window.usageBars?.windowLabel ? window.usageBars.windowLabel(w.minutes, fallback) : fallback === 'week' ? 'weekly limit' : '5-hour limit'}`;
  const list = Array.isArray(c.windows) ? c.windows.filter(Boolean) : [c.fiveHour, c.weekly].filter(Boolean);
  const shown = list.map((w, i) => win(`${label(w, i ? 'week' : '5h')}${i ? '' : plan}`, w)).filter(Boolean);
  rows.push(...shown);
  if (!shown.length) rows.push(row(tr('settings.row.codexPlanLimits', 'Codex plan limits'), c.note || 'Codex hasn’t reported its plan limits yet.'));
  else if (c.readAt) rows.push(row('', tr('settings.row.asOfTheLast', `As of {when}, the last Codex reply on this computer. Limits are shared with Codex on other devices and in the cloud.`, { when: when(c.readAt) })));
  const line = (label, w) => `${label}: ${w.sessions} session${w.sessions === 1 ? '' : 's'} · ${tokens(w.tokens)} tokens (${tokens(w.cached)} cached, ${tokens(w.output)} output)`;
  rows.push(row(tr('settings.row.codexTokens', 'Codex tokens'), c.week?.sessions ? `${line('Today', c.today)}. ${line('Last 7 days', c.week)}.` : 'No Codex sessions in the last 7 days.'));
  return rows;
}
// [usage bars] The provider's plan bar on its row (renderer/usage-bars.js): empty (nothing shown) until there is data, then kept current.
function usageChip(provider) {
  const chip = h('span', { class: 'usage-chip' });
  if (!provider || !window.usageBars) return chip;
  const draw = () => {
    const d = window.usageBars.forProvider(provider, window.usageBars.state());
    chip.replaceChildren(...(d ? [window.usageBars.element(d, { label: `${ENGINE_NAMES[provider] || provider} usage` })] : []));
  };
  window.addEventListener('lumen-usage-bars', draw);
  window.usageBars.load(false).then(draw);
  return chip;
}
async function buildUsage(card) {
  const body = h('div', { class: 'usage' });
  const render = async (refresh) => {
    body.replaceChildren(row(tr('settings.row.checkingYourUsage', 'Checking your usage…'), null));
    const u = await S.usage({ refresh }).catch((err) => ({ error: err.message }));
    if (!u || u.error) { body.replaceChildren(row(tr('settings.row.usageIsnTAvailable', 'Usage isn’t available'), u?.error || 'No answer.')); return; }
    const parts = [];
    // The plan (from `claude /usage`, or the latest turn's reading).
    if (u.plan?.available && u.plan.limits.length) {
      for (const l of u.plan.limits) parts.push(meterRow(l.label === 'Current session' ? '5-hour limit (current session)' : l.label, l.percent, l.resets ? `Resets ${l.resets}` : null));
    } else if (u.meter) {
      parts.push(meterRow(tr('settings.row.5HourLimit', '5-hour limit'), u.meter.percent, tr('settings.row.resetsAt', 'Resets {time}', { time: new Date(u.meter.resetsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) })));
    } else {
      parts.push(row(tr('settings.row.yourClaudePlan', 'Your Claude plan'), u.plan?.reason ? `Couldn’t read it: ${u.plan.reason}` : 'Chat once with “Claude · your account (Claude Code)” to see your limits here.'));
    }
    const EXTRA = { 'in use': 'In use: you’re past your plan’s limit and on extra usage.', rejected: 'Off for your plan: at the limit, Claude waits for the reset.', allowed: 'Available: past the limit, Claude can keep going on extra usage.' };
    if (u.status?.overage) parts.push(row(tr('settings.row.extraUsage', 'Extra usage'), EXTRA[u.status.overage] || String(u.status.overage).replace(/_/g, ' ')));

    // Lumen's share.
    const w = u.lumen.window;
    const share = w.limitPoints != null
      ? `≈ ${w.limitPoints < 1 ? '<1' : Math.round(w.limitPoints)} of those points came from Lumen's sidebar${w.unknown ? ` (${w.unknown} turn${w.unknown === 1 ? '' : 's'} couldn’t be measured)` : ''}.`
      : w.turns ? 'How far each turn moved the meter shows up after your next chat.' : 'No Claude Code chats in Lumen in this window.';
    parts.push(row(tr('settings.row.lumenSSidebarThis', 'Lumen’s sidebar, this 5-hour window'), tr('settings.row.turnsTokensCost', '{turns} · {tokens} tokens · {cost} at API prices. {share}', { turns: w.turns === 1 ? tr('settings.row.turnOne', '{n} turn', { n: w.turns }) : tr('settings.row.turnOther', '{n} turns', { n: w.turns }), tokens: tokens(w.tokens), cost: dollars(w.costUSD), share })));
    const mcp = (u.plan?.contributions || []).map((c) => `${c.lumen}% in the last ${c.period}`).join(', ');
    const machine = navigator.platform.startsWith('Mac') ? 'Mac' : navigator.platform.startsWith('Win') ? 'PC' : 'computer';
    if (mcp) parts.push(row(tr('settings.row.claudeCodeDrivingLumen', 'Claude Code driving Lumen (MCP)'), tr('settings.row.shareOfThisS', `Share of this {machine}’s Claude Code usage from Lumen’s browser tools: {mcp}.`, { machine: machine, mcp: mcp })));

    const engines = Object.entries(u.lumen.byEngine);
    const list = h('div', { class: 'list', id: 'usage-engines' }, engines.length
      ? engines.map(([id, e]) => h('div', { class: 'item' },
        h('span', { class: 'grow', text: ENGINE_NAMES[id] || id }),
        h('span', { class: 'note', text: `${e.turns} turn${e.turns === 1 ? '' : 's'} · ${tokens(e.tokens)} tokens${e.costUSD ? ` · ${dollars(e.costUSD)} at API prices` : ''}` })))
      : [h('span', { class: 'note', text: 'Nothing yet.' })]);
    parts.push(stackRow(tr('settings.row.lumenLast7Days', 'Lumen, last 7 days'), tr('settings.row.plansDonTBill', 'Plans don’t bill per token; the API-price figure is only a yardstick for how heavy the use was.'), list));
    parts.push(...providerUsageRows(u, () => render(false)));
    parts.push(row('', null,
      h('button', { id: 'usage-refresh', text: 'Refresh', onclick: () => render(true) }),
      h('button', { text: 'Clear Lumen’s usage log', onclick: async () => { await S.clearUsage(); render(false); } })));
    body.replaceChildren(...parts);
  };
  card.append(toggle('usageBars', tr('settings.usage.bars', 'Show usage bars in pickers'), tr('settings.usage.barsDesc', 'A thin bar beside each provider in the model menus, the AI status card and here under Accounts, with how much of its plan window is used and when it resets. It uses the numbers Lumen already has and never asks the network. Models that are out of usage are marked too.'), () => window.usageBars?.load(true)));
  card.append(row(tr('settings.row.whatCounts', 'What counts'), tr('settings.row.limitsAreSharedBy', 'Limits are shared by everything on your Claude account: Claude Code in a terminal, claude.ai and the Claude apps. The share from Lumen is approximate.')), body);
  render(false);
}

const COMMON_LANGUAGES = ['en-US', 'en-GB', 'fr', 'de', 'es', 'it', 'pt-BR', 'pt-PT', 'nl', 'sv', 'da', 'nb', 'fi', 'pl', 'cs', 'ru', 'uk', 'tr', 'el', 'ar', 'he', 'hi', 'ja', 'ko', 'zh-CN', 'zh-TW', 'vi', 'th', 'id'];

function buildLanguages(card) {
  const list = h('div', { class: 'list', id: 'languages-list' });
  const add = h('select', { id: 'language-add', 'aria-label': 'Add a language' });
  const preview = h('span', { class: 'note mono', id: 'accept-language' });
  const render = () => {
    const langs = st.prefs.languages;
    list.replaceChildren(...(langs.length ? langs.map((l, i) => h('div', { class: 'item' },
      h('span', { class: 'grow', text: `${langName(l)} (${l})` }),
      h('button', { text: 'Move up', disabled: i === 0, onclick: async () => { const next = [...langs]; [next[i - 1], next[i]] = [next[i], next[i - 1]]; await save('languages', next); render(); } }),
      h('button', { text: 'Remove', onclick: async () => { await save('languages', langs.filter((x) => x !== l)); render(); } })))
      : [h('span', { class: 'note', text: `Using your system language (${st.systemLocale}).` })]));
    add.replaceChildren(h('option', { value: '', text: 'Add a language…' }),
      ...COMMON_LANGUAGES.filter((l) => !langs.includes(l)).map((l) => h('option', { value: l, text: `${langName(l)} (${l})` })));
    preview.textContent = st.acceptLanguagePreview ? `Accept-Language: ${st.acceptLanguagePreview}` : '';
  };
  add.addEventListener('change', async () => { if (!add.value) return; await save('languages', [...st.prefs.languages, add.value]); render(); });
  render();
  card.append(stackRow(tr('settings.row.preferredLanguages', 'Preferred languages'), tr('settings.row.websitesSeeTheseIn', 'Websites see these, in this order, when they choose a language (the Accept-Language header).'), list, h('div', { class: 'controls' }, add, preview)));

  card.append(toggle('spellcheck', tr('settings.row.checkSpellingWhenYou', 'Check spelling when you type'), tr('settings.row.misspelledWordsAreUnderlined', 'Misspelled words are underlined; right-click one for suggestions.'), () => renderSpell()));
  const spell = h('div', { class: 'list', id: 'spellcheck-languages' });
  const renderSpell = () => {
    if (st.platform === 'darwin') {
      spell.replaceChildren(h('span', { class: 'note', text: tr('settings.spell.macos', 'macOS checks spelling in the languages set in System Settings.') }));
      return;
    }
    const active = st.spellcheckActive;
    spell.replaceChildren(...st.spellcheckAvailable.map((l) => {
      const box = h('input', { type: 'checkbox', value: l, checked: active.includes(l), disabled: !st.prefs.spellcheck });
      box.addEventListener('change', async () => {
        const chosen = [...spell.querySelectorAll('input:checked')].map((b) => b.value);
        if (!chosen.length) { box.checked = true; return; }
        await save('spellcheckLanguages', chosen);
        renderSpell();
      });
      return h('label', { class: 'check' }, box, `${langName(l)} (${l})`);
    }));
  };
  renderSpell();
  const spellDetails = h('details', { class: 'disclosure', id: 'spellcheck-details' }, h('summary', {}), spell);
  const spellSummary = () => {
    const n = st.platform === 'darwin' ? 0 : (st.spellcheckActive || []).length;
    spellDetails.querySelector('summary').textContent = n ? tr('settings.spell.summary', 'Spell check languages ({n} selected)', { n }) : tr('settings.spell.summaryNone', 'Spell check languages');
  };
  spellSummary();
  spellDetails.addEventListener('change', () => setTimeout(spellSummary, 0));
  card.append(h('div', { class: 'row stack flush' }, spellDetails));
  buildTranslate(card);
}

// Page translation (features/translate.js): offer, target language, and what the user allowed.
function buildTranslate(card) {
  const TARGETS = [['en', 'English'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['it', 'Italian'], ['pt', 'Portuguese'], ['nl', 'Dutch'], ['sv', 'Swedish'], ['pl', 'Polish'], ['tr', 'Turkish'], ['ru', 'Russian'], ['uk', 'Ukrainian'], ['ar', 'Arabic'], ['he', 'Hebrew'], ['hi', 'Hindi'], ['zh-CN', 'Chinese (Simplified)'], ['zh-TW', 'Chinese (Traditional)'], ['ja', 'Japanese'], ['ko', 'Korean'], ['vi', 'Vietnamese'], ['id', 'Indonesian'], ['th', 'Thai'], ['el', 'Greek']];
  const listRow = (key, title, none, label = (v) => v) => {
    const list = h('div', { class: 'list', id: `pref-${key}` });
    const render = () => list.replaceChildren(...(st.prefs[key].length ? st.prefs[key].map((value) => h('div', { class: 'item' },
      h('span', { class: 'grow', text: label(value) }),
      h('button', { text: 'Remove', onclick: async () => { await save(key, st.prefs[key].filter((x) => x !== value)); render(); } })))
      : [h('span', { class: 'note', text: none })]));
    render();
    return stackRow(title, null, list);
  };
  card.group('Translation').append(
    toggle('translateOffer', tr('settings.translate.offer', 'Offer to translate pages'), tr('settings.translate.offerDesc', 'When a page is in another language than yours, show a translate button and a bar. Nothing is sent anywhere until you click Translate.')),
    select('translateTarget', tr('settings.translate.target', 'Translate pages into'), null,
      [['', tr('settings.translate.targetDefault', 'Lumen’s language')], ...TARGETS.map(([code, name]) => [code, `${langName(code)}` === code ? name : langName(code)])]),
    select('translateEngine', tr('settings.translate.engine', 'Translate with'), tr('settings.translate.engineDesc', 'On this device is private and works offline once a language pack is downloaded. Your connected AI is the other choice, and the fallback when there is no pack.'),
      [['local', tr('settings.translate.engine.local', 'On this device')], ['ai', tr('settings.translate.engine.ai', 'My connected AI')]]),
  );
  // Packs, downloads and the site lists: rarely touched, folded away (search opens the fold on a match).
  const rest = [
    toggle('translateLocalAuto', tr('settings.translate.auto', 'Download language packs without asking'), tr('settings.translate.autoDesc', 'On-device translation needs a language pack from Mozilla, about 20 to 55 MB for each direction, downloaded once. Off: Lumen asks before each download.')),
    listRow('translateNever', tr('settings.translate.never', 'Sites never offered translation'), tr('settings.translate.neverNone', 'No sites.')),
    listRow('translateConsent', tr('settings.translate.consent', 'Allowed to receive page text'), tr('settings.translate.consentNone', 'None yet: Lumen asks the first time you translate.'), (v) => (v === 'google' ? 'Google Translate' : v)),
  ];
  buildTranslatePacks({ append: (...nodes) => rest.push(...nodes) });
  card.append(collapsible(tr('settings.translate.more', 'Language packs and site lists'), rest));
}

// Settings → General → Translation → the language packs on this device (features/translate-local.js): what is
// downloaded and how big, delete, and "Download for offline".
let offTranslateProgress = null; // stops the previous card's progress listener
function buildTranslatePacks(card) {
  if (!S.translatePacks) return;
  const list = h('div', { class: 'list', id: 'translate-packs' });
  const total = h('span', { class: 'note', id: 'translate-packs-total' });
  const pickLang = h('select', { id: 'translate-offline-language', 'aria-label': tr('settings.translate.offline', 'Download for offline') });
  const go = h('button', { id: 'translate-offline-go', text: tr('settings.translate.offline.go', 'Download') });
  const stop = h('button', { id: 'translate-offline-cancel', text: tr('settings.translate.offline.cancel', 'Cancel'), hidden: true });
  const note = status('translate-offline-status');
  let busy = false;
  let downloadingCode = '';
  // Delete asks twice (a second click within 4 seconds): a pack is 20 to 55 MB of download.
  const confirmDelete = armedButton;
  const arrow = (a, b) => `${a === 'en' ? langName('en') : langName(a)} → ${b === 'en' ? langName('en') : langName(b)}`;
  const render = (data) => {
    list.replaceChildren(...(data.installed.length ? data.installed.map((p) => h('div', { class: 'item' },
      h('span', { class: 'grow', text: `${arrow(p.from, p.to)} · ${bytes(p.bytes)}` }),
      confirmDelete(tr('settings.translate.packs.delete', 'Delete'), tr('settings.translate.packs.deleteSure', 'Delete? Click again'), async () => render(await S.translatePacks.remove(p.from, p.to)))))
      : [h('span', { class: 'note', text: tr('settings.translate.packs.none', 'None yet. A pack downloads the first time you translate to or from a language.') })]));
    total.textContent = data.installed.length ? tr('settings.translate.packs.total', 'Using {size} in total.', { size: bytes(data.used) }) : '';
    sizes = new Map(data.languages.map((l) => [l.code, l.missing || l.bytes]));
    const chosen = pickLang.value;
    pickLang.replaceChildren(...data.languages.map((l) => h('option', { value: l.code, text: `${langName(l.code)}${l.missing ? ` (${bytes(l.missing)})` : ` (${tr('settings.translate.offline.have', 'downloaded')})`}`, disabled: !l.missing })));
    if (chosen && data.languages.some((l) => l.code === chosen && l.missing)) pickLang.value = chosen;
    go.disabled = busy || !data.languages.some((l) => l.missing);
    if (data.error && !data.languages.length) flash(note, tr('settings.translate.offline.registry', 'Couldn’t reach Mozilla’s list of language packs. Check your connection.'), 'err');
  };
  // One listener for the life of this card: a rebuilt page drops the previous one first.
  offTranslateProgress?.();
  let sizes = new Map(); // language -> total bytes of its packs, for "Spanish (23 MB) 40%"
  const progressText = (code, percent) => tr('settings.translate.offline.progress', 'Downloading {language} ({size})… {percent}%', { language: langName(code), size: bytes(sizes.get(code)), percent });
  offTranslateProgress = S.translatePacks.onProgress((info) => {
    if (busy && info.code === downloadingCode) flash(note, progressText(info.code, Math.round(info.fraction * 100)), 'note');
  });
  go.addEventListener('click', async () => {
    if (busy || !pickLang.value) return;
    busy = true;
    downloadingCode = pickLang.value;
    go.disabled = true;
    stop.hidden = false;
    flash(note, progressText(downloadingCode, 0), 'note');
    let out;
    try { out = await S.translatePacks.download(downloadingCode); } catch (err) { out = { failed: String(err?.message || err), ...(await S.translatePacks.list()) }; }
    busy = false;
    downloadingCode = '';
    stop.hidden = true;
    render(out);
    if (out.failed) {
      const offline = navigator.onLine === false || /fetch failed|ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|network|no data for|timed out/i.test(out.failed);
      flash(note, offline ? tr('settings.translate.offline.offlineFailed', 'Couldn’t download: you appear to be offline. Check your connection and try again.') : tr('settings.translate.offline.failed', 'Couldn’t download: {error}', { error: out.failed }), 'err');
    }
    else if (out.cancelled) flash(note, tr('settings.translate.offline.cancelled', 'Cancelled.'), 'note');
    else flash(note, tr('settings.translate.offline.done', 'Downloaded.'));
  });
  stop.addEventListener('click', () => { if (downloadingCode) S.translatePacks.cancel(downloadingCode); });
  S.translatePacks.list().then(render).catch(() => {});
  card.append(
    stackRow(tr('settings.translate.packs', 'Language packs on this device'), tr('settings.translate.packsDesc', 'Downloaded from Mozilla, stored in Lumen’s data folder, and used only by on-device translation.'), list,
      h('div', { class: 'controls' }, total, confirmDelete(tr('settings.translate.packs.deleteAll', 'Delete all'), tr('settings.translate.packs.deleteAllSure', 'Delete all packs? Click again'), async () => render(await S.translatePacks.removeAll()), 'danger', 'translate-packs-delete-all'))),
    stackRow(tr('settings.translate.offline', 'Download for offline'), tr('settings.translate.offlineDesc', 'Get a language’s packs (to and from English) now, so translating works with no connection. Two languages without a pack between them go through English.'),
      h('div', { class: 'controls start' }, pickLang, go, stop, note)),
  );
}

function buildAccessibility(card) {
  card.append(
    toggle('reduceMotion', tr('settings.row.reduceMotion', 'Reduce motion'), tr('settings.row.turnsOffAnimationsIn', 'Turns off animations in Lumen (tabs, sidebar, these pages).')),
    select('minimumFontSize', tr('settings.row.minimumFontSize', 'Minimum font size'), tr('settings.row.websitesCanTMake', 'Websites can’t make text smaller than this. Applies to new tabs.'), [[0, 'None'], [6, '6'], [9, '9'], [12, '12'], [16, '16'], [20, '20'], [24, '24']], { number: true }),
    toggle('linkHintsKey', tr('settings.row.linkHintsKey', 'Press F for link hints when not typing'), tr('settings.row.linkHintsKeyDesc', 'F puts a short label on every link and button you can see; type a label to click it, Shift on the last letter opens a link in a new background tab, Esc cancels. Sites that use F themselves (YouTube’s full screen) keep it while this is off. Ctrl+Shift+. (⌘⇧. on a Mac) and the command bar always work.')),
    toggle('focusRings', tr('settings.row.showAFocusRing', 'Show a focus ring'), tr('settings.row.alwaysOutlineTheFocused', 'Always outline the focused control in Lumen, not only when using the keyboard.')),
    select('screenReaderSupport', tr('settings.row.screenReaderSupport', 'Screen reader support'), tr('settings.row.automaticPageAccessibilityStays', 'Automatic: page accessibility stays on for a screen reader (Narrator, NVDA, JAWS, VoiceOver). Other programs that read windows, like a password manager, get only Lumen’s own buttons, so big pages don’t freeze Lumen. On: always, for a screen reader Lumen doesn’t recognise.'), [['auto', 'Automatic'], ['on', 'On'], ['off', 'Off']]),
  );
}


// Settings > Advanced > Diagnostics: a recorder for how long switching tabs takes on this computer (features/switch-timing.js). Off by default;
// the export is a JSON file of numbers (no addresses, titles or sites) saved where the user picks.
function buildSwitchTiming(slot) {
  slot.append(toggle('recordSwitchTimings', tr('settings.switchTiming.label', 'Record tab-switch timings'), tr('settings.switchTiming.desc', 'Times each tab switch on this computer (the last 200), to find out why switching feels slow. It records numbers only: no addresses, titles or sites. Nothing is sent anywhere; Export saves a file you choose.')));
  const note = h('span', { class: 'note', id: 'switch-timing-note', role: 'status', 'aria-live': 'polite' });
  const count = async () => { const n = await S.switchTiming.count().catch(() => 0); note.textContent = n ? tr('settings.switchTiming.count', '{n} switches recorded.', { n }) : tr('settings.switchTiming.none', 'Nothing recorded yet.'); note.className = 'note'; };
  const exportBtn = h('button', { type: 'button', id: 'switch-timing-export', text: tr('settings.switchTiming.export', 'Export timings…'), onclick: async () => {
    const r = await S.switchTiming.export().catch(() => ({ ok: false, reason: 'failed' }));
    if (r.ok) flash(note, tr('settings.switchTiming.saved', 'Saved {n} switches.', { n: r.count }), 'ok');
    else if (r.reason === 'empty') flash(note, tr('settings.switchTiming.empty', 'Nothing to export yet: turn the recorder on and switch tabs first.'), 'warn');
    else if (r.reason !== 'canceled') flash(note, tr('settings.switchTiming.failed', 'Couldn’t save the file.'), 'err');
  } });
  const clearBtn = h('button', { type: 'button', id: 'switch-timing-clear', text: tr('settings.switchTiming.clear', 'Clear'), onclick: async () => { await S.switchTiming.clear(); count(); } });
  slot.append(row(tr('settings.switchTiming.exportLabel', 'Export tab-switch timings'), tr('settings.switchTiming.exportDesc', 'A JSON file with one entry per switch: the times between the click, the page showing and the strip updating, whether the tab was unloaded or frozen, and CPU use.'), exportBtn, clearBtn), row('', '', note));
  count();
  window.addEventListener('lumen-pref', (e) => { if (e.detail.key === 'recordSwitchTimings') count(); });
}
function buildSystem(card) {
  card.group(tr('settings.advanced.groupGraphics', 'Graphics and effects')).append(withRelaunch(toggle('hardwareAcceleration', tr('settings.row.useGraphicsAccelerationWhen', 'Use graphics acceleration when available'), tr('settings.row.turnOffIfPages', 'Turn off if pages flicker or draw incorrectly. Takes effect after a restart.')), 'hardwareAcceleration', 'relaunch'));
  const perfRow = select('performanceMode', tr('settings.performance.label', 'Performance mode'), tr('settings.performance.desc', 'Runs Lumen lighter on a slow computer: background tabs sleep sooner, smaller caches, no blur or animation. Auto turns it on when needed.'),
    [['auto', tr('settings.performance.auto', 'Auto')], ['on', tr('settings.performance.on', 'Always on')], ['off', tr('settings.performance.off', 'Off')]], { after: () => showPerfNote() });
  const perfNote = h('span', { class: 'note', id: 'performance-note' });
  const showPerfNote = () => {
    const p = st.performance;
    const WHY_KEYS = { memory: 'settings.performance.why.memory', cpu: 'settings.performance.why.cpu', gpu: 'settings.performance.why.gpu', throttled: 'settings.performance.why.throttled' };
    const why = (p?.reasons || []).filter((r) => WHY_KEYS[r.key]).map((r) => tr(WHY_KEYS[r.key], { memory: 'this PC has {gb} GB of memory', cpu: 'this PC has {count} processor cores', gpu: 'graphics acceleration is not available', throttled: 'the PC is limiting its speed' }[r.key], r.vars));
    perfNote.textContent = p?.active ? (why.length ? tr('settings.performance.on.because', 'Performance mode is on because {why}.', { why: why.join(', ') }) : tr('settings.performance.on.note', 'Performance mode is on.')) : '';
  };
  showPerfNote();
  perfRow.querySelector('.text').append(perfNote);
  card.append(withKeywords(perfRow, 'energy power saver slow lag'));
  // [igpu] Visual effects (the graphicsMode key; was "Graphics"): Automatic (Light on an integrated GPU, decided once at start-up) / Full / Light (settings-backend.js [igpu]).
  // One status line says what is on right now (with Performance mode), a Restart button when drawing is in software, and a hint on a hybrid-GPU laptop.
  const gfxRow = select('graphicsMode', tr('settings.graphics.label', 'Visual effects'), tr('settings.graphics.desc', 'Light removes the blur behind glass surfaces and runs the new-tab effect lighter, which saves a lot on an integrated GPU or without graphics acceleration. Automatic uses Light on an integrated GPU and in software drawing.'),
    [['auto', tr('settings.graphics.auto', 'Automatic')], ['full', tr('settings.graphics.full', 'Full')], ['light', tr('settings.graphics.light', 'Light')]], { after: () => showGfxNote() });
  const gfxNote = h('span', { class: 'note', id: 'graphics-note' });
  const gfxRestart = h('button', { class: 'primary', id: 'graphics-restart', text: tr('settings.graphics.restart', 'Restart'), hidden: true, onclick: () => S.relaunch() });
  const gfxHint = h('span', { class: 'note', id: 'graphics-hint', hidden: true });
  const showGfxNote = () => {
    const g = st.graphics;
    const mode = st.prefs?.graphicsMode || 'auto';
    const soft = Boolean(g?.drawing) && mode !== 'full';
    const byBattery = mode === 'auto' && Boolean(g?.onBattery) && !g?.integrated; // Light only because the laptop is unplugged
    const on = mode === 'light' || (mode === 'auto' && (g?.integrated || g?.onBattery));
    const perf = tr(st.performance?.active ? 'settings.graphics.status.perfOn' : 'settings.graphics.status.perfOff', st.performance?.active ? 'Performance mode is on.' : 'Performance mode is off.');
    const effects = soft ? tr('settings.graphics.status.software', 'Right now: software drawing, Light effects, a still background and no blur. Choose Full to keep every effect.')
      : byBattery ? tr('settings.graphics.status.battery', 'Right now: Light effects while on battery.')
      : tr(on ? 'settings.graphics.status.light' : 'settings.graphics.status.full', on ? 'Right now: Light effects{device}.' : 'Right now: Full effects.', { device: g?.device ? ` (${g.device})` : '' });
    gfxNote.textContent = soft ? effects : `${effects} ${perf}`;
    gfxRestart.hidden = !soft; // (a restart is what brings hardware drawing back; the next start is normal)
    const hybrid = mode === 'auto' && on && !soft && st.platform === 'win32' && g?.discrete;
    gfxHint.hidden = !hybrid;
    gfxHint.textContent = hybrid ? tr('settings.graphics.hybrid', 'Your PC also has {gpu}. To use it, open Windows Settings > System > Display > Graphics, add Lumen and choose High performance.', { gpu: g.discrete }) : '';
  };
  showGfxNote();
  gfxRow.querySelector('.text').append(gfxNote, gfxRestart, gfxHint);
  card.append(gfxRow); // [look] the new-tab page's effects: the animated effect itself stays on Home > Background beside its live preview
  buildUnloading(card.at('tabs-sleep')); // renderer/settings-unload.js
  buildSwitchTiming(card.at('adv-diagnostics'));
  if (st.platform === 'darwin') {
    card.at('behavior').append(toggle('keepRunningInBackground', tr('settings.row.keepLumenRunningWhen', 'Keep Lumen running when its window is closed'), tr('settings.row.lumenStaysInThe', 'Lumen stays in the Dock; click it to open a window.')));
  }

  // Proxy
  const p = st.prefs.proxy;
  const mode = h('select', { id: 'proxy-mode', 'aria-label': 'Proxy' },
    [['system', 'Use system settings'], ['direct', 'No proxy'], ['auto_detect', 'Detect automatically'], ['fixed_servers', 'Manual'], ['pac_script', 'Configuration script (PAC)']].map(([v, t]) => h('option', { value: v, text: t })));
  mode.value = p.mode;
  const rules = h('input', { type: 'text', class: 'grow', id: 'proxy-rules', placeholder: 'http=proxy:8080;https=proxy:8080 or socks5://proxy:1080', value: p.rules });
  const bypass = h('input', { type: 'text', class: 'grow', id: 'proxy-bypass', placeholder: 'Bypass: localhost, *.internal', value: p.bypass });
  const pac = h('input', { type: 'url', class: 'grow', id: 'proxy-pac', placeholder: 'https://example.com/proxy.pac', value: p.pacUrl });
  const note = status('proxy-status');
  const apply = h('button', { id: 'proxy-apply', text: 'Apply', disabled: true });
  // Unlike every other setting this one waits for Apply: it says so while what is typed differs from what is applied, and Apply is live only then.
  const current = () => ({ mode: mode.value, rules: rules.value, bypass: bypass.value, pacUrl: pac.value });
  const pending = () => { const a = st.prefs.proxy; const c = current(); return c.mode !== a.mode || c.rules !== a.rules || c.bypass !== a.bypass || c.pacUrl !== a.pacUrl; };
  const sync = () => {
    rules.hidden = bypass.hidden = mode.value !== 'fixed_servers';
    pac.hidden = mode.value !== 'pac_script';
    const changed = pending();
    apply.disabled = !changed;
    if (changed) flash(note, tr('settings.proxy.pending', 'Not applied yet'), 'warn');
    else if (note.className.includes('warn') || note.className.includes('err')) note.textContent = '';
  };
  sync();
  for (const el of [mode, rules, bypass, pac]) { el.addEventListener('change', sync); el.addEventListener('input', sync); }
  slots.get('adv-network').append(stackRow(tr('settings.row.proxy', 'Proxy'), tr('settings.row.appliesToEveryTab', 'Applies to every tab as soon as you press Apply.'), h('div', { class: 'controls start' }, mode), rules, bypass, pac,
    h('div', { class: 'controls' }, note, Object.assign(apply, {
      onclick: async () => {
        if (mode.value === 'fixed_servers' && !rules.value.trim()) { flash(note, 'Enter the proxy server first, for example proxy:8080.', 'err'); rules.focus(); return; }
        if (mode.value === 'pac_script' && !/^(https?|file):\/\//i.test(pac.value.trim())) { flash(note, 'Enter the address of the script, starting with https://.', 'err'); pac.focus(); return; }
        if (await save('proxy', current(), apply)) { flash(note, 'Applied.'); apply.disabled = true; }
      },
    }))));

  // [secure DNS] Chrome's "Use secure DNS": the DNS-over-HTTPS server for site addresses (browser/secure-dns.js). A site the
  // network's own DNS sends to an address that doesn't answer (Muse on a campus network) loads with a provider chosen.
  const dnsNote = status('secure-dns-status');
  const dnsCustom = h('input', { type: 'url', class: 'grow', id: 'pref-secureDnsCustom', 'aria-label': tr('settings.secureDns.custom', 'Server address'), placeholder: 'https://dns.example/dns-query', value: st.prefs.secureDnsCustom || '' });
  const showCustom = () => { dnsCustom.hidden = st.prefs.secureDns !== 'custom'; };
  dnsCustom.addEventListener('change', async () => {
    const v = dnsCustom.value.trim();
    // (the backend checks the address too: one it can't use is not saved)
    if ((v && !/^https:\/\//i.test(v)) || !(await save('secureDnsCustom', v, dnsCustom))) { flash(dnsNote, tr('settings.secureDns.bad', 'Enter the server address, starting with https://.'), 'err'); dnsCustom.focus(); return; }
    flash(dnsNote, tr('settings.secureDns.applied', 'Applied.'));
  });
  const dnsRow = select('secureDns', tr('settings.secureDns', 'Use secure DNS'), tr('settings.secureDns.desc', 'Which server finds the address of each site. Automatic uses your network’s DNS, encrypted when it supports that (as in Chrome). Choose a provider if a site loads in other places but times out on this network. With a provider, names only your local network knows (an intranet site) don’t open. Applies at once.'),
    [['auto', tr('settings.secureDns.auto', 'Automatic')], ['off', tr('settings.secureDns.off', 'Off (always your network’s DNS)')], ['cloudflare', 'Cloudflare (1.1.1.1)'], ['google', 'Google (8.8.8.8)'], ['quad9', 'Quad9 (9.9.9.9)'], ['custom', tr('settings.secureDns.customChoice', 'Custom…')]],
    { after: () => { showCustom(); if (st.prefs.secureDns === 'custom') dnsCustom.focus(); } });
  showCustom();
  dnsRow.querySelector('.text')?.append(dnsCustom, dnsNote);
  slots.get('adv-network').append(dnsRow);
}

async function buildExtensions(card) {
  const list = h('div', { class: 'list', id: 'extensions-list' });
  let shownItems = [];
  // One "Show in toolbar" switch per extension, the same pins as the puzzle button's menu. They apply while the toolbar shows only the pinned ones.
  const pinSwitch = (e) => {
    const only = st.prefs.extensionsToolbar === 'pinned';
    const input = h('input', { type: 'checkbox', class: 'switch', role: 'switch', 'aria-label': `Show ${e.name} in the toolbar`, checked: e.pinned || st.prefs.extensionsToolbar === 'all' });
    input.disabled = !e.button || !only;
    if (!e.button) input.title = 'This extension has no toolbar button.';
    input.addEventListener('change', async () => render(await S.pinExtension(e.id, input.checked)));
    return h('label', { class: 'ext-pin' }, h('span', { text: 'Show in toolbar' }), input);
  };
  // Site access, as in Chrome's extension menu: "On all sites" (as installed), only the sites typed here, or every site but them. An
  // extension that runs on every page (BetterCampus's script is 5 MB, ~50 ms a page) can be held to the sites it is needed on, or kept
  // off the few it gets in the way on (a sign-in page); open pages reload to feel it. Moving between the two lists empties the box, since
  // the same sites would mean the opposite; nothing changes until sites are typed.
  const siteRow = (e) => {
    const was = e.siteMode === 'except' ? 'except' : e.sites.length ? 'some' : 'all';
    const mode = h('select', { 'aria-label': `Where ${e.name} can run` }, [['all', 'On all sites'], ['some', 'Only on these sites'], ['except', 'On all sites except these']].map(([value, text]) => h('option', { value, text, selected: value === was })));
    const input = h('input', { type: 'text', class: 'grow', value: e.sites.join(', '), hidden: was === 'all' });
    const label = () => {
      input.placeholder = mode.value === 'except' ? 'login.microsoftonline.com, sites to keep it off' : 'instructure.com, your school’s Canvas domain';
      input.setAttribute('aria-label', mode.value === 'except' ? `Sites ${e.name} stays off` : `Sites ${e.name} can run on`);
    };
    label();
    const save = async (sites) => render(await S.extensionSites(e.id, sites, mode.value === 'except' ? 'except' : 'only'));
    mode.addEventListener('change', () => {
      label();
      if (mode.value === 'all') { save([]); return; }
      if (was !== 'all' && mode.value !== was) input.value = '';
      input.hidden = false; input.focus();
    });
    input.addEventListener('change', () => save(input.value.split(/[\s,;]+/).filter(Boolean)));
    const suggest = e.suggestedSites.length ? h('button', { text: 'Use suggested sites', hidden: was !== 'some', title: e.suggestedSites.join(', '), onclick: () => save(e.suggestedSites) }) : null;
    mode.addEventListener('change', () => { if (suggest) suggest.hidden = mode.value !== 'some'; });
    return h('div', { class: 'item ext-sites-row' }, h('span', { class: 'note', text: 'Runs on' }), mode, input, suggest);
  };
  const note = status('extensions-status');
  // On/off, as chrome://extensions: off unloads it and keeps it installed, across restarts. [uBlock mode] the ad blocker's is Settings → Ad blocker.
  const onSwitch = (e) => {
    const input = h('input', { type: 'checkbox', class: 'switch ext-on', role: 'switch', 'aria-label': `${e.name} on`, checked: e.enabled });
    if (e.locked) { input.disabled = true; input.title = 'This is your ad blocker: change it in Privacy and security → Ad blocker.'; }
    input.addEventListener('change', async () => {
      try { render(await S.extensionEnabled(e.id, input.checked)); } catch (err) { input.checked = !input.checked; flash(note, errText(err), 'err'); }
    });
    return input;
  };
  const reload = (e) => h('button', { text: 'Reload', class: 'ext-reload', title: `Load it again from ${e.source}`, onclick: async () => {
    const out = await S.reloadUnpacked(e.id);
    render(out.list);
    if (out.error) flash(note, out.error, 'err'); else flash(note, `Reloaded ${e.name}.`);
  } });
  const render = (items) => { shownItems = items; list.replaceChildren(...(items.length ? items.flatMap((e) => [h('div', { class: `item${e.enabled ? '' : ' ext-off'}`, 'data-ext': e.id },
    onSwitch(e),
    h('span', { class: 'grow' }, e.name, h('span', { class: 'note', text: ` ${e.version}${e.unpacked ? ' · Unpacked' : ''}${e.enabled ? '' : ' · Off'}${e.description ? ` · ${e.description}` : ''}` }),
      e.unpacked ? h('span', { class: 'note mono ext-source', text: e.source }) : null),
    e.enabled && e.button ? pinSwitch(e) : null,
    e.enabled && e.options ? h('button', { text: 'Options', onclick: () => S.extensionOptions(e.id) }) : null,
    e.unpacked ? reload(e) : null,
    h('button', { class: 'danger', text: 'Remove', title: e.unpacked ? 'Removes it from Lumen; its folder stays' : '', onclick: async () => render(await S.removeExtension(e.id)) })), e.enabled && e.canNarrow ? siteRow(e) : null].filter(Boolean))
    : [h('div', { class: 'empty-card' }, h('strong', { text: 'No extensions installed' }), h('span', { class: 'note', text: 'Find one in the Chrome Web Store and add it; it shows up here.' }))])); };
  // Developer mode → Load unpacked: a folder with a manifest.json. Its manifest is checked and what it asks for is shown before it loads.
  const loadUnpacked = h('button', { id: 'ext-load-unpacked', text: 'Load unpacked…', hidden: !st.prefs.extensionsDevMode, onclick: async () => {
    note.textContent = '';
    let picked;
    try { picked = await S.pickUnpacked(window.__lumenTestUnpackedDir); } catch (err) { flash(note, errText(err), 'err'); return; }
    if (picked.canceled) return;
    if (!picked.ok) { flash(note, picked.error, 'err'); return; }
    if (!(await confirmUnpacked(picked))) return;
    const out = await S.addUnpacked(picked.dir);
    render(out.list);
    if (out.error) flash(note, out.error, 'err'); else flash(note, `Loaded ${picked.name}.`);
  } });
  card.append(select('extensionsToolbar', tr('settings.row.showExtensionsInThe', 'Show extensions in the toolbar'), tr('settings.row.onlyTheOnesI', 'Only the ones I pin keeps the rest in the puzzle button’s menu, as Chrome does. Hide all removes the extension buttons and the puzzle button; extensions keep running, and they are listed here and in the ⋯ menu.'),
    [['pinned', 'Only the ones I pin'], ['all', 'All of them'], ['none', 'Hide all']]));
  window.addEventListener('lumen-pref', (e) => { if (e.detail.key === 'extensionsToolbar') render(shownItems); });
  render(await S.extensions());
  card.append(stackRow(tr('settings.row.installedExtensions', 'Installed extensions'), tr('settings.row.turnOneOffTo', 'Turn one off to stop it without removing it; it stays off after a restart. Removing one deletes it and its data. An extension that asks for every site can be held to the ones you list; reload open pages after changing it.'), list,
    h('div', { class: 'controls' }, note, loadUnpacked, h('button', { text: 'Open Chrome Web Store', onclick: () => S.openUrl('https://chromewebstore.google.com/') }))));
  card.append(toggle('extensionsDevMode', tr('settings.row.developerMode', 'Developer mode'), tr('settings.row.loadAnExtensionFrom', 'Load an extension from a folder on this computer (one with a manifest.json), and reload it from that folder after you change it. Lumen runs a copy, so it never writes into your folder.'), (on) => { loadUnpacked.hidden = !on; }));
}

// A real confirmation: a dialog that lists what goes back to its defaults (the backend's list, settings/reset-scope.js) and what stays.
// Resolves true only on the Reset button; Cancel, Escape and a click outside all say no.
// [uBlock mode] What choosing uBlock Origin Lite changes, said before it is installed (features/ublock-mode.js). Electron applies an extension's
// filter lists only on a session where Lumen adds no network hooks; Lumen rebuilds what its hooks did another way, and these are what differ.
const UBLOCK_DIFFERENCES = [
  "Safe Browsing and Focus mode stop a listed page as it starts loading: you see the warning or the block page, but the site has already received the request.",
  "Only Google and YouTube get Chrome’s detailed version hints and the dark-mode hint; other sites that ask for them don’t.",
  "The AI’s network log doesn’t see requests made inside embedded frames from other sites."
];
// The extensions it can be, by setting value.
const ublockDifferences = () => UBLOCK_DIFFERENCES.map((d, i) => tr(`settings.row.ublockDifference${i + 1}`, d));
const ublockOriginNote = () => tr('settings.row.ublockOriginNote', UBLOCK_ORIGIN_NOTE);
const UBLOCK_NAMES = { ublock: 'uBlock Origin Lite', 'ublock-origin': 'uBlock Origin' };
// uBlock Origin (Manifest V2) comes from its author's GitHub releases, not the store (features/ublock-origin.js).
const UBLOCK_ORIGIN_NOTE = 'uBlock Origin comes from its author’s GitHub releases (the Chrome Web Store no longer offers it): Lumen checks each download’s signature and looks for a new release once a day.';
function confirmUblock(mode = 'ublock') {
  const name = UBLOCK_NAMES[mode];
  const from = mode === 'ublock-origin' ? 'its author’s GitHub releases (its signature is checked)' : 'the Chrome Web Store';
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'confirm-dialog', id: 'ublock-confirm', 'aria-labelledby': 'ublock-confirm-title' },
      h('h3', { id: 'ublock-confirm-title', text: `Use ${name}?` }),
      h('p', { text: `Lumen installs it from ${from} and turns its own blocker off in normal windows; private windows keep Lumen’s. Do Not Track, Global Privacy Control, third-party cookie blocking, tracking-link cleanup, Safe Browsing and Focus mode keep working, with these differences:` }),
      h('ul', { id: 'ublock-confirm-list' }, ublockDifferences().map((d) => h('li', { text: d }))),
      h('p', { class: 'note', text: 'You can switch back here at any time: Lumen removes it and turns its own blocker on again.' }),
      h('form', { method: 'dialog', class: 'confirm-buttons' },
        h('button', { value: 'cancel', id: 'ublock-confirm-cancel', text: 'Cancel', autofocus: true }),
        h('button', { value: 'use', id: 'ublock-confirm-go', text: `Use ${name}` })));
    dlg.addEventListener('close', () => { const yes = dlg.returnValue === 'use'; dlg.remove(); resolve(yes); });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close('cancel'); });
    document.body.append(dlg);
    dlg.showModal();
  });
}
// [extensions] Load unpacked: what the folder's extension asks for (the install prompt's lines), before it loads. Resolves true on Load.
function confirmUnpacked(picked) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'confirm-dialog', id: 'unpacked-confirm', 'aria-labelledby': 'unpacked-confirm-title' },
      h('h3', { id: 'unpacked-confirm-title', text: `Load “${picked.name}” ${picked.version}?` }),
      h('p', { class: 'note mono', text: picked.dir }),
      picked.lines.length ? [h('p', { text: 'It can:' }), h('ul', { id: 'unpacked-confirm-list' }, picked.lines.map((l) => h('li', { text: l })))]
        : h('p', { id: 'unpacked-confirm-none', text: 'It asks for no special permissions.' }),
      h('form', { method: 'dialog', class: 'confirm-buttons' },
        h('button', { value: 'cancel', id: 'unpacked-confirm-cancel', text: 'Cancel', autofocus: true }),
        h('button', { value: 'load', id: 'unpacked-confirm-go', text: 'Load extension' })));
    dlg.addEventListener('close', () => { const yes = dlg.returnValue === 'load'; dlg.remove(); resolve(yes); });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close('cancel'); });
    document.body.append(dlg);
    dlg.showModal();
  });
}
function confirmReset(areas) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'confirm-dialog', id: 'reset-confirm', 'aria-labelledby': 'reset-confirm-title' },
      h('h3', { id: 'reset-confirm-title', text: tr('settings.reset.title', 'Reset settings?') }),
      h('p', { text: tr('settings.reset.lead', 'These go back to their defaults:') }),
      h('ul', { id: 'reset-confirm-list' }, areas.map((a) => h('li', { text: a.label }))),
      h('p', { class: 'note', text: tr('settings.reset.stays', 'Bookmarks, history, API keys, sign-ins, AI settings, widgets and Focus lists stay as they are.') }),
      h('form', { method: 'dialog', class: 'confirm-buttons' },
        h('button', { value: 'cancel', id: 'reset-confirm-cancel', text: tr('settings.reset.cancel', 'Cancel'), autofocus: true }),
        h('button', { value: 'reset', class: 'danger', id: 'reset-confirm-go', text: tr('settings.reset.go', 'Reset settings') })));
    dlg.addEventListener('close', () => { const yes = dlg.returnValue === 'reset'; dlg.remove(); resolve(yes); });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close('cancel'); });
    document.body.append(dlg);
    dlg.showModal();
  });
}
function buildReset(card) {
  const note = status('reset-status');
  const button = h('button', { class: 'danger', id: 'reset', text: tr('settings.reset.button', 'Reset settings…') });
  button.addEventListener('click', async () => {
    note.textContent = '';
    if (!(await confirmReset(st.resetAreas))) return;
    try {
      st = await S.reset();
      flash(note, tr('settings.reset.done', 'Those settings are back to their defaults.'));
      setTimeout(() => location.reload(), 600);
    } catch (err) { flash(note, errText(err), 'err'); } // (Focus mode refuses a reset: the backend says so)
  });
  const areas = st.resetAreas.map((a) => a.label);
  card.append(row(tr('settings.reset.label', 'Restore settings to their original defaults'),
    tr('settings.reset.desc', 'Resets {areas}. Bookmarks, history, API keys, sign-ins, AI settings, widgets and Focus lists stay.', { areas: areas.length > 1 ? tr('settings.reset.areasJoin', '{list} and {last}', { list: areas.slice(0, -1).join(', '), last: areas[areas.length - 1] }) : areas[0] || '' }), note, button));
  if (st.resetLocked) { button.disabled = true; flash(note, tr('settings.reset.locked', 'Focus mode is on: settings can be reset when it ends.'), 'err'); }
}

async function buildAbout(card) {
  await buildUpdates(card); // renderer/settings-updates.js
  const aboutPage = slots.get('about-lumen');
  const a = await S.about();
  const versions = h('table', { id: 'about-versions' },
    h('tr', {}, h('th', { text: 'Component' }), h('th', { text: 'Version' })),
    [['Lumen', a.version], ['Electron', a.versions.electron], ['Chromium', a.versions.chrome], ['Node.js', a.versions.node], ['V8', a.versions.v8], ['Anthropic CLI (pinned)', a.cliPinned], ['OS', a.os]]
      .map(([k, v]) => h('tr', { 'data-component': k }, h('td', { text: k }), h('td', { class: 'mono', text: v }))));
  aboutPage.append(stackRow(tr('settings.row.lumen', 'Lumen'), tr('settings.row.everyAiOneBrowser', 'Every AI, one browser. Free software under the GPL-3.0 license.'), versions));
  // For a bug report: the versions as plain text, and where to file it.
  const details = () => [...versions.querySelectorAll('tr[data-component]')].map((r) => `${r.cells[0].textContent}: ${r.cells[1].textContent}`).join('\n');
  const copyDetails = h('button', { id: 'about-copy', type: 'button', text: 'Copy version details', onclick: async () => {
    try { await navigator.clipboard.writeText(details()); copyDetails.textContent = 'Copied'; } catch { copyDetails.textContent = 'Select the table to copy it'; }
    setTimeout(() => { copyDetails.textContent = 'Copy version details'; }, 1600);
  } });
  const issues = 'https://github.com/emah-maker/lumen/issues';
  const report = h('a', { id: 'about-report', href: issues, text: 'Report a problem', onclick: (e) => { e.preventDefault(); S.openUrl(issues); } });
  aboutPage.append(row(tr('settings.row.foundAProblem', 'Found a problem?'), tr('settings.row.copyTheVersionDetails', 'Copy the version details and include them in your report.'), report, copyDetails));
  aboutPage.append(stackRow(tr('settings.row.build', 'Build'), null, h('table', {},
    [['App', a.appPath], ['Executable', a.exePath], ['Profile', a.userData], ['Packaged', a.packaged ? 'Yes' : 'No (development)']]
      .map(([k, v]) => h('tr', {}, h('td', { text: k }), h('td', { class: 'mono', text: v }))))));

  // Task manager
  const table = h('table', { id: 'task-manager' });
  const render = async () => {
    const procs = await S.taskManager();
    table.replaceChildren(h('tr', {}, h('th', { text: 'Process' }), h('th', { class: 'num', text: 'Memory' }), h('th', { class: 'num', text: 'CPU' }), h('th', { class: 'num', text: 'PID' }), h('th', {})),
      ...procs.map((p) => h('tr', {},
        h('td', { text: p.name }), h('td', { class: 'num', text: bytes(p.memoryKB * 1024) }), h('td', { class: 'num', text: `${p.cpu}%` }), h('td', { class: 'num', text: p.pid }),
        h('td', {}, p.tabIds.length === 1 ? h('button', { text: 'Restart', title: 'End this tab’s process and reload it', onclick: async () => { await S.restartTab(p.tabIds[0]); setTimeout(render, 800); } }) : null))));
  };
  slots.get('task-manager').append(stackRow(tr('settings.row.taskManager', 'Task manager'), tr('settings.row.everyLumenProcessWith', 'Every Lumen process, with memory (working set) and CPU.'), table));
  await render();
  // Refreshed every 2 s only while the table is on screen: the timer starts when it comes into view (its page opened,
  // the tab shown, the search cleared) and stops when it leaves or the page closes, so nothing runs in other sections.
  let timer = null;
  const stop = () => { clearInterval(timer); timer = null; };
  const sync = () => {
    const on = visibleNow(table) && !document.hidden && !query();
    if (on && !timer) timer = setInterval(() => { if (visibleNow(table) && !document.hidden && !query()) render(); else stop(); }, 2000);
    else if (!on) stop();
  };
  window.addEventListener('hashchange', () => setTimeout(sync, 0));
  document.addEventListener('visibilitychange', sync);
  $('search').addEventListener('input', () => setTimeout(sync, 0));
  window.addEventListener('pagehide', stop);
  if (window.IntersectionObserver) new IntersectionObserver(sync).observe(table);
  sync();
}

async function buildInternals(card) {
  const data = await S.internals();
  card.append(stackRow(tr('settings.row.gpuFeatures', 'GPU features'), data.hardwareAcceleration ? 'Graphics acceleration is on.' : 'Graphics acceleration is off (System settings).',
    h('table', { id: 'gpu-status' }, Object.entries(data.gpuFeatures).map(([k, v]) => h('tr', {}, h('td', { text: k }), h('td', { class: /enabled/.test(v) ? 'ok' : 'note', text: v }))))));
  if (data.gpuDevices.length) {
    card.append(stackRow(tr('settings.row.gpuDevices', 'GPU devices'), null, h('table', {}, data.gpuDevices.map((d) => h('tr', {},
      h('td', { class: 'mono', text: `vendor 0x${d.vendorId.toString(16)} · device 0x${d.deviceId.toString(16)}` }), h('td', { text: d.active ? 'Active' : '' }), h('td', { class: 'mono', text: d.driver }))))));
  }
  for (const s of data.sessions) {
    card.append(stackRow(tr('settings.row.session', `Session: {name}`, { name: s.name }), null, h('table', { id: 'session-info' },
      [['Persistent', s.persistent ? 'Yes' : 'No'], ['Storage', s.storagePath || '(in memory)'], ['Cache', bytes(s.cacheBytes)], ['Cookies', s.cookies ?? '—'],
        ['Proxy for https://example.com', s.proxyForExample], ['Spell check', s.spellcheck ? 'On' : 'Off'], ['User agent', s.userAgent]]
        .map(([k, v]) => h('tr', {}, h('td', { text: k }), h('td', { class: 'mono', text: String(v) }))))));
  }
  if (data.commandLine.length) card.append(stackRow(tr('settings.row.commandLineSwitches', 'Command-line switches'), null, h('span', { class: 'mono', text: data.commandLine.join(' ') })));
}

// ---------- restart notes, page classes ----------

function refreshRestartNotes() {
  for (const button of document.querySelectorAll('button.relaunch')) button.hidden = !st.restartNeeded.includes(button.dataset.key);
}
function applyPageClasses() {
  document.documentElement.classList.toggle('reduce-motion', Boolean(st.prefs.reduceMotion || st.performance?.active));
}

// ---------- navigation and search ----------

let view = { cat: DEFAULT_CATEGORY, sub: null, root: false }; // what the right pane shows (root: a narrow window with no topic open yet shows the list of topics, like iOS Settings)
const narrowQuery = window.matchMedia('(max-width: 700px)');
const isNarrow = () => narrowQuery.matches;
const query = () => $('search').value.trim().toLowerCase();
const REMEMBER = 'lumen.settings.category';
const remembered = () => { try { const id = localStorage.getItem(REMEMBER); return categories.has(id) ? id : null; } catch { return null; } };
const remember = (id) => { try { localStorage.setItem(REMEMBER, id); } catch {} };

// (one pass for the sections that finish together: at once when the last pass is 100 ms old or more, else when it is, so the first section to
// finish under a search is shown in the next task instead of always 100 ms later)
let reshowTimer = 0;
let lastShow = 0;
const reshowSoon = () => { if (!reshowTimer) reshowTimer = setTimeout(() => { reshowTimer = 0; show(); }, Math.max(0, 100 - (performance.now() - lastShow))); };
let searchedBefore = false; // (rows keep their search marks until the next show() without a search clears them)
function show() {
  lastShow = performance.now();
  const SS = window.settingsSearch;
  const words = SS.parse(query());
  const searching = words.length > 0;
  const wasSearching = searchedBefore;
  searchedBefore = searching;
  document.body.classList.toggle('searching', searching);
  // (the page's own title counts only when the query is about that page: "agents" must not match every row of "AI")
  const titlesOf = (g, slot) => SS.titlesFor(words, { group: g.dataset.title, sub: slot.isSub ? slot.title : '', cat: categories.get(slot.cat).title });
  const hitsBySlot = new Map();
  // Description-only hits are noise when something is named by the query: drop them once a label or title matches anywhere.
  let floor = 1;
  if (searching) {
    const items = [];
    for (const slot of slots.values()) for (const g of slot.groups) { const titles = titlesOf(g, slot); for (const r of g.querySelectorAll('.row')) if (r.dataset.nosearch !== '1') items.push({ label: r.querySelector('.label')?.textContent || '', titles }); }
    floor = SS.floorFor(words, items);
  }
  for (const slot of slots.values()) {
    let hits = 0;
    let best = 0;
    for (const g of slot.groups) {
      const rows = searching || wasSearching ? [...g.querySelectorAll('.row')] : [];
      if (!searching) {
        if (wasSearching) {
          for (const r of rows) { r.classList.remove('filtered'); r.style.order = ''; }
          for (const d of g.querySelectorAll('details.adv-rows')) { d.open = d.dataset.pinned === '1'; d.hidden = false; }
          g.hidden = false;
        }
        continue;
      }
      const titles = titlesOf(g, slot);
      const titleHit = SS.matchesAll(titles, words);
      let n = 0;
      for (const r of rows) {
        const fold = r.closest('details.adv-rows'); // (a row folded under "More options" also matches on the fold's own title and line)
        const s = r.dataset.nosearch === '1' ? 0 : SS.rowScore(words, fold && g.contains(fold) ? `${titles} ${fold.querySelector('summary').textContent.toLowerCase()}` : titles, { label: r.querySelector('.label')?.textContent || '', search: r.dataset.search, keywords: r.dataset.keywords || '' });
        r.classList.toggle('filtered', s < floor);
        r.style.order = String(-s); // best matches first inside a list
        if (s >= floor) { n++; best = Math.max(best, s); }
      }
      // A fold none of whose rows match is not shown: opened, it would be empty.
      for (const d of g.querySelectorAll('details.adv-rows')) { const any = rows.some((r) => d.contains(r) && !r.classList.contains('filtered')); d.open = any; d.hidden = !any; }
      g.hidden = rows.length ? n === 0 : !titleHit;
      hits += rows.length ? n : (titleHit ? 1 : 0);
    }
    hitsBySlot.set(slot, hits);
    slot.best = best;
  }
  // A sub-page's content shows in place while searching, so its link row is only needed when it matches by itself.
  if (searching) {
    for (const slot of slots.values()) {
      if (!slot.isSub || !hitsBySlot.get(slot)) continue;
      const counted = !slot.link.classList.contains('filtered');
      slot.link.classList.add('filtered');
      if (counted && slot.host) hitsBySlot.set(slot.host, Math.max(0, (hitsBySlot.get(slot.host) || 0) - 1)); // (its row is not shown, so it is no hit of the list it is in)
      const g = slot.link.closest('.group');
      if (g && ![...g.querySelectorAll('.row')].some((r) => !r.classList.contains('filtered'))) g.hidden = true;
    }
  }
  let any = false;
  for (const [id, c] of categories) {
    const own = c.slots.reduce((sum, [sid, , o]) => sum + (o?.page ? 0 : (hitsBySlot.get(slots.get(sid)) || 0)) + (hitsBySlot.get(slots.get(`${sid}~parent`)) || 0), 0);
    const subs = [...slots.values()].filter((s) => s.isSub && s.cat === id).reduce((sum, s) => sum + (hitsBySlot.get(s) || 0), 0);
    const hits = own + subs;
    c.pane.hidden = searching ? own === 0 : id !== view.cat || Boolean(view.sub) || view.root;
    c.pane.style.order = searching ? String(-Math.max(0, ...c.slots.map(([sid]) => slots.get(sid)?.best || 0), ...[...slots.values()].filter((s) => s.isSub && s.cat === id).map((s) => s.best || 0))) : ''; // best-matching page first
    any ||= hits > 0;
    const dim = searching && hits === 0;
    c.link.classList.toggle('dim', dim);
    if (dim) c.link.setAttribute('aria-disabled', 'true'); else c.link.removeAttribute('aria-disabled');
    let badge = c.link.querySelector('.hits');
    if (searching && hits > 0) {
      if (!badge) { badge = h('span', { class: 'hits', 'aria-hidden': 'true' }); c.link.append(badge); }
      badge.textContent = String(hits);
    } else badge?.remove();
    if (!searching && id === view.cat && !view.root) c.link.setAttribute('aria-current', 'page'); else c.link.removeAttribute('aria-current');
  }
  document.body.classList.toggle('root', Boolean(view.root) && !searching);
  for (const slot of slots.values()) if (slot.isSub) { slot.pane.hidden = searching ? !hitsBySlot.get(slot) : view.sub !== slot.id; slot.pane.style.order = searching ? String(-(slot.best || 0)) : ''; } // (a page shown in place ranks with its best row)
  performance.mark('show:loops');
  syncNavStop();
  performance.mark('show:nav');
  $('no-results').hidden = !searching || any || !allDone; // (sections still being built may hold the answer: no "nothing matches" until they are all in)
  const suggest = $('no-results-suggest');
  const partial = searching && !any && words.length > 1 ? words.filter((w) => [...document.querySelectorAll('#sections .row')].some((r) => SS.score([w], { label: r.querySelector('.label')?.textContent || '', search: r.dataset.search, keywords: r.dataset.keywords || '' }) > 0)) : [];
  $('no-results-partial').textContent = partial.length ? tr('settings.noResultsPartial', 'These words match on their own:') : '';
  if (partial.length) {
    suggest.replaceChildren(...partial.map((word) => h('button', { type: 'button', class: 'chip', text: word, onclick: () => { $('search').value = word; show(); $('search').focus(); } })));
    suggest.dataset.partial = '1';
  } else if (suggest.dataset.partial) { suggest.replaceChildren(); delete suggest.dataset.partial; }
  if (!suggest.children.length) {
    for (const [word, text] of [['privacy', tr('settings.suggest.privacy', 'Privacy')], ['theme', tr('settings.suggest.theme', 'Theme')], ['download', tr('settings.suggest.download', 'Downloads')], ['password', tr('settings.suggest.password', 'Passwords')], ['search engine', tr('settings.suggest.searchEngine', 'Search engine')]]) {
      suggest.append(h('button', { type: 'button', class: 'chip', text, onclick: () => { $('search').value = word; show(); $('search').focus(); } }));
    }
  }
  $('no-results-query').textContent = searching && !any ? tr('settings.noResultsFor', 'Nothing matches “{q}”', { q: query() }) : '';
  highlight(words);
  performance.mark('show:end');
  requestAnimationFrame(fitDescs);
}

// The category list is one Tab stop (the current page, or the first that still matches a search); arrow keys move within it.
function navLinks() { return [...$('nav').querySelectorAll('a')].filter((a) => a.getAttribute('aria-disabled') !== 'true'); }
function syncNavStop() {
  const nav = $('nav');
  const usable = navLinks();
  const stop = nav.contains(document.activeElement) && usable.includes(document.activeElement) ? document.activeElement : usable.find((a) => a.getAttribute('aria-current') === 'page') || usable[0];
  for (const a of nav.querySelectorAll('a')) a.tabIndex = a === stop ? 0 : -1;
  const cur = nav.querySelector('a[aria-current="page"]'); // (the narrow strip scrolls sideways: keep the current page in view)
  if (cur && nav.scrollWidth > nav.clientWidth && (cur.offsetLeft < nav.scrollLeft || cur.offsetLeft + cur.offsetWidth > nav.scrollLeft + nav.clientWidth)) nav.scrollLeft = Math.max(0, cur.offsetLeft - (nav.clientWidth - cur.offsetWidth) / 2);
  edgeFade();
}
function edgeFade() { // the narrow strip fades out on a side where more categories are hidden
  const nav = $('nav');
  nav.classList.toggle('more-right', nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 2);
  nav.classList.toggle('more-left', nav.scrollLeft > 2);
}
function initNavKeys() {
  const nav = $('nav');
  nav.addEventListener('keydown', (e) => {
    const key = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    const usable = navLinks();
    const i = usable.indexOf(document.activeElement);
    if (i < 0 || !(key || e.key === 'Home' || e.key === 'End')) return;
    e.preventDefault();
    const next = e.key === 'Home' ? usable[0] : e.key === 'End' ? usable[usable.length - 1] : usable[(i + key + usable.length) % usable.length];
    next.focus();
  });
  nav.addEventListener('focusin', (e) => { if (e.target.tagName === 'A') for (const a of nav.querySelectorAll('a')) a.tabIndex = a === e.target ? 0 : -1; });
  nav.addEventListener('scroll', edgeFade, { passive: true });
  window.addEventListener('resize', edgeFade);
}

// The page a link or the remembered category would show, without touching anything: which builders to start before the route is run.
function guessView() {
  const id = location.hash.slice(1);
  if (!id && isNarrow()) return { cat: remembered() || DEFAULT_CATEGORY, sub: null, root: true };
  const sub = slots.get(id);
  if (sub?.isSub) return { cat: sub.cat, sub: id, root: false };
  if (categories.has(id)) return { cat: id, sub: null, root: false };
  if (ALIASES[id]) return { cat: ALIASES[id].cat, sub: ALIASES[id].sub || null, focus: ALIASES[id].focus, root: false };
  return { cat: remembered() || DEFAULT_CATEGORY, sub: null, root: false };
}
let routeSeq = 0;
function route() {
  const seq = ++routeSeq;
  const r = resolveRoute();
  const need = neededBuilds(view, r.focus).filter((sid) => !isBuilt(sid));
  if (!need.length) finishRoute(r);
  else Promise.all(need.map(buildOne)).then(() => { if (seq === routeSeq) finishRoute(r); });
}
function resolveRoute() {
  let id = location.hash.slice(1);
  let focus = null;
  let focusEl = null;
  if (forceRoute && (!id || id === 'appearance' || id === 'home')) id = forceRoute;
  forceRoute = null;
  const sub = slots.get(id);
  if (!id && isNarrow()) { view = { cat: remembered() || DEFAULT_CATEGORY, sub: null, root: true }; return { id, focus, focusEl }; }
  if (sub?.isSub) view = { cat: sub.cat, sub: id, root: false };
  else if (categories.has(id)) view = { cat: id, sub: null, root: false };
  else if (ALIASES[id]) { view = { cat: ALIASES[id].cat, sub: ALIASES[id].sub || null, root: false }; focus = ALIASES[id].focus; focusEl = ALIASES[id].focusEl; }
  else view = { cat: remembered() || DEFAULT_CATEGORY, sub: null, root: false };
  remember(view.cat);
  return { id, focus, focusEl };
}
// The first page is laid out with its first screen only: the lists below the fold wait for the next frame (the first layout of a page costs
// about 1 ms a row, and nothing there can be seen yet). FOLD_ROWS: about what fits above the fold.
const FOLD_ROWS = 3;
let foldedGroups = [];
let firstRouteDone = false;
function foldBelowTheFirstScreen() {
  const pane = view.sub ? slots.get(view.sub)?.pane : categories.get(view.cat)?.pane;
  let rows = 0;
  const later = [];
  for (const g of pane ? pane.querySelectorAll('.group') : []) {
    if (rows >= FOLD_ROWS) { g.classList.add('later'); later.push(g); } else rows += g.querySelectorAll('.row').length;
  }
  return later;
}
function revealFolded() {
  if (!foldedGroups.length) return;
  for (const g of foldedGroups) { g.classList.remove('later'); g.classList.add('lazy'); } // (lazy: laid out when it nears the screen, not all at once)
  foldedGroups = [];
  requestAnimationFrame(fitDescs);
}
function finishRoute({ id, focus, focusEl }) {
  for (const timer of focusTimers) clearTimeout(timer);
  focusTimers = [];
  if (routedEl && document.activeElement === routedEl) routedEl.blur(); // (the last link's target keeps no focus once another page is asked for)
  routedEl = null;
  revealFolded(); // (a page change before the next frame: everything that was folded is there)
  if (document.activeElement === $('search') && !query()) $('search').blur(); // (#search is also the sidebar field's id: the browser would focus it)
  if (query()) $('search').value = '';
  if (!firstRouteDone && !ALIASES[id] && !query()) foldedGroups = foldBelowTheFirstScreen(); // (a link to a place further down needs it laid out)
  firstRouteDone = true;
  performance.mark('settings:route');
  show();
  performance.mark('settings:shown');
  window.__settingsPerf.visibleDone = true; // (the first screen is complete and laid out: it paints next; the lists below it follow in the next frame)
  const title = view.root ? tr('settings.title', 'Settings') : view.sub ? slots.get(view.sub).title : categories.get(view.cat).title;
  document.title = tr('settings.docTitle', 'Settings · {section}', { section: title });
  const groupTitle = ALIASES[id]?.group;
  const target = groupTitle ? [...document.querySelectorAll(`#cat-${view.cat} .group`)].find((g) => g.dataset.title === groupTitle) : focus && $(`sec-${focus}`);
  // Back from a sub-page: where its link was (the scroll the page had), else the link itself, else the top.
  const from = lastSub && slots.get(lastSub);
  const back = !target && from && from.cat === view.cat && (view.sub ? from.parent?.id === view.sub : !from.parent) && from.link;
  if (target) { target.scrollIntoView({ block: 'start' }); target.classList.remove('flash-target'); void target.offsetWidth; target.classList.add('flash-target'); setTimeout(() => target.classList.remove('flash-target'), 1800); }
  else if (back && returnTo?.sub === lastSub && returnTo.cat === view.cat) window.scrollTo(0, returnTo.y);
  else if (back && visibleNow(back)) back.scrollIntoView({ block: 'center' });
  else window.scrollTo(0, 0);
  lastSub = view.sub;
  if (!view.sub) returnTo = null;
  // (Its row may still be loading: looked for over the next second, each try cancelled by the next route.)
  if (focusEl) for (let i = 0, tries = 10; i < tries; i++) focusTimers.push(setTimeout(() => { const el = document.querySelector(focusEl); if (el && !routedEl && document.activeElement !== el) { routedEl = el; el.focus(); el.scrollIntoView({ block: 'center' }); } }, i * 100));
}

async function init() {
  if (!S) {
    $('unavailable').hidden = false;
    $('search').disabled = true;
    return;
  }
  performance.mark('settings:init');
  const [first, strings] = await Promise.all([S.get(), S.strings?.().catch(() => null)]);
  performance.mark('settings:data');
  st = first;
  // [subagents] the sidebar's Helpers button changes the same setting: coming back to this page shows what it is now
  window.addEventListener('focus', async () => {
    try {
      const fresh = await S.get();
      if (st && fresh.prefs.aiSubagents !== st.prefs.aiSubagents) { st = fresh; window.dispatchEvent(new CustomEvent('lumen-pref', { detail: { key: 'aiSubagents' } })); }
      for (const key of ['aiPermissionMode', 'tabLayout']) if (st && fresh.prefs[key] !== st.prefs[key]) { st = fresh; window.dispatchEvent(new CustomEvent('lumen-pref', { detail: { key } })); } // (the rows that show or hide with them)
    } catch { /* the page is closing */ }
  });
  window.setI18n?.(strings); // renderer/i18n.js
  applyPageClasses();
  // The sidebar and the pages, in order. Titles in the system's language; English (above) when a locale lacks one.
  const topicBack = () => h('div', { class: 'subhead topic-head' }, h('button', { class: 'back', type: 'button', 'aria-label': tr('settings.backToSettings', 'Back to Settings'), onclick: () => { location.hash = ''; } }, h('span', { class: 'chev', 'aria-hidden': 'true' }), tr('settings.title', 'Settings')));
  for (const def of CATEGORIES) {
    def.title = tr(`settings.section.${def.id}`, def.title);
    const icon = h('span', { class: `ic ic-${def.id}`, 'aria-hidden': 'true' });
    icon.innerHTML = `<svg viewBox="0 0 16 16">${CATEGORY_ICONS[def.id]}</svg>`; // constant markup
    const link = h('a', { href: `#${def.id}`, 'data-section': def.id, tabindex: '-1' }, icon, h('span', { class: 'nav-label', text: def.title }));
    if (NAV_GAPS.has(def.id)) $('nav').append(h('div', { class: 'nav-gap', 'aria-hidden': 'true' }));
    $('nav').append(link);
    const blurb = tr(`settings.blurb.${def.id}`, '');
    const pane = h('div', { class: 'pane', id: `cat-${def.id}`, hidden: true }, topicBack(), h('h1', { class: 'pane-title', text: def.title }), blurb ? h('p', { class: 'pane-desc', text: blurb }) : null);
    categories.set(def.id, { ...def, pane, link });
    $('sections').append(pane);
  }
  // Every slot: a list on its topic's page, or (with { page }) a page of its own, opened from a row in another slot's list.
  const pages = [];
  for (const def of CATEGORIES) {
    const c = categories.get(def.id);
    for (const [sid, stitle, opts] of def.slots) {
      const slot = new Slot(sid, stitle ? tr(opts?.page ? `settings.section.${sid}` : `settings.slot.${sid}`, stitle) : '', def.id);
      slots.set(sid, slot);
      if (opts?.page) pages.push([slot, opts]); else c.pane.append(slot.el);
    }
  }
  for (const [slot, opts] of pages) slots.get(opts.page).attachPage(slot, slot.title, opts.desc, opts.more);
  const BUILDS = [
    ['ai-model', buildAi], ['quick', buildQuick], ['default-browser', buildImport], ['focus', buildFocus], ['sync', buildSync], ['ai-providers', buildProviders], ['ai-setup', buildCliSetup], ['skills', buildSkills], ['macros', buildMacros], ['routines', buildRoutines], ['usage', buildUsage], ['appearance', buildAppearance], ['home', buildHome], ['apps', buildApps], ['widgets', buildWidgets],
    ['privacy', buildPrivacy], ['downloads', buildDownloads], ['files', buildFiles], ['languages', buildLanguages],
    ['accessibility', buildAccessibility], ['system', buildSystem], ['extensions-page', buildExtensions], ['reset', buildReset], ['about', buildAbout],
    ['internals', buildInternals],
  ];
  // Only the page being shown is built before it is shown: the rest is built one section at a time while the page is idle (and at
  // once when a link, the sidebar or a search needs it). FOOT says which topics a builder puts rows in; SUBS are builders of one page each.
  const FOOT = {
    'ai-model': ['ai', 'tabs', 'advanced'], quick: ['general'], 'default-browser': ['general'], focus: ['general'], sync: ['general'], 'ai-providers': ['ai'], 'ai-setup': ['ai'], skills: ['ai'], macros: ['ai'], routines: ['ai'], usage: ['ai'], appearance: ['appearance', 'tabs', 'advanced'], home: ['home'], apps: ['apps'], widgets: ['home'],
    privacy: ['privacy'], downloads: ['downloads'], files: ['downloads'], languages: ['general'], accessibility: ['accessibility'], system: st.platform === 'darwin' ? ['advanced', 'tabs', 'general'] : ['advanced', 'tabs'], // (General has one row of it, on a Mac)
    'extensions-page': ['privacy'], reset: ['advanced'], about: ['updates', 'advanced'], internals: ['advanced'],
  };
  const SUBS = new Set(['ai-providers', 'ai-setup', 'skills', 'macros', 'routines', 'usage', 'extensions-page', 'internals', 'languages', 'sync', 'focus', 'widgets']);
  const SUB_BUILDER = { 'task-manager': 'about' }; // (the Task manager is made by the About builder)
  const started = new Map(); // builder id -> promise
  const finished = new Set();
  const buildFn = new Map(BUILDS);
  isBuilt = (sid) => finished.has(sid);
  neededBuilds = (v) => {
    const own = v.sub && (SUB_BUILDER[v.sub] || v.sub);
    if (v.root) return [];
    if (own && (SUBS.has(own) || SUB_BUILDER[v.sub])) return [own];
    return BUILDS.map(([sid]) => sid).filter((sid) => !SUBS.has(sid) && FOOT[sid].includes(v.cat));
  };
  // A heading that only repeats its first row ("On startup" over "On startup", "Search engine" over "Search engine used in the
  // address bar") is said once: a one-row list loses the heading, a longer one keeps it and the row's label is read by screen readers only.
  const norm = (text) => text.trim().toLowerCase().replace(/[.…:]+$/, '');
  const tidy = (slot) => {
    for (const g of slot.groups) {
      const t = g.querySelector('.group-title');
      const rows = g.querySelectorAll('.row');
      const first = rows[0]?.querySelector('.label');
      if (!t || !first) continue;
      const a = norm(t.textContent);
      const b = norm(first.textContent);
      const same = a === b;
      const near = b.startsWith(`${a} `) || a.startsWith(`${b} `);
      if (rows.length === 1 && (same || near)) t.remove();
      else if (same) first.classList.add('sr-only');
    }
  };
  // (a list is tidied once every builder that puts rows in it is done)
  const tidyReady = () => {
    for (const [sid, slot] of slots) {
      if (slot.tidied) continue;
      const own = SUB_BUILDER[sid] || sid;
      const done = SUBS.has(own) || SUB_BUILDER[sid] ? finished.has(own) : BUILDS.every(([b]) => SUBS.has(b) || !FOOT[b].includes(slot.cat) || finished.has(b)); // (a page made by one builder waits for it; any other list for every builder of its topic)
      if (done) { slot.tidied = true; tidy(slot); }
    }
  };
  buildOne = (sid) => {
    if (!started.has(sid)) {
      started.set(sid, (async () => {
        const slot = slots.get(sid);
        try {
          performance.mark('build:' + sid);
          await buildFn.get(sid)(slot);
          performance.mark('built:' + sid);
        } catch (err) {
          slot.append(row(tr('settings.loadFailed', 'Couldn’t load this section'), tr('settings.loadFailedHint', 'Close this tab and open Settings again. If it keeps happening, restart Lumen.') + ' (' + String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') + ')'));
        }
        finished.add(sid);
        if (!allDone && searchedBefore) reshowSoon(); // (a search is on screen: the rows this section just made are searched too)
        tidyReady();
        refreshRestartNotes();
      })());
    }
    return started.get(sid);
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  let allBuilt = null;
  buildAll = () => allBuilt ||= (async () => {
    for (const [sid] of BUILDS) { if (!started.has(sid)) { await tick(); buildOne(sid); } } // (one section per task: input is answered in between)
    await Promise.all(BUILDS.map(([sid]) => buildOne(sid)));
    allDone = true;
    document.body.dataset.ready = '1';
  })();
  // [search speed] A search builds first the sections that can hold what it asks for: each page whose row in its list matches the words (its
  // label, description and keywords: "proxy" is Network and proxy's) has its builders started at once, ahead of the one-by-one buildAll. A
  // builder that makes its rows without waiting (Advanced's) has them in place before the search looks, so the answer is in the same frame.
  const buildFor = (words) => {
    if (allDone || !words.length) return;
    const SS = window.settingsSearch;
    const want = new Set();
    for (const [id, slot] of slots) {
      if (!slot.isSub || !slot.link || id.endsWith('~parent')) continue;
      if (!SS.matchesAll(String(slot.link.dataset.search || ''), words)) continue;
      for (const sid of neededBuilds({ cat: slot.cat, sub: id })) if (!started.has(sid)) want.add(sid);
    }
    for (const sid of want) buildOne(sid);
  };
  // (AI model's builder also makes the sub-pages and rows other pages link to, so it always runs; the page's own builders run beside it)
  const wanted = guessView();
  const hash = location.hash.slice(1);
  const unknown = hash && !categories.has(hash) && !ALIASES[hash] && !slots.get(hash)?.isSub; // (a sub-page some builder makes: all of them run, as before)
  await Promise.all(unknown ? BUILDS.map(([sid]) => buildOne(sid)) : neededBuilds(wanted, wanted.focus).map(buildOne));
  performance.mark('settings:ai-built'); // (its sub-pages and rows in other categories are needed to resolve any link)
  window.addEventListener('scroll', () => document.body.classList.toggle('scrolled', window.scrollY > 4), { passive: true });
  window.addEventListener('resize', fitSoon);
  document.addEventListener('contentvisibilityautostatechange', fitSoon, true); // (a list laid out now: its long descriptions get their Show more)
  document.fonts?.ready.then(fitDescs).catch(() => {});
  // Searching shows what is built at once and the rest as it finishes (see reshowSoon), so a search typed right after the page opens answers in one frame instead of waiting for every section.
  $('search').addEventListener('input', () => { revealFolded(); buildFor(window.settingsSearch.parse(query())); show(); if (!allDone) buildAll().then(() => { if (searchedBefore) show(); }); });
  $('clear-search').addEventListener('click', () => { $('search').value = ''; show(); $('search').focus(); });
  // Ctrl+F or "/" focuses search; Escape clears it.
  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
    if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') || (e.key === '/' && !typing)) {
      e.preventDefault();
      buildAll();
      $('search').focus();
      $('search').select();
    } else if (e.key === 'Escape' && document.activeElement === $('search') && $('search').value) {
      $('search').value = '';
      show();
    }
  });
  initNavKeys();
  window.addEventListener('hashchange', route);
  narrowQuery.addEventListener('change', route); // (a window made narrow or wide: the list of topics, or the first topic)
  route();
  // shown: the page can be used now; ready: every section is built too (see buildAll)
  requestAnimationFrame(() => requestAnimationFrame(() => {
    document.body.dataset.shown = '1';
    revealFolded();
    paintedResolve();
    performance.mark('settings:visible');
    buildAll();
  }));
}

init();
