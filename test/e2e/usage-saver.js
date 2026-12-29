// [usage saver] The switch at the bottom of the composer's model menu: off by default (long chats), a keyboard stop after the effort row, one
// setting for every chat (this one, a new one, an older one, lumen://chat and Settings show the same), and what the engines are told follows it.
// USAGE_SAVER_SHOT=<dir>: also saves a picture of the open menu, off and on.
require('../helpers/_app-reaper'); // first, before playwright: this run's Lumen is stopped when the run ends, however it ends
const { _electron: electron } = require('playwright-core');
const fs = require('fs');
const os = require('os');
const path = require('path');

(async () => {
  const profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-saver-')));
  const missing = path.join(profile, 'no-such-cli');
  const launch = () => electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing },
  });
  const app = await launch();
  const ui = await app.firstWindow();
  const errors = [];
  ui.on('pageerror', (e) => errors.push(e.message));
  await ui.waitForSelector('.tab');
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 300)}`}`); };
  const waitFor = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } return v; };
  const shotDir = process.env.USAGE_SAVER_SHOT || '';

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
    const r = document.querySelector('.composer-bar .picker-saver');
    if (!r || r.hidden) return null;
    const sw = r.querySelector('.picker-saver-switch');
    const box = r.getBoundingClientRect();
    return { label: r.querySelector('label').textContent, on: sw.checked, role: sw.getAttribute('role'), hint: r.querySelector('.picker-effort-hint').textContent, described: document.getElementById(sw.getAttribute('aria-describedby'))?.textContent || '', h: box.height, swW: sw.getBoundingClientRect().width };
  });
  const saver = () => ui.evaluate(() => window.assistant.getSettings().then((s) => s.usageSaver));
  const longChats = () => app.evaluate(() => global.__agent.longChats());
  const shot = async (name) => { if (shotDir) { fs.mkdirSync(shotDir, { recursive: true }); await ui.screenshot({ path: path.join(shotDir, name) }); } };

  await ui.evaluate(() => document.getElementById('toggle-sidebar').click());
  await ui.waitForTimeout(500);
  await ui.selectOption('#model', 'claude-opus-5-5');
  await ui.waitForTimeout(300);

  // ---- off by default, under the effort row
  check('Usage saver is off by default, and chats are long', (await saver()) === false && (await longChats()) === true, `${await saver()} ${await longChats()}`);
  await open();
  let r = await row();
  check('the menu has a Usage saver row with a switch, off', r && r.label === 'Usage saver' && r.on === false && r.role === 'switch', JSON.stringify(r));
  check('off, the hint says long chats are on and use more (and describes the switch)', r && /Long chats are on/.test(r.hint) && /uses more/.test(r.hint) && r.described === r.hint, JSON.stringify(r));
  check('the row sits below the effort row, inside the menu', await ui.evaluate(() => { const m = document.querySelector('.composer-bar .picker-menu'); const e = m.querySelector('.picker-effort'); const l = m.querySelector('.picker-saver'); return Boolean(e && l && !e.hidden && e.getBoundingClientRect().bottom <= l.getBoundingClientRect().top + 1 && l.getBoundingClientRect().bottom <= m.getBoundingClientRect().bottom + 1); }), 'order');
  await shot('usage-saver-off.png');

  // ---- keyboard: search field, effort control, then the switch; Space turns it on
  await ui.keyboard.press('Tab');
  await ui.keyboard.press('Tab');
  check('Tab, Tab from the search field lands on the switch (after the effort control)', await ui.evaluate(() => document.activeElement?.classList.contains('picker-saver-switch')), await ui.evaluate(() => document.activeElement?.className));
  await ui.keyboard.press('Space');
  await ui.waitForTimeout(200);
  r = await row();
  check('Space turns it on, and the hint says it stays on for all chats, which use less', r?.on === true && /Stays on for all chats/.test(r.hint) && /summarized at about 100k tokens/.test(r.hint) && /uses less/.test(r.hint), JSON.stringify(r));
  check('main has it, and chats are no longer long', (await waitFor(async () => (await saver()) === true)) === true && (await longChats()) === false, `${await saver()} ${await longChats()}`);
  check('the menu stayed open', await ui.evaluate(() => !document.querySelector('.composer-bar .picker-menu').hidden), 'closed');
  await shot('usage-saver-on.png');
  await close();

  // ---- a click on the label turns it off and on again
  await open();
  await ui.click('.composer-bar .picker-saver label');
  await waitFor(async () => (await saver()) === false);
  check('a click on the label turns it off', (await saver()) === false && (await row())?.on === false, JSON.stringify(await row()));
  await ui.click('.composer-bar .picker-saver-switch');
  await waitFor(async () => (await saver()) === true);
  check('a click on the switch turns it back on', (await saver()) === true && (await row())?.on === true, JSON.stringify(await row()));
  await close();

  // ---- one setting for every chat: saved in Settings, not with the chat
  await send('a first topic');
  const first = await app.evaluate(() => { const id = global.__chats.id(); return { id, own: global.__agent.messages.settings }; });
  check('it is a setting, and nothing of it is kept with the chat', (await app.evaluate(() => global.__settings.backend.prefs().usageSaver)) === true && !('longMemory' in first.own) && !('usageSaver' in first.own), JSON.stringify(first.own));
  await ui.click('#new-chat');
  await waitFor(() => ui.evaluate(() => !document.querySelector('.msg')));
  await open();
  check('a new chat has it on too', (await saver()) === true && (await row())?.on === true, `${await saver()} ${JSON.stringify(await row())}`);

  // ---- changed in Settings while the menu's window is open
  await app.evaluate(() => global.__settings.backend.set('usageSaver', false));
  check('turned off in Settings, the menu\'s switch follows and chats are long again', (await waitFor(async () => (await row())?.on === false)) === true && (await longChats()) === true, JSON.stringify(await row()));
  await app.evaluate(() => global.__settings.backend.set('usageSaver', true));
  await waitFor(async () => (await row())?.on === true);
  await close();

  // ---- lumen://chat
  await ui.evaluate(() => document.getElementById('open-chat-page').click());
  const pageTab = await waitFor(async () => (await app.evaluate(() => global.__chatPage.tabs())).find((t) => t.chat && /chat-page\.html$/.test(t.url)));
  const inPage = (code) => app.evaluate(async (_e, [id, c]) => { try { return await global.__chatPage.contents(id).executeJavaScript(c, true); } catch (err) { return 'ERROR ' + (err?.message || err); } }, [pageTab?.id, code]);
  await waitFor(async () => (await inPage("document.readyState === 'complete' && Boolean(document.querySelector('.picker-button'))")) === true);
  await inPage("document.querySelector('.composer-bar .picker-button').click()");
  const pageOn = await waitFor(async () => (await inPage("(() => { const r = document.querySelector('.composer-bar .picker-saver:not([hidden])'); return r ? String(r.querySelector('.picker-saver-switch').checked) : ''; })()")) || null);
  check('lumen://chat has the Usage saver row, on', pageOn === 'true', String(pageOn));
  await inPage("document.querySelector('.composer-bar .picker-saver-switch').click()");
  await waitFor(async () => (await saver()) === false);
  check('a switch flipped on the page is flipped everywhere', (await saver()) === false && (await longChats()) === true, String(await saver()));

  check('no page errors', errors.length === 0, errors.join(' | '));

  // ---- always on: still on after a restart, without touching it again
  await app.evaluate(() => global.__settings.backend.set('usageSaver', true));
  await app.close();
  const again = await launch();
  const ui2 = await again.firstWindow();
  await ui2.waitForSelector('.tab');
  const kept = await ui2.evaluate(() => window.assistant.getSettings().then((s) => s.usageSaver));
  check('turned on once, it is still on after a restart', kept === true && (await again.evaluate(() => global.__agent.longChats())) === false, String(kept));
  await again.close();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* best effort */ }
  console.log(failures ? `${failures} failed` : 'all passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
