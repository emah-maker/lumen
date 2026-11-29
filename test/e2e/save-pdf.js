// [save as pdf] save_pdf in the real app (ai/page-pdf.js, agent.js savePdf), with a temp profile, a temp Downloads folder and a local page (no
// network, no model): the tab is printed by Chromium into a real PDF in Lumen's download folder, with pages and the page's text; it shows in
// the downloads list; a file name from the model is used but never written over a file or outside the folder; options reach the print;
// hands-off mode refuses a PDF of the user's own tab while the AI's own tab still works; screenshot pdf:true (the old way) points at save_pdf;
// and an outside agent over the real MCP bridge sees save_pdf in tools/list, is asked about each save, and gets a real PDF once allowed.
// Run with LUMEN_TEST_BACKGROUND=1 so the window stays invisible and never takes focus.
require('../helpers/_tmp-cleanup'); // removes the temp folders this suite makes when it exits, pass or fail
const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');
const { extractPages } = require('../../src/features/pdf-text');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await Promise.resolve(fn()).catch(() => null); if (v) return v; await sleep(100); } return v; };
const ARTICLE = `<!doctype html><title>Kelvin Waves | Ocean Notes</title><body style="font:16px serif;max-width:40em;margin:auto">
<h1>Kelvin waves</h1>${Array.from({ length: 40 }, (_, i) => `<p>Paragraph ${i + 1}: a Kelvin wave is a wave in the ocean or atmosphere that balances the Coriolis force against a boundary.</p>`).join('')}</body>`;

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };
  const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(req.url === '/user' ? '<!doctype html><title>User page</title><p>The user\'s own page.</p>' : ARTICLE); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-savepdf-'));
  const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-savepdf-dl-')); // never the user's real Downloads
  let bridge = null;
  const app = await electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test' } });
  try {
    const ui = await app.firstWindow();
    await ui.waitForSelector('.tab');
    await app.evaluate((_e, dir) => global.__patchSettings({ downloadDir: dir }), downloads);
    const openAi = (url) => app.evaluate((_e, u) => global.__agent.browser.openTab(u, { ai: true }).id, url);
    const openUser = (url) => app.evaluate((_e, u) => global.__agent.browser.openTab(u).id, url);
    const loaded = (id) => waitFor(() => app.evaluate((_e, i) => { const t = global.__agent.browser.tabById(i); return Boolean(t && !t.webContents.isLoading() && /127\.0\.0\.1/.test(t.webContents.getURL())); }, id), 10000);
    const run = (id, name, input) => app.evaluate(async (_e, a) => {
      const m = []; m.settings = { model: 'claude-opus-5' };
      try { return { ok: true, out: await global.__agent.inTask(a.id, new AbortController().signal, () => global.__agent.execute(a.name, a.input), m) }; } catch (e) { return { ok: false, error: e.message }; }
    }, { id, name, input });
    const files = () => fs.readdirSync(downloads).sort();

    // ---- 1. The AI's tab, saved as a PDF.
    const ai = await openAi(`${base}/article`);
    check('the article loads in the AI\'s tab', await loaded(ai));
    let r = await run(ai, 'save_pdf', {});
    const file = path.join(downloads, 'Kelvin Waves - Ocean Notes.pdf');
    check('save_pdf saves the tab in the download folder, named after the page', r.ok && fs.existsSync(file) && r.out.includes(file), JSON.stringify(r));
    const bytes = fs.existsSync(file) ? fs.readFileSync(file) : Buffer.alloc(0);
    let pages = [];
    try { pages = extractPages(bytes); } catch (err) { pages = []; }
    check('it is a real PDF with pages and the page\'s own text', bytes.subarray(0, 5).toString() === '%PDF-' && pages.length > 0 && /Kelvin wave is a wave/.test(pages.map((p) => p.text || p).join(' ')), `${bytes.length} bytes, ${pages.length} pages`);
    const count = Number((/\((\d+) pages?\)/.exec(r.out || '') || [])[1]);
    check('the answer gives the page count, and it matches the file', count > 0 && count === pages.length, `${r.out} / ${pages.length}`);
    const listed = await waitFor(() => app.evaluate((_e, f) => global.__downloads.list().find((d) => d.path === f && d.state === 'completed'), file));
    check('the PDF shows in Lumen\'s downloads list like a download', Boolean(listed), JSON.stringify(await app.evaluate(() => global.__downloads.list().map((d) => d.path))));

    // ---- 2. A name from the model, options, never over a file, never outside the folder.
    r = await run(ai, 'save_pdf', { filename: 'My notes', landscape: true, paper: 'A4', pages: '1' });
    const notes = path.join(downloads, 'My notes.pdf');
    let one = [];
    try { one = extractPages(fs.readFileSync(notes)); } catch { /* checked below */ }
    check('filename and options: "My notes.pdf", one page as asked', r.ok && fs.existsSync(notes) && one.length === 1 && /\(1 page\)/.test(r.out), JSON.stringify(r));
    r = await run(ai, 'save_pdf', { filename: 'My notes.pdf' });
    check('the same name again is "My notes (2).pdf"; the first is kept', r.ok && fs.existsSync(path.join(downloads, 'My notes (2).pdf')) && fs.readFileSync(notes).length > 0, JSON.stringify(r));
    const before = files();
    const parent = path.dirname(downloads);
    const escaped = () => fs.existsSync(path.join(parent, 'escape.pdf')) || fs.existsSync(path.join(parent, 'escape'));
    for (const bad of ['..\\escape', '../escape.pdf', path.join(parent, 'escape.pdf')]) {
      r = await run(ai, 'save_pdf', { filename: bad });
      check(`a path for filename (${bad.length > 20 ? 'absolute' : bad}) is refused and nothing is written`, !r.ok && /file name only/.test(r.error) && !escaped() && files().join('|') === before.join('|'), JSON.stringify(r));
    }
    r = await run(ai, 'save_pdf', { pages: '40-50' });
    check('a page range past the end is refused plainly', !r.ok && /fewer pages|pages/.test(r.error) && files().join('|') === before.join('|'), JSON.stringify(r));

    // ---- 3. Hands-off mode: never a PDF of the user's own tab.
    const user = await openUser(`${base}/user`);
    await loaded(user);
    await app.evaluate(() => global.__settings.backend.set('aiHandsOff', true));
    const quiet = files();
    r = await run(user, 'save_pdf', {});
    check('hands-off: a PDF of the user\'s tab is refused in the tool layer, and no file is made', !r.ok && /Hands-off mode is on/.test(r.error) && files().join('|') === quiet.join('|'), JSON.stringify(r));
    r = await run(ai, 'save_pdf', { tab_id: user });
    check('hands-off: naming the user\'s tab from the AI\'s tab is refused too', !r.ok && /Hands-off mode is on/.test(r.error), JSON.stringify(r));
    r = await run(ai, 'save_pdf', { filename: 'Own tab' });
    check('hands-off: the AI\'s own tab still saves', r.ok && fs.existsSync(path.join(downloads, 'Own tab.pdf')), JSON.stringify(r));
    await app.evaluate(() => global.__settings.backend.set('aiHandsOff', false));
    r = await run(user, 'save_pdf', { filename: 'User tab' });
    check('hands-off off: the user\'s tab saves', r.ok && fs.existsSync(path.join(downloads, 'User tab.pdf')), JSON.stringify(r));

    r = await run(ai, 'screenshot', { pdf: true });
    check('screenshot pdf:true says to call save_pdf', !r.ok && /save_pdf/.test(r.error), JSON.stringify(r));

    // ---- 4. An outside agent over MCP: the real bridge (`electron mcp.js`, as Claude Code or Codex starts it) lists save_pdf, and a save
    // waits for the user's OK on a card in the agent's own window, as its downloads do (also with "agents don't ask" on).
    await ui.evaluate(() => window.assistant.setMcpEnabled(true));
    await app.evaluate(() => global.__settings.backend.set('agentsNoAsk', true));
    bridge = spawn(require('electron'), [path.join(__dirname, '..', '..', 'mcp.js')], { env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let buffer = '';
    let stderr = '';
    const waiting = new Map();
    bridge.stderr.on('data', (d) => { stderr += d; });
    bridge.stdout.setEncoding('utf8');
    bridge.stdout.on('data', (chunk) => {
      buffer += chunk;
      for (let i; (i = buffer.indexOf('\n')) >= 0;) {
        const line = buffer.slice(0, i).trim();
        buffer = buffer.slice(i + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        waiting.get(msg.id)?.(msg);
        waiting.delete(msg.id);
      }
    });
    let nextId = 1;
    const request = (method, params, ms = 60000) => new Promise((resolve, reject) => {
      const id = nextId++;
      waiting.set(id, resolve);
      bridge.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      setTimeout(() => reject(new Error(`timeout waiting for ${method}; stderr: ${stderr}`)), ms);
    });
    const call = (name, args) => request('tools/call', { name, arguments: args });
    const text = (res) => (res.result?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', title: 'Claude Code', version: '1.0' } });
    bridge.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    const offered = (await request('tools/list', {})).result?.tools?.find((t) => t.name === 'save_pdf');
    check('MCP: tools/list gives an outside agent save_pdf (not marked read-only)', offered && /PDF in Downloads/.test(offered.description) && offered.inputSchema?.properties?.filename && !offered.annotations?.readOnlyHint, JSON.stringify(offered));
    r = await call('navigate', { url: `${base}/article` });
    check('MCP: the agent opens the article in its own window', !r.result?.isError && /Kelvin/.test(text(r)), JSON.stringify(r).slice(0, 300));
    const agentUi = async () => { for (const p of app.windows()) if (await p.evaluate(() => document.body.classList.contains('agent-window')).catch(() => false)) return p; return null; };
    const answer = async (allow) => {
      let aui = null;
      for (let i = 0; i < 100 && !aui; i++) { aui = await agentUi(); if (!aui) await sleep(100); }
      await aui?.waitForSelector('.approval:not(.resolved)', { state: 'attached', timeout: 15000 }).catch(() => {});
      const title = await aui?.$eval('.approval:not(.resolved) .approval-title', (e) => e.textContent).catch(() => '');
      await aui?.click(`.approval:not(.resolved) .btn${allow ? '.primary' : ':not(.primary)'}`).catch(() => {});
      return title;
    };
    const agentBefore = files();
    let pending = call('save_pdf', { filename: 'From the agent' });
    let title = await answer(false);
    r = await pending;
    check('MCP: the save waits for a card that names the agent, the site and Downloads', /^An external agent \(Claude Code\) wants to save 127\.0\.0\.1 as a PDF in your Downloads folder$/.test(title), title);
    check('MCP: a no is a refusal, and nothing is written', r.result?.isError && /did not allow saving that PDF/.test(text(r)) && files().join('|') === agentBefore.join('|'), JSON.stringify(r).slice(0, 300));
    pending = call('save_pdf', { filename: 'From the agent', paper: 'A4' });
    title = await answer(true);
    r = await pending;
    const agentFile = path.join(downloads, 'From the agent.pdf');
    let agentPages = [];
    try { agentPages = extractPages(fs.readFileSync(agentFile)); } catch { /* checked below */ }
    check('MCP: allowed, it saves a real PDF in Downloads and says where', !r.result?.isError && text(r).includes(agentFile) && agentPages.length > 0 && /Kelvin wave is a wave/.test(agentPages.join(' ')), JSON.stringify(r).slice(0, 300));
    check('MCP: no chat to attach it to: no file ref for an outside agent', !/file ref/.test(text(r)), text(r));
    r = await call('save_pdf', { filename: '../escape' });
    check('MCP: a path for filename is refused before any card or file', r.result?.isError && /file name only/.test(text(r)) && !fs.existsSync(path.join(path.dirname(downloads), 'escape.pdf')), JSON.stringify(r).slice(0, 300));
  } finally {
    bridge?.kill();
    await app.close().catch(() => {});
    server.close();
    fs.rmSync(downloads, { recursive: true, force: true });
  }
  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})();
