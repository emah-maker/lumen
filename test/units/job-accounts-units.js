// [job site accounts] A Job applications project's "Job site accounts" choice: the profile keeps it ('ask' by default), only the About you
// page changes it (never the AI's remember), and an automation run at a sign-in page signs in or makes the account through deps.signIn
// (features/passwords.js signInFor, tested in password-units.js) when it is 'auto', at most twice a page, then reads the page again.
// Plain Node: the run's tab is a stand-in that answers the page scripts; no Electron, a temp folder.
const fs = require('fs');
const os = require('os');
const path = require('path');
const A = require('../../src/features/automations');
const about = require('../../src/features/project-about');
const runtime = require('../../src/features/automations-runtime');
const page = require('../../src/ai/automation-page');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // ---- the choice in the profile
  check('profile: "ask" by default, "auto" kept, anything else is "ask"', A.normalizeProfile({ name: 'P' }).accounts === 'ask' && A.normalizeProfile({ accounts: 'auto' }).accounts === 'auto' && A.normalizeProfile({ accounts: 'yes' }).accounts === 'ask');
  const prof = A.normalizeProfile({ name: 'P', fields: { email: 'sam@x.edu' } });
  check('about: the page sets it; a bad value is refused', about.pageChange(prof, { accounts: 'auto' })?.accounts === 'auto' && about.pageChange(prof, { accounts: 'always' }) === null);
  check('about: the view shows it, "ask" by default', about.view(prof).accounts === 'ask' && about.view({ ...prof, accounts: 'auto' }).accounts === 'auto');
  const byAi = [about.remember(prof, { note: 'accounts: auto' }), about.remember(prof, { field: 'accounts', value: 'auto' })];
  check('about: the AI\'s remember never changes it', byAi.every((r) => !r.ok || !('accounts' in (r.patch || {}))), J(byAi));
  check('every reason Lumen gives for not signing in has its words', A.SIGN_IN_REASONS.every((r) => typeof require('../../src/locales/en.json')[`automations.signIn.reason.${r}`] === 'string') && typeof require('../../src/locales/en.json')['automations.need.verify'] === 'string');

  // ---- step one of a two-step sign-in counts as a sign-in page
  {
    const email = { ref: 'f1', tag: 'input', type: 'email', name: 'email', label: 'Email', autocomplete: 'username', required: true, value: '' };
    const plan = { unknown: [], fills: [] };
    check('blocker: an email box alone on a "Sign in" page is a sign-in (two-step)', A.blockerOf({ fields: [email], signIn: false, page: { title: 'Sign in', h1: '' } }, plan) === 'login' && A.blockerOf({ fields: [email], signIn: true, page: { title: 'Careers', h1: '' } }, plan) === 'login');
    check('blocker: an email box on an ordinary page, or an application form, is not', A.blockerOf({ fields: [email], signIn: false, page: { title: 'Join our talent community', h1: '' } }, plan) === null
      && A.blockerOf({ fields: [email, { ...email, ref: 'f2', type: 'text', name: 'first', label: 'First name', autocomplete: '' }], signIn: true, page: { title: 'Sign in', h1: '' } }, plan) === null);
  }

  // ---- a run at a sign-in page
  const SCAN = page.scanSource();
  const base = { url: 'https://jobs.example.com/apply', fields: [], fileFields: 0, embeds: [], captcha: false, password: false, signIn: false, submit: null, page: { title: 'Apply', h1: 'ME Co-op', siteName: 'Acme' } };
  const LOGIN = { ...base, password: true };
  const CAPTCHA = { ...base, captcha: true };
  const NOFORM = { ...base };
  const enc = (s) => Buffer.from(s).toString('base64');
  const dec = (s) => Buffer.from(s, 'base64').toString();

  async function runWith({ accounts, scans, answers }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-job-accounts-'));
    const calls = [];
    const wc = {
      isDestroyed: () => false, isLoading: () => false, once() {}, removeListener() {}, loadURL: async () => {},
      executeJavaScriptInIsolatedWorld: async (world, [{ code }]) => (code === SCAN ? (scans.length > 1 ? scans.shift() : scans[0]) : null),
    };
    const tab = { id: 1, webContents: wc };
    const rt = runtime.create({
      file: path.join(dir, 'automations.json'), encrypt: enc, decrypt: dec, available: () => true, now: () => Date.now(),
      t: (k, v) => (v ? `${k} ${J(v)}` : k), openTab: () => tab, closeTab: () => {}, switchTab: () => {}, tabById: () => tab, tabLoaded: async () => {},
      permissionMode: () => 'ask', keepTabs: () => true, notify: () => {}, changed: () => {}, saveCsv: async () => ({ ok: true }),
      signIn: async (t, who) => { calls.push({ tab: t, who }); return answers.length > 1 ? answers.shift() : answers[0]; },
    });
    rt.init();
    const p = rt.saveProfile({ name: 'Co-op', fields: { email: 'sam@x.edu', fullName: 'Sam Q Lee' }, accounts });
    const a = rt.saveAutomation({ name: 'Apply', inputs: { kind: 'urls', urls: ['https://jobs.example.com/apply'] }, profileId: p.profile.id });
    const started = await rt.start(a.automation.id);
    let item = null;
    for (let i = 0; i < 100; i++) {
      await sleep(100);
      item = rt.state().runs.find((r) => r.id === started.runId)?.items[0];
      if (item && item.status !== 'running' && item.status !== 'queued') break;
    }
    rt.shutdown();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
    return { item, calls };
  }

  let r = await runWith({ accounts: 'auto', scans: [LOGIN, CAPTCHA], answers: [{ ok: true, did: 'signed-in', site: 'jobs.example.com' }] });
  check('run: with "auto", a sign-in page is signed in to and the page read again (here: a CAPTCHA, for the user)', r.calls.length === 1 && r.item?.status === 'needs-you' && r.item.need === 'captcha' && /automations\.signIn\.done/.test(r.item.note), J(r.item));
  check('run: signIn gets the tab and the profile\'s email and name only', r.calls[0]?.tab?.id === 1 && J(r.calls[0]?.who) === J({ email: 'sam@x.edu', firstName: 'Sam', lastName: 'Q Lee' }), J(r.calls[0]?.who));

  r = await runWith({ accounts: 'auto', scans: [LOGIN, NOFORM], answers: [{ ok: true, did: 'account-made', site: 'jobs.example.com' }] });
  check('run: a new account\'s "check your email" page waits as Verify, saying the account was made', r.item?.status === 'needs-you' && r.item.need === 'verify' && /automations\.signIn\.made/.test(r.item.note), J(r.item));

  r = await runWith({ accounts: 'ask', scans: [LOGIN], answers: [{ ok: true, did: 'signed-in', site: 'x' }] });
  check('run: with "ask" (the default) the sign-in waits for the user and nothing is filled', r.calls.length === 0 && r.item?.status === 'needs-you' && r.item.need === 'login', J(r));

  r = await runWith({ accounts: 'auto', scans: [LOGIN], answers: [{ ok: true, did: 'signed-in', site: 'jobs.example.com' }] });
  check('run: a site that still asks to sign in gets two tries, then the user (the saved password may be wrong)', r.calls.length === 2 && r.item?.need === 'login' && /reason\.again/.test(r.item.note), J({ n: r.calls.length, item: r.item }));

  r = await runWith({ accounts: 'auto', scans: [LOGIN], answers: [{ ok: false, reason: 'no-login', site: 'jobs.example.com' }] });
  check('run: when Lumen can\'t sign in, the item waits for the user and says why', r.calls.length === 1 && r.item?.need === 'login' && /reason\.no-login/.test(r.item.note) && /jobs\.example\.com/.test(r.item.note), J(r.item));

  r = await runWith({ accounts: 'auto', scans: [LOGIN], answers: [{ ok: false, reason: 'something-new' }] });
  check('run: an unknown reason reads as the general one', /reason\.none/.test(r.item?.note || ''), J(r.item));

  if (failures) { console.log(`\n${failures} job-site-account check(s) failed.`); process.exit(1); }
  console.log('\nAll job-site-account checks passed.');
})().catch((err) => { console.log(err.stack); process.exit(1); });
