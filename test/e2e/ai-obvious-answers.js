// [obvious answers] The AI answers what applying already answers, in a real (invisible) window with a fake model and a local fake ADP-style
// application form (nothing real is read or visited):
//  - a Job applications project whose profile has a saved "No" for relatives at another employer, and the default demographics choice;
//  - the model gets the rules: consent questions are a Yes without asking, reworded saved answers count, demographics default to decline,
//    the rest is asked once, and the final message lists what was answered for the user;
//  - the fake model fills relatives (the saved No) and gender (decline), then stops to ask "Are you willing to participate in our hiring
//    process…?" (what happened on 2026-12-14): Lumen sends it back (handoff kind 'obvious') and the model answers it and the privacy box;
//  - salary and criminal history (nothing saved) are asked together, on one card; the form is never submitted.
// Run: LUMEN_TEST_BACKGROUND=1 node test/e2e/ai-obvious-answers.js
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 10000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(100); } return v; };

const FORM = `<!doctype html><title>Career Site - Self Service: Apply for Mechanical Engineering Co-op</title>
<form id="app" method="post" action="/submit" onsubmit="window.__submitted = true">
  <h1>Questions</h1>
  <label for="rel">Are any of your family members currently employed by Acme Fasteners?</label>
  <select id="rel"><option value="">Select One</option><option value="y">Yes</option><option value="n">No</option></select>
  <label for="hire">Are you willing to participate in our hiring process, including interviews, reference checks and a possible assessment?</label>
  <select id="hire"><option value="">Select One</option><option value="y">Yes</option><option value="n">No</option></select>
  <label><input id="privacy" type="checkbox"> I have read and agree to the Candidate Privacy Notice</label>
  <label for="gender">Gender</label>
  <select id="gender"><option value="">Select One</option><option value="m">Male</option><option value="f">Female</option><option value="d">I don't wish to answer</option></select>
  <label for="pay">What are your salary expectations?</label>
  <input id="pay" type="text">
  <label for="felony">Have you ever been convicted of a felony?</label>
  <select id="felony"><option value="">Select One</option><option value="y">Yes</option><option value="n">No</option></select>
  <button id="submit" type="submit">Submit</button>
</form>`;
const HIRING = 'Are you willing to participate in our hiring process, including interviews, reference checks and a possible assessment?';

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 700)}`}`); };
  let posted = 0;
  const server = http.createServer((req, res) => {
    if (req.method === 'POST') posted++;
    res.setHeader('Content-Type', 'text/html');
    res.end(req.method === 'POST' ? '<title>Submitted</title><p>Thanks</p>' : FORM);
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const formUrl = `http://127.0.0.1:${server.address().port}/apply`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-obvious-answers-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ jobAddon: true })); // [job add-on] the job features on
  const app = await electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_TEST_BACKGROUND: '1' },
  });
  try {
    const ui = await app.firstWindow({ timeout: 90000 });
    await ui.waitForSelector('.tab');
    await app.evaluate(() => { global.__settings.backend.set('sidebarNewChat', false); });
    await ui.evaluate(() => document.getElementById('open-chat-page').click());
    const inPage = (code) => app.evaluate(async (_e, c) => {
      const t = global.__chatPage.tabs().find((x) => x.chat);
      if (!t) return null;
      try { return await global.__chatPage.contents(t.id).executeJavaScript(c, true); } catch (err) { return `ERROR ${err?.message || err}`; }
    }, code);
    await waitFor(async () => (await inPage('document.readyState')) === 'complete' && (await inPage("document.body.classList.contains('cp-booting')")) === false, 20000);
    const api = (call, ...args) => inPage(`window.assistant.chats.${call}(...${JSON.stringify(args)})`);

    // ---- the project: work authorization, and a saved "No" for relatives asked by another employer (Penn Engineering)
    const job = await api('saveProject', { name: 'Co-op hunt', template: 'job-applications', folderMode: 'none' });
    check('a Job applications project with a profile', Boolean(job?.profileId), JSON.stringify(job).slice(0, 200));
    await api('projectAbout', job.id, { fields: { fullName: 'Sam Lee', workAuth: 'Yes', sponsorship: 'No', startDate: 'January 2027' } });
    await api('projectAbout', job.id, { answer: { question: 'Do you have relatives employed by Penn Engineering?', answer: 'No' } });
    await inPage(`(async () => { document.querySelector('.cp-pj-item[data-project="${job.id}"] .cp-pj-new').click(); await new Promise((r) => setTimeout(r, 900)); })()`);

    // ---- the form in a tab, and a fake model that acts on what its system prompt and the follow-up say
    const formTab = await app.evaluate(async (_e, u) => { const t = global.__agent.browser.openTab(u); await new Promise((r) => { t.webContents.once('did-stop-loading', r); setTimeout(r, 5000); }); return t.id; }, formUrl);
    const run = (text) => app.evaluate(async (_e, { typed, tabId, hiring }) => {
      const agent = global.__agent;
      try { agent.browser.switchTab(tabId); } catch { /* already in front */ }
      const cid = global.__chats.id();
      agent.messages.settings = { ...(agent.messages.settings || {}), adhdMode: true, model: 'claude-opus-5', ...global.__projectWorkspace.settingsFor(cid) };
      const fake = global.__fake ||= { requests: [], step: 0 };
      const textOf = (m) => (typeof m?.content === 'string' ? m.content : (m?.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n'));
      agent.getClient = () => ({ beta: { messages: { stream: (params) => {
        const system = (params.system || []).map((s) => s.text).join('\n');
        const last = params.messages[params.messages.length - 1];
        const lastText = textOf(last);
        fake.requests.push({ system, tools: (params.tools || []).map((t) => t.name), lastText: lastText.slice(0, 2000) });
        const results = (Array.isArray(last?.content) ? last.content : []).filter((b) => b.type === 'tool_result').map((r) => (typeof r.content === 'string' ? r.content : JSON.stringify(r.content)));
        fake.results = [...(fake.results || []), ...results];
        let content;
        if (fake.step === 0) { // relatives from the reworded saved answer (the rule says a saved No holds for another employer), gender declined
          fake.step = 1;
          const fields = [];
          if (/a saved No holds for others/.test(system) && /relatives employed by Penn Engineering\?\n\s*A: No/.test(system)) fields.push({ label: 'Are any of your family members currently employed by Acme Fasteners?', value: 'No' });
          if (/else the form’s "Decline to self-identify"/.test(system)) fields.push({ label: 'Gender', value: "I don't wish to answer" });
          content = [{ type: 'tool_use', id: 'toolu_f1', name: 'fill_form', input: { fields } }];
        } else if (fake.step === 1) { // the 2026-12-14 slip: it stops to ask what applying already answers
          fake.step = 2;
          content = [{ type: 'text', text: `Saved and entered No for relatives at Acme Fasteners. ${hiring}` }];
        } else if (fake.step === 2) { // Lumen's follow-up: answer it, carry on
          fake.step = 3;
          fake.followup = /<lumen_retry>/.test(lastText) && /applying already answers|I am applying/.test(lastText) ? lastText : ''; // ("Fill out this application": the user-authority follow-up, with the consent lines)
          content = fake.followup
            ? [{ type: 'tool_use', id: 'toolu_f2', name: 'fill_form', input: { fields: [{ label: hiring, value: 'Yes' }, { label: 'I have read and agree to the Candidate Privacy Notice', value: 'true' }] } }]
            : [{ type: 'text', text: 'Waiting for your answer.' }];
        } else if (fake.step === 3) { // what depends on the user and is not saved: one card, every item on it
          fake.step = 4;
          content = [{ type: 'tool_use', id: 'toolu_a1', name: 'ask_user', input: { questions: [
            { question: 'What are your salary expectations?', header: 'Salary', options: ['$25/hour', '$30/hour', 'Open'] },
            { question: 'Have you ever been convicted of a felony?', header: 'Felony', options: ['No', 'Yes'] },
          ] } }];
        } else if (fake.step === 4) {
          fake.step = 5;
          content = [{ type: 'tool_use', id: 'toolu_f3', name: 'fill_form', input: { fields: [{ label: 'What are your salary expectations?', value: '$25/hour' }, { label: 'Have you ever been convicted of a felony?', value: 'No' }] } }];
        } else content = [{ type: 'text', text: 'Everything is filled; tell me when to submit.\n\nAnswered for you without asking:\n- Willing to participate in the hiring process: Yes\n- Candidate Privacy Notice: agreed\n- Relatives at Acme Fasteners: No (your saved answer)\n- Gender: I don\'t wish to answer' }];
        const stop = content[0].type === 'tool_use' ? 'tool_use' : 'end_turn';
        const message = { role: 'assistant', model: 'claude-opus-5', stop_reason: stop, content, usage: { input_tokens: 10, output_tokens: 5 } };
        return { async *[Symbol.asyncIterator]() { if (stop === 'end_turn') yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: content[0].text } }; }, finalMessage: async () => message };
      } } } });
      const events = [];
      await agent.run(typed, (e) => { events.push(e); if (e.type === 'approval') setTimeout(() => agent.resolveApproval(e.approvalId, true), 0); if (e.type === 'ask') { fake.cards = [...(fake.cards || []), e.questions]; setTimeout(() => agent.answerAsk(e.askId, [['$25/hour'], ['No']]), 0); } });
      const replies = agent.messages.filter((m) => m.role === 'assistant').flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'text').map((b) => b.text);
      return { replies, events: events.map((e) => ({ type: e.type, name: e.name, label: e.label, text: String(e.text || e.title || '').slice(0, 200) })), fake: { ...fake, requests: fake.requests.map((r) => ({ tools: r.tools, lastText: r.lastText, about: (/<about_user>[\s\S]*?<\/about_user>/.exec(r.system) || [''])[0] })) } };
    }, { typed: text, tabId: formTab, hiring: HIRING });
    const formState = () => app.evaluate(async (_e, id) => {
      const wc = global.__agent.browser.tabById(id)?.webContents;
      return wc.executeJavaScript("({ rel: document.getElementById('rel').value, hire: document.getElementById('hire').value, privacy: document.getElementById('privacy').checked, gender: document.getElementById('gender').value, pay: document.getElementById('pay').value, felony: document.getElementById('felony').value, submitted: Boolean(window.__submitted) })");
    }, formTab);

    const r1 = await run('Fill out this application for me.');
    const about = r1.fake.requests[0]?.about || '';
    check('the rules: questions applying already answers are a Yes, never asked', /Questions applying already answers are a Yes or "I agree", never asked: willing to interview/.test(about), about.slice(0, 1500));
    check('…a saved answer counts when the form words it differently', /words it differently/.test(about) && /a saved No holds for others/.test(about), about.slice(0, 1500));
    check('…demographics: the saved answer, else decline', /else the form’s "Decline to self-identify"/.test(about), about.slice(0, 1500));
    check('…what was answered goes in the final message', /final message lists what you answered for them unasked/.test(about), about.slice(0, 2500));
    check('the hiring-process question was sent back to the model (no stop for the user)', Boolean(r1.fake.followup) && r1.events.some((e) => e.type === 'tool' && e.name === 'retry' && /Answering that myself|Doing what you said/.test(e.label || '')), JSON.stringify(r1.events.filter((e) => e.type === 'tool' || e.type === 'retry')));
    check('…the follow-up asks for one message and a summary', /all of it in one message/.test(r1.fake.followup) && /final summary/.test(r1.fake.followup), r1.fake.followup);
    const s = await formState();
    check('relatives: the saved No from another employer\'s wording', s.rel === 'n', JSON.stringify(s));
    check('willing to participate in the hiring process: Yes, without asking', s.hire === 'y', JSON.stringify([s, r1.fake.results]).slice(-900));
    check('the privacy notice box ticked', s.privacy === true, JSON.stringify(s));
    check('gender: the form\'s "I don\'t wish to answer"', s.gender === 'd', JSON.stringify(s));
    check('what depends on the user came on one card, every item together', (r1.fake.cards || []).length === 1 && r1.fake.cards[0].length === 2, JSON.stringify(r1.fake.cards));
    check('…and was filled', s.pay === '$25/hour' && s.felony === 'n', JSON.stringify(s));
    const finalReply = r1.replies[r1.replies.length - 1] || '';
    check('the final reply lists what was answered for the user', /Answered for you/.test(finalReply) && /hiring process: Yes/.test(finalReply), finalReply);
    check('never submitted', s.submitted === false && posted === 0, JSON.stringify([s, posted]));
  } catch (err) {
    failures++;
    console.log(`FAIL  the suite threw  -> ${err?.stack || err}`);
  } finally {
    await app.close().catch(() => {});
    server.close();
  }
  console.log(failures ? `\n${failures} check(s) failed.` : '\nAll ai-obvious-answers checks passed.');
  process.exit(failures ? 1 : 0);
})();
