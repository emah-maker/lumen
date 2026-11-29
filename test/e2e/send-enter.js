// [browser control] Enter in a message box that has no form (a chat, a comment box) sends the message: the send check asks first, as it does
// for a click on that box's Send button (page-scripts.js moneyContext: Enter there is the nearest Send / Post / Reply button around the field;
// agent.js sendGate). Declined, nothing is sent. Space there only types, and asks nothing; Enter in a search box with no Send asks nothing.
// Driven as an outside agent over MCP (its request is not known to Lumen, so its sends always ask), hidden (LUMEN_TEST_BACKGROUND=1), own
// temp profile, a local page, no model.
//   node test/e2e/send-enter.js
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 700)}`}`); };
  const sent = [];
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/sent')) { sent.push(decodeURIComponent(req.url.split('?m=')[1] || '')); res.end('ok'); return; }
    res.setHeader('content-type', 'text/html');
    res.end(`<!doctype html><title>Chat</title><h1>Chat with Sam</h1>
<div class="composer"><div id="box" contenteditable="true" role="textbox" aria-label="Message" style="border:1px solid #888;min-height:2em"></div>
<div class="tools"><button id="send" aria-label="Send message">Send</button></div></div>
<p><input id="q" type="search" aria-label="Search messages"></p>
<script>
const box = document.getElementById('box');
const go = () => { const m = box.innerText.trim(); if (m) fetch('/sent?m=' + encodeURIComponent(m)); box.innerText = ''; };
box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go(); } });
document.getElementById('send').onclick = go;
</script>`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const host = `127.0.0.1:${server.address().port}`;
  const root = path.join(__dirname, '..', '..');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-send-enter-'));
  const env = { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_TEST_BACKGROUND: '1' };
  const app = await electron.launch({ args: [root], env, colorScheme: null });
  try {
    const ui = await app.firstWindow({ timeout: 90000 });
    const errors = [];
    ui.on('pageerror', (e) => errors.push(e.message));
    await ui.waitForSelector('.tab');
    // The user's answer to a "sends or submits" card is no; each card is counted with the button it names.
    await app.evaluate(() => {
      global.__mcpSharedWindow = true;
      const proto = Object.getPrototypeOf(global.__agent);
      const own = Object.prototype.hasOwnProperty.call(proto, 'askApproval') ? proto : Object.getPrototypeOf(proto);
      const real = own.askApproval;
      global.__sendCards = [];
      own.askApproval = function (h, emit, signal, opts = {}) {
        if (opts.action === 'tool' && /only if you asked for it to be sent/.test(opts.args || '')) { global.__sendCards.push(opts.title); return Promise.resolve(false); }
        return real.call(this, h, emit, signal, opts);
      };
    });
    const tabId = await app.evaluate(() => global.__agent.browser.activeTab().id);
    const call = async (name, args) => {
      await app.evaluate((_e, id) => { if (global.__agent.browser.activeTab()?.id !== id) global.__agent.browser.switchTab(id); }, tabId);
      return app.evaluate(async (_e, [n, a, h]) => {
        const s = (global.__seSession ||= { approvedHosts: new Set([h]), clientName: 'Send Check', controller: new AbortController() });
        const r = await global.__mcpCallTool(n, a, s);
        return { isError: Boolean(r.isError), text: (r.content || []).map((c) => c.text || '').join('\n') };
      }, [name, args, host]);
    };
    const cards = () => app.evaluate(() => global.__sendCards.slice());
    await call('navigate', { url: `${base}/` });
    const found = await call('find', { query: 'Message' });
    const boxId = Number((/\[(\d+)\][^\n]*Message"?/.exec(found.text) || [])[1]);
    check('(set up) the message box has an id', Number.isInteger(boxId), found.text);

    // 1. Enter in the box (type_text with press_enter): its Send button's card is asked; declined, nothing is sent.
    let n0 = (await cards()).length;
    const typed = await call('type_text', { element_id: boxId, text: 'See you at 3', press_enter: true });
    await new Promise((r) => setTimeout(r, 500));
    const c1 = await cards();
    check('Enter in a message box with no form asks the send card, naming its Send button', c1.length === n0 + 1 && /Send/.test(c1.at(-1)), JSON.stringify({ cards: c1, typed }));
    check('...declined: nothing was sent, and the result says so', sent.length === 0 && typed.isError && /Nothing was sent/.test(typed.text), JSON.stringify({ sent, typed }));
    // 2. The same with press_key Enter on the focused box.
    await call('click', { element_id: boxId });
    n0 = (await cards()).length;
    const key = await call('press_key', { key: 'Enter' });
    await new Promise((r) => setTimeout(r, 500));
    check('press_key Enter in the box asks too, and nothing is sent', (await cards()).length === n0 + 1 && sent.length === 0, JSON.stringify({ key, sent }));
    // 3. Space in the box only types: no card.
    n0 = (await cards()).length;
    const space = await call('press_key', { key: 'Space' });
    check('Space in the box asks nothing', (await cards()).length === n0, JSON.stringify(space));
    // 4. Enter in a search box with no Send around it asks nothing.
    const q = await call('find', { query: 'Search messages' });
    const qId = Number((/\[(\d+)\]/.exec(q.text) || [])[1]);
    n0 = (await cards()).length;
    await call('type_text', { element_id: qId, text: 'lunch', press_enter: true });
    check('Enter in a search box with no Send nearby asks nothing', (await cards()).length === n0, JSON.stringify(await cards()));
    check('no page errors in the window', errors.length === 0, errors.join(' | '));
  } finally {
    await app.close().catch(() => {});
    server.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
