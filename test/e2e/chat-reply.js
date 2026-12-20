// [reply] Reply to one message in the sidebar chat, with a fake model and invisible windows (LUMEN_TEST_BACKGROUND=1): Reply on an AI
// reply puts its quote above the box (Esc lets go), the sent message shows the quote and the model's request carries
// "Replying to your earlier message: …", a click on the quote flashes the original, a selection is quoted on its own (right-click → Reply),
// R on a focused message starts one, and after a reload of the window the quote is still on the message.
// LUMEN_SHOT=<folder>: also saves a picture of the sidebar with the quote (for the PR).
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const os = require('os');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 10000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await Promise.resolve(fn()).catch(() => null); if (v) return v; await sleep(80); } return v; };

const FIRST_REPLY = 'The museum opens at 9 am on weekdays and closes at 6 pm. Tickets are cheaper online.';
// The fake model answers in turn and keeps every request it got (global.__replyReqs).
const fakeModel = (app, answers) => app.evaluate((_e, answers) => {
  global.__replyReqs = [];
  let n = 0;
  global.__agent.getClient = () => ({ beta: { messages: { stream: (params) => {
    global.__replyReqs.push(JSON.parse(JSON.stringify(params.messages)));
    const text = answers[Math.min(n++, answers.length - 1)];
    const message = { role: 'assistant', model: 'claude-opus-5', stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 2 } };
    return {
      async *[Symbol.asyncIterator]() { yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }; },
      finalMessage: async () => message,
    };
  } } } });
}, answers);

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-chatreply-'));
  const missing = path.join(profile, 'no-such-cli.exe'); // (the machine's own CLIs stay out of it)
  const app = await electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, LUMEN_TEST_BACKGROUND: '1', ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing },
  });
  try {
    let ui = await app.firstWindow();
    await ui.waitForSelector('.tab');
    const errors = [];
    ui.on('pageerror', (e) => errors.push(e.message));
    await fakeModel(app, [FIRST_REPLY, 'On weekends it opens at 10 am.', 'Yes, online tickets are 20% off.']);
    const openSidebar = async () => {
      if (await ui.evaluate(() => document.getElementById('toggle-sidebar').getAttribute('aria-pressed') !== 'true')) await ui.evaluate(() => document.getElementById('toggle-sidebar').click());
      await waitFor(() => ui.evaluate(() => document.getElementById('toggle-sidebar').getAttribute('aria-pressed') === 'true'));
    };
    await openSidebar();
    await app.evaluate(() => global.__settings.backend.set('autoNewChat', false)); // (a short follow-up must stay in this chat)
    const replies = () => ui.evaluate(() => document.querySelectorAll('#messages .msg.assistant:not(.streaming)').length);
    const chip = () => ui.evaluate(() => { const c = document.getElementById('reply-chip'); return c ? c.textContent : null; });

    await ui.fill('#prompt', 'When does the city museum open?');
    await ui.press('#prompt', 'Enter');
    check('the first message gets its reply', await waitFor(async () => (await replies()) >= 1 && await ui.evaluate(() => Boolean(document.querySelector('#messages .msg.assistant .reply-reply')))), await ui.evaluate(() => document.getElementById('messages').innerHTML.slice(0, 600)));

    // 1. Reply on the AI's reply: the quote waits above the box
    await ui.hover('#messages .msg.assistant');
    await ui.click('#messages .msg.assistant .reply-reply');
    check('Reply puts a quote above the box: who and the first line', await waitFor(async () => /Replying to the AI/.test(await chip() || '') && /The museum opens at 9 am/.test(await chip() || '')), await chip());
    check('the box has the focus, ready to type', await ui.evaluate(() => document.activeElement?.id === 'prompt'));
    await ui.press('#prompt', 'Escape');
    check('Esc lets go of the quote', await waitFor(async () => (await chip()) === null), await chip());
    await ui.hover('#messages .msg.assistant');
    await ui.click('#messages .msg.assistant .reply-reply');
    await waitFor(async () => Boolean(await chip()));
    await ui.click('#reply-chip .reply-chip-close');
    check('× lets go of it too', await waitFor(async () => (await chip()) === null), await chip());

    // 2. R on a focused message, then send
    await ui.evaluate(() => document.querySelector('#messages .msg.assistant .reply-copy').focus());
    await ui.keyboard.press('r');
    check('R on a focused message starts a reply to it', await waitFor(async () => /The museum opens at 9 am/.test(await chip() || '')), await chip());
    await ui.fill('#prompt', 'And on weekends?');
    await ui.press('#prompt', 'Enter');
    check('the reply gets its own answer', await waitFor(async () => (await replies()) >= 2), await replies());
    check('the quote above the box went with the message', (await chip()) === null, await chip());
    const sent = await ui.evaluate(() => { const b = [...document.querySelectorAll('#messages .msg.user')].pop(); const q = b?.querySelector(':scope > .reply-quote'); return { quote: q?.textContent || '', who: q?.dataset.who || '', text: b ? [...b.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('') : '' }; });
    check('the sent message shows a quoted block of the AI\'s reply', sent.who === 'ai' && /The museum opens at 9 am on weekdays/.test(sent.quote), JSON.stringify(sent));
    check('its own words are only what was typed', sent.text.trim() === 'And on weekends?', JSON.stringify(sent));
    const reqs = await app.evaluate(() => global.__replyReqs);
    const lastUser = (reqs[reqs.length - 1] || []).filter((m) => m.role === 'user').pop();
    const said = (Array.isArray(lastUser?.content) ? lastUser.content : []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    check('the model request carries "Replying to your earlier message: …" with the message', /Replying to your earlier message: "The museum opens at 9 am on weekdays and closes at 6 pm\. Tickets are cheaper online\."/.test(said) && /And on weekends\?/.test(said), said.slice(0, 800));
    const firstReq = (reqs[0] || []).filter((m) => m.role === 'user').pop();
    check('a message that replies to nothing carries no such line', !JSON.stringify(firstReq || {}).includes('Replying to'), JSON.stringify(firstReq).slice(0, 300));

    // 3. a click on the quote scrolls to the original and flashes it
    await ui.evaluate(() => { document.getElementById('messages').scrollTop = 0; });
    await ui.click('#messages .msg.user .reply-quote');
    check('a click on the quote flashes the original', await waitFor(() => ui.evaluate(() => document.querySelector('#messages .msg.assistant')?.classList.contains('reply-flash')), 3000), 'no flash');

    // 4. a selection: right-click → "Reply to the selected text" quotes just that
    await ui.evaluate(() => {
      const bubble = document.querySelector('#messages .msg.assistant');
      const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode()) && !node.textContent.includes('Tickets are cheaper')) { /* find it */ }
      const at = node.textContent.indexOf('Tickets are cheaper');
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 'Tickets are cheaper online'.length);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
      const r = range.getBoundingClientRect();
      bubble.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 4, clientY: r.top + 4, button: 2 }));
    });
    const menuItems = await waitFor(() => ui.evaluate(() => [...document.querySelectorAll('.reply-menu .reply-menu-item')].map((b) => b.textContent)));
    check('the right-click menu offers Reply (to the selection) and Copy', Array.isArray(menuItems) && menuItems[0] === 'Reply to the selected text' && menuItems.includes('Copy'), JSON.stringify(menuItems));
    await ui.click('.reply-menu .reply-menu-item');
    check('the quote is just the selected words', await waitFor(async () => { const c = await chip(); return c && /Tickets are cheaper online/.test(c) && !/museum opens/.test(c); }), await chip());
    await ui.fill('#prompt', 'How much cheaper?');
    await ui.press('#prompt', 'Enter');
    await waitFor(async () => (await replies()) >= 3);
    const reqs3 = await app.evaluate(() => global.__replyReqs);
    const said3 = JSON.stringify((reqs3[reqs3.length - 1] || []).filter((m) => m.role === 'user').pop() || {});
    check('the model is told it is a part of the earlier message', said3.includes('Replying to this part of your earlier message: \\"Tickets are cheaper online\\"'), said3.slice(0, 600));

    if (process.env.LUMEN_SHOT) {
      await sleep(1700); // (the flash from above is over)
      await ui.hover('#messages .msg.assistant');
      await ui.click('#messages .msg.assistant .reply-reply');
      await ui.fill('#prompt', 'Is it open on holidays?');
      await sleep(400);
      const box = await ui.evaluate(() => { const r = document.getElementById('sidebar').getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; });
      fs.mkdirSync(process.env.LUMEN_SHOT, { recursive: true });
      await ui.screenshot({ path: path.join(process.env.LUMEN_SHOT, 'chat-reply.png'), clip: box });
      await ui.press('#prompt', 'Escape');
      await ui.fill('#prompt', '');
    }

    // 5. a reload of the window: the quotes come back from the saved chat
    await app.evaluate(() => global.__flushChats?.()).catch(() => {});
    await sleep(800); // (the chat is saved soon after its reply)
    await ui.reload();
    await ui.waitForSelector('.tab');
    await openSidebar();
    const restored = await waitFor(() => ui.evaluate(() => { const qs = [...document.querySelectorAll('#messages .msg.user > .reply-quote')]; return qs.length >= 2 ? qs.map((q) => ({ who: q.dataset.who, text: q.textContent })) : null; }), 15000);
    check('after a reload both replies still show their quotes', restored && /The museum opens at 9 am/.test(restored[0].text) && /Tickets are cheaper online/.test(restored[1].text), JSON.stringify(restored));
    const words = await ui.evaluate(() => [...document.querySelectorAll('#messages .msg.user')].map((b) => [...b.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim()));
    check('after a reload the messages\' words have no hidden notes in them', words.join('|') === 'When does the city museum open?|And on weekends?|How much cheaper?', JSON.stringify(words));
    const linked = await ui.evaluate(() => { const first = document.querySelector('#messages .msg.assistant'); return Boolean(first?.dataset.mid); });
    check('a restored reply carries its id, so a quote links to it', linked);
    await ui.click('#messages .msg.user .reply-quote');
    check('after a reload a click on the quote still flashes the original', await waitFor(() => ui.evaluate(() => document.querySelector('#messages .msg.assistant')?.classList.contains('reply-flash')), 3000), 'no flash');

    check('no page errors', errors.length === 0, errors.join(' | '));
  } catch (e) {
    failures++;
    console.log(`FAIL  threw: ${e.stack || e}`);
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(profile, { recursive: true, force: true });
  }
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
