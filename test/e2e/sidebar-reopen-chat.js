// [sidebar keeps its chat] Closing the AI sidebar on a tab and opening it again on that tab brings back the same chat (main.js
// rememberSidebarChat / chat:sidebar-target 'kept', features/sidebar-tabs.js rememberChat, renderer/sidebar-open.js), with a fake
// model and invisible windows (LUMEN_TEST_BACKGROUND=1):
//   1. close → open on the same tab: the same chat id and messages, its unsent draft, scrolled where it was
//   2. with a tab switch in between (the other tab opens its sidebar on a new chat of its own): both tabs get their own chat back
//   3. a chat picked from History, or a New chat, is the one that comes back (the last one open there)
//   4. a chat deleted while the sidebar was closed: a new empty chat, no error
//   5. a reply still being written: it keeps going with the sidebar closed and shows, live, when it opens
//   6. after a restart the tab's sidebar opens on the same chat again
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await Promise.resolve(fn()).catch(() => null); if (v) return v; await sleep(80); } return v; };

// Every reply is "Reply to <word>" and thirty paragraphs (so the chat scrolls); a message that says "slow" waits for global.__release().
const fakeModel = (app) => app.evaluate(() => {
  global.__gate = null;
  global.__release = () => { global.__gate?.(); };
  global.__agent.getClient = () => ({ beta: { messages: { stream: (params) => {
    const last = params.messages.at(-1);
    const word = (/say (\w+)|(slow)/.exec(JSON.stringify(last.content)) || []).slice(1).find(Boolean) || 'x';
    const slow = word === 'slow';
    const text = `Reply to ${word}\n\n${Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1} of the answer to ${word}.`).join('\n\n')}`;
    const message = { role: 'assistant', model: 'claude-opus-5', stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 5 } };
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
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
  const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(`<!doctype html><title>Page ${req.url}</title><body><h1>PAGE</h1></body>`); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-sidebarreopen-'));
  const launch = () => electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, LUMEN_TEST_BACKGROUND: '1', ANTHROPIC_API_KEY: 'sk-ant-test' },
    timeout: 30000,
  });
  let app = await launch();
  try {
    let ui = await app.firstWindow();
    await ui.waitForSelector('.tab');
    const errors = [];
    const watchErrors = () => ui.on('pageerror', (e) => errors.push(e.message));
    watchErrors();
    await fakeModel(app);

    const pressed = () => ui.evaluate(() => document.getElementById('toggle-sidebar').getAttribute('aria-pressed') === 'true');
    const settled = () => ui.evaluate(() => !document.body.classList.contains('sidebar-moving') && !document.body.classList.contains('sidebar-hidden'));
    const closedDone = () => ui.evaluate(() => document.body.classList.contains('sidebar-hidden'));
    const open = async () => { await ui.evaluate(() => document.getElementById('toggle-sidebar').click()); return waitFor(async () => (await pressed()) && (await settled())); };
    const close = async () => { if (await pressed()) await ui.evaluate(() => document.getElementById('toggle-sidebar').click()); return waitFor(async () => !(await pressed()) && (await closedDone())); };
    const userMsgs = () => ui.evaluate(() => [...document.querySelectorAll('#messages .msg.user')].map((e) => e.textContent.trim()));
    const emptyShown = () => ui.evaluate(() => !document.getElementById('empty').hidden);
    const shown = () => app.evaluate(() => global.__tabChats.shown());
    const openChat = () => app.evaluate(() => global.__tabChats.chatId());
    const draft = () => ui.evaluate(() => document.getElementById('prompt').value);
    const working = () => ui.evaluate(() => document.getElementById('send').classList.contains('stop'));
    const idle = () => waitFor(() => app.evaluate(() => global.__tabChats.runs().every((r) => !r.live)), 10000);
    const stored = () => app.evaluate(() => global.__chats.store().list().map((c) => c.id));
    const active = () => app.evaluate(() => global.__windows.list().find((w) => w.current)?.activeId ?? global.__windows.list()[0].activeId);
    const show = async (id) => { await app.evaluate((_e, i) => global.__agent.browser.switchTab(i), id); await waitFor(async () => (await active()) === id); await sleep(300); };
    const ask = async (text) => {
      const before = await ui.evaluate(() => document.querySelectorAll('#messages .msg.assistant').length);
      await ui.fill('#prompt', text);
      await ui.press('#prompt', 'Enter');
      return waitFor(() => ui.evaluate((n) => document.querySelectorAll('#messages .msg.assistant').length > n && /Paragraph 30/.test(document.querySelector('#messages .msg.assistant:last-of-type')?.textContent || ''), before), 10000);
    };
    // How far up from the bottom the conversation is scrolled.
    const fromBottom = () => ui.evaluate(() => { const m = document.getElementById('messages'); return Math.round(m.scrollHeight - m.scrollTop - m.clientHeight); });
    const scrollUp = async () => {
      await ui.evaluate(() => { const m = document.getElementById('messages'); m.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true })); m.scrollTop = Math.round((m.scrollHeight - m.clientHeight) * 0.4); });
      await sleep(400);
      return fromBottom();
    };
    const sameSpot = async (want) => { const got = await waitFor(async () => { const v = await fromBottom(); return Math.abs(v - want) <= 8 ? v : null; }, 3000); return got != null ? true : `${await fromBottom()} vs ${want}`; };
    const readable = () => waitFor(() => app.evaluate(() => global.__chats.store().list().every((c) => Boolean(global.__chats.store().load(c.id)))), 10000);
    const pickFromHistory = async (re) => {
      await readable();
      await ui.click('#chat-history');
      await waitFor(() => ui.evaluate(() => !document.getElementById('chat-list').hidden));
      const ok = await waitFor(() => ui.evaluate((src) => { const b = [...document.querySelectorAll('#chat-list .chat-item .chat-open')].find((x) => new RegExp(src).test(x.textContent)); if (b) b.click(); return Boolean(b); }, re.source));
      await ui.evaluate(() => { if (!document.getElementById('chat-list').hidden) document.getElementById('chat-history').click(); });
      return ok;
    };

    check('the setting "Sidebar button starts a new chat" is on (the default)', await app.evaluate(() => global.__settings.backend.prefs?.().sidebarNewChat ?? true) !== false, 'off');
    await app.evaluate(({ webContents }, u) => { const t = global.__windows.list()[0].tabs[0]; webContents.fromId(t.contentsId).loadURL(u); }, `${base}/a`);
    await waitFor(() => app.evaluate(() => /\/a$/.test(global.__windows.list()[0].tabs[0].url)));
    const tabA = await active();

    // 1. close → open on the same tab
    check('tab A: the first open shows a new empty chat', await open() && await emptyShown(), await userMsgs());
    check('three replies arrive', await ask('say one') && await ask('say two') && await ask('say three'), JSON.stringify(await userMsgs()));
    const chatA = await shown();
    const spotA = await scrollUp();
    check('the conversation is scrolled up', spotA > 200, spotA);
    await ui.fill('#prompt', 'my unsent draft');
    await sleep(300);
    const savedBefore = (await stored()).length;
    check('closing the sidebar', await close(), 'still open');
    check('opening it again on tab A', await open(), 'closed');
    check('...shows the same chat (same id, the open chat too)', (await shown()) === chatA && (await openChat()) === chatA && !(await emptyShown()), `${await shown()} ${await openChat()} vs ${chatA}`);
    check('...with its messages', JSON.stringify(await userMsgs()) === JSON.stringify(['say one', 'say two', 'say three']), JSON.stringify(await userMsgs()));
    check('...its unsent draft', (await draft()) === 'my unsent draft', await draft());
    { const r = await sameSpot(spotA); check('...scrolled where it was', r === true, r); }
    check('no new chat was made', (await stored()).length === savedBefore, `${(await stored()).length} vs ${savedBefore}`);

    // 2. a tab switch in between
    const spotA2 = await fromBottom();
    await close();
    const tabB = await app.evaluate((_e, u) => global.__agent.browser.openTab(u).id, `${base}/b`);
    await show(tabB);
    check('tab B (no chat of its own yet): the button opens a new empty chat', await open() && await emptyShown() && (await shown()) !== chatA, `${await shown()} ${await userMsgs()}`);
    check('a reply arrives in tab B', await ask('say four'), JSON.stringify(await userMsgs()));
    const chatB = await shown();
    await close();
    await show(tabA);
    check('back on tab A: the sidebar stays closed', !(await pressed()), 'open');
    check('tab A: opening shows chat A again', await open() && (await shown()) === chatA && JSON.stringify(await userMsgs()) === JSON.stringify(['say one', 'say two', 'say three']), `${await shown()} ${await userMsgs()}`);
    check('tab A: its draft is back', (await draft()) === 'my unsent draft', await draft());
    { const r = await sameSpot(spotA2); check('tab A: scrolled where it was', r === true, r); }
    await close();
    await show(tabB);
    check('tab B: opening shows chat B again', await open() && (await shown()) === chatB && JSON.stringify(await userMsgs()) === JSON.stringify(['say four']), `${await shown()} ${await userMsgs()}`);
    await close();

    // 3. the chat last open there is the one that comes back
    await show(tabA);
    await open();
    await ui.fill('#prompt', '');
    check('History opens chat B in tab A', await pickFromHistory(/say four/) && await waitFor(async () => (await shown()) === chatB), `${await shown()}`);
    await close();
    check('reopening tab A shows chat B, the one picked there', await open() && (await shown()) === chatB && JSON.stringify(await userMsgs()) === JSON.stringify(['say four']), `${await shown()} ${await userMsgs()}`);
    await ui.click('#new-chat');
    const chatE = await waitFor(async () => (await emptyShown()) && (await shown()) !== chatB && (await shown()));
    check('New chat in the sidebar shows an empty chat', Boolean(chatE), `${await shown()}`);
    await close();
    check('reopening shows that new chat (not chat A or B), still empty', await open() && (await shown()) === chatE && await emptyShown(), `${await shown()} ${await userMsgs()}`);

    // 4. a chat deleted while the sidebar was closed
    check('History opens chat A in tab A again', await pickFromHistory(/say one/) && await waitFor(async () => (await shown()) === chatA), `${await shown()}`);
    await close();
    await ui.evaluate((id) => window.assistant.chats.remove(id), chatA);
    await sleep(300);
    check('a deleted chat: opening shows a new empty chat', await open() && await emptyShown() && (await shown()) !== chatA && (await userMsgs()).length === 0, `${await shown()} ${await userMsgs()}`);

    // 5. a reply still being written
    await ui.fill('#prompt', 'slow please');
    await ui.press('#prompt', 'Enter');
    await waitFor(() => app.evaluate(() => typeof global.__gate === 'function'));
    const chatS = await shown();
    await close();
    check('the reply goes on with the sidebar closed', await app.evaluate((_e, id) => global.__tabChats.runs().some((r) => r.chatId === id && r.live), chatS), 'not live');
    check('opening shows the same chat, still working', await open() && (await shown()) === chatS && await waitFor(() => working()), `${await shown()} ${chatS}`);
    await app.evaluate(() => global.__release());
    await idle();
    check('its reply finished in the open sidebar', await waitFor(() => ui.evaluate(() => /Paragraph 30 of the answer to slow/.test(document.getElementById('messages').textContent))), 'no reply');
    await close();

    // 6. after a restart
    await readable();
    await sleep(500);
    await app.close();
    app = await launch();
    ui = await app.firstWindow();
    await ui.waitForSelector('.tab');
    watchErrors();
    await fakeModel(app);
    const tabA2 = await waitFor(() => app.evaluate(() => global.__windows.list()[0].tabs.find((t) => /\/a$/.test(t.url || t.pendingUrl || ''))?.id), 10000);
    check('after a restart tab A is back', tabA2 != null, JSON.stringify(await app.evaluate(() => global.__windows.list()[0].tabs.map((t) => t.url))));
    await show(tabA2);
    check('after a restart: the sidebar on tab A opens on the same chat', await open() && (await shown()) === chatS && (await userMsgs()).some((t) => /slow/.test(t)), `${await shown()} vs ${chatS} ${await userMsgs()}`);

    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await app.close().catch(() => {});
    server.close();
  }
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
