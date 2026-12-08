// Built-in ad blocker: blocks ads on real pages, and pages don't see it (bait elements, failed ad
// requests, missing ad libraries, late scriptlets, globals), and sees through a first-party name that is a CNAME for a listed tracker
// (features/cname-uncloak.js; the lookups are answered by LUMEN_TEST_CNAME, so no real DNS is involved), in a normal and a private window.
require('../helpers/_app-reaper'); // first, before playwright: this run's Lumen is stopped when the run ends, however it ends
const { _electron: electron } = require('playwright-core');
const path = require('path');

(async () => {
  const app = await electron.launch({ args: [path.join(__dirname, '..', '..'), '--host-resolver-rules=MAP probe.lumen-test.org 127.0.0.1, MAP metrics.lumen-test.org 127.0.0.1, MAP static.lumen-test.org 127.0.0.1, MAP plain.lumen-test.org 127.0.0.1'],
    env: {
      ...process.env, CLAUDE_BROWSER_TEST: '1',
      // metrics. is a CNAME for a listed tracker, static. for another name of the page's own site, plain. has no CNAME.
      LUMEN_TEST_CNAME: JSON.stringify({ 'metrics.lumen-test.org': 'collect.cloaked-tracker.test', 'static.lumen-test.org': 'cdn.lumen-test.org' }),
    } });
  const ui = await app.firstWindow();
  await ui.waitForSelector('.tab');
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
  const go = (url) => app.evaluate((_e, u) => global.__agent.execute('navigate', { url: u }), url);
  const js = (code) => app.evaluate((_e, c) => global.__agent.browser.activeTab().webContents.executeJavaScript(c), code);
  const blocked = () => app.evaluate(() => global.__adblock.blocked(global.__agent.browser.activeTab().webContents.id));

  const start = Date.now();
  while (!(await app.evaluate(() => global.__adblock.ready())) && Date.now() - start < 60000) await ui.waitForTimeout(500);
  check('filter lists load', await app.evaluate(() => global.__adblock.ready()), 'not ready after 60s');

  await go('https://www.cnn.com/');
  await ui.waitForTimeout(4000);
  const cnn = await blocked();
  check('blocks ad/tracker requests on a news site', cnn > 5, `blocked=${cnn}`);
  console.log(`      cnn.com: ${cnn} requests blocked`);

  // Typical anti-adblock probes: a bait element and a bait ad script.
  await go('https://example.com/');
  // Cosmetic rules go in as user-origin CSS, so no page-visible stylesheet may mention the bait classes.
  // (Counting sheets doesn't work: example.com's own script adds a <style> of its own.)
  const probe = await js(`new Promise((resolve) => {
    const cosmetic = () => [...document.styleSheets].some((sh) => { try { return [...sh.cssRules].some((r) => /adsbox|ad-banner|textads|banner-ads/.test(r.cssText)); } catch { return false; } });
    const bait = document.createElement('div');
    bait.className = 'adsbox ad-banner textads banner-ads';
    bait.style.cssText = 'width:1px;height:1px;position:absolute;left:-999px';
    document.body.appendChild(bait);
    const s = document.createElement('script');
    s.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js';
    s.onload = () => setTimeout(() => resolve({ scriptLoaded: true, baitHidden: bait.offsetHeight === 0, sheets: [...document.styleSheets].length, cosmetic: cosmetic() }), 500);
    s.onerror = () => resolve({ scriptLoaded: false, baitHidden: bait.offsetHeight === 0, sheets: [...document.styleSheets].length, cosmetic: cosmetic() });
    document.head.appendChild(s);
  })`);
  console.log('      probe:', JSON.stringify(probe));
  check('bait element stays visible (bait-based detection sees no blocker)', !probe.baitHidden, JSON.stringify(probe));
  check('no ad-hiding stylesheet visible to the page', !probe.cosmetic, JSON.stringify(probe));
  check('ad script request was actually blocked', (await blocked()) > 0, 'nothing blocked');

  // Network probes: blocked requests get stand-ins, so "did it load?" checks see them load.
  const net = await js(`(async () => {
    const load = (tag, src) => new Promise((res) => { const e = document.createElement(tag); e.src = src; e.onload = () => res('load'); e.onerror = () => res('error'); (tag === 'script' ? document.head : document.body).appendChild(e); setTimeout(() => res('timeout'), 5000); });
    const out = {};
    out.adsbygoogle = typeof window.adsbygoogle?.push; // loaded above
    out.gpt = await load('script', 'https://securepubads.g.doubleclick.net/tag/js/gpt.js');
    out.gptCmd = await new Promise((res) => { window.googletag.cmd.push(() => res('ran')); setTimeout(() => res('never'), 1500); });
    out.img = await load('img', 'https://ad.doubleclick.net/ddm/ad/pixel.gif');
    out.fetch = await fetch('https://pagead2.googlesyndication.com/pagead/show_ads.js', { mode: 'no-cors' }).then(() => 'ok', () => 'reject');
    out.cors = await fetch('https://googleads.g.doubleclick.net/pagead/id', { credentials: 'include' }).then((r) => 'ok', () => 'reject');
    out.xhr = await new Promise((res) => { const x = new XMLHttpRequest(); x.open('GET', 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'); x.onload = () => res('load'); x.onerror = () => res('error'); x.send(); });
    out.globals = Object.keys(window).filter((k) => /ghostery|adblock|cliqz/i.test(k));
    return out;
  })()`);
  console.log('      stand-ins:', JSON.stringify(net));
  check('bait ad script loads (a stand-in) and defines adsbygoogle.push', probe.scriptLoaded && net.adsbygoogle === 'function', JSON.stringify({ probe, net }));
  check('gpt.js loads and googletag.cmd callbacks run', net.gpt === 'load' && net.gptCmd === 'ran', JSON.stringify(net));
  check('blocked image, fetch, CORS fetch and XHR succeed quietly', net.img === 'load' && net.fetch === 'ok' && net.cors === 'ok' && net.xhr === 'load', JSON.stringify(net));
  check('no blocker globals on window', !net.globals.length, JSON.stringify(net.globals));

  // Scriptlets run before the page's first script (anti-adblock code runs early).
  const http = require('http');
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    // A strict policy that allows the ad host but not the stand-in scheme: the stand-in must still load.
    if (req.url === '/csp') res.setHeader('Content-Security-Policy', "script-src 'self' 'unsafe-inline' https://pagead2.googlesyndication.com; img-src 'self' https://ad.doubleclick.net");
    res.end('<!doctype html><head><script>window.__early = String(window.lumenProbe); try { window.__toString = typeof String(setTimeout); } catch (e) { window.__toString = String(e); }</script></head><body>hi</body>');
  }).listen(0);
  // Two scriptlets sharing a helper (proxyApplyFn), as YouTube's rules do: run at one global scope,
  // the second wrapped toString around the first and every call overflowed the stack.
  await app.evaluate(() => global.__adblockEngine.updateFromDiff({ added: ['lumen-test.org##+js(set-constant, lumenProbe, 42)', 'lumen-test.org##+js(json-prune, lumenAdA)', 'lumen-test.org##+js(json-prune, lumenAdB)'] }));
  await go(`http://probe.lumen-test.org:${server.address().port}/`);
  await ui.waitForTimeout(500);
  check('scriptlets run before the pageâ€™s own first script', (await js('window.__early')) === '42', await js('window.__early'));
  check('scriptlets sharing helpers leave toString working', (await js('window.__toString')) === 'string', await js('window.__toString'));
  check('scriptlet helpers stay off window', !(await js(`['safeSelf', 'proxyApplyFn', 'scriptletGlobals'].filter((k) => k in window).length`)), 'helpers on window');
  await go(`http://probe.lumen-test.org:${server.address().port}/csp`);
  const csp = await js(`Promise.all([['script', 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'], ['img', 'https://ad.doubleclick.net/ddm/ad/pixel.gif']].map(([tag, src]) => new Promise((res) => { const e = document.createElement(tag); e.src = src; e.onload = () => res('load'); e.onerror = () => res('error'); document.body.appendChild(e); setTimeout(() => res('timeout'), 5000); })))`);
  check('stand-ins load on a page with a strict Content-Security-Policy', csp.every((r) => r === 'load'), JSON.stringify(csp));

  // ---- CNAME uncloaking: a first-party subdomain that is a CNAME for a listed tracker is blocked, one that is not is left alone
  const hits = [];
  const cnameServer = http.createServer((req, res) => {
    hits.push(String(req.headers.host).split(':')[0] + req.url.split('?')[0]);
    if (req.url.startsWith('/page')) { res.setHeader('Content-Type', 'text/html'); return res.end('<!doctype html><body>cname probe</body>'); }
    res.setHeader('Content-Type', 'image/gif');
    res.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
  }).listen(0);
  const port = cnameServer.address().port;
  await app.evaluate(() => global.__adblockEngine.updateFromDiff({ added: ['||cloaked-tracker.test^'] }));
  const loadImages = (run, hosts, tag) => run(`Promise.all(${JSON.stringify(hosts)}.map((h) => new Promise((res) => { const i = new Image(); i.onload = () => res('load'); i.onerror = () => res('error'); i.src = 'http://' + h + ':${port}/${tag}.gif'; document.body.appendChild(i); setTimeout(() => res('timeout'), 5000); })))`);
  const HOSTS = ['metrics.lumen-test.org', 'static.lumen-test.org', 'plain.lumen-test.org'];
  const reached = (host, tag) => hits.includes(`${host}/${tag}.gif`);

  // a normal tab
  await go(`http://probe.lumen-test.org:${port}/page`);
  const normalId = await app.evaluate(() => global.__agent.browser.activeTab().webContents.id);
  const before = await blocked();
  const normal = await loadImages(js, HOSTS, 'n');
  check('cname: the first request to a first-party name that is a CNAME for a listed tracker is blocked', (await blocked()) === before + 1 && !reached('metrics.lumen-test.org', 'n'), `blocked ${before} -> ${await blocked()}, hits ${hits.join()}`);
  check('cname: the blocked request still gets a stand-in (the image loads)', normal[0] === 'load', JSON.stringify(normal));
  check('cname: a name that is a CNAME for the page’s own site, and one with no CNAME, are left alone', reached('static.lumen-test.org', 'n') && reached('plain.lumen-test.org', 'n') && normal[1] === 'load' && normal[2] === 'load', `hits ${hits.join()}`);
  const again = await loadImages(js, HOSTS, 'n2');
  check('cname: the answer is cached: the second request is blocked as well', (await blocked()) === before + 2 && !reached('metrics.lumen-test.org', 'n2') && reached('plain.lumen-test.org', 'n2') && again[0] === 'load', `blocked=${await blocked()}`);

  // the setting turns it off (the blocker reads it on every request)
  await app.evaluate(() => global.__patchSettings({ adblockCname: false }));
  await loadImages(js, ['metrics.lumen-test.org'], 'off');
  check('cname: with the setting off the request goes through', reached('metrics.lumen-test.org', 'off') && (await blocked()) === before + 2, `hits ${hits.join()}`);
  await app.evaluate(() => global.__patchSettings({ adblockCname: true }));

  // a private window
  await app.evaluate(() => { global.__private.open(); });
  let pwin = null;
  for (let i = 0; i < 100 && !pwin?.tabs?.length; i++) { await ui.waitForTimeout(100); pwin = await app.evaluate(() => global.__private.list()[0] || null); }
  const privateId = pwin?.tabs?.[0]?.contentsId;
  const inPrivate = (code) => app.evaluate(({ webContents }, [id, c]) => webContents.fromId(id).executeJavaScript(c, true), [privateId, code]);
  await app.evaluate(({ webContents }, [id, u]) => { webContents.fromId(id).loadURL(u).catch(() => {}); }, [privateId, `http://probe.lumen-test.org:${port}/page-private`]);
  for (let i = 0; i < 100 && !hits.includes('probe.lumen-test.org/page-private'); i++) await ui.waitForTimeout(100);
  await ui.waitForTimeout(500);
  const privateBefore = await app.evaluate((_e, id) => global.__adblock.blocked(id), privateId);
  const priv = await loadImages(inPrivate, HOSTS, 'p');
  const privateAfter = await app.evaluate((_e, id) => global.__adblock.blocked(id), privateId);
  check('cname: blocked in a private window too', privateAfter === privateBefore + 1 && !reached('metrics.lumen-test.org', 'p') && priv[0] === 'load', `blocked ${privateBefore} -> ${privateAfter}, hits ${hits.join()}`);
  check('cname: ...and the other names load there', reached('static.lumen-test.org', 'p') && reached('plain.lumen-test.org', 'p'), `hits ${hits.join()}`);
  void normalId;
  cnameServer.close();
  server.close();


  console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
  await app.close();
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
