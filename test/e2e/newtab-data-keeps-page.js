// A tab that leaves the new-tab page keeps the page it went to (main.js newTabDataScript). Open new-tab pages take new data by their
// hash (refreshNewTabs: a new background, accent, layout or card; the spare new-tab page's fill in openTab). They were picked by
// getURL(), which is the last page that committed, so a tab already on its way to another page still counted and the script ran on
// the page that replaced it: one of Lumen's own file:// pages (the error page, the certificate warning) had its address replaced by
// the new-tab page's and the tab showed the new-tab page again (test/e2e/security-ui.js failed on it about one run in two). Now the
// script checks in the page that it is the new-tab page. Real Lumen, hidden, throwaway profile, local pages only.
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 10000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await Promise.resolve(fn()).catch(() => null); if (v) return v; await sleep(100); } return v; };

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
  const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(`<!doctype html><title>Page ${req.url}</title><h1>${req.url}</h1>`); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'newtabdata-'));
  const app = await electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile } });
  try {
    const ui = await app.firstWindow();
    await ui.waitForSelector('.tab');
    const short = (u) => String(u || '').replace(/^file:.*\/renderer\//, '').replace(/#.*/, '').replace(/\?.*/, '').replace(base, '');
    const front = () => app.evaluate(() => { const w = global.__windows.list()[0]; return w.tabs.find((t) => t.id === w.activeId) || null; });
    // A new tab in front, showing the new-tab page.
    const newTab = async () => {
      await app.evaluate(({ ipcMain }) => ipcMain.emit('tab:new', {}));
      return waitFor(async () => { const t = await front(); return t && short(t.url) === 'newtab.html' && t; });
    };
    // Sends the tab's page to `u` and refreshes the new-tab pages at once, while getURL() still says new-tab page (the script then waits
    // for the load and ran on the page that came: on v0.5.125 the error page became the new-tab page 3 times in 3). Then every address the
    // tab shows for 2 s.
    const leaveWithRefresh = async (tab, u) => {
      await app.evaluate(({ webContents }, a) => {
        const wc = webContents.fromId(a.contentsId);
        wc.loadURL(a.u).catch(() => {});
        global.__refreshNewTabs();
      }, { contentsId: tab.contentsId, u });
      const seen = [];
      const end = Date.now() + 2000;
      while (Date.now() < end) { const t = (await app.evaluate((_e, id) => global.__windows.list()[0].tabs.find((x) => x.id === id), tab.id)); const s = short(t?.url); if (seen[seen.length - 1] !== s) seen.push(s); await sleep(50); }
      return seen;
    };

    // ---- 1. a new tab sent to an address that fails, the new-tab pages refreshed while its error page loads: the error page stays
    let tab = await newTab();
    check('(set up) a new tab shows the new-tab page', Boolean(tab), JSON.stringify(await front()));
    let seen = await leaveWithRefresh(tab, 'http://127.0.0.1:9/nothing-here');
    check('a tab whose error page is loading keeps it when the new-tab pages refresh (not renamed to the new-tab page)', seen[seen.length - 1] === 'error.html' && !seen.slice(seen.indexOf('error.html')).includes('newtab.html'), seen.join(' > '));

    // ---- 2. the same with a web page
    tab = await newTab();
    seen = await leaveWithRefresh(tab, `${base}/page`);
    check('a tab whose web page is loading keeps it when the new-tab pages refresh', seen[seen.length - 1] === '/page' && !seen.slice(seen.indexOf('/page')).includes('newtab.html'), seen.join(' > '));

    // ---- 3. a new-tab page still takes new data
    tab = await newTab();
    await app.evaluate(({ webContents }, id) => webContents.fromId(id).executeJavaScript("history.replaceState(null, '', location.href.split('#')[0] + '#stale'); true"), tab.contentsId);
    await app.evaluate(() => global.__refreshNewTabs());
    const hash = await waitFor(() => app.evaluate(({ webContents }, id) => webContents.fromId(id).executeJavaScript('location.hash').then((h) => (h && h !== '#stale' ? h : null)), tab.contentsId), 4000);
    check('an open new-tab page still takes new data by its hash', Boolean(hash) && hash.length > 20, String(hash).slice(0, 80));
  } catch (err) {
    failures++;
    console.log(`FAIL  threw: ${err.stack || err}`);
  } finally {
    await app.close().catch(() => {});
    server.close();
  }
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall newtab-data-keeps-page checks passed');
  process.exit(failures ? 1 : 0);
})();
