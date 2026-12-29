// [site learning] What Lumen can learn from a task that worked on a site, without asking the AI and without quoting the page. Shared by
// everything that saves something per site on its own: site playbooks (features/site-playbooks.js), skills and routines (features/learned-skills.js).
//
//   siteKey(url)           which site a page belongs to: { site (registrable domain), host (exact) } or null
//   createTrail()          Lumen's own record of one run: the tools that ran, in order, where, on which kind of control, and whether each failed
//   succeeded(trail, end)  did the run work, judged only by its structure (never by words in the reply or on the page)
//   bySite(trail)          the run's steps cut per site and stripped of everything that must not be kept
//
// A page is untrusted, and the model has read it. So nothing here comes from the reply, a tool's result text or the text of a tool call: a
// step is a tool name, a generalized path and a control's role. A control's NAME does come from the page: it is kept in a field of its own
// (`name`), short, with no control characters or markup, and callers hand it back quoted, as untrusted page content. What was typed is held
// in memory while the run goes on, only so a name or a path that repeats it can be dropped; it is never part of what bySite returns.
// Electron-free (test/units/site-playbooks-units.js); loaded with the first recorded run, never at startup.
const { registrableDomain } = require('../browser/tab-groups');
const { secretReason } = require('../ai/memory');

const NAME_MAX = 40; // a longer name is the page's content (a headline, a message), not a control: dropped, not cut
const NAME_WORDS = 6;
const TRAIL_MAX = 400; // steps recorded per run
const STEPS_MAX = 20; // steps kept per site
const AVOID_MAX = 5;
const FIELDS_MAX = 12;
const MIN_STEPS = 3; // a site is worth a playbook after this many steps that worked there...
const MIN_ACTS = 2; // ...of which this many acted on the page

// The tools a trail follows, and what a step is called afterwards. Everything else (reads, searches, tab housekeeping) is not a step.
const NAV = { navigate: 'open', open_tab: 'open', go_back: 'back', go_forward: 'forward', reload: 'reload' };
const ACTS = { click: 'click', click_at: 'click-at', drag: 'drag', type_text: 'type', fill_form: 'fill', press_key: 'key', upload_file: 'upload', handle_dialog: 'dialog', document: 'document', sign_in: 'sign-in' };
const OTHER = { hover: 'hover', wait_for: 'wait', run_script: 'script' };
const DO = { ...NAV, ...ACTS, ...OTHER };
const KINDS = new Set(Object.values(DO));
const ACT_KINDS = new Set(Object.values(ACTS));

const ROLES = new Set(['button', 'link', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'checkbox', 'radio', 'switch', 'option', 'combobox', 'textbox', 'searchbox', 'slider', 'spinbutton', 'listbox', 'secret']);
// The name of one of these is the value that was picked: what the form was filled with, never kept.
const VALUE_ROLES = new Set(['option', 'radio', 'menuitemradio']);
const NAMED_KEYS = new Set(['Enter', 'Escape', 'Tab', 'Backspace', 'Delete', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End']);
const WAITS = ['text', 'gone', 'url', 'network_idle', 'loaded', 'download'];

// ---------- which site ----------

// { site: 'example.com', host: 'mail.example.com' }. Shared hosting counts as separate sites (a.github.io and b.github.io: the Public Suffix
// List's private part). An IP address or a one-word host (localhost) is its own site with its port: two local servers are two sites.
function siteKey(url) {
  let u;
  try { u = new URL(String(url)); } catch { return null; }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname) return null;
  const host = u.host.toLowerCase();
  const name = u.hostname.toLowerCase();
  const local = /^[\d.]+$/.test(name) || name.includes(':') || !name.includes('.');
  return { site: local ? host : registrableDomain(u.href) || name, host };
}

// ---------- what may be kept ----------

const words = (text) => String(text ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ');
// Does `text` repeat something typed in this run? (Case and punctuation aside: "Blue shoes" in /search/blue-shoes.)
function repeatsTyped(text, typed) {
  const w = words(text);
  if (!w) return false;
  for (const t of typed) if (t === w || (t.length >= 3 && ` ${w} `.includes(` ${t} `)) || (w.includes(' ') && ` ${t} `.includes(` ${w} `))) return true;
  return false;
}

// A control's name, or '' when it is not one worth keeping: too long, an address, an email, a number that identifies something, a secret.
function cleanName(raw, typed = []) {
  const s = String(raw ?? '').slice(0, 400).replace(/\p{C}/gu, ' ').replace(/[<>{}[\]`"“”\\|]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s || s.length > NAME_MAX || s.split(' ').length > NAME_WORDS) return '';
  if (/@|:\/\/|\d{3,}/.test(s) || secretReason(s) || repeatsTyped(s, typed)) return '';
  return s;
}

// One part of a path, kept only when it reads like a fixed route ("settings", "pull-requests"); anything with a digit, a capital, an escape,
// many words or no vowels may name a record or a person: ':id'.
function segment(raw, typed) {
  let s;
  try { s = decodeURIComponent(raw); } catch { return ':id'; }
  if (s.length > 24 || !/^[a-z]+(?:[-_][a-z]+){0,2}(?:\.(?:html?|php|aspx?|jsp))?$/.test(s) || repeatsTyped(s, typed)) return ':id';
  for (const w of s.split(/[-_.]/)) if (w.length > 14 || (w.length > 3 && !/[aeiouy]/.test(w)) || /[^aeiouy]{6}/.test(w)) return ':id';
  return s;
}
// "/orders/48213/items?key=…#x" -> "/orders/:id/items". No query, no fragment, ever.
function pathPattern(url, typed = []) {
  let u;
  try { u = new URL(String(url)); } catch { return '/'; }
  const parts = u.pathname.split('/').filter(Boolean);
  return `/${parts.slice(0, 6).map((p) => segment(p, typed)).join('/')}${parts.length > 6 ? '/…' : ''}`;
}
const cleanPath = (path) => { // a stored one, checked again
  const parts = String(path ?? '').split('/').filter(Boolean);
  return `/${parts.slice(0, 7).map((p) => (p === ':id' || p === '…' ? p : segment(p, []))).join('/')}`;
};

const cleanKey = (key) => { // named keys, or a shortcut (Control+s); a lone character could be what was typed
  const parts = String(key ?? '').split('+');
  const last = parts.pop();
  const mods = parts.filter((m) => ['Control', 'Alt', 'Meta', 'Shift'].includes(m));
  if (mods.length !== parts.length) return '';
  if (NAMED_KEYS.has(last)) return [...mods, last].join('+');
  return /^[a-z0-9]$/.test(last) && mods.some((m) => m !== 'Shift') ? [...mods, last].join('+') : '';
};

// A step as it may be stored: known fields only, each checked. Used on the way in and again on everything read from the file.
function cleanStep(raw, typed = []) {
  if (!raw || !KINDS.has(raw.do)) return null;
  const role = ROLES.has(raw.role) ? raw.role : raw.role ? 'element' : '';
  const step = { do: raw.do, path: cleanPath(raw.path) };
  const control = (r, n) => ({ role: r, ...(n && r !== 'secret' && !VALUE_ROLES.has(r) ? { name: n } : {}) });
  if (role) Object.assign(step, control(role, cleanName(raw.name, typed)));
  if (typeof raw.host === 'string' && /^[a-z0-9.:[\]-]{1,255}$/.test(raw.host)) step.host = raw.host;
  if (raw.do === 'key') { const k = cleanKey(raw.key); if (k) step.key = k; }
  if (raw.do === 'wait' && WAITS.includes(raw.how)) step.how = raw.how;
  if (raw.do === 'dialog') step.accept = raw.accept === true;
  if (raw.enter === true && raw.do === 'type') step.enter = true;
  if (raw.do === 'fill') {
    step.fields = (Array.isArray(raw.fields) ? raw.fields : []).slice(0, FIELDS_MAX).map((f) => control(ROLES.has(f?.role) ? f.role : 'element', cleanName(f?.name, typed)));
    if (raw.submit === true) step.submit = true;
  }
  return step;
}

// Two steps with the same key do the same thing to the same control (a page moved to another address keeps its keys).
const stepKey = (s) => [s.do, NAV_KINDS.has(s.do) ? s.path : '', s.role || '', (s.name || '').toLowerCase(), s.key || '', (s.fields || []).map((f) => `${f.role}:${(f.name || '').toLowerCase()}`).join(',')].join('|');
const NAV_KINDS = new Set(Object.values(NAV));

// ---------- the record of a run ----------

// agent.js execute() opens a step before the tool runs and closes it after; the tool names the control it acts on (target) on the way.
function createTrail() {
  const steps = [];
  const typed = new Set();
  const secrets = new Set(); // ...into a password or code field: what the user wrote is not kept when it repeats one (learned-skills.js)
  const typing = new WeakMap(); // step -> what it types, until the page says into which kind of field
  const noteTyped = (v) => { const w = words(v); if (w) typed.add(w); };
  const state = { declined: false, cut: false };
  return {
    // `url`: the page the step starts on. -> the open step, or null for a tool that is not followed.
    start(tool, input = {}, url = '') {
      if (tool === 'type_text') noteTyped(input?.text);
      if (tool === 'fill_form') for (const f of Array.isArray(input?.fields) ? input.fields : []) noteTyped(f?.value);
      if (!Object.hasOwn(DO, tool) || steps.length >= TRAIL_MAX) return null;
      const step = { do: DO[tool], url: String(url || ''), ok: null, targets: [], wanted: [] };
      if (tool === 'press_key') step.key = [...(Array.isArray(input?.modifiers) ? input.modifiers.map((m) => ({ control: 'Control', ctrl: 'Control', alt: 'Alt', meta: 'Meta', cmd: 'Meta', shift: 'Shift' })[String(m).toLowerCase()] || '?') : []), String(input?.key ?? '')].join('+');
      if (tool === 'wait_for') step.how = WAITS.find((k) => input?.[k] !== undefined);
      if (tool === 'handle_dialog') step.accept = input?.accept === true;
      if (tool === 'type_text' && input?.press_enter) step.enter = true;
      if (tool === 'fill_form' && input?.submit) step.submit = true;
      typing.set(step, tool === 'type_text' ? [input?.text] : tool === 'fill_form' && Array.isArray(input?.fields) ? input.fields.map((f) => f?.value) : []);
      steps.push(step);
      return step;
    },
    // The control the step acts on, as DESCRIBE read it from the page ({ role, name, secret }).
    target(step, info) {
      if (!step || !info) return;
      if (info.secret) for (const v of typing.get(step) || []) { const w = words(v); if (w) secrets.add(w); } // (a form with one: all its values)
      if (step.targets.length < FIELDS_MAX) step.targets.push({ role: info.secret ? 'secret' : String(info.role || ''), name: info.secret ? '' : String(info.name || '') });
    },
    // The step named a control by its words and the page has none like it. Compared with saved names (staleKeys), never stored.
    missed(step, text) { if (step && step.wanted.length < FIELDS_MAX) step.wanted.push(words(text)); },
    end(step, ok, url = '') { if (!step) return; step.ok = Boolean(ok); if (NAV_KINDS.has(step.do) && url) step.url = String(url); },
    decline() { state.declined = true; }, // the user said no to a card
    cut() { state.cut = true; }, // the run was made to finish (the step limit, a stall)
    get steps() { return steps; },
    get typed() { return typed; },
    get secrets() { return secrets; },
    get declined() { return state.declined; },
    get cutShort() { return state.cut; },
  };
}

// Did the run work? Structure only: it ended by itself with no error, the user neither stopped it nor said no to anything it asked, it was not
// cut off at a limit, and the last thing it did on a page did not fail. It does NOT mean the user got what they wanted: Lumen can't know that.
function succeeded(trail, { ok = false, stopped = false } = {}) {
  if (!trail || !ok || stopped || trail.declined || trail.cutShort) return false;
  const last = trail.steps[trail.steps.length - 1];
  return Boolean(last && last.ok);
}

// The run's steps per site: [{ site, host, steps, avoid, more, enough }]. `steps`: what worked, in order, repeats folded, at most STEPS_MAX
// (`more`: how many were left out). `avoid`: what failed there and was not made to work later, with the step that came next (`then`, 1-based).
// `enough`: there is a playbook's worth of it, and the last step on that site worked.
function bySite(trail) {
  const sites = new Map();
  const typed = [...trail.typed];
  for (const s of trail.steps) {
    const at = siteKey(s.url);
    if (!at || s.ok === null) continue;
    let group = sites.get(at.site);
    if (!group) sites.set(at.site, group = { site: at.site, hosts: new Map(), raw: [] });
    group.hosts.set(at.host, (group.hosts.get(at.host) || 0) + 1);
    const first = s.targets[s.targets.length - 1];
    const step = cleanStep({ ...s, path: pathPattern(s.url, typed), host: at.host, ...(s.do === 'fill' ? { fields: s.targets } : first ? { role: first.role || 'element', name: first.name } : {}) }, typed);
    group.raw.push({ step, ok: s.ok, key: stepKey(step) });
  }
  return [...sites.values()].map((g) => {
    const host = [...g.hosts].sort((a, b) => b[1] - a[1])[0][0];
    const kept = [];
    const avoid = [];
    const pending = [];
    let more = 0;
    let acts = 0;
    let count = 0;
    g.raw.forEach((r, i) => {
      if (r.step.host === host) delete r.step.host;
      if (!r.ok) { if (!g.raw.slice(i + 1).some((x) => x.ok && x.key === r.key)) pending.push(r.step); return; }
      count++;
      if (ACT_KINDS.has(r.step.do)) acts++;
      const again = kept.findIndex((k) => k.key === r.key && k.step.path === r.step.path);
      if (again >= 0 && (again === kept.length - 1 || kept.length >= STEPS_MAX)) { /* the same thing again: one line */ } else if (kept.length < STEPS_MAX) kept.push(r); else more++;
      for (const p of pending.splice(0)) if (avoid.length < AVOID_MAX && kept.length) avoid.push({ ...p, then: kept.length });
    });
    return { site: g.site, host, steps: kept.map((k) => k.step), avoid, more, enough: count >= MIN_STEPS && acts >= MIN_ACTS && Boolean(g.raw[g.raw.length - 1]?.ok) };
  });
}

// What failed on `site` for good in this run: { keys, wanted } (steps on a control that is there, and names the page no longer has).
function failedOn(trail, site) {
  const typed = [...trail.typed];
  const mine = trail.steps.filter((s) => s.ok !== null && siteKey(s.url)?.site === site);
  const keyOf = (s) => stepKey(cleanStep({ ...s, path: pathPattern(s.url, typed), ...(s.do === 'fill' ? { fields: s.targets } : s.targets.length ? { role: s.targets[s.targets.length - 1].role || 'element', name: s.targets[s.targets.length - 1].name } : {}) }, typed));
  const worked = new Set(mine.filter((s) => s.ok).map(keyOf));
  const named = new Set(mine.filter((s) => s.ok).flatMap((s) => s.targets.map((t) => words(t.name))));
  const failed = mine.filter((s) => !s.ok);
  return {
    keys: new Set(failed.filter((s) => s.targets.length).map(keyOf).filter((k) => !worked.has(k))),
    wanted: new Set(failed.flatMap((s) => s.wanted).filter((w) => w && !named.has(w))),
  };
}

// ---------- the page side ----------

// What element `id` is: { role, name, secret }. A field is named by its label and attributes only: never by its value, the text inside it,
// or (a drop-down) what it shows now, which are what the form holds. Runs in Lumen's isolated world; cleanName judges the answer again.
function describeSource(id) {
  const { HELPERS } = require('../ai/page-scripts');
  return `(() => {
    ${HELPERS}
    const entry = entryFor(${Number(id)});
    if (!entry) return null;
    const el = entry.el;
    const tag = el.tagName.toLowerCase();
    const type = String(el.type || '').toLowerCase();
    const said = clean(el.getAttribute('role')).split(' ')[0].toLowerCase();
    const input = { submit: 'button', button: 'button', reset: 'button', image: 'button', checkbox: 'checkbox', radio: 'radio', range: 'slider', search: 'searchbox', number: 'spinbutton' };
    const role = said || (tag === 'a' ? 'link' : tag === 'button' || tag === 'summary' ? 'button' : tag === 'select' ? 'combobox' : tag === 'textarea' || el.isContentEditable ? 'textbox' : tag === 'input' ? input[type] || 'textbox' : 'element');
    if (secretField(el) || /(^|\\s)(cc-|one-time-code)/i.test(el.getAttribute('autocomplete') || '')) return { role: 'secret', name: '', secret: true };
    const field = el.isContentEditable || /^(select|textarea)$/.test(tag) || (tag === 'input' && !/^(submit|button|reset|image|checkbox|radio)$/.test(type)) || /^(textbox|searchbox|combobox|listbox|slider|spinbutton)$/.test(role);
    let name = '';
    if (!field) name = accessibleName(el);
    else {
      const by = clean((el.getAttribute('aria-labelledby') || '').split(/\\s+/).map((k) => el.ownerDocument.getElementById(k)).filter((n) => n && !n.contains(el) && !el.contains(n)).map((n) => n.textContent).join(' '));
      const labels = clean([...(el.labels || [])].map((l) => { const c = l.cloneNode(true); c.querySelectorAll('select, textarea, input, button, [contenteditable]').forEach((n) => n.remove()); return c.textContent; }).join(' '));
      name = by || clean(el.getAttribute('aria-label')) || labels || clean(el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || '');
    }
    return { role, name: String(name).slice(0, 200), secret: false };
  })()`;
}

module.exports = { siteKey, cleanName, pathPattern, cleanStep, stepKey, words, createTrail, succeeded, bySite, failedOn, describeSource, NAV_KINDS, ACT_KINDS, NAME_MAX, STEPS_MAX, AVOID_MAX, MIN_STEPS, MIN_ACTS };
