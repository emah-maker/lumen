// Cookie pop-ups (features/autoconsent.js, autoconsent-preload.js): on a real page in a hidden Lumen, a consent pop-up of a known
// kind (a Klaro notice, served from a local server) is answered with "Decline", never "Accept", and the page is left with no
// autoconsent globals. With the setting off, or the site on the ad blocker's allowed list, the pop-up is left alone.
require('../helpers/_app-reaper'); // first, before playwright: this run's Lumen is stopped when the run ends, however it ends
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const path = require('path'); const fs = require('fs'); const os = require('os'); const http = require('http');

// A Klaro notice (lib/cmps/klaro.ts in autoconsent: found by `.klaro > .cookie-notice`, refused by `.klaro .cn-decline`). The buttons
// record the answer on <html data-consent> and close the notice, as Klaro's own do.
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Consent fixture</title></head><body>
<h1>An article</h1><p>${'Some text to read. '.repeat(40)}</p>
<div class="klaro"><div class="cookie-notice" style="position:fixed;left:0;right:0;bottom:0;padding:20px;background:#eee">
We use cookies for analytics and ads.
<button class="cm-btn cm-btn-success" onclick="document.documentElement.dataset.consent='accepted';this.closest('.klaro').remove()">Accept</button>
<button class="cn-decline" onclick="document.documentElement.dataset.consent='declined';this.closest('.klaro').remove()">Decline</button>
</div></div></body></html>`;

(async () => {
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(PAGE); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-cookieconsent-'));
  const app = await electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, LUMEN_TEST_BACKGROUND: '1', ANTHROPIC_API_KEY: 'sk-ant-test' } });
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
  try {
    const ui = await app.firstWindow();
    await ui.waitForSelector('.tab', { timeout: 60000 });
    const set = (key, value) => app.evaluate((_e, [k, v]) => global.__settings.backend.set(k, v), [key, value]);
    const go = (url) => app.evaluate((_e, u) => global.__agent.execute('navigate', { url: u }), url);
    const js = (code) => app.evaluate((_e, c) => global.__agent.browser.activeTab().webContents.executeJavaScript(c), code);
    const state = () => js(`({ consent: document.documentElement.dataset.consent || '', notice: !!document.querySelector('.klaro .cookie-notice'),
      globals: Object.keys(window).filter((k) => /autoconsent/i.test(k)) })`);
    // Waits up to `ms` for the page to record an answer; returns the last state either way.
    const answered = async (ms) => {
      const t0 = Date.now();
      let s = await state();
      while (!s.consent && Date.now() - t0 < ms) { await ui.waitForTimeout(250); s = await state(); }
      return { ...s, ms: Date.now() - t0 };
    };

    check('the setting ships on', (await app.evaluate(async () => (await global.__settings.backend.prefs()).cookieConsent)) === true);

    await go(`${base}/on.html`);
    const on = await answered(15000);
    console.log(`      on: ${JSON.stringify(on)}`);
    check('a Klaro cookie notice is answered with Decline', on.consent === 'declined' && !on.notice, JSON.stringify(on));
    check('it never answers Accept', on.consent !== 'accepted', JSON.stringify(on));
    check('the page is left with no autoconsent globals', on.globals.length === 0, JSON.stringify(on.globals));

    await set('cookieConsent', false);
    await go(`${base}/off.html`);
    const off = await answered(6000);
    check('with the setting off, the notice is left alone', !off.consent && off.notice, JSON.stringify(off));

    await set('cookieConsent', true);
    await set('adblockAllow', ['127.0.0.1']);
    await go(`${base}/allowed.html`);
    const allowed = await answered(6000);
    check('a site on the ad blocker\'s allowed list is left alone', !allowed.consent && allowed.notice, JSON.stringify(allowed));

    await set('adblockAllow', []);
    await go(`${base}/again.html`);
    const again = await answered(15000);
    check('taking the site off the allowed list answers its notice again', again.consent === 'declined', JSON.stringify(again));
  } catch (e) { failures++; console.log(`FAIL  crashed: ${e.stack}`); }
  await app.close().catch(() => {});
  server.close();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
