// [browser control] Reading a PDF in Lumen's viewer asks the same card however the AI gets there: read_pdf asked "Allow the AI to read
// <name>?" (once per PDF per chat, local and web alike), but a click on a "user manual (PDF)" link landed in the viewer and its result
// returned the manual's text with no card, and read_page / find there read it too. Now the landing outline, read_page and find ask that
// card (agent.js viewerPdfAllowed); a "no" gives no text and says so; once allowed, nothing asks again in that chat.
// Driven as an outside agent over MCP (its own approvals), hidden (LUMEN_TEST_BACKGROUND=1), own temp profile, local pages, no model.
//   node test/e2e/pdf-read-card.js
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { manualPdf } = require('../helpers/_browser-bench-everyday');

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 700)}`}`); };
  const pdf = manualPdf();
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/manual.pdf')) { res.setHeader('content-type', 'application/pdf'); res.end(pdf); return; }
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html><title>Dock Pro</title><h1>Lumen Dock Pro</h1><p>Everything is in the <a href="/manual.pdf">user manual (PDF)</a>.</p>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const host = `127.0.0.1:${server.address().port}`;
  const root = path.join(__dirname, '..', '..');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-pdf-card-'));
  const env = { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_TEST_BACKGROUND: '1' };
  const app = await electron.launch({ args: [root], env, colorScheme: null });
  try {
    const ui = await app.firstWindow({ timeout: 90000 });
    const errors = [];
    ui.on('pageerror', (e) => errors.push(e.message));
    await ui.waitForSelector('.tab');
    // The user's answer to a "read this PDF" card is global.__pdfAnswer; each card is counted. Other cards are the real ones (none come:
    // the site is approved for the session below).
    await app.evaluate(() => {
      global.__mcpSharedWindow = true;
      const proto = Object.getPrototypeOf(global.__agent);
      const own = Object.prototype.hasOwnProperty.call(proto, 'askApproval') ? proto : Object.getPrototypeOf(proto);
      const real = own.askApproval;
      global.__pdfCards = [];
      own.askApproval = function (h, emit, signal, opts = {}) {
        if (opts.action === 'pdf') { global.__pdfCards.push(opts.title); return Promise.resolve(Boolean(global.__pdfAnswer)); }
        return real.call(this, h, emit, signal, opts);
      };
    });
    const tabId = await app.evaluate(() => global.__agent.browser.activeTab().id);
    const front = () => app.evaluate((_e, id) => { if (global.__agent.browser.activeTab()?.id !== id) global.__agent.browser.switchTab(id); }, tabId);
    const call = async (key, name, args) => { await front(); return app.evaluate(async (_e, [k, n, a, h]) => {
      global.__pcSessions ||= {};
      const s = (global.__pcSessions[k] ||= { approvedHosts: new Set([h]), clientName: 'PDF Check', controller: new AbortController() });
      const r = await global.__mcpCallTool(n, a, s);
      return { isError: Boolean(r.isError), text: (r.content || []).map((c) => c.text || '').join('\n') };
    }, [key, name, args, host]); };
    const cards = () => app.evaluate(() => global.__pdfCards.length);
    const setAnswer = (v) => app.evaluate((_e, a) => { global.__pdfAnswer = a; }, v);
    const TEXT = /24 months/;

    // 1. A click into the PDF, declined: the card is asked, and the result has no PDF text and says why.
    await setAnswer(false);
    await call('a', 'navigate', { url: `${base}/` });
    let n0 = await cards();
    const clicked = await call('a', 'click', { text: 'user manual (PDF)' });
    await app.evaluate(async () => { for (let i = 0; i < 40 && !/lumen-pdf:/.test(global.__agent.browser.activeTab().webContents.getURL()); i++) await new Promise((r) => setTimeout(r, 100)); });
    check('a click that lands in the PDF viewer asks "Allow the AI to read manual.pdf?"', (await cards()) === n0 + 1, `${await cards() - n0} cards; ${clicked.text}`);
    check('...declined: the click result has none of the PDF\'s text, and says the user did not allow reading it', !TEXT.test(clicked.text) && /did not allow the AI to read it/.test(clicked.text), clicked.text);
    // 2. read_page and find on the viewer, still declined: refused with a plain message, no text.
    n0 = await cards();
    const read = await call('a', 'read_page', { mode: 'full' });
    check('read_page on the viewer asks too and, declined, gives no text', (await cards()) === n0 + 1 && read.isError && /did not allow the AI to read it/.test(read.text) && !TEXT.test(read.text), JSON.stringify(read));
    const found = await call('a', 'find', { query: 'Warranty' });
    check('...and so does find', found.isError && !TEXT.test(found.text), JSON.stringify(found));
    // 3. read_pdf, allowed: its text; then read_page and find there ask nothing more (the same PDF, the same session).
    await setAnswer(true);
    n0 = await cards();
    const pdfRead = await call('a', 'read_pdf', {});
    check('read_pdf asks the same card and, allowed, reads the text', (await cards()) === n0 + 1 && TEXT.test(pdfRead.text), JSON.stringify(pdfRead));
    n0 = await cards();
    const again = await call('a', 'read_page', {});
    const findAgain = await call('a', 'find', { query: 'manual' });
    check('...after which read_page and find on that PDF ask nothing more', (await cards()) === n0 && !again.isError && !findAgain.isError, JSON.stringify({ again: again.text.slice(0, 200), findAgain: findAgain.text.slice(0, 200) }));
    // 4. Another session (another chat or agent): asked again; a click allowed there returns the viewer as before.
    await call('b', 'navigate', { url: `${base}/` });
    n0 = await cards();
    const clickedB = await call('b', 'click', { text: 'user manual (PDF)' });
    check('another session is asked again, and allowed, the click result shows the viewer', (await cards()) === n0 + 1 && !clickedB.isError && /lumen-pdf:/.test(clickedB.text) && !/did not allow/.test(clickedB.text), clickedB.text);
    // 5. A plain web page asks no PDF card.
    n0 = await cards();
    await call('c', 'navigate', { url: `${base}/` });
    await call('c', 'read_page', {});
    check('a plain web page asks no PDF card', (await cards()) === n0, String((await cards()) - n0));
    check('no page errors in the window', errors.length === 0, errors.join(' | '));
  } finally {
    await app.close().catch(() => {});
    server.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
