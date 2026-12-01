// [sidebar opens on the AI's chat] Opening the sidebar (the AI button, Ctrl+J) on a tab an AI chat opened, or is working in, that has never
// had the sidebar open shows that chat, not a new empty one (main.js chat:sidebar-target aiTabOpener / openerTarget, chat-runs openerChat).
// Fake model, invisible windows (LUMEN_TEST_BACKGROUND=1), a temp profile:
//   1. chat A (finished) opened three tabs; another chat is open: the button on A's tab shows chat A, whatever "Sidebar button starts a new chat" says
//   2. close and reopen there: chat A again; Ctrl+J takes the same path
//   3. a tab whose sidebar already had a chat of its own keeps it (a new chat started there comes back, not chat A)
//   4. a tab the user opened: a new empty chat, as before
//   5. chat D, still running, opened a tab: the button there shows chat D, live; on another of chat A's tabs, chat A (not the running chat it carried)
//   6. chat A deleted: its last tab opens on a new empty chat, no error
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 10000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await Promise.resolve(fn()).catch(() => null); if (v) return v; await sleep(100); } return v; };

// A message naming "chat-X" opens global.__plans[X] tabs (one open_tab per turn), then answers "X done". A chat in global.__slow waits for
// global.__release() before that last answer.
const fakeModel = (app, base) => app.evaluate((_e, b) => {
  global.__plans = {};
  global.__slow = new Set();
  global.__gate = null;
  global.__release = () => { const g = global.__gate; global.__gate = null; g?.(); };
  global.__agent.getClient = () => ({ beta: { messages: { stream: (params) => {
    const who = /chat-(\w+)/.exec(JSON.stringify(params.messages[0]))?.[1] || '?';
    const done = params.messages.filter((m) => m.role === 'user' && Array.isArray(m.content) && m.content.some((x) => x.type === 'tool_result')).length;
    const usage = { input_tokens: 100, output_tokens: 20 };
    const opening = done < (global.__plans[who] || 0);
    const text = opening ? `${who} opening ${done + 1}` : `${who} done`;
    const content = opening ? [{ type: 'text', text }, { type: 'tool_use', id: `tu-${who}-${done}`, name: 'open_tab', input: { url: `${b}/${who}-${done}` } }] : [{ type: 'text', text }];
    const slow = !opening && global.__slow.has(who);
    return {
      async *[Symbol.asyncIterator]() {
        if (slow) { yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Working' } }; await new Promise((r) => { global.__gate = r; }); }
        yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } };
      },
      finalMessage: async () => ({ role: 'assistant', model: 'claude-opus-5', stop_reason: opening ? 'tool_use' : 'end_turn', content, usage }),
    };
  } } } });
}, base);

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };
  const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(`<!doctype html><title>Page ${req.url}</title><body><h1>PAGE ${req.url}</h1></body>`); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-sidebaraitab-'));
  const missing = path.join(profile, 'no-such-cli.exe');
  const app = await electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing },
    timeout: 30000,
  });
  try {
    const ui = await app.firstWindow();
    await ui.waitForSelector('.tab');
    const errors = [];
    ui.on('pageerror', (e) => errors.push(e.message));
    await app.evaluate(() => { global.__settings.backend.set('closeAiTabs', 'off'); global.__settings.backend.set('hideAiTabs', false); }); // (the AI's tabs stay open and in sight: this suite switches to them)
    await fakeModel(app, base);
    await app.evaluate(({ webContents }, u) => { const t = global.__windows.list()[0].tabs[0]; webContents.fromId(t.contentsId).loadURL(u); }, `${base}/user`);
    await waitFor(() => app.evaluate(() => /\/user$/.test(global.__windows.list()[0].tabs[0].url)));

    const pressed = () => ui.evaluate(() => document.getElementById('toggle-sidebar').getAttribute('aria-pressed') === 'true');
    const settled = () => ui.evaluate(() => !document.body.classList.contains('sidebar-moving'));
    const waitState = (want) => waitFor(async () => (await pressed()) === want && (await settled()));
    const button = () => ui.evaluate(() => document.getElementById('toggle-sidebar').click());
    const shortcut = () => app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].webContents.send('toggle-sidebar'); }); // what Ctrl+J / the menu send
    const open = async () => { if (!(await pressed())) await button(); return waitState(true); };
    const close = async () => { if (await pressed()) await button(); return waitState(false); };
    const active = () => app.evaluate(() => global.__windows.list().find((w) => w.current)?.activeId ?? global.__windows.list()[0].activeId);
    const show = async (id) => { await app.evaluate((_e, i) => global.__aiTabs.switchTo(i), id); await waitFor(async () => (await active()) === id); await sleep(300); };
    const chatId = () => app.evaluate(() => global.__tabChats.chatId());
    const shown = () => app.evaluate(() => global.__tabChats.shown());
    const userMsgs = () => ui.evaluate(() => [...document.querySelectorAll('#messages .msg.user')].map((e) => e.textContent.trim()));
    const bodyText = () => ui.evaluate(() => document.getElementById('messages')?.innerText || '');
    const emptyShown = () => ui.evaluate(() => !document.getElementById('empty').hidden);
    const working = () => ui.evaluate(() => document.getElementById('send').classList.contains('stop'));
    const idle = () => waitFor(() => app.evaluate(() => global.__tabChats.runs().every((r) => !r.live)), 15000);
    const send = async (text) => { await ui.fill('#prompt', text); await ui.press('#prompt', 'Enter'); };
    const plan = (who, n) => app.evaluate((_e, a) => { global.__plans[a.who] = a.n; }, { who, n });
    const tabsOf = (cid) => app.evaluate((_e, c) => global.__windows.list()[0].tabs.map((t) => t.id).filter((id) => global.__aiTabs.tab(id)?.fromChat === c), cid);
    const boundTo = (tab) => app.evaluate((_e, id) => global.__tabChats.bindings.chatOf(id), tab);
    const sidebarOf = (tab) => app.evaluate((_e, id) => global.__tabChats.sidebar(id), tab);
    const isChat = async (want) => (await chatId()) === want && (await shown()) === want && !(await emptyShown());

    check('(set up) "Sidebar button starts a new chat" is on (the default)', await app.evaluate(() => global.__settings.backend.prefs?.().sidebarNewChat ?? true) !== false, 'off');
    const user = await active();

    // ---- 1. chat A opens three tabs and finishes; another chat is open when the user goes to one of them
    check('(set up) the sidebar opens on the user\'s tab', await open(), 'closed');
    await plan('A', 3);
    await send('chat-A: open three pages in new tabs'); // ("new tabs": open_tab opens one each time instead of reusing the chat's own tab, features/open-tab-reuse.js)
    check('(set up) chat A finishes', Boolean(await waitFor(async () => /A done/.test(await bodyText()), 20000)), await bodyText());
    await idle();
    const chatA = await chatId();
    const aTabs = await waitFor(async () => { const x = await tabsOf(chatA); return x.length === 3 && x; });
    check('(set up) chat A opened three tabs, each marked with chat A', Boolean(aTabs), JSON.stringify(await app.evaluate(() => global.__windows.list().map((w) => w.tabs.map((t) => ({ id: t.id, url: t.url, from: global.__aiTabs.tab(t.id)?.fromChat, by: global.__aiTabs.tab(t.id)?.openedBy }))))) + ' A=' + chatA);
    const [t1, t2, t3] = aTabs || [];
    await ui.click('#new-chat');
    await waitFor(() => emptyShown());
    await send('chat-B: hello');
    await waitFor(async () => /B done/.test(await bodyText()));
    await idle();
    const chatB = await chatId();
    check('(set up) chat B is the open chat now', chatB && chatB !== chatA, `${chatB} ${chatA}`);
    await close();

    await show(t1);
    check('(1) chat A\'s tab starts with its sidebar closed (never opened there)', (await sidebarOf(t1)) === false && !(await pressed()), String(await sidebarOf(t1)));
    check('(1) the button opens the sidebar there', await open(), 'closed');
    check('(1) ...on chat A, the chat that opened the tab, not a new empty chat and not chat B', await waitFor(() => isChat(chatA)), `${await chatId()} ${await shown()} A=${chatA} B=${chatB}`);
    check('(1) ...with chat A\'s messages', (await userMsgs()).some((t) => /chat-A: open three pages/.test(t)), JSON.stringify(await userMsgs()));
    check('(1) the tab shows chat A from now on (bound to it)', (await boundTo(t1)) === chatA, String(await boundTo(t1)));

    // ---- 2. close and reopen on the same tab; Ctrl+J
    check('(2) closing it', await close(), 'open');
    check('(2) reopening on chat A\'s tab: chat A again', await open() && await waitFor(() => isChat(chatA)), `${await chatId()}`);
    await close();
    await show(t2);
    await shortcut();
    check('(2) Ctrl+J on another of chat A\'s tabs (never opened there) opens chat A too', await waitState(true) && await waitFor(() => isChat(chatA)), `${await chatId()}`);
    await close();

    // ---- 3. a tab that already had a chat of its own keeps it
    await show(t1);
    await open();
    await ui.click('#new-chat');
    await waitFor(() => emptyShown());
    await send('chat-C: mine');
    await waitFor(async () => /C done/.test(await bodyText()));
    await idle();
    const chatC = await chatId();
    check('(3, set up) a new chat C was started on chat A\'s tab', chatC && chatC !== chatA && chatC !== chatB, `${chatC}`);
    await close();
    check('(3) reopening there shows chat C, the tab\'s own chat now, not chat A', await open() && await waitFor(() => isChat(chatC)), `${await chatId()} C=${chatC} A=${chatA}`);
    await close();

    // ---- 4. a tab the user opened: today's behaviour
    await ui.click('#new-tab');
    const mine = await waitFor(async () => { const id = await active(); return id !== t1 && id !== user && !aTabs.includes(id) ? id : null; });
    await app.evaluate(({ webContents }, a) => { const t = global.__windows.list()[0].tabs.find((x) => x.id === a.id); webContents.fromId(t.contentsId).loadURL(a.u); }, { id: mine, u: `${base}/mine` });
    await sleep(400);
    check('(4) a tab the user opened: the button opens a new empty chat', await open() && await waitFor(() => emptyShown()) && ![chatA, chatB, chatC].includes(await chatId()), `${await chatId()} ${await userMsgs()}`);

    // ---- 5. chat D, still running, opened a tab
    await plan('D', 1);
    await app.evaluate(() => global.__slow.add('D'));
    await send('chat-D: open one and keep going');
    const chatD = await chatId();
    const dTab = await waitFor(async () => { const x = await tabsOf(chatD); return x.length === 1 && x[0]; }, 20000);
    check('(5, set up) chat D opened a tab and is still working', dTab != null && Boolean(await waitFor(() => app.evaluate(() => typeof global.__gate === 'function'), 15000)), `${dTab}`);
    await close();
    await show(t3);
    check('(5) on chat A\'s last untouched tab, with chat D working elsewhere: the button shows chat A, not the running chat the tab carried', await open() && await waitFor(() => isChat(chatA)), `${await chatId()} A=${chatA} D=${chatD}`);
    await close();
    await show(dTab);
    check('(5) on chat D\'s tab: the button shows chat D', await open() && await waitFor(() => isChat(chatD)), `${await chatId()} D=${chatD}`);
    check('(5) ...live: still working, its words there', Boolean(await waitFor(async () => (await working()) && /Working/.test(await bodyText()))), await bodyText());
    await close();
    await app.evaluate(() => global.__release());
    await idle();

    // ---- 6. the chat that opened the tab was deleted
    const freshA = await app.evaluate((_e, a) => { const t = global.__windows.list()[0].tabs.find((x) => x.id === a); return t ? a : null; }, t3);
    check('(6, set up) chat A\'s tab is still open', freshA != null, String(freshA));
    await plan('E', 1);
    await show(user);
    await open();
    await ui.click('#new-chat');
    await waitFor(() => emptyShown());
    await send('chat-E: open one');
    await waitFor(async () => /E done/.test(await bodyText()), 20000);
    await idle();
    const chatE = await chatId();
    const eTab = await waitFor(async () => { const x = await tabsOf(chatE); return x.length === 1 && x[0]; });
    await ui.click('#new-chat');
    await waitFor(() => emptyShown());
    await close();
    await ui.evaluate((id) => window.assistant.chats.remove(id), chatE);
    await sleep(400);
    await show(eTab);
    check('(6) the chat that opened the tab was deleted: a new empty chat, no error', await open() && await waitFor(() => emptyShown()) && (await chatId()) !== chatE, `${await chatId()} E=${chatE}`);

    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await app.close().catch(() => {});
    server.close();
  }
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
