// [approval wait] A tool call waiting on an approval card nobody has answered says so before the MCP client's time limit, instead of
// ending in a bare timeout the model then talks past (ai/approval-wait.js, features/ai-agents.js mcpCallToolFor). The call is parked
// with its card open: the same call again picks up the answer, runs once (never twice), and a "no" is said as a "no". Also: Lumen's own
// Claude Code runs get a long MCP `timeout`, so their per-request timer (60 s by default for an HTTP server) does not cut a card short.
// Hidden (LUMEN_TEST_BACKGROUND=1), own temp profile, local pages only, no key, no model.
//   node test/e2e/approval-wait.js
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');

const WAIT_MS = 1500; // the test's stand-in for the client's limit (50 s for an outside agent: OUTSIDE_WAIT_MS)

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 700)}`}`); };
  let hits = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/hit') { hits++; res.end('ok'); return; }
    res.setHeader('content-type', 'text/html');
    if (req.url === '/manual.pdf') { res.setHeader('content-type', 'application/pdf'); res.end(['%PDF-1.4', '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj', '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj', '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj', 'trailer<</Root 1 0 R>>', '%%EOF'].join('\n')); return; }
    if (req.url === '/upload') { res.end('<!doctype html><title>Upload</title><label>Resume <input type="file" id="f"></label>'); return; }
    res.end('<!doctype html><title>Go</title><button onclick="fetch(\'/hit\')">Go</button>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const root = path.join(__dirname, '..', '..');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-approval-wait-'));
  const env = { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_TEST_BACKGROUND: '1' };
  const app = await electron.launch({ args: [root], env, colorScheme: null });
  try {
    const ui = await app.firstWindow({ timeout: 90000 });
    const errors = [];
    ui.on('pageerror', (e) => errors.push(e.message));
    await ui.waitForSelector('.tab');

    // The engine config: Lumen's own Claude Code runs give its MCP entry a timeout far past 60 s (the same number the wait uses).
    const cc = require('../../src/ai/claude-code.js');
    const aw = require('../../src/ai/approval-wait.js');
    const cfg = { timeout: cc.mcpConfigFor({ http: { mcpUrl: 'http://127.0.0.1:1/mcp', mcpToken: 't' } }).mcpServers.lumen.timeout, engine: aw.ENGINE_TOOL_TIMEOUT_MS, outside: aw.OUTSIDE_WAIT_MS, ccConst: cc.ENGINE_TOOL_TIMEOUT_MS };
    check('Claude Code engine runs: the lumen MCP entry has a timeout of at least 10 minutes (not the 60 s per-request default)', cfg.timeout >= 600000 && cfg.timeout === cfg.engine && cfg.ccConst === cfg.engine, JSON.stringify(cfg));
    check('outside agents: the waiting result comes before a 60 s client limit', cfg.outside > 0 && cfg.outside < 60000, JSON.stringify(cfg));

    await app.evaluate((_e, ms) => { global.__mcpSharedWindow = true; global.__approvalWaitMs = ms; }, WAIT_MS);
    // One tab for the whole test, put in front before each step (the shared window's calls act on the tab in front, and a tab Lumen opens
    // itself after start, such as a new-tab page, must not take them).
    const tabId = await app.evaluate(() => global.__agent.browser.activeTab().id);
    const front = () => app.evaluate((_e, id) => { if (global.__agent.browser.activeTab()?.id !== id) global.__agent.browser.switchTab(id); }, tabId);
    const load = async (url) => { await front(); await app.evaluate(async (_e, u) => { await global.__agent.execute('navigate', { url: u }).catch(() => {}); }, url); }; // (Lumen's own navigate: a loadURL from the new-tab page can be cut short by it)
    // One call from an outside agent (session `key`; each key is its own session, so its own approvals). -> { ms, isError, text }
    const call = async (key, name, args) => { await front(); return app.evaluate(async (_e, [k, n, a]) => {
      global.__awSessions ||= {};
      const s = (global.__awSessions[k] ||= { approvedHosts: new Set(), clientName: 'Wait Check', controller: new AbortController() });
      const t0 = Date.now();
      const r = await global.__mcpCallTool(n, a, s);
      return { ms: Date.now() - t0, isError: Boolean(r.isError), text: (r.content || []).map((c) => c.text || '').join('\n') };
    }, [key, name, args]); };
    const cards = () => app.evaluate(() => [...global.__agent.pendingApprovals.keys()]);
    const answer = (ok) => app.evaluate((_e, v) => { for (const id of [...global.__agent.pendingApprovals.keys()]) global.__agent.resolveApproval(id, v); }, ok);
    const until = async (fn, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (await fn()) return true; return false; };
    const WAITING = /^Waiting for the user's OK: Lumen is showing them a card \("[^"]+"\)/;

    // 1. An unanswered card: the call comes back before the limit with a plain waiting result, and the card stays open.
    await load(`${base}/`);
    hits = 0;
    const first = await call('a', 'click', { text: 'Go' });
    check('a call waiting on an unanswered card returns "waiting for the user\'s OK" (not a timeout), soon after the limit', first.isError && WAITING.test(first.text) && first.ms >= WAIT_MS - 100 && first.ms < WAIT_MS + 6000, JSON.stringify(first));
    check('...which names the card, says it is not the result, and says to ask the user and call again with the same input', /interact with 127\.0\.0\.1/.test(first.text) && /not the tool's result/.test(first.text) && /call click again with the same input/.test(first.text), first.text);
    check('...and the card is still open for the user to answer', (await cards()).length === 1, JSON.stringify(await cards()));
    check('...and nothing was clicked', hits === 0, String(hits));

    // 2. The same call again while still unanswered: waiting again, and no second card.
    const again = await call('a', 'click', { text: 'Go' });
    check('the same call again, still unanswered: waiting again, with the same one card (none added)', again.isError && WAITING.test(again.text) && (await cards()).length === 1, JSON.stringify({ again, cards: await cards() }));

    // 3. The same call again, answered while it waits: the real result, and one click.
    const joined = call('a', 'click', { text: 'Go' });
    await new Promise((r) => setTimeout(r, 300));
    await answer(true);
    const done = await joined;
    await until(() => hits > 0, 3000);
    check('answered while the call waits: the call gets the real result', !done.isError && !/Waiting for the user's OK/.test(done.text) && /Go|Went|Clicked/i.test(done.text), JSON.stringify(done));
    check('...and the button was pressed exactly once', hits === 1, String(hits));
    check('...and no card is left', (await cards()).length === 0, JSON.stringify(await cards()));

    // 4. Answered with no call waiting (the user answers after the model was told to wait): the parked call runs then, once, and the
    //    call made after that gets its result without pressing again.
    await load(`${base}/`);
    hits = 0;
    const parked = await call('b', 'click', { text: 'Go' });
    check('a second agent (its own approvals): waiting', parked.isError && WAITING.test(parked.text), JSON.stringify(parked));
    await answer(true);
    await until(() => hits > 0, 5000);
    check('answered later, with no call waiting: the parked call runs then', hits === 1, String(hits));
    const after = await call('b', 'click', { text: 'Go' });
    await new Promise((r) => setTimeout(r, 500));
    check('...and the same call made after that gets its result without pressing again', !after.isError && hits === 1, JSON.stringify({ after, hits }));

    // 5. A "no" on the card: the call made after it says so (as a refusal, not a wait), and nothing is pressed.
    await load(`${base}/`);
    hits = 0;
    const denied = await call('c', 'click', { text: 'Go' });
    await answer(false);
    const told = await call('c', 'click', { text: 'Go' });
    check('declined while parked: the same call again says the user did not allow it', WAITING.test(denied.text) && told.isError && /did not allow/.test(told.text) && !/Waiting for the user's OK/.test(told.text), JSON.stringify({ denied, told }));
    check('...and nothing was pressed', hits === 0, String(hits));

    // 5b. A second call queued behind a parked call's card (same tab): told it waits behind that card, and kept too, so once the card is
    //     answered each runs once, and calling either again gets its result without running it a second time.
    await load(`${base}/`);
    hits = 0;
    const head = await call('d', 'click', { text: 'Go' });
    const behind = await call('d', 'click', { text: 'Go', observe: true });
    check('a call queued behind a parked call\'s card: waiting, and says it is queued behind that card', WAITING.test(head.text) && behind.isError && /queued behind an earlier call/.test(behind.text) && hits === 0, JSON.stringify({ head, behind, hits }));
    await answer(true);
    await until(() => hits >= 2, 5000);
    await new Promise((r) => setTimeout(r, 500));
    const headAgain = await call('d', 'click', { text: 'Go' });
    const behindAgain = await call('d', 'click', { text: 'Go', observe: true });
    await new Promise((r) => setTimeout(r, 500));
    check('...once answered, each ran once, and calling both again gets their results without pressing again', hits === 2 && !headAgain.isError && !behindAgain.isError, JSON.stringify({ hits, headAgain, behindAgain }));

    // 6. An upload that needs the user to choose a file (the card only the user can answer, even with Bypass on): waiting, not a timeout.
    await load(`${base}/upload`);
    const pick = await call('a', 'upload_file', {});
    check('upload_file waiting on "choose a file": the waiting result names that card', pick.isError && WAITING.test(pick.text) && /needs a file/.test(pick.text), JSON.stringify(pick));
    await answer(false);
    const picked = await call('a', 'upload_file', {});
    check('...and once the user closes it, the same call again says no file was chosen (not waiting)', picked.isError && !/Waiting for the user's OK/.test(picked.text), JSON.stringify(picked));
    // 7. read_pdf waiting on "Allow the AI to read manual.pdf?": waiting, then the user's no is said.
    await load(`${base}/manual.pdf`);
    await until(() => app.evaluate(() => global.__agent.pdfTarget({}).then(() => true, () => false)), 10000); // (the PDF viewer opens after the load)
    const pdf = await call('a', 'read_pdf', {});
    check('read_pdf waiting on its card: the waiting result names the file', pdf.isError && WAITING.test(pdf.text) && /manual\.pdf/.test(pdf.text), JSON.stringify(pdf));
    await answer(false);
    const pdfNo = await call('a', 'read_pdf', {});
    check('...and after a no, the same call again says the user did not allow it', pdfNo.isError && /did not allow reading manual\.pdf/.test(pdfNo.text), JSON.stringify(pdfNo));
    check('no card is left open at the end', (await cards()).length === 0, JSON.stringify(await cards()));
    check('no page errors in the window', errors.length === 0, errors.join(' | '));
  } finally {
    await app.close().catch(() => {});
    server.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
