// [job runs] A Job applications project's automation runs, as the job dashboard sees them, and how they read and write the tracker:
//   - before a run: every posting the project's tracker has past Saved (a run's, a chat's, the dashboard's, the linked sheet's, an email's)
//     is left out, whatever "Skip postings already done" says; Saved ones are applied to (project-templates.js trackedKeys);
//   - a submit of a posting the tracker has as Saved moves that row on to Applied (one row, same key), and tells main (deps.tracked) so
//     the linked sheet follows (takeSubmit);
//   - Applying now: projectRuns lists only the project's live runs; projectItemAct acts only on them, with the run page's ops.
// Plain Node: the run's tabs are stand-ins that answer the page scan; no Electron, a temp folder.
const fs = require('fs');
const os = require('os');
const path = require('path');
const A = require('../../src/features/automations');
const lib = require('../../src/features/project-templates');
const runtime = require('../../src/features/automations-runtime');
const page = require('../../src/ai/automation-page');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // ---- what the tracker says (pure)
  {
    const e = (stage, url, extra = {}) => ({ at: 1, runId: '', url, company: 'Acme', role: 'Co-op', status: 'done', stage, submittedAt: stage === 'saved' ? 0 : 5, ...extra });
    const keys = lib.trackedKeys([
      e('applied', 'https://jobs.acme.com/1?utm_source=x'), e('interview', 'https://www.jobs.acme.com/2/'), e('rejected', 'https://jobs.acme.com/3'),
      e('withdrawn', 'https://jobs.acme.com/4'), e('offer', 'https://jobs.acme.com/5'), e('saved', 'https://jobs.acme.com/6'), e('applied', ''), e('applied', 'javascript:alert(1)'),
      { at: 2, runId: 'r', url: 'https://jobs.acme.com/7', status: 'done', submittedAt: 9 }, // (an automation's own entry: no stage of its own, applied by its status)
      { at: 3, runId: 'r', url: 'https://jobs.acme.com/8', status: 'skipped', submittedAt: 0 }, // (a skipped item is not an application)
    ]);
    check('tracked: every stage past Saved counts, Saved does not', ['1', '2', '3', '4', '5', '7'].every((n) => keys.has(A.urlKey(`https://jobs.acme.com/${n}`))) && !keys.has(A.urlKey('https://jobs.acme.com/6')), J([...keys]));
    check('tracked: tracking parameters, www and a trailing slash don\'t hide a posting', keys.has(A.urlKey('https://jobs.acme.com/1')) && keys.has(A.urlKey('https://jobs.acme.com/2')));
    check('tracked: no address, a non-web address and a skipped item are not in it', keys.size === 6 && !keys.has(A.urlKey('https://jobs.acme.com/8')), J([...keys]));

    const saved = e('saved', 'https://jobs.acme.com/6', { company: '', role: '', automation: 'Added by you', automationId: '' });
    const key = lib.entryKey(saved);
    lib.takeSubmit(saved, { automationId: 'a1', automation: 'Apply to co-ops', runId: 'run9', at: 50, submittedAt: 40, company: 'Acme', role: 'ME Co-op', filled: [{ label: 'Email', value: 'x', source: 'profile' }] });
    check('takeSubmit: the Saved row moves on to Applied, dated when the run submitted it', saved.stage === 'applied' && saved.submittedAt === 40 && saved.status === 'done' && saved.history?.map((h) => h.stage).join() === 'saved,applied', J(saved));
    check('takeSubmit: it keeps its key (the sheet row and the dashboard keep following it), and takes the run\'s details', lib.entryKey(saved) === key && saved.automationId === 'a1' && saved.automation === 'Apply to co-ops' && saved.company === 'Acme' && saved.role === 'ME Co-op' && saved.filled.length === 1, J(saved));
  }

  // ---- a project's run
  const SCAN = page.scanSource();
  const NOFORM = { url: 'https://jobs.example.com/x', fields: [], fileFields: 0, embeds: [], captcha: false, password: false, signIn: false, submit: null, page: { title: 'Apply', h1: 'ME Co-op', siteName: 'Acme' } };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-job-runs-'));
  const opened = [];
  const switched = [];
  const tracked = [];
  const tabs = new Map();
  const tabFor = (id) => ({ id, webContents: { isDestroyed: () => false, isLoading: () => false, once() {}, removeListener() {}, loadURL: async () => {}, executeJavaScriptInIsolatedWorld: async (world, [{ code }]) => (code === SCAN ? NOFORM : null) } });
  const rt = runtime.create({
    file: path.join(dir, 'automations.json'), encrypt: (s) => Buffer.from(s).toString('base64'), decrypt: (s) => Buffer.from(s, 'base64').toString(), available: () => true, now: () => Date.now(),
    t: (k, v) => (v ? `${k} ${J(v)}` : k),
    openTab: (url, ...rest) => { const tab = tabFor(opened.length + 1); tabs.set(tab.id, tab); opened.push({ url, rest }); return tab; },
    closeTab: (id) => tabs.delete(id), switchTab: (id) => switched.push(id), tabById: (id) => tabs.get(id) || null, tabLoaded: async () => {},
    permissionMode: () => 'ask', keepTabs: () => false, notify: () => {}, changed: () => {}, saveCsv: async () => ({ ok: true }),
    tracked: (pid) => tracked.push(pid),
  });
  rt.init();
  const PID = 'proj-jobs';
  const U = (n) => `https://jobs.example.com/posting/${n}`;
  // the tracker before the run: 1 applied from a chat, 2 from the linked sheet (interview), 3 rejected (an email), 4 saved for later
  rt.logApplication(PID, { company: 'One', role: 'Co-op', url: `${U(1)}?utm_campaign=x`, stage: 'applied', from: 'chat' });
  rt.applySheetPlan(PID, { add: [{ at: 2, automationId: '', automation: 'Google Sheet', runId: '', url: U(2), company: 'Two', role: 'Co-op', status: 'done', need: '', submittedAt: 2, stage: 'interview' }] });
  rt.logApplication(PID, { company: 'Three', url: U(3), stage: 'rejected', from: 'email' });
  rt.logApplication(PID, { company: 'Four', role: 'Saved one', url: U(4), stage: 'saved', from: 'page' });
  rt.logApplication('another-project', { company: 'Five', url: U(5), stage: 'applied', from: 'chat' }); // (another project's tracker isn't this one's)
  const before = rt.applications(PID).length;

  const p = rt.saveProfile({ name: 'Co-op', fields: { email: 'sam@x.edu', fullName: 'Sam Lee' } });
  const a = rt.saveAutomation({ name: 'Apply to co-ops', projectId: PID, inputs: { kind: 'urls', urls: [1, 2, 3, 4, 5, 6].map(U), skipDone: false }, profileId: p.profile.id });
  check('setup: the automation belongs to the project, Skip postings already done off', a.automation?.projectId === PID && a.automation.inputs.skipDone === false, J(a));
  const started = await rt.start(a.automation.id);
  const runOf = () => rt.state().runs.find((r) => r.id === started.runId);
  check('reads the tracker: postings applied to (chat), interviewing (sheet) and rejected (email) are left out, even with Skip off', J(runOf()?.items.map((i) => i.url)) === J([U(4), U(5), U(6)]), J(runOf()?.items.map((i) => i.url)));
  check('the run opens its tabs with nothing but the address (main keeps them off the tab strip)', opened.length >= 1 && opened.every((o) => o.rest.length === 0), J(opened));
  for (let i = 0; i < 100 && runOf()?.items.some((x) => x.status === 'queued' || x.status === 'running'); i++) await sleep(50);
  check('every posting waits for the user here (no form on the page)', runOf()?.items.every((x) => x.status === 'needs-you' && x.need === 'noform'), J(runOf()?.items));

  // ---- Applying now
  const runs = rt.projectRuns(PID);
  check('projectRuns: the project\'s live run, with its postings, why they wait and whether a tab is open', runs.length === 1 && runs[0].name === 'Apply to co-ops' && runs[0].items.length === 3 && runs[0].items.every((x) => x.need === 'noform' && x.hasTab === true && Array.isArray(x.questions)), J(runs));
  check('projectRuns: another project, or none, sees no run', rt.projectRuns('another-project').length === 0 && rt.projectRuns('').length === 0);
  const [i4, i5, i6] = runs[0].items;
  check('projectItemAct: another project can\'t act on this run', rt.projectItemAct('another-project', { op: 'skip', runId: runs[0].id, itemId: i5.id }).ok === false && runOf().items[1].status === 'needs-you');
  check('projectItemAct: only the run page\'s ops (no retry or anything else)', rt.projectItemAct(PID, { op: 'retry', runId: runs[0].id, itemId: i5.id }).ok === false && rt.projectItemAct(PID, { op: 'delete', runId: runs[0].id, itemId: i5.id }).ok === false);
  check('projectItemAct: Open tab goes to the posting\'s tab', rt.projectItemAct(PID, { op: 'open', runId: runs[0].id, itemId: i6.id }).ok === true && switched.length === 1 && tabs.has(switched[0]));
  check('projectItemAct: Skip', rt.projectItemAct(PID, { op: 'skip', runId: runs[0].id, itemId: i6.id }).ok === true && runOf().items[2].status === 'skipped');

  // ---- a submit lands in the tracker once
  check('Mark as done on the Saved posting', rt.projectItemAct(PID, { op: 'done', runId: runs[0].id, itemId: i4.id }).ok === true);
  let apps = rt.applications(PID);
  const four = apps.filter((e) => A.urlKey(e.url) === A.urlKey(U(4)));
  check('writes the tracker: the Saved row moved on to Applied, one row (not a Saved and an Applied)', four.length === 1 && four[0].stage === 'applied' && four[0].submittedAt > 0 && four[0].automation === 'Apply to co-ops', J(four));
  check('the linked sheet is told at once (deps.tracked, with the project)', J(tracked) === J([PID]), J(tracked));
  check('a skipped posting is not an application', !apps.some((e) => A.urlKey(e.url) === A.urlKey(U(6))));
  check('Mark as done on a new posting: one Applied row added', rt.projectItemAct(PID, { op: 'done', runId: runs[0].id, itemId: i5.id }).ok === true);
  apps = rt.applications(PID);
  check('the tracker now: the four it had (one moved on) and the new one', apps.length === before + 1 && apps.filter((e) => A.urlKey(e.url) === A.urlKey(U(5))).length === 1 && J(tracked) === J([PID, PID]), J(apps.map((e) => [e.url, e.stage])));
  check('the other project\'s tracker is untouched', rt.applications('another-project').length === 1);

  // ---- the next run reads what this one wrote
  for (let i = 0; i < 40 && rt.projectRuns(PID).length; i++) await sleep(50);
  check('the run is over: Applying now is empty', rt.projectRuns(PID).length === 0, J(rt.projectRuns(PID)));
  const again = await rt.start(a.automation.id);
  const items = rt.state().runs.find((r) => r.id === again.runId)?.items.map((i) => i.url) || [];
  check('the next run reads the tracker again: only the skipped posting is left', J(items) === J([U(6)]), J(items));
  rt.runAct({ op: 'stop', runId: again.runId });

  // ---- [job assistant] what the project's Job assistant chat hands out (job_runs): one queue of the project's own
  {
    check('assistant: no profile, nothing is started', (await rt.assistantApply(PID, { profileId: 'nope', urls: [U(7)] })).ok === false);
    const r = await rt.assistantApply(PID, { profileId: p.profile.id, urls: [U(1), U(7), `${U(7)}?utm_source=x`, 'javascript:alert(1)', U(8)] });
    check('assistant: the new postings go to a run; one already applied to (the tracker), a repeat and a non-web address do not', r.ok && J(r.added) === J([U(7), U(8)]) && r.skipped.some((s) => s.url === U(1) && /tracker/.test(s.why)) && r.skipped.some((s) => /web address/.test(s.why)), J(r));
    const queue = rt.store.automations().find((x) => x.assistant);
    check('assistant: its queue is an automation of the project\'s own, marked as the assistant\'s, with the profile', queue?.projectId === PID && queue.profileId === p.profile.id && queue.steps.length === 0 && queue.submitMode === 'review', J(queue));
    check('assistant: the queue is not in the list of automations the chat may start', !rt.projectAutomations(PID).some((x) => x.id === queue.id) && rt.projectAutomations(PID).some((x) => x.name === 'Apply to co-ops'));
    for (let i = 0; i < 100 && rt.projectRuns(PID).find((x) => x.id === r.runId)?.items.some((x) => x.status === 'queued' || x.status === 'running'); i++) await sleep(50);
    const more = await rt.assistantApply(PID, { profileId: p.profile.id, urls: [U(9), U(7)] });
    const live = rt.projectRuns(PID).find((x) => x.id === r.runId);
    check('assistant: postings added while its run is live join that run (no second run); one already in it is not added again', more.ok && more.runId === r.runId && J(more.added) === J([U(9)]) && more.skipped.some((s) => s.url === U(7) && /queue/.test(s.why)) && live?.items.length === 3 && rt.projectRuns(PID).length === 1, J([more, live?.items.map((x) => x.url)]));
    for (let i = 0; i < 100 && rt.projectRuns(PID).find((x) => x.id === r.runId)?.items.some((x) => x.status === 'queued' || x.status === 'running'); i++) await sleep(50);
    const digest = rt.projectDigest(PID, 0);
    check('digest: the live run, and each posting that waits with why', digest.includes(`id ${r.runId}`) && (digest.match(/needs the user \(noform\)/g) || []).length === 3 && digest.length <= 1500, digest);
    check('digest: another project\'s chat is told nothing of it', rt.projectDigest('another-project', 0) === '' && rt.projectDigest('', 0) === '');
    check('runs: another project can\'t pause or stop it, nor do anything but pause, resume or stop', rt.projectRunAct('another-project', { op: 'stop', runId: r.runId }).ok === false && rt.projectRunAct(PID, { op: 'delete', runId: r.runId }).ok === false);
    check('runs: start refuses the assistant\'s queue and another project\'s automation', (await rt.projectStart(PID, queue.id)).ok === false && (await rt.projectStart('another-project', a.automation.id)).ok === false);
    const t0 = Date.now();
    check('runs: stop', rt.projectRunAct(PID, { op: 'stop', runId: r.runId }).ok === true && rt.projectRuns(PID).length === 0);
    const after = rt.projectDigest(PID, t0 - 1);
    check('digest: a run that ended since the chat\'s last message is said once', after.includes(`Ended since the last message: "${queue.name}" stopped`) && rt.projectDigest(PID, Date.now() + 1) === '', after);
    const again2 = await rt.assistantApply(PID, { profileId: p.profile.id, urls: [U(10)], fit: false });
    check('assistant: after its run ended, the next postings start a new run of the same queue (and a fit choice is kept)', again2.ok && again2.runId !== r.runId && rt.store.automations().filter((x) => x.assistant).length === 1 && rt.store.automations().find((x) => x.assistant).fit === false, J(again2));
    rt.projectRunAct(PID, { op: 'stop', runId: again2.runId });
  }

  rt.shutdown();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
  if (failures) { console.log(`\n${failures} job-run check(s) failed.`); process.exit(1); }
  console.log('\nAll job-run checks passed.');
})().catch((err) => { console.log(err.stack); process.exit(1); });
