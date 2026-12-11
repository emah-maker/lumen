// [job runs] A Job applications project's automation run, in a real (invisible) window, on a local fake job site:
//   - it reads the tracker first: a posting the linked Google Sheet has as applied is left out (Skip postings already done off), a
//     posting saved on the dashboard is applied to;
//   - its tabs stay off the tab strip (main.js runTabHidden, app.js aiHiddenTab) and make no tab group;
//   - the dashboard's Applying now lists the run's postings at Ready to submit with their buttons; Submit there submits it, and the
//     Saved row moves on to Applied (one row, not two) and the linked sheet is written at once;
//   - Open tab there brings a run's tab to the front, and it stays on the strip after the user leaves it;
//   - no page errors.
// Hidden: LUMEN_TEST_BACKGROUND=1, a temp profile; the sheet is a stand-in, nothing is sent anywhere.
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

  // the fake job site: /p/1, /p/2, /p/3 are postings with the same form; /thanks after Submit
  const posts = [];
  const server = http.createServer((req, res) => {
    req.resume(); // (the form's fields aren't needed: which page it came from is)
    req.on('end', () => {
      const url = req.url.split('?')[0];
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      if (req.method === 'POST') { posts.push({ url, from: req.headers.referer || '' }); res.end(html('Thanks', '<h1>Thank you for applying!</h1>')); return; }
      const n = ['1', '2', '3'].find((x) => url === `/p/${x}`); // (a constant, not the request's text, goes in the page)
      if (!n) { res.end(html('Not found', '<p>Nothing here.</p>')); return; }
      res.end(html(`ME Co-op ${n} - Company${n} | Careers`, `<h1>ME Co-op ${n}</h1><form method="post" action="/thanks">
<label for="first">First name *</label><input id="first" name="first" required>
<label for="last">Last name *</label><input id="last" name="last" required>
<label>Email <input id="email" name="email" type="email" autocomplete="email" required></label>
<button type="submit">Submit application</button></form>`));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const U = (n) => `http://127.0.0.1:${server.address().port}/p/${n}`;

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-job-runs-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ jobAddon: true })); // [job add-on] the job features on (a new profile has them off)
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
    // a stand-in Google Sheet: one tracker tab, where posting 1 was applied to. It keeps what Lumen writes (appended rows, changed
    // cells), as the real one does: a row Lumen appended is there at the next sync.
    await app.evaluate((_e, rows) => {
      const answer = (json) => ({ ok: true, status: 200, text: JSON.stringify(json) });
      global.__sheetCalls = [];
      global.__sheetRows = rows;
      global.__sheetsFake = async (target, opts = {}) => {
        global.__sheetCalls.push(target);
        if (/values:batchGet$/.test(target)) return answer({ valueRanges: [].concat(opts.query?.ranges || []).map((r) => ({ range: r, values: rows })) });
        const one = /\/values\/([^:]+)$/.exec(target);
        if (one && (!opts.method || opts.method === 'GET')) return answer({ values: rows });
        if (/:append$/.test(target)) { rows.push(...(opts.json?.values || [])); return answer({}); }
        if (/values:batchUpdate$/.test(target)) {
          for (const d of opts.json?.data || []) {
            const m = /([A-Z]+)(\d+)$/.exec(d.range);
            const c = [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
            const row = rows[Number(m[2]) - 1];
            if (row) row[c] = d.values[0][0];
          }
          return answer({});
        }
        return answer({ properties: { title: 'Co-op tracker' }, sheets: [{ properties: { title: 'tracker' } }] });
      };
    }, [['Company', 'Role', 'Status', 'Apply URL'], ['Company1', 'ME Co-op', 'Applied Nov 6', `${U(1)}?utm_source=board`]]);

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

    // the project, its tracker: the sheet (posting 1 applied) and posting 2 saved on the dashboard
    const job = await api('saveProject', { name: 'Co-op 2027', template: 'job-applications', folderMode: 'none' });
    const linked = await api('projectApplications', job.id, 'link-sheet', { url: 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit', write: true });
    const added = await api('projectApplications', job.id, 'add', { company: 'Company2', role: 'ME Co-op', url: U(2), stage: 'saved' });
    const tracker = (await api('projectApplications', job.id))?.entries || [];
    check('the tracker: posting 1 applied (from the sheet), posting 2 saved (the dashboard)', linked?.ok && added?.ok && tracker.length === 2 && tracker.some((e) => e.url.includes('/p/1') && e.stage === 'applied') && tracker.some((e) => e.url.includes('/p/2') && e.stage === 'saved'), JSON.stringify({ linked, added, tracker: tracker.map((e) => [e.url, e.stage]) }));

    const prof = await rt('(r, a) => r.saveProfile(a)', { name: 'Co-op', fields: { firstName: 'Sam', lastName: 'Lee', email: 'sam@x.edu' } });
    const made = await rt('(r, a) => r.saveAutomation(a)', { name: 'Apply to co-ops', projectId: job.id, inputs: { kind: 'urls', urls: [U(1), U(2), U(3)], skipDone: false }, profileId: prof.profile.id });
    const tabsBefore = await ui.evaluate(() => document.querySelectorAll('#tabs .tab').length);
    const groupsBefore = await ui.evaluate(() => document.querySelectorAll('#tabs .tab-group-label, #tabs .group-label').length);
    const started = await rt('(r, id) => r.start(id)', made.automation.id);
    const runOf = async () => (await rt('(r) => r.state()')).runs.find((r) => r.id === started.runId);
    const run = await waitFor(async () => { const r = await runOf(); return r && r.items.every((i) => i.status === 'review' || i.status === 'needs-you') ? r : null; }, 60000);
    check('it read the tracker: posting 1 (applied, in the sheet) is left out; 2 (saved) and 3 are applied to', JSON.stringify(run?.items.map((i) => i.url)) === JSON.stringify([U(2), U(3)]), JSON.stringify((await runOf())?.items.map((i) => [i.url, i.status])));
    check('both forms filled, waiting at Ready to submit', run?.items.every((i) => i.status === 'review'), JSON.stringify(run?.items.map((i) => [i.status, i.need, i.note])));

    // off the strip
    const runTabs = await app.evaluate((_e, id) => [...global.__automations.rt().active().get(id).tabs.values()], started.runId);
    await sleep(500);
    const strip = await ui.evaluate((ids) => ({ n: document.querySelectorAll('#tabs .tab').length, shown: ids.filter((id) => document.querySelector(`#tabs .tab[data-id="${id}"]`)), groups: document.querySelectorAll('#tabs .tab-group-label, #tabs .group-label').length }), runTabs);
    check('the run\'s two tabs are open but not on the tab strip, and no tab group was made', runTabs.length === 2 && strip.shown.length === 0 && strip.n === tabsBefore && strip.groups === groupsBefore, JSON.stringify({ runTabs, strip, tabsBefore, groupsBefore }));

    // the dashboard: Applying now
    const row = `.cp-pj-item[data-project="${job.id}"]`;
    await waitFor(() => inPage(`Boolean(document.querySelector('${row}'))`));
    await inPage(`document.querySelector('${row} .cp-pj-name').click()`);
    const panel = await waitFor(() => inPage("document.querySelectorAll('.jb-sec-runs .jb-run-item').length === 2"), 20000);
    check('the dashboard shows Applying now with the run\'s two postings', panel === true, await inPage("document.querySelector('.jb')?.innerText?.slice(0, 800)"));
    const rows = await inPage(`[...document.querySelectorAll('.jb-sec-runs .jb-run-item')].map((li) => ({ url: li.querySelector('.jb-follow-name')?.title, pill: li.querySelector('.jb-pill')?.textContent, buttons: [...li.querySelectorAll('button')].map((b) => b.textContent) }))`);
    check('each at Ready to submit with Open tab, Submit, Continue, Mark as done and Skip', rows?.length === 2 && rows.every((r) => r.pill === 'Ready to submit' && JSON.stringify(r.buttons) === JSON.stringify(['Open tab', 'Submit', 'Continue', 'Mark as done', 'Skip'])), JSON.stringify(rows));

    // Submit the saved one there
    const sheetBefore = await app.evaluate(() => global.__sheetCalls.length);
    const at = (rows || []).findIndex((r) => r.url === U(2)); // (the row's place, a number: no address is put in the page's code)
    await inPage(`document.querySelectorAll('.jb-sec-runs .jb-run-item')[${Number(at)}].querySelector('button.primary').click()`);
    const sent = await waitFor(async () => (await runOf())?.items.find((i) => i.url === U(2))?.status === 'done', 30000);
    check('Submit on the dashboard submitted posting 2 (the site got the form)', sent === true && posts.some((p) => p.url === '/thanks' && p.from.includes('/p/2')), JSON.stringify({ items: (await runOf())?.items.map((i) => [i.url, i.status, i.need]), posts }));
    const after = (await api('projectApplications', job.id))?.entries || [];
    const two = after.filter((e) => e.url.includes('/p/2'));
    check('the tracker: the Saved row moved on to Applied, one row for posting 2 (and posting 1, nothing else)', two.length === 1 && two[0].stage === 'applied' && two[0].source === 'Apply to co-ops' && after.length === 2, JSON.stringify(after.map((e) => [e.url, e.stage, e.source])));
    const wrote = await waitFor(() => app.evaluate((_e, url) => global.__sheetRows.filter((r) => r.includes(url)).map((r) => r[2]), U(2)).then((s) => (s.length === 1 && /^Applied/.test(s[0]) ? s : null)), 10000);
    check('the linked sheet was written at once: posting 2\'s one row says Applied', Boolean(wrote), JSON.stringify({ rows: await app.evaluate(() => global.__sheetRows), calls: await app.evaluate((_e, n) => global.__sheetCalls.slice(n), sheetBefore) }));
    const left = await waitFor(() => inPage("document.querySelectorAll('.jb-sec-runs .jb-run-item').length === 1 && /1 submitted/.test(document.querySelector('.jb-sec-runs').innerText)"), 10000);
    check('Applying now follows: one posting left, "1 submitted"', left === true, await inPage("document.querySelector('.jb-sec-runs')?.innerText"));

    // Open tab there
    const three = await app.evaluate((_e, id) => { const ctx = global.__automations.rt().active().get(id); const item = ctx.run.items.find((i) => i.status === 'review'); return ctx.tabs.get(item.id); }, started.runId);
    await inPage("document.querySelector('.jb-sec-runs .jb-run-item button').click()");
    const front = await waitFor(() => ui.evaluate((id) => document.querySelector(`#tabs .tab[data-id="${id}"]`)?.classList.contains('active'), three), 10000);
    check('Open tab brings posting 3\'s tab to the front, on the strip', front === true, JSON.stringify({ three, strip: await ui.evaluate(() => [...document.querySelectorAll('#tabs .tab')].map((t) => [t.dataset.id, t.className])) }));
    const first = await ui.evaluate(() => Number(document.querySelector('#tabs .tab')?.dataset.id));
    await app.evaluate((_e, id) => global.__agent.browser.switchTab(id), first);
    await sleep(600);
    const stays = await ui.evaluate((id) => Boolean(document.querySelector(`#tabs .tab[data-id="${id}"]`)) && !document.querySelector(`#tabs .tab[data-id="${id}"]`).classList.contains('active'), three);
    check('…and stays on the strip after another tab is in front (the user opened it)', stays === true, JSON.stringify(await ui.evaluate(() => [...document.querySelectorAll('#tabs .tab')].map((t) => [t.dataset.id, t.className]))));

    await rt('(r, id) => r.runAct({ op: \'stop\', runId: id })', started.runId);
    const gone = await waitFor(() => inPage("!document.querySelector('.jb-sec-runs')"), 10000);
    check('a stopped run leaves Applying now', gone === true, await inPage("document.querySelector('.jb-sec-runs')?.innerText"));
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
  console.log(failures ? `\n${failures} job-run check(s) failed.` : '\nAll job-run checks passed.');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
