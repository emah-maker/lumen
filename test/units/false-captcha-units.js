// [no false CAPTCHA] A job application run said "A CAPTCHA and password setup are still pending" on a Create Profile page that had no
// CAPTCHA, and when the user said to make the password itself, it repeated the CAPTCHA instead of calling sign_in. Two causes, both here:
//   1. the CAPTCHA probe (page-scripts.js captchaKind) counted an invisible reCAPTCHA (a submit button with data-sitekey, the v3 corner
//      badge, the challenge frame parked off screen) as a CAPTCHA, and the note told the AI to stop;
//   2. the give-up detector (handoff.js) took any reply naming a CAPTCHA as a real stop, so a guessed one was never questioned.
// Pure Node: the probe runs on a small fake DOM in a vm context.
const vm = require('vm');
const scripts = require('../../src/ai/page-scripts');
const handoff = require('../../src/ai/handoff');
const automationPage = require('../../src/ai/automation-page');
const pageReading = require('../../src/ai/page-reading');
const passwordPage = require('../../src/features/password-page');
const { Agent } = require('../../src/ai/agent');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 300)}`}`); };

// ---- a fake DOM: elements with a tag, attributes, a box and a style; selectors: tag, .class, [attr], [attr="v"], comma lists.
function el(tag, attrs = {}, { rect = [0, 0, 0, 0], style = {}, parent = null } = {}) {
  const [left, top, width, height] = rect;
  const node = {
    nodeType: 1, tagName: tag.toUpperCase(), parentElement: parent, style: { display: 'block', visibility: 'visible', opacity: '1', ...style },
    getAttribute: (n) => (n in attrs ? String(attrs[n]) : null),
    getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height }),
    closest(sel) { for (let e = node; e; e = e.parentElement) if (matches(e, sel)) return e; return null; },
  };
  return node;
}
function matchOne(e, sel) {
  sel = sel.trim();
  let m = sel.match(/^\.([\w-]+)$/);
  if (m) return String(e.getAttribute('class') || '').split(/\s+/).includes(m[1]);
  m = sel.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
  if (m) return e.getAttribute(m[1]) !== null && (m[2] === undefined || e.getAttribute(m[1]) === m[2]);
  return e.tagName === sel.toUpperCase();
}
const matches = (e, sel) => sel.split(',').some((s) => matchOne(e, s));
function probe(nodes, text = 'Create Profile Email Password Confirm password Create') {
  const ctx = {
    window: { scrollX: 0, scrollY: 0 },
    getComputedStyle: (e) => e.style,
    document: { body: { innerText: text }, querySelectorAll: (sel) => nodes.filter((n) => matches(n, sel)), querySelector: (sel) => nodes.find((n) => matches(n, sel)) || null },
  };
  return vm.runInNewContext(scripts.captchaProbe, ctx);
}

// The page from the report: a Create Profile form whose submit button carries an invisible reCAPTCHA, plus Google's usual leftovers.
const body = el('body');
const badge = el('div', { class: 'grecaptcha-badge' }, { rect: [1000, 700, 256, 60], parent: body });
const createProfile = [
  el('button', { class: 'g-recaptcha btn', 'data-sitekey': 'k', 'data-callback': 'onSubmit' }, { rect: [400, 500, 160, 44], parent: body }),
  badge,
  el('iframe', { src: 'https://www.google.com/recaptcha/api2/anchor?k=k&size=invisible', title: 'reCAPTCHA' }, { rect: [1000, 700, 256, 60], parent: badge }),
  el('iframe', { src: 'https://www.google.com/recaptcha/api2/bframe?k=k', title: 'recaptcha challenge expires in two minutes' }, { rect: [0, -10000, 400, 580], style: { visibility: 'hidden' }, parent: body }),
];
check('an invisible reCAPTCHA (submit button, corner badge, parked challenge frame) is not a CAPTCHA', probe(createProfile) === '', probe(createProfile));
check('an invisible hCaptcha box is not a CAPTCHA', probe([el('div', { class: 'h-captcha', 'data-sitekey': 'k', 'data-size': 'invisible' }, { rect: [0, 0, 300, 80], parent: body })]) === '');
check('a CAPTCHA box that has not drawn anything (0×0) is not a CAPTCHA', probe([el('div', { class: 'cf-turnstile', 'data-sitekey': 'k' }, { rect: [0, 0, 0, 0], parent: body })]) === '');
check('a challenge frame hidden by its parent is not a CAPTCHA', probe([el('iframe', { src: 'https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html#frame=challenge' }, { rect: [10, 10, 400, 600], parent: el('div', {}, { style: { opacity: '0' } }) })]) === '');

// Real ones a person must answer still count.
check('a shown reCAPTCHA checkbox is a CAPTCHA', probe([el('iframe', { src: 'https://www.google.com/recaptcha/api2/anchor?k=k&size=normal', title: 'reCAPTCHA' }, { rect: [400, 400, 304, 78], parent: body })]) === 'reCAPTCHA');
check('a reCAPTCHA challenge that popped up is a CAPTCHA', probe([el('iframe', { src: 'https://www.google.com/recaptcha/api2/bframe?k=k', title: 'recaptcha challenge expires in two minutes' }, { rect: [300, 100, 400, 580], parent: body })]) === 'reCAPTCHA');
check('a shown hCaptcha box is a CAPTCHA', probe([el('div', { class: 'h-captcha', 'data-sitekey': 'k' }, { rect: [0, 0, 303, 78], parent: body })]) === 'hCaptcha');
check('a shown Turnstile box is a CAPTCHA', probe([el('div', { class: 'cf-turnstile', 'data-sitekey': 'k' }, { rect: [0, 0, 300, 65], parent: body })]) === 'Cloudflare Turnstile');
check('a "verify you are human" page is a human check', probe([], 'Verify you are human by completing the action below.') === 'a human check');

// Every place that looks for a CAPTCHA uses the same probe: the job run's form scan and the page-health read.
check('the job run form scan uses the shared probe', automationPage.scanSource().includes('grecaptcha-badge') && !/\.some\(shown\)/.test(automationPage.scanSource().split('captcha =')[1]?.slice(0, 120) || ''));
check('the page-health probe uses the shared probe', pageReading.probeScript(false).includes('grecaptcha-badge'));

// ---- the give-up detector: a CAPTCHA stop needs evidence.
const REPLY = 'CHA’s profile is blocked by a CAPTCHA. Complete it in Create Profile so I can continue with the password setup.';
const REQUEST = 'bro create the password using the 1 password cli urself';
const unseen = handoff.classify(REPLY, REQUEST, { captcha: false });
check('a CAPTCHA stop with no CAPTCHA seen is a handoff (captcha-unseen)', unseen.handoff === true && unseen.kind === 'captcha-unseen', JSON.stringify(unseen));
check('...even when it also names the password step', handoff.classify('CHA — I reached Create Profile. A CAPTCHA and password setup are still pending.', 'apply', { captcha: false }).kind === 'captcha-unseen');
check('a CAPTCHA stop with one seen stays a legit stop', handoff.classify(REPLY, REQUEST, { captcha: true }).legit === 'captcha');
check('a reply saying no CAPTCHA appeared is not one', handoff.classify('I filled the profile; no CAPTCHA appeared. It is ready for you to review before I submit.', 'apply', { captcha: false }).kind !== 'captcha-unseen');
const follow = handoff.followupFor('captcha-unseen');
check('its follow-up says to look again and call sign_in for the password', handoff.isRetryText(follow) && /Read the page again/.test(follow) && /sign_in/.test(follow) && /password/.test(follow), follow);

// ---- the run: handoffRetry looks at the tab before it accepts a CAPTCHA stop.
const fakeWc = (kind) => ({ isDestroyed: () => false, getURL: () => 'https://careers.example.org/create-profile', executeJavaScriptInIsolatedWorld: async (_w, [{ code }]) => (code === scripts.captchaProbe ? kind : []) });
const runOf = (kind) => ({ debugTarget: () => fakeWc(kind), handoffVerdict: Agent.prototype.handoffVerdict, signInEvidence: Agent.prototype.signInEvidence, signInOffered: () => true, skillRun: null });
const messagesOf = (text) => Object.assign([{ role: 'user', content: REQUEST }, { role: 'assistant', content: [{ type: 'text', text }] }], { settings: { model: 'codex:gpt-6-2-sol' } });
(async () => {
  const none = await Agent.prototype.handoffRetry.call(runOf(''), messagesOf(REPLY), REQUEST, { limited: false });
  check('run: a CAPTCHA reply on a page that shows none gets the follow-up', none?.kind === 'captcha-unseen', JSON.stringify(none));
  const real = await Agent.prototype.handoffRetry.call(runOf('hCaptcha'), messagesOf(REPLY), REQUEST, { limited: false });
  check('run: a CAPTCHA reply on a page that shows one stands', real === null, JSON.stringify(real));
  // [user authority] The user said there is none: their word beats the page. The probe isn't run, and the follow-up quotes them.
  let probed = false;
  const told = { ...runOf('hCaptcha'), debugTarget: () => { probed = true; return fakeWc('hCaptcha'); } };
  const user = await Agent.prototype.handoffRetry.call(told, messagesOf(REPLY), 'THERE IS NO CAPTCHA', { limited: false });
  check('run: the user said "THERE IS NO CAPTCHA": no probe, and the reply goes back with their words', !probed && user?.kind === 'contradicts' && user.said === 'THERE IS NO CAPTCHA' && /I said: "THERE IS NO CAPTCHA"/.test(handoff.followupFor(user.kind, user)), JSON.stringify({ probed, user }));

  // afterAct notes a real CAPTCHA on the run, and no longer tells the AI to stop before the other steps.
  const scope = {};
  const said = await Agent.prototype.inScope(scope, () => Agent.prototype.afterAct.call({ openedTabs: async () => '' }, fakeWc('reCAPTCHA'), 'https://careers.example.org/create-profile'));
  check('run: a reported CAPTCHA is noted on the run as evidence', scope.captchaSeen === true && /CAPTCHA \(reCAPTCHA\)/.test(said), JSON.stringify({ scope, said }));
  check('run: the note says to do the other steps (sign_in) first, not to stop', /other steps first/.test(said) && /sign_in/.test(said) && !/stop and tell the user/.test(said), said);
  const quiet = {};
  const saidNone = await Agent.prototype.inScope(quiet, () => Agent.prototype.afterAct.call({ openedTabs: async () => '' }, fakeWc(''), 'https://careers.example.org/create-profile'));
  check('run: no CAPTCHA, no note and no evidence', saidNone === '' && !quiet.captchaSeen, JSON.stringify({ quiet, saidNone }));

  // A sign-in page's "Create Profile" link is a way to make the account (sign_in follows it).
  check('"Create Profile" opens a sign-up, "Edit profile" doesn\'t', ['Create Profile', 'Create a profile', 'Create your candidate profile'].every(passwordPage.isSignUpText) && !passwordPage.isSignUpText('Edit profile'));

  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
