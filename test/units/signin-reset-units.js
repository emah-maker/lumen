// [AI sign-in] The site's own "Forgot your password?", done by Lumen, in Node (stand-in page and cipher; no Electron). The case: a site that
// already has an account for the email turned the saved password down (signInFor 'account-exists' or 'rejected', as on NASCAR's Workday).
// main.js aiSignIn then: resetFor stage 'request' (Sign In, Forgot your password?, the email, its button), the reset email opened from the
// user's mailbox (features/email-codes.js; reset links count), resetFor stage 'set' (the saved password into the reset page), and the
// sign-in again. Before, the AI was told to do the clicking and the user to look for an email.
require('../helpers/_tmp-cleanup');
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('../../src/features/passwords');
const PG = require('../../src/features/password-page');
const EC = require('../../src/features/email-codes');
const agent = require('../../src/ai/agent');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };

// ---- the page's words and scripts
{
  check('"Forgot your password?" and its usual wordings are a reset link; "Sign in" and "Forgot username" are not', ['Forgot your password?', 'Forgot Password', 'Reset password', 'Forgotten your password?', 'Trouble signing in?'].every((t) => PG.FORGOT_TEXT?.test(t)) && !PG.FORGOT_TEXT?.test('Sign in') && !PG.FORGOT_TEXT?.test('Create Account'));
  check('the page scan says when a reset link shows', /forgotLink: true/.test(PG.accountScan()));
  for (const [name, code] of [['openForgot', PG.openForgot?.()], ['requestReset', PG.requestReset?.('me@example.com')], ['newPassword', PG.newPassword?.('x')]]) {
    let ok = typeof code === 'string';
    try { if (ok) new Function(code); } catch { ok = false; }
    check(`page script ${name} parses`, ok);
  }
  check('a reset link in the site\'s email counts', Boolean(EC.linkIn('<a href="https://nascar.wd1.myworkdayjobs.com/passwordreset?t=abc">Reset your password</a>', '', EC.senderTerms('nascar.wd1.myworkdayjobs.com'))), '');
}

// ---- what the AI reads
{
  const ok = agent.signInSaid({ ok: true, did: 'signed-in', site: 'nascar.wd1.myworkdayjobs.com', from: 'lumen', reset: { ok: true, from: 'NASCAR <noreply@myworkday.com>' } });
  check('reset done: the AI hears Lumen reset the password through the site\'s email and signed in', /Lumen reset the password on nascar\.wd1\.myworkdayjobs\.com with its “Forgot your password\?” and the email it sent/.test(ok) && /signed in/.test(ok), ok);
  const noMail = agent.signInSaid({ ok: false, reason: 'account-exists', site: 'nascar.wd1.myworkdayjobs.com', reset: { ok: false, step: 'mail', email: { ok: false, reason: 'no-mail' } } });
  check('reset asked, no email: says the site may not have sent one and to call sign_in again; never "look for it" for the user', /asked for the reset email/.test(noMail) && /may not have sent one/.test(noMail) && /Never tell the user to look for it/.test(noMail) && !/ask the user to sign in|check (?:their|your) inbox/i.test(noMail), noMail);
  const noLink = agent.signInSaid({ ok: false, reason: 'account-exists', site: 'x.example.com', email: 'me@example.com', reset: { ok: false, step: 'request', why: 'no-reset' } });
  check('no reset link Lumen could use: the AI clicks the page\'s own, then sign_in', /Lumen found no “Forgot your password\?” it could use/.test(noLink) && /call sign_in on this tab/.test(noLink), noLink);
  const setPage = agent.signInSaid({ ok: true, did: 'password-reset', site: 'x.example.com' });
  check('the reset page set by sign_in: read the page, sign_in again at the sign-in page', /set the saved password on x\.example\.com’s reset page/.test(setPage), setPage);
}

(async () => {
  const MARK = Buffer.from('TEST1');
  const cipher = {
    available: () => true, backend: () => 'test',
    encrypt: (text) => Buffer.concat([MARK, Buffer.from(Buffer.from(text, 'utf8').map((b) => b ^ 0x5a))]),
    decrypt: (buf) => Buffer.from(buf.subarray(MARK.length).map((b) => b ^ 0x5a)).toString('utf8'),
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-signin-reset-'));
  const page = (url, scans) => {
    const calls = [];
    return {
      url, calls, isDestroyed: () => false, isLoading: () => false, getURL() { return this.url; }, on() {}, once() {},
      executeJavaScriptInIsolatedWorld: async (world, [{ code }]) => {
        if (world !== PG.PASSWORD_WORLD) return null;
        if (code.includes('signUpLink: Boolean(signUpLink())')) { calls.push('scan'); return scans.shift() || { kind: 'none' }; }
        if (code.includes('const el = forgotLink();')) { calls.push('openForgot'); return true; }
        if (code.includes('/^(reset|send|submit|continue|next)')) { calls.push({ op: 'requestReset', code }); return 'submitted'; }
        if (code.includes('state.generated = password') && !code.includes('who.email')) { calls.push({ op: 'newPassword', code }); return 'submitted'; }
        if (code.includes('state.generated = password')) { calls.push({ op: 'signUp', code }); return /passwordreset/.test(url) ? 'none' : 'submitted'; } // (a reset page has no email box)
        if (code.includes("got.kind === 'username'")) { calls.push({ op: 'signIn', code }); return 'submitted'; }
        if (code.includes('const el = signInLink();')) { calls.push('openSignIn'); return true; }
        if (code.includes('const el = signUpLink();')) { calls.push('openSignUp'); return true; }
        return null;
      },
    };
  };
  const make = (name) => {
    const box = { wc: null };
    const tab = { id: 1, view: { get webContents() { return box.wc; } } };
    const pw = P.createPasswords({
      file: path.join(dir, `${name}.bin`), cipher, readSettings: () => ({ savePasswords: true }), writeSettings: () => {}, t: (k) => k, sendTabs: () => {},
      tabOf: (x) => (x === box.wc ? tab : null), facts: () => ({}), allTabs: () => [tab], outsideDriver: () => false, settleMs: 0, notify: () => {}, passwordManager: () => null,
    });
    return { pw, open: (url, scans) => (box.wc = page(url, scans)) };
  };
  const SITE = 'nascar.wd1.myworkdayjobs.com';
  const URL_ = `https://${SITE}/en-US/NASCAR/login`;
  const opsOf = (wc) => wc.calls.map((c) => (typeof c === 'string' ? c : c.op)).filter((c) => c !== 'scan');
  const passwordIn = (wc, op) => { const c = wc.calls.find((x) => x.op === op); const m = c && c.code.match(/const password = ("(?:[^"\\]|\\.)*");/); return m ? JSON.parse(m[1]) : ''; };
  const emailIn = (wc) => { const c = wc.calls.find((x) => x.op === 'requestReset'); return c ? (c.code.match(/put\(user\.el, ("[^"]*")\)/) || [])[1] : ''; };

  if (typeof P.createPasswords({ file: path.join(dir, 'probe.bin'), cipher, readSettings: () => ({}), writeSettings: () => {}, t: (k) => k, sendTabs: () => {}, tabOf: () => null, facts: () => ({}), allTabs: () => [] }).resetFor !== 'function') {
    check('passwords has resetFor (the site\'s own Forgot your password?)', false, 'missing');
  } else {
    // stage 'request' from the Create Account page the account-exists answer leaves: Sign In, Forgot your password?, the email, its button.
    {
      const { pw, open } = make('request');
      const wc = open(URL_, [{ kind: 'signup' }, { kind: 'signin', forgotLink: true }, { kind: 'username' }]);
      const r = await pw.resetFor(wc, { email: 'me@example.com', stage: 'request' });
      check('request: from Create Account, Sign In, then Forgot your password?, then the email and its button', r.ok && r.did === 'reset-sent' && JSON.stringify(opsOf(wc)) === '["openSignIn","openForgot","requestReset"]' && emailIn(wc) === '"me@example.com"', JSON.stringify({ r, ops: opsOf(wc) }));
      const none = await pw.resetFor(open(URL_, [{ kind: 'signin' }]), { email: 'me@example.com', stage: 'request' });
      check('request: a sign-in page with no reset link says so (no-reset)', none.ok === false && none.reason === 'no-reset', JSON.stringify(none));
      const noEmail = await pw.resetFor(open(URL_, [{ kind: 'signin', forgotLink: true }]), { stage: 'request' });
      check('request: never without the email it is for', noEmail.ok === false && noEmail.reason === 'no-email', JSON.stringify(noEmail));
    }
    // stage 'set' on the page the reset email opened: the saved password (the one the site turned down) into both boxes.
    {
      const { pw, open } = make('set');
      pw.vault.upsert({ site: SITE, username: 'me@example.com', password: 'Saved-pw-1!' });
      const wc = open(`https://${SITE}/passwordreset?t=abc`, [{ kind: 'signup', minLength: 8, maxLength: 64, pattern: '' }, { kind: 'none' }]);
      const r = await pw.resetFor(wc, { email: 'me@example.com', stage: 'set' });
      check('set: the saved password goes into the reset page, nothing new saved', r.ok && r.did === 'password-reset' && passwordIn(wc, 'newPassword') === 'Saved-pw-1!' && pw.vault.forSite(SITE).length === 1, JSON.stringify({ r, ops: opsOf(wc) }));
      check('set: no password in the answer', !JSON.stringify(r).includes('Saved-pw-1!'));
      const refused = await pw.resetFor(open(`https://${SITE}/passwordreset?t=abc`, [{ kind: 'signup' }, { kind: 'signup', invalid: true, error: 'You cannot reuse a recent password.' }]), { email: 'me@example.com', stage: 'set' });
      check('set: a reset page that says no is said (reset-refused, its words)', refused.ok === false && refused.reason === 'reset-refused' && /reuse/.test(refused.pageSaid || ''), JSON.stringify(refused));
    }
    // The whole thing on one site: turned down (account-exists), then reset, then the sign-in with the same saved login goes through.
    {
      const { pw, open } = make('whole');
      pw.vault.upsert({ site: SITE, username: 'me@example.com', password: 'Saved-pw-2!' });
      const who = { email: 'me@example.com', firstName: 'Sam', lastName: 'Lee', makeAccounts: true, withoutManager: true };
      const wrong = { kind: 'signin', signUpLink: true, invalid: true, error: 'Wrong email address or password.' };
      const first = await pw.signInFor(open(URL_, [{ kind: 'signin', signUpLink: true }, wrong, { kind: 'signin', signUpLink: true }, { kind: 'signup' }, { kind: 'signup', exists: true, error: 'An account with this email address already exists.' }]), who);
      await pw.resetFor(open(`https://${SITE}/passwordreset?t=abc`, [{ kind: 'signup' }, { kind: 'none' }]), { email: 'me@example.com', stage: 'set' });
      const wc = open(URL_, [{ kind: 'signin', signUpLink: true }, { kind: 'none' }]);
      const after = await pw.signInFor(wc, who);
      check('after the reset the saved login is tried again (no longer remembered as turned down) and signs in', first.reason === 'account-exists' && after.ok && after.did === 'signed-in' && JSON.stringify(opsOf(wc)) === '["signIn"]', JSON.stringify({ first: first.reason, after, ops: opsOf(wc) }));
    }
    // A later sign_in on the reset page itself (the AI's own Forgot-your-password clicks, then sign_in): the saved password goes there too.
    {
      const { pw, open } = make('reuse');
      pw.vault.upsert({ site: SITE, username: 'me@example.com', password: 'Saved-pw-3!' });
      const wc = open(`https://${SITE}/passwordreset?t=abc`, [{ kind: 'signup', minLength: 8, maxLength: 64, pattern: '' }, { kind: 'none' }]);
      const r = await pw.signInFor(wc, { email: 'me@example.com', makeAccounts: true, withoutManager: true });
      check('sign_in on a reset page (no email box): the saved password is set there (password-reset), never "no button"', r.ok && r.did === 'password-reset' && passwordIn(wc, 'newPassword') === 'Saved-pw-3!', JSON.stringify({ r, ops: opsOf(wc) }));
    }
  }

  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
