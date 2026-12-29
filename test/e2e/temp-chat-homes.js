// Hidden run: what a command-line AI keeps for a temporary chat (its own folder under Lumen's profile, with the conversation and
// the pictures it was shown) goes when the chat is left, when Lumen quits, and at the next start after a crash. The folders are
// written by the test in the engines' layout; no CLI runs and nothing leaves the computer.
require('../helpers/_tmp-cleanup'); // removes the temp folders this suite makes when it exits, pass or fail
const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const os = require('os');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 15000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(100); } return v; };
const DIRS = ['antigravity-chats', 'codex-chats'];

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-tempchat-'));
  const missing = path.join(profile, 'no-such-cli');
  const launch = () => electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, LUMEN_TEST_BACKGROUND: '1', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing } });
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
  let app = await launch();
  try {
    let ui = await app.firstWindow();
    await ui.waitForSelector('.tab');
    const userData = await app.evaluate(({ app: a }) => a.getPath('userData'));
    const homeFiles = (id) => DIRS.map((d) => path.join(userData, d, id, 'conversation.db'));
    const fill = (id) => { for (const f of homeFiles(id)) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'picture'); } };
    const none = (id) => DIRS.every((d) => !fs.existsSync(path.join(userData, d, id)));
    const all = (id) => homeFiles(id).every((f) => fs.existsSync(f));
    const notes = () => { try { return fs.readdirSync(path.join(userData, 'temporary-chats')); } catch { return []; } };
    const inPage = (code) => app.evaluate(async (_e, c) => { const x = global.__chatPage.tabs().find((y) => y.chat); if (!x) return null; try { return await global.__chatPage.contents(x.id).executeJavaScript(c, true); } catch { return null; } }, code);
    const temporaryChat = async () => {
      const before = new Set(notes());
      await waitFor(async () => (await inPage("document.readyState === 'complete' && !document.body.classList.contains('cp-booting')")) === true, 20000);
      await inPage("document.getElementById('cp-more').click(); document.getElementById('cp-temp').click()");
      return waitFor(() => notes().find((n) => !before.has(n)));
    };
    const newChat = () => ui.evaluate(() => document.getElementById('new-chat').click());

    await ui.evaluate(() => document.getElementById('open-chat-page').click());
    fill('0123456789abcdef'); // a normal chat's folders: nothing here may touch them
    const first = await temporaryChat();
    check('a temporary chat is noted when it begins', Boolean(first), JSON.stringify(notes()));
    fill(first);
    await newChat();
    check('starting another chat removes the temporary chat\'s folders', Boolean(await waitFor(() => none(first))), first);
    check('and leaves other chats\' folders alone', all('0123456789abcdef'));

    const second = await temporaryChat();
    fill(second);
    await sleep(300);
    check('the folders stay while the temporary chat is open', all(second), second);
    await app.close();
    check('quitting removes them', none(second) && !notes().includes(second), JSON.stringify(notes()));

    // a crash: the note and the folders are still there at the next start
    fs.mkdirSync(path.join(userData, 'temporary-chats'), { recursive: true });
    fs.writeFileSync(path.join(userData, 'temporary-chats', 'fedcba9876543210'), '');
    fill('fedcba9876543210');
    app = await launch();
    ui = await app.firstWindow();
    await ui.waitForSelector('.tab');
    check('the next start removes what a crash left, with no saved chat needed', Boolean(await waitFor(() => none('fedcba9876543210') && !notes().includes('fedcba9876543210'), 60000)), JSON.stringify(notes()));
  } finally {
    await app.close().catch(() => {});
  }
  console.log(failures ? `\n${failures} FAILED` : '\nAll temporary-chat folder checks passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
