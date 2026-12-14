// Automations: the part that connects automations.js (data, plans, queue) and ai/automation-page.js (the page scripts) to Lumen.
// lumen://automations (renderer/automations.html) is its screen; main.js answers that page's calls through register().
//
// A run takes the automation's items one at a time, each in a tab of its own: a background tab kept off the tab strip (main.js
// runTabHidden), listed on the run's page and the job dashboard, so the user can open any of them and take over. For each item:
//   1. the page opens; the automation's steps (a recording or a draft: macro steps, run by macro-runner.js with the AI's own
//      primitives, as a user's macro run is) lead to the form;
//   2. the page script reads the form; a sign-in, a CAPTCHA, no form, or questions with no saved answer make the item
//      "Needs you" (the tab stays open; Continue looks again). Nothing is guessed;
//   3. the profile's answers are filled in, the résumé goes into its file field (the tab's DevTools session, as upload_file does);
//   4. the item waits at Submit with what was filled (Review), unless the automation submits without asking and Lumen is in
//      Bypass permissions (automations.submitsAlone);
//   5. Submit is clicked and the page read again: done, refused (back to Needs you with the page's errors) or unclear (Needs you:
//      the user checks). Each item that ends goes into the tracker.
// While items wait for the user the run goes on with the next ones; it stops starting new ones while LIMITS.waiting wait.
// A scheduled automation starts on its routine-style schedule (routines.nextOccurrence), one timer for all of them.
//
// deps: { file, encrypt, decrypt, available, now, openTab(url) -> { id, webContents } (a background tab, kept off the tab strip: main.js runTabHidden), closeTab(id), switchTab(id),
//   tabById(id) -> { id, webContents } | null, tabLoaded(tab), runSteps(tab, steps, signal) -> { ok, text }, permissionMode() -> 'ask'|'auto'|'bypass',
//   keepTabs() -> boolean, complete({ system, user, schema }), record: { start(), stop() -> { ok, steps } }, pickFile(kind) -> path|'',
//   saveCsv(text) -> { ok, filePath }, projects() -> [{ id, name }], notify({ title, body }), changed() (the page looks again), t(key, params),
//   tracked(projectId) (a run submitted a posting of the project: its linked sheet follows), instructions(projectId) -> the project's instructions block ('' for none) }
const fs = require('fs');
const path = require('path');
const auto = require('./automations');
const page = require('../ai/automation-page');
const routines = require('./routines');

const SETTLE_MS = 600; // a page's own scripts finish drawing the form
const AFTER_SUBMIT_MS = 12000; // how long a submitted page has to answer
const MAX_SLEEP_MS = 3600000;

const DRAFT_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    kind: { type: 'string', enum: ['urls', 'search'] },
    urls: { type: 'array', items: { type: 'string' } },
    search_url: { type: 'string' },
    match: { type: 'string' },
    limit: { type: 'number' },
    schedule: { type: 'string' },
    steps: { type: 'array', items: { type: 'object', properties: { type: { type: 'string', enum: ['click', 'wait', 'scroll', 'key'] }, element_text: { type: 'string' }, seconds: { type: 'number' }, key: { type: 'string' }, direction: { type: 'string', enum: ['up', 'down'] } }, required: ['type', 'element_text', 'seconds', 'key', 'direction'], additionalProperties: false } },
  },
  required: ['name', 'kind', 'urls', 'search_url', 'match', 'limit', 'schedule', 'steps'],
  additionalProperties: false,
};
const DRAFT_SYSTEM = 'You turn a sentence into a Lumen browser automation that is run on a list of pages, for example job postings to apply to. Fields: name (2-5 words); kind "urls" (urls: the pages named) or "search" (search_url: one page that lists them, match: the words a link to one must have, limit: how many new ones a run, 10 if not said); schedule: when it repeats in plain words ("every weekday at 9am", "every 6 hours"), or "" if not said; steps: only the clicks needed on each page to reach the form (for example click "Apply"), usually none. Lumen fills the form from the user\'s saved profile and stops at Submit for review: never add typing or a Submit click. Use only addresses the user wrote. Unused fields: empty string, empty list or 0. Reply with JSON only.';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errText = (err) => String(err?.message || err || 'Something went wrong.').split('\n')[0].slice(0, 300);

function create(deps) {
  const now = deps.now || (() => Date.now());
  const store = auto.createStore({ file: deps.file, encrypt: deps.encrypt, decrypt: deps.decrypt, available: deps.available, now });
  const active = new Map(); // run id -> { run, automation, profile, tabs: Map(itemId -> tabId), work: Map(itemId -> { plan, scan, submitRef, before }), controller, busy }
  let scheduleTimer = null;
  let changeTimer = null;
  const t = (key, params) => (deps.t ? deps.t(key, params) : key);

  const changed = () => {
    if (changeTimer) return;
    changeTimer = setTimeout(() => { changeTimer = null; try { deps.changed?.(); } catch { /* the page looks again later */ } }, 60);
  };
  const save = () => { try { store.write(); } catch (err) { console.error('[lumen] could not save automations:', err.message); } };
  const tabOf = (ctx, item) => { const id = ctx.tabs.get(item.id); return id == null ? null : deps.tabById(id); };
  const wcOf = (tab) => (tab?.webContents && !tab.webContents.isDestroyed() ? tab.webContents : null);
  const inPage = async (tab, code) => {
    const wc = wcOf(tab);
    if (!wc) throw new Error(t('automations.error.tabClosed'));
    return wc.executeJavaScriptInIsolatedWorld(page.WORLD, [{ code }]);
  };

  // ---- the state the page shows
  function summary(a) {
    const run = [...active.values()].find((x) => x.automation.id === a.id)?.run || null;
    let nextRun = null;
    if (a.schedule && a.scheduleOn) nextRun = routines.nextOccurrence(a.schedule, Math.max(a.lastDue || 0, a.updatedAt || 0, now() - 1));
    return { ...a, nextRun, runningId: run && (run.state === 'running' || run.state === 'paused') ? run.id : null };
  }
  function runView(run) {
    return { ...run, counts: auto.counts(run), live: active.has(run.id), items: run.items.map((i) => ({ ...i, hasTab: active.has(run.id) && active.get(run.id).tabs.has(i.id) })) };
  }
  function state() {
    return {
      automations: store.automations().map(summary),
      profiles: store.profiles(),
      runs: [...store.runs()].reverse().map(runView),
      log: store.log().slice(-200).reverse(),
      logCount: store.log().length,
      mode: deps.permissionMode?.() || 'ask',
      keychain: Boolean(deps.available?.()),
      unreadable: store.unreadable(),
      projects: (() => { try { return (deps.projects?.() || []).map((p) => ({ id: p.id, name: p.name })); } catch { return []; } })(),
      profileKeys: auto.PROFILE_KEYS,
    };
  }

  // ---- a run
  async function start(id, { trigger = 'manual' } = {}) {
    const automation = store.automation(id);
    if (!automation) return { ok: false, error: t('automations.error.gone') };
    if ([...active.values()].some((x) => x.automation.id === id && (x.run.state === 'running' || x.run.state === 'paused'))) return { ok: false, error: t('automations.error.running') };
    const profile = store.profile(automation.profileId) || null;
    if (!profile) return { ok: false, error: t('automations.error.noProfile') };
    let items;
    const done = automation.inputs.skipDone ? auto.doneKeys(store.log()) : new Set();
    // [job runs] A project's automation reads the project's tracker first: a posting it has past Saved (from a run, a chat, the dashboard,
    // the linked sheet or an email) is never applied to again (project-templates.js trackedKeys).
    const tracked = automation.projectId ? templates().trackedKeys(applications(automation.projectId)) : new Set();
    for (const k of tracked) done.add(k);
    if (automation.inputs.kind === 'search') {
      if (!automation.inputs.searchUrl) return { ok: false, error: t('automations.error.noSearch') };
      let links;
      try { links = await searchLinks(automation); } catch (err) { return { ok: false, error: errText(err) }; }
      // [job fit] A posting the fit check skipped before is not picked again (each look costs an AI call); Apply anyway is on its run.
      const seen = new Set([...done, ...auto.fitSkippedKeys(store.log())]);
      items = auto.itemsFor(automation, { links: auto.pickLinks(links, { base: automation.inputs.searchUrl, match: automation.inputs.match, limit: automation.inputs.limit, done: seen }), done });
    } else items = auto.itemsFor(automation, { done });
    if (tracked.size) items = items.filter((i) => !tracked.has(auto.urlKey(i.url))); // (even with Skip postings already done off)
    const run = auto.newRun(automation, items, { now: now(), trigger });
    automation.lastRunAt = now();
    store.addRun(run);
    if (!items.length) { run.state = 'finished'; run.endedAt = now(); run.error = t('automations.run.nothing'); save(); changed(); return { ok: true, runId: run.id, empty: true }; }
    active.set(run.id, { run, automation, profile, tabs: new Map(), work: new Map(), controller: null, busy: false });
    save();
    changed();
    pump(run.id);
    return { ok: true, runId: run.id };
  }

  // A search page's links, read in a background tab that is closed again.
  async function searchLinks(automation) {
    const tab = deps.openTab(automation.inputs.searchUrl);
    try {
      await deps.tabLoaded(tab);
      await sleep(SETTLE_MS);
      return await inPage(tab, page.linksSource());
    } finally { try { deps.closeTab(tab.id); } catch { /* gone */ } }
  }

  function pump(runId) {
    const ctx = active.get(runId);
    if (!ctx || ctx.busy) return;
    const item = auto.nextItem(ctx.run);
    if (!item) { finishIfOver(ctx); return; }
    ctx.busy = true;
    ctx.controller = new AbortController();
    const signal = ctx.controller.signal;
    processItem(ctx, item, signal).catch((err) => fail(ctx, item, err)).finally(() => {
      ctx.busy = false;
      ctx.controller = null;
      save();
      changed();
      setTimeout(() => pump(runId), 0);
    });
  }

  function finishIfOver(ctx) {
    if (!auto.settle(ctx.run, now())) return;
    active.delete(ctx.run.id);
    save();
    changed();
    const c = auto.counts(ctx.run);
    deps.notify?.({ title: ctx.automation.name, body: t('automations.notify.finished', { done: c.done, total: c.total }) });
  }

  function fail(ctx, item, err) {
    if (auto.FINAL.has(item.status)) return;
    if (item.status === 'running' || item.status === 'needs-you') auto.moveItem(ctx.run, item.id, 'failed', { note: errText(err) }, now());
    end(ctx, item);
  }

  // An item is over: into the tracker, and its tab closed (unless the user keeps them, or it still has something to look at).
  function end(ctx, item) {
    const logged = auto.logEntry(ctx.run, item, ctx.automation, { now: now() });
    const pid = ctx.automation.projectId || '';
    // [job runs] A posting the project's tracker has as Saved moves on to Applied (one row, not two); the linked sheet then follows.
    const saved = pid && item.status === 'done' ? savedEntry(pid, item.url) : null;
    if (saved) templates().takeSubmit(saved, logged); else store.addLog(logged);
    if (pid && item.status === 'done') { try { deps.tracked?.(pid); } catch { /* the sheet catches up at its next sync */ } }
    ctx.work.delete(item.id);
    const tabId = ctx.tabs.get(item.id);
    if (tabId != null && !(deps.keepTabs?.() || item.status === 'failed')) { try { deps.closeTab(tabId); } catch { /* gone */ } ctx.tabs.delete(item.id); }
    save();
  }

  function wait(ctx, item, to, patch) {
    const before = auto.counts(ctx.run);
    if (!auto.moveItem(ctx.run, item.id, to, patch, now())) return;
    // One notification when the run starts waiting for the user, not one per item.
    if (!before.review && !before['needs-you']) deps.notify?.({ title: ctx.automation.name, body: t(to === 'review' ? 'automations.notify.review' : 'automations.notify.needs', { title: item.role || item.url }) });
  }

  async function processItem(ctx, item, signal) {
    auto.moveItem(ctx.run, item.id, 'running', { note: '' }, now());
    item.phase = 'open'; // [job run cards] the step the posting's card shows (features/job-run-cards.js PHASES)
    changed();
    const tab = deps.openTab(item.url);
    ctx.tabs.set(item.id, tab.id);
    await deps.tabLoaded(tab);
    if (signal.aborted) return;
    await assess(ctx, item, tab, signal);
    if (signal.aborted) return;
    if (item.fit?.verdict === 'skip' && !item.fitOk) { // [job fit] a hard requirement the user doesn't meet: not applied to (Apply anyway puts it back)
      auto.moveItem(ctx.run, item.id, 'skipped', { need: 'fit', note: item.fit.reasons[0] || '' }, now());
      end(ctx, item);
      return;
    }
    if (ctx.automation.steps.length) {
      item.phase = 'form'; // [job run cards]
      const r = await deps.runSteps(tab, ctx.automation.steps, signal);
      if (signal.aborted) return;
      if (!r?.ok) { wait(ctx, item, 'needs-you', { need: 'step', note: String(r?.text || '').slice(0, 300) }); return; }
      await deps.tabLoaded(tab);
    }
    await examine(ctx, item, tab, signal);
  }

  // [job fit] Once a posting, before its steps: the fit check and the tailored résumé (features/job-fit.js, one AI call). Not without
  // deps.assess, nor for an automation with both turned off, nor again for a posting it already ran on. A failure only leaves a note:
  // the base résumé goes in and the run goes on.
  async function assess(ctx, item, tab, signal) {
    const a = ctx.automation;
    if (!deps.assess || item.assessed || (a.fit === false && a.tailor === false)) return;
    const posting = await inPage(tab, page.postingSource()).catch(() => null);
    if (signal?.aborted || !posting?.text) return;
    const job = auto.jobOf({ ...posting.page, url: posting.url || item.url });
    item.role = item.role || job.role;
    item.company = item.company || job.company;
    item.note = t('automations.fit.checking');
    item.phase = 'fit'; // [job run cards]
    changed();
    try {
      const r = await require('./job-fit').assess(
        { posting, profile: ctx.profile, fit: a.fit !== false && !item.fitOk, tailor: a.tailor !== false, company: item.company, role: item.role, instructions: deps.instructions?.(a.projectId) || '' }, // [standing notes] what the user told the project's chats
        { assess: deps.assess, tailoredDir: (profile) => deps.tailoredDir?.(a.projectId, profile) || '' },
      );
      if (signal?.aborted) return;
      item.assessed = true;
      item.fit = a.fit !== false && !item.fitOk ? { verdict: r.verdict, reasons: r.reasons } : null; // (none when the check was off or the user overrode it)
      item.resume = r.resume || '';
      item.tailored = r.reused ? -1 : r.edits;
      item.note = r.note === 'not-docx' ? t('automations.fit.notDocx') : '';
    } catch (err) {
      if (signal?.aborted) return;
      item.assessed = true;
      item.fit = null;
      item.note = t('automations.fit.failed', { error: errText(err) });
    }
    changed();
  }

  // Reads the form, fills what has an answer, and moves the item to Review, Needs you, or (submitting alone) on to Submit.
  async function examine(ctx, item, tab, signal, { again = false } = {}) {
    item.phase = 'fill'; // [job run cards]
    await sleep(SETTLE_MS);
    if (signal?.aborted) return;
    let scan = await inPage(tab, page.scanSource());
    if (!scan?.fields?.length && scan?.embeds?.length && !again) {
      // The form is a job board's page inside this one (Greenhouse, Lever…): its own address is opened in the tab instead.
      const wc = wcOf(tab);
      await wc.loadURL(scan.embeds[0]).catch(() => {});
      await deps.tabLoaded(tab);
      await sleep(SETTLE_MS);
      scan = await inPage(tab, page.scanSource());
    }
    const job = auto.jobOf({ ...scan?.page, url: scan?.url || item.url });
    item.role = item.role || job.role;
    item.company = item.company || job.company;
    const profile = item.resume ? { ...ctx.profile, resumePath: item.resume } : ctx.profile; // [job fit] the posting's tailored copy, when one was made
    const plan = auto.planFill(scan?.fields || [], profile, { company: item.company, role: item.role, fileFields: scan?.fileFields || 0 });
    const blocker = auto.blockerOf(scan, plan);
    if (blocker === 'login' && await signIn(ctx, item, tab, signal)) { await examine(ctx, item, tab, signal, { again }); return; }
    if (blocker === 'noform' && ctx.made?.has(item.id)) { wait(ctx, item, 'needs-you', { need: 'verify', questions: [] }); return; } // (a new account's "check your email" page)
    if (blocker === 'login' || blocker === 'captcha' || blocker === 'noform') { wait(ctx, item, 'needs-you', { need: blocker, questions: [] }); return; }
    const text = plan.fills.filter((f) => f.kind !== 'file');
    const results = text.length ? await inPage(tab, page.fillSource(text)) : [];
    const failed = new Set((results || []).filter((r) => !r.ok).map((r) => r.ref));
    for (const f of plan.fills.filter((x) => x.kind === 'file')) {
      try { await setFile(tab, f.ref, f.value); } catch (err) { failed.add(f.ref); item.note = errText(err); }
    }
    const filled = auto.preview({ ...plan, fills: plan.fills.filter((f) => !failed.has(f.ref)) }).filter((r) => r.kind !== 'missing');
    item.filled = again ? mergeFilled(item.filled, filled) : filled;
    const missing = [...plan.unknown, ...plan.fills.filter((f) => failed.has(f.ref)).map((f) => ({ ref: f.ref, label: f.label, required: true, file: f.kind === 'file' }))];
    if (missing.length) { wait(ctx, item, 'needs-you', { need: missing.every((m) => m.file) ? 'file' : 'questions', questions: missing.map((m) => m.label).slice(0, 20) }); return; }
    const submitRef = (ctx.automation.submit ? await inPage(tab, page.findSource(ctx.automation.submit)) : '') || scan.submit?.ref || '';
    if (!submitRef) { wait(ctx, item, 'needs-you', { need: 'nosubmit', questions: [] }); return; }
    ctx.work.set(item.id, { plan, submitRef, submitText: scan.submit?.text || '' });
    if (auto.submitsAlone(ctx.automation, deps.permissionMode?.())) { await submit(ctx, item, tab); return; }
    wait(ctx, item, 'review', { need: '', questions: [] });
  }
  // [job site accounts] A sign-in page, with the profile set to "Sign in and make accounts for me" (automations.js ACCOUNTS): Lumen signs
  // in with the saved password for the site, or makes the account (deps.signIn: features/passwords.js signInFor, which keeps every
  // password to itself and answers with a word). At most two tries a page: a password the site refuses goes to the user. -> true when it
  // signed in or made the account (the page is read again), false when the item waits for the user (item.note says why).
  async function signIn(ctx, item, tab, signal) {
    if (ctx.profile?.accounts !== 'auto' || !deps.signIn || signal?.aborted) return false;
    const tries = ctx.signIns || (ctx.signIns = new Map());
    const n = tries.get(item.id) || 0;
    if (n >= 2) { item.note = t('automations.signIn.reason.again'); return false; }
    tries.set(item.id, n + 1);
    const f = ctx.profile.fields || {};
    const [first, ...rest] = String(f.fullName || '').trim().split(/\s+/);
    let r;
    try { r = await deps.signIn(tab, { email: f.email || '', firstName: f.firstName || first || '', lastName: f.lastName || rest.join(' ') }); } catch { r = null; }
    if (signal?.aborted) return false;
    if (!r?.ok) { item.note = t(`automations.signIn.reason.${auto.SIGN_IN_REASONS.includes(r?.reason) ? r.reason : 'none'}`, { site: r?.site || '', name: r?.manager || '' }); return false; }
    if (r.did === 'account-made') (ctx.made || (ctx.made = new Set())).add(item.id);
    // [password managers] where the login came from, or where the new account's password went (the connected password manager, or
    // here when it didn't take it)
    const key = r.did === 'account-made' ? (r.fellBack ? 'made.fallback' : r.savedIn === 'manager' ? 'made.manager' : 'made') : (r.from === 'manager' ? 'done.manager' : 'done');
    item.note = t(`automations.signIn.${key}`, { site: r.site, name: r.manager || '' });
    changed();
    return true;
  }
  const mergeFilled = (old, fresh) => { const by = new Map((old || []).map((r) => [r.label, r])); for (const r of fresh) by.set(r.label, r); return [...by.values()]; };

  // The résumé (or cover letter) into a file field, through the tab's DevTools session (the field is found by its ref).
  async function setFile(tab, ref, filePath) {
    if (!filePath || !fs.existsSync(filePath)) throw new Error(t('automations.error.noFile', { name: path.basename(String(filePath || '')) }));
    const wc = wcOf(tab);
    const dbg = wc.debugger;
    const attachedHere = !dbg.isAttached();
    if (attachedHere) dbg.attach('1.3');
    try {
      const { result } = await dbg.sendCommand('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(page.fileSelector(ref))})`, returnByValue: false });
      if (!result?.objectId) throw new Error(t('automations.error.fieldGone'));
      await dbg.sendCommand('DOM.setFileInputFiles', { files: [filePath], objectId: result.objectId });
      dbg.sendCommand('Runtime.releaseObject', { objectId: result.objectId }).catch(() => {});
    } finally { if (attachedHere) { try { dbg.detach(); } catch { /* gone */ } } }
  }

  async function submit(ctx, item, tab) {
    const work = ctx.work.get(item.id);
    if (!work) return;
    auto.moveItem(ctx.run, item.id, 'running', {}, now());
    item.phase = 'submit'; // [job run cards]
    changed();
    const before = await inPage(tab, page.checkSource()).catch(() => null);
    const wc = wcOf(tab);
    const navigated = new Promise((resolve) => {
      const done = () => { clearTimeout(timer); wc.removeListener('did-stop-loading', done); resolve(); };
      const timer = setTimeout(done, AFTER_SUBMIT_MS);
      wc.once('did-stop-loading', done);
    });
    const clicked = await inPage(tab, page.clickSource(work.submitRef));
    if (!clicked) { wait(ctx, item, 'needs-you', { need: 'nosubmit' }); return; }
    // The page answers by loading another page, or in place: whichever comes first, then a moment for it to draw.
    await Promise.race([navigated, (async () => { for (let i = 0; i < AFTER_SUBMIT_MS / 400; i++) { await sleep(400); const c = await inPage(tab, page.checkSource()).catch(() => null); if (auto.outcome(before, c) !== 'check') return; } })()]);
    await sleep(SETTLE_MS);
    const after = await inPage(tab, page.checkSource()).catch(() => null);
    const result = auto.outcome(before, after);
    if (result === 'done') {
      auto.moveItem(ctx.run, item.id, 'done', { submittedAt: now(), need: '', note: '' }, now());
      end(ctx, item);
      return;
    }
    if (result === 'rejected') { wait(ctx, item, 'needs-you', { need: 'rejected', questions: [...(after?.invalid || []), ...(after?.alerts || [])].slice(0, 10) }); return; }
    wait(ctx, item, 'needs-you', { need: 'check', questions: [] });
  }

  // [job runs] The job dashboard's Applying now: the live runs of the project's automations, in short. Only what the panel shows:
  // the posting, where it stands, why it waits (need, with the questions' labels) and whether its tab is still open.
  function projectRuns(projectId) {
    const pid = String(projectId ?? '');
    if (!pid) return [];
    return [...active.values()].filter((x) => x.automation.projectId === pid).map(({ run, tabs }) => ({
      id: run.id, name: run.name, state: run.state, counts: auto.counts(run),
      items: run.items.map((i) => ({ id: i.id, status: i.status, url: i.url, company: i.company, role: i.role, title: i.title, need: i.need || '', note: i.note || '', questions: (i.questions || []).slice(0, 6).map((q) => String(q?.label ?? q ?? '').slice(0, 120)), hasTab: tabs.has(i.id) })),
    }));
  }
  // [job run cards] One run as its posting cards show it (features/job-run-cards.js): live or ended (from the store), each posting with its
  // tab while the run has one open. Read only.
  function runCards(runId) {
    const ctx = active.get(String(runId ?? ''));
    const run = ctx?.run || store.runs().find((r) => r.id === String(runId ?? ''));
    if (!run) return null;
    return {
      id: run.id, name: run.name, state: run.state, live: Boolean(ctx), projectId: (ctx?.automation || store.automation(run.automationId))?.projectId || '',
      items: run.items.map((i) => ({ id: i.id, status: i.status, url: i.url, company: i.company, role: i.role, title: i.title, need: i.need || '', note: i.note || '', phase: i.phase || '', questions: (i.questions || []).slice(0, 8), tabId: ctx?.tabs.get(i.id) ?? null })),
    };
  }
  // The ids of a run's postings at these addresses (the ones the Job assistant just handed out), in that order.
  function itemIdsFor(runId, urls) {
    const run = active.get(String(runId ?? ''))?.run || store.runs().find((r) => r.id === String(runId ?? ''));
    if (!run) return [];
    const keys = (Array.isArray(urls) ? urls : []).map((u) => auto.urlKey(u));
    return keys.map((k) => run.items.find((i) => auto.urlKey(i.url) === k)?.id).filter(Boolean);
  }
  const projectRunIds = (projectId) => [...active.values()].filter((x) => projectId && x.automation.projectId === String(projectId)).map((x) => x.run.id);
  // The dashboard's buttons act on a run of the project's own automations only.
  function projectItemAct(projectId, input = {}) {
    const ctx = active.get(String(input.runId ?? ''));
    if (!ctx || !projectId || ctx.automation.projectId !== String(projectId)) return { ok: false, error: t('automations.error.notLive') };
    if (!['open', 'approve', 'continue', 'done', 'skip'].includes(input.op)) return { ok: false };
    return itemAct({ op: input.op, runId: ctx.run.id, itemId: input.itemId });
  }

  // ---- [job assistant] what the project's Job assistant chat hands out (agent.js job_runs, through main.js projects.jobRuns)
  // Postings the chat was asked to apply to go in one queue of the project's own: an automation marked `assistant` (made the first time, one per
  // project), with no recorded steps, so each posting is opened, checked and filled like any run's. Postings added while its run is live join
  // that run (one posting at a time, as always); the tracker is read first, so a posting past Saved is never applied to again.
  // -> { ok, runId, added: [urls], skipped: [{ url, why }] } | { ok: false, error }
  async function assistantApply(projectId, { profileId = '', urls = [], fit, tailor } = {}) {
    const pid = String(projectId ?? '');
    if (!pid) return { ok: false, error: t('automations.error.gone') };
    if (!store.profile(String(profileId))) return { ok: false, error: t('automations.error.noProfile') };
    const tracked = templates().trackedKeys(applications(pid));
    const seen = new Set();
    const want = [];
    const skipped = [];
    for (const raw of (Array.isArray(urls) ? urls : [urls]).slice(0, 20)) {
      const url = auto.webUrl(raw);
      if (!url) { skipped.push({ url: String(raw ?? '').slice(0, 200), why: 'not a web address' }); continue; }
      const key = auto.urlKey(url);
      if (seen.has(key)) continue;
      seen.add(key);
      if (tracked.has(key)) { skipped.push({ url, why: 'already in the tracker past Saved' }); continue; }
      want.push(url);
    }
    let automation = store.automations().find((a) => a.assistant && a.projectId === pid) || null;
    const settings = { ...(typeof fit === 'boolean' ? { fit } : {}), ...(typeof tailor === 'boolean' ? { tailor } : {}) }; // (said once, kept for the next postings)
    const live = automation ? [...active.values()].find((x) => x.automation.id === automation.id && (x.run.state === 'running' || x.run.state === 'paused')) : null;
    if (live) { // (the queue is running: the postings join it)
      const inRun = new Set(live.run.items.map((i) => auto.urlKey(i.url)));
      const fresh = want.filter((u) => { if (!inRun.has(auto.urlKey(u))) return true; skipped.push({ url: u, why: 'already in the queue' }); return false; });
      const room = Math.max(0, auto.LIMITS.items - live.run.items.length);
      for (const u of fresh.slice(room)) skipped.push({ url: u, why: 'the queue is full' });
      const items = auto.itemsFor({ inputs: { kind: 'urls', urls: fresh.slice(0, room), skipDone: false } });
      live.run.items.push(...items);
      if (live.run.state === 'running') setTimeout(() => pump(live.run.id), 0);
      save();
      changed();
      return { ok: true, runId: live.run.id, added: items.map((i) => i.url), skipped };
    }
    if (!want.length) return { ok: true, runId: '', added: [], skipped };
    const r = store.saveAutomation({ ...(automation || {}), id: automation?.id, name: automation?.name || t('automations.assistant.name'), assistant: true, projectId: pid, profileId: String(profileId), inputs: { kind: 'urls', urls: want, skipDone: false }, steps: [], ...settings });
    if (!r.ok) return r;
    automation = r.automation;
    const started = await start(automation.id, { trigger: 'assistant' });
    if (!started.ok) return started;
    const run = store.runs().find((x) => x.id === started.runId);
    return { ok: true, runId: started.runId, added: (run?.items || []).map((i) => i.url), skipped };
  }
  // The project's saved automations the chat may start (not its own queue), each with whether a run of it is live.
  function projectAutomations(projectId) {
    const pid = String(projectId ?? '');
    if (!pid) return [];
    return store.automations().filter((a) => a.projectId === pid && !a.assistant).map((a) => ({
      id: a.id, name: a.name, kind: a.inputs.kind, live: [...active.values()].some((x) => x.automation.id === a.id), schedule: a.scheduleOn ? 'on a schedule' : '',
    }));
  }
  // Start, pause, resume or stop: only a run or an automation of the project's own.
  async function projectStart(projectId, automationId) {
    const a = store.automation(String(automationId ?? ''));
    if (!a || !projectId || a.projectId !== String(projectId) || a.assistant) return { ok: false, error: t('automations.error.gone') };
    return start(a.id, { trigger: 'assistant' });
  }
  function projectRunAct(projectId, input = {}) {
    const ctx = active.get(String(input.runId ?? ''));
    if (!ctx || !projectId || ctx.automation.projectId !== String(projectId)) return { ok: false, error: t('automations.error.notLive') };
    if (!['pause', 'resume', 'stop'].includes(input.op)) return { ok: false };
    return runAct({ op: input.op, runId: ctx.run.id });
  }
  // What the chat is told at the start of each turn: the project's live runs (each posting that waits, and why) and what ended since `since`
  // (the chat's last turn). Short on purpose: it goes into every request of that chat. '' when nothing ran.
  function projectDigest(projectId, since = 0) {
    const pid = String(projectId ?? '');
    if (!pid) return '';
    const name = (i) => [i.company, i.role || i.title].filter(Boolean).join(' — ') || i.url;
    const lines = [];
    for (const { run } of [...active.values()].filter((x) => x.automation.projectId === pid)) {
      const c = auto.counts(run);
      lines.push(`Run "${run.name}" (id ${run.id}, ${run.state}): ${c.done} applied, ${c.queued + c.running} to go, ${c.review} ready to submit, ${c['needs-you']} need the user, ${c.failed + c.skipped} failed or skipped.`);
      for (const i of run.items.filter((x) => x.status === 'review' || x.status === 'needs-you').slice(0, 8)) {
        const qs = (i.questions || []).slice(0, 4).map((q) => String(q?.label ?? q ?? '').slice(0, 60)).filter(Boolean);
        const said = (i.filled || []).filter((r) => r.source === 'assumed' || r.source === 'decline').slice(0, 4).map((r) => `${String(r.label).slice(0, 50)}: ${String(r.value).slice(0, 20)}`); // [obvious answers] answered for the user, so the chat can say so
        lines.push(`- item ${i.id} ${name(i)}: ${i.status === 'review' ? 'filled, waiting for approve' : `needs the user (${i.need || 'check'})${qs.length ? `: ${qs.join('; ')}` : ''}`}${said.length ? ` (answered for the user: ${said.join('; ')})` : ''}`);
      }
    }
    const ended = store.runs().filter((r) => r.endedAt && r.endedAt > since && !active.has(r.id) && store.automation(r.automationId)?.projectId === pid).slice(-3);
    for (const r of ended) { const c = auto.counts(r); lines.push(`Ended since the last message: "${r.name}" ${r.state}, ${c.done} applied, ${c.failed} failed, ${c.skipped} skipped${r.error ? ` (${String(r.error).slice(0, 80)})` : ''}.`); }
    return lines.join('\n').slice(0, 1500);
  }

  // ---- what the user does on the run screen
  function itemAct({ op, runId, itemId } = {}) {
    const ctx = active.get(String(runId));
    const run = ctx?.run || store.runs().find((r) => r.id === String(runId));
    const item = run?.items.find((i) => i.id === String(itemId));
    if (!run || !item) return { ok: false };
    const live = Boolean(ctx);
    const tab = live ? tabOf(ctx, item) : null;
    if (op === 'open') { if (!tab) return { ok: false, error: t('automations.error.tabClosed') }; deps.switchTab(tab.id); return { ok: true }; }
    if (!live) return { ok: false, error: t('automations.error.notLive') };
    const after = () => { save(); changed(); setTimeout(() => pump(run.id), 0); };
    if (op === 'approve') {
      if (item.status !== 'review' || !tab || ctx.busy) return { ok: false };
      ctx.busy = true;
      submit(ctx, item, tab).catch((err) => fail(ctx, item, err)).finally(() => { ctx.busy = false; after(); });
      return { ok: true };
    }
    if (op === 'continue') {
      if ((item.status !== 'needs-you' && item.status !== 'review') || !tab || ctx.busy) return { ok: false };
      ctx.busy = true;
      auto.moveItem(run, item.id, 'running', { need: '', questions: [] }, now());
      examine(ctx, item, tab, null, { again: true }).catch((err) => fail(ctx, item, err)).finally(() => { ctx.busy = false; after(); });
      return { ok: true };
    }
    if (op === 'done') { // the user submitted it themselves (or it went through and Lumen couldn't tell)
      if (item.status !== 'needs-you' && item.status !== 'review') return { ok: false };
      if (!auto.moveItem(run, item.id, 'done', { submittedAt: now(), need: '', note: t('automations.note.byUser') }, now())) return { ok: false };
      end(ctx, item);
      after();
      return { ok: true };
    }
    if (op === 'skip') {
      if (item.status === 'running' && ctx.busy) ctx.controller?.abort();
      if (!auto.moveItem(run, item.id, 'skipped', {}, now())) return { ok: false };
      end(ctx, item);
      after();
      return { ok: true };
    }
    if (op === 'retry') {
      const fitSkipped = item.status === 'skipped' && item.need === 'fit';
      if (!auto.moveItem(run, item.id, 'queued', {}, now())) return { ok: false };
      if (fitSkipped) { item.fitOk = true; item.assessed = false; } // [job fit] Apply anyway: the user's call over the fit check (the copy is still made)
      if (ctx.tabs.has(item.id)) { try { deps.closeTab(ctx.tabs.get(item.id)); } catch { /* gone */ } ctx.tabs.delete(item.id); }
      after();
      return { ok: true };
    }
    return { ok: false };
  }

  function runAct({ op, runId } = {}) {
    const ctx = active.get(String(runId));
    if (!ctx) return { ok: false, error: t('automations.error.notLive') };
    if (op === 'pause') { const ok = auto.pauseRun(ctx.run); save(); changed(); return { ok }; }
    if (op === 'resume') { const ok = auto.resumeRun(ctx.run); save(); changed(); pump(ctx.run.id); return { ok }; }
    if (op === 'stop') {
      ctx.controller?.abort();
      for (const item of ctx.run.items) if (!auto.FINAL.has(item.status)) { item.status = 'stopped'; item.endedAt = now(); store.addLog(auto.logEntry(ctx.run, item, ctx.automation, { now: now() })); }
      auto.stopRun(ctx.run, now());
      if (!deps.keepTabs?.()) for (const id of ctx.tabs.values()) { try { deps.closeTab(id); } catch { /* gone */ } }
      active.delete(ctx.run.id);
      save();
      changed();
      return { ok: true };
    }
    return { ok: false };
  }

  // ---- making one: from a sentence, from a recording
  async function describe(text) {
    const sentence = String(text ?? '').trim().slice(0, 2000);
    if (!sentence) return { ok: false, error: t('automations.error.describe') };
    const fallback = auto.draftFromText(sentence);
    if (!deps.complete) return { ok: true, draft: fallback, byModel: false };
    try {
      const raw = await deps.complete({ system: DRAFT_SYSTEM, user: `Make an automation for: ${sentence}`, schema: DRAFT_SCHEMA });
      const written = new Set(auto.urlsIn(sentence).map(auto.urlKey)); // only addresses the user wrote: a model's invented one is dropped
      const keep = (u) => auto.webUrl(u) && written.has(auto.urlKey(u));
      let schedule = null;
      if (raw?.schedule) { const p = routines.parseScheduleText(String(raw.schedule)); try { schedule = p ? auto.normalizeSchedule(p.schedule, now()) : null; } catch { schedule = null; } }
      const steps = (Array.isArray(raw?.steps) ? raw.steps : []).map((s) => (s.type === 'click' ? { type: 'click', locator: { name: s.element_text, text: s.element_text } } : s.type === 'wait' ? { type: 'wait', mode: 'seconds', seconds: s.seconds || 1 } : s.type === 'key' ? { type: 'key', key: s.key } : { type: 'scroll', direction: s.direction || 'down' }));
      const draft = {
        name: String(raw?.name || fallback.name).slice(0, 80),
        description: sentence,
        inputs: auto.normalizeInputs(raw?.kind === 'search' && keep(raw.search_url) ? { kind: 'search', searchUrl: raw.search_url, match: raw.match, limit: raw.limit } : { kind: 'urls', urls: (raw?.urls || []).filter(keep) }),
        steps: auto.normalizeSteps(steps).steps || [],
        schedule: schedule || fallback.schedule,
        scheduleOn: Boolean(schedule || fallback.schedule),
        submitMode: 'review',
      };
      if (draft.inputs.kind === 'urls' && !draft.inputs.urls.length) draft.inputs = fallback.inputs;
      return { ok: true, draft, byModel: true };
    } catch {
      return { ok: true, draft: fallback, byModel: false };
    }
  }

  let recording = false;
  async function recordStart() {
    if (recording) return { ok: false, error: t('automations.error.recording') };
    const r = await deps.record.start();
    if (r?.ok) recording = true;
    return r;
  }
  async function recordStop() {
    if (!recording) return { ok: false };
    recording = false;
    const r = await deps.record.stop();
    if (!r?.ok) return r || { ok: false };
    const parts = auto.fromRecording(r.steps || []);
    return { ok: true, steps: parts.steps, submit: parts.submit, learned: parts.learned, startUrl: parts.startUrl };
  }

  // ---- schedules: one timer, for the soonest scheduled automation
  function armSchedule() {
    clearTimeout(scheduleTimer);
    scheduleTimer = null;
    if (deps.enabled && !deps.enabled()) return; // [job add-on] off: no scheduled run starts (main.js arms it again when it is turned on)
    let soonest = Infinity;
    for (const a of store.automations()) {
      if (!a.schedule || !a.scheduleOn) continue;
      const at = routines.nextOccurrence(a.schedule, Math.max(a.lastDue || 0, a.updatedAt || 0));
      if (at !== null && at < soonest) soonest = at;
    }
    if (soonest === Infinity) return;
    scheduleTimer = setTimeout(runDue, Math.min(MAX_SLEEP_MS, Math.max(1000, soonest - now())));
    scheduleTimer.unref?.();
  }
  // Every scheduled automation that is due runs once, however many of its times went by (Lumen closed, the computer asleep).
  function runDue() {
    const t0 = now();
    for (const a of store.automations()) {
      if (!a.schedule || !a.scheduleOn) continue;
      const at = routines.nextOccurrence(a.schedule, Math.max(a.lastDue || 0, a.updatedAt || 0));
      if (at === null || at > t0) continue;
      a.lastDue = t0;
      start(a.id, { trigger: 'schedule' }).catch(() => {});
    }
    save();
    armSchedule();
  }

  // ---- the page's calls
  function saveAutomation(input) {
    const r = store.saveAutomation(input);
    if (r.ok) { armSchedule(); changed(); }
    return r;
  }
  function removeAutomation(id) {
    for (const ctx of active.values()) if (ctx.automation.id === id) runAct({ op: 'stop', runId: ctx.run.id });
    const ok = store.removeAutomation(String(id));
    armSchedule();
    changed();
    return { ok };
  }
  function saveProfile(input) { const r = store.saveProfile(input); if (r.ok) changed(); return r; }
  function removeProfile(id) { const ok = store.removeProfile(String(id)); changed(); return { ok }; }
  async function exportCsv() { return deps.saveCsv(auto.toCsv(store.log())); }
  function clearLog() { store.clearLog(); changed(); return { ok: true }; }
  // [project templates] A project's applications tracker (features/project-templates.js): its own entries and its automations', the
  // ones the AI logs from a chat (the applications tool), a stage moved on, and the project's rows as CSV.
  const templates = () => require('./project-templates');
  const applications = (projectId) => templates().projectEntries(store.log(), store.automations(), projectId);
  // [job runs] The project's Saved entry for a posting, the stored one (not a copy), or null.
  function savedEntry(projectId, url) {
    const lib = templates();
    const hit = url ? lib.appliedBefore(applications(projectId).filter((e) => e.stage === 'saved'), url) : null;
    return hit ? store.log().find((e) => lib.entryKey(e) === lib.entryKey(hit)) || null : null;
  }
  function logApplication(projectId, input) {
    const r = templates().manualEntry(input, { projectId, now: now() });
    if (!r.ok) return r;
    const already = r.entry.url ? templates().appliedBefore(applications(projectId), r.entry.url) : null;
    // A posting saved for later and now applied to moves on (Saved → Applied) instead of being logged twice.
    if (already?.stage === 'saved' && r.entry.stage !== 'saved') return moveApplication(projectId, templates().entryKey(already), r.entry.stage, { resume: input?.resume });
    if (already) return { ok: false, already, error: 'That posting is in the tracker already.' };
    store.addLog(r.entry);
    save();
    changed();
    return r;
  }
  function updateApplication(projectId, input) {
    const entry = templates().updateEntry(store.log(), store.automations(), projectId, input, now());
    if (!entry) return { ok: false, error: 'No application in this project matches that.' };
    save();
    changed();
    return { ok: true, entry };
  }
  // The dashboard's drag (or a row's stage menu): one application of the project, by its key, to a stage.
  function moveApplication(projectId, key, stage, { resume, at } = {}) {
    const lib = templates();
    if (!lib.STAGES.includes(stage)) return { ok: false, error: 'Unknown stage.' };
    const mine = new Set(lib.projectEntries(store.log(), store.automations(), projectId).map(lib.entryKey));
    const entry = mine.has(String(key)) ? store.log().find((e) => lib.entryKey(e) === String(key)) : null;
    if (!entry) return { ok: false, error: 'No application in this project matches that.' };
    if (!lib.STAGES.includes(entry.stage)) entry.stage = lib.stageOf(entry); // (an automation's entry gets a stage of its own the first time it moves)
    // at: when it happened, if not now (an email's date: a rejection counts from the day it came, not the day it was applied here)
    const when = Number(at) > 0 ? Math.max(Math.min(Number(at), now()), entry.submittedAt || 0) : now();
    lib.setStage(entry, stage, when);
    const file = lib.resumeName(resume);
    if (file) entry.resume = file;
    save();
    changed();
    return { ok: true, entry };
  }
  // [project templates] A linked sheet's sync (features/job-sync.js plan()): its new rows added, the entries it moved, and what each matched
  // row says now kept on the entry (entry.sheet) for the next sync. appended: the keys of entries just written to the sheet as new rows.
  function applySheetPlan(projectId, p, { appended = [], now: at = now() } = {}) {
    const lib = templates();
    for (const e of p.add || []) store.addLog({ ...e, projectId: String(projectId) });
    const byKey = new Map(lib.projectEntries(store.log(), store.automations(), projectId).map((e) => [lib.entryKey(e), e]));
    const real = (key) => { const c = byKey.get(key); return c ? store.log().find((x) => lib.entryKey(x) === key) : null; };
    for (const m of p.moves || []) {
      const e = real(m.key);
      if (!e) continue;
      if (!lib.STAGES.includes(e.stage)) e.stage = lib.stageOf(e);
      lib.setStage(e, m.stage, m.answered && m.answered <= at ? m.answered : at); // (on the day the sheet says, when it says one)
      if (m.applied && m.stage !== 'saved' && (!e.submittedAt || e.submittedAt === at)) e.submittedAt = m.applied;
    }
    // The sheet's own days (job-sync.js plan: Date Applied, "Applied Nov 6", "Rejected Nov 4") over the ones a sync guessed.
    for (const d of p.dates || []) {
      const e = real(d.key);
      if (!e) continue;
      if (d.submittedAt === 0) { e.submittedAt = 0; delete e.respondedAt; if (Array.isArray(e.history)) e.history = e.history.filter((h) => h.stage !== 'applied'); } // (a closed row never applied to)
      else if (d.submittedAt) e.submittedAt = d.submittedAt;
      if (d.respondedAt) e.respondedAt = Math.max(d.respondedAt, e.submittedAt || 0);
    }
    for (const s of p.seen || []) { const e = real(s.key); if (e) e.sheet = { status: s.sheetStatus, row: s.row, ...(s.stage ? { stage: s.stage } : {}) }; } // (stage: what the cell was read as)
    for (const a of appended) { const e = real(a.key); if (e) e.sheet = { status: a.status, row: 0, stage: e.stage }; }
    save();
    changed();
    return { added: (p.add || []).length, moved: (p.moves || []).length };
  }
  // An email's suggestion applied: the entry it matched moved on, or a new application (company from the email).
  function applyEmail(projectId, s) {
    if (s?.key) return moveApplication(projectId, s.key, s.stage, { at: s.at });
    const r = templates().manualEntry({ company: s?.company, role: s?.role, stage: s?.stage, from: 'email', note: s?.subject ? `Email: ${s.subject}` : '' }, { projectId, now: now() });
    if (!r.ok) return r;
    if (s.at && r.entry.stage !== 'saved') { r.entry.submittedAt = r.entry.at = Math.min(Number(s.at) || now(), now()); r.entry.history = [{ stage: r.entry.stage, at: r.entry.submittedAt }]; if (r.entry.respondedAt) r.entry.respondedAt = r.entry.submittedAt; }
    store.addLog(r.entry);
    save();
    changed();
    return r;
  }
  async function exportProjectCsv(projectId) { return deps.saveCsv(auto.toCsv(applications(projectId).map((e) => ({ ...e, status: e.stage })))); } // (the Status column says where each one stands)

  function init() { store.load(); armSchedule(); }
  function shutdown() {
    clearTimeout(scheduleTimer);
    for (const ctx of active.values()) { ctx.controller?.abort(); auto.stopRun(ctx.run, now()); }
    active.clear();
    save();
  }

  return {
    init, shutdown, state, start, itemAct, runAct, describe, recordStart, recordStop, saveAutomation, removeAutomation, saveProfile, removeProfile, exportCsv, clearLog,
    applications, logApplication, updateApplication, moveApplication, applySheetPlan, applyEmail, exportProjectCsv, // [project templates]
    projectRuns, projectItemAct, // [job runs] the job dashboard's Applying now
    runCards, itemIdsFor, projectRunIds, // [job run cards] the live cards of each posting (features/job-run-cards.js)
    assistantApply, projectAutomations, projectStart, projectRunAct, projectDigest, // [job assistant] the project's Job assistant chat (job_runs)
    profile: (id) => store.profile(String(id ?? '')),
    pickFile: (kind) => deps.pickFile(kind), runDue, armSchedule,
    // Test hooks (test/e2e/automations.js): nothing in the app itself uses these.
    store, active: () => active, scheduleTimer: () => scheduleTimer,
  };
}

// The page's channels (main.js checks each call came from the lumen://automations tab).
const CHANNELS = ['automations:state', 'automations:save', 'automations:delete', 'automations:run', 'automations:run-act', 'automations:item', 'automations:describe', 'automations:record-start', 'automations:record-stop', 'automations:profile-save', 'automations:profile-delete', 'automations:pick-file', 'automations:export', 'automations:clear-log', 'automations:addon-on'];

module.exports = { create, CHANNELS, DRAFT_SCHEMA };
