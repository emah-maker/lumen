// "Look at this": the screenshot a message carries when it points at what the user is looking at (ai/screen-context.js and
// the agent's use of it), plain Node: when it is attached, what is attached for a model that sees and one that doesn't,
// where it is never attached, the camera button's override both ways, one picture per message, the saved chat and the
// chip's ×, and the prompt budget. Fake tab, fake image, fake model turns: no window, no network.
const fs = require('fs');
const path = require('path');
const sc = require('../../src/ai/screen-context');
const { Agent, transcriptFor, systemFor } = require('../../src/ai/agent');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 300)}`}`); };
const J = JSON.stringify;

// A NativeImage stand-in that remembers what was done to it.
function fakeImage(width, height, log = []) {
  return {
    getSize: () => ({ width, height }),
    resize(o) { const w = o.width || Math.round(width * (o.height / height)); const h = o.height || Math.round(height * (o.width / width)); log.push(['resize', o]); return fakeImage(w, h, log); },
    toJPEG(q) { log.push(['jpeg', q]); return Buffer.from(`jpeg-${width}x${height}-q${q}`); },
  };
}

const WEB = 'https://example.com/report';
const base = { text: 'what is this', url: WEB, vision: true };

(async () => {
  // ---- plan: when it fires
  {
    const p = sc.plan(base);
    check('words: "what is this" on a web page captures an image', p.capture && p.how === 'image' && /^words:/.test(p.why), J(p));
    check('no pointer, no capture: a plain question', !sc.plan({ ...base, text: 'write a haiku about rain' }).capture && sc.plan({ ...base, text: 'write a haiku about rain' }).why === 'no-intent');
    check('"this is wrong, try again" is not a capture', !sc.plan({ ...base, text: 'this is wrong, try again', lastTurns: [{ role: 'assistant', text: 'The answer is 5.' }] }).capture);
    check('a model that cannot see images gets the page text instead', (() => { const q = sc.plan({ ...base, vision: false }); return q.capture && q.how === 'text'; })());
    check('an unknown model (vision null) is treated as able to see', sc.plan({ ...base, vision: null }).how === 'image');
  }
  // ---- the button, both ways
  {
    check('button on: captures a message with no pointer in it', (() => { const q = sc.plan({ ...base, text: 'hello there', mode: 'on' }); return q.capture && q.why === 'button' && q.how === 'image'; })());
    check('button off: a clear pointer is left alone', (() => { const q = sc.plan({ ...base, text: 'what is this', mode: 'off' }); return !q.capture && q.why === 'off'; })());
    check('button on, text-only model: the text, not an image', sc.plan({ ...base, text: 'hello', mode: 'on', vision: false }).how === 'text');
    check('button on overrides the words-only rules (setting, payment page)', sc.plan({ ...base, text: 'hello', mode: 'on', pageContext: false, url: 'https://shop.example.com/checkout' }).capture);
  }
  // ---- where it is never captured
  {
    check('per-site AI off: never, whatever the button says', !sc.plan({ ...base, aiOff: true }).capture && !sc.plan({ ...base, aiOff: true, mode: 'on' }).capture && sc.plan({ ...base, aiOff: true, mode: 'on' }).why === 'ai-off');
    check('private window: never, whatever the button says', !sc.plan({ ...base, privateWindow: true }).capture && !sc.plan({ ...base, privateWindow: true, mode: 'on' }).capture);
    check('no tab: nothing', !sc.plan({ ...base, hasTab: false, url: '' }).capture && !sc.plan({ ...base, hasTab: false, url: '', mode: 'on' }).capture);
    const internal = ['file:///C:/app/src/renderer/settings.html', 'file:///C:/app/src/renderer/passwords.html', 'lumen://settings', 'lumen://chat', 'chrome://settings', 'chrome-extension://abcdefghijklmnop/popup.html', 'data:text/html,hi', 'devtools://devtools/bundled/inspector.html', 'view-source:https://example.com', 'blob:https://example.com/1234', 'ftp://example.com/x', 'javascript:alert(1)', 'not a url'];
    for (const url of internal) {
      check(`internal page, words: not captured (${url})`, !sc.plan({ ...base, url }).capture);
      check(`internal page, button on: still not captured (${url})`, !sc.plan({ ...base, url, mode: 'on' }).capture && sc.plan({ ...base, url, mode: 'on' }).why === 'internal');
    }
    check('Lumen\'s slide viewer with no deck in it is one of its own pages: not captured', !sc.plan({ ...base, url: 'file:///C:/app/src/renderer/slides.html?u=x' }).capture);
    check('http pages are captured', sc.plan({ ...base, url: 'http://example.com/' }).capture);
    for (const url of ['https://shop.example.com/checkout', 'https://example.com/billing/cards', 'https://pay.example.com/', 'https://example.com/account/password', 'https://example.com/2fa/verify', 'https://example.com/settings/otp']) {
      check(`payment / password / one-time-code address: not captured by words alone (${url})`, !sc.plan({ ...base, url }).capture && sc.plan({ ...base, url }).why === 'sensitive');
    }
    check('an ordinary address is not "sensitive"', !sc.sensitiveAddress('https://example.com/blog/paying-attention-to-prices') && !sc.sensitiveAddress('https://news.example.com/payments-industry-news-roundup'.replace('payments-industry', 'industry')));
    check('the setting "attach the current page" off: the words alone attach nothing', !sc.plan({ ...base, pageContext: false }).capture && sc.plan({ ...base, pageContext: false }).why === 'setting');
  }
  // ---- Lumen's own pages, web PDFs, local files: what the decision says
  {
    const NEWTAB = 'file:///C:/app/src/renderer/newtab.html';
    const VIEW_LOCAL = 'lumen-pdf://app/viewer.html?u=' + encodeURIComponent('file:///C:/Users/me/Downloads/Lecture%203.pdf');
    const VIEW_WEB = 'lumen-pdf://app/viewer.html?u=' + encodeURIComponent('https://example.com/papers/a.pdf');
    const nt = sc.plan({ ...base, url: NEWTAB });
    check('new tab page, words: not captured, and the notice says so plainly', !nt.capture && nt.why === 'new-tab' && sc.refusal(nt) === "That's Lumen's new tab page, so there's nothing on it to read.", J(nt));
    check('new tab page and a blank tab, button on: same', sc.plan({ ...base, url: NEWTAB, mode: 'on' }).why === 'new-tab' && sc.plan({ ...base, url: 'about:blank', mode: 'on' }).why === 'new-tab');
    check('new tab page, no pointer in the words: refused with nothing said', sc.refusal(sc.plan({ ...base, url: NEWTAB, text: 'write a haiku' })) === '');
    for (const page of ['settings', 'history', 'downloads', 'passwords', 'error']) {
      const p = sc.plan({ ...base, url: `file:///C:/app/src/renderer/${page}.html` });
      check(`Lumen's own page (${page}): never captured, the notice says what was left out`, !p.capture && p.why === 'internal' && /Lumen's own pages/.test(sc.refusal(p)) && !/does not share its own pages or files/.test(sc.refusal(p)), J(p));
    }
    check('lumen:// pages (chat) and the viewer\'s own other pages: never captured', ['lumen://chat', 'lumen-pdf://app/other.html', 'lumen-pdf://app/viewer.html'].every((url) => !sc.plan({ ...base, url, mode: 'on' }).capture));
    const web = sc.plan({ ...base, url: VIEW_WEB });
    check('a web PDF in the viewer is its source site: captured, no card', web.capture && !web.ask && !web.local, J(web));
    check('a web PDF in the viewer follows its site\'s AI-off switch (the agent passes it)', sc.plan({ ...base, url: VIEW_WEB, aiOff: true, mode: 'on' }).why === 'ai-off');
    check('a web PDF at a payment-looking address is still left alone by the words', sc.plan({ ...base, url: 'lumen-pdf://app/viewer.html?u=' + encodeURIComponent('https://pay.example.com/invoice.pdf') }).why === 'sensitive');
    const loc = sc.plan({ ...base, url: VIEW_LOCAL });
    check('a local PDF in the viewer: captured after one ask for that file', loc.capture && loc.ask === true && loc.local.name === 'Lecture 3.pdf' && loc.local.url === 'file:///C:/Users/me/Downloads/Lecture%203.pdf', J(loc));
    check('...and not asked again once it was allowed', sc.plan({ ...base, url: VIEW_LOCAL, shared: true }).ask === false && sc.plan({ ...base, url: VIEW_LOCAL, shared: true }).capture);
    check('the camera button on a local PDF: the same ask', (() => { const p = sc.plan({ ...base, url: VIEW_LOCAL, text: 'hello', mode: 'on' }); return p.capture && p.ask && p.forced; })());
    check('the camera button off: a local PDF is left alone, and nothing is asked', (() => { const p = sc.plan({ ...base, url: VIEW_LOCAL, mode: 'off' }); return !p.capture && !p.ask && sc.refusal(p) === ''; })());
    for (const url of ['file:///C:/Users/me/notes.txt', 'file:///C:/Users/me/paper.pdf', 'file:///C:/Users/me/pic.png', 'file:///C:/Users/me/page.html', 'file:///C:/app/src/renderer/slides.html?u=' + encodeURIComponent('file:///C:/d/deck.pptx')]) {
      const p = sc.plan({ ...base, url });
      check(`a local file (${url.split('/').pop().slice(0, 30)}): captured after the ask, naming the file`, p.capture && p.ask && p.local?.name && !/\\|:\//.test(p.local.name), J(p));
    }
    check('a local file in a folder called billing or passwords is not "sensitive": the user opened it', sc.plan({ ...base, url: 'file:///C:/Users/me/billing/passwords.pdf' }).ask === true);
    const off = sc.plan({ ...base, url: VIEW_LOCAL, aiOff: true });
    check('AI off for local files: nothing captured, no ask, and the message says exactly that and how to turn it back on', !off.capture && !off.ask && off.why === 'local-off' && /turned off AI for local files/.test(sc.refusal(off)) && /Turn on AI/.test(sc.refusal(off)) && /Settings/.test(sc.refusal(off)), sc.refusal(off));
    check('AI off for local files, a plain message (no pointer): nothing said', sc.refusal(sc.plan({ ...base, url: VIEW_LOCAL, aiOff: true, text: 'write a haiku' })) === '');
    check('AI off for a web site, words only: nothing said (the page state already says so); the button says it', sc.refusal(sc.plan({ ...base, aiOff: true })) === '' && /turned off AI on this site/.test(sc.refusal(sc.plan({ ...base, aiOff: true, mode: 'on' }))));
    check('declined: names the file and says how to be asked again', /chose not to share Lecture 3\.pdf/.test(sc.refusal({ capture: false, why: 'declined', asked: true, local: { name: 'Lecture 3.pdf' } })) && /ask again/i.test(sc.refusal({ capture: false, why: 'declined', asked: true, local: { name: 'x' } })));
    check('no refusal reads as the old vague line', Object.values(sc.WHY_NOT).every((m) => !/does not share its own pages or files/.test(m)));
    check('classify: web, viewer-web, local, own, new tab', ['https://a.com/', VIEW_WEB, VIEW_LOCAL, 'file:///C:/app/src/renderer/settings.html', NEWTAB].map((u) => sc.classify(u).kind).join() === 'web,web,local,internal,new-tab');
  }

  // ---- shrink and capture
  {
    let log = [];
    const wide = sc.shrink(fakeImage(3200, 1800, log));
    check('a wide capture is shrunk to a 1568 px long edge', wide.width === 1568 && log[0][0] === 'resize' && log[0][1].width === 1568, J(log));
    const tall = sc.shrink(fakeImage(1000, 4000, []));
    check('a tall capture is shrunk by its height', tall.height === 1568 && tall.width === 392, J([tall.width, tall.height]));
    const small = sc.shrink(fakeImage(1200, 800, log = []));
    check('a small capture is left at its size', small.width === 1200 && !log.some((l) => l[0] === 'resize'));
    check('it is a JPEG at quality 70', small.media_type === 'image/jpeg' && log.some((l) => l[0] === 'jpeg' && l[1] === 70) && Buffer.from(small.data, 'base64').toString().endsWith('q70'));
    const made = await sc.capture({}, { title: 'Q3 "report" <draft>', url: WEB, capture: async () => fakeImage(2560, 1440) });
    check('capture: a marker block, then one image block', made.blocks.length === 2 && made.blocks[0].type === 'text' && made.blocks[1].type === 'image' && made.blocks[1].source.media_type === 'image/jpeg', J(made.blocks.map((b) => b.type)));
    check('capture: the marker round-trips a title with quotes and angle brackets', sc.parseMarker(made.blocks[0].text)?.title === 'Q3 "report" <draft>' && sc.parseMarker(made.blocks[0].text)?.id === made.chip.id, made.blocks[0].text);
    check('capture: the chip has a small thumbnail data URL', /^data:image\/jpeg;base64,/.test(made.chip.thumb) && Buffer.from(made.chip.thumb.split(',')[1], 'base64').toString().includes('240x135'), made.chip.thumb.slice(0, 80));
    check('capture: the image is small enough to be sane (well under 1 MB)', made.image.data.length < 1_000_000);
    check('capture: a failing capture rejects (the agent then sends the text only)', await sc.capture({}, { capture: async () => { throw new Error('no'); } }).then(() => false, () => true));
    // the browser's own JPEG (features/tab-capture.js captureJpeg): asked for at the 1568 px edge and quality 70, used as it is, never decoded,
    // resized or encoded here (that was 40-60 ms of the main process when a message was sent), and the chip shows that same picture
    {
      const asked = [];
      let grabbed = 0;
      const jpegData = Buffer.from('jpeg-1568x882').toString('base64');
      const fast = await sc.capture({}, { title: 'T', url: WEB, capture: async () => { grabbed++; return fakeImage(2560, 1440); }, jpeg: async (_wc, o) => { asked.push(o); return { data: jpegData, width: 1568, height: 882 }; } });
      check('capture with jpeg: asks for the 1568 px long edge at quality 70', asked.length === 1 && asked[0].maxEdge === 1568 && asked[0].quality === 70, J(asked));
      check('capture with jpeg: the image block is that JPEG as it came, and no bitmap was captured', fast.image.data === jpegData && fast.blocks[1].source.data === jpegData && fast.image.media_type === 'image/jpeg' && grabbed === 0, J([fast.image.data, grabbed]));
      check('capture with jpeg: the chip shows the same picture (a data URL of it, as a chat opened again does)', fast.chip.thumb === `data:image/jpeg;base64,${jpegData}`, fast.chip.thumb.slice(0, 60));
      const slow = await sc.capture({}, { title: 'T', url: WEB, capture: async () => { grabbed++; return fakeImage(2560, 1440); }, jpeg: async () => null });
      check('capture with jpeg: when it gives nothing, the bitmap capture and its resize are the way', grabbed === 1 && Buffer.from(slow.chip.thumb.split(',')[1], 'base64').toString().includes('240x135') && slow.blocks[1].type === 'image', J([grabbed, slow.chip.thumb.slice(0, 60)]));
      check('capture with jpeg: a page that is not drawn (jpeg throws) rejects, as captureTab does', await sc.capture({}, { capture: async () => fakeImage(10, 10), jpeg: async () => { throw new Error('not drawn'); } }).then(() => false, () => true));
    }
    check('markers are unique', sc.textMarker({ title: 'a', url: 'b' }).chip.id !== sc.textMarker({ title: 'a', url: 'b' }).chip.id);
  }

  // ---- the agent: a message through runTask
  const SEES = 'claude-opus-5-5';
  const BLIND = 'openai:gpt-3.5-turbo'; // known text-only in ai/fallback.js CAPS
  function makeAgent({ aiOff = () => false, pageContext = true, options = [], fileShared = () => false, bypass = false } = {}) {
    const log = { events: [], pageReads: 0, ccImages: null, tools: [], pageScreen: [], shared: [] };
    const agent = Object.assign(Object.create(Agent.prototype), {
      scopes: new Set(), runs: new Map(), approvedHosts: new Set(),
      pendingApprovals: new Map(), pendingUploads: new Map(), approvalSeq: 0,
      browser: { fallbackOptions: () => options, autoFallback: () => false, maxSteps: () => 0, aiOff, fileShared, shareFile: (url) => log.shared.push(url), bypassPermissions: () => bypass, noTabReason: () => 'No tab open.', claudeCodeFullAccess: () => false },
      engines: { claudecode: { warm() {}, release() {} } },
      getOptions: () => ({ pageContext }),
      isExternalTool: () => false,
      async describeStep() { return 'step'; },
      async ensureAllowed() {},
      closeSignedInTabs() {},
      guardRedirects: () => null,
      async runTool(name) { log.tools.push(name); return 'ok'; },
      async pageContextFor(_tab, o = {}) { log.pageReads++; log.pageScreen.push(Boolean(o.screen)); return '<untrusted_page_content>page text</untrusted_page_content>\n\n'; },
      newActionLog: () => ({}), undoSummary: () => null,
      async claudeTurn(messages) { return { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', model: messages.settings.model }; },
      async otherTurn(messages) { return { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', model: messages.settings.model }; },
      async claudeCodeTurn(messages, prompt, images) { log.ccImages = images; },
      captured: 0,
      async screenCapture(tab) { this.captured++; return sc.capture(tab.webContents, { title: tab.webContents.getTitle(), url: this.shownUrl(tab.webContents.getURL()), capture: async () => fakeImage(1920, 1080) }); },
    });
    agent.execute = (name, input) => Agent.prototype.executeGuarded.call(agent, name, input);
    return { agent, log };
  }
  const tabAt = (url, title = 'Quarterly report') => ({ id: 7, webContents: { getURL: () => url, getTitle: () => title, isDestroyed: () => false } });
  const fresh = (model, prior = []) => { const m = [...prior]; m.settings = { model }; return m; };
  // answers: what the user clicks on each approval card that shows, in order (false | true | 'always')
  const ask = async (agent, log, messages, text, { tab = tabAt(WEB), images = [], extra = {}, answers = [] } = {}) => {
    const controller = new AbortController();
    log.events.length = 0;
    const emit = (e) => { log.events.push(e); if (e.type === 'approval') setTimeout(() => agent.resolveApproval(e.approvalId, answers.shift()), 0); };
    await agent.inTask(tab?.id, controller.signal, () => agent.runTask(messages, tab, text, images, controller, emit, extra), messages, null, {});
  };
  const userBlocks = (messages) => messages.find((m) => m.role === 'user').content;
  const shots = (messages) => userBlocks(messages).filter((b) => b.type === 'image');
  const chipOf = (log) => log.events.find((e) => e.type === 'screen_attached');

  {
    // a model that sees
    const { agent, log } = makeAgent();
    const messages = fresh(SEES);
    await ask(agent, log, messages, 'what is this chart showing?');
    const content = userBlocks(messages);
    check('vision: the message carries the marker, one image, then the text', content.map((b) => b.type).join() === 'text,image,text' && sc.parseMarker(content[0].text) && /what is this chart showing/.test(content[2].text), J(content.map((b) => b.type)));
    check('vision: the text part still has the tab\'s title and address', /Title: Quarterly report/.test(content[2].text) && /URL: https:\/\/example\.com\/report/.test(content[2].text), content[2].text.slice(0, 200));
    check('vision: the image is a JPEG', content[1].source.media_type === 'image/jpeg' && content[1].source.type === 'base64');
    check('vision: the sidebar is told (a chip with the title and a thumbnail)', chipOf(log)?.title === 'Quarterly report' && chipOf(log)?.kind === 'image' && /^data:image\/jpeg/.test(chipOf(log)?.thumb || '') && /^words:/.test(chipOf(log)?.words || ''), J(chipOf(log)).slice(0, 200));
    check('vision: the page text goes along too (a question about the page is not "simple")', log.pageReads === 1);
  }
  {
    // a model that can't see
    const { agent, log } = makeAgent();
    const messages = fresh(BLIND);
    await ask(agent, log, messages, 'what is this?');
    const content = userBlocks(messages);
    check('text-only model: no image block, the page text is attached instead', !content.some((b) => b.type === 'image') && log.pageReads === 1 && content.some((b) => b.type === 'text' && /page text/.test(b.text)), J(content.map((b) => b.type)));
    check('text-only model: the chip says it is the text', chipOf(log)?.kind === 'text' && chipOf(log)?.thumb === '', J(chipOf(log)));
    check('text-only model: nothing was captured', agent.captured === 0);
  }
  {
    // no pointer: nothing, and not "attach on every message"
    const { agent, log } = makeAgent();
    const messages = fresh(SEES);
    await ask(agent, log, messages, 'tell me a joke');
    check('a message with no pointer carries no screenshot and no capture is taken', shots(messages).length === 0 && agent.captured === 0 && !chipOf(log));
    await ask(agent, log, messages, 'is this a scam?');
    check('the next message that points at the screen gets exactly one', messages.filter((m) => m.role === 'user').flatMap((m) => m.content).filter((b) => b.type === 'image').length === 1 && agent.captured === 1);
  }
  {
    // An open PDF goes with every message, however it is worded: "part b" on an exam was answered blind (2026-12-14).
    const pdfTab = tabAt(require('../../src/features/pdf-viewer').viewerUrl('https://canvas.example.edu/files/2341Final.pdf'), '2341Final.pdf');
    for (const words of ['part b', '12 b', 'what is the transform oif b', 'ok', 'why']) {
      const { agent, log } = makeAgent();
      const messages = fresh(SEES);
      await ask(agent, log, messages, words, { tab: pdfTab });
      check(`a PDF open: "${words}" carries the PDF's text (a short message is not a "simple question" there)`, log.pageReads === 1, J(log));
    }
    const { agent, log } = makeAgent();
    const messages = fresh(SEES);
    await ask(agent, log, messages, 'tell me a joke');
    check('a web page: a short message with no pointer still skips the page read', log.pageReads === 0, J(log.pageReads));
  }
  {
    // pageContextFor itself: a PDF in the viewer is read without words that point at it; a file on this computer only once shared
    const pv = require('../../src/features/pdf-viewer');
    const make = (shared) => Object.assign(Object.create(Agent.prototype), {
      browser: { aiOff: () => false }, getOptions: () => ({ pageContext: true }), pageContexts: new WeakMap(),
      fileShared: () => shared, localFileOf: (u) => (/file%3A|file:/i.test(u) ? 'C:\\exam.pdf' : null),
      async documentText() { return { text: 'Problem 12 (b): find the Laplace transform of 30t^2.', totalTextChars: 52, note: '[Page 4 of 6 shown]' }; },
    });
    const webPdf = tabAt(pv.viewerUrl('https://canvas.example.edu/files/2341Final.pdf'), '2341Final.pdf');
    const webOut = await make(false).pageContextFor(webPdf, { messages: fresh(SEES), screen: false, ask: 'part b' });
    check('pageContextFor: a web PDF in the viewer is sent with no pointer words', /Problem 12 \(b\)/.test(webOut), webOut.slice(0, 200));
    const localPdf = tabAt(pv.viewerUrl('file:///C:/exam.pdf'), 'exam.pdf');
    check('pageContextFor: a PDF on this computer the user has not shared is not sent', (await make(false).pageContextFor(localPdf, { messages: fresh(SEES), screen: false, ask: 'part b' })) === '');
    check('pageContextFor: a PDF on this computer the user shared is sent with no pointer words', /Problem 12 \(b\)/.test(await make(true).pageContextFor(localPdf, { messages: fresh(SEES), screen: false, ask: 'part b' })));
  }
  {
    // the button
    const a = makeAgent();
    const on = fresh(SEES);
    await ask(a.agent, a.log, on, 'hello', { extra: { screen: 'on' } });
    check('button on: "hello" carries the screenshot', shots(on).length === 1 && a.log.events.some((e) => e.type === 'screen_attached' && e.words === 'button'));
    const b = makeAgent();
    const off = fresh(SEES);
    await ask(b.agent, b.log, off, 'what is this error?', { extra: { screen: 'off' } });
    check('button off: "what is this error?" carries none', shots(off).length === 0 && b.agent.captured === 0 && !chipOf(b.log) && !b.log.events.some((e) => e.type === 'notice'));
    const c = makeAgent();
    const both = fresh(SEES);
    await ask(c.agent, c.log, both, 'explain this screenshot of my screen', { extra: { screen: 'on' }, images: [{ media_type: 'image/png', data: 'AAAA' }] });
    check('one screenshot per message: the user\'s own picture plus the screenshot, never two screenshots', shots(both).length === 2 && c.agent.captured === 1 && userBlocks(both).filter((b) => b.type === 'text' && sc.parseMarker(b.text)).length === 1, `${shots(both).length} images, ${c.agent.captured} captures`);
  }
  {
    // never captured
    const { agent, log } = makeAgent({ aiOff: () => true });
    const messages = fresh(SEES);
    await ask(agent, log, messages, 'what is this?');
    check('AI off for the site (words): no capture, no chip, no notice, title and address not shared', agent.captured === 0 && shots(messages).length === 0 && !chipOf(log) && !log.events.some((e) => e.type === 'notice') && !/Quarterly report|example\.com/.test(J(userBlocks(messages))), J(log.events.map((e) => e.type)));
    await ask(agent, log, messages, 'what is this?', { extra: { screen: 'on' } });
    check('AI off for the site (button on): not captured, and the user is told why', agent.captured === 0 && log.events.some((e) => e.type === 'notice' && /turned off AI on this site/.test(e.text)), J(log.events));
  }
  {
    const { agent, log } = makeAgent();
    const messages = fresh(SEES);
    await ask(agent, log, messages, 'what is this?', { tab: tabAt('file:///C:/app/src/renderer/passwords.html', 'Passwords'), extra: { screen: 'on' } });
    check('Lumen\'s own pages: not captured even with the button on, and the user is told', agent.captured === 0 && shots(messages).length === 0 && log.events.some((e) => e.type === 'notice' && /own pages/.test(e.text)), J(log.events));
    const w = makeAgent();
    const m2 = fresh(SEES);
    await ask(w.agent, w.log, m2, 'what is this?', { tab: tabAt('https://shop.example.com/checkout', 'Checkout') });
    check('a checkout page: not captured by the words', w.agent.captured === 0 && shots(m2).length === 0);
    const n = makeAgent({ pageContext: false });
    const m3 = fresh(SEES);
    await ask(n.agent, n.log, m3, 'what is this?');
    check('"attach the current page" off: the words attach nothing', n.agent.captured === 0 && shots(m3).length === 0);
    const q = makeAgent();
    const m4 = fresh(SEES);
    await ask(q.agent, q.log, m4, 'what is this?', { tab: null });
    check('no tab open: nothing, no error', q.agent.captured === 0 && !q.log.events.some((e) => e.type === 'error'));
  }
  {
    // a local PDF in Lumen's viewer: one card, then the picture and the text, and read_pdf asks nothing more
    const FILE = 'file:///C:/Users/me/Downloads/paper.pdf';
    const VIEW = 'lumen-pdf://app/viewer.html?u=' + encodeURIComponent(FILE);
    const cards = (log) => log.events.filter((e) => e.type === 'approval');
    const a = makeAgent();
    const messages = fresh(SEES);
    await ask(a.agent, a.log, messages, 'what ab what it says here', { tab: tabAt(VIEW, 'paper.pdf'), answers: [true] });
    check('local PDF, words: one card "Share paper.pdf with the AI?" says what it is about', cards(a.log).length === 1 && cards(a.log)[0].action === 'file' && cards(a.log)[0].host === 'paper.pdf' && cards(a.log)[0].title === 'Share paper.pdf with the AI?', J(cards(a.log)));
    check('local PDF, Allow: the screenshot and the PDF text go with the message (and it is the picture first, then the text)', shots(messages).length === 1 && a.agent.captured === 1 && a.log.pageScreen[0] === true && chipOf(a.log)?.kind === 'image', J(a.log.pageScreen));
    check('local PDF, Allow: no notice, no refusal', !a.log.events.some((e) => e.type === 'notice'), J(a.log.events.filter((e) => e.type === 'notice')));
    check('local PDF, Allow: read_pdf is allowed for this file in this chat', messages.pdfAllowed?.has(FILE) && messages.fileShared?.has(FILE), J([...(messages.pdfAllowed || [])]));
    check('the model is told the tab has a file by name, not the folder', (() => { const t = userBlocks(messages).filter((b) => b.type === 'text').map((b) => b.text).join('\n'); return /\(file on this computer\) paper\.pdf/.test(t) && !/Users[\\/]me|Downloads/.test(t); })(), userBlocks(messages).map((b) => b.text || b.type).join('|').slice(0, 300));
    check('local PDF, Allow for this chat: nothing is stored for later', a.log.shared.length === 0);
    await ask(a.agent, a.log, messages, 'and this page?', { tab: tabAt(VIEW, 'paper.pdf'), answers: [] });
    check('the same file in the same chat is not asked again', cards(a.log).length === 0 && a.agent.captured === 2);
    const fresher = fresh(SEES);
    await ask(a.agent, a.log, fresher, 'what is this?', { tab: tabAt(VIEW, 'paper.pdf'), answers: [true] });
    check('a new chat asks again', cards(a.log).length === 1);

    const d = makeAgent();
    const denied = fresh(SEES);
    await ask(d.agent, d.log, denied, 'what does this say', { tab: tabAt(VIEW, 'paper.pdf'), answers: [false] });
    check('local PDF, Don\'t allow: no picture, no capture, no chip, no PDF text, no read_pdf permission', shots(denied).length === 0 && d.agent.captured === 0 && !chipOf(d.log) && d.log.pageScreen[0] === false && !denied.pdfAllowed?.size && !denied.fileShared?.size, J(d.log.pageScreen));
    check('local PDF, Don\'t allow: the user is told what was left out, and the message still goes', d.log.events.some((e) => e.type === 'notice' && /chose not to share paper\.pdf/.test(e.text)) && denied.some((m) => m.role === 'user'), J(d.log.events.filter((e) => e.type === 'notice')));
    check('local PDF, Don\'t allow: the file\'s name and path are not in the message', !/paper\.pdf|Users/.test(userBlocks(denied).filter((b) => b.type === 'text').map((b) => b.text).join('\n')));

    const al = makeAgent();
    await ask(al.agent, al.log, fresh(SEES), 'what is this?', { tab: tabAt(VIEW, 'paper.pdf'), answers: ['always'] });
    check('Allow always for this file: remembered through the app (the file\'s own address)', al.log.shared.join() === FILE);
    const kept = makeAgent({ fileShared: (u) => u === FILE });
    const m5 = fresh(SEES);
    await ask(kept.agent, kept.log, m5, 'what is this?', { tab: tabAt(VIEW, 'paper.pdf'), answers: [] });
    check('a file allowed always is not asked about again, in any chat', cards(kept.log).length === 0 && shots(m5).length === 1);

    const b = makeAgent();
    const m6 = fresh(SEES);
    await ask(b.agent, b.log, m6, 'hello', { tab: tabAt(VIEW, 'paper.pdf'), extra: { screen: 'on' }, answers: [true] });
    check('the camera button on a local file: the same card, then the picture', cards(b.log).length === 1 && shots(m6).length === 1 && b.log.events.some((e) => e.type === 'screen_attached' && e.words === 'button'));

    const t = makeAgent();
    const m7 = fresh(BLIND);
    await ask(t.agent, t.log, m7, 'what is this?', { tab: tabAt(VIEW, 'paper.pdf'), answers: [true] });
    check('a model that cannot see: the same card, then the text, no picture', cards(t.log).length === 1 && shots(m7).length === 0 && t.log.pageScreen[0] === true && chipOf(t.log)?.kind === 'text');

    const w = makeAgent();
    const m8 = fresh(SEES);
    await ask(w.agent, w.log, m8, 'what is this?', { tab: tabAt('lumen-pdf://app/viewer.html?u=' + encodeURIComponent('https://example.com/a.pdf'), 'a.pdf'), answers: [] });
    check('a web PDF in the viewer: captured with no card, and its text goes too', cards(w.log).length === 0 && shots(m8).length === 1 && w.log.pageScreen[0] === true);
    const wp = makeAgent();
    const m9 = fresh(SEES);
    await ask(wp.agent, wp.log, m9, 'what is this?', { tab: tabAt(WEB), answers: [] });
    check('a web page: never a card (a page can\'t make one)', cards(wp.log).length === 0 && shots(m9).length === 1);

    const lo = makeAgent({ aiOff: () => true });
    const m10 = fresh(SEES);
    await ask(lo.agent, lo.log, m10, 'what does this say', { tab: tabAt(VIEW, 'paper.pdf'), answers: [] });
    check('AI off for local files, words only: no card, no capture, and the specific message', cards(lo.log).length === 0 && lo.agent.captured === 0 && lo.log.events.some((e) => e.type === 'notice' && /turned off AI for local files/.test(e.text) && /Turn on AI/.test(e.text)), J(lo.log.events.filter((e) => e.type === 'notice')));
    const nt = makeAgent();
    const m11 = fresh(SEES);
    await ask(nt.agent, nt.log, m11, 'what is this?', { tab: tabAt('file:///C:/app/src/renderer/newtab.html', 'New tab'), answers: [] });
    check('the new tab: nothing captured, no card, its own wording', nt.agent.captured === 0 && cards(nt.log).length === 0 && nt.log.events.some((e) => e.type === 'notice' && e.text === "That's Lumen's new tab page, so there's nothing on it to read."), J(nt.log.events.filter((e) => e.type === 'notice')));
    const by = makeAgent({ bypass: true });
    const mb = fresh(SEES);
    await ask(by.agent, by.log, mb, 'what is this?', { tab: tabAt(VIEW, 'paper.pdf'), answers: [] });
    check('Bypass on: no card, the file is sent, and the step says "Allowed automatically: shared paper.pdf"', cards(by.log).length === 0 && shots(mb).length === 1 && by.log.pageScreen[0] === true && by.log.events.some((e) => e.type === 'tool' && e.name === 'auto_allowed' && e.label === 'Allowed automatically: shared paper.pdf'), J(by.log.events.filter((e) => e.type === 'tool')));
    const byOff = makeAgent({ bypass: true, aiOff: () => true });
    const mo = fresh(SEES);
    await ask(byOff.agent, byOff.log, mo, 'what does this say', { tab: tabAt(VIEW, 'paper.pdf'), answers: [] });
    check('Bypass on, AI off for local files: still refused with the specific message', byOff.agent.captured === 0 && shots(mo).length === 0 && byOff.log.events.some((e) => e.type === 'notice' && /turned off AI for local files/.test(e.text)));
    const byNt = makeAgent({ bypass: true });
    await ask(byNt.agent, byNt.log, fresh(SEES), 'what is this?', { tab: tabAt('file:///C:/app/src/renderer/settings.html', 'Settings'), answers: [] });
    check('Bypass on: own pages are still never captured', byNt.agent.captured === 0);
    const tx = makeAgent();
    const m12 = fresh(SEES);
    await ask(tx.agent, tx.log, m12, 'what is this?', { tab: tabAt('file:///C:/Users/me/notes.txt', 'notes.txt'), answers: ['always'] });
    check('a text file on disk: the same card (file name), then the picture and its text', cards(tx.log)[0]?.host === 'notes.txt' && shots(m12).length === 1 && tx.log.pageScreen[0] === true);
  }
  {
    // a capture that fails: the message still goes (with the page text), the user is told only if they asked
    const { agent, log } = makeAgent();
    agent.screenCapture = async () => { throw new Error('gpu'); };
    const messages = fresh(SEES);
    await ask(agent, log, messages, 'what is this?');
    check('capture fails (words): the message goes with the page text, silently', shots(messages).length === 0 && log.pageReads === 1 && !log.events.some((e) => e.type === 'notice' || e.type === 'error'), J(log.events.map((e) => e.type)));
    const m2 = fresh(SEES);
    await ask(agent, log, m2, 'hello', { extra: { screen: 'on' } });
    check('capture fails (button): a notice says so', log.events.some((e) => e.type === 'notice' && /could not be taken/.test(e.text)) && !log.events.some((e) => e.type === 'error'));
  }
  {
    // CLI engines: the screenshot rides as an attached picture
    const { agent, log } = makeAgent();
    const messages = fresh('claudecode:default');
    await ask(agent, log, messages, 'what is this?');
    check('Claude Code: the screenshot goes with the message as an attached image', Array.isArray(log.ccImages) && log.ccImages.length === 1 && log.ccImages[0].media_type === 'image/jpeg', J(log.ccImages));
    const { agent: a2, log: l2 } = makeAgent();
    await ask(a2, l2, fresh('claudecode:default'), 'tell me a joke');
    check('Claude Code: nothing extra when the words do not point at the screen', Array.isArray(l2.ccImages) && l2.ccImages.length === 0);
  }

  // ---- the saved chat and the chip's ×
  {
    const { agent, log } = makeAgent();
    const messages = fresh(SEES);
    await ask(agent, log, messages, 'what is this chart showing?', { images: [{ media_type: 'image/png', data: 'AAAA' }] });
    const items = transcriptFor(messages, messages.settings);
    const user = items.find((i) => i.role === 'user');
    check('restored chat: the user\'s own picture stays an attachment, the screenshot does not', user.images.length === 1 && user.images[0].startsWith('data:image/png'), J(user.images.map((i) => i.slice(0, 20))));
    check('restored chat: the screenshot comes back as a chip (title, kind, picture)', user.screen?.title === 'Quarterly report' && user.screen.kind === 'image' && /^data:image\/jpeg/.test(user.screen.image) && user.screen.id === chipOf(log).id, J(user.screen).slice(0, 200));
    check('restored chat: the marker text is not shown as the message', user.text === 'what is this chart showing?', user.text);
    // × : the picture leaves the chat, the question stays
    const id = user.screen.id;
    check('x removes the screenshot (one image block turned into a note)', sc.dropFrom(messages, id) === 1 && shots(messages).length === 1, J(userBlocks(messages).map((b) => b.type)));
    const after = transcriptFor(messages, messages.settings).find((i) => i.role === 'user');
    check('x: nothing of it comes back in the restored chat, the text stays', !after.screen && after.text === 'what is this chart showing?' && after.images.length === 1, J(after).slice(0, 200));
    check('x twice is harmless', sc.dropFrom(messages, id) === 0 && sc.dropFrom(messages, 'nope') === 0 && sc.dropFrom(null, id) === 0);
  }
  {
    // the history handed to an engine that starts mid-chat has no screenshots in it
    const { agent, log } = makeAgent();
    const messages = fresh(SEES);
    await ask(agent, log, messages, 'what is this?');
    const items = transcriptFor(messages, messages.settings);
    check('handoff history: a screenshot is not resent as an earlier user picture', items.every((i) => !i.images.length));
  }

  // ---- prompt budget and guidance
  {
    const sys = systemFor({ model: SEES });
    check('the system prompt tells the model to screenshot when the user says "this"', /screenshot first/.test(sys) && /never ask (the user|them) to describe/.test(sys));
    check('the rule is one short line (under 160 characters)', (sys.split('\n').find((l) => /screenshot first/.test(l)) || '').length < 160, sys.split('\n').find((l) => /screenshot first/.test(l)));
    check('the CLI engines get the rule through the same prompt', /screenshot first/.test(require('../../src/ai/agent').cliSystemPrompt({ model: 'grokbuild:default', adhdMode: true }, 'grokbuild')) && /screenshot first/.test(require('../../src/ai/agent').cliSystemPrompt({ model: 'claudecode:default' }, 'claudecode')));
    const mcp = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'automation', 'mcp.js'), 'utf8');
    check('the MCP instructions tell outside agents to call screenshot for "this" / "here"', /INSTRUCTIONS = '[^']*"this"[^']*call screenshot instead of asking/.test(mcp));
  }
  // ---- wiring (strings only: main and the preloads are Electron files)
  {
    const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
    check('main: agent:ask takes the button\'s choice and hands it to the agent', /'agent:ask', \(event, text, runId, images = \[\], tabIds = \[\], fileRefs = \[\], screenMode = null(, askOpts = null(, forChat = null)?)?\)/.test(read('src/main.js')) && /screen: !fromChatPage && \(screenMode === 'on' \|\| screenMode === 'off'\)/.test(read('src/main.js')));
    check('the sidebar and chat-page preloads pass it on, and expose the chip\'s ×', /screen(, opts(, forChat)?)?\) => ipcRenderer\.send\('agent:ask'.*screen(, opts(, forChat)?)?\)/.test(read('src/preload/preload.js')) && /screen(, opts(, forChat)?)?\) => ipcRenderer\.send\('agent:ask'.*screen(, opts(, forChat)?)?\)/.test(read('src/features/chat-preload.js')) && /dropScreen/.test(read('src/preload/preload.js')) && /dropScreen/.test(read('src/features/chat-preload.js')));
    check('agent:screen-drop is allowed for the sidebar and the chat page only', /'agent:screen-drop'/.test(read('src/main.js').split('const UI_ONLY_IPC')[1].split(']);')[0]) && /'agent:screen-drop'/.test(read('src/features/chat-page.js')));
    check('the sidebar composer has the camera button and loads the detector; the full-page chat has no camera button (it never attaches the tab)', /id="screen-btn"/.test(read('src/renderer/index.src.html')) && /ai\/screen-intent\.js/.test(read('src/renderer/index.src.html')) && !/id="screen-btn"/.test(read('src/renderer/chat-page.html')));
    const en = JSON.parse(read('src/locales/en.json'));
    check('the strings exist', ['composer.screen.idle', 'composer.screen.auto', 'composer.screen.on', 'composer.screen.off', 'composer.screen.label', 'chat.screen.image', 'chat.screen.text', 'chat.screen.remove', 'chat.screen.removed', 'chat.screen.untitled'].every((k) => typeof en[k] === 'string' && en[k]));
  }

  // ---- the composer's camera button and the chip (renderer/chat-core.js, its own section run against a tiny fake DOM)
  {
    const vm = require('vm');
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'chat-core.js'), 'utf8').replace(/\r\n/g, '\n');
    const section = src.split('// ---------- screen context:')[1].split('// ---------- attachments:')[0];
    class El {
      constructor(tag) { this.tag = tag; this.children = []; this.dataset = {}; this.attrs = {}; this.classes = new Set(); this.disabled = false; this.parent = null; }
      get classList() { const c = this.classes; return { add: (n) => c.add(n), contains: (n) => c.has(n) }; }
      set className(v) { this.classes = new Set(String(v).split(' ')); }
      setAttribute(k, v) { this.attrs[k] = v; }
      append(...n) { for (const x of n) { if (x && typeof x === 'object') x.parent = this; this.children.push(x); } }
      remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
      querySelector(sel) { const want = sel.replace('.', ''); const walk = (e) => { for (const c of e.children) { if (c && c.classes?.has(want)) return c; const r = c?.children && walk(c); if (r) return r; } return null; }; return walk(this); }
      focus() { this.focused = true; }
    }
    const screenBtn = new El('button');
    const bubble = new El('div');
    const calls = [];
    const ctx = {
      optional: () => screenBtn,
      messages: { querySelectorAll: () => [] },
      prompt: new El('textarea'),
      running: false,
      t: (k, v = {}) => k + (v.title ? ':' + v.title : ''),
      document: { createElement: (tag) => new El(tag) },
      Object, Boolean, String, Promise,
      window: { screenIntent: require('../../src/ai/screen-intent'), assistant: { dropScreen: async (id) => { calls.push(id); return id !== 'bad'; } } },
    };
    ctx.prompt.value = '';
    vm.createContext(ctx);
    vm.runInContext('//' + section + ';\nthis.api = { renderScreenBtn, takeScreenMode, screenChip, getMode: () => screenMode };', ctx);
    const { renderScreenBtn, takeScreenMode, screenChip } = ctx.api;
    const type = (v) => { ctx.prompt.value = v; renderScreenBtn(); };
    type(''); check('button: idle when nothing is typed', screenBtn.dataset.state === 'idle' && screenBtn.attrs['aria-pressed'] === 'false');
    type('what is this error?'); check('button: lit (auto) as the user types a pointer', screenBtn.dataset.state === 'auto' && screenBtn.attrs['aria-pressed'] === 'true' && /composer.screen.auto/.test(screenBtn.title));
    type('this is wrong, try again'); check('button: stays idle for "this is wrong"', screenBtn.dataset.state === 'idle');
    type('what is this error?'); screenBtn.onclick(); check('button: a click on the lit button turns it off for the next message', screenBtn.dataset.state === 'off' && ctx.api.getMode() === 'off');
    check('button: sending passes "off" once, then it is back to the words', takeScreenMode() === 'off' && ctx.api.getMode() === null && screenBtn.dataset.state === 'auto');
    type('hello'); screenBtn.onclick(); check('button: a click on the dark button forces it on', screenBtn.dataset.state === 'on' && takeScreenMode() === 'on');
    type('hello'); check('button: no choice and no pointer sends nothing special', takeScreenMode() === undefined);
    screenChip(bubble, { id: 's1', kind: 'image', title: 'Report', thumb: 'data:image/jpeg;base64,AA' });
    const chip = bubble.querySelector('.msg-screen');
    check('chip: "Included a screenshot of <title>" with a thumbnail and an x', chip && /chat.screen.image:Report/.test(chip.children[0].textContent) && chip.querySelector('.msg-screen-thumb') && chip.querySelector('.msg-screen-x'));
    screenChip(bubble, { id: 's2', kind: 'image', title: 'Again' });
    check('chip: one per message', bubble.children.length === 1);
    const x = chip.querySelector('.msg-screen-x');
    await x.onclick();
    check('chip: x asks main to drop it, then the chip says it is removed and loses its thumbnail', calls[0] === 's1' && chip.classes.has('removed') && /chat.screen.removed/.test(chip.children[0].textContent) && !chip.querySelector('.msg-screen-thumb') && !chip.querySelector('.msg-screen-x'));
    const b2 = new El('div'); screenChip(b2, { id: 'bad', kind: 'text', title: '' });
    const x2 = b2.querySelector('.msg-screen-x'); await x2.onclick();
    check('chip: a refused x (a run is going) leaves the chip as it was', !b2.querySelector('.msg-screen').classes.has('removed') && !x2.disabled && /chat.screen.text:chat.screen.untitled/.test(b2.querySelector('.msg-screen').children[0].textContent), b2.querySelector('.msg-screen').children[0].textContent);
  }

  console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
