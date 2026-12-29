// [sidebar chat] A tab is switched and a message sent at once: the switched-to chat is still on its way to the sidebar when Enter is pressed, and
// its arrival used to draw over the message just sent, whose reply was then never shown (first seen as desktop-card-replay failing at its first
// prompt). The order is forced here: the pushed chat is held until main has the message, the one order a real race can give. A stubbed provider:
// no network, no key. Hidden Lumen, throwaway profile.
// Run: node scripts/test/e2e-lock.js run -- node test/e2e/chat-send-during-sync.js
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const waitFor = async (fn, ms = 20000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(100); } return v; };

(async () => {
  let failures = 0;
  const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 600)}`}`); };
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'csds-profile-'));
  const missing = path.join(profile, 'no-such-cli');
  let app = null;
  try {
    app = await electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing } });
    const ui = await app.firstWindow({ timeout: 90000 });
    await ui.waitForSelector('.tab');

    await app.evaluate(() => {
      global.__agent.getClient = () => ({ beta: { messages: { stream: (params) => {
        const last = params.messages[params.messages.length - 1];
        const said = typeof last.content === 'string' ? last.content : last.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ');
        const text = `Answer to ${/(one|two) question/.exec(said)?.[0] || 'something'}.`;
        return { async *[Symbol.asyncIterator]() { yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }; }, finalMessage: async () => ({ role: 'assistant', model: 'claude-opus-5', stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 5 } }) };
      } } } });
      global.__settings.backend.set('sidebarNewChat', false);
      global.__settings.backend.set('oneChatPerTab', true);
      global.__settings.backend.set('autoNewChat', false);
    });

    await ui.evaluate(() => document.getElementById('toggle-sidebar').click());
    await waitFor(() => ui.evaluate(() => Boolean(document.getElementById('prompt')?.offsetParent)));
    const tabIds = () => ui.evaluate(() => [...document.querySelectorAll('.tab')].map((t) => Number(t.dataset.id)));
    const firstTab = (await tabIds())[0];
    const otherId = await app.evaluate(async () => global.__agent.browser.openTab('about:blank')?.id ?? null) ?? (await tabIds()).find((id) => id !== firstTab);
    const switchTo = (id) => app.evaluate((_e, t) => global.__chatPage.switchTab(t), id);
    const send = (text) => ui.evaluate((t) => { const p = document.getElementById('prompt'); p.value = t; p.dispatchEvent(new Event('input')); document.getElementById('composer').requestSubmit(); }, text);
    const shown = () => ui.evaluate(() => ({ user: [...document.querySelectorAll('#messages .msg.user')].map((e) => e.textContent.trim()), reply: [...document.querySelectorAll('#messages .msg.assistant')].map((e) => e.textContent.trim()), working: Boolean(document.querySelector('#messages .working')) }));
    const settled = (n) => waitFor(async () => { const s = await shown(); return s.reply.length >= n && !s.working ? s : null; }, 8000);

    await switchTo(firstTab);
    await sleep(500);
    await send('one question');
    check('the first chat answers', Boolean(await settled(1)), J(await shown()));
    await switchTo(otherId);
    check('the other tab has its own, empty chat', Boolean(await waitFor(async () => ((await shown()).user.length === 0 ? true : null), 8000)), J(await shown()));

    // The push of the first tab's chat is held, and let go the moment main gets the message: after it was typed, before anything of its reply.
    await app.evaluate(({ ipcMain, webContents }, url) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL() === url);
      const send = wc.send.bind(wc);
      let held = null;
      wc.send = (ch, ...a) => { if (ch === 'chat:sync' && !held) { held = [ch, ...a]; return undefined; } return send(ch, ...a); };
      ipcMain.prependOnceListener('agent:ask', () => { wc.send = send; global.__released = Boolean(held); if (held) send(...held); });
    }, ui.url());
    await switchTo(firstTab);
    await send('two question');
    const s = await settled(2);
    check('the order under test happened', (await app.evaluate(() => global.__released)) === true);
    check('the message sent while its chat was on the way stays, with its reply and the chat before it', Boolean(s) && s.user.join('|').includes('one question') && s.user.join('|').includes('two question') && s.user.length === 2 && /two question/.test(s.reply.at(-1) || ''), J(await shown()));
  } catch (err) {
    failures++;
    console.log('FAIL  threw', err && err.stack);
  } finally {
    if (app) await app.close().catch(() => {});
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* busy */ }
  }
  console.log(failures ? `${failures} failed` : 'all passed');
  process.exit(failures ? 1 : 0);
})();
