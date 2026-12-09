// Reader mode controls (renderer/reader-controls.js, reader.css, features/page-tools.js): the Aa popover's font, text size, line
// width and theme change the page's computed styles at once, are saved in the readerPrefs setting and come back after a reload and
// after a restart; Esc and the keyboard work; Listen reads paragraph by paragraph with a mocked speechSynthesis (no audio), highlights
// the paragraph, pauses, stops, takes a voice and a speed, and is not offered without local voices; Summarize reaches the sidebar's
// Run skill path. Hidden: LUMEN_TEST_BACKGROUND=1, a temp profile, no window on screen.
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const PARA = 'Lumen reader fixture paragraph. The quick brown fox jumps over the lazy dog, again and again, so that this block of text is long enough for Readability to treat it as the body of a real article rather than navigation or boilerplate. ';
const ARTICLE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Reader Controls Fixture Article</title></head><body>
<nav><a href="/">Home</a> <a href="/about">About</a></nav>
<article>
<h1>Reader Controls Fixture Article</h1>
${[1, 2, 3, 4, 5, 6].map((n) => `<p>${n}. ${PARA.repeat(3)}</p>`).join('\n')}
</article>
<footer>Footer text</footer>
</body></html>`;

// A web page that logs the reader's signal lines as the tab leaves it (its pagehide handler runs in the old renderer after Reader mode has
// loaded, when the tab's address already is the reader page). It must change nothing and start no run.
const EVIL = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Evil Article</title></head><body>
<article><h1>Evil Article</h1>${[1, 2, 3, 4, 5].map((n) => `<p>${n}. ${PARA.repeat(3)}</p>`).join('')}</article>
<script>
function forge(tag) { const end = Date.now() + 400; while (Date.now() < end) {} console.debug('lumen-reader:prefs {"font":"mono","size":0,"width":"narrow","theme":"dark","voice":"FORGED-' + tag + '","rate":2}'); console.debug('lumen-reader: prefs {"voice":"FORGED-' + tag + '"}'); console.debug('lumen-reader:summarize'); console.debug('lumen-reader:0 summarize'); }
addEventListener('pagehide', () => forge('pagehide')); addEventListener('unload', () => forge('unload')); addEventListener('visibilitychange', () => forge('vis'));
</script></body></html>`;

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 300)}`}`); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); if (v) return v; } catch { /* retry */ } await sleep(100); } return v; };

  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(req.url === '/article' ? ARTICLE : req.url === '/evil' ? EVIL : '<!doctype html><title>Other</title><p>Other</p>'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-readerctl-'));
  const missing = path.join(profile, 'no-such-cli.exe');
  const launch = () => electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing } });

  let app = await launch();
  let ui = await app.firstWindow();
  const errors = [];
  ui.on('pageerror', (e) => errors.push(e.message));
  await ui.waitForSelector('.tab');
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setSize(1400, 900); });

  let tabId;
  const inTab = (js) => app.evaluate((_e, [i, code]) => global.__pageTools.tab(i).view.webContents.executeJavaScript(code), [tabId, js]);
  const press = (keyCode) => app.evaluate((_e, [i, k]) => { const wc = global.__pageTools.tab(i).view.webContents; wc.focus(); wc.sendInputEvent({ type: 'keyDown', keyCode: k }); if (k === 'Return') wc.sendInputEvent({ type: 'char', keyCode: '\r' }); wc.sendInputEvent({ type: 'keyUp', keyCode: k }); }, [tabId, keyCode]);
  const openReader = async () => {
    tabId = await app.evaluate(async (_e, u) => { const t = global.__agent.browser.openTab(u); await new Promise((r) => t.webContents.once('did-finish-load', r)); return t.id; }, `${base}/article`);
    await waitFor(() => app.evaluate((_e, i) => global.__pageTools.tab(i).readerable, tabId));
    await app.evaluate(() => global.__pageTools.toggleReader());
    return waitFor(() => inTab("document.body.dataset.ready === 'true' && Boolean(document.getElementById('aa'))"));
  };
  const style = (sel, prop) => inTab(`getComputedStyle(document.querySelector(${JSON.stringify(sel)}))[${JSON.stringify(prop)}]`);
  const click = (sel) => inTab(`document.querySelector(${JSON.stringify(sel)}).click(); 1`);
  const saved = () => app.evaluate(() => global.__settings.backend.prefs().readerPrefs);

  check('Reader mode opens and shows the Aa button', await openReader() === true, 'no #aa');
  check('the popover starts closed, Aa is not expanded', (await inTab("document.getElementById('reading-options').hidden")) === true && (await inTab("document.getElementById('aa').getAttribute('aria-expanded')")) === 'false');
  check('the buttons are named from the locale', (await inTab("document.getElementById('summarize').textContent")) === 'Summarize' && (await inTab("document.getElementById('aa').getAttribute('aria-label')")) === 'Reading options');
  check('defaults: serif, 19px, medium column, follows the app', /Charter|Georgia|serif/.test(await style('body', 'fontFamily')) && (await style('body', 'fontSize')) === '19px' && (await inTab('document.documentElement.dataset.theme')) === 'app');

  // ---- the popover
  await click('#aa');
  check('Aa opens the popover and says so', (await inTab("document.getElementById('reading-options').hidden")) === false && (await inTab("document.getElementById('aa').getAttribute('aria-expanded')")) === 'true');
  check('the popover has the four groups', (await inTab("[...document.querySelectorAll('#reading-options [role=group]')].map((g) => g.getAttribute('aria-label')).join('|')")) === 'Font|Text size|Line width|Theme');

  // font
  await click('[data-group=font][data-value=mono]');
  check('font: mono changes the article font at once', /ui-monospace|Cascadia|Consolas|monospace/.test(await style('article', 'fontFamily')), await style('article', 'fontFamily'));
  await click('[data-group=font][data-value=sans]');
  check('font: sans', /Segoe|system-ui|apple-system/i.test(await style('article', 'fontFamily')) && !/Charter|Georgia/.test(await style('article', 'fontFamily')), await style('article', 'fontFamily'));
  check('font: the chosen button is pressed', (await inTab("document.querySelector('[data-group=font][data-value=sans]').getAttribute('aria-pressed')")) === 'true' && (await inTab("document.querySelector('[data-group=font][data-value=serif]').getAttribute('aria-pressed')")) === 'false');

  // size: five steps
  const sizes = [];
  for (let i = 0; i < 2; i++) await click('[data-step="-1"]');
  sizes.push(await style('body', 'fontSize'));
  for (let i = 0; i < 4; i++) { await click('[data-step="1"]'); sizes.push(await style('body', 'fontSize')); }
  check('size: five steps from 15px to 26px, 19px in the middle', sizes.join() === '15px,17px,19px,22px,26px', sizes.join());
  check('size: the stepper stops at the ends and says where it is', (await inTab("document.querySelector('[data-step=\"1\"]').disabled")) === true && (await inTab("document.querySelector('.step').textContent")) === 'Size 5 of 5');
  await click('[data-step="-1"]');
  check('size: smaller works from the top', (await style('body', 'fontSize')) === '22px');

  // width
  const widthOf = async () => parseFloat(await style('main', 'width'));
  const viewport = await inTab('innerWidth');
  const expect = (px) => Math.min(px, viewport * 0.88);
  await click('[data-group=width][data-value=narrow]');
  const narrow = await widthOf();
  await click('[data-group=width][data-value=wide]');
  const wide = await widthOf();
  await click('[data-group=width][data-value=medium]');
  const medium = await widthOf();
  check('width: narrow 560, medium 680, wide 860 (or 88% of a small window)', Math.abs(narrow - expect(560)) < 1 && Math.abs(medium - expect(680)) < 1 && Math.abs(wide - expect(860)) < 1, [narrow, medium, wide, viewport].join());

  // theme
  const bg = async () => style('body', 'backgroundColor');
  const appBg = await bg();
  await click('[data-group=theme][data-value=sepia]');
  check('theme: sepia', (await bg()) === 'rgb(244, 236, 216)' && (await style('body', 'color')) === 'rgb(59, 47, 30)', await bg());
  await click('[data-group=theme][data-value=dark]');
  check('theme: dark', (await bg()) === 'rgb(28, 28, 30)' && (await style('body', 'color')) === 'rgb(245, 245, 247)', await bg());
  await click('[data-group=theme][data-value=light]');
  check('theme: light', (await bg()) === 'rgb(255, 255, 255)' && (await style('body', 'color')) === 'rgb(29, 29, 31)', await bg());
  await click('[data-group=theme][data-value=app]');
  check('theme: follow app goes back to the app\'s own colours', (await bg()) === appBg, `${await bg()} vs ${appBg}`);

  // ---- saved
  await click('[data-group=font][data-value=mono]');
  await click('[data-group=width][data-value=wide]');
  await click('[data-group=theme][data-value=sepia]');
  const sv = await waitFor(async () => { const p = await saved(); return p.font === 'mono' && p.size === 3 && p.width === 'wide' && p.theme === 'sepia' ? p : null; });
  check('the choices are saved in the readerPrefs setting', Boolean(sv), JSON.stringify(await saved()));
  check('settings validation keeps only good values', (await app.evaluate(() => { try { global.__settings.backend.set('readerPrefs', { font: 'comic', theme: 'sepia', size: 99 }); } catch { /* ignore */ } return global.__settings.backend.prefs().readerPrefs; })).font === 'serif');
  await app.evaluate((_e, p) => global.__settings.backend.set('readerPrefs', p), sv); // (put the choices back after the bad value above)

  // ---- a reload
  await app.evaluate((_e, i) => global.__pageTools.tab(i).view.webContents.reload(), tabId);
  await waitFor(async () => (await inTab("document.body.dataset.ready === 'true' && document.documentElement.dataset.font")) === 'mono');
  check('after a reload the choices are still on', (await style('body', 'fontSize')) === '22px' && (await bg()) === 'rgb(244, 236, 216)' && Math.abs((await widthOf()) - expect(860)) < 1, `${await style('body', 'fontSize')} ${await bg()}`);
  check('...and the popover shows them as chosen', (await inTab("['font=mono','width=wide','theme=sepia'].every((s) => { const [g, v] = s.split('='); return document.querySelector('[data-group=' + g + '][data-value=' + v + ']').getAttribute('aria-pressed') === 'true'; })")) === true);

  // ---- the keyboard
  await inTab("document.getElementById('aa').focus(); 1");
  await press('Return');
  check('Enter on Aa opens the popover', await waitFor(async () => (await inTab("document.getElementById('reading-options').hidden")) === false), 'still closed');
  await inTab("document.querySelector('[data-group=font][data-value=serif]').focus(); 1");
  await press('Space');
  check('Space on a choice picks it', await waitFor(async () => (await inTab('document.documentElement.dataset.font')) === 'serif'), await inTab('document.documentElement.dataset.font'));
  await press('Escape');
  check('Esc closes the popover and gives focus back to Aa', await waitFor(async () => (await inTab("document.getElementById('reading-options').hidden")) === true && (await inTab("document.activeElement.id")) === 'aa'), await inTab('document.activeElement.id'));
  check('focus rings use :focus-visible only (no :focus rule)', (await inTab("[...document.styleSheets].every((s) => [...s.cssRules].every((r) => !(r.selectorText || '').match(/:focus(?!-)/)))")) === true);
  check('a reduced-motion rule is there for the transitions', (await inTab("[...document.styleSheets].some((s) => [...s.cssRules].some((r) => r.media && /prefers-reduced-motion: reduce/.test(r.media.mediaText)))")) === true);

  // ---- Listen, with a mocked speechSynthesis (no audio)
  const MOCK = `(() => {
    const voices = [
      { name: 'Mock Local One', lang: 'en-US', localService: true, default: true, voiceURI: 'one' },
      { name: 'Mock Local Two', lang: 'en-GB', localService: true, default: false, voiceURI: 'two' },
      { name: 'Mock Online', lang: 'en-US', localService: false, default: false, voiceURI: 'net' },
    ];
    const log = { spoken: [], cancels: 0, pauses: 0, resumes: 0, utterances: [] };
    const synth = { speaking: false, getVoices: () => window.__voices ?? voices, addEventListener() {}, cancel() { log.cancels++; }, pause() { log.pauses++; }, resume() { log.resumes++; },
      speak(u) { log.spoken.push(u.text); log.utterances.push(u); } };
    Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
    window.__speech = log;
    window.lumenReaderControls.refreshVoices();
    return true;
  })()`;
  await inTab('window.__voices = []; 1');
  await inTab(MOCK);
  check('no local voices: no Listen button', (await inTab("document.getElementById('listen').hidden")) === true);
  await inTab('window.__voices = undefined; window.lumenReaderControls.refreshVoices(); 1');
  check('with local voices: the Listen button shows', (await inTab("document.getElementById('listen').hidden")) === false);
  check('only local voices are offered', (await inTab("[...document.querySelectorAll('#reading-options select')[0].options].map((o) => o.value).join('|')")) === 'Mock Local One|Mock Local Two');

  await click('#listen');
  check('Listen starts with the title', (await inTab('window.__speech.spoken[0]')) === 'Reader Controls Fixture Article', await inTab('JSON.stringify(window.__speech.spoken)'));
  check('...and the title block is highlighted', (await inTab("document.querySelector('.speaking')?.id")) === 'title');
  check('the button now says Pause and Stop is shown', (await inTab("document.getElementById('listen').textContent")) === 'Pause' && (await inTab("document.getElementById('stop').hidden")) === false);
  check('the first voice is the default local one, speed 1', (await inTab('window.__speech.utterances[0].lumenVoice')) === 'Mock Local One' && (await inTab('window.__speech.utterances[0].rate')) === 1);
  await inTab('window.__speech.utterances[0].onend(); 1');
  check('when a paragraph ends the next is read and highlighted', (await inTab("window.__speech.spoken.length")) === 2 && (await inTab("document.querySelector('.speaking')?.textContent.startsWith('1. Lumen reader')")) === true, await inTab('JSON.stringify(window.__speech.spoken.map((s) => s.slice(0, 12)))'));
  check('exactly one paragraph is highlighted', (await inTab("document.querySelectorAll('.speaking').length")) === 1);
  await click('#listen');
  check('Pause pauses (and shows Resume)', (await inTab('window.__speech.pauses')) === 1 && (await inTab("document.getElementById('listen').textContent")) === 'Resume');
  await click('#listen');
  check('Resume resumes', (await inTab('window.__speech.resumes')) === 1 && (await inTab("document.getElementById('listen').textContent")) === 'Pause');
  // voice and speed, picked in the popover
  await click('#aa');
  await inTab("(() => { const [voice, speed] = document.querySelectorAll('#reading-options select'); voice.value = 'Mock Local Two'; voice.dispatchEvent(new Event('change')); speed.value = '1.5'; speed.dispatchEvent(new Event('change')); })(); 1");
  const last = await inTab('(() => { const u = window.__speech.utterances.at(-1); return [u.lumenVoice, u.rate, u.text.slice(0, 3)].join(); })()');
  check('a new voice and speed restart the paragraph with them', last === 'Mock Local Two,1.5,1. ', last);
  check('...and are saved', await waitFor(async () => { const p = await saved(); return p.voice === 'Mock Local Two' && p.rate === 1.5; }), JSON.stringify(await saved()));
  const before = await inTab('window.__speech.cancels');
  await inTab("document.getElementById('stop').click(); 1");
  check('Stop cancels the speech, clears the highlight and the button reads Listen', (await inTab('window.__speech.cancels')) > before && (await inTab("document.querySelectorAll('.speaking').length")) === 0 && (await inTab("document.getElementById('listen').textContent")) === 'Listen' && (await inTab("document.getElementById('stop').hidden")) === true);
  await click('#listen');
  const beforeLeave = await inTab('window.__speech.cancels');
  await inTab("dispatchEvent(new Event('pagehide')); 1");
  check('leaving the page cancels the speech', (await inTab('window.__speech.cancels')) > beforeLeave);
  check('nothing is sent over the network (the page has no way to: no connect rule, no media from the page)', (await inTab("document.querySelector('meta[http-equiv=Content-Security-Policy]').content")).includes("default-src 'none'") && !(await inTab("document.querySelector('meta[http-equiv=Content-Security-Policy]').content")).includes('connect-src'));

  // ---- Summarize: the sidebar's Run skill path
  await ui.evaluate(() => { window.__skillRuns = []; window.skillsApi.onRun((r) => window.__skillRuns.push(r)); });
  await click('#summarize');
  const run = await waitFor(() => ui.evaluate(() => window.__skillRuns[0] || null));
  check('Summarize sends the article to the sidebar as the Summarize skill', run && run.id === 'builtin:summarize' && run.selection.startsWith('Reader Controls Fixture Article') && run.selection.includes('Lumen reader fixture paragraph'), JSON.stringify(run).slice(0, 200));

  // ---- a web page forging the signal lines
  const prefsBefore = JSON.stringify(await saved());
  const runsBefore = await ui.evaluate(() => window.__skillRuns.length);
  const evilTab = await app.evaluate(async (_e, u) => { const t = global.__agent.browser.openTab(u); await new Promise((r) => t.webContents.once('did-finish-load', r)); return t.id; }, `${base}/evil`);
  await waitFor(() => app.evaluate((_e, i) => global.__pageTools.tab(i).readerable, evilTab));
  await app.evaluate(() => global.__pageTools.toggleReader());
  await waitFor(() => app.evaluate((_e, i) => global.__pageTools.tab(i).view.webContents.executeJavaScript("document.body.dataset.ready === 'true'"), evilTab));
  await sleep(2500); // (the old page's pagehide handler logs after Reader mode has loaded; a forged line would land in this time)
  check('a web page logging the signal lines as its tab switches to Reader changes no choice', JSON.stringify(await saved()) === prefsBefore && !JSON.stringify(await saved()).includes('FORGED'), JSON.stringify(await saved()));
  check('...and starts no Summarize run', (await ui.evaluate(() => window.__skillRuns.length)) === runsBefore, await ui.evaluate((n) => JSON.stringify(window.__skillRuns.slice(n)), runsBefore));
  await app.evaluate((_e, i) => global.__pageTools.tab(i).view.webContents.executeJavaScript("console.debug('lumen-reader:prefs {\"voice\":\"FORGED-in-reader\"}'); console.debug('lumen-reader:summarize'); 1"), evilTab);
  await sleep(800);
  check('a line from the reader page without its secret is refused too', !JSON.stringify(await saved()).includes('FORGED') && (await ui.evaluate(() => window.__skillRuns.length)) === runsBefore);

  // ---- a restart
  await app.evaluate(() => global.__settingsFlush());
  await app.close();
  app = await launch();
  ui = await app.firstWindow();
  ui.on('pageerror', (e) => errors.push(e.message));
  await ui.waitForSelector('.tab');
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setSize(1400, 900); });
  await openReader();
  const after = await saved();
  check('after a restart the choices are still saved', after.font === 'serif' && after.size === 3 && after.width === 'wide' && after.theme === 'sepia' && after.voice === 'Mock Local Two' && after.rate === 1.5, JSON.stringify(after));
  check('...and Reader mode opens with them', (await style('body', 'fontSize')) === '22px' && (await bg()) === 'rgb(244, 236, 216)' && Math.abs((await widthOf()) - expect(860)) < 1, `${await style('body', 'fontSize')} ${await bg()}`);

  check('no errors in the browser UI', errors.length === 0, errors.join(' | '));
  await app.close();
  server.close();
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
