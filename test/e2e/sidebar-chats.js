// Which chat the sidebar shows, in one hidden app with a fake model that can be held half way (main.js chat:sidebar-target, renderer/sidebar-open.js,
// app.js toggleSidebarByHand; [sidebar keeps its chat]). The setting "Sidebar button starts a new chat" (Settings → AI) is on, the default. Three parts:
//   a new chat: the first open is an empty chat; closing and opening again brings the chat back; New chat puts it in History; an empty chat is
//     reused; closing does not cancel a reply; with the setting off the old chat comes back; History opens a chat from another tab in this tab;
//   the chat running in this tab (chat:sidebar-target liveOnly), one chat per tab: the button and Ctrl+J show it live, with the setting on or off;
//     a tab with no run gets a new empty chat and leaves the run alone; a reply that finished meanwhile: that chat again;
//   a run kept while the sidebar is closed: live, finished and unread, waiting for an OK (its approval card), and left behind by New chat.
// Every part starts on one new tab with no chats, the sidebar closed and the settings back at their defaults. Coming back to a chat after a restart is
// test/e2e/sidebar-reopen-chat.js.
const { launchLumen, waitFor, sleep } = require('../helpers/_lumen-app'); // first: it loads the app reaper before playwright
const http = require('http');
const { check, part, finish } = require('../helpers/_checks')({ clip: 400 });

// A chat whose first message says "slow": streams "Reply", waits for global.__release(), then finishes "Reply to slow".
// "approve": tries to click on the page, which asks for an OK first when autoApprove is off. Anything else: "Reply to x".
const fakeModel = (app) => app.evaluate(() => {
  global.__gate = null;
  global.__release = () => { global.__gate?.(); };
  global.__agent.getClient = () => ({ beta: { messages: { stream: (params) => {
    const first = params.messages.find((m) => m.role === 'user');
    const asked = JSON.stringify(first?.content || '');
    const last = params.messages.at(-1);
    const tools = params.messages.filter((m) => m.role === 'user' && Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result')).length;
    const usage = { input_tokens: 10, output_tokens: 5 };
    const done = (content, stop_reason) => ({ role: 'assistant', model: 'claude-opus-5', stop_reason, content, usage });
    if (/approve/.test(asked)) {
      const step = tools === 0 ? { name: 'click', input: { text: 'PAGE' } } : null;
      if (step) {
        const msg = done([{ type: 'text', text: 'Going' }, { type: 'tool_use', id: `tu-${tools}`, ...step }], 'tool_use');
        return { async *[Symbol.asyncIterator]() { yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Going' } }; }, finalMessage: async () => msg };
      }
    }
    const slow = /slow/.test(asked) && last.role === 'user';
    const text = /slow/.test(asked) ? 'Reply to slow' : 'Reply to x';
    const message = done([{ type: 'text', text }], 'end_turn');
    return {
      async *[Symbol.asyncIterator]() {
        yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Reply' } };
        if (slow) await new Promise((r) => { global.__gate = r; });
        yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(5) } };
      },
      finalMessage: async () => message,
    };
  } } } });
});

(async () => {
  const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>Page</title><body><h1>PAGE</h1></body>'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const { app, ui, errors, close: quit } = await launchLumen({ env: { ANTHROPIC_API_KEY: 'sk-ant-test' } });
  try {
    await fakeModel(app);

    const setting = (key, value) => app.evaluate((_e, [k, v]) => global.__settings.backend.set(k, v), [key, value]);
    const pressed = () => ui.evaluate(() => document.getElementById('toggle-sidebar').getAttribute('aria-pressed') === 'true');
    const settled = () => ui.evaluate(() => !document.body.classList.contains('sidebar-moving'));
    const waitState = (want) => waitFor(async () => (await pressed()) === want && (await settled()));
    const toggle = () => ui.evaluate(() => document.getElementById('toggle-sidebar').click());
    const close = async () => { if (await pressed()) await toggle(); return waitState(false); }; // (a sidebar is open or closed tab by tab: this tab's)
    const open = async () => { await close(); await toggle(); return waitState(true); };
    const active = () => app.evaluate(() => global.__windows.list().find((w) => w.current)?.activeId ?? global.__windows.list()[0].activeId);
    const userMsgs = () => ui.evaluate(() => [...document.querySelectorAll('.msg.user')].map((e) => e.textContent.trim()));
    const emptyShown = () => ui.evaluate(() => !document.getElementById('empty').hidden);
    const working = () => ui.evaluate(() => document.getElementById('send').classList.contains('stop'));
    const ask = async (text) => { await ui.fill('#prompt', text); await ui.press('#prompt', 'Enter'); };
    const stored = () => app.evaluate(() => global.__chats.store().list().length);
    const chatId = () => app.evaluate(() => global.__tabChats.chatId());
    const live = (id) => app.evaluate((_e, i) => global.__tabChats.runs().some((r) => r.chatId === i && r.live), id);
    const anyLive = () => app.evaluate(() => global.__tabChats.runs().some((r) => r.live));
    const idle = () => waitFor(() => app.evaluate(() => global.__tabChats.runs().every((r) => !r.live)), 10000);
    const gated = () => waitFor(() => app.evaluate(() => typeof global.__gate === 'function'));
    const release = () => app.evaluate(() => { global.__release(); global.__gate = null; });
    const closeHistory = () => ui.evaluate(() => { if (!document.getElementById('chat-list').hidden) document.getElementById('chat-history').click(); });

    // One part on a clean state, on the local page or (`page: false`) on the new-tab page; the page errors of the part are its own check.
    const fresh = (name, { page = true }, run) => part(name, async () => {
      await release();
      await idle();
      await setting('sidebarNewChat', true);
      await setting('oneChatPerTab', false);
      await closeHistory();
      const before = await app.evaluate(() => global.__windows.list()[0].tabs.map((t) => t.id));
      await ui.click('#new-tab'); // (the user's own new tab, not one a chat opened)
      const tab = await waitFor(async () => { const id = await active(); return before.includes(id) ? null : id; });
      if (page) await app.evaluate(({ webContents }, [id, u]) => { webContents.fromId(global.__windows.list()[0].tabs.find((t) => t.id === id).contentsId).loadURL(u); }, [tab, `${base}/a`]);
      for (const id of before) await ui.evaluate((i) => document.querySelector(`#tabs .tab[data-id="${i}"] .tab-close`).click(), id);
      const alone = await waitFor(() => app.evaluate((_e, there) => { const { tabs } = global.__windows.list()[0]; return tabs.length === 1 && (!there || /\/a$/.test(tabs[0].url)); }, page));
      await ui.evaluate((ids) => Promise.all(ids.map((id) => window.assistant.chats.remove(id))), await app.evaluate(() => global.__chats.store().list().map((c) => c.id)));
      if (await pressed()) await ui.click('#new-chat');
      await close();
      if (!alone || (await stored()) !== 0 || (await pressed())) throw new Error(`no clean start: alone ${alone}, ${await stored()} chats, sidebar open ${await pressed()}`);
      errors.length = 0;
      try { await run(); } finally { check(`no page errors (${name})`, errors.length === 0, errors.join(' | ')); }
    });

    check('the setting is on by default', await app.evaluate(() => global.__settings.backend.prefs?.().sidebarNewChat ?? true) !== false, 'off');

    await fresh('a new chat', { page: false }, async () => {
      const historyTitles = async () => {
        await ui.click('#chat-history');
        await waitFor(() => ui.evaluate(() => !document.getElementById('chat-list').hidden));
        const titles = await ui.evaluate(() => [...document.querySelectorAll('#chat-list .chat-item .chat-title')].map((e) => e.textContent.trim()));
        return titles;
      };
      const readable = () => waitFor(() => app.evaluate(() => global.__chats.store().list().every((c) => Boolean(global.__chats.store().load(c.id)))), 10000); // (a saved chat is read back before History opens it)

      // 1. default on: the first open is on an empty chat; send a message
      await toggle();
      check('opening shows an empty chat', await waitState(true) && await emptyShown(), 'not empty');
      await ask('say one');
      check('a reply arrives in the first chat', await waitFor(async () => (await userMsgs()).length === 1 && await ui.evaluate(() => document.querySelectorAll('.msg.assistant').length > 0)), JSON.stringify(await userMsgs()));
      await sleep(600);
      check('the chat is saved', (await stored()) === 1, await stored());

      // 2. close and open with the button on the same tab: the same chat; New chat starts an empty one and the old one is in History
      await toggle();
      check('the button closes the sidebar', await waitState(false), 'still open');
      await toggle();
      check('the button opens it again on the same chat (same tab)', await waitState(true) && !(await emptyShown()) && JSON.stringify(await userMsgs()) === JSON.stringify(['say one']), JSON.stringify(await userMsgs()));
      await ui.click('#new-chat');
      check('New chat shows a new, empty chat', await waitFor(async () => (await emptyShown()) && (await userMsgs()).length === 0), JSON.stringify(await userMsgs()));
      let titles = await historyTitles();
      check('the earlier chat is in History', titles.some((t) => /say one/.test(t)), JSON.stringify(titles));
      await closeHistory();

      // 3. an empty chat is reused: closing and opening again piles up nothing
      await toggle(); await waitState(false);
      await toggle(); await waitState(true);
      await toggle(); await waitState(false);
      await toggle(); await waitState(true);
      check('empty chats are not piled up (still one saved chat, view empty)', (await stored()) === 1 && await emptyShown(), `${await stored()}`);

      // 4. History opens the old chat; with the setting off the sidebar reopens it
      await readable();
      await historyTitles();
      await ui.evaluate(() => [...document.querySelectorAll('#chat-list .chat-item .chat-open')].find((b) => /say one/.test(b.textContent)).click());
      check('History opens the earlier chat', await waitFor(async () => (await userMsgs()).some((t) => /say one/.test(t))), JSON.stringify(await userMsgs()));
      await app.evaluate(() => global.__settings.backend.set('sidebarNewChat', false));
      await sleep(300);
      await toggle(); await waitState(false);
      await toggle(); await waitState(true);
      check('setting off: the sidebar reopens on the chat it had', (await userMsgs()).some((t) => /say one/.test(t)) && !(await emptyShown()), JSON.stringify(await userMsgs()));
      await app.evaluate(() => global.__settings.backend.set('sidebarNewChat', true));
      await sleep(300);

      // 5. closing while a reply is being written does not cancel it, and the chat stays in History
      await ui.click('#new-chat');
      await ask('slow please');
      await gated();
      await toggle();
      check('closing the sidebar while it writes', await waitState(false), 'open');
      await toggle();
      // (see the parts below: Ask AI keeps the chat that is running in this tab; a new chat is one press of New chat away)
      check('opening again shows the chat that still works', await waitState(true) && !(await emptyShown()) && (await userMsgs()).some((t) => /slow/.test(t)), JSON.stringify(await userMsgs()));
      await ui.click('#new-chat');
      check('New chat in the sidebar shows an empty chat while the first still works', await emptyShown(), JSON.stringify(await userMsgs()));
      await release();
      await sleep(800);
      await readable();
      titles = await historyTitles();
      check('the working chat finished and is in History', titles.some((t) => /^slow/.test(t)), JSON.stringify(titles));
      // (The title leaves out the politeness: "slow please" is listed as "slow".)
      await ui.evaluate(() => [...document.querySelectorAll('#chat-list .chat-item .chat-open')].find((b) => /^slow/.test(b.querySelector(".chat-title")?.textContent || "")).click());
      const kept = await waitFor(() => ui.evaluate(() => [...document.querySelectorAll('.msg.assistant')].some((e) => /Reply to slow/.test(e.textContent))));
      check('its whole reply was kept (closing did not cancel it)', kept === true, kept);
      await closeHistory();

      // 6. History from another tab: attach to a chat that lives in another tab, without leaving this one
      await app.evaluate(() => global.__settings.backend.set('oneChatPerTab', true));
      const tabB = await app.evaluate((_e, u) => global.__agent.browser.openTab(u).id, `${base}/other`);
      await app.evaluate((_e, i) => global.__agent.browser.switchTab(i), tabB);
      await waitFor(() => ui.evaluate((i) => document.querySelector('#tabs .tab.active')?.dataset.id === String(i), tabB));
      await sleep(300);
      const activeBefore = await active();
      if (!(await pressed())) { await toggle(); await waitState(true); }
      await readable();
      titles = await historyTitles();
      check('History in another tab lists the first tab\'s chats', titles.some((t) => /say one/.test(t)), JSON.stringify(titles));
      await ui.evaluate(() => [...document.querySelectorAll('#chat-list .chat-item .chat-open')].find((b) => /say one/.test(b.textContent)).click());
      check('clicking it opens that chat in this tab\'s sidebar', await waitFor(async () => (await userMsgs()).some((t) => /say one/.test(t))), JSON.stringify(await userMsgs()));
      const activeAfter = await active();
      check('...and stays on this tab', activeBefore === tabB && activeAfter === tabB, `${activeBefore} ${activeAfter}`);
    });

    await fresh('the chat running in this tab', {}, async () => {
      await setting('oneChatPerTab', true); // (a new tab starts its own chat: the default has it keep showing the chat you are in, which is then this chat too)
      const shortcut = () => app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].webContents.send('toggle-sidebar'); }); // what Ctrl+J / the menu send (main.js toggleSidebarFromKeys)
      const show = async (id) => { await app.evaluate((_e, i) => global.__agent.browser.switchTab(i), id); await waitFor(async () => (await active()) === id); await sleep(250); };
      const shownText = () => ui.evaluate(() => document.getElementById('messages').innerText);

      const tabA = await active();
      // 1. a chat runs in tab A; the sidebar is closed
      await toggle();
      check('sidebar opens on tab A', await waitState(true), 'closed');
      await ui.fill('#prompt', 'slow please');
      await ui.press('#prompt', 'Enter');
      await gated();
      const chatA = await chatId();
      check('chat A is working in tab A', await waitFor(() => working()), 'not working');

      // 2. tab B has no run: the button does what it did (a new empty chat); the run in tab A is untouched
      await ui.click('#new-tab'); // (the user's own new tab, not one the running chat opened)
      await waitFor(async () => { const id = await active(); return id !== tabA ? id : null; });
      await sleep(300);
      check('tab B has a chat of its own (one chat per tab)', await app.evaluate(() => new Set([...global.__tabChats.bindings.entries()].map((e) => e[1])).size) === 2, '');
      await close();
      await toggle();
      check('tab B: the button opens the sidebar', await waitState(true), 'closed');
      const chatB = await chatId();
      check('tab B, no run there: a new empty chat, not chat A', chatB !== chatA && await emptyShown() && (await userMsgs()).length === 0, `${chatB} ${chatA} ${await userMsgs()}`);
      check('tab B: the run in tab A is untouched', await live(chatA), 'not live');
      await close();

      // 3. back on tab A: the button shows the running chat, live (the setting is on: the running chat still wins)
      await show(tabA);
      await close();
      check('the run goes on with the sidebar closed', await live(chatA), 'not live');
      await toggle();
      check('tab A: the button opens the sidebar', await waitState(true), 'closed');
      check('tab A: it shows chat A, not a new chat', (await chatId()) === chatA && !(await emptyShown()) && (await userMsgs()).some((t) => /slow/.test(t)), `${await chatId()} ${chatA} ${await userMsgs()}`);
      check('tab A: chat A is live in the sidebar (working, its streamed words there)', await waitFor(async () => (await working()) && /Reply/.test(await shownText())), await shownText());
      check('tab A: no new chat was added', await app.evaluate(() => global.__tabChats.runs().length) === 1, '');

      // 4. the sidebar already shows that chat: the button closes it; the shortcut opens it on the same chat again
      await toggle();
      check('the sidebar already showing the chat: the button closes it', await waitState(false), 'open');
      check('closing keeps the run going', await live(chatA), 'not live');
      await shortcut();
      check('Ctrl+J opens it too', await waitState(true), 'closed');
      check('Ctrl+J shows the running chat, live', (await chatId()) === chatA && !(await emptyShown()) && await waitFor(() => working()), `${await chatId()} ${await userMsgs()}`);
      await shortcut();
      check('Ctrl+J closes it again', await waitState(false), 'open');

      // 5. with the setting off the running chat shows too
      await app.evaluate(() => global.__settings.backend.set('sidebarNewChat', false));
      await sleep(300);
      await toggle();
      check('setting off: the button shows the running chat', await waitState(true) && (await chatId()) === chatA && !(await emptyShown()), `${await chatId()}`);
      await close();
      await app.evaluate(() => global.__settings.backend.set('sidebarNewChat', true));
      await sleep(300);

      // 6. the run finishes while the sidebar is closed: unread, not "running": chat A still comes back, the chat tab A's sidebar was closed on
      await release();
      await idle();
      await toggle();
      check('a finished, unread reply: the button shows chat A again (the chat this tab was closed on), not a new chat', await waitState(true) && (await chatId()) === chatA && !(await emptyShown()) && (await userMsgs()).some((t) => /slow/.test(t)), `${await chatId()}`);
    });

    await fresh('a run kept while the sidebar is closed', {}, async () => {
      await app.evaluate(() => { global.__agent.browser.autoApprove = () => false; }); // (tests auto-allow by default: this part wants the real card)
      const attention = () => ui.evaluate(() => document.getElementById('toggle-sidebar').dataset.attention || '');

      // 1. a run streaming on this tab, sidebar closed: opening shows that chat, live
      await open();
      await ask('slow please');
      await gated();
      const chatA = await chatId();
      check('chat A is working', await waitFor(() => working()), 'not working');
      await close();
      check('the run goes on with the sidebar closed', await anyLive(), 'not live');
      await open();
      check('opening shows the chat that is running in this tab, live', (await chatId()) === chatA && !(await emptyShown()) && await waitFor(() => working()), `${await chatId()} ${await userMsgs()}`);
      check('the running chat is still live', await live(chatA), 'not live');
      await release();
      check('the chat finishes its reply, in the open sidebar', await waitFor(() => app.evaluate((_e, id) => global.__tabChats.runs().every((r) => r.chatId !== id || !r.live), chatA)), 'still live');
      await idle();

      // 2. a reply that finished while the sidebar was closed: the same chat comes back (the sidebar was closed on it in this tab)
      await ask('slow again please');
      await gated();
      const chatB2 = await chatId();
      await close();
      await release();
      await idle();
      check('the finished reply is unread on the closed sidebar button', await waitFor(async () => (await attention()) === 'unread'), await attention());
      await open();
      check('opening shows the chat with the finished reply, the one this tab was closed on', (await chatId()) === chatB2 && !(await emptyShown()) && (await userMsgs()).some((t) => /slow again/.test(t)), `${await chatId()} ${await userMsgs()}`);

      // 3. an empty chat is open: reuse it (no duplicate empty chats)
      await ui.click('#new-chat');
      await waitFor(() => emptyShown());
      const chatEmpty = await chatId();
      await close();
      await open();
      const chatB = await chatId();
      check('an empty chat open already is reused', chatB === chatEmpty && chatB !== chatA && await emptyShown() && (await userMsgs()).length === 0, `${chatB} ${chatEmpty}`);

      // 4. a run waiting for an OK: opening shows its approval card
      await ask('approve please');
      const card = () => ui.evaluate(() => Boolean(document.querySelector('#messages .approval')));
      check('the run asks for an OK', await waitFor(card, 10000), await ui.evaluate(() => document.getElementById('messages').innerText.slice(-300)));
      const chatC = await chatId();
      await close();
      check('the run still waits with the sidebar closed', await anyLive(), 'not live');
      // (a new chat view in between would lose the card: open something else first)
      await open();
      check('opening shows the same chat with its approval card', (await chatId()) === chatC && await card(), `${await chatId()} ${await card()}`);
      await ui.evaluate(() => [...document.querySelectorAll('#messages .approval button')].pop().click()); // Don't allow
      await idle();

      // 5. New chat pressed inside the sidebar during a run: a new chat; the old one keeps working and is listed
      await close();
      await open(); // (the run before ended: chat C comes back, the chat this tab was closed on; New chat starts a new one)
      check('reopening after the run ended shows chat C again', (await chatId()) === chatC, `${await chatId()} ${chatC}`);
      await ui.click('#new-chat');
      await waitFor(() => emptyShown());
      await ask('slow please');
      await gated();
      const chatD = await chatId();
      await ui.click('#new-chat');
      check('New chat inside the sidebar starts a new chat', await waitFor(async () => (await chatId()) !== chatD && await emptyShown()), `${await chatId()}`);
      check('the old chat keeps working in the background', await live(chatD), 'not live');
      await ui.click('#chat-history');
      await waitFor(() => ui.evaluate(() => !document.getElementById('chat-list').hidden));
      const badge = await waitFor(() => ui.evaluate(() => [...document.querySelectorAll('#chat-list .chat-item')].some((li) => /slow/.test(li.textContent) && li.classList.contains('has-running'))));
      check('it is listed with its working badge', badge === true, badge);
      await closeHistory();
      await release();
      await idle();
    });
  } finally {
    await quit();
    server.close();
  }
  finish();
})().catch((e) => { console.error(e); process.exit(1); });
