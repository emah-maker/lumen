// Natural read-aloud voice (features/read-aloud.js, renderer/read-aloud.js, renderer/tts-player.js, renderer/reader-tts.js), in the real app
// with a stand-in voice engine (global.__tts, test mode only: no model, no download, no audio device needed). Hidden window, throwaway
// profile, a fake Claude client. Checked on lumen://chat: the first press asks once (natural or the computer's voices) and the answer is saved;
// the download shows progress and the voice then speaks the reply's text in chunks; "read it aloud" typed in the chat box reads the last reply
// and is NOT sent to the AI; "stop reading" stops it; "...and read it to me" is sent unchanged and the reply is read when it arrives;
// "read this article and tell me what it says" is an ordinary question. In Reader mode: Listen speaks through the natural voice chunk by
// chunk, highlights the paragraph, and Stop works.
// Run: LUMEN_TEST_BACKGROUND=1 CLAUDE_BROWSER_TEST=1 node test/e2e/read-aloud.js
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

let failures = 0;
const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 10000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(100); } return v; };

const PARA = 'Lumen reader fixture paragraph. The quick brown fox jumps over the lazy dog, again and again, so that this block of text is long enough for Readability to treat it as the body of a real article rather than navigation or boilerplate. ';
const ARTICLE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Read Aloud Fixture Article</title></head><body>
<nav><a href="/">Home</a></nav>
<article>
<h1>Read Aloud Fixture Article</h1>
${[1, 2, 3, 4].map((n) => `<p>${n}. ${PARA.repeat(3)}</p>`).join('\n')}
</article>
</body></html>`;

(async () => {
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(ARTICLE); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-test-readaloud-'));
  const missing = path.join(profile, 'no-such-cli.exe');
  const app = await electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_TEST_BACKGROUND: '1', LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing },
  });
  try {
    const ui = await app.firstWindow();
    const errors = [];
    ui.on('pageerror', (e) => errors.push(e.message));
    await ui.waitForSelector('.tab');
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setSize(1400, 900); });

    // The fake Claude client (as in chat-features2) and the stand-in voice.
    await app.evaluate(() => {
      global.__settings.backend.set('sidebarNewChat', false);
      const fake = global.__fake = { n: 0 };
      global.__agent.getClient = () => ({ beta: { messages: { stream: (params) => {
        const text = `Reply ${++fake.n}. The quick brown fox jumps over the lazy dog. A second sentence follows it.`;
        const message = { role: 'assistant', model: params.model, stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: { input_tokens: 100, output_tokens: 20 } };
        return {
          async *[Symbol.asyncIterator]() { yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }; },
          finalMessage: async () => message,
        };
      } } } });
      const tts = global.__ttsFake = { ready: false, installs: 0, speaks: [], cancels: 0, listeners: [] };
      const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
      global.__tts = {
        local: {
          status: () => ({ supported: true, ready: tts.ready, bytesNeeded: tts.ready ? 0 : 350e6, downloading: false, progress: { done: 0, total: 0 } }),
          install: async () => { tts.installs++; for (const done of [100, 250, 350]) { for (const fn of tts.listeners) fn({ phase: 'download', done, total: 350 }); await sleepMs(30); } tts.ready = true; },
          files: () => null,
          onProgress: (fn) => { tts.listeners.push(fn); return () => { tts.listeners = tts.listeners.filter((x) => x !== fn); }; },
        },
        engine: {
          speak: (req, handlers) => {
            tts.speaks.push(req);
            let live = true;
            (async () => {
              for (let i = 0; i < req.chunks.length && live; i++) {
                await sleepMs(40);
                if (live) handlers.onChunk({ index: i, samples: new Float32Array(36000), sampleRate: 24000, ms: 4 }); // a second and a half of silence (long enough to stop it mid-way)
              }
              while (live && tts.hold) await sleepMs(20); // (a test can keep the voice "still working" so that Stop reaches it)
              if (live) handlers.onDone({ cancelled: false });
            })();
            return { cancel() { if (live) { live = false; tts.cancels++; handlers.onDone({ cancelled: true }); } } };
          },
          warm() {}, stop() {}, running: () => false,
        },
      };
    });

    await app.evaluate(() => global.__chatPage.open());
    const tab = await waitFor(() => app.evaluate(() => global.__chatPage.tabs().find((t) => t.chat && /chat-page\.html$/.test(t.url))));
    check('the chat page opens', Boolean(tab), 'no chat tab');
    const inPage = (code) => app.evaluate(async (_e, c) => {
      const t = global.__chatPage.tabs().find((x) => x.chat);
      if (!t) return 'NO CHAT TAB';
      try { return await global.__chatPage.contents(t.id).executeJavaScript(c, true); } catch (err) { return `ERROR ${err?.message || err}`; }
    }, code);
    await waitFor(async () => (await inPage("document.body.classList.contains('cp-booting')")) === false);
    const fakeState = () => app.evaluate(() => ({ n: global.__fake.n, installs: global.__ttsFake.installs, cancels: global.__ttsFake.cancels, speaks: global.__ttsFake.speaks.map((s) => s.chunks.join(' ')), setting: global.__settings.backend.prefs().readAloudVoices }));
    const replies = () => inPage("document.querySelectorAll('.msg.assistant .reply-copy').length");
    const type = (text) => inPage(`(() => { const p = document.getElementById('prompt'); p.value = ${JSON.stringify(text)}; p.dispatchEvent(new Event('input')); document.getElementById('send').click(); return 1; })()`);
    const box = () => inPage("document.getElementById('prompt').value");
    const row = () => inPage("(() => { const r = document.querySelector('.read-aloud-status'); return r ? { phase: r.dataset.phase, text: r.textContent } : null; })()");
    const idle = async () => waitFor(async () => !(await row()) && (await inPage("document.querySelectorAll('.reply-speak.on').length")) === 0, 8000);

    // ---- a first reply, then the first press asks
    await type('Tell me about foxes');
    check('a reply arrives', await waitFor(async () => (await replies()) === 1), await replies());
    await waitFor(async () => (await inPage("document.getElementById('send').classList.contains('stop')")) === false);
    check('the reply has a Read aloud button', await inPage("Boolean(document.querySelector('.msg.assistant > .reply-speak'))") === true);
    await inPage("document.querySelector('.reply-speak').click(); 1");
    const asked = await waitFor(async () => (await row())?.phase === 'ask' && row());
    check('the first press asks: natural voice or this computer\'s voices', Boolean(asked) && /Natural voice/.test(asked.text) && /computer/.test(asked.text), JSON.stringify(asked));
    check('...and nothing was downloaded or spoken yet', (await fakeState()).installs === 0 && (await fakeState()).speaks.length === 0);
    await inPage("[...document.querySelectorAll('.read-aloud-status .notice-action')].find((b) => /Natural/.test(b.textContent)).click(); 1");
    check('the answer is saved (readAloudVoices = natural)', await waitFor(async () => (await fakeState()).setting === 'natural'), JSON.stringify(await fakeState()));
    check('the download runs, then the voice speaks the reply\'s text', await waitFor(async () => { const s = await fakeState(); return s.installs === 1 && s.speaks.length === 1 && /quick brown fox/.test(s.speaks[0]); }), JSON.stringify(await fakeState()));
    check('the spoken text is the reply, without the buttons around it', !/Read aloud|Copy/.test((await fakeState()).speaks[0] || ''), (await fakeState()).speaks[0]);
    check('the voice finishes by itself and the button goes back', await idle(), JSON.stringify(await row()));

    // ---- the second press does not ask again
    await inPage("document.querySelector('.reply-speak').click(); 1");
    check('a second press speaks at once, no question, no download', await waitFor(async () => (await fakeState()).speaks.length === 2), JSON.stringify(await fakeState()));
    check('...and no second download', (await fakeState()).installs === 1);
    await inPage("document.querySelector('.reply-speak').click(); 1"); // (a press while reading stops it)
    check('a press while it reads stops it', await waitFor(async () => (await fakeState()).cancels >= 1 && (await inPage("document.querySelectorAll('.reply-speak.on').length")) === 0), JSON.stringify(await fakeState()));
    await idle();

    // ---- a typed command is handled here and never sent to the AI
    await app.evaluate(() => { global.__ttsFake.hold = true; });
    const before = await fakeState();
    await type('read it aloud');
    check('"read it aloud": the box is cleared', await waitFor(async () => (await box()) === ''), await box());
    check('...the last reply is read', await waitFor(async () => (await fakeState()).speaks.length === before.speaks.length + 1), JSON.stringify(await fakeState()));
    const reading = await waitFor(async () => (await row())?.phase === 'reading' && row());
    check('...a status row says it is reading, with a Stop', Boolean(reading) && /Reading the reply aloud/.test(reading.text) && /Stop/.test(reading.text), JSON.stringify(reading));
    check('...and the AI was not asked', (await fakeState()).n === 1 && (await replies()) === 1, JSON.stringify(await fakeState()));
    await type('stop reading');
    check('"stop reading" stops it', await waitFor(async () => (await fakeState()).cancels > before.cancels && !(await row())), JSON.stringify([await fakeState(), await row()]));
    check('...and is not sent to the AI either', (await fakeState()).n === 1);
    await app.evaluate(() => { global.__ttsFake.hold = false; });
    await idle();

    // ---- "...and read it to me" is sent, and the reply is read when it arrives
    const speaksBefore = (await fakeState()).speaks.length;
    await type('Tell me about owls and read it to me');
    check('the request is sent as written', await waitFor(async () => (await replies()) === 2 && (await fakeState()).n === 2), JSON.stringify(await fakeState()));
    check('the message in the chat is the request, unchanged', await inPage("[...document.querySelectorAll('.msg.user')].pop().textContent.includes('Tell me about owls and read it to me')") === true);
    check('the new reply is read when it finishes', await waitFor(async () => { const s = await fakeState(); return s.speaks.length === speaksBefore + 1 && /Reply 2/.test(s.speaks[s.speaks.length - 1]); }), JSON.stringify(await fakeState()));
    await type('stop reading');
    await idle();

    // ---- a question that merely mentions reading is an ordinary question
    const sent = (await fakeState()).speaks.length;
    await type('read this article and tell me what it says');
    check('"read this article and tell me what it says" goes to the AI', await waitFor(async () => (await fakeState()).n === 3 && (await replies()) === 3), JSON.stringify(await fakeState()));
    await sleep(400);
    check('...and nothing is read aloud', (await fakeState()).speaks.length === sent && !(await row()), JSON.stringify([await fakeState(), await row()]));

    // ---- Reader mode: Listen through the natural voice
    const tabId = await app.evaluate(async (_e, u) => { const t = global.__agent.browser.openTab(u); await new Promise((r) => t.webContents.once('did-finish-load', r)); return t.id; }, `${base}/article`);
    await waitFor(() => app.evaluate((_e, i) => global.__pageTools.tab(i).readerable, tabId));
    await app.evaluate(() => global.__pageTools.toggleReader());
    const inTab = (js) => app.evaluate((_e, [i, code]) => global.__pageTools.tab(i).view.webContents.executeJavaScript(code), [tabId, js]);
    check('Reader mode opens', await waitFor(() => inTab("document.body.dataset.ready === 'true' && Boolean(document.getElementById('listen'))")) === true);
    check('the Listen button shows (the natural voice is there)', await waitFor(async () => (await inTab("document.getElementById('listen').hidden")) === false), await inTab("document.getElementById('listen').hidden"));
    const readerBefore = (await fakeState()).speaks.length;
    await inTab("document.getElementById('listen').click(); 1");
    check('Listen speaks through the natural voice, in chunks', await waitFor(async () => { const s = await fakeState(); return s.speaks.length === readerBefore + 1 && s.speaks[s.speaks.length - 1].includes('Read Aloud Fixture Article'); }), JSON.stringify(await fakeState()));
    check('a paragraph is highlighted while it plays', await waitFor(async () => (await inTab("document.querySelectorAll('.speaking').length")) === 1), await inTab("document.querySelectorAll('.speaking').length"));
    check('the button says Pause and Stop is shown', (await inTab("document.getElementById('listen').textContent")) === 'Pause' && (await inTab("document.getElementById('stop').hidden")) === false);
    const cancelsBefore = (await fakeState()).cancels;
    await inTab("document.getElementById('stop').click(); 1");
    check('Stop cancels the voice, clears the highlight and the button reads Listen', await waitFor(async () => (await fakeState()).cancels > cancelsBefore && (await inTab("document.querySelectorAll('.speaking').length")) === 0 && (await inTab("document.getElementById('listen').textContent")) === 'Listen'), JSON.stringify(await fakeState()));

    // ---- Right-click on a page: Read aloud (the selected text) and Read page aloud, read by the sidebar (`ui`)
    await app.evaluate(async (_e, u) => { const t = global.__agent.browser.openTab(u); await new Promise((r) => t.webContents.once('did-finish-load', r)); global.__raTab = t; }, `${base}/article`);
    await app.evaluate(() => { global.__menu = null; global.__captureContextMenu = (items) => { global.__menu = items; }; });
    const menuFor = (selectionText) => app.evaluate((_e, s) => {
      global.__menu = null;
      global.__raTab.webContents.emit('context-menu', { preventDefault() {} }, { x: 20, y: 20, selectionText: s, isEditable: false, mediaType: 'none', srcURL: '', linkURL: '', mediaFlags: {}, editFlags: {}, dictionarySuggestions: [], misspelledWord: '', frame: null });
      return (global.__menu || []).map((i) => i.label || i.role || i.type);
    }, selectionText);
    const clickItem = (label) => app.evaluate((_e, l) => { global.__menu.find((i) => i.label === l).click(); }, label);
    const uiRow = () => ui.evaluate(() => { const r = document.querySelector('.read-aloud-status'); return r ? { phase: r.dataset.phase, text: r.textContent } : null; });
    let labels = await menuFor('Owls hunt at night and sleep by day.');
    check('right-click on selected text offers Read aloud', labels.includes('Read aloud'), labels.join(' | '));
    let spoken = (await fakeState()).speaks.length;
    await app.evaluate(() => { global.__ttsFake.hold = true; });
    await clickItem('Read aloud');
    check('Read aloud speaks the selected text with the natural voice', await waitFor(async () => { const s = await fakeState(); return s.speaks.length === spoken + 1 && /Owls hunt at night/.test(s.speaks[s.speaks.length - 1]); }), JSON.stringify(await fakeState()));
    check('...in the sidebar: a "Reading the selection aloud" line with a Stop', await waitFor(async () => { const r = await uiRow(); return Boolean(r) && /Reading the selection aloud/.test(r.text) && /Stop/.test(r.text); }), JSON.stringify(await uiRow()));
    const stopsBefore = (await fakeState()).cancels;
    await ui.evaluate(() => { [...document.querySelectorAll('.read-aloud-status button')].find((b) => /Stop/.test(b.textContent))?.click(); });
    check('...and its Stop stops the voice', await waitFor(async () => (await fakeState()).cancels > stopsBefore && !(await uiRow())), JSON.stringify([await fakeState(), await uiRow()]));
    await app.evaluate(() => { global.__ttsFake.hold = false; });
    labels = await menuFor('');
    check('right-click on the page offers Read page aloud', labels.includes('Read page aloud'), labels.join(' | '));
    spoken = (await fakeState()).speaks.length;
    await clickItem('Read page aloud');
    check('Read page aloud reads the tab\'s article', await waitFor(async () => { const s = await fakeState(); return s.speaks.length === spoken + 1 && s.speaks[s.speaks.length - 1].includes('Read Aloud Fixture Article'); }), JSON.stringify(await fakeState()));
    await app.evaluate(() => { global.__captureContextMenu = null; });

    check('no script errors on the chat page or the window', errors.length === 0, errors.join(' | '));
  } finally {
    await app.close().catch(() => {});
    server.close();
  }
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('FAIL  e2e crashed', e); process.exit(1); });
