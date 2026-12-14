// [schedule] The Assistant and the schedule in a real (invisible) window with a fake model (ai/schedule.js, agent.js, main.js):
//  - /assistant on the chat page starts a new chat and makes it the Assistant; its requests carry the Assistant's note and the schedule tool
//  - telling it "a thermo exam tomorrow at 2pm, remind me an hour before" saves the item (encrypted, schedule.json) and says so in the chat
//  - once saved, the chat is named Assistant and pinned; /assistant from another chat opens it again
//  - a NEW chat asking "when is my exam?" gets the item in its system prompt and what's on at the end of its message
//  - the reminder is a notification an hour before (Lumen's test hook records it instead of showing it)
//  - Settings → AI → Instructions and memory → Schedule lists the item and deletes it; the switch off takes the tool and the block away
// Hidden: LUMEN_TEST_BACKGROUND=1, a temp profile, no network, no key.
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const os = require('os');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(100); } return v; };
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 600)}`}`); };
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-e2e-profile-'));
  const missing = path.join(profile, 'no-such-cli.exe');
  const app = await electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing },
  });
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
  const day = ymd(tomorrow);
  try {
    const ui = await app.firstWindow({ timeout: 90000 });
    await ui.waitForSelector('.tab');
    const errors = [];
    ui.on('pageerror', (e) => errors.push(e.message));
    await app.evaluate(() => { global.__settings.backend.set('sidebarNewChat', false); });
    await app.evaluate((_e, date) => {
      const fake = global.__fake = { requests: [] };
      global.__agent.getClient = () => ({ beta: { messages: { stream: (params) => {
        const last = params.messages[params.messages.length - 1];
        const blocks = Array.isArray(last?.content) ? last.content : [];
        const result = blocks.find((b) => b.type === 'tool_result');
        const typed = typeof last?.content === 'string' ? last.content : blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
        fake.requests.push({ system: (params.system || []).map((s) => s.text).join('\n'), user: typed, tools: (params.tools || []).map((t) => t.name), result: result ? JSON.stringify(result.content) : '' });
        let content; let stop = 'end_turn';
        if (result) content = [{ type: 'text', text: 'Saved.' }];
        else if (/THERMOEXAM/.test(typed)) { content = [{ type: 'tool_use', id: 'toolu_s1', name: 'schedule', input: { action: 'add', title: 'Thermo exam', kind: 'event', date, time: '14:00', end: '16:00', where: 'Richards 300', remind: 60 } }]; stop = 'tool_use'; }
        else content = [{ type: 'text', text: 'Plain reply.' }];
        const message = { role: 'assistant', model: 'claude-opus-5', stop_reason: stop, content, usage: { input_tokens: 10, output_tokens: 5 } };
        return { async *[Symbol.asyncIterator]() { if (content[0].type === 'text') yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: content[0].text } }; }, finalMessage: async () => message };
      } } } });
    }, day);
    check('schedule.js is not loaded at startup', !(await app.evaluate(() => global.__schedule.loaded())));

    await ui.evaluate(() => document.getElementById('open-chat-page').click());
    const inPage = (code) => app.evaluate(async (_e, c) => {
      const t = global.__chatPage.tabs().find((x) => x.chat);
      if (!t) return null;
      try { return await global.__chatPage.contents(t.id).executeJavaScript(c, true); } catch (err) { return `ERROR ${err?.message || err}`; }
    }, code);
    await waitFor(async () => (await inPage('document.readyState')) === 'complete' && (await inPage("document.body.classList.contains('cp-booting')")) === false, 20000);
    const send = (text) => inPage(`(() => { const p = document.getElementById('prompt'); p.value = ${JSON.stringify(text)}; p.dispatchEvent(new Event('input')); document.getElementById('composer').requestSubmit(); })()`);
    const live = () => app.evaluate(() => global.__tabChats.runs().filter((r) => r.live).length);
    const settled = async () => { await waitFor(async () => (await live()) === 0, 15000); await sleep(300); };
    const lastRequest = () => app.evaluate(() => global.__fake.requests[global.__fake.requests.length - 1]);
    const slashRun = (name) => inPage(`window.slashCommands.list().find((c) => c.name === ${JSON.stringify(name)}).run({}).then((r) => JSON.stringify(r))`);
    const chatList = () => inPage('window.assistant.chats.list()');

    // ---- /assistant makes the Assistant
    check('/assistant is a chat command', await inPage("window.slashCommands.list().some((c) => c.name === 'assistant')"));
    const first = await slashRun('assistant');
    const assistantId = await waitFor(() => app.evaluate(() => global.__schedule.assistant()));
    check('/assistant starts a chat and makes it the Assistant', JSON.parse(first || '{}').ok === true && /^[a-f0-9]{16}$/.test(assistantId || ''), first);
    check('and says what it is for', /This is your Assistant/.test(await inPage("[...document.querySelectorAll('.notice')].map((n) => n.textContent).join(' ')")));

    // ---- tell it
    await send('I have a THERMOEXAM tomorrow at 2pm in Richards 300, remind me an hour before');
    await settled();
    const reqs = await app.evaluate(() => global.__fake.requests);
    const asked = reqs.find((r) => /THERMOEXAM/.test(r.user) && !r.result);
    check('the Assistant\'s request carries its note, the schedule tool and what\'s on', Boolean(asked) && asked.system.includes('<personal_assistant>') && asked.tools.includes('schedule') && /<schedule_now>[\s\S]*Now: /.test(asked.user), JSON.stringify(asked && { tools: asked.tools, user: asked.user.slice(-400) }));
    const items = await app.evaluate(() => global.__schedule.store().list());
    check('the item is saved with its day, time, place and reminder', items.length === 1 && items[0].title === 'Thermo exam' && items[0].date === day && items[0].time === '14:00' && items[0].where === 'Richards 300' && items[0].remind === 60 && items[0].source === assistantId, JSON.stringify(items));
    const userData = await app.evaluate(({ app: a }) => a.getPath('userData'));
    const raw = fs.readFileSync(path.join(userData, 'schedule.json'), 'utf8');
    check('schedule.json is encrypted (no plain text on disk)', !raw.includes('Thermo') && JSON.parse(raw).enc);
    const toolResult = reqs.find((r) => r.result)?.result || '';
    check('the AI is told what was saved', /Saved to the schedule as \[[a-f0-9]{8}\]: Thermo exam/.test(toolResult), toolResult);
    check('the chat says it was added', await waitFor(() => inPage(`[...document.querySelectorAll('.notice')].some((n) => /Added to your schedule: Thermo exam/.test(n.textContent))`)), await inPage("[...document.querySelectorAll('.notice')].map((n) => n.textContent).join(' | ')"));
    const named = await waitFor(async () => { const l = await chatList(); const c = (l?.chats || l || []).find?.((x) => x.id === assistantId); return c && c.title === 'Assistant' && c.pinned ? c : null; });
    check('once saved, it is named Assistant and pinned', Boolean(named), JSON.stringify(await chatList()).slice(0, 400));

    // ---- a new chat knows it
    await inPage("document.getElementById('new-chat').click()");
    await sleep(500);
    await send('When is my exam?');
    await settled();
    const later = await lastRequest();
    check('a new chat\'s system prompt has the schedule', later.system.includes('<lumen_schedule>') && /Thermo exam · \w{3} \d{4}-\d{2}-\d{2} 14:00–16:00, reminder 1 h before · Richards 300/.test(later.system) && !later.system.includes('<personal_assistant>'), later.system.slice(-700));
    check('its message ends with what\'s on, and the tool is offered', /<schedule_now>[\s\S]*14:00–16:00 Thermo exam \(Richards 300\)/.test(later.user) && later.tools.includes('schedule'), later.user.slice(-500));
    await send('Thanks, that is all');
    await settled();
    const unrelated = await lastRequest();
    check('an unrelated message gets no what\'s on (the prompt still knows the schedule)', !unrelated.user.includes('<schedule_now>') && unrelated.system.includes('Thermo exam'), unrelated.user.slice(-300));
    await send('Tell me a joke about cats');
    await settled();
    const unrelated2 = await lastRequest();
    check('two unrelated messages on, the tool is no longer listed (every request pays for it)', !unrelated2.tools.includes('schedule') && !unrelated2.user.includes('<schedule_now>'), JSON.stringify({ tools: unrelated2.tools.slice(-12) }));

    // ---- /assistant again opens it
    const again = await slashRun('assistant');
    const shown = await waitFor(async () => (await inPage('window.assistant.chats.list().then((l) => l.current)')) === assistantId);
    check('/assistant from another chat opens the Assistant', JSON.parse(again || '{}').ok === true && Boolean(shown), again);
    check('with no second Assistant made', (await app.evaluate(() => global.__schedule.assistant())) === assistantId);

    // ---- the reminder
    const remindAt = new Date(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), 13, 0, 5).getTime();
    await app.evaluate((_e, at) => global.__schedule.remindNow(at), remindAt);
    const reminders = await app.evaluate(() => global.__schedule.reminders());
    check('an hour before, a notification with the time and place', reminders.length === 1 && reminders[0].title === 'Thermo exam' && reminders[0].body === `${day} at 14:00–16:00 · Richards 300`, JSON.stringify(reminders));
    await app.evaluate((_e, at) => global.__schedule.remindNow(at + 60000), remindAt);
    check('and only once', (await app.evaluate(() => global.__schedule.reminders())).length === 1);

    // ---- Settings lists it and deletes it
    const sid = await app.evaluate(() => global.__settings.open('memory'));
    const run = (code) => app.evaluate(async (_e, [i, c]) => { try { return await global.__settings.contents(i).executeJavaScript(c, true); } catch (err) { return `ERROR ${err?.message || err}`; } }, [sid, code]);
    const listed = await waitFor(() => run(`(() => { const r = document.querySelector('#schedule-list .item'); return r && /Thermo exam/.test(r.textContent) && /14:00–16:00/.test(r.textContent) ? r.textContent : false; })()`), 15000);
    check('Settings → AI → Instructions and memory → Schedule lists it with its time', Boolean(listed), await run("document.getElementById('schedule-list')?.textContent || 'no list'"));
    check('with its switch', await run("Boolean(document.getElementById('pref-aiSchedule'))"));
    await run(`(() => { document.querySelector('#schedule-list .item button:not(.danger)').click(); return true; })()`);
    await sleep(200);
    await run(`(() => { const row = document.querySelector('#schedule-list .item'); const t = row.querySelector('input[type=time]'); t.value = '15:00'; row.querySelector('button.primary').click(); return true; })()`);
    const edited = await waitFor(async () => { const l = await app.evaluate(() => global.__schedule.store().list()); return l[0]?.time === '15:00' && l[0]?.end === '16:00' ? l[0] : null; });
    check('Edit changes its time', Boolean(edited), JSON.stringify(await app.evaluate(() => global.__schedule.store().list())));
    await run(`(() => { document.querySelector('#schedule-list .item button.danger').click(); return true; })()`);
    check('Delete removes it', Boolean(await waitFor(async () => (await app.evaluate(() => global.__schedule.store().list())).length === 0)));

    // ---- off
    await app.evaluate(() => global.__schedule.store().add({ title: 'Lab report', kind: 'deadline', date: 'tomorrow' }));
    await app.evaluate(() => global.__settings.backend.set('aiSchedule', false));
    await inPage("document.getElementById('new-chat').click()");
    await sleep(500);
    await send('what is due tomorrow?');
    await settled();
    const off = await lastRequest();
    check('with the switch off: no tool, no block, no what\'s on', !off.tools.includes('schedule') && !off.system.includes('<lumen_schedule>') && !off.user.includes('<schedule_now>'), JSON.stringify({ tools: off.tools }));
    check('and /assistant says it is off', /off/.test(JSON.parse((await slashRun('assistant')) || '{}').message || ''));

    check('no page errors', errors.length === 0, errors.join(' | '));
  } catch (err) {
    failures++;
    console.log(`FAIL  the suite ran to the end  -> ${err.stack || err}`);
  } finally {
    await app.close().catch(() => {});
  }
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
