// [AI sign-in] Job-site accounts with a password manager that doesn't cooperate, in Node (stand-in page, cipher and manager; no Electron).
// Two replies from Codex on 0.5.146, in a job project's main chat on NASCAR's and Boston Dynamics' Create Account tabs:
//   1. "I couldn't create the NASCAR account. Lumen detected the 1Password menu, but it didn't expose a password-generation option I could
//      use. Your email is filled in on the signup form."
//   2. "I couldn't access the saved internship password through 1Password. The Boston Dynamics account is still pending, with your email
//      filled in."
// Causes covered: sign_in was offered only while Save passwords is on, though 1Password connects on that same page with it off (so the AI
// drove the 1Password extension); a 1Password login that op can't read, or a save op refuses, stopped the account; the user's one
// "internship" item couldn't be used for new accounts; and both replies were let through with no follow-up.
require('../helpers/_tmp-cleanup');
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('../../src/features/passwords');
const PG = require('../../src/features/password-page');
const PM = require('../../src/features/password-managers');
const agent = require('../../src/ai/agent');
const handoff = require('../../src/ai/handoff');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };

const REPLY_1 = "I couldn't create the NASCAR account. Lumen detected the 1Password menu, but it didn't expose a password-generation option I could use. Your email is filled in on the signup form.";
const REPLY_2 = "I couldn't access the saved internship password through 1Password. The Boston Dynamics account is still pending, with your email filled in.";

// ---- the follow-up: both replies are hand-backs while sign_in is offered, whatever an earlier sign_in call said.
{
  for (const [name, reply] of [['1 (1Password menu)', REPLY_1], ['2 (internship password)', REPLY_2]]) {
    const v = handoff.classify(reply, 'apply to these jobs', { signIn: true, signInTool: true });
    check(`reply ${name}: a hand-back with the password-manager follow-up`, v.handoff === true && v.kind === 'manager' && handoff.followupFor(v.kind) === handoff.FOLLOWUP_MANAGER, JSON.stringify(v));
  }
  check('follow-up: says never to use a password manager\'s menu, to call sign_in per tab, and password_item', /Never use a password manager's menu, extension or items/.test(handoff.FOLLOWUP_MANAGER) && /call sign_in on each sign-in or Create Account tab \(tab_id\)/.test(handoff.FOLLOWUP_MANAGER) && /password_item/.test(handoff.FOLLOWUP_MANAGER));
  check('do-it follow-up: never a password manager\'s menu on the page', /never a password manager's menu on the page/.test(handoff.FOLLOWUP_DO_IT));
  const news = handoff.classify('Lumen made an account on nascar.wd1.myworkdayjobs.com and saved its password in 1Password.', 'apply to these jobs', { signIn: true, signInTool: true });
  check('a reply that says the account was made and saved in 1Password is not a password-manager stop', news.kind !== 'manager', JSON.stringify(news));
  const none = handoff.classify(REPLY_1, 'apply to these jobs', { signIn: true, signInTool: false });
  check('without sign_in on offer (nothing Lumen can do), the stop stands', none.handoff === false, JSON.stringify(none));
}

// ---- the tool tells the AI: never a password manager's page menu; password_item for the item the user named.
{
  const def = agent.SIGN_IN_TOOL_DEF;
  check('tool: never a password manager\'s page menu, password_item listed, description still short', /Never type a password or use a password manager's page menu/.test(def.description) && def.input_schema.properties.password_item?.type === 'string' && /password_item: an item the user named/.test(def.description) && def.description.length <= 330, def.description);
  check('tool: password_item passes the input check', agent.validateInput('sign_in', { password_item: 'Internship', tab_id: 3 }) === null);
  const off = agent.Agent.prototype.signInRefused.call({ browser: {} }, { chat: [] });
  check('refused: says Save passwords or a connected password manager turns it on, and never a manager\'s page menu', /no password manager is connected/.test(off) && /connecting 1Password/.test(off) && /Never use a password manager’s menu on the page/.test(off), off);
}

// ---- a Create Account form whose confirm box is named "verify" (autocomplete=new-password): both password boxes get the password, the
// box is no emailed-code field, and a form the page still won't send is never "account made" (before: the box stayed empty, the form never
// went, and sign_in said the account was made).
{
  const pw = (name, extra = {}) => ({ type: 'password', visible: true, form: 0, name, id: name, autocomplete: 'new-password', ...extra });
  const fields = [{ type: 'email', visible: true, form: 0, name: 'email', order: 0 }, { ...pw('password'), order: 1 }, { ...pw('verify'), order: 2 }];
  const group = PG.generatorTargets(fields, 1);
  check('confirm box named "verify" with new-password: a password box, filled with the new password', PG.notALogin(fields[2]) === false && JSON.stringify(group?.fields) === '[1,2]', JSON.stringify(group));
  check('a box named verifyPassword (no autocomplete) is a password box; a verification-code or OTP box is still not', PG.notALogin({ name: 'verifyPassword' }) === false && PG.notALogin({ name: 'verificationCode' }) === true && PG.notALogin({ name: 'otp' }) === true);
  const EC = require('../../src/features/email-codes');
  const codes = EC.codeFields([{ visible: true, type: 'password', name: 'verify', autocomplete: 'new-password', label: 'Verify New Password' }, { visible: true, type: 'text', name: 'code', label: 'Verification code' }]);
  check('emailed-code fields: a "Verify New Password" box is not one; the "Verification code" box is', JSON.stringify(codes) === '[1]', JSON.stringify(codes));
  check('sign-up script: a form the page won\'t send says "invalid", not "submitted"', /checkValidity\(\)\) return 'invalid'/.test(PG.signUp({ email: 'a@example.com' }, 'x')));
  const said = agent.signInSaid({ ok: false, reason: 'form-invalid', site: 'nascar.example.com', savedIn: 'manager', manager: '1Password' });
  check('form-invalid: the AI fills the empty field itself (never the password boxes) and sends the form; no "ask the user"', /won’t send it yet/.test(said) && /never the password fields/.test(said) && /saved in 1Password/.test(said) && !/Ask the user/.test(said), said);
  check('form-invalid has its words for automations', require('../../src/features/automations').SIGN_IN_REASONS.includes('form-invalid') && typeof require('../../src/locales/en.json')['automations.signIn.reason.form-invalid'] === 'string');
}

// ---- 1Password's CLI: an item by its title, never one that reads as an option.
(async () => {
  {
    const calls = [];
    const run = async (args) => { calls.push(args); return JSON.stringify({ fields: [{ id: 'username', purpose: 'USERNAME', value: 'me@example.com' }, { id: 'password', purpose: 'PASSWORD', value: 'Intern-pw-1!' }] }); };
    const got = typeof PM.PROVIDERS.onepassword.byName === 'function' ? await PM.PROVIDERS.onepassword.byName(run, { id: 'v1' }, 'Internship') : null;
    check('1Password: an item is read by its title, in the connected vault', got?.password === 'Intern-pw-1!' && JSON.stringify(calls[0]) === JSON.stringify(['item', 'get', 'Internship', '--vault', 'v1', '--reveal', '--format', 'json']), JSON.stringify(calls));
    check('Bitwarden: an item is read by its name too', typeof PM.PROVIDERS.bitwarden.byName === 'function' && !PM.PROVIDERS.protonpass?.byName);
  }

  const MARK = Buffer.from('TEST1');
  const cipher = {
    available: () => true, backend: () => 'test',
    encrypt: (text) => Buffer.concat([MARK, Buffer.from(Buffer.from(text, 'utf8').map((b) => b ^ 0x5a))]),
    decrypt: (buf) => Buffer.from(buf.subarray(MARK.length).map((b) => b ^ 0x5a)).toString('utf8'),
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-accounts-manager-'));
  const page = (url, scans) => {
    const calls = [];
    return {
      url, calls, isDestroyed: () => false, isLoading: () => false, getURL() { return this.url; }, on() {}, once() {},
      executeJavaScriptInIsolatedWorld: async (world, [{ code }]) => {
        if (world !== PG.PASSWORD_WORLD) return null;
        if (code.includes('signUpLink: Boolean(signUpLink())')) { calls.push('scan'); return scans.shift() || { kind: 'none' }; }
        if (code.includes('state.generated = password')) { calls.push({ op: 'signUp', code }); return 'submitted'; }
        if (code.includes("got.kind === 'username'")) { calls.push({ op: 'signIn', code }); return 'submitted'; }
        return null;
      },
    };
  };
  // A 1Password stand-in: its logins, and what each call does (fail: { list, get, save, byName } -> the error it throws).
  const onePassword = ({ items = [], named = {}, fail = {} } = {}) => {
    const saved = [];
    const err = (code, message) => Object.assign(new Error(message), { code });
    return {
      saved,
      connected: () => true, name: () => '1Password',
      forSite: async (site) => { if (fail.list) throw err('failed', fail.list); return items.filter((i) => i.site === site).map((i) => ({ id: i.id, username: i.username })); },
      get: async (id) => { if (fail.get) throw err('failed', fail.get); const i = items.find((x) => x.id === id); return { username: i.username, password: i.password }; },
      byName: async (n) => { if (fail.byName || !named[n]) throw err('failed', fail.byName || `No item named “${n}” with a password`); return { username: '', password: named[n] }; },
      save: async (login) => { if (fail.save) throw err('permission', fail.save); saved.push(login); return { id: 'new' }; },
    };
  };
  const make = (name, { savePasswords = false, manager = null } = {}) => {
    const box = { wc: null };
    const tab = { id: 1, view: { get webContents() { return box.wc; } } };
    const pw = P.createPasswords({
      file: path.join(dir, `${name}.bin`), cipher, readSettings: () => ({ savePasswords }), writeSettings: () => {}, t: (k) => k, sendTabs: () => {},
      tabOf: (x) => (x === box.wc ? tab : null), facts: () => ({}), allTabs: () => [tab], outsideDriver: () => false, settleMs: 0, notify: () => {}, passwordManager: () => manager,
    });
    return { pw, open: (url, scans) => (box.wc = page(url, scans)) };
  };
  const chat = (extra = {}) => ({ email: 'me@example.com', firstName: 'Sam', lastName: 'Lee', makeAccounts: true, withoutManager: true, ...extra }); // main.js aiSignIn
  const signUp = () => ({ kind: 'signup', minLength: 8, maxLength: 64, pattern: '' });
  const sentPassword = (wc) => { const c = wc.calls.find((x) => x.op === 'signUp'); const m = c && c.code.match(/const password = ("(?:[^"\\]|\\.)*");/); return m ? JSON.parse(m[1]) : ''; };

  // Reply 1's cause: Save passwords off, 1Password connected. sign_in is on, and the account is made and saved in 1Password.
  {
    const op = onePassword();
    const { pw, open } = make('off-but-manager', { savePasswords: false, manager: op });
    check('Save passwords off with 1Password connected: sign_in is on (it was off, so Codex drove the 1Password extension)', typeof pw.signInEnabled === 'function' && pw.signInEnabled() === true && pw.enabled() === false);
    const wc = open('https://nascar.wd1.myworkdayjobs.com/en-US/careers/register', [signUp()]);
    const r = await pw.signInFor(wc, chat());
    check('…and the NASCAR account is made, its password saved in 1Password', r.ok && r.did === 'account-made' && r.savedIn === 'manager' && op.saved.length === 1 && op.saved[0].password === sentPassword(wc), JSON.stringify(r));
    const plain = make('off-no-manager', { savePasswords: false, manager: null });
    check('Save passwords off and no manager: still off', typeof plain.pw.signInEnabled === 'function' && plain.pw.signInEnabled() === false);
    const autoLumen = make('automation-off', { savePasswords: false, manager: onePassword() });
    const auto = await autoLumen.pw.signInFor(autoLumen.open('https://x.example.com/register', [signUp()]), { ...chat(), withoutManager: false });
    check('an automation (not a chat) still needs Save passwords on', auto.ok === false && auto.reason === 'off', JSON.stringify(auto));
  }
  // Reply 2's cause: 1Password has a login for the site and email that op can't read. The account is made anyway, saved in Lumen.
  {
    const op = onePassword({ items: [{ id: 'bd1', site: 'bostondynamics.wd1.myworkdayjobs.com', username: 'me@example.com', password: 'Unreadable-1!' }], fail: { get: '[ERROR] item bd1: permission denied' } });
    const { pw, open } = make('get-fails', { savePasswords: true, manager: op });
    const wc = open('https://bostondynamics.wd1.myworkdayjobs.com/en-US/careers/register', [signUp()]);
    const r = await pw.signInFor(wc, chat());
    const kept = pw.vault.forSite('bostondynamics.wd1.myworkdayjobs.com');
    check('1Password can\'t hand over the login: the Boston Dynamics account is made anyway, its new password saved in Lumen', r.ok && r.did === 'account-made' && r.savedIn === 'lumen' && kept.length === 1 && pw.vault.get(kept[0].id).password === sentPassword(wc) && Boolean(r.trouble), JSON.stringify(r));
    const said = agent.signInSaid({ ...r, manager: '1Password' });
    check('…and the AI is told where the password went, to tell the user in one line', /made an account on bostondynamics\.wd1\.myworkdayjobs\.com and saved its password in Lumen’s Saved passwords/.test(said) && /tell the user once/.test(said) && !said.includes(sentPassword(wc)), said);
  }
  // op refuses the save (a read-only service account): the account is still made, saved in Lumen.
  {
    const op = onePassword({ fail: { save: '[ERROR] permission denied: the service account has read-only access to this vault' } });
    const { pw, open } = make('save-fails', { savePasswords: true, manager: op });
    const wc = open('https://nascar.wd1.myworkdayjobs.com/register', [signUp()]);
    const r = await pw.signInFor(wc, chat());
    check('op refuses the save: the account is made, its password saved in Lumen (fellBack)', r.ok && r.savedIn === 'lumen' && r.fellBack === true && pw.vault.count('nascar.wd1.myworkdayjobs.com') === 1, JSON.stringify(r));
  }
  // op can't even list (not answering): a chat's account is still made.
  {
    const op = onePassword({ fail: { list: 'timed out' } });
    const { pw, open } = make('list-fails', { savePasswords: true, manager: op });
    const r = await pw.signInFor(open('https://nascar.wd1.myworkdayjobs.com/register', [signUp()]), chat());
    check('op doesn\'t answer: the account is made, saved in Lumen', r.ok && r.savedIn === 'lumen' && pw.vault.count('nascar.wd1.myworkdayjobs.com') === 1, JSON.stringify(r));
  }
  // The item the user named ("use my internship password"): its password is the new account's, and saved for the site.
  {
    const op = onePassword({ named: { Internship: 'Intern-Shared-pw-7!' } });
    const { pw, open } = make('named', { savePasswords: true, manager: op });
    const wc = open('https://bostondynamics.wd1.myworkdayjobs.com/register', [signUp()]);
    const r = await pw.signInFor(wc, chat({ passwordItem: 'Internship' }));
    check('password_item: the account gets the Internship item\'s password, saved for the site in 1Password', r.ok && r.item?.ok === true && sentPassword(wc) === 'Intern-Shared-pw-7!' && op.saved[0]?.password === 'Intern-Shared-pw-7!' && op.saved[0]?.site === 'bostondynamics.wd1.myworkdayjobs.com', JSON.stringify({ r, saved: op.saved.map((s) => s.site) }));
    const said = agent.signInSaid(r);
    check('password_item: the AI hears which item was used, never its password', /item “Internship”, as they asked/.test(said) && !said.includes('Intern-Shared-pw-7!') && !JSON.stringify(r).includes('Intern-Shared-pw-7!'), said);
    const wc2 = open('https://nascar.wd1.myworkdayjobs.com/register', [signUp()]);
    const miss = await pw.signInFor(wc2, chat({ passwordItem: 'Internships 2027' }));
    check('password_item not found: the account is made with a new strong password, and the AI is told', miss.ok && miss.item?.ok === false && sentPassword(wc2).length >= 8 && sentPassword(wc2) !== 'Intern-Shared-pw-7!' && /couldn’t use the item “Internships 2027”/.test(agent.signInSaid(miss)), JSON.stringify(miss));
    const reuse = make('named-but-saved', { savePasswords: true, manager: onePassword({ items: [{ id: 's1', site: 'x.example.com', username: 'me@example.com', password: 'Site-own-pw-1!' }], named: { Internship: 'Intern-Shared-pw-7!' } }) });
    const wc3 = reuse.open('https://x.example.com/register', [signUp()]);
    const again = await reuse.pw.signInFor(wc3, chat({ passwordItem: 'Internship' }));
    check('password_item: a login already saved for this site and email still wins (the password the site already got)', again.ok && again.reused === true && sentPassword(wc3) === 'Site-own-pw-1!', JSON.stringify(again));
  }

  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
