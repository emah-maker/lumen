// A page that loads, reloads or moves on by itself never takes the keyboard from the browser's own UI (the address bar
// being typed in); going there from the address bar gives the page the keyboard at once.
// Runs off-screen: it counts the real 'focus' events of the active tab's page.
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 300)}`}`); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const end = () => res.end(`<title>${req.url.slice(1)}</title><input id="i" autofocus>`);
    if (req.url === '/slow') return setTimeout(end, 2500);
    end();
  }).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-barfocus-'));
  const app = await electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, LUMEN_TEST_BACKGROUND: '1' } });
  const ui = await app.firstWindow();
  await ui.waitForSelector('.tab');
  await sleep(1500);
  const watch = () => app.evaluate(() => {
    const wc = global.__agent.browser.activeTab().webContents;
    global.__pageFocus = 0;
    wc.on('focus', () => { global.__pageFocus++; });
  });
  const pageFocus = () => app.evaluate(() => global.__pageFocus);
  const typeInBar = async (text) => { await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('index.html')).webContents.focus()); await ui.click('#address'); await ui.keyboard.type(text); };
  const value = () => ui.evaluate(() => document.getElementById('address').value);

  // A new tab whose page is still loading.
  await app.evaluate((_e, url) => { global.__agent.browser.openTab(url); }, `${base}/slow`);
  await sleep(500);
  await typeInBar('hello');
  await watch();
  await sleep(4000);
  check('a new tab finishes loading: the page does not take the keyboard', await pageFocus() === 0, await pageFocus());
  check('and the typed text is still there', await value() === 'hello', await value());

  // The same tab moving on by itself, long after its first load.
  await app.evaluate((_e, url) => { global.__agent.browser.activeTab().webContents.executeJavaScript(`setTimeout(() => { location.href = ${JSON.stringify(url)} }, 100)`); }, `${base}/later`);
  await sleep(2000);
  check('a later navigation by the page does not take it either', await pageFocus() === 0, await pageFocus());

  // Enter in the address bar is the user going to the page.
  await ui.click('#address');
  await ui.keyboard.press('Control+a');
  await ui.keyboard.type(`${base}/entered`);
  await watch();
  await ui.keyboard.press('Enter');
  await sleep(1500);
  check('Enter in the address bar gives the page the keyboard', await pageFocus() > 0, await pageFocus());

  await app.close();
  server.close();
  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
