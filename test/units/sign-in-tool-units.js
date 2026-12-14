// [AI sign-in] The sign_in chat tool end to end in Node: a call gets past input checks (it never did: "Unknown tool: sign_in" in every
// engine, so a Codex job run on a Create Profile page fell back to 1Password's own menu and its command-line tool and left the password
// fields blank), and on a sign-up page a chat's sign_in fills the password itself: a login already saved for that email (an earlier try
// saves it before its form goes) is reused, a login under another email doesn't stop it, and a password manager that isn't signed in
// falls back to Lumen's Saved passwords. Stand-in page and cipher; no Electron, no network.
require('../helpers/_tmp-cleanup');
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('../../src/features/passwords');
const PG = require('../../src/features/password-page');
const agent = require('../../src/ai/agent');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 300)}`}`); };

// ---- the tool reaches Lumen: the same check the API loop and the CLI engines' MCP calls run first (agent.js validateInput).
check('sign_in passes the input check with no arguments', agent.validateInput('sign_in', {}) === null, agent.validateInput('sign_in', {}));
check('sign_in passes the input check with an email', agent.validateInput('sign_in', { email: 'me@example.com' }) === null, agent.validateInput('sign_in', { email: 'me@example.com' }));
check('every tool a chat is offered passes the input check (no tool listed but refused)', [agent.SIGN_IN_TOOL_DEF, agent.APPLICATIONS_TOOL_DEF, agent.JOB_RUNS_TOOL_DEF, agent.PROJECT_TOOL_DEF].every((t) => !/Unknown tool/.test(agent.validateInput(t.name, { action: 'list' }) || '')));

(async () => {
  const MARK = Buffer.from('TEST1');
  const cipher = {
    available: () => true, backend: () => 'test',
    encrypt: (text) => Buffer.concat([MARK, Buffer.from(Buffer.from(text, 'utf8').map((b) => b ^ 0x5a))]),
    decrypt: (buf) => Buffer.from(buf.subarray(MARK.length).map((b) => b ^ 0x5a)).toString('utf8'),
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-sign-in-tool-'));
  // A page that answers the scripts by what they are: the scan comes from a queue; each fill is recorded with the password it carried.
  const page = (url, scans) => {
    const calls = [];
    return {
      url, calls, scans, isDestroyed: () => false, isLoading: () => false, getURL() { return this.url; }, on() {}, once() {},
      executeJavaScriptInIsolatedWorld: async (world, [{ code }]) => {
        if (world !== PG.PASSWORD_WORLD) return null;
        if (code.includes('signUpLink: Boolean(signUpLink())')) { calls.push('scan'); return scans.shift() || { kind: 'none' }; }
        if (code.includes('state.generated = password')) { calls.push({ op: 'signUp', code }); return 'submitted'; }
        if (code.includes("got.kind === 'username'")) { calls.push({ op: 'signIn', code }); return 'submitted'; }
        if (code.includes('const el = signUpLink();')) { calls.push('open'); return true; }
        return null;
      },
    };
  };
  const make = (name, manager = null) => {
    let settings = { savePasswords: true };
    const box = { wc: null };
    const tab = { id: 1, view: { get webContents() { return box.wc; } } };
    const pw = P.createPasswords({
      file: path.join(dir, `${name}.bin`), cipher, readSettings: () => ({ ...settings }), writeSettings: (v) => { settings = v; }, t: (k) => k, sendTabs: () => {},
      tabOf: (x) => (x === box.wc ? tab : null), facts: () => ({}), allTabs: () => [tab], outsideDriver: () => false, settleMs: 0, notify: () => {}, passwordManager: () => manager,
    });
    return { pw, open: (url, scans) => (box.wc = page(url, scans)) };
  };
  const chat = { email: 'me@example.com', firstName: 'Sam', lastName: 'Lee', makeAccounts: true, withoutManager: true }; // main.js aiSignIn
  const signUp = { kind: 'signup', minLength: 8, maxLength: 64, pattern: '' };

  // 1. Only an existing login offered (1Password has one for the site, under this email): the sign-up form gets that password.
  {
    const saved = [];
    const onePassword = {
      connected: () => true, name: () => '1Password',
      forSite: async () => [{ id: 'op1', username: 'me@example.com' }],
      get: async (id) => (id === 'op1' ? { username: 'me@example.com', password: 'Saved-In-1P-pw!' } : null),
      save: async (item) => { saved.push(item); },
    };
    const { pw, open } = make('existing', onePassword);
    const wc = open('https://careers.example.org/create-profile', [signUp]);
    const r = await pw.signInFor(wc, chat);
    const up = wc.calls.find((c) => c.op === 'signUp');
    check('existing login: the sign-up form is filled and sent, not left blank', r.ok && r.did === 'account-made' && Boolean(up), JSON.stringify({ r, calls: wc.calls.map((c) => c.op || c) }));
    check('existing login: with the password already saved for that email, and nothing saved twice', up && up.code.includes('Saved-In-1P-pw!') && saved.length === 0 && r.reused === true && r.savedIn === 'manager', JSON.stringify({ r, saved }));
    check('existing login: the answer carries no password', !JSON.stringify(r).includes('Saved-In-1P-pw!'), JSON.stringify(r));
    const said = agent.signInSaid({ ...r, manager: '1Password' });
    check('existing login: the AI is told the form was filled with the saved password and to read the page', /filled the sign-up form/.test(said) && /in 1Password/.test(said) && /Read the page/.test(said) && !/Saved-In-1P-pw/.test(said), said);
  }

  // 2. A login for the site under another email: the account is made for this one, with a new strong password saved first.
  {
    const { pw, open } = make('other');
    pw.vault.upsert({ site: 'careers.example.org', username: 'old@example.com', password: 'old-pw-123' });
    const wc = open('https://careers.example.org/create-profile', [signUp]);
    const r = await pw.signInFor(wc, chat);
    const mine = pw.vault.forSite('careers.example.org').find((l) => l.username === 'me@example.com');
    const entry = mine ? pw.vault.get(mine.id) : null;
    const up = wc.calls.find((c) => c.op === 'signUp');
    check('other login: a chat\'s sign_in still makes the account', r.ok && r.did === 'account-made' && !r.reused && Boolean(up), JSON.stringify(r));
    check('other login: the new password is saved under the new email and is the one sent, the old login kept', entry && entry.password !== 'old-pw-123' && entry.password.length >= 8 && up.code.includes(JSON.stringify(entry.password).slice(1, -1)) && pw.vault.count('careers.example.org') === 2, JSON.stringify(pw.vault.forSite('careers.example.org')));
    // An automation (no withoutManager) still leaves a sign-up page for a site with a login to the user, as before.
    const a = make('other-auto');
    a.pw.vault.upsert({ site: 'careers.example.org', username: 'old@example.com', password: 'old-pw-123' });
    const wc2 = a.open('https://careers.example.org/create-profile', [signUp]);
    const auto = await a.pw.signInFor(wc2, { email: 'me@example.com', firstName: 'Sam', lastName: 'Lee' });
    check('other login: an automation still stops there (has-login)', !auto.ok && auto.reason === 'has-login' && !wc2.calls.some((c) => c.op === 'signUp'), JSON.stringify(auto));
  }

  // 3. 1Password's command-line tool is there but not signed in: the password is made, saved in Lumen, and the fields filled.
  {
    const notSignedIn = Object.assign(new Error('No accounts configured for use with 1Password CLI.'), { code: 'locked' });
    const broken = { connected: () => true, name: () => '1Password', forSite: async () => { throw notSignedIn; }, get: async () => { throw notSignedIn; }, save: async () => { throw notSignedIn; } };
    const { pw, open } = make('broken', broken);
    const wc = open('https://careers.example.org/create-profile', [signUp]);
    const r = await pw.signInFor(wc, chat);
    const saved = pw.vault.forSite('careers.example.org');
    const up = wc.calls.find((c) => c.op === 'signUp');
    check('op not signed in: falls back to Lumen and still fills the fields', r.ok && r.did === 'account-made' && r.savedIn === 'lumen' && Boolean(up) && saved.length === 1 && up.code.includes(JSON.stringify(pw.vault.get(saved[0].id).password).slice(1, -1)), JSON.stringify(r));
    const said = agent.signInSaid(r);
    check('op not signed in: the AI says where it was saved and how 1Password is reached (op + service account token)', /Lumen’s Saved passwords/.test(said) && /No accounts configured/.test(said) && /service account token/.test(said), said);
  }

  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
