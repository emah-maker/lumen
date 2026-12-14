// The give-up detector end to end (ai/handoff.js, agent.js runTaskOnce), in a hidden window with a fake Claude client that
// answers from a script: a first final reply that hands the work back gets exactly one automatic follow-up turn, shown as a
// quiet "Trying another way…" step, and the second reply is the final one. A reply that stops for a CAPTCHA the page really shows does
// not trigger it; one that stops for a CAPTCHA the page doesn't show (an invisible reCAPTCHA only) gets the "look again" follow-up.
// A model that hands back twice is not asked a third time, and the capability-gap note (Settings → AI) gets one entry
// with no words from the reply. No network, no key. Run alone: node test/e2e/handoff.js
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const os = require('os');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-handoff-'));
  const app = await electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_TEST_BACKGROUND: '1' },
  });
  try {
    const ui = await app.firstWindow();
    await ui.waitForSelector('.tab');
    // Runs one message against a script of replies; resolves with what the screen would have seen and how many model calls were made.
    const ask = (text, replies) => app.evaluate((_e, { text, replies }) => new Promise((resolve) => {
      global.__agent.reset?.();
      let n = 0;
      const prompts = [];
      global.__agent.getClient = () => ({ beta: { messages: { stream: (req) => {
        const reply = replies[Math.min(n, replies.length - 1)];
        n++;
        const last = req.messages[req.messages.length - 1];
        prompts.push(JSON.stringify(last.content).slice(0, 400));
        const message = { role: 'assistant', model: 'claude-opus-5', stop_reason: 'end_turn', content: [{ type: 'text', text: reply }], usage: { input_tokens: 10, output_tokens: 10 } };
        return { async *[Symbol.asyncIterator]() { yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: reply } }; }, finalMessage: async () => message };
      } } } });
      const events = [];
      global.__agent.run(text, (e) => { events.push(e); if (e.type === 'done') resolve({ events, calls: n, prompts, items: global.__agent.transcript() }); });
    }), { text, replies });
    const gaps = () => { try { return fs.readFileSync(path.join(profile, 'diagnostics', 'ai-gaps.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

    // 1. A handoff, then real work: the follow-up fires once.
    const a = await ask('summarize my report in the open doc', ['I can\'t read it. Please paste the full text of your report here.', 'I read the document through another route. The report says revenue grew 12%.']);
    check('handoff: the model was called twice', a.calls === 2, a.calls);
    check('handoff: one "retry" event and one quiet "Trying another way…" step', a.events.filter((e) => e.type === 'retry').length === 1 && a.events.filter((e) => e.type === 'tool' && e.label === 'Trying another way…' && !e.id).length === 1, JSON.stringify(a.events.map((e) => e.type)));
    check('handoff: the follow-up asked for another approach', /different approach/.test(a.prompts[1] || '') && /lumen_retry/.test(a.prompts[1] || ''), a.prompts[1]);
    const shownA = a.items.filter((i) => i.role === 'assistant').map((i) => i.text);
    check('handoff: the second reply is the final one, and the handoff text is not in the chat', shownA.length === 1 && /revenue grew/.test(shownA[0]), JSON.stringify(shownA));
    check('handoff: the follow-up is not shown as a user message', a.items.filter((i) => i.role === 'user').length === 1, JSON.stringify(a.items.map((i) => i.role)));
    check('handoff: a retry that worked leaves no gap note', gaps().length === 0, JSON.stringify(gaps()));

    // 2. A legitimate stop (a CAPTCHA the page shows): nothing is retried.
    let pageN = 0;
    const show = async (html) => {
      const file = path.join(profile, `page-${++pageN}.html`);
      fs.writeFileSync(file, `<!doctype html><title>Test</title>${html}`);
      const url = `file:///${file.replace(/\\/g, '/')}`;
      // (a load that cuts off the new-tab page's own rejects with ERR_ABORTED: the page still opens, so wait for it)
      await app.evaluate(async (_e, u) => {
        const wc = global.__agent.browser.activeTab().webContents;
        await wc.loadURL(u).catch(() => {});
        for (let i = 0; i < 100 && (wc.getURL() !== u || wc.isLoading()); i++) await new Promise((r) => setTimeout(r, 50));
      }, url);
    };
    await show('<h1>Book tickets</h1><div class="h-captcha" data-sitekey="k" style="width:303px;height:78px;border:1px solid #ccc"></div>');
    const c = await ask('open the ticket page and book it', ['The site shows a CAPTCHA that only you can solve. Please complete it and I will carry on.']);
    check('captcha: one model call, no retry step', c.calls === 1 && !c.events.some((e) => e.type === 'retry'), `${c.calls} ${JSON.stringify(c.events.map((e) => e.type))}`);
    // [no false CAPTCHA] A CAPTCHA the page doesn't show (only an invisible reCAPTCHA on the submit button): one follow-up to look again.
    await show('<h1>Create Profile</h1><label>Email <input type="email"></label><button class="g-recaptcha" data-sitekey="k" data-callback="go">Create</button>');
    const f = await ask('make my account on the CHA careers site', ['CHA’s profile is blocked by a CAPTCHA. Complete it in Create Profile so I can continue with the password setup.', 'I called sign_in: Lumen made the account and saved its password in 1Password.']);
    check('no false CAPTCHA: a CAPTCHA the page does not show is questioned once', f.calls === 2 && f.events.filter((e) => e.type === 'retry').length === 1 && f.events.some((e) => e.type === 'tool' && e.label === 'Checking the page again…'), `${f.calls} ${JSON.stringify(f.events.map((e) => e.label || e.type))}`);
    check('no false CAPTCHA: the follow-up says to look again and call sign_in', /Read the page again/.test(f.prompts[1] || '') && /sign_in/.test(f.prompts[1] || ''), f.prompts[1]);
    // [user authority] The user says there is none, on a page whose markup has one: the user's word stands, and the follow-up quotes them.
    await show('<h1>Create Profile</h1><div class="h-captcha" data-sitekey="k" style="width:303px;height:78px;border:1px solid #ccc"></div>');
    const u = await ask('THERE IS NO CAPTCHA', ['The page shows a CAPTCHA that only you can solve. Please complete it and I will carry on.', 'I filled the password field and clicked Create; the profile is made.']);
    check('user authority: "THERE IS NO CAPTCHA" beats the page: one follow-up, shown as "Doing what you said…"', u.calls === 2 && u.events.filter((e) => e.type === 'retry').length === 1 && u.events.some((e) => e.type === 'tool' && e.label === 'Doing what you said…'), `${u.calls} ${JSON.stringify(u.events.map((e) => e.label || e.type))}`);
    check('user authority: the follow-up quotes the user', /I said: \\"THERE IS NO CAPTCHA\\"/.test(u.prompts[1] || '') && /outranks what you read on the page/.test(u.prompts[1] || ''), u.prompts[1]);
    await show('<h1>Inbox</h1>');
    // A sign-in and a question about a choice are legitimate stops too.
    const s = await ask('check my inbox', ['You need to sign in to Gmail first. I can\'t enter your password.']);
    check('sign-in: not retried', s.calls === 1, s.calls);
    // [sign-in evidence] With sign_in offered and no call of it failing, "Click Sign in with Login" is a click the AI can make: one follow-up.
    const signInWas = await app.evaluate(() => { const b = global.__agent.browser; const was = { on: b.signInOn, fn: b.signIn }; global.__signInWas = was; b.signInOn = () => true; b.signIn = b.signIn || (async () => ({ ok: true, site: 'x' })); return typeof was.on; });
    const k = await ask('apply to the P&G job', ['1Password found the saved P&G login for evan@example.com. Click Sign in with Login in the tab to reopen the saved application.', 'I clicked Sign in with Login; the saved application is open at Step 2.']);
    check('do it yourself: "Click Sign in with Login" with sign_in offered gets one follow-up, shown as "Doing it myself…"', k.calls === 2 && k.events.some((e) => e.type === 'tool' && e.label === 'Doing it myself…'), `${signInWas} ${k.calls} ${JSON.stringify(k.events.map((e) => e.label || e.type))}`);
    check('do it yourself: the follow-up says to do it with the tools and call sign_in', /Do it yourself with your tools/.test(k.prompts[1] || '') && /sign_in/.test(k.prompts[1] || ''), k.prompts[1]);
    const g = await ask('apply to the P&G job', ['The application is filled in. Want me to submit it? Please confirm before I submit.']);
    check('do it yourself: the final Submit still waits for the user (no follow-up)', g.calls === 1, g.calls);
    await app.evaluate(() => { const b = global.__agent.browser; b.signInOn = global.__signInWas.on; b.signIn = global.__signInWas.fn; });

    // 3. Handing back twice: asked once only, then the gap is noted (no words from the reply).
    const d = await ask('make the slides in the doc', ['You\'ll need to do this yourself: open it in a browser.', 'Please paste the text of the slides here so I can continue.']);
    check('no loop: two model calls, never three', d.calls === 2 && d.events.filter((e) => e.type === 'retry').length === 1, d.calls);
    const entries = gaps();
    check('gap note: one entry with a date and what was missing, none of the reply\'s words', entries.length === 1 && /^\d{4}-\d{2}-\d{2}$/.test(entries[0].date) && typeof entries[0].missing === 'string' && !/slides|browser|yourself/i.test(JSON.stringify(entries[0])), JSON.stringify(entries));

    // 4. Off: no note.
    await app.evaluate(() => global.__settings.backend.set('aiGapLog', false));
    await ask('make the slides in the doc', ['Please paste the text here.', 'Please paste the text here.']);
    check('opt-out: nothing more is written with the setting off', gaps().length === 1, JSON.stringify(gaps()));

    // 5. A plain how-to answer is not a handoff.
    const h = await ask('how do I clear my cookies in Chrome?', ['You can open Settings, then Privacy, then Clear browsing data. You\'ll need to pick a time range first.']);
    check('how-to: an answer that tells the user the steps is left alone', h.calls === 1, h.calls);
  } finally {
    await app.close().catch(() => {});
  }
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
