// The two choices a chat makes in the composer's model menu, in one hidden app with a stand-in for the Claude API. Both are per chat (saved with it, a
// new chat starts on the default, an older chat brings its own back) and the same on lumen://chat:
//   reasoning effort: an "Effort" row (only for models that take one), a quiet suffix on the picker button, the choice reaching the
//     request (src/ai/effort.js);
//   [long memory]: the Long memory switch at the bottom of the menu, off by default, a keyboard stop after the effort row.
// (Antigravity's own effort levels need its engine: test/e2e/agy-effort-picker.js.) LONG_MEMORY_SHOT=<dir>: also saves pictures of the open menu, off and on.
const { launchLumen, waitFor } = require('../helpers/_lumen-app'); // first: it loads the app reaper before playwright
const fs = require('fs');
const path = require('path');
const { check, part, finish } = require('../helpers/_checks')({ clip: 300 });

(async () => {
  const { app, ui, errors, close: quit } = await launchLumen({ env: { ANTHROPIC_API_KEY: 'sk-ant-test' } });

  // A stand-in for the Claude API: records each request, answers at once.
  await app.evaluate(() => {
    global.__params = [];
    global.__agent.getClient = () => ({
      beta: { messages: { stream: (params) => {
        global.__params.push(JSON.parse(JSON.stringify({ ...params, system: undefined })));
        const message = { role: 'assistant', model: params.model, stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 10 }, content: [{ type: 'text', text: 'reply' }] };
        return { async *[Symbol.asyncIterator]() { yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'reply' } }; }, finalMessage: async () => message };
      } } },
    });
  });
  const lastParams = () => app.evaluate(() => global.__params[global.__params.length - 1]);
  const send = async (text) => {
    await ui.fill('#prompt', text);
    await ui.press('#prompt', 'Enter');
    await ui.waitForFunction(() => !document.getElementById('send').classList.contains('stop') && document.querySelectorAll('.msg').length > 0, null, { timeout: 8000 });
    await ui.waitForTimeout(300);
  };
  const button = '.composer-bar .picker-button';
  const open = async () => { await ui.click(button); await ui.waitForSelector('.composer-bar .picker-menu:not([hidden])'); };
  const close = async () => { await ui.keyboard.press('Escape'); await ui.waitForSelector('.composer-bar .picker-menu[hidden]', { state: 'attached' }); };
  // lumen://chat on the open chat -> a function that runs code in it.
  const openChatPage = async () => {
    await ui.evaluate(() => document.getElementById('open-chat-page').click());
    const pageTab = await waitFor(async () => (await app.evaluate(() => global.__chatPage.tabs())).find((t) => t.chat && /chat-page\.html$/.test(t.url)));
    const inPage = (code) => app.evaluate(async (_e, [id, c]) => { try { return await global.__chatPage.contents(id).executeJavaScript(c, true); } catch (err) { return 'ERROR ' + (err?.message || err); } }, [pageTab?.id, code]);
    await waitFor(async () => (await inPage("document.readyState === 'complete' && Boolean(document.querySelector('.picker-button'))")) === true);
    return inPage;
  };
  // History's other chat (there are two), once `there` says its settings are back; History is closed again.
  const openOlderChat = async (there) => {
    await ui.click('#chat-history');
    await ui.waitForSelector('#chat-list:not([hidden]) .chat-item');
    await ui.evaluate(() => [...document.querySelectorAll('.chat-item')].find((li) => !li.classList.contains('current')).querySelector('.chat-open').click());
    await waitFor(there);
    if (await ui.evaluate(() => !document.getElementById('chat-list').hidden)) await ui.click('#chat-history');
    await ui.waitForSelector('#chat-list', { state: 'hidden' });
  };
  // One part on a clean state: one new tab, no chats, the sidebar open on a new chat with Opus 5.5. The page errors of the part are its own check.
  const fresh = (name, run) => part(name, async () => {
    const before = await app.evaluate(() => global.__windows.list()[0].tabs.map((t) => t.id));
    await ui.click('#new-tab');
    await waitFor(() => app.evaluate((_e, n) => global.__windows.list()[0].tabs.length > n, before.length));
    for (const id of before) await ui.evaluate((i) => document.querySelector(`#tabs .tab[data-id="${i}"] .tab-close`).click(), id);
    const alone = await waitFor(() => app.evaluate(() => global.__windows.list()[0].tabs.length === 1));
    await ui.evaluate((ids) => Promise.all(ids.map((id) => window.assistant.chats.remove(id))), await app.evaluate(() => global.__chats.store().list().map((c) => c.id)));
    if (!(await ui.evaluate(() => document.getElementById('toggle-sidebar').getAttribute('aria-pressed') === 'true'))) await ui.evaluate(() => document.getElementById('toggle-sidebar').click());
    await ui.waitForTimeout(500);
    await ui.click('#new-chat');
    const clean = await waitFor(() => ui.evaluate(() => !document.querySelector('.msg')));
    const left = await app.evaluate(() => global.__chats.store().list().length);
    if (!alone || !clean || left) throw new Error(`no clean start: alone ${alone}, empty chat ${clean}, ${left} chats`);
    await ui.selectOption('#model', 'claude-opus-5-5');
    await ui.waitForTimeout(300);
    errors.length = 0;
    try { await run(); } finally { check(`no page errors (${name})`, errors.length === 0, errors.join(' | ')); }
  });

  try {
    await fresh('effort', async () => {
      const row = () => ui.evaluate(() => {
        const r = document.querySelector('.composer-bar .picker-effort');
        return r && !r.hidden ? { opts: [...r.querySelectorAll('.picker-effort-opt')].map((b) => b.textContent), on: r.querySelector('.picker-effort-opt.on')?.textContent, hint: r.querySelector('.picker-effort-hint').textContent } : null;
      });
      const tag = () => ui.evaluate(() => { const t = document.querySelector('.composer-bar .picker-effort-tag'); return t && !t.hidden ? t.textContent : ''; });
      const chatEffort = () => ui.evaluate(() => window.assistant.getSettings().then((s) => s.effort));

      // ---- Opus 5.5 takes an effort (low, medium, high); Auto is the default
      check('a new chat starts on Auto: no suffix on the button', (await tag()) === '' && (await chatEffort()) === '', await tag());
      await open();
      let r = await row();
      check('the menu has an Effort row: Auto, Low, Med, High (Opus 5.5)', r && r.opts.join() === 'Auto,Low,Med,High' && r.on === 'Auto', JSON.stringify(r));
      const sized = await ui.evaluate(() => { const b = document.querySelector('.composer-bar .picker-button').getBoundingClientRect(); return { w: b.width, h: b.height }; });
      // Arrow keys: Tab from the search field reaches the control, Right chooses Low then Med, Left goes back.
      await ui.keyboard.press('Tab');
      check('Tab from the search field lands on the effort control', await ui.evaluate(() => document.activeElement?.classList.contains('picker-effort-opt')), 'not focused');
      await ui.keyboard.press('ArrowRight');
      await ui.keyboard.press('ArrowRight');
      r = await row();
      check('Right arrow twice chooses Med, and the hint says what it trades', r?.on === 'Med' && /balanced/i.test(r.hint), JSON.stringify(r));
      await ui.keyboard.press('ArrowLeft');
      r = await row();
      check('Left arrow goes back to Low', r?.on === 'Low', JSON.stringify(r));
      await ui.keyboard.press('ArrowRight');
      await ui.waitForTimeout(200);
      check('the choice is the chat’s (main has Medium) and shows as a quiet suffix', (await chatEffort()) === 'medium' && (await tag()) === '· Med', `${await chatEffort()} ${await tag()}`);
      await close();
      const after = await ui.evaluate(() => { const b = document.querySelector('.composer-bar .picker-button').getBoundingClientRect(); return { w: b.width, h: b.height }; });
      check('the picker button grows by its suffix only (same height, no new element in the toolbar)', after.h === sized.h && after.w - sized.w < 60 && (await ui.evaluate(() => document.querySelectorAll('.composer-bar .picker-effort-tag').length)) === 1, JSON.stringify({ sized, after }));

      // ---- it reaches the request
      await send('what is the capital of France');
      let p = await lastParams();
      check('Medium reaches the request as output_config.effort (over the built-in low for a short question)', p.model === 'claude-opus-5-5' && p.output_config?.effort === 'medium', JSON.stringify(p.output_config));
      await open();
      await ui.click('.composer-bar .picker-effort-opt[data-level="high"]');
      await close();
      await send('and Spain');
      p = await lastParams();
      check('High reaches the next request', p.output_config?.effort === 'high', JSON.stringify(p.output_config));

      // ---- saved with the chat
      const chatId = await app.evaluate(() => global.__chats.id());
      const saved = await waitFor(() => app.evaluate((_e, id) => global.__chats.store().load(id)?.settings?.effort, chatId));
      check('the effort is saved with the chat', saved === 'high', String(saved));

      // ---- a new chat starts on Auto; the old one keeps its own
      await ui.click('#new-chat');
      await waitFor(() => ui.evaluate(() => !document.querySelector('.msg')));
      check('a new chat is back on Auto (no suffix)', (await chatEffort()) === '' && (await tag()) === '', `${await chatEffort()} ${await tag()}`);
      await send('a new topic');
      p = await lastParams();
      check('a new chat sends the built-in effort again (Auto: nothing changed)', p.output_config?.effort !== 'high', JSON.stringify(p.output_config));
      await openOlderChat(async () => (await chatEffort()) === 'high');
      check('opening the older chat brings its High back', (await chatEffort()) === 'high' && (await tag()) === '· High', `${await chatEffort()} ${await tag()}`);

      // ---- a model with no effort control: no row
      await ui.selectOption('#model', 'claude-haiku-5-5');
      await ui.waitForTimeout(300);
      await open();
      check('a model with no effort control (Haiku 5.5) has no Effort row, and no suffix', (await row()) === null && (await tag()) === '', JSON.stringify(await row()));
      await close();
      await ui.selectOption('#model', 'auto');
      await ui.waitForTimeout(300);
      await open();
      check('Auto (the model) has no Effort row either', (await row()) === null, JSON.stringify(await row()));
      await close();

      // ---- lumen://chat
      await ui.selectOption('#model', 'claude-opus-5-5');
      await ui.waitForTimeout(300);
    const inPage = await openChatPage();
      check('lumen://chat shows the same suffix for the chat', (await waitFor(async () => (await inPage("document.querySelector('.composer-bar .picker-effort-tag:not([hidden])')?.textContent || ''")) === '· High')) === true, await inPage("document.querySelector('.composer-bar .picker-effort-tag')?.textContent"));
      await inPage("document.querySelector('.composer-bar .picker-button').click()");
      const pageRow = await waitFor(async () => inPage("[...document.querySelectorAll('.composer-bar .picker-effort:not([hidden]) .picker-effort-opt')].map((b) => b.textContent).join()"));
      check('lumen://chat has the Effort row in its model menu', pageRow === 'Auto,Low,Med,High', String(pageRow));
      await inPage("document.querySelector('.composer-bar .picker-effort-opt[data-level=\"low\"]').click()");
      await waitFor(async () => (await chatEffort()) === 'low');
      check('a pick made on the page is the chat’s everywhere (the sidebar follows)', (await chatEffort()) === 'low' && (await waitFor(async () => (await tag()) === '· Low')) === true, `${await chatEffort()} ${await tag()}`);
    });

    await fresh('long memory', async () => {
      const shotDir = process.env.LONG_MEMORY_SHOT || '';
      const row = () => ui.evaluate(() => {
        const r = document.querySelector('.composer-bar .picker-memory');
        if (!r || r.hidden) return null;
        const sw = r.querySelector('.picker-memory-switch');
        const box = r.getBoundingClientRect();
        return { label: r.querySelector('label').textContent, on: sw.checked, role: sw.getAttribute('role'), hint: r.querySelector('.picker-effort-hint').textContent, described: document.getElementById(sw.getAttribute('aria-describedby'))?.textContent || '', h: box.height, swW: sw.getBoundingClientRect().width };
      });
      const chatMemory = () => ui.evaluate(() => window.assistant.getSettings().then((s) => s.longMemory));
      const shot = async (name) => { if (shotDir) { fs.mkdirSync(shotDir, { recursive: true }); await ui.screenshot({ path: path.join(shotDir, name) }); } };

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
      await openOlderChat(async () => (await chatMemory()) === true);
      await open();
      check('opening the older chat brings its Long memory back', (await chatMemory()) === true && (await row())?.on === true, `${await chatMemory()} ${JSON.stringify(await row())}`);
      await close();

      // ---- lumen://chat
    const inPage = await openChatPage();
      await inPage("document.querySelector('.composer-bar .picker-button').click()");
      const pageOn = await waitFor(async () => (await inPage("(() => { const r = document.querySelector('.composer-bar .picker-memory:not([hidden])'); return r ? String(r.querySelector('.picker-memory-switch').checked) : ''; })()")) || null);
      check('lumen://chat has the Long memory row, on for this chat', pageOn === 'true', String(pageOn));
      await inPage("document.querySelector('.composer-bar .picker-memory-switch').click()");
      await waitFor(async () => (await chatMemory()) === false);
      check('a switch flipped on the page is the chat\'s everywhere', (await chatMemory()) === false, String(await chatMemory()));
    });
  } finally {
    await quit();
  }
  finish();
})().catch((err) => { console.error(err); process.exit(1); });
