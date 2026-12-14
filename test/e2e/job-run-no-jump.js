// [job runs stay behind] While a background job run, or the job chat's AI, works on job tabs, Lumen never changes the tab the user is on.
// Only the user's own click brings a job tab forward; watching the work is the live cards and the run view (job-run-cards.js).
// In a real (invisible) window, on a local fake job site with two postings, the user on a web page of their own:
//   - the Job assistant hands out 2 postings; the run opens, fills and parks both (one at an unknown answer, one at Submit);
//   - the job chat's AI, with the user's words asking to see it ("go to … show me"), calls switch_tab show:true on a run tab, open_tab
//     show:true, and job_runs open: none of them moves the user's tab;
//   - Submit on posting 2 runs to the end and closes its tab: still on the user's tab;
//   - all along (sampled every 100 ms) the active tab never changes;
//   - the user's own click (the dashboard's Open) still brings the posting's tab to the front.
// Hidden: LUMEN_TEST_BACKGROUND=1, a temp profile, no AI (no key, the CLIs hidden).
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

  // the fake job site: /p/1 asks a question no profile answers, /p/2 is a plain form; /mine is the user's own page
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const url = req.url.split('?')[0];
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      if (url === '/mine') { res.end(html('My notes', '<h1>The user\'s own page</h1><p>Reading this while the run works.</p>')); return; }
      if (url === '/thanks') { res.end(html('Thank you', '<h1>Application received</h1>')); return; }
      if (url === '/other') { res.end(html('Another posting', '<h1>Another posting</h1>')); return; }
      if (url === '/p/1') {
        res.end(html('Design Engineer Co-op - Northwind | Careers', `<h1>Design Engineer Co-op</h1><form method="post" action="/thanks"><label for="first">First name *</label><input id="first" name="first" required>
<label>Email <input id="email" name="email" type="email" autocomplete="email" required></label>
<label for="auth">Are you legally authorized to work in the United States? *</label><input id="auth" name="auth" required>
<button type="submit">Submit application</button></form>`));
        return;
      }
      if (url === '/p/2') {
        res.end(html('Mechanical Co-op - Contoso | Careers', `<h1>Mechanical Co-op</h1><form method="post" action="/thanks"><label for="first">First name *</label><input id="first" name="first" required>
<label>Email <input id="email" name="email" type="email" autocomplete="email" required></label>
<button type="submit">Submit application</button></form>`));
        return;
      }
      res.end(html('Not found', '<p>Nothing here.</p>'));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const U = (n) => `${base}/p/${n}`;

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-job-run-no-jump-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ jobAddon: true })); // [job add-on] on
  const missing = path.join(profile, 'no-such-cli');
  const app = await electron.launch({ args: [root], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: '', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing } });
  const watchdog = setTimeout(async () => { console.log('FAIL  watchdog: the test took longer than 4 minutes'); try { await app.close(); } catch { /* gone */ } process.exit(1); }, 240000);
  watchdog.unref();
  try {
    const ui = await app.firstWindow({ timeout: 90000 });
    await ui.waitForSelector('.tab');
    await app.evaluate(() => global.__settings.backend.set('sidebarNewChat', false));
    await ui.evaluate(() => document.getElementById('open-chat-page').click());
    const inPage = (code) => app.evaluate(async (_e, c) => {
      const t = global.__chatPage.tabs().find((x) => x.chat);
      if (!t) return null;
      try { return await global.__chatPage.contents(t.id).executeJavaScript(c, true); } catch (err) { return `ERROR ${err?.message || err}`; }
    }, code);
    await waitFor(async () => (await inPage('document.readyState')) === 'complete' && (await inPage("document.body.classList.contains('cp-booting')")) === false, 20000);
    const api = (call, ...args) => inPage(`window.assistant.chats.${call}(...${JSON.stringify(args)})`);
    const rt = (code, arg) => app.evaluate((_e, [c, a]) => new Function('rt', 'arg', `return (${c})(rt, arg)`)(global.__automations.rt(), a), [code, arg]);
    const activeId = () => app.evaluate(() => global.__chatPage.activeId());

    // the project, its profile (no answer for the work-authorization question), and its Job assistant chat (made by the project page's box)
    const prof = await rt('(r, a) => r.saveProfile(a)', { name: 'Co-op', fields: { firstName: 'Sam', email: 'sam@x.edu' } });
    const job = await api('saveProject', { name: 'Co-op 2027', template: 'job-applications', folderMode: 'none' });
    await app.evaluate((_e, [pid, profId]) => global.__chats.store().saveProject({ id: pid, name: 'Co-op 2027', profileId: profId }), [job.id, prof.profile.id]);
    const row = `.cp-pj-item[data-project="${job.id}"]`;
    await waitFor(() => inPage(`Boolean(document.querySelector('${row}'))`));
    await inPage(`document.querySelector('${row} .cp-pj-name').click()`);
    await waitFor(() => inPage("Boolean(document.querySelector('.pjp-compose-text'))"), 15000);
    await inPage(`(() => { const t = document.querySelector('.pjp-compose-text'); t.value = 'Apply to these two co-ops.'; t.dispatchEvent(new Event('input')); document.querySelector('.pjp-composer').requestSubmit(); return true; })()`);
    const main = await waitFor(async () => { const id = await app.evaluate(() => global.__chats.id()); const p = await app.evaluate((_e, pid) => global.__chats.store().projects().find((x) => x.id === pid) || null, job.id); return id && p?.mainChat === id ? id : null; }, 15000);
    check('the project has its Job assistant chat', Boolean(main), JSON.stringify(main));
    // (a run's messages carry the chat's settings, its project's among them (agent.js getOptions): as the Job assistant's run has them)
    const isJobChat = await app.evaluate((_e, id) => { const m = global.__agent.messages; const s = global.__projectWorkspace.settingsFor(id); m.settings = { ...(m.settings || {}), ...s }; return m.settings.projectJobMain === true; }, main);
    check('…and the agent\'s chat is that Job assistant chat (its settings offer job_runs)', isJobChat === true, JSON.stringify(await app.evaluate((_e, id) => Object.keys(global.__projectWorkspace.settingsFor(id)), main)));
    await sleep(1500); // (the page's message got its answer: no AI here, so it ended at once)

    // the user goes to a page of their own and stays there
    const mine = await app.evaluate((_e, u) => global.__agent.browser.openTab(u).id, `${base}/mine`);
    const onMine = await waitFor(async () => (await activeId()) === mine, 5000);
    check('the user is on their own tab', onMine === true, JSON.stringify({ mine, active: await activeId() }));
    const seen = [];
    let sampling = true;
    const sampler = (async () => { while (sampling) { try { const a = await activeId(); if (!seen.length || seen[seen.length - 1].id !== a) seen.push({ id: a, at: Date.now() }); } catch { /* closing */ } await sleep(100); } })();
    const jumps = () => seen.filter((s) => s.id !== mine);

    // the assistant hands out two postings; the run opens, fills and parks both
    const applied = await app.evaluate(async (_e, urls) => { const j = global.__agent.browser.projects.jobRuns(global.__agent.messages); return j ? j.apply({ urls }) : null; }, [U(1), U(2)]);
    check('apply hands both postings to one run', applied?.ok && applied.items?.length === 2, JSON.stringify(applied));
    const parked = await waitFor(async () => { const r = await app.evaluate((_e, id) => global.__automations.rt().runCards(id), applied.runId); return r?.items?.length === 2 && r.items.every((i) => ['needs-you', 'review'].includes(i.status) && i.tabId != null) ? r : null; }, 60000);
    check('the run opens and fills both postings in background tabs, parks them (an answer, Submit)', Boolean(parked), JSON.stringify(await app.evaluate((_e, id) => global.__automations.rt().runCards(id), applied.runId)));
    check('…and the user\'s tab stayed in front all the while', jumps().length === 0, JSON.stringify(seen));
    const runTab = parked?.items.find((i) => i.id === applied.items[0])?.tabId;

    // the job chat's AI, the user's latest words asking to see it: switch_tab show, open_tab show, job_runs open
    const aiCall = (name, input) => app.evaluate(async (_e, [n, i, tabId]) => {
      const m = global.__agent.messages;
      m.push({ role: 'user', content: 'Go to the Northwind posting and show me it.' });
      try { return { ok: true, out: String(await global.__agent.inTask(tabId, undefined, () => global.__agent.execute(n, i), m)).slice(0, 200) }; } catch (e) { return { ok: false, error: String(e?.message || e).slice(0, 200) }; } finally { m.pop(); }
    }, [name, input, mine]);
    const sw = await aiCall('switch_tab', { tab_id: runTab, show: true });
    await sleep(400);
    check('the job chat\'s switch_tab (show:true) to a run tab leaves the user on their tab', (await activeId()) === mine && jumps().length === 0, JSON.stringify({ sw, active: await activeId(), mine, seen }));
    const op = await aiCall('open_tab', { url: `${base}/other`, show: true });
    await sleep(400);
    check('the job chat\'s open_tab (show:true) opens behind the user\'s tab', op.ok && (await activeId()) === mine && jumps().length === 0, JSON.stringify({ op, active: await activeId(), mine, seen }));
    const jo = await aiCall('job_runs', { action: 'open', run_id: applied.runId, item_id: applied.items[0] });
    await sleep(400);
    check('the job chat\'s job_runs open leaves the user on their tab', (await activeId()) === mine && jumps().length === 0, JSON.stringify({ jo, active: await activeId(), mine, seen }));
    check('…and tells the AI the posting\'s card is how the user watches it', jo.ok && /card/i.test(jo.out), JSON.stringify(jo));

    // Submit on posting 2: it runs to the end and its tab closes, behind the user's tab
    const ok = await rt('(r, a) => r.itemAct({ op: \'approve\', runId: a[0], itemId: a[1] })', [applied.runId, applied.items[1]]);
    const done2 = await waitFor(async () => { const r = await app.evaluate((_e, id) => global.__automations.rt().runCards(id), applied.runId); return r?.items.find((i) => i.id === applied.items[1])?.status === 'done'; }, 30000);
    await sleep(1500); // (its tab closes after a last picture)
    check('Submit runs posting 2 to the end, and the user\'s tab stays in front', ok?.ok && done2 === true && jumps().length === 0, JSON.stringify({ ok, done2, seen }));
    sampling = false;
    await sampler;
    check('all along (sampled every 100 ms) the active tab never changed', seen.length >= 1 && jumps().length === 0, JSON.stringify(seen));

    // the user's own click (the dashboard's Open on posting 1) still brings it to the front
    const opened = await rt('(r, a) => r.itemAct({ op: \'open\', runId: a[0], itemId: a[1] })', [applied.runId, applied.items[0]]);
    const front = await waitFor(async () => (await activeId()) === runTab, 5000);
    check('the user\'s own Open still brings the posting\'s tab to the front', opened?.ok && front === true, JSON.stringify({ opened, active: await activeId(), runTab }));
    await rt('(r, id) => r.runAct({ op: \'stop\', runId: id })', applied.runId);
  } catch (err) {
    failures++;
    console.log(`FAIL  ${err.stack}`);
  } finally {
    clearTimeout(watchdog);
    await app.close().catch(() => {});
    server.close();
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 }); } catch { /* in use */ }
  }
  console.log(failures ? `\n${failures} job-run-no-jump check(s) failed.` : '\nAll job-run-no-jump checks passed.');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
