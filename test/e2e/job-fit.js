// [job fit] A Job applications project's run with the fit check and tailored résumés, in a real (invisible) window, on a local fake job
// site, with a stand-in model (global.__automationsAssess: nothing is sent anywhere):
//   - a posting with a hard requirement the profile fails is skipped before anything is filled, with the model's reason, and stays out
//     of the tracker; Apply anyway puts it back, and it is filled without a second call;
//   - a posting that fits gets a tailored copy of the base .docx in the project's "Tailored résumés" folder: only the edit that keeps to
//     the facts is in it, the base is untouched, and the copy is what the form's file field gets;
//   - what the model was sent has the posting and the profile's facts but not the name, email or phone;
//   - Submit puts the copy's name on the tracker row; the run page shows the fit line, the copy and Apply anyway;
//   - an automation with both turned off makes no call, and the base résumé goes in;
//   - no page errors.
// Hidden: LUMEN_TEST_BACKGROUND=1, a temp profile.
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const word = require('../../src/word/docx');
const { docxText } = require('../../src/features/docx-text');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 15000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(150); } return v; };
const html = (title, body) => `<!doctype html><meta charset="utf-8"><title>${title}</title><body>${body}</body>`;

// The base résumé: two bullets the model may reword.
const BULLETS = ['Designed a fixture in SolidWorks that cut setup time by 30% on the assembly line.', 'Wrote Python scripts to log test data from 12 load cells and plot the results.'];
function resumeDocx() {
  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const p = (t) => `<w:p><w:pPr><w:pStyle w:val="ListBullet"/></w:pPr><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body><w:p><w:r><w:t>Sam Lee</w:t></w:r></w:p><w:p><w:r><w:t>sam@example.edu | 617-555-0100</w:t></w:r></w:p>${BULLETS.map(p).join('')}<w:sectPr/></w:body></w:document>`;
  const files = {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': doc,
  };
  return word.buildZip(Object.entries(files).map(([name, text]) => ({ name, data: Buffer.from(text, 'utf8') })));
}

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 700)}`}`); };
  const root = path.join(__dirname, '..', '..');
  const syntax = require('child_process').spawnSync(process.execPath, ['--check', path.join(root, 'src', 'main.js')]);
  if (syntax.status !== 0) { console.error(String(syntax.stderr)); process.exit(1); }

  // the fake job site: /p/1 wants US citizens, /p/2, /p/3 and /p/4 fit; each has a résumé file field; /thanks after Submit
  const posts = [];
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const url = req.url.split('?')[0];
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      if (req.method === 'POST') { posts.push({ url, from: req.headers.referer || '' }); res.end(html('Thanks', '<h1>Thank you for applying!</h1>')); return; }
      const n = ['1', '2', '3', '4'].find((x) => url === `/p/${x}`);
      if (!n) { res.end(html('Not found', '<p>Nothing here.</p>')); return; }
      const about = n === '1' ? 'Applicants must be US citizens (export control).' : 'We use SolidWorks every day on our assembly line.';
      res.end(html(`ME Co-op ${n} - Company${n} | Careers`, `<h1>ME Co-op ${n}</h1><main><p>${about}</p><p>Mechanical engineering co-op, January to June. You will design fixtures, run tests and work with the shop.</p></main>
<form method="post" action="/thanks" enctype="multipart/form-data">
<label for="first">First name *</label><input id="first" name="first" required>
<label>Email <input id="email" name="email" type="email" autocomplete="email" required></label>
<label for="cv">Resume *</label><input id="cv" name="cv" type="file" required>
<button type="submit">Submit application</button></form>`));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const U = (n) => `http://127.0.0.1:${server.address().port}/p/${n}`;

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-job-fit-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ jobAddon: true })); // [job add-on] the job features on (a new profile has them off)
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-job-fit-files-')));
  const base = path.join(work, 'Sam Lee resume.docx');
  const baseBuf = resumeDocx();
  fs.writeFileSync(base, baseBuf);
  const projectDir = path.join(work, 'Co-op 2027');
  fs.mkdirSync(projectDir);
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
    // the stand-in model: posting 1 is a skip, the others a stretch with two edits (one adds a number the bullet doesn't have)
    await app.evaluate((_e, bullets) => {
      global.__assessCalls = [];
      global.__automationsAssess = async (args) => {
        global.__assessCalls.push(args);
        if (/US citizens/.test(args.user) && !/fit check is off/.test(args.user)) return { verdict: 'skip', reasons: ['Needs US citizenship; your profile says you need sponsorship'], edits: [] };
        return { verdict: 'stretch', reasons: ['Wants a CAD course you haven\'t listed'], edits: [{ id: 1, text: 'Cut assembly-line setup time by 30% with a fixture designed in SolidWorks.' }, { id: 2, text: 'Wrote Python scripts logging 40 load cells and plotting the test data.' }] };
      };
      return bullets.length;
    }, BULLETS);

    await ui.evaluate(() => document.getElementById('open-chat-page').click());
    const inChat = (code) => app.evaluate(async (_e, c) => {
      const t = global.__chatPage.tabs().find((x) => x.chat);
      if (!t) return null;
      try { return await global.__chatPage.contents(t.id).executeJavaScript(c, true); } catch (err) { return `ERROR ${err?.message || err}`; }
    }, code);
    await waitFor(async () => (await inChat('document.readyState')) === 'complete' && (await inChat("document.body.classList.contains('cp-booting')")) === false, 20000);
    const api = (call, ...args) => inChat(`window.assistant.chats.${call}(...${JSON.stringify(args)})`);
    const rt = (code, arg) => app.evaluate((_e, [c, a]) => new Function('rt', 'arg', `return (${c})(rt, arg)`)(global.__automations.rt(), a), [code, arg]);

    const job = await api('saveProject', { name: 'Co-op 2027', template: 'job-applications', folderMode: 'existing', folder: projectDir, confirmed: true });
    check('the job project uses its folder', job?.id && fs.realpathSync(job.folder || '.') === projectDir, JSON.stringify(job));
    const prof = await rt('(r, a) => r.saveProfile(a)', { name: 'Co-op', fields: { firstName: 'Sam', lastName: 'Lee', fullName: 'Sam Lee', email: 'sam@example.edu', phone: '617-555-0100', school: 'Northeastern University', workAuth: 'Yes', sponsorship: 'Yes' }, resumePath: base });
    const made = await rt('(r, a) => r.saveAutomation(a)', { name: 'Apply to co-ops', projectId: job.id, inputs: { kind: 'urls', urls: [U(1), U(2)], skipDone: false }, profileId: prof.profile.id });
    check('a new automation has the fit check and tailoring on', made.ok && made.automation.fit === true && made.automation.tailor === true, JSON.stringify(made.automation));
    const started = await rt('(r, id) => r.start(id)', made.automation.id);
    const runOf = async () => (await rt('(r) => r.state()')).runs.find((r) => r.id === started.runId);
    const itemOf = async (n) => (await runOf())?.items.find((i) => i.url === U(n));
    const run = await waitFor(async () => { const r = await runOf(); return r && r.items.every((i) => ['review', 'needs-you', 'skipped'].includes(i.status)) ? r : null; }, 60000);
    const one = run?.items.find((i) => i.url === U(1));
    const two = run?.items.find((i) => i.url === U(2));
    check('posting 1 (US citizens only) is skipped by the fit check, with the reason', one?.status === 'skipped' && one.need === 'fit' && one.fit?.verdict === 'skip' && /citizenship/.test(one.note), JSON.stringify(one));
    check('…before anything was filled', !(one?.filled || []).length, JSON.stringify(one?.filled));
    const tracker = (await api('projectApplications', job.id))?.entries || [];
    check('a skipped posting is not in the tracker', !tracker.some((e) => e.url.includes('/p/1')), JSON.stringify(tracker.map((e) => [e.url, e.stage])));

    const copy = path.join(projectDir, 'Tailored résumés', 'Company2 - ME Co-op 2.docx');
    check('posting 2 fits (a stretch) and waits at Ready to submit', two?.status === 'review' && two.fit?.verdict === 'stretch', JSON.stringify(two));
    check('its tailored copy is in the project\'s Tailored résumés folder, named for the posting', two?.resume === copy && fs.existsSync(copy) && two.tailored === 1, JSON.stringify({ resume: two?.resume, tailored: two?.tailored, files: fs.existsSync(path.dirname(copy)) ? fs.readdirSync(path.dirname(copy)) : [] }));
    const copyText = fs.existsSync(copy) ? await docxText(fs.readFileSync(copy)) : '';
    check('only the edit that keeps to the facts is in it (the one with a new number was dropped)', /Cut assembly-line setup time by 30%/.test(copyText) && copyText.includes(BULLETS[1]) && !/40 load cells/.test(copyText), copyText);
    check('the base résumé is untouched', fs.readFileSync(base).equals(baseBuf));
    const filled = Object.fromEntries((two?.filled || []).map((f) => [f.label.replace(/\s*\*$/, ''), f.value]));
    check('the form\'s résumé field got the copy, not the base', filled.Resume === 'Company2 - ME Co-op 2.docx', JSON.stringify(filled));
    const tab2 = await app.evaluate((_e, [id, url]) => { const ctx = global.__automations.rt().active().get(id); const item = ctx.run.items.find((i) => i.url === url); return ctx.tabs.get(item.id); }, [started.runId, U(2)]);
    const onPage = await app.evaluate((_e, id) => global.__agent.browser.tabById(id).webContents.executeJavaScript("document.getElementById('cv').files[0]?.name || ''"), tab2);
    check('the page\'s file field holds the copy', onPage === 'Company2 - ME Co-op 2.docx', onPage);

    const calls = await app.evaluate(() => global.__assessCalls.map((c) => c.user));
    check('one call a posting', calls.length === 2, calls.length);
    check('the model got the posting and the profile\'s facts', calls.some((u) => /US citizens/.test(u)) && calls.every((u) => /Northeastern University/.test(u) && /Needs sponsorship: Yes/.test(u)), calls[0]?.slice(0, 600));
    check('the model never got the name, email or phone', calls.every((u) => !/Sam|Lee|sam@example|555-0100/.test(u)), calls.map((u) => u.match(/.*(Sam|Lee|sam@|555-0100).*/)?.[0]).join(' | '));

    // the run page: the fit line, the copy, Apply anyway
    await app.evaluate(() => global.__automations.open());
    const pageTab = await waitFor(() => app.evaluate(() => global.__settings.tabs().find((x) => /automations\.html/.test(x.url))?.id || null));
    const inPage = (code) => app.evaluate((_e, [id, c]) => global.__settings.contents(id).executeJavaScript(c, true), [pageTab, code]);
    await waitFor(() => inPage("document.readyState === 'complete'"));
    await inPage(`location.hash = 'run/${started.runId}'`);
    await waitFor(() => inPage("document.querySelectorAll('.card.item').length === 2"));
    const cards = await waitFor(async () => { const c = await inPage("[...document.querySelectorAll('.card.item')].map((el) => ({ status: el.dataset.status, text: el.innerText, buttons: [...el.querySelectorAll('button')].map((b) => b.textContent) }))"); return c?.length === 2 && c.every((x) => x.text) ? c : null; });
    const skipCard = cards?.find((c) => c.status === 'skipped');
    const reviewCard = cards?.find((c) => c.status === 'review');
    check('the skipped card says why and offers Apply anyway', /citizenship/.test(skipCard?.text) && /Not a fit: skipped/.test(skipCard?.text) && skipCard.buttons.includes('Apply anyway'), JSON.stringify(skipCard));
    check('the review card says it\'s a stretch, why, and which résumé it gets', /A stretch: Wants a CAD course/.test(reviewCard?.text) && /Résumé: Company2 - ME Co-op 2\.docx \(1 bullets tailored\)/.test(reviewCard?.text), JSON.stringify(reviewCard));

    // Apply anyway
    await inPage("[...document.querySelector('.card.item[data-status=\"skipped\"]').querySelectorAll('button')].find((b) => b.textContent === 'Apply anyway').click()");
    const back = await waitFor(async () => { const i = await itemOf(1); return i && i.status === 'review' ? i : null; }, 40000);
    check('Apply anyway fills posting 1 after all, with its own tailored copy', back?.status === 'review' && fs.existsSync(path.join(projectDir, 'Tailored résumés', 'Company1 - ME Co-op 1.docx')) && /Company1 - ME Co-op 1\.docx/.test(JSON.stringify(back.filled)), JSON.stringify(back));
    const calls2 = await app.evaluate(() => global.__assessCalls.length);
    check('…with one more call (for the copy) that can\'t skip it again', calls2 === 3 && back?.fit?.verdict !== 'skip', JSON.stringify({ calls2, fit: back?.fit }));

    // Submit posting 2: the tracker row names the copy
    await rt('(r, a) => r.itemAct(a)', { op: 'approve', runId: started.runId, itemId: two.id });
    await waitFor(async () => (await itemOf(2))?.status === 'done', 30000);
    const row = ((await api('projectApplications', job.id))?.entries || []).find((e) => e.url.includes('/p/2'));
    check('the submitted posting\'s tracker row names its tailored résumé', row?.stage === 'applied' && row.resume === 'Company2 - ME Co-op 2.docx', JSON.stringify(row));
    await rt('(r, id) => r.runAct({ op: \'stop\', runId: id })', started.runId);

    // both off: no call, the base goes in
    const off = await rt('(r, a) => r.saveAutomation(a)', { name: 'Plain', inputs: { kind: 'urls', urls: [U(3)], skipDone: false }, profileId: prof.profile.id, fit: false, tailor: false });
    const before = await app.evaluate(() => global.__assessCalls.length);
    const s2 = await rt('(r, id) => r.start(id)', off.automation.id);
    const run2 = await waitFor(async () => { const r = (await rt('(r) => r.state()')).runs.find((x) => x.id === s2.runId); return r && r.items[0]?.status === 'review' ? r : null; }, 40000);
    const plain = Object.fromEntries((run2?.items[0]?.filled || []).map((f) => [f.label.replace(/\s*\*$/, ''), f.value]));
    check('with both turned off: no call, and the base résumé goes in', off.automation.fit === false && off.automation.tailor === false && (await app.evaluate(() => global.__assessCalls.length)) === before && plain.Resume === 'Sam Lee resume.docx', JSON.stringify({ plain, calls: await app.evaluate(() => global.__assessCalls.length), before }));
    await rt('(r, id) => r.runAct({ op: \'stop\', runId: id })', s2.runId);

    // [base résumé] the user said to use their base résumé (kept on the profile): tailoring on, yet no copy is made and the base goes in;
    // the fit check still runs (one call, with no bullets offered)
    const tailoredDir = path.join(projectDir, 'Tailored résumés');
    const copiesBefore = fs.existsSync(tailoredDir) ? fs.readdirSync(tailoredDir).sort() : [];
    const asBase = await rt('(r, a) => r.saveProfile(a)', { ...prof.profile, resume: 'base' });
    check('the profile keeps the base-résumé choice', asBase?.ok && asBase.profile?.resume === 'base', JSON.stringify(asBase?.profile?.resume));
    const onBase = await rt('(r, a) => r.saveAutomation(a)', { name: 'Base', projectId: job.id, inputs: { kind: 'urls', urls: [U(4)], skipDone: false }, profileId: prof.profile.id });
    const before3 = await app.evaluate(() => global.__assessCalls.length);
    const s3 = await rt('(r, id) => r.start(id)', onBase.automation.id);
    const run3 = await waitFor(async () => { const r = (await rt('(r) => r.state()')).runs.find((x) => x.id === s3.runId); return r && ['review', 'needs-you', 'skipped'].includes(r.items[0]?.status) ? r : null; }, 40000);
    const four = run3?.items[0];
    const filled4 = Object.fromEntries((four?.filled || []).map((f) => [f.label.replace(/\s*\*$/, ''), f.value]));
    const calls3 = await app.evaluate((_e, n) => global.__assessCalls.slice(n).map((c) => c.user), before3);
    check('with tailoring on and the base-résumé choice: the fit check runs once, offered no bullets', onBase.automation.tailor === true && calls3.length === 1 && /\(none\)\s*$/.test(calls3[0] || ''), JSON.stringify({ tailor: onBase.automation.tailor, calls: calls3.map((u) => u.slice(-200)) }));
    check('…the base résumé goes in, and no tailored .docx is made', four?.status === 'review' && filled4.Resume === 'Sam Lee resume.docx' && !four.resume && JSON.stringify(fs.existsSync(tailoredDir) ? fs.readdirSync(tailoredDir).sort() : []) === JSON.stringify(copiesBefore), JSON.stringify({ status: four?.status, filled: filled4, resume: four?.resume, copies: fs.existsSync(tailoredDir) ? fs.readdirSync(tailoredDir) : [] }));
    const tab4 = await app.evaluate((_e, [id, url]) => { const ctx = global.__automations.rt().active().get(id); const item = ctx.run.items.find((i) => i.url === url); return ctx.tabs.get(item.id); }, [s3.runId, U(4)]);
    const onPage4 = await app.evaluate((_e, id) => global.__agent.browser.tabById(id).webContents.executeJavaScript("document.getElementById('cv').files[0]?.name || ''"), tab4);
    check('…and the page\'s file field holds the base', onPage4 === 'Sam Lee resume.docx', onPage4);
    await rt('(r, id) => r.runAct({ op: \'stop\', runId: id })', s3.runId);
    // [base résumé] in the project's chat: the user's own words are kept on the profile, and the AI's upload of a tailored résumé is refused
    // (a Workday form got "…_Resume_PG.docx" after the user said to use the base résumés); the base goes in
    await rt('(r, a) => r.saveProfile(a)', { ...prof.profile, resume: 'tailor' });
    await app.evaluate((_e, [pid, profId]) => global.__chats.store().saveProject({ id: pid, name: 'Co-op 2027', profileId: profId }), [job.id, prof.profile.id]); // (the project's About you is this profile)
    await api('newInProject', job.id);
    const resumeOf = async () => (await rt('(r) => r.state()')).profiles.find((p) => p.id === prof.profile.id)?.resume;
    const said = await app.evaluate((_e) => { const agent = global.__agent; const m = agent.messages; m.settings = { ...(m.settings || {}), ...global.__projectWorkspace.settingsFor(global.__chats.id()), model: 'claude-opus-5' }; agent.recordTyped(m, 'did I not tell you to use the base resumes', () => {}); return m.settings.projectApplications === true; });
    check('"did I not tell you to use the base resumes" in the project\'s chat saves the choice', said && (await resumeOf()) === 'base', JSON.stringify({ said, resume: await resumeOf() }));
    const formTab = await app.evaluate(async (_e, u) => { const t = global.__agent.browser.openTab(u); await new Promise((r) => { t.webContents.once('did-stop-loading', r); setTimeout(r, 5000); }); return t.id; }, U(4));
    const outline = await app.evaluate(async (_e, id) => global.__agent.inTask(id, new AbortController().signal, () => global.__agent.execute('read_page', { mode: 'compact' }), global.__agent.messages, null, { chatId: global.__chats.id(), hosts: new Set() }), formTab);
    const cvId = Number((/\[(\d+)\] file "Resume/.exec(outline) || [])[1]);
    const upload = (file) => app.evaluate(async (_e, a) => {
      const agent = global.__agent;
      const was = [agent.browser.autoApprove, agent.browser.deviceAccess];
      agent.browser.autoApprove = () => true;
      agent.browser.deviceAccess = () => true; // (files on this computer, as with Settings > AI > device access on)
      const m = agent.messages;
      const input = { element_id: a.id, paths: [a.file] };
      try { return { ok: true, out: await agent.inTask(a.tab, new AbortController().signal, async () => { await agent.ensureAllowed('upload_file', () => {}, null, { hosts: new Set(), who: 'Claude', input }); return agent.execute('upload_file', input); }, m, null, { chatId: global.__chats.id(), hosts: new Set() }) }; } catch (e) { return { ok: false, error: e.message }; } finally { [agent.browser.autoApprove, agent.browser.deviceAccess] = was; }
    }, { id: cvId, file, tab: formTab });
    const refused = await upload(copy);
    check('…then the AI\'s upload of the tailored copy is refused, naming the base file', cvId > 0 && !refused.ok && /the user said to use their base résumé/.test(refused.error) && refused.error.includes(base), JSON.stringify({ cvId, refused }));
    const ok = await upload(base);
    const onPage5 = await app.evaluate((_e, id) => global.__agent.browser.tabById(id).webContents.executeJavaScript("document.getElementById('cv').files[0]?.name || ''"), formTab);
    check('…and the base résumé goes in', ok.ok && onPage5 === 'Sam Lee resume.docx', JSON.stringify({ ok, onPage5 }));
    check('no errors in Lumen\'s window', uiErrors.length === 0, uiErrors.join(' | '));
  } catch (err) {
    failures++;
    console.log(`FAIL  ${err.stack}`);
  } finally {
    clearTimeout(watchdog);
    await app.close().catch(() => {});
    server.close();
    for (const d of [profile, work]) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 }); } catch { /* in use */ } }
  }
  console.log(failures ? `\n${failures} job-fit check(s) failed.` : '\nAll job-fit checks passed.');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
