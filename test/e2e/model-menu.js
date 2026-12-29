// The reasoning effort a chat picks in the composer's model menu, in one hidden app with a stand-in for the Claude API. It is per chat (saved with it, a
// new chat starts on the default, an older chat brings its own back) and the same on lumen://chat: an "Effort" row (only for models that take one), a
// quiet suffix on the picker button, the choice reaching the request (src/ai/effort.js).
// (The Usage saver switch under it is one setting for every chat and needs a restart: test/e2e/usage-saver.js. Antigravity's own effort levels need its
// engine: test/e2e/agy-effort-picker.js.)
const { launchLumen, waitFor } = require('../helpers/_lumen-app'); // first: it loads the app reaper before playwright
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
  } finally {
    await quit();
  }
  finish();
})().catch((err) => { console.error(err); process.exit(1); });
