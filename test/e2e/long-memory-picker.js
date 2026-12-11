// [long memory] The chat's Long memory switch at the bottom of the composer's model menu: off by default, a keyboard stop after the
// effort row, per chat (saved with it, new chats start off, an older chat brings its own back), and the same on lumen://chat.
// LONG_MEMORY_SHOT=<dir>: also saves a picture of the open menu, off and on.
require('../helpers/_app-reaper'); // first, before playwright: this run's Lumen is stopped when the run ends, however it ends
const { _electron: electron } = require('playwright-core');
const fs = require('fs');
const os = require('os');
const path = require('path');

(async () => {
  const profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-longmem-')));
  const missing = path.join(profile, 'no-such-cli');
  const app = await electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing },
  });
  const ui = await app.firstWindow();
  const errors = [];
  ui.on('pageerror', (e) => errors.push(e.message));
  await ui.waitForSelector('.tab');
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 300)}`}`); };
  const waitFor = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } return v; };
  const shotDir = process.env.LONG_MEMORY_SHOT || '';

  // A stand-in for the Claude API: answers at once.
  await app.evaluate(() => {
    global.__agent.getClient = () => ({
      beta: { messages: { stream: (params) => {
        const message = { role: 'assistant', model: params.model, stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 10 }, content: [{ type: 'text', text: 'reply' }] };
        return { async *[Symbol.asyncIterator]() { yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'reply' } }; }, finalMessage: async () => message };
      } } },
    });
  });
  const send = async (text) => {
    await ui.fill('#prompt', text);
    await ui.press('#prompt', 'Enter');
    await ui.waitForFunction(() => !document.getElementById('send').classList.contains('stop') && document.querySelectorAll('.msg').length > 0, null, { timeout: 8000 });
    await ui.waitForTimeout(300);
  };
  const button = '.composer-bar .picker-button';
  const open = async () => { await ui.click(button); await ui.waitForSelector('.composer-bar .picker-menu:not([hidden])'); };
  const close = async () => { await ui.keyboard.press('Escape'); await ui.waitForSelector('.composer-bar .picker-menu[hidden]', { state: 'attached' }); };
  const row = () => ui.evaluate(() => {
    const r = document.querySelector('.composer-bar .picker-memory');
    if (!r || r.hidden) return null;
    const sw = r.querySelector('.picker-memory-switch');
    const box = r.getBoundingClientRect();
    return { label: r.querySelector('label').textContent, on: sw.checked, role: sw.getAttribute('role'), hint: r.querySelector('.picker-effort-hint').textContent, described: document.getElementById(sw.getAttribute('aria-describedby'))?.textContent || '', h: box.height, swW: sw.getBoundingClientRect().width };
  });
  const chatMemory = () => ui.evaluate(() => window.assistant.getSettings().then((s) => s.longMemory));
  const shot = async (name) => { if (shotDir) { fs.mkdirSync(shotDir, { recursive: true }); await ui.screenshot({ path: path.join(shotDir, name) }); } };

  await ui.evaluate(() => document.getElementById('toggle-sidebar').click());
  await ui.waitForTimeout(500);
  await ui.selectOption('#model', 'claude-opus-5-5');
  await ui.waitForTimeout(300);

  // ---- off by default, under the effort row
  check('a new chat starts with Long memory off', (await chatMemory()) === false, String(await chatMemory()));
  await open();
  let r = await row();
  check('the menu has a Long memory row with a switch, off', r && r.label === 'Long memory' && r.on === false && r.role === 'switch', JSON.stringify(r));
  check('off, the hint says long chats are summarized to save usage (and describes the switch)', r && /summarized at about 100k tokens/.test(r.hint) && r.described === r.hint, JSON.stringify(r));
  check('the row sits below the effort row, inside the menu', await ui.evaluate(() => { const m = document.querySelector('.composer-bar .picker-menu'); const e = m.querySelector('.picker-effort'); const l = m.querySelector('.picker-memory'); return Boolean(e && l && !e.hidden && e.getBoundingClientRect().bottom <= l.getBoundingClientRect().top + 1 && l.getBoundingClientRect().bottom <= m.getBoundingClientRect().bottom + 1); }), 'order');
  await shot('long-memory-off.png');

  // ---- keyboard: search field, effort control, then the switch; Space turns it on
  await ui.keyboard.press('Tab');
  await ui.keyboard.press('Tab');
  check('Tab, Tab from the search field lands on the switch (after the effort control)', await ui.evaluate(() => document.activeElement?.classList.contains('picker-memory-switch')), await ui.evaluate(() => document.activeElement?.className));
  await ui.keyboard.press('Space');
  await ui.waitForTimeout(200);
  r = await row();
  check('Space turns it on, and the hint says it remembers more and costs more', r?.on === true && /Remembers more/.test(r.hint) && /costs more/.test(r.hint), JSON.stringify(r));
  check('main has it for the open chat', (await waitFor(async () => (await chatMemory()) === true)) === true, String(await chatMemory()));
  check('the menu stayed open', await ui.evaluate(() => !document.querySelector('.composer-bar .picker-menu').hidden), 'closed');
  await shot('long-memory-on.png');
  await close();

  // ---- a click on the label turns it off and on again
  await open();
  await ui.click('.composer-bar .picker-memory label');
  await waitFor(async () => (await chatMemory()) === false);
  check('a click on the label turns it off', (await chatMemory()) === false && (await row())?.on === false, JSON.stringify(await row()));
  await ui.click('.composer-bar .picker-memory-switch');
  await waitFor(async () => (await chatMemory()) === true);
  check('a click on the switch turns it back on', (await chatMemory()) === true && (await row())?.on === true, JSON.stringify(await row()));
  await close();

  // ---- saved with the chat
  await send('remember this chat for a long time');
  const chatId = await app.evaluate(() => global.__chats.id());
  const saved = await waitFor(() => app.evaluate((_e, id) => global.__chats.store().load(id)?.settings?.longMemory, chatId));
  check('Long memory is saved with the chat', saved === true, String(saved));

  // ---- a new chat starts off; the old one keeps its own
  await ui.click('#new-chat');
  await waitFor(() => ui.evaluate(() => !document.querySelector('.msg')));
  await open();
  check('a new chat is back to off (main and the switch)', (await chatMemory()) === false && (await row())?.on === false, `${await chatMemory()} ${JSON.stringify(await row())}`);
  await close();
  await send('a new topic');
  await ui.click('#chat-history');
  await ui.waitForSelector('#chat-list:not([hidden]) .chat-item');
  await ui.evaluate(() => [...document.querySelectorAll('.chat-item')].find((li) => !li.classList.contains('current')).querySelector('.chat-open').click());
  await waitFor(async () => (await chatMemory()) === true);
  if (await ui.evaluate(() => !document.getElementById('chat-list').hidden)) await ui.click('#chat-history');
  await ui.waitForSelector('#chat-list', { state: 'hidden' });
  await open();
  check('opening the older chat brings its Long memory back', (await chatMemory()) === true && (await row())?.on === true, `${await chatMemory()} ${JSON.stringify(await row())}`);
  await close();

  // ---- lumen://chat
  await ui.evaluate(() => document.getElementById('open-chat-page').click());
  const pageTab = await waitFor(async () => (await app.evaluate(() => global.__chatPage.tabs())).find((t) => t.chat && /chat-page\.html$/.test(t.url)));
  const inPage = (code) => app.evaluate(async (_e, [id, c]) => { try { return await global.__chatPage.contents(id).executeJavaScript(c, true); } catch (err) { return 'ERROR ' + (err?.message || err); } }, [pageTab?.id, code]);
  await waitFor(async () => (await inPage("document.readyState === 'complete' && Boolean(document.querySelector('.picker-button'))")) === true);
  await inPage("document.querySelector('.composer-bar .picker-button').click()");
  const pageOn = await waitFor(async () => (await inPage("(() => { const r = document.querySelector('.composer-bar .picker-memory:not([hidden])'); return r ? String(r.querySelector('.picker-memory-switch').checked) : ''; })()")) || null);
  check('lumen://chat has the Long memory row, on for this chat', pageOn === 'true', String(pageOn));
  await inPage("document.querySelector('.composer-bar .picker-memory-switch').click()");
  await waitFor(async () => (await chatMemory()) === false);
  check('a switch flipped on the page is the chat\'s everywhere', (await chatMemory()) === false, String(await chatMemory()));

  check('no page errors', errors.length === 0, errors.join(' | '));
  await app.close();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* best effort */ }
  console.log(failures ? `${failures} failed` : 'all passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
