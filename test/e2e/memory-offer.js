// [corrections] "Remember this?" in a real (invisible) window with a fake model: the user corrects the AI, the model suggests a note (the memory tool's
// suggest), and a card under the reply asks. With Bypass permissions on, nothing is saved until Save is pressed (here with the keyboard); Save keeps one
// entry and shows the "Remembered" row; Not now keeps nothing and the same note isn't offered again in that chat. The card says so when the chat holds
// text the user didn't write, never stacks with the skill-update card, and Memory off or a temporary chat has no suggestion at all.
require('../helpers/_tmp-cleanup'); // removes the temp folders this suite makes when it exits, pass or fail
const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const os = require('os');

const waitFor = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 100)); } return v; };

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 600)}`}`); };
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-memory-offer-'));
  const app = await electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test' },
    colorScheme: null,
  });
  try {
    const ui = await app.firstWindow({ timeout: 90000 });
    await ui.waitForSelector('.tab');
    const errors = [];
    ui.on('pageerror', (e) => errors.push(e.message));
    const set = (key, value) => app.evaluate((_e, [k, v]) => global.__settings.backend.set(k, v), [key, value]);
    await set('aiMemory', true);
    await set('skillsSuggest', true);
    await set('askBeforeActing', false);
    await set('bypassPermissions', true);
    // The fake model: suggests the notes named in the message as NOTE[...], one call each, then answers.
    await app.evaluate(() => {
      const fake = global.__fake = { requests: [] };
      global.__agent.getClient = () => ({ beta: { messages: { stream: (params) => {
        const last = params.messages[params.messages.length - 1];
        const blocks = Array.isArray(last?.content) ? last.content : [{ type: 'text', text: String(last?.content) }];
        const results = blocks.filter((b) => b.type === 'tool_result').map((b) => (typeof b.content === 'string' ? b.content : JSON.stringify(b.content)));
        const notes = results.length ? [] : [...blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n').matchAll(/NOTE\[([^\]]+)\]/g)].map((m) => m[1]);
        const hasTool = (params.tools || []).some((t) => t.name === 'memory');
        fake.requests.push({ hasTool, results });
        const content = notes.length && hasTool
          ? notes.map((text, i) => ({ type: 'tool_use', id: `toolu_${fake.requests.length}_${i}`, name: 'memory', input: { action: 'suggest', text } }))
          : [{ type: 'text', text: `Reply ${fake.requests.length}.` }];
        const message = { role: 'assistant', model: 'claude-opus-5', stop_reason: content[0].type === 'text' ? 'end_turn' : 'tool_use', content, usage: { input_tokens: 10, output_tokens: 5 } };
        return { async *[Symbol.asyncIterator]() { if (content[0].type === 'text') yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: content[0].text } }; }, finalMessage: async () => message };
      } } } });
    });
    await ui.evaluate(() => document.getElementById('toggle-sidebar').click());
    await waitFor(() => ui.evaluate(() => window.slashCommands?.list().length > 5));
    const requests = () => app.evaluate(() => global.__fake.requests);
    const live = () => app.evaluate(() => global.__tabChats.runs().filter((r) => r.live).length);
    const send = async (text) => {
      const n = (await requests()).length;
      await ui.evaluate((t) => { const p = document.getElementById('prompt'); p.value = t; p.dispatchEvent(new Event('input')); document.getElementById('composer').requestSubmit(); }, text);
      await waitFor(async () => (await requests()).length > n && (await live()) === 0, 15000);
      await new Promise((r) => setTimeout(r, 400)); // (the card comes right after the run's end)
    };
    const saved = () => ui.evaluate(async () => (await window.assistant.memory.list()).entries.map((e) => e.text));
    const cards = () => ui.evaluate(() => [...document.querySelectorAll('#messages .skill-offer')].map((c) => ({ note: c.classList.contains('note-offer'), text: c.querySelector('.note-offer-text')?.textContent || '', all: c.textContent, buttons: [...c.querySelectorAll('button')].map((b) => b.textContent) })));
    const lastResults = async () => (await requests()).slice(-1)[0].results.join('\n');

    // ---- 1. correction -> card -> Save
    await send('What does the train cost?');
    check('an ordinary message brings no card', (await cards()).length === 0, JSON.stringify(await cards()));
    await send('No, I need prices in euros. NOTE[Give prices in euros] NOTE[Prefers trains]');
    let c = await cards();
    check('a correction brings one card with the exact note, Save and Not now (one a reply, though two were suggested)', c.length === 1 && c[0].note && c[0].text === 'Give prices in euros' && c[0].buttons.join() === 'Save,Not now', JSON.stringify(c));
    check('Bypass permissions doesn\'t accept it: nothing is saved, no file is written', (await saved()).length === 0 && !fs.existsSync(path.join(profile, 'memory.json')), JSON.stringify(await saved()));
    check('the model is told it is only offered', /Nothing is saved unless/.test(await lastResults()) && /Not offered: one note per reply/.test(await lastResults()), await lastResults());
    check('no hint about outside text in a chat with none', !/didn’t write/.test(c[0]?.all || ''), c[0]?.all);
    if (process.env.SHOTS) await ui.screenshot({ path: path.join(process.env.SHOTS, 'memory-offer.png') });
    await ui.focus('.note-offer button');
    await ui.keyboard.press('Enter');
    await waitFor(async () => (await saved()).length === 1);
    check('Save (from the keyboard) keeps that one note', JSON.stringify(await saved()) === '["Give prices in euros"]', JSON.stringify(await saved()));
    const row = await waitFor(() => ui.evaluate(() => { const n = document.querySelector('#messages .memory-note'); return n && { text: n.textContent, focus: n.contains(document.activeElement), cards: document.querySelectorAll('.note-offer').length }; }));
    check('the card becomes the "Remembered" row with Undo and Forget, and keeps the focus', row && /Remembered: Give prices in euros Undo Forget/.test(row.text) && row.focus && row.cards === 0, JSON.stringify(row));
    await ui.keyboard.press('Enter');
    check('Undo there takes it back', await waitFor(async () => (await saved()).length === 0), JSON.stringify(await saved()));

    // ---- 2. Not now
    await send('Stop adding a summary. NOTE[Leave out the closing summary]');
    await ui.evaluate(() => [...document.querySelectorAll('.note-offer button')].pop().click());
    check('Not now removes the card and saves nothing', (await cards()).length === 0 && (await saved()).length === 0);
    await send('Again, no summary. NOTE[Leave out the closing summary]');
    check('the same note is not offered again in that chat', (await cards()).length === 0 && /Do not offer it again/.test(await lastResults()), await lastResults());

    // ---- 3. one card, not two, when a skill was used as well
    const chatId = await app.evaluate(() => {
      global.__skills.store.save({ name: 'export-csv', title: 'Export CSV', description: 'Rows as CSV', prompt: 'Write the rows as CSV.' });
      return global.__tabChats.chatId();
    });
    await app.evaluate((_e, id) => { const s = global.__skills.store.byName('export-csv'); global.__skills.learning.ask(id, '/export-csv', { id: s.id, name: s.name }); }, chatId);
    await send('No, use semicolons instead. NOTE[Separate columns with semicolons]');
    c = await cards();
    check('a corrected skill and a suggested note: only the note\'s card shows', c.length === 1 && c[0].note, JSON.stringify([chatId, c]));
    await ui.evaluate(() => [...document.querySelectorAll('.note-offer button')].pop().click());
    await send('and no header row');
    c = await cards();
    check('...and the skill\'s card comes with the next reply', c.length === 1 && !c[0].note && /Export CSV/.test(c[0].all), JSON.stringify([chatId, c]));

    // ---- 4. outside text, Memory off, a temporary chat
    await app.evaluate(() => { global.__agent.messages.tainted = true; });
    await send('No, in kilometers. NOTE[Distances in kilometers]');
    c = (await cards()).filter((x) => x.note);
    check('in a chat that holds text you didn\'t write, the card says to check it, and Bypass still saves nothing', c.length === 1 && /didn’t write/.test(c[0].all) && (await saved()).length === 0, JSON.stringify(c));
    if (process.env.SHOTS) await ui.screenshot({ path: path.join(process.env.SHOTS, 'memory-offer-checked.png') });
    await set('aiMemory', false);
    await ui.evaluate(() => document.querySelector('.note-offer button').click());
    const gone = await waitFor(() => ui.evaluate(() => /Not saved/.test(document.querySelector('.note-offer')?.textContent || '')));
    check('Save on an old card after Memory was turned off saves nothing and says so', gone && (await saved()).length === 0);
    const before = (await cards()).length;
    await send('No, miles. NOTE[Distances in miles]');
    check('Memory off: the model has no memory tool and no card shows', (await requests()).slice(-1)[0].hasTool === false && (await cards()).length === before);
    await set('aiMemory', true);

    // ---- 5. the full-page chat: the same card; a temporary chat there has none
    await ui.evaluate(() => document.getElementById('open-chat-page').click());
    const inPage = (code) => app.evaluate(async (_e, js) => {
      const t = global.__chatPage.tabs().find((x) => x.chat);
      try { return t ? await global.__chatPage.contents(t.id).executeJavaScript(js, true) : null; } catch (err) { return `ERROR ${err?.message || err}`; }
    }, code);
    await waitFor(async () => (await inPage('document.readyState')) === 'complete' && (await inPage("document.body.classList.contains('cp-booting')")) === false, 20000);
    const pageSend = async (text) => {
      const n = (await requests()).length;
      await inPage(`(() => { const p = document.getElementById('prompt'); p.value = ${JSON.stringify(text)}; p.dispatchEvent(new Event('input')); document.getElementById('composer').requestSubmit(); })()`);
      await waitFor(async () => (await requests()).length > n && (await live()) === 0, 15000);
      await new Promise((r) => setTimeout(r, 400));
    };
    const pageCards = () => inPage("[...document.querySelectorAll('.note-offer-text')].map((e) => e.textContent).join('|')");
    await inPage("document.getElementById('new-chat').click()");
    await new Promise((r) => setTimeout(r, 400));
    await pageSend('No, yards. NOTE[Distances in yards]');
    check('the full-page chat shows the card too', (await pageCards()) === 'Distances in yards', await pageCards());
    await inPage('window.assistant.chats.temporary()');
    await pageSend('No, feet. NOTE[Distances in feet]');
    check('a temporary chat: no memory tool, no card', (await requests()).slice(-1)[0].hasTool === false && !/feet/.test(await pageCards()), JSON.stringify([(await requests()).slice(-1), await pageCards()]));
    check('nothing was saved by any of it', (await saved()).length === 0, JSON.stringify(await saved()));
    check('no page errors', errors.length === 0, errors.join(' | '));
  } catch (err) {
    failures++;
    console.log(`FAIL  the suite threw  -> ${err?.stack || err}`);
  } finally {
    await app.close().catch(() => {});
  }
  console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
  process.exit(failures ? 1 : 0);
})();
