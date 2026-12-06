// Voice input in the chat box, in the real app (hidden window, throwaway profile, no keys, no network). Checked: the mic button is in the
// sidebar's composer and on lumen://chat; with no OpenAI or Gemini key, on Windows, voice input runs on this device (ai/local-stt.js) with no
// Settings nudge: silence comes back empty without a download, and a recording whose first-use download fails (tests have no network)
// says what failed; elsewhere the status says which key to add; a click with voice input Off points to Settings; the microphone is
// allowed for Lumen's own sidebar and chat page (audio only: the camera still is not), while a web page still reads "prompt"; Settings'
// "Off" turns it off; Esc puts the button back. The transcription requests themselves are covered by test/units/dictation-units.js.
// Run: LUMEN_TEST_BACKGROUND=1 CLAUDE_BROWSER_TEST=1 node test/e2e/dictation.js
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

let failures = 0;
const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch { /* not yet */ } await sleep(100); } return v; };

(async () => {
  const server = http.createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>web</title><p>web page</p>'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const webUrl = `http://127.0.0.1:${server.address().port}/`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-test-dictation-'));
  const env = { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, LUMEN_TEST_BACKGROUND: '1' };
  delete env.OPENAI_API_KEY; delete env.GEMINI_API_KEY;
  // (the fake microphone: Chromium's own test device, which plays a beep, so no real microphone is opened)
  const app = await electron.launch({ args: [path.join(__dirname, '..', '..'), '--use-fake-device-for-media-stream'], env });
  try {
    const ui = await app.firstWindow();
    await ui.waitForSelector('#prompt', { state: 'attached' });

    check('sidebar: the mic button sits in the composer', await ui.evaluate(() => Boolean(document.querySelector('#composer #mic-btn')) && document.getElementById('mic-btn').dataset.state === 'idle'));
    const status = await ui.evaluate(() => window.assistant.dictation.status());
    const onDevice = process.platform === 'win32';
    // A 16 kHz mono 16-bit WAV, made in the page: silence, or a tone loud enough to be speech.
    const wavIn = (page, amp) => page.evaluate((a) => {
      const n = 16000; const v = new DataView(new ArrayBuffer(44 + n * 2)); const s = (at, t) => { for (let i = 0; i < t.length; i++) v.setUint8(at + i, t.charCodeAt(i)); };
      s(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); s(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, 'data'); v.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(Math.sin(i / 10) * a * 32767), true);
      return window.assistant.dictation.transcribe(new Uint8Array(v.buffer), 'wav');
    }, amp);
    if (onDevice) {
      check('no key on Windows: on-device voice input, no message, no key named', status.provider === 'local' && status.engines.join() === 'local' && status.format === 'wav' && !status.message && !('key' in status), JSON.stringify(status));
      check('no key on Windows: the first use is announced (not downloaded yet in a fresh profile)', status.local && status.local.ready === false && status.local.bytesNeeded > 50e6, JSON.stringify(status.local));
      const quiet = await wavIn(ui, 0);
      check('silence: empty text, no error (nothing downloaded, nothing invented)', quiet && quiet.text === '' && !quiet.error, JSON.stringify(quiet));
      const loud = await wavIn(ui, 0.3);
      check('a recording whose first-use download fails: says what failed, no Settings nudge', /couldn't be downloaded/.test(loud.error || '') && !loud.settings && !/API key/.test(loud.error), JSON.stringify(loud));
      let leftovers = [];
      try { leftovers = fs.readdirSync(path.join(profile, 'speech-to-text')).filter((n) => /\.part|\.zip$|^ggml-/.test(n)); } catch { /* never created: nothing left either */ }
      check('…and the failed download leaves nothing behind', !leftovers.length, leftovers.join());
    } else {
      check('no key where on-device cannot run: no provider, and the message names both keys', status.provider === null && /OpenAI or Google Gemini/.test(status.message) && !('key' in status), JSON.stringify(status));
      const refused = await ui.evaluate(() => window.assistant.dictation.transcribe(new Uint8Array([1, 2, 3]), 'webm'));
      check('no key: a transcription is refused before anything is sent', Boolean(refused.error) && refused.settings === true, JSON.stringify(refused));
    }

    // Live voice input (ai/live-stt.js): a stand-in recogniser takes the place of whisper.cpp (global.__sttLiveEngine, test mode only).
    if (onDevice) {
      check('on-device status is live, with no length limit and no key', status.live === true && status.maxSeconds === 0, JSON.stringify(status));
      await app.evaluate(() => {
        global.__live = { hold: 0, release: 0, warm: 0, asks: [] };
        global.__sttLiveEngine = {
          hold() { global.__live.hold++; }, release() { global.__live.release++; }, warm() { global.__live.warm++; return Promise.resolve(); },
          transcribe: async (pcm, opts) => { global.__live.asks.push({ seconds: pcm.length / 32000, prompt: opts?.prompt || '' }); return { text: 'hello from the fake engine' }; },
        };
      });
      const state = () => ui.evaluate(() => document.getElementById('mic-btn').dataset.state);
      const box = () => ui.evaluate(() => document.getElementById('prompt').value);
      await ui.evaluate(() => { document.body.classList.remove('sidebar-hidden'); document.getElementById('prompt').value = ''; document.getElementById('prompt').focus(); });
      await ui.evaluate(() => document.getElementById('mic-btn').dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true })));
      check('mic click: recording starts (the fake microphone)', await waitFor(async () => (await state()) === 'recording', 8000));
      const timeText = await ui.evaluate(() => document.querySelector('.dictation-time')?.textContent || '');
      check('the clock counts up with no limit shown', /^\d+:\d\d$/.test(timeText), timeText);
      check('the box is read-only while words are placed in it', await ui.evaluate(() => document.getElementById('prompt').readOnly === true));
      const live = await waitFor(async () => (await box()).includes('hello from the fake engine'), 20000);
      check('the words appear in the box while still recording', Boolean(live) && (await state()) === 'recording', `${await box()} / ${await state()}`);
      const mid = await app.evaluate(() => ({ hold: global.__live.hold, release: global.__live.release, warm: global.__live.warm }));
      check('the engine is held for the recording and warmed at the start', mid.hold === 1 && mid.release === 0 && mid.warm === 1, JSON.stringify(mid));
      await ui.evaluate(() => document.getElementById('mic-btn').dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true })));
      check('second click: back to idle with the final text in the box, once', await waitFor(async () => (await state()) === 'idle', 8000) && (await box()) === 'hello from the fake engine', `${await box()} / ${await state()}`);
      const end = await app.evaluate(() => ({ hold: global.__live.hold, release: global.__live.release, longest: Math.max(...global.__live.asks.map((a) => a.seconds)) }));
      check('the engine is let go when the recording ends', end.hold === 1 && end.release === 1, JSON.stringify(end));
      check('the box is editable again', await ui.evaluate(() => document.getElementById('prompt').readOnly === false));
      // Esc takes the live words back out.
      await ui.evaluate(() => { const p = document.getElementById('prompt'); p.value = 'Please '; p.focus(); p.setSelectionRange(7, 7); });
      await ui.evaluate(() => document.getElementById('mic-btn').dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true })));
      check('Esc test: words placed after the existing text, with a space kept', await waitFor(async () => (await box()) === 'Please hello from the fake engine', 20000), await box());
      await ui.keyboard.press('Escape');
      check('Esc: the words are taken back out and recording stops', await waitFor(async () => (await state()) === 'idle' && (await box()) === 'Please ', 5000), `${await box()} / ${await state()}`);
      const after = await app.evaluate(() => ({ hold: global.__live.hold, release: global.__live.release }));
      check('…and the engine is let go again (every hold has a release)', after.hold === after.release && after.hold === 2, JSON.stringify(after));
      // The page API itself: from the sidebar, with nothing recording, audio is ignored and stop says nothing was recorded.
      const stray = await ui.evaluate(async () => { window.assistant.dictation.live.audio(new Int16Array(1600).buffer); return window.assistant.dictation.live.stop(); });
      check('audio and stop with no recording are refused quietly', Boolean(stray.error) && !stray.text, JSON.stringify(stray));
      await app.evaluate(() => { delete global.__sttLiveEngine; });
    }

    // Lumen's own page: the microphone is allowed (no prompt); the camera is not.
    const micState = await ui.evaluate(() => navigator.permissions.query({ name: 'microphone' }).then((s) => s.state, (e) => `error ${e.message}`));
    check('sidebar page: microphone permission reads granted', micState === 'granted', micState);
    if (process.platform !== 'darwin') { // (on a Mac this would bring up the system's microphone prompt for the test app)
      const mic = await ui.evaluate(() => navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => { s.getTracks().forEach((t) => t.stop()); return 'granted'; }, (e) => e.name));
      check('sidebar page: getUserMedia(audio) is not refused by Lumen', mic === 'granted' || mic === 'NotFoundError' || mic === 'NotReadableError', mic);
    }
    const cam = await ui.evaluate(() => navigator.mediaDevices.getUserMedia({ video: true }).then((s) => { s.getTracks().forEach((t) => t.stop()); return 'granted'; }, (e) => e.name));
    check('sidebar page: the camera is still refused', cam !== 'granted', cam);

    // A web page is unchanged: it would be asked, never handed the microphone.
    const webState = await app.evaluate((_e, url) => new Promise((res) => {
      const t = global.__agent.browser.openTab(url);
      t.webContents.once('did-finish-load', () => t.webContents.executeJavaScript("navigator.permissions.query({ name: 'microphone' }).then((s) => s.state)").then(res, (e) => res(`error ${e.message}`)));
    }), webUrl);
    check('web page: microphone still reads "prompt" (not granted)', webState === 'prompt', webState);

    // Off in Settings; a click then says how to turn it back on, with a way to Settings (and never opens the microphone).
    await app.evaluate(() => global.__settings.backend.set('dictationProvider', 'off'));
    const off = await ui.evaluate(() => window.assistant.dictation.status());
    check('Settings Off: no provider, and it says how to turn it back on', off.provider === null && off.reason === 'off' && /Settings/.test(off.message), JSON.stringify(off));
    await ui.evaluate(() => { document.body.classList.remove('sidebar-hidden'); });
    await ui.evaluate(() => document.getElementById('mic-btn').dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true })));
    const note = await waitFor(() => ui.evaluate(() => { const n = document.getElementById('attachment-note'); return n && !n.hidden && n.textContent; }));
    check('a click with voice input off: the note says so, with Open Settings', /off/i.test(note || '') && /Open Settings/.test(note || ''), note);
    check('and the button is back to idle', await waitFor(() => ui.evaluate(() => document.getElementById('mic-btn').dataset.state === 'idle')));
    const bad = await app.evaluate(() => global.__settings.backend.set('dictationProvider', 'groq').then(() => 'accepted', (e) => e.message));
    check('Settings: an unknown provider is refused', bad !== 'accepted', bad);
    await app.evaluate(() => global.__settings.backend.set('dictationProvider', 'auto'));

    // lumen://chat has it too.
    await app.evaluate(() => global.__chatPage.open());
    const chatId = await waitFor(() => app.evaluate(() => global.__chatPage.tabs().find((x) => x.chat)?.id));
    const inChat = (code) => app.evaluate((_e, [id, c]) => global.__chatPage.contents(id).executeJavaScript(c, true), [chatId, code]);
    check('chat page: the mic button sits in the composer', await waitFor(() => inChat("Boolean(document.querySelector('#composer #mic-btn'))")));
    const chatStatus = await inChat('window.assistant.dictation.status()');
    check('chat page: the status call is allowed and matches the sidebar', chatStatus && (onDevice ? chatStatus.provider === 'local' && !chatStatus.message : chatStatus.provider === null && /API key/.test(chatStatus.message)), JSON.stringify(chatStatus));
    const chatMic = await inChat("navigator.permissions.query({ name: 'microphone' }).then((s) => s.state)");
    check('chat page: microphone permission reads granted', chatMic === 'granted', chatMic);
  } catch (err) {
    failures++;
    console.log(`FAIL  dictation suite threw  -> ${err?.stack || err}`);
  } finally {
    await app.close().catch(() => {});
    server.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
  console.log(`\ndictation: ${failures ? `${failures} failed` : 'all passed'}`);
  process.exit(failures ? 1 : 0);
})();
