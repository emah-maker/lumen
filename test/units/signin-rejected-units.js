// [AI sign-in] A saved login the site turns down, in Node (stand-in page, cipher and manager; no Electron).
// NASCAR's Workday on 0.5.146: a password was saved for an account that was never made (a sign-up's password is saved before its form goes,
// and that form never went). Every sign_in filled it, Workday said no, and sign_in still answered "signed in". The background run ended at
// "Sign in on the page, then continue" (its card showed the password box red); the chat at "Lumen's saved-password attempt left the page
// there, and I couldn't verify an activation email. The application is blocked at sign-in." The user got no email: none was ever sent.
// Now a turned-down login is never "signed in": the page's Create account is next (with that password, so what is saved is what the site
// has), an email that already has an account or one not yet activated is said with its way on, and "check your inbox" is never said.
require('../helpers/_tmp-cleanup');
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('../../src/features/passwords');
const PG = require('../../src/features/password-page');
const agent = require('../../src/ai/agent');
const handoff = require('../../src/ai/handoff');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };

const ASK_USER = /ask the user to sign in|sign in on the page themselves|check (?:their|your) inbox/i;
const REPLY = "NASCAR's Candidate Home redirects to Workday sign-in. Lumen's saved-password attempt left the page there, and I couldn't verify an activation email. The application is blocked at sign-in. Nothing was submitted.";

// ---- the page's own words after a form went
{
  check('"already exists" wording is an existing account', Boolean(PG.EXISTS_TEXT) && ['An account with this email address already exists.', 'This email is already registered', 'You already have an account. Sign in instead.', 'That email has already been used'].every((t) => PG.EXISTS_TEXT.test(t)) && !PG.EXISTS_TEXT.test('Wrong email address or password.'));
  check('"verify your account" wording is an account not yet activated', Boolean(PG.UNVERIFIED_TEXT) && ['Please verify your account before signing in.', 'Your email has not been verified.', 'Your account is not yet activated'].every((t) => PG.UNVERIFIED_TEXT.test(t)) && !PG.UNVERIFIED_TEXT.test('Wrong email address or password.') && !PG.UNVERIFIED_TEXT.test('Verify New Password'));
  check('the page scan reports a field marked invalid and the shortest alert text, never a field\'s value', /aria-invalid/.test(PG.accountScan()) && /role=\\?"alert\\?"/.test(PG.accountScan()) && /\.map\(textOf\)/.test(PG.accountScan()) && !/\.value\b/.test(PG.accountScan().split('const invalid')[1] || '.value'));
}

// ---- "no email arrived" never sends the user to their inbox: Lumen just read it, and the site may never have sent one
{
  const said = agent.signInSaid({ did: 'email-step', site: 'nascar.wd1.myworkdayjobs.com', email: { ok: false, reason: 'no-mail', want: 'link' } });
  check('no email from the site: says it may never have been sent, and to call sign_in again; never "check your inbox"', /may never have sent one/.test(said) && /call sign_in again/.test(said) && /Never tell the user to look for a code or email/.test(said) && !ASK_USER.test(said), said);
}

// ---- reply 3 is a hand-back with a follow-up when sign_in was on offer and nothing blocked it
{
  const v = handoff.classify(REPLY, 'apply to these jobs', { signIn: false, signInTool: true });
  check('"blocked at sign-in" after a sign_in that had a way on: a hand-back with a follow-up', v.handoff === true && Boolean(handoff.followupFor(v.kind)), JSON.stringify(v));
}

(async () => {
  const MARK = Buffer.from('TEST1');
  const cipher = {
    available: () => true, backend: () => 'test',
    encrypt: (text) => Buffer.concat([MARK, Buffer.from(Buffer.from(text, 'utf8').map((b) => b ^ 0x5a))]),
    decrypt: (buf) => Buffer.from(buf.subarray(MARK.length).map((b) => b ^ 0x5a)).toString('utf8'),
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-signin-rejected-'));
  // A stand-in tab: each page scan takes the next answer (then 'none': the page moved on); sign-in and sign-up scripts are recorded.
  const page = (url, scans) => {
    const calls = [];
    return {
      url, calls, isDestroyed: () => false, isLoading: () => false, getURL() { return this.url; }, on() {}, once() {},
      executeJavaScriptInIsolatedWorld: async (world, [{ code }]) => {
        if (world !== PG.PASSWORD_WORLD) return null;
        if (code.includes('signUpLink: Boolean(signUpLink())')) { calls.push('scan'); return scans.shift() || { kind: 'none' }; }
        if (code.includes('state.generated = password')) { calls.push({ op: 'signUp', code }); return 'submitted'; }
        if (code.includes("got.kind === 'username'")) { calls.push({ op: 'signIn', code }); return 'submitted'; }
        if (code.includes('const el = signUpLink();')) { calls.push('openSignUp'); return true; }
        return null;
      },
    };
  };
  const onePassword = (items = []) => ({
    saved: [], connected: () => true, name: () => '1Password',
    forSite: async (site) => items.filter((i) => i.site === site).map((i) => ({ id: i.id, username: i.username })),
    get: async (id) => { const i = items.find((x) => x.id === id); return { username: i.username, password: i.password }; },
    save: async function (login) { this.saved.push(login); return { id: 'new' }; },
  });
  const make = (name, { savePasswords = true, manager = null } = {}) => {
    const box = { wc: null };
    const tab = { id: 1, view: { get webContents() { return box.wc; } } };
    const pw = P.createPasswords({
      file: path.join(dir, `${name}.bin`), cipher, readSettings: () => ({ savePasswords }), writeSettings: () => {}, t: (k) => k, sendTabs: () => {},
      tabOf: (x) => (x === box.wc ? tab : null), facts: () => ({}), allTabs: () => [tab], outsideDriver: () => false, settleMs: 0, notify: () => {}, passwordManager: () => manager,
    });
    return { pw, open: (url, scans) => (box.wc = page(url, scans)) };
  };
  const SITE = 'nascar.wd1.myworkdayjobs.com';
  const URL_ = `https://${SITE}/en-US/NASCAR/login`;
  const chat = (extra = {}) => ({ email: 'me@example.com', firstName: 'Sam', lastName: 'Lee', makeAccounts: true, withoutManager: true, ...extra }); // main.js aiSignIn
  const automation = { email: 'me@example.com', firstName: 'Sam', lastName: 'Lee' }; // automations-runtime.js (a job run in the background)
  const signInPage = (extra = {}) => ({ kind: 'signin', minLength: 0, maxLength: 0, pattern: '', signUpLink: true, ...extra });
  const wrong = signInPage({ invalid: true, error: 'Wrong email address or password.' });
  const signUpPage = () => ({ kind: 'signup', minLength: 8, maxLength: 64, pattern: '', signUpLink: false });
  const sent = (wc, op) => { const c = wc.calls.find((x) => x.op === op); const m = c && c.code.match(/const password = ("(?:[^"\\]|\\.)*");/); return m ? JSON.parse(m[1]) : ''; };
  const opsOf = (wc) => wc.calls.map((c) => (typeof c === 'string' ? c : c.op)).filter((c) => c !== 'scan');

  // (c) The user's case: a password saved for NASCAR (never its account), Workday says no; no account there. The account is made with it.
  {
    const { pw, open } = make('phantom');
    pw.vault.upsert({ site: SITE, username: 'me@example.com', password: 'Phantom-pw-1!' });
    const wc = open(URL_, [signInPage(), wrong, signInPage(), signUpPage()]);
    const r = await pw.signInFor(wc, chat());
    check('chat: a saved login the site turns down is never "signed in"', !(r.ok && r.did === 'signed-in'), JSON.stringify(r));
    check('chat: …the page\'s Create Account is pressed and the account made, with the saved password (what is saved is what the site has)', r.ok && r.did === 'account-made' && r.reused === true && JSON.stringify(opsOf(wc)) === JSON.stringify(['signIn', 'openSignUp', 'signUp']) && sent(wc, 'signUp') === 'Phantom-pw-1!', JSON.stringify({ r, ops: opsOf(wc) }));
    const said = agent.signInSaid(r);
    check('chat: the AI hears the sign-up form went with the saved password, never to ask the user', /filled the sign-up form on .* with the password already saved for this email/.test(said) && !ASK_USER.test(said), said);
  }
  // The background job run (an automation, Save passwords on): the same, never "Waiting on you: sign in on the page".
  {
    const { pw, open } = make('phantom-run');
    pw.vault.upsert({ site: SITE, username: 'me@example.com', password: 'Phantom-pw-2!' });
    const wc = open(URL_, [signInPage(), wrong, signInPage(), signUpPage()]);
    const r = await pw.signInFor(wc, automation);
    check('job run: a turned-down login goes on to Create Account and makes the account', r.ok && r.did === 'account-made' && JSON.stringify(opsOf(wc)) === JSON.stringify(['signIn', 'openSignUp', 'signUp']) && sent(wc, 'signUp') === 'Phantom-pw-2!', JSON.stringify({ r, ops: opsOf(wc) }));
  }
  // The same with the login in 1Password.
  {
    const op = onePassword([{ id: 'n1', site: SITE, username: 'me@example.com', password: 'Op-phantom-3!' }]);
    const { pw, open } = make('phantom-op', { manager: op });
    const wc = open(URL_, [signInPage(), wrong, signInPage(), signUpPage()]);
    const r = await pw.signInFor(wc, chat());
    check('1Password login turned down: the account is made with it, kept in 1Password', r.ok && r.did === 'account-made' && r.savedIn === 'manager' && sent(wc, 'signUp') === 'Op-phantom-3!', JSON.stringify(r));
  }
  // The user's run, as its step list showed it: sign_in five times on NASCAR (5.0 s, 1.6 s, 1.7 s, 1.2 s, ...), Gmail searched for an email
  // never sent. Now the first call makes the account; the other four sign in with it; one sign-in attempt with the wrong password in all.
  {
    const { pw, open } = make('five-calls');
    pw.vault.upsert({ site: SITE, username: 'me@example.com', password: 'Phantom-pw-8!' });
    const runs = [];
    const first = open(URL_, [signInPage(), wrong, signInPage(), signUpPage()]);
    runs.push({ r: await pw.signInFor(first, chat()), ops: opsOf(first) });
    for (let i = 0; i < 4; i++) { const wc = open(URL_, [signInPage(), { kind: 'none' }]); runs.push({ r: await pw.signInFor(wc, chat()), ops: opsOf(wc) }); }
    check('five sign_in calls: the first makes the account, the next four sign in; never a loop on the wrong password', runs[0].r.did === 'account-made' && runs.slice(1).every((x) => x.r.ok && x.r.did === 'signed-in' && JSON.stringify(x.ops) === '["signIn"]'), JSON.stringify(runs.map((x) => ({ did: x.r.did || x.r.reason, ops: x.ops }))));
  }
  // An account already there (another password): a second call never tries the turned-down password again (a site may lock the account).
  {
    const { pw, open } = make('exists-twice');
    pw.vault.upsert({ site: SITE, username: 'me@example.com', password: 'Old-pw-9!' });
    const exists = () => ({ kind: 'signup', error: 'An account with this email address already exists.', exists: true });
    const one = open(URL_, [signInPage(), wrong, signInPage(), signUpPage(), exists()]);
    const r1 = await pw.signInFor(one, chat());
    const two = open(URL_, [signInPage(), signUpPage(), exists()]);
    const r2 = await pw.signInFor(two, chat());
    check('account already there, sign_in twice: the turned-down password is tried once in all, both calls say account-exists', r1.reason === 'account-exists' && r2.reason === 'account-exists' && [...opsOf(one), ...opsOf(two)].filter((o) => o === 'signIn').length === 1 && JSON.stringify(opsOf(two)) === '["openSignUp","signUp"]', JSON.stringify({ r1: r1.reason, r2: r2.reason, one: opsOf(one), two: opsOf(two) }));
  }
  // A login that works is still "signed in", and only one page scan more.
  {
    const { pw, open } = make('fine');
    pw.vault.upsert({ site: SITE, username: 'me@example.com', password: 'Right-pw-4!' });
    const wc = open(URL_, [signInPage(), { kind: 'none' }]);
    const r = await pw.signInFor(wc, chat());
    check('a login the site takes: signed in, nothing else pressed', r.ok && r.did === 'signed-in' && JSON.stringify(opsOf(wc)) === JSON.stringify(['signIn']), JSON.stringify({ r, ops: opsOf(wc) }));
  }
  // (b) The email already has an account (so the saved password is the wrong one): said, with the reset way on; not a stop.
  {
    const { pw, open } = make('exists');
    pw.vault.upsert({ site: SITE, username: 'me@example.com', password: 'Old-pw-5!' });
    const wc = open(URL_, [signInPage(), wrong, signInPage(), signUpPage(), { kind: 'signup', error: 'An account with this email address already exists.', exists: true }]);
    const r = await pw.signInFor(wc, chat());
    const said = agent.signInSaid(r);
    check('account already exists: never "account made"; reason account-exists with the page\'s words', r.ok === false && r.reason === 'account-exists' && /already exists/.test(r.pageSaid || ''), JSON.stringify(r));
    check('…the AI is told to use Forgot your password and call sign_in (Lumen opens the reset mail), or the one-line mailbox fix; never to ask the user to sign in', /Forgot your password\?/.test(said) && /call sign_in on this tab/.test(said) && /Settings → Apps and connections/.test(said) && !ASK_USER.test(said), said);
  }
  // (a) An account made but not activated: no second account; the activation mail is the way on.
  {
    const { pw, open } = make('unverified');
    pw.vault.upsert({ site: SITE, username: 'me@example.com', password: 'New-pw-6!' });
    const notYet = () => signInPage({ error: 'Please verify your account before signing in.', unverified: true });
    const wc = open(URL_, [signInPage(), notYet(), notYet()]);
    const r = await pw.signInFor(wc, chat());
    const said = agent.signInSaid(r);
    check('not activated: reason unverified, and no Create Account pressed', r.ok === false && r.reason === 'unverified' && !opsOf(wc).includes('openSignUp'), JSON.stringify({ r, ops: opsOf(wc) }));
    check('…the AI presses Resend and calls sign_in (Lumen opens the activation mail), or tells the user the one mailbox fix', /isn’t activated yet/.test(said) && /Resend/.test(said) && /activation email/.test(said) && /Settings → Apps and connections/.test(said) && !ASK_USER.test(said), said);
  }
  // A turned-down login on a page with no Create Account: said with the reset way on.
  {
    const { pw, open } = make('no-signup');
    pw.vault.upsert({ site: SITE, username: 'me@example.com', password: 'Old-pw-7!' });
    const wc = open(URL_, [signInPage({ signUpLink: false }), signInPage({ signUpLink: false, invalid: true, error: 'Wrong email address or password.' }), signInPage({ signUpLink: false })]);
    const r = await pw.signInFor(wc, chat());
    check('no Create Account on the page: reason rejected, with Forgot your password as the way on', r.ok === false && r.reason === 'rejected' && /Forgot your password\?/.test(agent.signInSaid(r)), JSON.stringify(r));
  }
  // A Create Account form the site sends back with its own complaint: never "account made".
  {
    const { pw, open } = make('refused');
    const wc = open(URL_, [signUpPage(), { kind: 'signup', invalid: true, error: 'Password must contain a special character.' }]);
    const r = await pw.signInFor(wc, chat());
    check('a sign-up the site refuses: reason signup-refused with its words, never "account made"', r.ok === false && r.reason === 'signup-refused' && /special character/.test(agent.signInSaid(r)), JSON.stringify(r));
  }
  // None of these stops the chat: the AI has a way on.
  {
    const store = { signInBlocked: false };
    const fake = { browser: { signIn: async () => ({ ok: false, reason: 'account-exists', site: SITE }), signInOn: () => true }, signInOffered: () => true };
    void fake; void store;
    const src = fs.readFileSync(path.join(__dirname, '../../src/ai/agent.js'), 'utf8');
    check('rejected / account-exists / unverified / signup-refused never mark the sign-in as blocked', /!\['no-email', 'form-invalid', 'rejected', 'account-exists', 'unverified', 'signup-refused'\]\.includes\(r\?\.reason\)\) scope\.signInBlocked = true/.test(src));
    const A = require('../../src/features/automations');
    const en = require('../../src/locales/en.json');
    check('each new reason has its words for job runs', ['rejected', 'account-exists', 'unverified', 'signup-refused'].every((k) => A.SIGN_IN_REASONS.includes(k) && typeof en[`automations.signIn.reason.${k}`] === 'string'));
  }

  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
