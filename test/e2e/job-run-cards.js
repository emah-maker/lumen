// [job run cards] A background job run's live cards, in a real (invisible) window, on a local fake job site with two postings:
//   - the Job assistant hands out 2 postings (main.js projects.jobRuns apply, as job_runs does); its message in the chat gets 2 cards;
//   - each card's picture is of its posting's tab and updates while it runs (the page ticks); the card says the step it is on, the form's own
//     ("Step 2 of 3: Voluntary disclosures") when the page shows one;
//   - a posting that waits on an unknown answer is highlighted and names it; the other waits at the final Submit (At Review, unsubmitted);
//   - a click opens the posting's tab in a view over the page (link-peek.js openRun): the run's own tab, full size; Esc closes the view, the
//     tab and the run go on;
//   - Submit (approve): the card changes to Done and keeps its last picture, frozen;
//   - the project's Applications page shows the same cards; a chat drawn again (a saved reply's jobRuns) draws them again;
//   - no page errors.
// Hidden: LUMEN_TEST_BACKGROUND=1, a temp profile, no AI (no key, the CLIs hidden). LUMEN_SHOT_DIR=<dir>: PNGs of the cards for a PR.
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 15000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(150); } return v; };
const html = (title, body) => `<!doctype html><meta charset="utf-8"><title>${title}</title><style>body{font:15px system-ui;margin:24px}#tick{font:600 28px monospace}ol.steps{display:flex;gap:12px;list-style:none;padding:0}ol.steps li{padding:4px 10px;border-radius:12px;background:#eee}ol.steps li[aria-current]{background:#cde}label{display:block;margin:10px 0}</style><body>${body}<script>let n=0;setInterval(()=>{document.getElementById('tick').textContent='Saving draft '+(++n);document.body.style.background='hsl('+(n*37%360)+' 60% 96%)';},250);</script></body>`;

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 700)}`}`); };
  const root = path.join(__dirname, '..', '..');
  const syntax = require('child_process').spawnSync(process.execPath, ['--check', path.join(root, 'src', 'main.js')]);
  if (syntax.status !== 0) { console.error(String(syntax.stderr)); process.exit(1); }

  // the fake job site: /p/1 asks a question no profile answers, behind a 3-step progress list; /p/2 is a plain form
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const url = req.url.split('?')[0];
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      if (url === '/thanks') { res.end(html('Thank you', '<h1>Application received</h1><p>Thanks for applying.</p><div id="tick"></div>')); return; }
      if (url === '/p/1') {
        res.end(html('Design Engineer Co-op - Northwind | Careers', `<ol class="steps"><li>My information</li><li aria-current="step">Voluntary disclosures</li><li>Review</li></ol><h1>Design Engineer Co-op</h1><div id="tick"></div>
<form method="post" action="/thanks"><label for="first">First name *</label><input id="first" name="first" required>
<label>Email <input id="email" name="email" type="email" autocomplete="email" required></label>
<label for="auth">Are you legally authorized to work in the United States? *</label><input id="auth" name="auth" required>
<button type="submit">Submit application</button></form>`));
        return;
      }
      if (url === '/p/2') {
        res.end(html('Mechanical Co-op - Contoso | Careers', `<h1>Mechanical Co-op</h1><div id="tick"></div><form method="post" action="/thanks">
<label for="first">First name *</label><input id="first" name="first" required>
<label>Email <input id="email" name="email" type="email" autocomplete="email" required></label>
<button type="submit">Submit application</button></form>`));
        return;
      }
      res.end(html('Not found', '<p>Nothing here.</p><div id="tick"></div>'));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const U = (n) => `http://127.0.0.1:${server.address().port}/p/${n}`;

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-job-run-cards-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ jobAddon: true })); // [job add-on] on
  const missing = path.join(profile, 'no-such-cli');
  const shotDir = process.env.LUMEN_SHOT_DIR || '';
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

    // the project, its profile (no answer for the work-authorization question), and its Job assistant chat
    const prof = await rt('(r, a) => r.saveProfile(a)', { name: 'Co-op', fields: { firstName: 'Sam', email: 'sam@x.edu' } });
    const job = await api('saveProject', { name: 'Co-op 2027', template: 'job-applications', folderMode: 'none' });
    await app.evaluate((_e, [pid, profId]) => global.__chats.store().saveProject({ id: pid, name: 'Co-op 2027', profileId: profId }), [job.id, prof.profile.id]);
    // its Job assistant chat: made by the first message from the project page's box (as job-assistant.js does)
    const row = `.cp-pj-item[data-project="${job.id}"]`;
    await waitFor(() => inPage(`Boolean(document.querySelector('${row}'))`));
    const openPage = async () => { await inPage(`document.querySelector('${row} .cp-pj-name').click()`); return waitFor(() => inPage("Boolean(document.querySelector('.pjp-compose-text'))"), 15000); };
    await openPage();
    await inPage(`(() => { const t = document.querySelector('.pjp-compose-text'); t.value = 'Apply to these two co-ops.'; t.dispatchEvent(new Event('input')); document.querySelector('.pjp-composer').requestSubmit(); return true; })()`);
    const main = await waitFor(async () => { const id = await app.evaluate(() => global.__chats.id()); const p = await app.evaluate((_e, pid) => global.__chats.store().projects().find((x) => x.id === pid) || null, job.id); return id && p?.mainChat === id ? id : null; }, 15000);
    check('the project has its Job assistant chat, open', Boolean(main), JSON.stringify(main));
    await waitFor(() => inPage("Boolean(document.querySelector('#messages, .messages')) && !document.querySelector('.pjp-compose-text')"), 8000);

    // the assistant hands out two postings (job_runs apply)
    const applied = await app.evaluate(async (_e, urls) => { const j = global.__agent.browser.projects.jobRuns(global.__agent.messages); return j ? j.apply({ urls }) : null; }, [U(1), U(2)]);
    check('apply hands both postings to one run, with their ids', applied?.ok && applied.added.length === 2 && applied.items?.length === 2, JSON.stringify(applied));

    // its message in the chat: the event job_runs sends (agent.js), drawn by the chat
    await sleep(1500); // (the page's message got its answer: no AI here, so it ended at once)
    const event = { type: 'job_runs', runId: 'run-e2e', jobRunId: applied?.runId, items: applied?.items || [], text: 'Applying in the background: 2 postings.' };
    const drawn = await inPage(`(() => { beginTurn(); runId = 'run-e2e'; onAgentEvent(${JSON.stringify(event)}); return Boolean(document.querySelector('.job-cards')); })()`);
    check('the chat draws the job_runs event as a box of cards under the message', drawn === true, drawn);
    const cards = () => inPage("[...document.querySelectorAll('.job-cards .jrc-card')].map((c) => ({ item: c.dataset.item, status: c.dataset.status, gate: c.classList.contains('gate'), chip: c.querySelector('.jrc-chip').textContent, step: c.querySelector('.jrc-step').hidden ? '' : c.querySelector('.jrc-step').textContent, need: c.querySelector('.jrc-need').hidden ? '' : c.querySelector('.jrc-need').textContent, seq: Number(c.querySelector('.jrc-img').dataset.seq || 0), img: !c.querySelector('.jrc-img').hidden && (c.querySelector('.jrc-img').src || '').startsWith('data:image/jpeg') }))");
    const two = await waitFor(async () => { const c = await cards(); return c?.length === 2 && c.every((x) => x.img) ? c : null; }, 45000);
    check('2 cards, each with a live picture of its posting\'s tab', two?.length === 2, JSON.stringify(await cards()));
    const first = await cards();
    await sleep(3500);
    const later = await cards();
    const moved = (first || []).filter((c) => { const l = (later || []).find((x) => x.item === c.item); return l && l.seq > c.seq; }).length;
    check('their pictures update while the postings are open (the pages move)', moved >= 1, JSON.stringify({ first: first?.map((c) => [c.status, c.seq]), later: later?.map((c) => [c.status, c.seq]) }));

    // the gates: posting 1 waits on an unknown answer, posting 2 at the final Submit
    const gated = await waitFor(async () => { const c = await cards(); return c?.length === 2 && c.every((x) => x.gate) ? c : null; }, 60000);
    const c1 = gated?.find((c) => c.item === applied.items[0]);
    const c2 = gated?.find((c) => c.item === applied.items[1]);
    check('posting 1 waits on an unknown answer: highlighted, "Waiting on you", names the question', c1?.gate && c1.chip === 'Waiting on you' && /authorized to work/i.test(c1.need), JSON.stringify(c1));
    check('…and says the form\'s own step: "Step 2 of 3: Voluntary disclosures"', c1?.step === 'Step 2 of 3: Voluntary disclosures', JSON.stringify(c1?.step));
    check('posting 2 waits at the final Submit: highlighted, "At Review, unsubmitted", Lumen\'s step 5 of 6', c2?.gate && c2.chip === 'At Review, unsubmitted' && /^Step 5 of 6/.test(c2.step) && /final Submit/.test(c2.need), JSON.stringify(c2));
    if (shotDir) {
      fs.mkdirSync(shotDir, { recursive: true });
      const png = await app.evaluate(async (_e, r) => { const t = global.__chatPage.tabs().find((x) => x.chat); const wc = global.__chatPage.contents(t.id); const rect = await wc.executeJavaScript("(() => { const b = document.querySelector('.job-cards').getBoundingClientRect(); return { x: Math.max(0, b.x - 16), y: Math.max(0, b.y - 16), width: b.width + 32, height: b.height + 32 }; })()"); return (await wc.capturePage({ x: Math.floor(rect.x), y: Math.floor(rect.y), width: Math.ceil(rect.width), height: Math.ceil(rect.height) })).toPNG().toString('base64'); });
      fs.writeFileSync(path.join(shotDir, 'job-run-cards-chat.png'), Buffer.from(png, 'base64'));
    }

    // a click opens the posting's own tab in a view over the page; Esc closes it and the run goes on
    const tabOf = async (itemId) => (await app.evaluate((_e, [rid, iid]) => global.__automations.rt().runCards(rid)?.items.find((i) => i.id === iid)?.tabId ?? null, [applied.runId, itemId]));
    const tab1 = await tabOf(applied.items[0]);
    const front0 = await app.evaluate(() => global.__peek.front());
    await inPage(`document.querySelector('.jrc-card[data-item="${applied.items[0]}"]').click(); true`);
    const peek = await waitFor(() => app.evaluate(() => global.__peek.state()), 8000);
    const runWcId = await app.evaluate((_e, url) => _e.webContents.getAllWebContents().find((w) => w.getURL() === url)?.id ?? null, U(1));
    check('a click opens the posting\'s own running tab in a view over the page (not a new window, not on the strip)', peek && peek.webContentsId === runWcId && peek.bounds.width > 200 && /p\/1/.test(peek.url), JSON.stringify({ peek, runWcId }));
    if (shotDir) { // the window as it looks (its UI, then each view on it, bottom to top): composed into a PNG outside the test
      await sleep(600);
      const layers = await app.evaluate(async (_e) => {
        const w = _e.BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.contentView && x.webContents.getURL().endsWith('index.html'));
        const [W, H] = w.getContentSize();
        const out = [{ x: 0, y: 0, w: W, h: H, png: (await w.webContents.capturePage()).toPNG().toString('base64') }];
        for (const v of w.contentView.children) {
          if (v.getVisible && !v.getVisible()) continue;
          const b = v.getBounds();
          if (!b.width || !b.height || !v.webContents) continue;
          try { out.push({ x: b.x, y: b.y, w: b.width, h: b.height, png: (await v.webContents.capturePage()).toPNG().toString('base64') }); } catch { /* none */ }
        }
        return { W, H, layers: out };
      });
      fs.writeFileSync(path.join(shotDir, 'job-run-view-layers.json'), JSON.stringify(layers));
    }
    const strip = await ui.evaluate(() => [...document.querySelectorAll('.tab')].map((t) => t.textContent)).catch(() => []);
    check('…and its tab stays off the tab strip', !strip.some((s) => /Design Engineer|Northwind/.test(s)), JSON.stringify(strip));
    await app.evaluate((_e, id) => { const w = _e.webContents.fromId(id); w.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); w.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' }); }, runWcId);
    const closed = await waitFor(async () => (await app.evaluate(() => global.__peek.state())) === null, 5000);
    const stillRuns = await app.evaluate((_e, id) => { const r = global.__automations.rt().runCards(id); return r ? { live: r.live, tab: r.items[0].tabId, alive: !_e.webContents.getAllWebContents().every((w) => w.getURL().indexOf('/p/1') < 0) } : null; }, applied.runId);
    check('Esc closes the view; the posting\'s tab and the run go on', closed === true && stillRuns?.live && stillRuns.tab === tab1 && stillRuns.alive, JSON.stringify({ closed, stillRuns }));
    const frontAfter = await app.evaluate(() => global.__peek.front());
    check('…and Esc did not close the tab in front', Boolean(front0) && frontAfter?.id === front0.id, JSON.stringify({ front0, frontAfter }));

    // the Applications page: the same cards
    await openPage();
    const pageCards = await waitFor(() => inPage("(() => { const c = document.querySelectorAll('.jb-live-cards .jrc-card'); return c.length === 2 && [...c].every((x) => !x.querySelector('.jrc-img').hidden) ? c.length : 0; })()"), 20000);
    check('the project\'s Applications page shows the same 2 live cards', pageCards === 2, await inPage("document.querySelector('.jb-live-cards')?.innerText"));
    if (shotDir) {
      const png = await app.evaluate(async () => { const t = global.__chatPage.tabs().find((x) => x.chat); const wc = global.__chatPage.contents(t.id); const rect = await wc.executeJavaScript("(() => { const b = document.querySelector('.jb-live-cards').getBoundingClientRect(); return { x: Math.max(0, b.x - 16), y: Math.max(0, b.y - 16), width: b.width + 32, height: b.height + 32 }; })()"); return (await wc.capturePage({ x: Math.floor(rect.x), y: Math.floor(rect.y), width: Math.ceil(rect.width), height: Math.ceil(rect.height) })).toPNG().toString('base64'); });
      fs.writeFileSync(path.join(shotDir, 'job-run-cards-page.png'), Buffer.from(png, 'base64'));
    }

    // Submit posting 2 (the user said so): its card changes to Done and keeps its last picture
    const before2 = (await app.evaluate((_e, [rid, iid]) => global.__jobCards.get().state({ runs: [{ runId: rid, items: [iid] }] }).runs[0].cards[0], [applied.runId, applied.items[1]]));
    const ok = await rt('(r, a) => r.itemAct({ op: \'approve\', runId: a[0], itemId: a[1] })', [applied.runId, applied.items[1]]);
    check('Submit is accepted', ok?.ok === true, JSON.stringify(ok));
    const done2 = await waitFor(async () => { const c = await app.evaluate((_e, [rid, iid]) => global.__jobCards.get().state({ runs: [{ runId: rid, items: [iid] }] }).runs[0]?.cards[0], [applied.runId, applied.items[1]]); return c?.status === 'done' ? c : null; }, 30000);
    check('posting 2\'s status changes to Done when it finishes', done2?.status === 'done' && !done2.gate, JSON.stringify(done2 && { s: done2.status, g: done2.gate }));
    check('…and its card keeps a picture (frozen, taken as its tab closed)', Boolean(done2?.frame?.data) && done2.frame.seq >= (before2?.frame?.seq || 0), JSON.stringify(done2?.frame && { seq: done2.frame.seq, data: Boolean(done2.frame.data) }));
    const frozenSeq = done2?.frame?.seq;
    await sleep(2500);
    const still = await app.evaluate((_e, [rid, iid]) => global.__jobCards.get().state({ runs: [{ runId: rid, items: [iid] }] }).runs[0].cards[0], [applied.runId, applied.items[1]]);
    check('…which no longer changes', still?.frame?.seq === frozenSeq && !(await app.evaluate(() => global.__jobCards.get().watching())).some((k) => k.endsWith(`|${applied.items[1]}`)), JSON.stringify({ frozenSeq, now: still?.frame?.seq }));
    await api('open', main); // (back to the chat)
    await waitFor(() => inPage("!document.querySelector('.pjp-compose-text')"), 8000);

    // a chat drawn again: a saved reply that handed postings out draws their cards (its jobRuns)
    const redrawn = await inPage(`(() => { drawItems([{ role: 'assistant', text: 'Handed out.', steps: 1, jobRuns: [{ runId: ${JSON.stringify(applied.runId)}, items: ${JSON.stringify(applied.items)} }] }], [], []); return true; })()`);
    const again = await waitFor(() => inPage("document.querySelectorAll('.job-cards.restored .jrc-card').length === 2"), 15000);
    check('a saved reply\'s postings are drawn again as cards', redrawn === true && again === true, JSON.stringify({ redrawn, n: await inPage("document.querySelectorAll('.job-cards.restored .jrc-card').length") }));

    await rt('(r, id) => r.runAct({ op: \'stop\', runId: id })', applied.runId);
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
  console.log(failures ? `\n${failures} job-run-cards check(s) failed.` : '\nAll job-run-cards checks passed.');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
