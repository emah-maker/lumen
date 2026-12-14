// [AI sign-in] The sign-in dead ends users hit, in Node (stand-in page and cipher; no Electron, no network). Both directions:
// - Lumen goes on without asking where it can: a chooser page whose "Sign in with Login" (Workday, P&G) or "Continue with email" button
//   shows the form is clicked by sign_in itself; an email-then-password sign-in takes both steps; a Create Account page in another tab is
//   reached with tab_id; the AI is never told to "ask the user to sign in" while a saved login exists, and its stop rule leaves saved
//   logins and emailed codes to sign_in.
// - It still stops where only the user can go on: no saved login and no way to make one, an SMS / authenticator / passkey code, a button
//   for another account (Google, LinkedIn, SSO), a login saved for a different account than the one asked for.
// Replies seen live: "1Password found the saved P&G login … Click Sign in with Login … to reopen the saved application" (P&G),
// "Lumen requires you to complete the Workday sign-in yourself, even with a saved 1Password login", "Lumen requires you to enter one-time
// sign-in codes yourself, even when I have access to your email" (ADP), and "I opened both Create Account forms and filled in your email.
// Both accounts still need a password entered on the site before they can be created." (NASCAR, Boston Dynamics).
require('../helpers/_tmp-cleanup');
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('../../src/features/passwords');
const PG = require('../../src/features/password-page');
const agent = require('../../src/ai/agent');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
const ASK_USER = /ask the user to sign in|sign in on the page themselves|requires you to/i;

// ---- the stop rule: cards and SMS / authenticator / passkey codes go to the user; saved logins and emailed codes are sign_in's.
{
  const models = ['anthropic:claude-sonnet-5-5', 'claudecode:default', 'codex:default', 'grokbuild:default'];
  const texts = models.map((model) => agent.cliSystemPrompt({ model, adhdMode: true }, model.split(':')[0]));
  check('stop rule: no longer says a one-time code or a sign-in is only the user\'s (the ADP reply)', texts.every((t) => !/one-time code only the user can enter|a sign-in, password/.test(t)), texts[0].slice(0, 200));
  check('stop rule: saved logins and email codes are sign_in\'s; a card and SMS / authenticator / passkey codes still stop for the user', texts.every((t) => /Stop and ask only for:[^\n]*a card or SMS\/authenticator\/passkey code \(sign_in: saved logins, email codes\)/.test(t)));
}

// ---- the tool: tab_id reaches the tab with the form (two Create Account tabs), and passes the input check.
{
  const def = agent.SIGN_IN_TOOL_DEF;
  check('tool: takes tab_id, and the input check lets it through', def.input_schema.properties.tab_id?.type === 'integer' && agent.validateInput('sign_in', { tab_id: 7, email: 'me@example.com' }) === null, agent.validateInput('sign_in', { tab_id: 7 }));
  check('tool: says to use it, never to ask the user, and that it clicks a Sign in button and enters emailed codes', /never ask the user/.test(def.description) && /Sign in button/.test(def.description) && /emailed code/.test(def.description), def.description);
  const tabs = { 7: { webContents: 'nascar-wc' }, 8: { webContents: 'bd-wc' } };
  const self = { browser: { tabById: (id) => tabs[id] || null, noTabReason: () => '' }, taskTab: () => ({ webContents: 'front-wc' }) };
  check('tool: tab_id picks that tab\'s page, not the one the run is on', agent.Agent.prototype.debugTarget.call(self, { tab_id: 8 }) === 'bd-wc' && agent.Agent.prototype.debugTarget.call(self, {}) === 'front-wc');
}

// ---- why sign_in can't run: what the AI can do instead, never a bare "ask the user to sign in".
{
  const refused = (self, scope) => agent.Agent.prototype.signInRefused.call(self, scope);
  const off = refused({ browser: {} }, { chat: [] });
  const bg = refused({ browser: { background: true } }, { chat: [] });
  const out = refused({ browser: {} }, { chat: [], gate: { external: true } });
  check('refused: Save passwords off (and no manager) says where to turn it on', /Save passwords is off and no password manager is connected \(Settings → Privacy and security → Saved passwords\)/.test(off) && !ASK_USER.test(off), off);
  check('refused: a background run is told the run signs in itself and to go on', /the run itself signs in or makes the account/.test(bg) && /Go on with the page/.test(bg) && !ASK_USER.test(bg), bg);
  check('refused: an outside program is told Lumen never hands it a login, and to fill the other fields', /never hands a login to an outside program/.test(out) && /Fill the other fields/.test(out), out);
}

// ---- what the AI reads after sign_in.
{
  const site = 'pg.wd5.myworkdayjobs.com';
  const none = agent.signInSaid({ ok: false, reason: 'none', site, hasLogin: true, manager: '1Password', said: 'Lumen couldn’t find a sign-in or sign-up form it knows how to fill.' });
  check('said: a saved login and no form found (the P&G reply): click the page\'s own Sign in, call sign_in again, never ask the user', /saved login for pg\.wd5\.myworkdayjobs\.com/.test(none) && /click the page’s own Sign in/.test(none) && /call sign_in again/.test(none) && /not one for Google, LinkedIn or another account/.test(none) && !/ask the user to sign in on|sign in on the page themselves/i.test(none), none);
  const noneNoLogin = agent.signInSaid({ ok: false, reason: 'none', site: 'careers.example.org' });
  check('said: no form in this tab: pass the form\'s tab_id (two Create Account tabs) or press its button, then call again', /pass its tab_id/.test(noneNoLogin) && /call sign_in again/.test(noneNoLogin) && !/sign in on the page themselves/.test(noneNoLogin), noneNoLogin);
  const steps = agent.signInSaid({ ok: false, reason: 'steps', site });
  check('said: more steps than one call takes: read the page and call again', /call sign_in again/.test(steps) && !/sign in on the page themselves/.test(steps), steps);
  const which = agent.signInSaid({ ok: false, reason: 'which-login', site });
  check('said: several logins: call again with the email this task is for, never another account\'s', /Call sign_in again with email/.test(which) && /Never use another account’s login/.test(which), which);
  const noLogin = agent.signInSaid({ ok: false, reason: 'no-login', site: 'careers.example.org' });
  check('said (still stops): no saved login and no Create account form: the user signs in', /no saved login/.test(noLogin) && /Ask the user to sign in/.test(noLogin), noLogin);
  const made = ['nascar.wd1.myworkdayjobs.com', 'bostondynamics.wd1.myworkdayjobs.com'].map((s) => agent.signInSaid({ ok: true, did: 'account-made', site: s, savedIn: 'manager', manager: '1Password' }));
  check('said: each Create Account tab gets its account and a saved password (not "still need a password entered")', made.every((m, i) => m.startsWith(`Lumen made an account on ${['nascar', 'bostondynamics'][i]}.wd1.myworkdayjobs.com and saved its password in 1Password.`) && !/password entered|ask the user/i.test(m)), made.join(' | '));
}

// ---- the chooser buttons, by their words: the site's own sign-in only.
{
  const yes = ['Sign in with Login', 'Sign In with email', 'Sign in', 'Log In', 'Continue with email', 'Use password instead', 'Already have an account? Sign in', 'Sign in using your email address', 'Existing users, sign in'];
  const no = ['Sign in with Google', 'Continue with LinkedIn', 'Sign in with Apple', 'Sign in with a passkey', 'Sign in with SSO', 'Email me a sign-in code', 'Create Account', 'Sign in with Microsoft', 'Apply with Indeed', 'Text me a code', 'Sign in to view your saved jobs and get personalized recommendations today'];
  check('chooser words: the site\'s own sign-in buttons are pressed', yes.every((t) => PG.isSignInText(t)), yes.filter((t) => !PG.isSignInText(t)).join(' | '));
  check('chooser words: never another account\'s (Google, LinkedIn, Apple, SSO, Microsoft, Indeed), a passkey or a code by text', no.every((t) => !PG.isSignInText(t)), no.filter((t) => PG.isSignInText(t)).join(' | '));
}

(async () => {
  const MARK = Buffer.from('TEST1');
  const cipher = {
    available: () => true, backend: () => 'test',
    encrypt: (text) => Buffer.concat([MARK, Buffer.from(Buffer.from(text, 'utf8').map((b) => b ^ 0x5a))]),
    decrypt: (buf) => Buffer.from(buf.subarray(MARK.length).map((b) => b ^ 0x5a)).toString('utf8'),
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-sign-in-dead-ends-'));
  // A page that answers the scripts by what they are: each scan comes from a queue; each action is recorded (a sign-in with what it carried).
  const page = (url, scans) => {
    const calls = [];
    return {
      url, calls, isDestroyed: () => false, isLoading: () => false, getURL() { return this.url; }, on() {}, once() {},
      executeJavaScriptInIsolatedWorld: async (world, [{ code }]) => {
        if (world !== PG.PASSWORD_WORLD) return null;
        if (code.includes('signUpLink: Boolean(signUpLink())')) { calls.push('scan'); return scans.shift() || { kind: 'none' }; }
        if (code.includes('state.generated = password')) { calls.push({ op: 'signUp', code }); return 'submitted'; }
        if (code.includes("got.kind === 'username'")) { calls.push({ op: 'signIn', code }); return 'submitted'; }
        if (code.includes('const el = signInLink();')) { calls.push('openSignIn'); return true; }
        if (code.includes('const el = signUpLink();')) { calls.push('openSignUp'); return true; }
        return null;
      },
    };
  };
  const make = (name) => {
    const box = { wc: null };
    const tabs = new Map();
    const pw = P.createPasswords({
      file: path.join(dir, `${name}.bin`), cipher, readSettings: () => ({ savePasswords: true }), writeSettings: () => {}, t: (k) => k, sendTabs: () => {},
      tabOf: (x) => { if (!tabs.has(x)) tabs.set(x, { id: tabs.size + 1, view: { webContents: x } }); return tabs.get(x); }, facts: () => ({}), allTabs: () => [...tabs.values()], outsideDriver: () => false, settleMs: 0, notify: () => {}, passwordManager: () => null,
    });
    return { pw, open: (url, scans) => (box.wc = page(url, scans)) };
  };
  const chat = { email: 'me@example.com', firstName: 'Sam', lastName: 'Lee', makeAccounts: true, withoutManager: true }; // main.js aiSignIn
  const ops = (wc) => wc.calls.map((c) => (typeof c === 'string' ? c : c.op)).join(',');

  // 1. Workday chooser ("Sign in with Login"), then the email and password form: pressed, filled, sent.
  {
    const { pw, open } = make('chooser');
    pw.vault.upsert({ site: 'pg.wd5.myworkdayjobs.com', username: 'me@example.com', password: 'Saved-PG-pw!' });
    const wc = open('https://pg.wd5.myworkdayjobs.com/en-US/1000/login', [{ kind: 'none', signInLink: true, signUpLink: true }, { kind: 'signin' }]);
    const r = await pw.signInFor(wc, chat);
    const sent = wc.calls.find((c) => c.op === 'signIn');
    check('chooser: "Sign in with Login" is pressed, then the saved login is filled and sent (never the Create Account button), and the page read once more to see it went', r.ok && r.did === 'signed-in' && ops(wc) === 'scan,openSignIn,scan,signIn,scan' && sent.code.includes('Saved-PG-pw!'), JSON.stringify({ r, ops: ops(wc) }));
  }
  // 2. Email first, then the password on the next page.
  {
    const { pw, open } = make('twostep');
    pw.vault.upsert({ site: 'careers.example.org', username: 'me@example.com', password: 'Two-Step-pw!' });
    const wc = open('https://careers.example.org/login', [{ kind: 'username' }, { kind: 'signin' }]);
    const r = await pw.signInFor(wc, chat);
    const sends = wc.calls.filter((c) => c.op === 'signIn');
    check('email then password: both steps are taken in one call', r.ok && r.did === 'signed-in' && sends.length === 2 && sends[1].code.includes('Two-Step-pw!'), JSON.stringify({ r, ops: ops(wc) }));
  }
  // 3. Chooser, then email, then password.
  {
    const { pw, open } = make('chooser-twostep');
    pw.vault.upsert({ site: 'jobs.example.com', username: 'me@example.com', password: 'Chooser-Two-pw!' });
    const wc = open('https://jobs.example.com/', [{ kind: 'none', signInLink: true }, { kind: 'username' }, { kind: 'signin' }]);
    const r = await pw.signInFor(wc, chat);
    check('chooser, then email, then password: all in one call', r.ok && ops(wc) === 'scan,openSignIn,scan,signIn,scan,signIn,scan', JSON.stringify({ r, ops: ops(wc) }));
  }
  // 4. No saved login, a chooser with Sign in and Create Account: the account is made (NASCAR, Boston Dynamics), each in its own tab.
  {
    const { pw, open } = make('two-tabs');
    const results = [];
    for (const site of ['nascar.wd1.myworkdayjobs.com', 'bostondynamics.wd1.myworkdayjobs.com']) {
      const wc = open(`https://${site}/en-US/careers/job/1/apply`, [{ kind: 'none', signInLink: true, signUpLink: true }, { kind: 'signup', minLength: 8, maxLength: 64, pattern: '' }]);
      results.push({ r: await pw.signInFor(wc, chat), ops: ops(wc), saved: pw.vault.forSite(site) });
    }
    check('two Create Account tabs: each gets an account and its own saved password', results.every((x) => x.r.ok && x.r.did === 'account-made' && x.ops === 'scan,openSignUp,scan,signUp,scan' && x.saved.length === 1 && x.saved[0].username === 'me@example.com'), JSON.stringify(results.map((x) => ({ r: x.r, ops: x.ops }))));
  }
  // 5. Still stops: a chooser with only another account's buttons (Google, SSO) and no form: nothing pressed, and the AI is told what to do.
  {
    const { pw, open } = make('sso-only');
    pw.vault.upsert({ site: 'sso.example.com', username: 'me@example.com', password: 'Sso-pw!' });
    const wc = open('https://sso.example.com/', [{ kind: 'none', signInLink: false, signUpLink: false }]);
    const r = await pw.signInFor(wc, chat);
    check('SSO only: nothing is pressed, the answer says a saved login exists', !r.ok && r.reason === 'none' && r.hasLogin === true && ops(wc) === 'scan', JSON.stringify({ r, ops: ops(wc) }));
  }
  // 6. A chooser that shows no form after the click: pressed once only, never in a loop.
  {
    const { pw, open } = make('once');
    pw.vault.upsert({ site: 'once.example.com', username: 'me@example.com', password: 'Once-pw!' });
    const wc = open('https://once.example.com/', [{ kind: 'none', signInLink: true }, { kind: 'none', signInLink: true }, { kind: 'none', signInLink: true }]);
    const r = await pw.signInFor(wc, chat);
    check('chooser: pressed once a call, then the AI is told', !r.ok && r.reason === 'none' && wc.calls.filter((c) => c === 'openSignIn').length === 1, JSON.stringify({ r, ops: ops(wc) }));
  }
  // 7. Still stops: the only login is another account's: never used (no sign-in with its password), no account made without a sign-up.
  {
    const { pw, open } = make('other-account');
    pw.vault.upsert({ site: 'adp.example.com', username: 'someone.else@example.com', password: 'Not-Yours-pw!' });
    const wc = open('https://adp.example.com/login', [{ kind: 'signin', signUpLink: false }]);
    const r = await pw.signInFor(wc, chat);
    check('another account\'s login: never filled, the answer is no-login', !r.ok && r.reason === 'no-login' && !wc.calls.some((c) => c.op === 'signIn'), JSON.stringify({ r, ops: ops(wc) }));
    const user = await pw.signInFor(open('https://adp.example.com/login', [{ kind: 'signin' }]), { ...chat, email: '' });
    check('the same single login with no email to match: still used (a username that is not an address is the user\'s own)', user.ok === true, JSON.stringify(user));
  }
  // 8. Still stops: no login, no sign-up form or button: the user signs in.
  {
    const { pw, open } = make('nothing');
    const wc = open('https://nothing.example.com/login', [{ kind: 'signin', signUpLink: false }]);
    const r = await pw.signInFor(wc, chat);
    check('no login and no way to make one: no-login (the user signs in)', !r.ok && r.reason === 'no-login' && ops(wc) === 'scan', JSON.stringify({ r, ops: ops(wc) }));
  }

  // 9. A page waiting on an emailed code or link (its header has "Sign in" and "Create account"): nothing is pressed, so the email step
  //    after it (main.js aiEmailStep) finds the page where the site left it.
  {
    const { pw, open } = make('code-page');
    pw.vault.upsert({ site: 'adp.example.net', username: 'me@example.com', password: 'Adp-pw!' });
    const wc = open('https://adp.example.net/verify', [{ kind: 'none', atCode: true, signUpLink: true }]);
    const r = await pw.signInFor(wc, chat);
    check('code page: never left for a header\'s Sign in or Create account', !r.ok && r.reason === 'none' && ops(wc) === 'scan', JSON.stringify({ r, ops: ops(wc) }));
  }
  // The page side of 9 and of the chooser: the scan script itself (its source), as it runs in the page.
  const scanSrc = PG.accountScan();
  check('scan script: a code field or "check your email" text marks the page as waiting (atCode), and only then is no sign-in button looked for', /atCode\(\) \? \{ atCode: true \} : \{ signInLink: Boolean\(signInLink\(\)\) \}/.test(scanSrc) && /check your \(\?:e-\?mail\|inbox\)/.test(scanSrc) && /notALogin\(d\.info\)/.test(scanSrc));

  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
