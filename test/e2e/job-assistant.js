// [job assistant] A Job applications project's Job assistant, in a real (invisible) window, on a local fake job site:
//   - the project page's box says it talks to the Job assistant; sending from it makes the project's main chat, and that chat gets the
//     job_runs tool (projectJobMain) and the assistant's instructions; a second message from the page goes to the same chat, not a new one;
//   - the chat's runs (main.js projects.jobRuns): apply hands postings to a background run, which the dashboard's Applying now shows, and
//     the chat is told where it stands; a posting already applied to is not handed out;
//   - another chat of the project (New chat) gets none of it; with the add-on off the box starts chats again;
//   - no page errors.
// Hidden: LUMEN_TEST_BACKGROUND=1, a temp profile, no AI (no key, the CLIs hidden): nothing is sent anywhere.
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 15000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(150); } return v; };
const html = (title, body) => `<!doctype html><meta charset="utf-8"><title>${title}</title><body>${body}</body>`;

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 700)}`}`); };
  const root = path.join(__dirname, '..', '..');
  const syntax = require('child_process').spawnSync(process.execPath, ['--check', path.join(root, 'src', 'main.js')]);
  if (syntax.status !== 0) { console.error(String(syntax.stderr)); process.exit(1); }

  // the fake job site: /p/1 and /p/2 are postings with the same form
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const url = req.url.split('?')[0];
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      const n = ['1', '2'].find((x) => url === `/p/${x}`);
      if (!n) { res.end(html('Not found', '<p>Nothing here.</p>')); return; }
      res.end(html(`ME Co-op ${n} - Company${n} | Careers`, `<h1>ME Co-op ${n}</h1><form method="post" action="/thanks">
<label for="first">First name *</label><input id="first" name="first" required>
<label>Email <input id="email" name="email" type="email" autocomplete="email" required></label>
<button type="submit">Submit application</button></form>`));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const U = (n) => `http://127.0.0.1:${server.address().port}/p/${n}`;

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-job-assistant-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ jobAddon: true })); // [job add-on] on
  const missing = path.join(profile, 'no-such-cli');
  const app = await electron.launch({ args: [root], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: '', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing } });
  const watchdog = setTimeout(async () => { console.log('FAIL  watchdog: the test took longer than 4 minutes'); try { await app.close(); } catch { /* gone */ } process.exit(1); }, 240000);
  watchdog.unref();
  try {
    const ui = await app.firstWindow({ timeout: 90000 });
    const uiErrors = [];
    ui.on('pageerror', (e) => uiErrors.push(e.message));
    await ui.waitForSelector('.tab');
    await app.evaluate(() => global.__settings.backend.set('sidebarNewChat', false));
    await ui.evaluate(() => document.getElementById('open-chat-page').click());
    const inPage = (code) => app.evaluate(async (_e, c) => {
      const t = global.__chatPage.tabs().find((x) => x.chat);
      if (!t) return null;
      try { return await global.__chatPage.contents(t.id).executeJavaScript(c, true); } catch (err) { return `ERROR ${err?.message || err}`; }
    }, code);
    await waitFor(async () => (await inPage('document.readyState')) === 'complete' && (await inPage("document.body.classList.contains('cp-booting')")) === false, 20000);
    await app.evaluate(() => { const t = global.__chatPage.tabs().find((x) => x.chat); global.__jobErrors = []; global.__chatPage.contents(t.id).on('console-message', (e) => { if (e.level === 'error' || e.level === 3) global.__jobErrors.push(String(e.message).slice(0, 200)); }); });
    const api = (call, ...args) => inPage(`window.assistant.chats.${call}(...${JSON.stringify(args)})`);
    const rt = (code, arg) => app.evaluate((_e, [c, a]) => new Function('rt', 'arg', `return (${c})(rt, arg)`)(global.__automations.rt(), a), [code, arg]);
    const chatNow = () => app.evaluate(() => global.__chats.id());
    const projectNow = (id) => app.evaluate((_e, pid) => global.__chats.store().projects().find((p) => p.id === pid) || null, id);

    // the project, with its profile; posting 1 already applied to (from a chat)
    const prof = await rt('(r, a) => r.saveProfile(a)', { name: 'Co-op', fields: { firstName: 'Sam', email: 'sam@x.edu' } });
    const job = await api('saveProject', { name: 'Co-op 2027', template: 'job-applications', folderMode: 'none' });
    await app.evaluate((_e, [pid, profId]) => global.__chats.store().saveProject({ id: pid, name: 'Co-op 2027', profileId: profId }), [job.id, prof.profile.id]);
    await api('projectApplications', job.id, 'add', { company: 'Company1', role: 'ME Co-op', url: U(1), stage: 'applied' });

    // the project page: its box talks to the Job assistant
    const row = `.cp-pj-item[data-project="${job.id}"]`;
    await waitFor(() => inPage(`Boolean(document.querySelector('${row}'))`));
    const openPage = async () => { await inPage(`document.querySelector('${row} .cp-pj-name').click()`); return waitFor(() => inPage("Boolean(document.querySelector('.pjp-compose-text'))"), 15000); };
    await openPage();
    const box = await inPage("(() => { const t = document.querySelector('.pjp-compose-text'); return { placeholder: t.placeholder, go: document.querySelector('.pjp-go').getAttribute('aria-label') }; })()");
    check('the page\'s box says it talks to the Job assistant', /Job assistant/.test(box?.placeholder) && /Job assistant/.test(box?.go), JSON.stringify(box));
    const send = (text) => inPage(`(() => { const t = document.querySelector('.pjp-compose-text'); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input')); document.querySelector('.pjp-composer').requestSubmit(); return true; })()`);
    await send('Apply to the co-ops I paste next.');
    const first = await waitFor(async () => { const id = await chatNow(); const p = await projectNow(job.id); return id && p?.mainChat === id ? id : null; }, 15000);
    check('sending from the box made the project\'s main chat (the chat now open)', Boolean(first), JSON.stringify({ chat: await chatNow(), project: await projectNow(job.id) }));
    const settings = await app.evaluate((_e, id) => global.__projectWorkspace.settingsFor(id), first);
    check('…and that chat gets job_runs and the assistant\'s instructions', settings?.projectJobMain === true && settings.projectApplications === true && /<job_assistant>/.test(settings.projectInstructions || ''), JSON.stringify({ jobMain: settings?.projectJobMain, apps: settings?.projectApplications, block: /<job_assistant>/.test(settings?.projectInstructions || '') }));

    // a second message from the page goes to the same chat
    await openPage();
    await send('How is it going?');
    await sleep(1500);
    const second = await chatNow();
    check('a second message from the page goes to the same chat, not a new one', second === first && (await projectNow(job.id))?.mainChat === first, JSON.stringify({ first, second }));

    // the chat's runs: apply, as job_runs does it
    const applied = await app.evaluate(async (_e, urls) => { const j = global.__agent.browser.projects.jobRuns(global.__agent.messages); return j ? j.apply({ urls }) : null; }, [U(1), U(2)]);
    check('apply: posting 2 is handed to a background run; posting 1 (already applied to) is not', applied?.ok && JSON.stringify(applied.added) === JSON.stringify([U(2)]) && applied.skipped.some((s) => s.url === U(1)), JSON.stringify(applied));
    const runOf = async () => (await rt('(r) => r.state()')).runs.find((r) => r.id === applied?.runId);
    const waiting = await waitFor(async () => { const r = await runOf(); return r && r.items.every((i) => i.status === 'review' || i.status === 'needs-you') ? r : null; }, 60000);
    check('the run filled posting 2 and waits at Ready to submit (nothing is submitted by itself)', waiting?.items.length === 1 && waiting.items[0].status === 'review', JSON.stringify((await runOf())?.items.map((i) => [i.url, i.status, i.need])));
    const digest = await app.evaluate(() => global.__agent.browser.projects.jobRuns(global.__agent.messages)?.digest(0) || '');
    check('the chat is told where it stands: the run, and the posting waiting for the go-ahead', digest.includes(`id ${applied?.runId}`) && /filled, waiting for approve/.test(digest), digest);
    await openPage();
    const panel = await waitFor(() => inPage("document.querySelectorAll('.jb-sec-runs .jb-run-item').length === 1"), 20000);
    check('the dashboard\'s Applying now shows the assistant\'s run', panel === true, await inPage("document.querySelector('.jb-sec-runs')?.innerText"));

    // another chat of the project gets none of it
    const other = await api('newInProject', job.id);
    const otherSettings = await app.evaluate((_e, id) => global.__projectWorkspace.settingsFor(id), other?.id);
    const otherRuns = await app.evaluate(() => Boolean(global.__agent.browser.projects.jobRuns(global.__agent.messages)));
    check('another chat of the project (New chat): no job_runs, no assistant instructions', other?.id && other.id !== first && !otherSettings?.projectJobMain && !/<job_assistant>/.test(otherSettings?.projectInstructions || '') && otherSettings?.projectApplications === true && otherRuns === false, JSON.stringify({ other: other?.id, jobMain: otherSettings?.projectJobMain, otherRuns }));
    check('…and the project\'s main chat is still the first one', (await projectNow(job.id))?.mainChat === first);

    // the add-on off: the box starts chats again
    await app.evaluate(() => global.__settings.backend.set('jobAddon', false));
    await sleep(300);
    const offSettings = await app.evaluate((_e, id) => global.__projectWorkspace.settingsFor(id), first);
    check('add-on off: the main chat has no job_runs', !offSettings?.projectJobMain, JSON.stringify(offSettings?.projectJobMain));
    const offId = await api('jobAssistant', job.id);
    check('add-on off: the page gets no Job assistant to talk to', offId === null, JSON.stringify(offId));

    await rt('(r, id) => r.runAct({ op: \'stop\', runId: id })', applied?.runId);
    const errors = [...uiErrors, ...(await app.evaluate(() => global.__jobErrors || []))];
    check('no errors in Lumen\'s window or on the page', errors.length === 0, errors.join(' | '));
  } catch (err) {
    failures++;
    console.log(`FAIL  ${err.stack}`);
  } finally {
    clearTimeout(watchdog);
    await app.close().catch(() => {});
    server.close();
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 }); } catch { /* in use */ }
  }
  console.log(failures ? `\n${failures} job-assistant check(s) failed.` : '\nAll job-assistant checks passed.');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
