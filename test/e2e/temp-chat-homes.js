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
// A stand-in for a CLI still running at quit: its working folder is the chat's home (Windows cannot remove that while it runs)
// and it keeps writing there.
const STAND_IN = "const fs = require('fs'), path = require('path'), dir = process.argv[1]; setInterval(() => { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'late'), 'x'); } catch {} }, 5);";
// The model is faked (no request leaves the computer): a reply waits until the test lets it go.
const fakeModel = (app) => app.evaluate(() => {
  let release;
  const held = new Promise((r) => { release = r; });
  global.__release = release;
  global.__agent.getClient = () => ({ beta: { messages: { stream: () => ({
    async *[Symbol.asyncIterator]() { global.__inflight = true; yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'working' } }; await held; },
    finalMessage: async () => ({ role: 'assistant', model: 'claude-opus-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }], usage: { input_tokens: 1, output_tokens: 1 } }),
  }) } } });
});

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-tempchat-'));
  const missing = path.join(profile, 'no-such-cli');
  const launch = () => electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, LUMEN_TEST_BACKGROUND: '1', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing, ANTHROPIC_API_KEY: 'sk-ant-test' } });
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

    // left and back again within seconds: what the chat writes after the return stays
    const chatTab = await app.evaluate(() => global.__chatPage.tabs().find((t) => t.chat).id);
    const showTab = (id) => app.evaluate((_e, i) => global.__agent.browser.switchTab(i), id);
    const openChat = () => app.evaluate(() => global.__tabChats.chatId());
    const back = await temporaryChat();
    const backId = await openChat();
    const otherTab = await app.evaluate(() => global.__agent.browser.openTab('about:blank').id);
    await newChat();
    await waitFor(async () => (await openChat()) !== backId);
    await showTab(chatTab);
    check('going back to its tab opens the temporary chat again', Boolean(await waitFor(async () => (await openChat()) === backId, 5000)), await openChat());
    fill(back); // as a message sent now would
    await sleep(6500);
    check('a chat left and opened again keeps its folders', all(back), back);
    await showTab(otherTab);
    check('and leaving it again removes them', Boolean(await waitFor(() => none(back))), back);

    // left while it is still replying: its folders stay until the reply ends
    await showTab(chatTab);
    await newChat();
    const busy = await temporaryChat();
    const busyId = await openChat();
    await fakeModel(app);
    await inPage("(() => { const p = document.getElementById('prompt'); p.value = 'take your time'; p.dispatchEvent(new Event('input', { bubbles: true })); p.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()");
    check('the temporary chat is replying', Boolean(await waitFor(() => app.evaluate(() => global.__inflight === true))));
    fill(busy);
    await showTab(otherTab);
    await waitFor(async () => (await openChat()) !== busyId);
    await sleep(6500);
    check('a temporary chat left mid-reply keeps its folders while it replies', all(busy), busy);
    await app.evaluate(() => global.__release());
    check('and they go when the reply ends', Boolean(await waitFor(() => none(busy))), busy);

    await showTab(chatTab);
    await newChat();
    const second = await temporaryChat();
    fill(second);
    await sleep(300);
    check('the folders stay while the temporary chat is open', all(second), second);
    const dir = path.join(userData, 'antigravity-chats', second);
    await app.evaluate(({ app: a }, [code, cwd]) => {
      const need = process.mainModule.require;
      const child = need('child_process').spawn(process.execPath, ['-e', code, cwd], { cwd, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore', windowsHide: true });
      global.__standIn = child.pid;
      a.on('will-quit', () => need('./src/ai/cli-utils').killTree(child)); // as features/ai-agents.js ends the kept processes
    }, [STAND_IN, dir]);
    check('a stand-in process is writing in the chat\'s folder', Boolean(await waitFor(() => fs.existsSync(path.join(dir, 'late')))));
    const pid = await app.evaluate(() => global.__standIn);
    const from = Date.now();
    await app.close();
    const tookMs = Date.now() - from;
    await sleep(300);
    const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    check('quitting removes the folders a process was still using', none(second), `${fs.existsSync(dir) && fs.readdirSync(dir)} alive=${alive()}`);
    check('the process was stopped, and the quit did not hang', !alive() && tookMs < 15000, `alive=${alive()} ms=${tookMs}`);
    check('the note stays for the next start to look again', notes().includes(second), JSON.stringify(notes()));
    if (alive()) process.kill(pid);

    // a crash: the note and the folders are still there at the next start
    fs.mkdirSync(path.join(userData, 'temporary-chats'), { recursive: true });
    fs.writeFileSync(path.join(userData, 'temporary-chats', 'fedcba9876543210'), '');
    fill('fedcba9876543210');
    app = await launch();
    ui = await app.firstWindow();
    await ui.waitForSelector('.tab');
    check('the next start removes what a crash left, with no saved chat needed', Boolean(await waitFor(() => none('fedcba9876543210') && !notes().includes('fedcba9876543210'), 60000)), JSON.stringify(notes()));
    check('and drops the notes of what was removed at quit', Boolean(await waitFor(() => !notes().includes(second))), JSON.stringify(notes()));
  } finally {
    await app.close().catch(() => {});
  }
  console.log(failures ? `\n${failures} FAILED` : '\nAll temporary-chat folder checks passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
