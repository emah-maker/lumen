// [save as pdf] save_pdf in the real app (ai/page-pdf.js, agent.js savePdf), with a temp profile, a temp Downloads folder and a local page (no
// network, no model): the tab is printed by Chromium into a real PDF in Lumen's download folder, with pages and the page's text; it shows in
// the downloads list; a file name from the model is used but never written over a file or outside the folder; options reach the print;
// hands-off mode refuses a PDF of the user's own tab while the AI's own tab still works; a CLI engine's run lists it once asked; and
// screenshot pdf:true (the old way) now points at save_pdf.
// Run with LUMEN_TEST_BACKGROUND=1 so the window stays invisible and never takes focus.
require('../helpers/_tmp-cleanup'); // removes the temp folders this suite makes when it exits, pass or fail
const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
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

    // ---- 4. Every path lists it; the old way points at it.
    const cli = await app.evaluate(() => { const chat = [{ role: 'user', content: 'save this page as a PDF' }]; chat.settings = {}; return global.__agent.cliPdfToolDefs(chat)[0] || null; });
    check('the CLI engines\' run lists save_pdf over MCP once the chat asks for a PDF', cli && /PDF in Downloads/.test(cli.description) && cli.input_schema.properties.filename, JSON.stringify(cli));
    r = await run(ai, 'screenshot', { pdf: true });
    check('screenshot pdf:true says to call save_pdf', !r.ok && /save_pdf/.test(r.error), JSON.stringify(r));
  } finally {
    await app.close().catch(() => {});
    server.close();
    fs.rmSync(downloads, { recursive: true, force: true });
  }
  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})();
