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
  const launch = (extra = []) => electron.launch({ args: [path.join(__dirname, '..', '..'), ...extra], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, LUMEN_TEST_BACKGROUND: '1', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing, ANTHROPIC_API_KEY: 'sk-ant-test' } });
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
    const pageNewChat = () => inPage("document.getElementById('cp-rail-new').click()");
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

    // New chat on the chat page itself: a sidebar that is closed, or was never redrawn, does not hold the folders
    await showTab(chatTab);
    await waitFor(async () => (await openChat()) === backId);
    await pageNewChat();
    const paged = await temporaryChat();
    const pagedId = await openChat();
    await showTab(otherTab);
    await showTab(chatTab);
    await waitFor(async () => (await openChat()) === pagedId, 3000);
    fill(paged);
    await pageNewChat();
    const stays = await temporaryChat();
    check('New chat on the chat page removes the temporary chat\'s folders', Boolean(await waitFor(() => none(paged), 4000)), paged);

    // a chat page still on show (split view) keeps its chat's folders while another tab's chat is the open one
    const staysId = await openChat();
    await app.evaluate((_e, [a, b]) => { global.__agent.browser.switchTab(a); global.__split.open(a, b); global.__agent.browser.switchTab(b); }, [chatTab, otherTab]);
    await waitFor(async () => (await openChat()) !== staysId);
    fill(stays);
    await sleep(6500);
    check('a chat page on show beside the open tab keeps its folders', all(stays) && (await openChat()) !== staysId, `${stays} open=${await openChat()} temp=${staysId}`);
    // the delete fails (a process still holds the folder) more times than the two ordinary passes: it is tried until it works
    await app.evaluate(() => {
      const homes = process.mainModule.require('./src/ai/chat-homes');
      const real = homes.removeTemporaryChatHomes;
      global.__removals = 0;
      homes.removeTemporaryChatHomes = (...a) => (++global.__removals < 3 ? false : real(...a));
      global.__agent.engines.antigravity.prepared = { key: 'stale', at: Date.now(), promise: Promise.resolve({}) };
    });
    await app.evaluate((_e, [a, b]) => { global.__agent.browser.switchTab(a); global.__split.close(a); global.__agent.browser.switchTab(b); }, [chatTab, otherTab]);
    check('once it is off screen the folders go, however many tries that takes', Boolean(await waitFor(() => none(stays), 30000)), `${stays} tries=${await app.evaluate(() => global.__removals)}`);
    check('and Antigravity\'s prepared set-up is forgotten, so hooks.json is written again', await app.evaluate(() => global.__agent.engines.antigravity.prepared === null));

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
    // Two CLIs still running at quit: a one-message Antigravity run, and a Codex that has answered and not exited yet. Lumen's own
    // quit handler has to stop both and wait for them.
    const dirs = DIRS.map((d) => path.join(userData, d, second));
    const pids = await app.evaluate(async (_e, [code, cwds]) => {
      const spawn = process.mainModule.require('child_process').spawn;
      const [agy, codex] = cwds.map((cwd) => spawn(process.execPath, ['-e', code, cwd], { cwd, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore', windowsHide: true }));
      global.__agent.engines.antigravity.active = { tag: 'stand-in', child: agy };
      global.__agent.engines.codex.exitLater(cwds[1], codex, new Promise((r) => codex.once('close', r)));
      return [agy.pid, codex.pid];
    }, [STAND_IN, dirs]);
    check('stand-in processes are writing in the chat\'s folders', Boolean(await waitFor(() => dirs.every((d) => fs.existsSync(path.join(d, 'late'))))));
    const from = Date.now();
    await app.close();
    const tookMs = Date.now() - from;
    await sleep(300);
    const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    check('quitting stops a one-message Antigravity run', !alive(pids[0]), pids[0]);
    check('and a Codex still on its way out', !alive(pids[1]), pids[1]);
    check('quitting removes the folders a process was still using', none(second), JSON.stringify(dirs.filter((d) => fs.existsSync(d))));
    check('and the quit did not hang', tookMs < 15000, tookMs);
    check('the note stays for the next start to look again', notes().includes(second), JSON.stringify(notes()));
    for (const pid of pids) if (alive(pid)) process.kill(pid);

    // a crash: the note and the folders are still there at the next start
    fs.mkdirSync(path.join(userData, 'temporary-chats'), { recursive: true });
    fs.writeFileSync(path.join(userData, 'temporary-chats', 'fedcba9876543210'), '');
    fill('fedcba9876543210');
    app = await launch();
    ui = await app.firstWindow();
    await ui.waitForSelector('.tab');
    check('the next start removes what a crash left, with no saved chat needed', Boolean(await waitFor(() => none('fedcba9876543210') && !notes().includes('fedcba9876543210'), 60000)), JSON.stringify(notes()));
    check('and drops the notes of what was removed at quit', Boolean(await waitFor(() => !notes().includes(second))), JSON.stringify(notes()));

    // opened again while the quit is still waiting: the closing Lumen makes no window, and the user gets a new one once it is gone
    await ui.evaluate(() => document.getElementById('open-chat-page').click());
    const last = await temporaryChat();
    fill(last);
    const seen = path.join(profile, 'second-launch.json');
    await app.evaluate(({ app: a, BrowserWindow }, file) => {
      const need = process.mainModule.require;
      const note = (more) => need('fs').appendFileSync(file, `${JSON.stringify(more)}\n`);
      let arrived;
      const second = new Promise((r) => { arrived = r; });
      // the wait is held until the second launch has arrived (3 s at most, inside the quit guard's 4 s)
      need('./src/ai/cli-utils').killedExited = () => Promise.race([second.then(() => new Promise((r) => setTimeout(r, 500))), new Promise((r) => setTimeout(r, 3000))]);
      a.relaunch = () => note({ relaunch: true });
      a.on('second-instance', () => { setTimeout(() => { note({ second: true, windows: BrowserWindow.getAllWindows().length }); arrived(); }, 200); });
      a.once('will-quit', () => setImmediate(() => { a.emit('activate'); a.emit('activate'); note({ activated: true, windows: BrowserWindow.getAllWindows().length }); }));
    }, seen);
    const closing = app.close();
    await sleep(300);
    const next = await launch(['https://relaunch.invalid/']);
    await closing;
    app = next;
    ui = await app.firstWindow();
    await ui.waitForSelector('.tab');
    const lines = fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
    const second2 = lines.find((l) => l.second);
    const activated = lines.find((l) => l.activated);
    check('the second launch arrived while the first was still quitting, which made no window for it', Boolean(second2) && second2.windows === 0, JSON.stringify(lines));
    check('a Dock click during the wait makes no window and asks for one relaunch', Boolean(activated) && activated.windows === 0 && lines.filter((l) => l.relaunch).length === 1, JSON.stringify(lines));
    check('the second launch then runs as Lumen, with its link', Boolean(await waitFor(() => app.evaluate(() => global.__windows.list().some((w) => w.tabs.some((t) => /relaunch\.invalid/.test(t.url || '')))))), 'no tab');
    check('and the temporary chat\'s folders are gone', none(last), last);
  } finally {
    await app.close().catch(() => {});
  }
  console.log(failures ? `\n${failures} FAILED` : '\nAll temporary-chat folder checks passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
