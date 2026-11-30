// [save as pdf] save_pdf (ai/page-pdf.js, agent.js savePdf): the tab printed to a PDF in Downloads under its title or a safe file name the
// model gives, never over another file and never outside that folder; listed with the downloads; attached to the chat for upload_file;
// refused while planning, to helpers, in hands-off mode on the user's tabs and on a tab kept off; an outside agent asks first; always listed to
// outside agents and the CLI engines (room made by not listing options twice), offered to API chats once a chat asks for a PDF. Plain Node.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { savePagePdf, pdfName, requestedName, inFolder, printOptions, pageCount } = require('../../src/ai/page-pdf');
const { createUploadStore } = require('../../src/features/upload-files');
const { Agent, requestFor, DEFAULT_MODEL, EXTERNAL_TOOLS, validateInput } = require('../../src/ai/agent');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 300)}`}`); };
const errorOf = (fn) => { try { fn(); return ''; } catch (err) { return err.message; } };
const asyncErrorOf = async (fn) => { try { await fn(); return ''; } catch (err) { return err.message; } };

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Pages /Count 2 >> endobj\n2 0 obj << /Type /Page >> endobj\n3 0 obj << /Type /Page >> endobj\n%%EOF');
const fakeWc = (over = {}) => {
  const wc = { calls: 0, getURL: () => 'https://bnrordsp.neu.edu/ssb-prod/bwskotrn.P_ViewTran', getTitle: () => 'Unofficial Transcript | Banner', isDestroyed: () => false, async printToPDF(options) { wc.calls++; wc.options = options; return PDF; }, ...over };
  return wc;
};

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pagepdf-units-'));
  const downloads = path.join(dir, 'Downloads');

  // ---- names
  check('name: the title, made safe for a file name', pdfName('Unofficial Transcript | Banner') === 'Unofficial Transcript - Banner.pdf' && pdfName('a/b:c*?"<>') === 'a b c.pdf', pdfName('a/b:c*?"<>'));
  check('name: no title is the site, then "Page"', pdfName('', 'https://www.example.com/x') === 'example.com.pdf' && pdfName('', '') === 'Page.pdf');
  check('name: a long title is cut', pdfName('x'.repeat(300)).length <= 84);
  check('name: a title that is a Windows device name still makes a file', pdfName('CON') === 'CON_.pdf' && pdfName('nul') === 'nul_.pdf', pdfName('CON'));
  check('name: dots and spaces at the ends go (no hidden or odd files)', pdfName('...hidden. ') === 'hidden.pdf', pdfName('...hidden. '));

  check('filename: a plain name gets .pdf once', requestedName('Lab report') === 'Lab report.pdf' && requestedName('Lab report.pdf') === 'Lab report.pdf' && requestedName('notes.PDF') === 'notes.pdf', requestedName('notes.PDF'));
  check('filename: none asked for is the page title', requestedName(undefined) === '' && requestedName('') === '' && requestedName(null) === '');
  check('filename: odd characters are made safe, not refused', requestedName('Q3: sales*report?') === 'Q3 sales report.pdf', requestedName('Q3: sales*report?'));
  for (const bad of ['../evil', '..\\evil', 'sub/name', 'sub\\name', 'C:\\Windows\\x', 'C:x.pdf', '/etc/passwd', '\\\\server\\share\\x', '..', '.', '~/x']) {
    check(`filename: path ${JSON.stringify(bad)} is refused, naming the Downloads folder`, /file name only.*Downloads/.test(errorOf(() => requestedName(bad))), errorOf(() => requestedName(bad)) || requestedName(bad));
  }
  check('filename: not text, or nothing usable left, is refused', /must be text/.test(errorOf(() => requestedName(42))) && /no usable characters/.test(errorOf(() => requestedName('???'))));
  check('in folder: only a file directly in the folder counts', inFolder(downloads, path.join(downloads, 'a.pdf')) && !inFolder(downloads, path.join(downloads, 'sub', 'a.pdf')) && !inFolder(downloads, path.join(dir, 'a.pdf')) && !inFolder(downloads, downloads) && !inFolder(downloads, path.join(downloads, '..', 'a.pdf')));

  // ---- options
  {
    const d = printOptions({});
    check('options: default is backgrounds kept, portrait, the page\'s own size, every page', d.printBackground === true && d.landscape === false && d.preferCSSPageSize === true && !d.pageSize && !d.pageRanges, JSON.stringify(d));
    const o = printOptions({ landscape: true, background: false, paper: 'a4', pages: ' 1-3,5 ' });
    check('options: landscape, no backgrounds, A4 (any case), page ranges', o.landscape === true && o.printBackground === false && o.pageSize === 'A4' && !o.preferCSSPageSize && o.pageRanges === '1-3, 5', JSON.stringify(o));
    check('options: pages "all" is every page', !printOptions({ pages: 'all' }).pageRanges);
    check('options: an unknown paper size is refused, naming the sizes', /paper must be one of Letter, Legal/.test(errorOf(() => printOptions({ paper: 'B5' }))));
    for (const bad of ['3-1', '0', 'a-b', '1;2', '-2']) check(`options: pages ${JSON.stringify(bad)} is refused`, /pages must be/.test(errorOf(() => printOptions({ pages: bad }))));
  }
  check('pages: counted from the page objects', pageCount(PDF) === 2 && pageCount(Buffer.from('%PDF-1.4 /Type /Pages')) === 0);

  // ---- saving
  {
    const wc = fakeWc();
    const noted = [];
    const out = await savePagePdf(wc, { dir: downloads, onSaved: (f) => noted.push(f) });
    const file = path.join(downloads, 'Unofficial Transcript - Banner.pdf');
    check('save: printed with backgrounds, written to Downloads under the title', wc.options.printBackground === true && fs.existsSync(file) && fs.readFileSync(file).equals(PDF), out);
    check('save: the answer names the file and the page count', out.includes(file) && /2 pages/.test(out), out);
    check('save: the file is listed (onSaved)', noted.length === 1 && noted[0] === file);
    check('save: no chat, nothing attached', !/file ref/.test(out), out);
    const again = await savePagePdf(fakeWc(), { dir: downloads });
    check('save: a second save never overwrites the first', again.includes('Unofficial Transcript - Banner (2).pdf') && fs.readFileSync(file).equals(PDF), again);
    // (the answer gives the file name, and with no filename passed says the name came from the title and that saving again makes a
    // second file: a round-13 model saved twice to rename it and left a stray PDF)
    check('save: the answer gives the file name on its own line', /\nFile name: Unofficial Transcript - Banner\.pdf(\n|$)/.test(out), out);
    check('save: no filename passed: it says the name is the title, and a second save would make a second file', /No filename was given, so it is named after the page's title/.test(out) && /saving again would make a second file\. Pass filename the first time\./.test(out), out);
    check('save: a name already taken: it says the new file got another name', /A file named Unofficial Transcript - Banner\.pdf was already there, so this one is Unofficial Transcript - Banner \(2\)\.pdf\./.test(again), again);
  }
  {
    fs.mkdirSync(downloads, { recursive: true });
    const mine = path.join(downloads, 'Lab report.pdf');
    fs.writeFileSync(mine, 'the user\'s own file');
    const wc = fakeWc();
    const out = await savePagePdf(wc, { dir: downloads, input: { filename: 'Lab report', landscape: true, paper: 'Letter', pages: '1' } });
    check('save: the model\'s file name, never over a file already there', out.includes(path.join(downloads, 'Lab report (2).pdf')) && fs.readFileSync(mine, 'utf8') === 'the user\'s own file', out);
    check('save: a filename passed: no note about the name coming from the title', !/No filename was given/.test(out) && /\nFile name: Lab report \(2\)\.pdf\n/.test(out), out);
    check('save: the options reach printToPDF', wc.options.landscape === true && wc.options.pageSize === 'Letter' && wc.options.pageRanges === '1', JSON.stringify(wc.options));
    const before = fs.readdirSync(dir).sort().join('|');
    const evil = fakeWc();
    const msg = await asyncErrorOf(() => savePagePdf(evil, { dir: downloads, input: { filename: '..\\..\\evil.pdf' } }));
    check('save: a path for filename is refused before printing, and nothing is written outside Downloads', /file name only/.test(msg) && evil.calls === 0 && fs.readdirSync(dir).sort().join('|') === before && !fs.existsSync(path.join(dir, 'evil.pdf')), msg);
    const abs = await asyncErrorOf(() => savePagePdf(fakeWc(), { dir: downloads, input: { filename: path.join(dir, 'evil.pdf') } }));
    check('save: an absolute path for filename is refused', /file name only/.test(abs) && !fs.existsSync(path.join(dir, 'evil.pdf')), abs);
    const range = await asyncErrorOf(() => savePagePdf(fakeWc({ async printToPDF() { throw new Error('Page range exceeds page count'); } }), { dir: downloads, input: { pages: '9' } }));
    check('save: a range past the last page is said plainly', /fewer pages than pages:"9"/.test(range), range);
  }
  {
    const uploads = createUploadStore({ dir: path.join(dir, 'uploads') });
    const chatId = 'a1b2c3d4e5f60718';
    const out = await savePagePdf(fakeWc(), { dir: downloads, uploads, chatId });
    const ref = (out.match(/file ref (\S+?):/) || [])[1];
    const held = ref ? uploads.resolve(chatId, [ref])[0] : null;
    check('chat: the PDF is attached to the chat, and upload_file takes its ref', held && held.type === 'application/pdf' && fs.readFileSync(held.path).equals(PDF) && /upload_file files:\["/.test(out), out);
    check('chat: another chat cannot use the ref', (() => { try { uploads.resolve('ffffffffffffffff', [ref]); return false; } catch { return true; } })());
  }
  {
    let tries = 0;
    const flaky = fakeWc({ async printToPDF() { tries++; if (tries === 1) throw new Error('Printing failed'); return PDF; } });
    const out = await savePagePdf(flaky, { dir: downloads });
    check('save: a page still settling is printed again once', tries === 2 && /Saved/.test(out), out);
    const bad = (wc, opts) => asyncErrorOf(() => savePagePdf(wc, opts));
    check('save: only web pages and files', /Only web pages/.test(await bad(fakeWc({ getURL: () => 'lumen://settings' }), { dir: downloads })));
    check('save: an empty print is refused', /empty PDF/.test(await bad(fakeWc({ printToPDF: async () => Buffer.alloc(0) }), { dir: downloads })));
  }

  // ---- the agent: folder, listing, gates
  const tabs = { 5: fakeWc({ getTitle: () => 'User tab' }), 9: fakeWc({ getTitle: () => 'AI tab' }) };
  const browserOf = (over = {}) => ({
    knownFolder: (n) => (n === 'downloads' ? downloads : dir), noteFile: (f) => browser.noted.push(f), addDownload: (f) => browser.listed.push(f),
    tabById: (id) => (tabs[id] ? { id, webContents: tabs[id] } : null), listTabs: () => [{ id: 5, url: 'https://a.test/' }, { id: 9, url: 'https://b.test/' }],
    isAiTab: (id) => id === 9, noted: [], listed: [], ...over,
  });
  let browser = browserOf();
  {
    const agent = new Agent(browser);
    const out = await agent.execute('save_pdf', { tab_id: 9, filename: 'From the agent' });
    const file = path.join(downloads, 'From the agent.pdf');
    check('agent: save_pdf saves the named tab to the Downloads folder the app names', out.includes(file) && fs.existsSync(file), out);
    check('agent: the PDF is listed with the downloads and on the Recent files', browser.listed.includes(file) && browser.noted.includes(file), JSON.stringify(browser));
    check('agent: validateInput takes the options and checks their types', validateInput('save_pdf', { tab_id: 1, filename: 'x', landscape: true, paper: 'A4', pages: '1-2', background: false }) === null && /landscape/.test(validateInput('save_pdf', { landscape: 'yes' }) || ''), validateInput('save_pdf', { landscape: 'yes' }));
  }
  {
    browser = browserOf({ handsOff: () => true });
    const agent = new Agent(browser);
    const refused = errorOf(() => agent.handsOffCheck('save_pdf', { tab_id: 5 }));
    check('hands-off: a PDF of the user\'s own tab is refused, with the way out', /Hands-off mode is on/.test(refused) && /open_tab/.test(refused), refused);
    check('hands-off: a tab the AI opened itself is fine', errorOf(() => agent.handsOffCheck('save_pdf', { tab_id: 9 })) === '');
    check('hands-off: off, any tab is fine', errorOf(() => new Agent(browserOf({ handsOff: () => false })).handsOffCheck('save_pdf', { tab_id: 5 })) === '');
    const off = new Agent(browserOf({ tabOff: (id) => id === 5 }));
    check('kept off: a tab the user keeps the AI off is refused; another tab is fine', /off|keep/i.test(errorOf(() => off.offTabCheck('save_pdf', { tab_id: 5 }))) && errorOf(() => off.offTabCheck('save_pdf', { tab_id: 9 })) === '', errorOf(() => off.offTabCheck('save_pdf', { tab_id: 5 })));
    const aiOff = new Agent(browserOf({ aiOff: (url) => /a\.test/.test(url) }));
    check('AI off for a site: a named tab on it is refused', /turned off AI/.test(errorOf(() => aiOff.aiOffCheck('save_pdf', { tab_id: 5 }))), errorOf(() => aiOff.aiOffCheck('save_pdf', { tab_id: 5 })));
  }
  {
    const agent = new Agent(browserOf());
    const asked = [];
    agent.askApproval = async (host, emit, signal, card) => { asked.push(card); return asked.length === 1; };
    const gate = { emit: () => {}, signal: new AbortController().signal, who: 'Codex', external: true };
    await agent.allowSavePdf({ tab_id: 9, filename: 'x' }, gate);
    check('outside agent: asks the user first, naming the agent, the site and Downloads (no Always)', asked.length === 1 && /Codex wants to save .* as a PDF in your Downloads folder/.test(asked[0].title) && asked[0].noAlways === true && asked[0].note === 'save-pdf', JSON.stringify(asked));
    const no = await asyncErrorOf(() => agent.allowSavePdf({ tab_id: 9 }, gate));
    check('outside agent: a no is a refusal', /did not allow saving that PDF/.test(no), no);
    const badName = await asyncErrorOf(() => agent.allowSavePdf({ tab_id: 9, filename: '..\\up' }, gate));
    check('outside agent: a path for filename is refused before any card', /file name only/.test(badName) && asked.length === 2, `${badName} / ${asked.length} cards`);
    await agent.allowSavePdf({ tab_id: 9 }, { ...gate, external: false, who: 'Claude' });
    check('sidebar AI and its engines: no card (like the user\'s own Save as PDF)', asked.length === 2);
    const helperErr = errorOf(() => require('../../src/ai/subagents').isHelperTool('save_pdf') || require('../../src/ai/acting-helpers').isActTool?.('save_pdf') ? 'offered' : '');
    check('helpers: neither helper kind is offered save_pdf', helperErr === '');
  }
  {
    const planMode = require('../../src/ai/plan-mode');
    const planToolError = planMode.planToolError || planMode.createPlanMode?.().planToolError;
    check('plan mode: a screenshot is fine, a PDF save is refused', typeof planToolError === 'function' && planToolError('screenshot', {}) === null && /Plan mode/.test(planToolError('save_pdf', {}) || ''));
  }

  // ---- listings
  {
    const m = (text) => Object.assign([{ role: 'user', content: text }], { settings: { model: DEFAULT_MODEL } });
    const agent = new Agent(browserOf());
    const plain = requestFor(m('hi').settings, m('hi')).tools;
    const shot = plain.find((t) => t.name === 'screenshot');
    check('tool: screenshot no longer carries pdf (save_pdf is the one way)', shot && !shot.input_schema.properties.pdf && !/pdf/i.test(shot.description), shot?.description);
    check('tool: a plain API chat request is not offered save_pdf (its size budget)', !plain.some((t) => t.name === 'save_pdf'));
    const asks = ['save this page as a PDF', 'make a PDF of this article', 'Print this page for me', 'export the recipe to pdf', 'can you save it as pdf'];
    const reads = ['read this pdf', 'what does the PDF say about grading?', 'summarize the attached pdf'];
    check('intent: asking for a PDF or a print offers save_pdf', asks.every((t) => agent.pdfOffered(m(t))), asks.filter((t) => !agent.pdfOffered(m(t))).join(' | '));
    check('intent: reading a PDF does not', reads.every((t) => !agent.pdfOffered(m(t))), reads.filter((t) => agent.pdfOffered(m(t))).join(' | '));
    const used = Object.assign([{ role: 'user', content: 'hi' }, { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'save_pdf', input: {} }] }, { role: 'user', content: 'again with A4' }], { settings: { model: DEFAULT_MODEL } });
    check('intent: a chat that already saved a PDF keeps the tool', agent.pdfOffered(used));
    const offered = requestFor(m('x').settings, m('save this page as a PDF'), undefined, { pdf: true }).tools.find((t) => t.name === 'save_pdf');
    check('tool: offered to an API chat with every option in its schema', offered && ['tab_id', 'filename', 'landscape', 'paper', 'pages', 'background'].every((k) => offered.input_schema.properties[k]), JSON.stringify(offered));
    const listed = EXTERNAL_TOOLS.filter((t) => t.name === 'save_pdf');
    check('MCP: outside agents and the CLI engines always see save_pdf, once (filename listed; tab_id and the options named)', listed.length === 1 && Object.keys(listed[0].input_schema.properties).join() === 'filename' && /PDF in Downloads/.test(listed[0].description) && ['tab_id', 'landscape', 'paper', 'pages', 'background'].every((k) => listed[0].description.includes(k)), JSON.stringify(listed));
    {
      const mcp = require('../../src/automation/mcp');
      const sent = [];
      const session = mcp.createSession({ tools: EXTERNAL_TOOLS, callTool() {}, enabled: () => true, onEvent() {}, send: (o) => sent.push(o) });
      await session.handle({ id: 1, method: 'tools/list' });
      const row = sent[0]?.result?.tools.find((t) => t.name === 'save_pdf');
      check('MCP: tools/list carries save_pdf, not marked read-only (it writes a file: clients that ask before acting ask)', row && !row.annotations?.readOnlyHint && !mcp.QUEUE_EXEMPT.has('save_pdf') && !mcp.TAB_ARG_TOOLS.has('save_pdf'), JSON.stringify(row));
    }
    const { cliSystemPrompt } = require('../../src/ai/agent');
    check('CLI engines: Grok Build is told the tool by name', /save_pdf\(/.test(cliSystemPrompt({ model: 'grokbuild:default', adhdMode: true }, 'grokbuild')));
    // The room it takes: options a description already names are left out of the slim listing only, never out of what a call may use.
    const named = { generate_image: { svg: '<svg/>', url: 'https://a.test/x.png' }, click: { observe: true }, run_macro: { list: true }, switch_tab: { show: true, keep: true }, fill_form: { submit: true }, navigate: { read: true } };
    for (const [tool, opts] of Object.entries(named)) {
      const slim = EXTERNAL_TOOLS.find((t) => t.name === tool);
      const desc = slim?.description || '';
      const gone = Object.keys(opts).every((k) => !slim.input_schema.properties[k]);
      const said = Object.keys(opts).every((k) => desc.includes(k) || (tool === 'switch_tab' && /show\/keep as open_tab/.test(desc)));
      const required = Object.fromEntries((slim.input_schema.required || []).map((k) => [k, k === 'fields' ? [] : k === 'urls' ? ['https://a.test/'] : k === 'tab_id' ? 1 : 'x']).concat(tool === 'click' ? [['text', 'More']] : [])); // (click needs element_id or text)
      const accepted = validateInput(tool, { ...required, ...opts }) === null;
      const key = Object.keys(opts)[0];
      const typed = validateInput(tool, { ...required, [key]: typeof opts[key] === 'boolean' ? 'yes' : 5 }) !== null;
      check(`room: ${tool} ${Object.keys(opts).join('/')} is out of the listing, named in its description, and still accepted and type-checked`, gone && said && accepted && typed, JSON.stringify({ gone, said, accepted, typed, desc }));
    }
    check('room: open_tab keeps show and keep in its listing (switch_tab points at it)', ['show', 'keep'].every((k) => EXTERNAL_TOOLS.find((t) => t.name === 'open_tab').input_schema.properties[k]));
    check('tool: read_pdf keeps pages in its listing (the hidden options are save_pdf\'s own)', Boolean(EXTERNAL_TOOLS.find((t) => t.name === 'read_pdf')?.input_schema.properties.pages));
  }
  {
    const snapshot = require('../../src/ai/snapshot');
    const msg = await asyncErrorOf(() => snapshot.execute({ requireTab: () => fakeWc(), screenshotWc: () => fakeWc() }, 'screenshot', { pdf: true }, {}));
    check('screenshot pdf:true (an old habit) says to call save_pdf and saves nothing', /call save_pdf/.test(msg), msg);
  }
  {
    const src = (f) => fs.readFileSync(path.join(__dirname, '../../', f), 'utf8');
    const en = require('../../src/locales/en.json');
    check('step: the chat says "Saving the page as a PDF" on every path', en['tool.savePdf'] === 'Saving the page as a PDF' && /save_pdf: \(\) => t\('tool\.savePdf'\)/.test(src('src/renderer/chat-core.js')) && /save_pdf: 'Saving the page as a PDF'/.test(src('src/ai/claude-code.js')));
    check('docs: save_pdf is in docs/mcp-tools.md', /### `save_pdf`/.test(src('docs/mcp-tools.md')));
    const bench = require('../helpers/_browser-bench-everyday').EVERYDAY.find((t) => t.id === 'ev-save-pdf');
    const benchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pagepdf-bench-'));
    const real = path.join(benchDir, 'Lemon cake.pdf');
    fs.writeFileSync(real, PDF);
    fs.writeFileSync(path.join(benchDir, 'Lemon cake (2).pdf'), 'not a pdf');
    check('benchmark: the everyday task passes only a real PDF, named as asked, at the path the reply gives', bench && bench.check({}, `Saved it as a PDF (2 pages): ${real}`) === true && bench.check({}, 'Saved it to your Downloads.') !== true && bench.check({}, `at ${path.join(benchDir, 'Lemon cake (2).pdf')}`) !== true && bench.check({}, `at ${path.join(benchDir, 'Other.pdf')}`) !== true);
    fs.rmSync(benchDir, { recursive: true, force: true });
    const { savedPdf } = require('../helpers/_browser-bench-everyday');
    const posix = savedPdf('Saved http://127.0.0.1:4000/t/ev-save-pdf as a PDF (1 page): /tmp/bench dir/Lemon cake.pdf', /x/);
    check('benchmark: a POSIX path with spaces is read whole, not from inside the URL before it (macOS, Linux)', posix === 'no file at /tmp/bench dir/Lemon cake.pdf', posix);
    const quoted = savedPdf('It is at "C:\\Users\\a b\\Downloads\\Lemon cake.pdf".', /x/);
    check('benchmark: a quoted Windows path is read whole', quoted === 'no file at C:\\Users\\a b\\Downloads\\Lemon cake.pdf', quoted);
  }

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
