// ---------- saved passwords: the scripts that run in a web page (features/passwords.js) ----------
// Two scripts, both run by main.js with executeJavaScriptInIsolatedWorld in Lumen's own world
// PASSWORD_WORLD, and only in tabs features/passwords.js allows (never private windows, research tabs,
// the AI's reader views, Lumen's own pages, or plain-http sites other than localhost):
//  - watch(): waits for the user to sign in (a form submitted, or a click / Enter with a filled password
//    field, followed by the page leaving or the field going away) and resolves with { username, password }.
//    The result goes back to main.js as the script's return value: the page gets no IPC channel, preload
//    or global of any kind, so there is nothing a page (or a script the AI runs in it) could call.
//  - fill(username, password): puts one saved login into the page's fields. Run only from the user's own
//    click (the key button or the right-click menu); it never submits the form.
// An isolated world has its own globals: the page's scripts, extensions and the AI's scripts (agent.js
// CLAUDE_WORLD, and run_script in the main world) can't see this world's variables, so a password
// captured or filled here lives only in these closures and in main.js's memory.
//
// The rules (pickCredentials, fillTargets) are plain functions over duck-typed field descriptions so
// test/units/password-units.js runs them in Node; they are stringified into the page scripts, so they use
// nothing from outside themselves.

const { generatePassword } = require('./password-generator');

const PASSWORD_WORLD = 1077; // agent.js uses 1001 (CLAUDE_WORLD); main.js has its own for page text and skills

// A field: { type, value, autocomplete, name, id, visible, form, order, readOnly, disabled }.
// `form` is the index of its <form> on the page (-1: none); `order` its position in document order.

// One-time codes, card numbers and CAPTCHAs are typed into password-type fields too: never a login.
function notALogin(f) {
  const ac = String(f.autocomplete || '').toLowerCase();
  if (/one-time-code|(^|\s)cc-/.test(ac)) return true;
  // [AI sign-in] A field marked as a password, or named one ("verifyPassword", a confirm box named "verify" with autocomplete=new-password),
  // is a password: "verif" alone left the confirm box empty, the sign-up form never went, and sign_in still said the account was made.
  if (/(^|\s)(new|current)-password/.test(ac)) return false;
  if (/pass(word|wd)/i.test(`${f.name || ''} ${f.id || ''}`) && !/otp|one.?time|2fa|mfa|captcha|card|cvv|cvc|\bpin\b/i.test(`${f.name || ''} ${f.id || ''}`)) return false;
  return /otp|totp|one.?time|2fa|mfa|verif|captcha|security.?code|cvv|cvc|card.?num|\bpin\b/i.test(`${f.name || ''} ${f.id || ''}`);
}

// What the user just signed in with: { username, password } or null (no filled password field).
// A sign-up or change-password form has several: the new one (autocomplete="new-password", else the
// last filled one) is what gets saved. The username is the nearest text or email field before it in the
// same form, preferring one marked autocomplete="username"/"email"; on a two-step sign-in (the address
// on one page, the password on the next) sites keep it in a hidden autocomplete="username" field.
function pickCredentials(fields) {
  const MAX_USERNAME = 512;
  const MAX_PASSWORD = 1024;
  const ac = (f) => String(f.autocomplete || '').toLowerCase();
  const passwords = fields.filter((f) => f.type === 'password' && f.visible && typeof f.value === 'string' && f.value && f.value.length <= MAX_PASSWORD && !notALogin(f));
  if (!passwords.length) return null;
  const fresh = passwords.filter((f) => /new-password/.test(ac(f)));
  const chosen = fresh.length ? fresh[fresh.length - 1] : passwords[passwords.length - 1];
  const texty = (f) => ['text', 'email', 'tel', ''].includes(f.type) && typeof f.value === 'string' && f.value.trim() && f.value.length <= MAX_USERNAME && !notALogin(f);
  const named = (f) => /username|email/.test(ac(f));
  const before = fields.filter((f) => texty(f) && f.visible && f.form === chosen.form && f.order < chosen.order);
  const user = before.filter(named).pop() || before.pop()
    || fields.filter((f) => (texty(f) || (f.type === 'hidden' && typeof f.value === 'string' && f.value.trim() && f.value.length <= MAX_USERNAME)) && /username/.test(ac(f))).pop();
  return { username: user ? user.value.trim() : '', password: chosen.value };
}

// Where a saved login goes: { username: order or -1, password: order or -1 }, or null when the page has
// nowhere to put it. The password field is the focused one if it is a password field, else the first
// one that isn't a "new password" field. The username field is the nearest text or email field before
// it in the same form. With no password field (step one of a two-step sign-in) only the username is
// filled: the focused text field, or one marked autocomplete="username".
function fillTargets(fields, focused = -1) {
  const ac = (f) => String(f.autocomplete || '').toLowerCase();
  const usable = (f) => f.visible && !f.readOnly && !f.disabled && !notALogin(f);
  const texty = (f) => ['text', 'email', 'tel', ''].includes(f.type) && usable(f);
  const named = (f) => /username|email/.test(ac(f));
  const passwords = fields.filter((f) => f.type === 'password' && usable(f));
  if (!passwords.length) {
    const user = fields.find((f) => f.order === focused && texty(f)) || fields.find((f) => texty(f) && /username/.test(ac(f)));
    return user ? { username: user.order, password: -1 } : null;
  }
  const pw = passwords.find((f) => f.order === focused) || passwords.find((f) => /current-password/.test(ac(f)))
    || passwords.find((f) => !/new-password/.test(ac(f))) || passwords[0];
  const before = fields.filter((f) => texty(f) && f.form === pw.form && f.order < pw.order);
  const user = before.filter(named).pop() || before.pop() || null;
  return { username: user ? user.order : -1, password: pw.order };
}

// Where "Use a strong password" goes: { fields: [order, ...], minLength, maxLength, pattern }, or null
// when the focused field isn't a new password. A new password is a field marked
// autocomplete="new-password" (and the confirm field after it), or, on a form that marks none, the
// last two password fields of a form with two or more (sign-up: password and confirm; change password:
// current, new, confirm). A field marked current-password never is, and one password field alone is a
// sign-in. The constraints are the strictest of the fields filled: the largest minlength, the smallest
// maxlength, the focused field's pattern (else the other's).
function generatorTargets(fields, focused = -1) {
  const ac = (f) => String(f.autocomplete || '').toLowerCase();
  const usable = (f) => f.type === 'password' && f.visible && !f.readOnly && !f.disabled && !notALogin(f);
  const field = fields.find((f) => f.order === focused);
  if (!field || !usable(field) || /current-password/.test(ac(field))) return null;
  const same = fields.filter((f) => usable(f) && f.form === field.form);
  const fresh = same.filter((f) => !/current-password/.test(ac(f)));
  const first = fresh.findIndex((f) => /new-password/.test(ac(f)));
  let group;
  if (first >= 0) group = fresh.slice(first, first + 2);
  else if (same.length >= 2 && fresh.length === same.length) group = fresh.slice(-2);
  else return null;
  if (!group.includes(field)) return null;
  const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
  const mins = group.map((f) => num(f.minLength)).filter(Boolean);
  const maxes = group.map((f) => num(f.maxLength)).filter(Boolean);
  const pattern = field.pattern || (group.find((f) => f.pattern) || {}).pattern || '';
  return { fields: group.map((f) => f.order), minLength: mins.length ? Math.max(...mins) : 0, maxLength: maxes.length ? Math.min(...maxes) : 0, pattern };
}

// [job site accounts] What kind of account form the page shows, for signInFor (features/passwords.js), from the field descriptions alone
// (no values are read): 'signup' (a new-password field: generatorTargets finds the password and confirm pair, with their constraints),
// 'signin' (a password field to fill), 'username' (step one of a two-step sign-in: an email or username field and no password field)
// or 'none'. -> { kind, form, minLength, maxLength, pattern }
function accountForm(fields) {
  const ac = (f) => String(f.autocomplete || '').toLowerCase();
  const usable = (f) => f.visible && !f.readOnly && !f.disabled && !notALogin(f);
  const passwords = fields.filter((f) => f.type === 'password' && usable(f));
  const none = { kind: 'none', form: -1, minLength: 0, maxLength: 0, pattern: '' };
  if (!passwords.length) {
    const user = fields.find((f) => usable(f) && (f.type === 'email' || /username|email/.test(ac(f)) || /e-?mail|user.?name|login/i.test(`${f.name || ''} ${f.id || ''} ${f.hint || ''}`)) && ['text', 'email', ''].includes(f.type));
    return user ? { ...none, kind: 'username', form: user.form } : none;
  }
  const first = passwords[0];
  if (!fields.some((f) => f.form === first.form && /current-password/.test(ac(f)))) {
    const gen = generatorTargets(fields, first.order);
    if (gen) return { kind: 'signup', form: first.form, minLength: gen.minLength, maxLength: gen.maxLength, pattern: gen.pattern };
  }
  return { ...none, kind: 'signin', form: first.form };
}

// A link or button that opens a site's sign-up form ("Create account", "Sign up", "Register"), by its words.
const SIGN_UP_TEXT = /^(create (an |your |a new )?account|create (a |your |a new )?(candidate )?profile|sign ?up|register|new (user|candidate)|join( now)?|get started)\b/i; // ("Create Profile": job sites' word for a new account)
const isSignUpText = (text) => SIGN_UP_TEXT.test(String(text || '').replace(/\s+/g, ' ').trim());
// [AI sign-in] A button or link that shows a site's own sign-in form on a page that has none yet: a chooser ("Sign in with Login" /
// "Sign in with email" on Workday, "Continue with email", "Use password") or a plain "Sign in" / "Log in". Never one for another account
// (Google, LinkedIn, SSO...) nor a code by text or a passkey: Lumen signs in only with the login saved for this site.
const SIGN_IN_TEXT = /^(?:(?:sign ?in|log ?in)(?: (?:with|using) (?:your |my |an? )?(?:e-?mail(?: address)?|login|password|username|user ?name|account|candidate (?:account|login)))?|continue with (?:e-?mail|password)|use (?:your |my )?(?:e-?mail|password)(?: instead)?|(?:i )?already have an account(?:\??,? (?:sign ?in|log ?in))?|existing (?:users?|candidates?)(?:,? (?:sign ?in|log ?in))?)$/i;
const OTHER_ACCOUNT_TEXT = /google|apple|microsoft|outlook|linkedin|facebook|meta\b|github|indeed|amazon|okta|azure|twitter|yahoo|\bx\b|\bsso\b|single sign|saml|passkey|face id|touch id|phone|sms|text me|magic link|\bcode\b/i;
const isSignInText = (text) => { const s = String(text || '').replace(/\s+/g, ' ').trim().replace(/[.!→›>]+$/, '').trim(); return s.length <= 60 && SIGN_IN_TEXT.test(s) && !OTHER_ACCOUNT_TEXT.test(s); };
// A checkbox a sign-up form needs ticked: the site's terms or privacy policy.
const TERMS_TEXT = /\b(agree|accept|terms|privacy|consent)\b/i;
// [AI sign-in] What a page says after Lumen sent a form: the account is already there (a sign-up), or not yet activated (a sign-in).
const EXISTS_TEXT = /\balready (?:exists|registered|in use|taken|(?:have|has) an account|associated|been used)|\baccount (?:with|for|using) (?:this|that|the|your) e-?mail(?: address)? (?:already|exists)/i;
// [AI sign-in] A sign-in page's own password reset link ("Forgot your password?"), by its words.
const FORGOT_TEXT = /^(?:forgot(?:ten)?(?: your| my)? password|reset(?: your| my)? password|forgot(?: your)? login|trouble signing in|can.?t sign in|need help signing in)\??$/i;
const UNVERIFIED_TEXT = /\b(?:verify|activate|confirm) your (?:e-?mail|account)\b|\b(?:not|isn.t|hasn.t)(?: been)? (?:yet )?(?:been )?(?:verified|activated|confirmed)\b/i;

// Shared by both scripts: the rules above, and collect(), which lists the page's input fields (open
// shadow roots included) with their descriptions. A field that was a password field when the user typed
// in it still counts as one after a "show password" button turned it into a text field.
const HELPERS = `
  ${notALogin.toString()}
  ${pickCredentials.toString()}
  ${fillTargets.toString()}
  ${generatorTargets.toString()}
  const state = window.__lumenPasswords || (window.__lumenPasswords = { seen: new WeakSet() });
  // [job site accounts] What a field says about itself besides name and id: Workday's data-automation-id, its <label>, aria-label and
  // placeholder (Workday's email box is id="input-4", labelled "Email Address" only by its <label>).
  const hintOf = (el) => [el.getAttribute('data-automation-id'), el.labels && el.labels[0] && el.labels[0].innerText, el.getAttribute('aria-label'), el.getAttribute('placeholder')].filter(Boolean).join(' ').replace(/\\s+/g, ' ').trim().toLowerCase().slice(0, 200);
  const collect = () => {
    const els = [];
    const walk = (root, depth) => {
      for (const el of root.querySelectorAll('input')) els.push(el);
      if (depth < 3) for (const host of root.querySelectorAll('*')) if (host.shadowRoot) walk(host.shadowRoot, depth + 1);
    };
    walk(document, 0);
    const forms = [];
    return els.map((el, order) => {
      let form = -1;
      if (el.form) { form = forms.indexOf(el.form); if (form < 0) { forms.push(el.form); form = forms.length - 1; } }
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      const visible = r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
      const type = state.seen.has(el) ? 'password' : String(el.type || '').toLowerCase();
      return { el, info: { type, value: el.value, autocomplete: el.getAttribute('autocomplete') || '', name: el.name || '', id: el.id || '', visible, form, order, readOnly: el.readOnly, disabled: el.disabled, minLength: el.minLength, maxLength: el.maxLength, pattern: el.getAttribute('pattern') || '', hint: hintOf(el) } };
    });
  };
`;

// Resolves with { username, password } once the user has signed in on this page, or null when main.js
// stops it (Save passwords turned off). One watcher per page: a second call gets the same promise.
// A trigger (a submit, or a trusted click on a button or Enter in a field, with a filled password field)
// only notes the login; it is reported when the form really goes (a submit nobody cancelled), when the
// password field goes away (a single-page sign-in), or when main.js sees the page start to leave and
// calls flush(). A click on "show password" alone leaves the field in place, so nothing is offered, and
// a noted login is forgotten after 30 seconds.
function watch() {
  return `(() => {
    ${HELPERS}
    if (state.pending) return state.pending;
    let resolveIt;
    state.pending = new Promise((resolve) => { resolveIt = resolve; });
    const listeners = [];
    const on = (type, fn) => { document.addEventListener(type, fn, true); listeners.push([type, fn]); };
    let noted = null;
    let field = null;
    // The field going away is watched through DOM changes, not a poll: the observer wakes the check
    // (once per burst) only when the page's markup or visibility attributes change.
    let watcher = null;
    let queued = 0;
    let expiry = 0;
    const stopWatching = () => { if (watcher) watcher.disconnect(); watcher = null; clearTimeout(queued); clearTimeout(expiry); queued = 0; expiry = 0; };
    const finish = (value) => {
      for (const [type, fn] of listeners) document.removeEventListener(type, fn, true);
      stopWatching();
      state.pending = null;
      state.flush = null;
      state.stop = null;
      noted = null;
      field = null;
      resolveIt(value);
    };
    const gone = (el) => !el || !el.isConnected || !el.getClientRects().length;
    const check = () => {
      if (!noted) return;
      if (gone(field)) finish(noted);
    };
    const note = () => {
      const list = collect();
      const got = pickCredentials(list.map((d) => d.info));
      if (!got) return false;
      noted = got;
      // The strong password offer() filled: main.js saves it without asking (the user chose it here).
      if (state.generated && got.password === state.generated) noted.generated = true;
      field = (list.find((d) => d.info.type === 'password' && d.el.value === got.password) || {}).el || null;
      clearTimeout(expiry);
      expiry = setTimeout(() => { noted = null; field = null; stopWatching(); }, 30000);
      if (!watcher) {
        watcher = new MutationObserver(() => { if (!queued) queued = setTimeout(() => { queued = 0; check(); }, 150); });
        watcher.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
      }
      return true;
    };
    on('input', (e) => { const t = e.target; if (t && t.tagName === 'INPUT' && String(t.type).toLowerCase() === 'password') state.seen.add(t); });
    on('submit', (e) => {
      if (!note()) return;
      setTimeout(() => { if (noted && !e.defaultPrevented) finish(noted); }, 0);
    });
    on('click', (e) => {
      if (!e.isTrusted || !e.target || !e.target.closest) return;
      if (e.target.closest('button, input[type=submit], input[type=button], input[type=image], [role=button], a')) note();
    });
    on('keydown', (e) => { if (e.isTrusted && e.key === 'Enter' && e.target && e.target.tagName === 'INPUT') note(); });
    state.flush = () => { if (noted) finish(noted); };
    state.stop = () => finish(null);
    return state.pending;
  })()`;
}

// "Use a strong password": while the user is in a new-password field (generatorTargets), a small box
// under it offers one. Choosing it (a trusted click on the box, or ↓ then Enter in the field) makes a
// password here with crypto.getRandomValues (features/password-generator.js), fills it into the
// password and confirm fields and resolves with { generated: true }, so main.js knows the tab now holds
// a password (run_script is refused there) and arms the offer again; the password itself stays in this
// world (state.generated), where watch() recognises it when the form is submitted. The box is in a
// closed shadow root and never shows the password. Resolves null when main.js stops it.
function offer(label, note) {
  return `(() => {
    ${HELPERS}
    ${generatePassword.toString()}
    if (state.offering) return state.offering;
    let resolveIt;
    state.offering = new Promise((resolve) => { resolveIt = resolve; });
    const listeners = [];
    const on = (target, type, fn) => { target.addEventListener(type, fn, true); listeners.push([target, type, fn]); };
    let host = null;
    let button = null;
    let field = null;
    let target = null;
    let picked = false;
    const hide = () => { if (host) host.remove(); host = null; button = null; field = null; target = null; picked = false; };
    const finish = (value) => {
      for (const [t, type, fn] of listeners) t.removeEventListener(type, fn, true);
      hide();
      state.offering = null;
      state.stopOffer = null;
      resolveIt(value);
    };
    const place = () => {
      if (!host || !field) return;
      const r = field.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight) { hide(); return; }
      host.style.top = Math.min(r.bottom + 4, innerHeight - 56) + 'px';
      host.style.left = Math.max(4, Math.min(r.left, innerWidth - 300)) + 'px';
    };
    const show = (el, tgt) => {
      hide();
      field = el;
      target = tgt;
      host = document.createElement('lumen-password-offer');
      host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;display:block;';
      const root = host.attachShadow({ mode: 'closed' });
      const css = document.createElement('style');
      css.textContent = ':host{color-scheme:light dark}button{all:unset;box-sizing:border-box;display:flex;flex-direction:column;gap:2px;min-width:220px;max-width:296px;padding:8px 12px;border-radius:8px;cursor:pointer;font:13px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;background:Canvas;color:CanvasText;border:1px solid color-mix(in srgb,CanvasText 18%,transparent);box-shadow:0 4px 16px rgba(0,0,0,.18)}button:hover,button.on,button:focus-visible{background:color-mix(in srgb,Highlight 14%,Canvas)}b{font-weight:600}span{opacity:.72;font-size:12px}';
      button = document.createElement('button');
      button.type = 'button';
      const b = document.createElement('b');
      b.textContent = ${JSON.stringify(String(label))};
      const s = document.createElement('span');
      s.textContent = ${JSON.stringify(String(note))};
      button.append(b, s);
      button.addEventListener('pointerdown', (e) => e.preventDefault()); // the field keeps the focus
      button.addEventListener('mousedown', (e) => e.preventDefault());
      button.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); if (e.isTrusted) choose(); });
      root.append(css, button);
      document.documentElement.appendChild(host);
      place();
    };
    const consider = (el) => {
      // Only password fields (or ones that were, before a "show password" button) are looked at further.
      if (!el || el.tagName !== 'INPUT' || (String(el.type).toLowerCase() !== 'password' && !state.seen.has(el))) { hide(); return; }
      if (el === field && host) return;
      if (state.generated && el.value === state.generated) { hide(); return; }
      const list = collect();
      const order = list.findIndex((d) => d.el === el);
      const tgt = generatorTargets(list.map((d) => d.info), order);
      if (!tgt) { hide(); return; }
      show(el, { ...tgt, els: tgt.fields.map((i) => list[i].el) });
    };
    const choose = () => {
      const tgt = target;
      if (!tgt) return;
      const password = generatePassword({ length: 20, symbols: true, minLength: tgt.minLength, maxLength: tgt.maxLength, pattern: tgt.pattern }, (n) => crypto.getRandomValues(new Uint8Array(n)));
      if (!password) { hide(); return; }
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      for (const el of tgt.els) {
        el.focus();
        setter.call(el, password);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        state.seen.add(el);
      }
      state.generated = password;
      finish({ generated: true });
    };
    on(document, 'focusin', (e) => consider(e.target));
    on(document, 'focusout', () => setTimeout(() => { if (host && document.activeElement !== field) hide(); }, 0));
    on(document, 'keydown', (e) => {
      if (!host || !e.isTrusted || e.target !== field) return;
      if (e.key === 'Escape') { hide(); return; }
      if (e.key === 'ArrowDown') { picked = true; button.classList.add('on'); e.preventDefault(); return; }
      if (e.key === 'Enter' && picked) { e.preventDefault(); e.stopPropagation(); choose(); return; }
      if (e.key !== 'Shift') { picked = false; button.classList.remove('on'); }
    });
    on(window, 'scroll', place);
    on(window, 'resize', place);
    state.stopOffer = () => finish(null);
    consider(document.activeElement);
    return state.offering;
  })()`;
}

// main.js runs these on navigation (flush) and when Save passwords is turned off (stop).
const FLUSH = '(() => { const s = window.__lumenPasswords; if (s && s.flush) s.flush(); return true; })()';
const STOP = '(() => { const s = window.__lumenPasswords; if (s && s.stop) s.stop(); if (s && s.stopOffer) s.stopOffer(); return true; })()';

// Puts one login into the page. Returns 'filled' (a password field was filled), 'username' (only the
// username: step one of a two-step sign-in) or 'none'. The values are set through the input's own value
// setter, then input and change events are sent, so frameworks (React and the like) see the change as
// typing. Nothing is submitted.
function fill(username, password) {
  return `(() => {
    ${HELPERS}
    const list = collect();
    const focused = list.findIndex((d) => d.el === document.activeElement);
    const target = fillTargets(list.map((d) => d.info), focused);
    if (!target) return 'none';
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const put = (el, value) => {
      el.focus();
      setter.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const username = ${JSON.stringify(String(username))};
    if (target.username >= 0 && username) put(list[target.username].el, username);
    if (target.password >= 0) {
      put(list[target.password].el, ${JSON.stringify(String(password))});
      state.seen.add(list[target.password].el);
    }
    return target.password >= 0 ? 'filled' : target.username >= 0 && username ? 'username' : 'none';
  })()`;
}

// ---------- [job site accounts] the scripts signInFor (features/passwords.js) runs for an automation ----------
// They live here, in PASSWORD_WORLD, like fill(): the AI's worlds never see them or the values they carry. Each answers with a word or
// a few numbers, never a field's value.
const ACCOUNT_HELPERS = `
  ${HELPERS}
  ${accountForm.toString()}
  const SIGN_UP_TEXT = ${SIGN_UP_TEXT.toString()};
  const TERMS_TEXT = ${TERMS_TEXT.toString()};
  const EXISTS_TEXT = ${EXISTS_TEXT.toString()};
  const UNVERIFIED_TEXT = ${UNVERIFIED_TEXT.toString()};
  const textOf = (el) => String(el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
  const shownEl = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const FORGOT_TEXT = ${FORGOT_TEXT.toString()};
  const forgotLink = () => [...document.querySelectorAll('a, button, [role="button"], [role="link"], [data-automation-id]')].find((el) => shownEl(el) && (FORGOT_TEXT.test(textOf(el)) || /^forgotPassword(?:Link|Button)?$/i.test(el.getAttribute('data-automation-id') || ''))) || null;
  const signUpLink = () => [...document.querySelectorAll('a, button, [role="button"], [role="link"]')].find((el) => shownEl(el) && SIGN_UP_TEXT.test(textOf(el))) || null;
  // [AI sign-in] The page's own sign-in reveal (isSignInText), by its words, else Workday's by its data-automation-id; a dialog's first.
  const SIGN_IN_TEXT = ${SIGN_IN_TEXT.toString()};
  const OTHER_ACCOUNT_TEXT = ${OTHER_ACCOUNT_TEXT.toString()};
  const isSignInText = ${isSignInText.toString()};
  const signInLink = () => {
    const all = [...document.querySelectorAll('a, button, input[type="button"], input[type="submit"], [role="button"], [role="link"], [data-automation-id]')].filter((el) => shownEl(el) && !el.disabled);
    const byText = all.filter((el) => isSignInText(textOf(el)));
    const byId = all.filter((el) => /^(?:signInWithEmailButton|signInLink|utilityButtonSignIn|signInButton)$/i.test(el.getAttribute('data-automation-id') || '') && !OTHER_ACCOUNT_TEXT.test(textOf(el)));
    const list = byText.length ? byText : byId;
    // A dialog's first, then a chooser's own words ("Sign in with Login") before a bare "Sign in" (a page header's); else page order.
    const score = (el) => (el.closest('[role="dialog"], dialog, [aria-modal="true"]') ? 2 : 0) + (/\\b(?:with|using|use|continue|already|existing)\\b/i.test(textOf(el)) ? 1 : 0);
    return list.reduce((best, el) => (!best || score(el) > score(best) ? el : best), null);
  };
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  const put = (el, value) => {
    el.focus();
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  // The form's own submit button (else the one a sign-in or sign-up page shows), clicked; a form with none is submitted. -> 'submitted' | 'none'
  const SUBMIT_TEXT = /^(sign ?in|log ?in|next|continue|submit|create( an| my)? account|sign ?up|register|verify|get started|reset( my| your)? password|send|save|change( my| your)? password|set( a| new)? password|update( my| your)? password)\\b/i;
  // A page with no <form> (Workday): a button after the field, the one for this page's kind first (want), so a header's "Sign In" is
  // never pressed for a Create Account form.
  const submitFrom = (el, want = null) => {
    const form = el && el.form;
    const inForm = form ? [...form.querySelectorAll('button, input[type="submit"], input[type="image"]')].filter((b) => shownEl(b) && !b.disabled && String(b.type || 'submit').toLowerCase() === 'submit') : [];
    const all = [...document.querySelectorAll('button, input[type="submit"], [role="button"]')].filter((b) => shownEl(b) && !b.disabled && SUBMIT_TEXT.test(textOf(b)));
    const after = el ? all.filter((b) => el.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) : [];
    const pick = (list) => (want && list.find((b) => want.test(textOf(b)))) || list[0];
    const button = inForm[0] || pick(after) || pick(all);
    if (button) { button.click(); return 'submitted'; }
    if (form) { try { form.requestSubmit(); return 'submitted'; } catch { return 'none'; } }
    return 'none';
  };
`;

// What the page asks for: { kind, minLength, maxLength, pattern, signUpLink } (accountForm, and whether a "Create account" link shows).
function accountScan() {
  return `(() => {
    ${ACCOUNT_HELPERS}
    const got = accountForm(collect().map((d) => d.info));
    // ([email codes] a page waiting on a code or an emailed link is never left for a header's "Sign in": main.js aiEmailStep finishes it)
    const atCode = () => collect().some((d) => d.info.visible && notALogin(d.info)) || /check your (?:e-?mail|inbox)|we (?:just )?(?:sent|emailed)|verification (?:code|link|e-?mail)|verify your (?:e-?mail|account)|enter (?:the|your) (?:code|passcode)/i.test(String((document.body && document.body.innerText) || '').slice(0, 4000));
    // [AI sign-in] The page's own complaint after a form went (a turned-down password, a taken email): a field marked invalid, and the
    // shortest alert or error text shown (page words, never a field's value), so a sign-in that didn't go through is never 'signed-in'.
    const invalid = collect().some((d) => d.info.visible && d.el.getAttribute('aria-invalid') === 'true');
    const alerts = [...document.querySelectorAll('[role="alert"], [aria-live="assertive"], [data-automation-id*="rror" i], [class*="error" i], [id*="error" i]')].filter((el) => !/^(?:input|select|textarea)$/i.test(el.tagName) && shownEl(el)).map(textOf).filter((t) => t.length > 2 && t.length < 300).sort((a, b) => a.length - b.length);
    const said = alerts.find((t) => EXISTS_TEXT.test(t) || UNVERIFIED_TEXT.test(t)) || alerts[0] || '';
    const told = said ? { error: said.slice(0, 200), ...(EXISTS_TEXT.test(said) ? { exists: true } : {}), ...(UNVERIFIED_TEXT.test(said) ? { unverified: true } : {}) } : {};
    return { kind: got.kind, minLength: got.minLength, maxLength: got.maxLength, pattern: got.pattern, signUpLink: Boolean(signUpLink()), ...(forgotLink() ? { forgotLink: true } : {}), ...(invalid ? { invalid } : {}), ...told, ...(got.kind === 'none' ? (atCode() ? { atCode: true } : { signInLink: Boolean(signInLink()) }) : {}) };
  })()`;
}

// [AI sign-in] Clicks the page's own sign-in reveal (signInLink above) on a page with no sign-in fields yet. -> true when there was one.
function openSignIn() {
  return `(() => {
    ${ACCOUNT_HELPERS}
    const el = signInLink();
    if (!el) return false;
    el.click();
    return true;
  })()`;
}

// Clicks the page's "Create account" link or button. -> true when there was one.
function openSignUp() {
  return `(() => {
    ${ACCOUNT_HELPERS}
    const el = signUpLink();
    if (!el) return false;
    el.click();
    return true;
  })()`;
}

// [AI sign-in] Clicks the page's "Forgot your password?" link. -> true when there was one.
function openForgot() {
  return `(() => {
    ${ACCOUNT_HELPERS}
    const el = forgotLink();
    if (!el) return false;
    el.click();
    return true;
  })()`;
}

// [AI sign-in] A password reset page asking for the email (Forgot your password?): the email, then its button. -> 'submitted' | 'none'
function requestReset(email) {
  return `(() => {
    ${ACCOUNT_HELPERS}
    const list = collect();
    const got = accountForm(list.map((d) => d.info));
    if (got.kind !== 'username') return 'none';
    const user = list.find((d) => d.info.form === got.form && accountForm([d.info]).kind === 'username');
    if (!user) return 'none';
    put(user.el, ${JSON.stringify(String(email))});
    return submitFrom(user.el, /^(reset|send|submit|continue|next)\\b/i);
  })()`;
}

// [AI sign-in] The page a reset email opens: the password into its new-password box and its confirm box, then its button.
// -> 'submitted' | 'invalid' (the page won't send it) | 'none'
function newPassword(password) {
  return `(() => {
    ${ACCOUNT_HELPERS}
    const list = collect();
    const infos = list.map((d) => d.info);
    const first = list.find((d) => d.info.type === 'password' && d.info.visible && !notALogin(d.info));
    const gen = first ? generatorTargets(infos, first.info.order) : null;
    if (!gen) return 'none';
    const password = ${JSON.stringify(String(password))};
    for (const i of gen.fields) { put(list[i].el, password); state.seen.add(list[i].el); }
    state.generated = password;
    const form = first.el.form;
    if (form && typeof form.checkValidity === 'function' && !form.checkValidity()) return 'invalid';
    return submitFrom(list[gen.fields[gen.fields.length - 1]].el, /^(reset|save|change|update|set|submit|continue)\\b/i);
  })()`;
}

// A saved login into a sign-in page (or only the username, on step one of a two-step sign-in), then the form's button.
// -> 'submitted' | 'none'
function signIn(username, password) {
  return `(() => {
    ${ACCOUNT_HELPERS}
    const list = collect();
    const got = accountForm(list.map((d) => d.info));
    const username = ${JSON.stringify(String(username))};
    if (got.kind === 'username') {
      const user = list.find((d) => d.info.form === got.form && accountForm([d.info]).kind === 'username');
      if (!user) return 'none';
      put(user.el, username);
      return submitFrom(user.el, /^(next|continue|sign ?in|log ?in)\\b/i);
    }
    if (got.kind !== 'signin') return 'none';
    const target = fillTargets(list.map((d) => d.info), -1);
    if (!target || target.password < 0) return 'none';
    if (target.username >= 0 && username) put(list[target.username].el, username);
    const pw = list[target.password].el;
    put(pw, ${JSON.stringify(String(password))});
    state.seen.add(pw);
    return submitFrom(pw, /^(sign ?in|log ?in|continue|submit)\\b/i);
  })()`;
}

// A new account: the email (and the name, when the form asks for it), the new password in the password and confirm fields, the
// terms box ticked, then the form's button. The password is remembered here as Lumen's own (state.generated), as offer() does.
// who: { email, firstName, lastName }. -> 'submitted' | 'none'
function signUp(who, password) {
  return `(() => {
    ${ACCOUNT_HELPERS}
    const list = collect();
    const infos = list.map((d) => d.info);
    const got = accountForm(infos);
    if (got.kind !== 'signup') return 'none';
    const who = ${JSON.stringify({ email: String(who?.email || ''), firstName: String(who?.firstName || ''), lastName: String(who?.lastName || '') })};
    const password = ${JSON.stringify(String(password))};
    const first = list.find((d) => d.info.type === 'password' && d.info.form === got.form && d.info.visible);
    const gen = generatorTargets(infos, first ? first.info.order : -1);
    if (!gen) return 'none';
    const same = list.filter((d) => d.info.form === got.form && d.info.visible && !d.info.readOnly && !d.info.disabled);
    const ac = (d) => String(d.info.autocomplete || '').toLowerCase();
    const words = (d) => (d.info.name + ' ' + d.info.id + ' ' + ac(d) + ' ' + String(d.info.hint || '') + ' ' + String(d.el.getAttribute('aria-label') || '') + ' ' + String(d.el.placeholder || '')).toLowerCase();
    const email = same.find((d) => d.info.type === 'email' || /email/.test(words(d)));
    if (!email || !who.email) return 'none';
    put(email.el, who.email);
    for (const d of same) {
      if (d === email || d.info.type === 'password' || d.el.value) continue;
      if (/confirm|verify|repeat|again/.test(words(d)) && /email/.test(words(d))) put(d.el, who.email);
      else if (who.firstName && /given-name|first.?name|fname/.test(words(d))) put(d.el, who.firstName);
      else if (who.lastName && /family-name|last.?name|lname|surname/.test(words(d))) put(d.el, who.lastName);
    }
    for (const i of gen.fields) { put(list[i].el, password); state.seen.add(list[i].el); }
    state.generated = password;
    const form = first.el.form;
    for (const box of (form || document).querySelectorAll('input[type="checkbox"]')) {
      if (box.checked || box.disabled || !shownEl(box)) continue;
      const label = String((box.labels && box.labels[0] && box.labels[0].innerText) || box.getAttribute('aria-label') || (box.closest('label') && box.closest('label').innerText) || '');
      if (TERMS_TEXT.test(label)) box.click();
    }
    // [AI sign-in] A form the browser won't send (a required field still empty): said, not "submitted" (the account was never made).
    if (form && typeof form.checkValidity === 'function' && !form.checkValidity()) return 'invalid';
    return submitFrom(first.el, /^(create|sign ?up|register|join|get started)\\b/i);
  })()`;
}

module.exports = { PASSWORD_WORLD, pickCredentials, fillTargets, generatorTargets, accountForm, isSignUpText, isSignInText, notALogin, EXISTS_TEXT, UNVERIFIED_TEXT, FORGOT_TEXT, openForgot, requestReset, newPassword, watch, offer, fill, accountScan, openSignUp, openSignIn, signIn, signUp, FLUSH, STOP };
