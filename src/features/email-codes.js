// [email codes] The step after a sign-in or sign-up that Lumen made for a chat's sign_in (main.js aiSignIn): a site that sends a one-time
// code or a link by email to finish it. Lumen reads that one email from the user's mailbox, enters the code on the page itself (or opens
// the link) and goes on; the AI only learns that it was verified, or why not. The code never reaches the AI, the chat or a log.
//
// What is read, and only that (PRIVACY.md says the same):
//  - Only the mailbox the user connected in Settings → Apps and connections: Gmail (its full Google sign-in: a search, then that one
//    message; or the Google sign-in in Lumen: Gmail's own unread list, subject and first line only), or Email (IMAP), any provider with an
//    app password (connectors/service.js codeMail, features/imap-mail.js). None connected (or Settings → Passwords → "Enter email codes
//    for me" off): the AI asks the user for the code, as before.
//  - Only mail from the site being signed into: its sender's domain is the site's own (adp.com for workforcenow.adp.com), a sender the
//    site's job platform uses (ALIASES: Workday's tenants mail from myworkday.com), or the sender's name or domain has the site's name.
//  - Only mail that arrived after the sign-in Lumen started on that tab (else the last 5 minutes, for a code step the page reached
//    another way), for at most WAIT_MS.
//  - Only the code or link is taken out of it, in memory; nothing else is kept. The ids of messages used are remembered for this run of
//    Lumen so an old code is never entered twice.
// A link is opened only on the site's own domain (or a platform alias): a tracking redirect elsewhere is not followed.
// SMS codes and authenticator apps are not handled; nothing here touches a CAPTCHA.
//
// Pure apart from the deps finish() is given (no Electron, no network): test/units/email-codes-units.js runs it in Node.
'use strict';

const WAIT_MS = 90000; // how long Lumen waits for the email
const POLL_MS = 4000;
const LOOKBACK_MS = 5 * 60000; // a code step Lumen didn't start: mail from the last 5 minutes
const START_MS = 15 * 60000; // Lumen's own sign-in counts as the start for this long
const SKEW_MS = 30000; // a mail server's clock a little behind Lumen's

// Job platforms, by the registrable domain of their pages: the other domains they mail from (Workday's tenants mail from myworkday.com).
// A platform's page host starts with the company (pennengineering.wd5.myworkdayjobs.com, careers-acme.icims.com): that is the site's name too.
const ALIASES = {
  'myworkdayjobs.com': ['myworkday.com', 'workday.com'],
  'myworkday.com': ['workday.com', 'myworkdayjobs.com'],
  'greenhouse.io': ['greenhouse-mail.io'],
  'icims.com': [],
  'lever.co': ['hire.lever.co'],
  'successfactors.com': ['sap.com', 'successfactors.eu', 'sapsf.com'],
  'successfactors.eu': ['sap.com', 'successfactors.com', 'sapsf.com'],
  'taleo.net': ['oracle.com', 'oraclecloud.com'],
  'oraclecloud.com': ['oracle.com'],
  'smartrecruiters.com': [],
  'ashbyhq.com': [],
  'jobvite.com': [],
  'paylocity.com': [],
  'ultipro.com': ['ukg.com', 'ultipro.com'],
  'ukg.com': ['ultipro.com'],
};
// Names that say nothing about who sent a mail ("Accounts <noreply@...>").
const GENERIC = new Set(['www', 'app', 'apps', 'mail', 'email', 'login', 'signin', 'secure', 'account', 'accounts', 'auth', 'careers', 'jobs', 'portal', 'my', 'id', 'sso', 'noreply', 'no-reply', 'info', 'support', 'team', 'com', 'net', 'org', 'co', 'io']);

let tldts = null;
const getDomain = (host) => { try { return (tldts ||= require('tldts-experimental')).getDomain(host, { allowPrivateDomains: true }) || host; } catch { return host; } };
const hostOf = (s) => String(s || '').toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');

// The sender terms for a site (its host, as passwords.js siteOf gives it): { domains, names } -> both lowercase.
function senderTerms(site) {
  const host = hostOf(site);
  if (!host) return { domains: [], names: [] };
  const reg = getDomain(host);
  const domains = [...new Set([reg, ...(ALIASES[reg] || [])])].filter(Boolean);
  const labels = host.split('.');
  const regLabel = reg.split('.')[0];
  // The site's name: its registrable label (adp), and on a platform the company's own first label (pennengineering.wd5.myworkdayjobs.com).
  const tenant = ALIASES[reg] ? labels[0].replace(/^(?:careers|jobs)-|-(?:careers|jobs)$/g, '') : '';
  const names = [...new Set([regLabel, tenant])].filter((n) => n && n.length >= 3 && !GENERIC.has(n) && !/^wd\d+$/.test(n) && !/^\d+$/.test(n) && /^[a-z0-9-]+$/.test(n));
  return { domains, names };
}

// Does a message come from the site? m: { from: 'addr@domain', fromName }.
function fromSite(m, terms) {
  const addr = String(m?.from || '').toLowerCase().trim();
  const at = addr.lastIndexOf('@');
  const domain = at > 0 ? hostOf(addr.slice(at + 1)) : '';
  if (domain && terms.domains.some((d) => domain === d || domain.endsWith(`.${d}`))) return true;
  const name = String(m?.fromName || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  const squashed = name.replace(/ /g, '');
  const local = at > 0 ? addr.slice(0, at) : '';
  return terms.names.some((n) => {
    const plain = n.replace(/-/g, '');
    return (domain && getDomain(domain).split('.')[0] === n) || squashed.includes(plain) || local.replace(/[^a-z0-9]/g, '') === plain;
  });
}

// ---- the code in an email
const KEYWORD = /\b(?:verification|verify|security|one[- ]?time|single[- ]use|passcode|pass code|otp|confirmation|confirm|access|authentication|login|log[- ]?in|sign[- ]?in|pin|code)\b/i;
const CODE_WORD = /\b(?:code|passcode|otp|pin)\b/i;
const DIGITS = /(?<![\w$€£#.,/:-])(\d{3}[ -]\d{3}|\d{4,8})(?![\w%/:.,-]?\d)(?![\w])/g;
const ALNUM = /(?<![\w-])(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])([A-Za-z0-9]{5,8})(?![\w-])/g;
const YEAR = /^(?:19|20)\d\d$/;
// Lines that are never about the code (a footer), and what just before or after a number says it is something else.
const NOISE = /(?:©|copyright|\ball rights\b|\bunsubscribe\b)/i;
const BEFORE = /(?:\bsuite|\bste\.?|\bp\.?o\.? box|\bphone|\btel\.?|\bfax|\bcall|\bext\.?|\breference|\bref\.?|\border|\breq\.?|\brequisition|\bid|\bjob|\bno\.|\bnumber|\binvoice|\bticket|\bcase|#|\b[A-Z]{2}|\d[ -]|\bjoin|\bover|\$)\s*:?\s*$/;
const AFTER = /^\s*(?:minutes?|mins?|hours?|days?|seconds?|businesses|people|users|%|[a-z]+ (?:street|st|avenue|ave|road|rd|blvd|drive|dr|lane)\b)/i;

function candidates(line) {
  const out = [];
  for (const m of line.matchAll(DIGITS)) out.push({ token: m[1].replace(/[ -]/g, ''), at: m.index, end: m.index + m[1].length });
  for (const m of line.matchAll(ALNUM)) if (!/^\d+$/.test(m[1])) out.push({ token: m[1], at: m.index, end: m.index + m[1].length });
  return out.filter((c) => !(c.token.length === 4 && YEAR.test(c.token)) && !BEFORE.test(line.slice(Math.max(0, c.at - 14), c.at)) && !AFTER.test(line.slice(c.end, c.end + 30))).sort((a, b) => a.at - b.at);
}

// subject + text -> the one-time code, or ''.
function codeIn(subject, text) {
  const subj = String(subject || '').slice(0, 300);
  if (KEYWORD.test(subj)) {
    const c = candidates(subj).filter((x) => !NOISE.test(subj));
    if (c.length === 1) return c[0].token;
  }
  const lines = String(text || '').slice(0, 60000).split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 400);
  // A keyword line: a code after the keyword on that line, else alone on one of the next three lines.
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!KEYWORD.test(line)) continue;
    const word = line.search(CODE_WORD) >= 0 ? line.search(CODE_WORD) : line.search(KEYWORD);
    if (!NOISE.test(line)) {
      const after = candidates(line).filter((c) => c.at > word);
      if (after.length) return after[0].token;
    }
    for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
      const c = candidates(lines[j]);
      if (c.length === 1 && lines[j].replace(/[\s:.-]/g, '').length <= c[0].token.length + 2 && !NOISE.test(lines[j])) return c[0].token;
    }
    if (!NOISE.test(line)) {
      const before = candidates(line);
      if (before.length === 1 && CODE_WORD.test(line)) return before[0].token; // "482913 is your code"
    }
  }
  // A line that is only a code, in a message that talks about a code.
  if (KEYWORD.test(subj) || lines.some((l) => CODE_WORD.test(l))) {
    for (const l of lines) {
      const c = candidates(l);
      if (c.length === 1 && l.replace(/[\s:.-]/g, '').length === c[0].token.length && c[0].token.length >= 5) return c[0].token;
    }
  }
  return '';
}

// ---- a link in an email
const LINK_WORD = /\b(?:verify|verification|confirm|activate|validate|magic|sign[- ]?in|log[- ]?in|login|continue|access|authenticate|complete|reset|recover|(?:new|set)[- ]?password)\b/i; // ([AI sign-in] a password reset the AI asked for, too)
const NOT_LINK = /(?:unsubscribe|privacy|terms|help|support|preferences|optout|opt-out|policy|legal|facebook|twitter|linkedin|instagram|youtube|mailto:)/i;
const decode = (s) => String(s).replace(/&amp;/gi, '&').replace(/&#38;/g, '&').replace(/&quot;/gi, '"').replace(/&#x2f;/gi, '/').replace(/&#47;/g, '/');
function linksIn(html, text) {
  const out = [];
  for (const m of String(html || '').slice(0, 300000).matchAll(/<a\b[^>]*?\bhref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a\s*>/gi)) out.push({ href: decode(m[2]).trim(), label: m[3].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) });
  for (const m of String(text || '').slice(0, 60000).matchAll(/https:\/\/[^\s<>"')\]]{4,2000}/g)) out.push({ href: m[0], label: '' });
  return out;
}
// html + text -> the verify link on the site's own domain (or a platform alias), or ''.
function linkIn(html, text, terms) {
  for (const l of linksIn(html, text)) {
    let u;
    try { u = new URL(l.href); } catch { continue; }
    if (!(u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK.test(u.hostname))) || u.username || u.password) continue; // (plain http only for a site on this computer, as Saved passwords allows)
    const reg = getDomain(hostOf(u.hostname));
    if (!terms.domains.includes(reg)) continue;
    if (NOT_LINK.test(l.href) || NOT_LINK.test(l.label)) continue;
    if (LINK_WORD.test(l.label) || LINK_WORD.test(`${u.pathname} ${u.search}`)) return u.href;
  }
  return '';
}

const LOOPBACK = /^(?:127\.0\.0\.1|localhost|\[::1\])$/;
let htmlToTextFn = null;
const htmlText = (html) => { try { return (htmlToTextFn ||= require('./connectors/util').htmlToText)(html); } catch { return String(html || '').replace(/<[^>]*>/g, ' '); } };

// One message -> { code } | { link } | null. m: { subject, text, html, snippet }.
function extract(m, terms, want = 'code') {
  const text = m?.text || (m?.html ? htmlText(m.html) : '') || m?.snippet || '';
  if (want !== 'link') { const code = codeIn(m?.subject, text); if (code) return { code }; }
  if (want !== 'code') { const link = linkIn(m?.html, m?.text, terms); if (link) return { link }; }
  return null;
}

// The newest message from the site since `since` that holds what the page wants. -> { id, from, code | link } | null
function pick(messages, { terms, since, used = new Set(), want = 'code' }) {
  const fresh = (Array.isArray(messages) ? messages : []).filter((m) => m && Number(m.at) >= since && !used.has(String(m.id)) && fromSite(m, terms)).sort((a, b) => b.at - a.at);
  for (const m of fresh) {
    const got = extract(m, terms, want);
    if (got) return { id: String(m.id), from: String(m.from || '').split('@').pop().toLowerCase(), ...got };
  }
  return null;
}

// Gmail's search for the site's mail since a time (seconds): from:(adp.com OR adp) after:1702500000
function gmailQuery(terms, since) {
  const words = [...terms.domains, ...terms.names].filter((w) => /^[a-z0-9.-]+$/.test(w));
  return `from:(${words.join(' OR ')}) after:${Math.floor(since / 1000) - 60}`;
}

// ---- the page (run in passwords.js's own world, PASSWORD_WORLD)
// A field: { type, autocomplete, name, id, label, maxLength, visible, disabled, readOnly }.
// The fields an email code goes in: one marked or named as a code, or a row of single-character boxes. -> indexes, [] for none.
function codeFields(fields) {
  const usable = fields.map((f, i) => ({ ...f, i })).filter((f) => f.visible && !f.disabled && !f.readOnly && /^(text|tel|number|password|)$/.test(String(f.type || '').toLowerCase()) && !/(?:new|current)-password/i.test(f.autocomplete || '') && !/pass(?:word|wd)/i.test(`${f.name || ''} ${f.id || ''} ${f.label || ''}`)); // ([AI sign-in] a "Verify New Password" box is no code field)
  const words = (f) => `${f.name || ''} ${f.id || ''} ${f.label || ''}`;
  const marked = usable.filter((f) => /one-time-code/i.test(f.autocomplete || '') || (/(?:code|otp|passcode|verif|one.?time|\bpin\b|token)/i.test(words(f)) && !/(?:zip|postal|promo|coupon|discount|gift|country|area|phone|captcha|referral|invite)/i.test(words(f))));
  const boxes = usable.filter((f) => Number(f.maxLength) === 1);
  if (boxes.length >= 4 && boxes.length <= 8) return boxes.map((f) => f.i);
  return marked.length ? [marked[0].i] : [];
}
// The page's own words: is it waiting on an email? 'email' | 'other' (a text message or an app) | ''.
const EMAIL_STEP = /(?:check your (?:e-?mail|inbox)|(?:we|we've|we have|has been|was|been) (?:just )?(?:sent|e-?mailed)|sent (?:you |a |an )?(?:e-?mail|code|link|verification)|verify your (?:e-?mail|account|identity)|confirm your (?:e-?mail|account)|verification (?:e-?mail|link|code)|enter the code|security code|one-time (?:code|passcode|password))/i;
const OTHER_STEP = /(?:text message|\bsms\b|sent to your (?:phone|mobile)|authenticator app|authentication app|mobile app|ending in \d{2,4}\b(?![^.]*e-?mail))/i;
function stepOf(text) {
  const t = String(text || '').slice(0, 20000);
  if (!EMAIL_STEP.test(t)) return '';
  if (OTHER_STEP.test(t) && !/e-?mail/i.test(t)) return 'other';
  return 'email';
}

const PAGE = `
  const shownEl = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const labelOf = (el) => String((el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute('aria-label') || el.placeholder || '').slice(0, 120);
  const list = [...document.querySelectorAll('input')].map((el) => ({ el, info: { type: String(el.type || '').toLowerCase(), autocomplete: el.getAttribute('autocomplete') || '', name: el.name || '', id: el.id || '', label: labelOf(el), maxLength: el.maxLength, visible: shownEl(el), disabled: el.disabled, readOnly: el.readOnly } }));
  ${codeFields.toString()}
  const EMAIL_STEP = ${EMAIL_STEP.toString()};
  const OTHER_STEP = ${OTHER_STEP.toString()};
  ${stepOf.toString()}
  const pageText = String((document.body && document.body.innerText) || '');
  const targets = codeFields(list.map((d) => d.info));
`;

// What the page asks for now: { step: 'email' | 'other' | '', code: <fields for a code>, error: the page shows an error }.
function scanScript() {
  return `(() => {
    ${PAGE}
    return { step: stepOf(pageText), code: targets.length, error: /(?:invalid|incorrect|expired|wrong|didn['’]t match|does not match|try again)/i.test(pageText) };
  })()`;
}

// The code into the page's field (or one character per box), then its button; the page's own auto-submit counts too.
// -> 'submitted' | 'filled' | 'none'
function enterScript(code) {
  return `(() => {
    ${PAGE}
    const code = ${JSON.stringify(String(code))};
    if (!targets.length) return 'none';
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const put = (el, value) => { el.focus(); setter.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: value.slice(-1) })); el.dispatchEvent(new Event('change', { bubbles: true })); };
    const fields = targets.map((i) => list[i].el);
    if (fields.length > 1) { if (fields.length !== code.length) return 'none'; fields.forEach((el, i) => put(el, code[i])); } else put(fields[0], code);
    const last = fields[fields.length - 1];
    const textOf = (b) => String(b.innerText || b.value || b.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
    const WANT = /^(verify|submit|continue|next|confirm|sign ?in|log ?in|done|validate)\\b/i;
    const form = last.form;
    const inForm = form ? [...form.querySelectorAll('button, input[type="submit"]')].filter((b) => shownEl(b) && !b.disabled && (String(b.type || 'submit').toLowerCase() === 'submit' || WANT.test(textOf(b)))) : [];
    const after = [...document.querySelectorAll('button, input[type="submit"], [role="button"]')].filter((b) => shownEl(b) && !b.disabled && WANT.test(textOf(b)) && (last.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
    const button = inForm.find((b) => WANT.test(textOf(b))) || inForm[0] || after[0];
    if (button) { button.click(); return 'submitted'; }
    if (form) { try { form.requestSubmit(); return 'submitted'; } catch { /* the page's own script sends it */ } }
    return 'filled';
  })()`;
}
// A code the site didn't take is taken back out of its field (the AI may read the page next).
function clearScript() {
  return `(() => {
    ${PAGE}
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    for (const i of targets) { const el = list[i].el; setter.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })); }
    return targets.length;
  })()`;
}

// When the wait for mail starts: Lumen's own sign-in on this site (kept 15 minutes), else 5 minutes back.
function windowStart(started, site, now) {
  if (started && started.site === site && now - started.at >= 0 && now - started.at <= START_MS) return started.at - SKEW_MS;
  return now - LOOKBACK_MS;
}

const used = new Set(); // ids of messages whose code or link Lumen used, this run of Lumen only

// Finishes an email step on the tab. deps: { scan(), enter(code), clear(), open(url), settle(), mail({ query, terms, since }) -> [messages],
// now(), sleep(ms), waitMs, pollMs }. ctx: { site, since }.
// -> { ok: true, did: 'code' | 'link', from } | { ok: false, reason: 'no-step' | 'other-step' | 'no-mail' | 'not-taken' | 'mailbox', detail }
async function finish(deps, { site, since }) {
  const now = deps.now || Date.now;
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  let page;
  try { page = await deps.scan(); } catch { page = null; }
  if (!page || (!page.code && page.step !== 'email')) return { ok: false, reason: page?.step === 'other' ? 'other-step' : 'no-step' };
  if (page.step === 'other' && !page.code) return { ok: false, reason: 'other-step' };
  const want = page.code ? 'code' : 'link';
  const terms = senderTerms(site);
  if (!terms.domains.length) return { ok: false, reason: 'no-step' };
  const query = gmailQuery(terms, since);
  const end = now() + (deps.waitMs ?? WAIT_MS);
  const look = async () => pick(await deps.mail({ query, terms, since }), { terms, since, used, want }); // (only what pick() takes out is kept)
  let got;
  for (;;) {
    try { got = await look(); } catch (err) { return { ok: false, reason: 'mailbox', detail: String(err?.message || err).slice(0, 200) }; }
    if (got || now() >= end) break;
    await sleep(deps.pollMs ?? POLL_MS);
  }
  if (!got) return { ok: false, reason: 'no-mail', want };
  used.add(got.id);
  if (got.link) {
    try { await deps.open(got.link); } catch { return { ok: false, reason: 'not-taken', from: got.from, want }; }
    await deps.settle();
    return { ok: true, did: 'link', from: got.from };
  }
  let r;
  try { r = await deps.enter(got.code); } catch { r = 'none'; }
  got.code = ''; // (the code is in the page's field now, and nowhere else)
  if (r === 'none') return { ok: false, reason: 'not-taken', from: got.from, want };
  await deps.settle();
  let after;
  try { after = await deps.scan(); } catch { after = null; }
  if (after?.code && after.error) { try { await deps.clear(); } catch { /* the page went on */ } return { ok: false, reason: 'not-taken', from: got.from, want }; }
  return { ok: true, did: 'code', from: got.from };
}

module.exports = { WAIT_MS, ALIASES, senderTerms, fromSite, codeIn, linkIn, extract, pick, gmailQuery, codeFields, stepOf, scanScript, enterScript, clearScript, windowStart, finish, _used: used };
