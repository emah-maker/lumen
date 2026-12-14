require('../helpers/_tmp-cleanup');
// get_network says why a request ended without an answer (ai/page-debug.js endCause). Chromium reports a fetch the page aborted, one a reload
// cut off and one the ad blocker swapped for a stand-in all as net::ERR_ABORTED: a web app's startup call (Muse, 2026-12-14) aborted four
// times, and the AI could only say "the log doesn't show what canceled the requests". Plain Node: fake webContents and session.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const D = require('../../src/ai/page-debug');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${detail}`}`); };
const src = (rel) => fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8').replace(/\r\n/g, '\n');

let clockNow = Date.UTC(2026, 11, 14, 0, 11, 0);
const now = () => clockNow;
const fakeSession = () => {
  const ses = { listeners: {} };
  const hook = (name) => (...args) => { ses.listeners[name] = typeof args[0] === 'function' ? args[0] : args[1] || null; };
  ses.webRequest = { onSendHeaders: hook('send'), onCompleted: hook('done'), onErrorOccurred: hook('error') };
  return ses;
};
const fakeWc = (ses, url) => {
  const wc = new EventEmitter();
  wc.id = 7;
  wc.session = ses;
  wc.url = url;
  wc.getURL = () => wc.url;
  wc.isDestroyed = () => false;
  const dbg = new EventEmitter();
  dbg.isAttached = () => false;
  wc.debugger = dbg;
  return wc;
};

// ---- the words, pure
{
  const C = D.endCause;
  check('a request the blocker swapped for a stand-in names the blocker and the filter, not "aborted"',
    C({ error: 'net::ERR_ABORTED', type: 'xhr', blocked: { how: 'stand-in', rule: '||tracker.test^' } }) === "blocked by Lumen's ad blocker (filter ||tracker.test^); the page got an empty stand-in instead");
  check('a cancel by the blocker names it too', C({ error: 'net::ERR_BLOCKED_BY_CLIENT', blocked: { how: 'cancel', rule: '/ads/*' } }) === "blocked by Lumen's ad blocker (filter /ads/*)");
  check('a tracking ping names the setting', /tracking ping \(Settings > Privacy and security > Block tracking pings\)/.test(C({ error: 'net::ERR_BLOCKED_BY_CLIENT', blocked: { how: 'ping', rule: '' } })));
  check('blocked with no record of Lumen\'s: Lumen or an extension', C({ error: 'net::ERR_BLOCKED_BY_CLIENT' }) === 'blocked by Lumen or an extension');
  const navs = [{ at: 5000, url: 'https://muse.test/app', reload: true, ai: false }];
  check('a request in flight when the page reloaded was cut off by the reload', C({ error: 'net::ERR_ABORTED', type: 'xhr', startAt: 1000, endAt: 5010, navs }) === 'cut off when the page reloaded');
  check('...and a streamed one that ends as ERR_FAILED too', C({ error: 'net::ERR_FAILED', type: 'xhr', startAt: 1000, endAt: 5010, navs }) === 'cut off when the page reloaded');
  check('...the AI\'s own reload or navigate is said', /the AI's own navigate\/reload/.test(C({ error: 'net::ERR_ABORTED', type: 'xhr', startAt: 1000, endAt: 5010, navs: [{ ...navs[0], ai: true }] })));
  check('a navigation elsewhere is named', /navigated to other\.test\/x/.test(C({ error: 'net::ERR_ABORTED', type: 'xhr', startAt: 1000, endAt: 5010, navs: [{ at: 5000, url: 'https://other.test/x', reload: false }] })));
  check('a page load replaced by a newer navigation says so', C({ error: 'net::ERR_ABORTED', type: 'document', startAt: 1000, endAt: 5010, navs: [{ at: 5000, url: 'https://other.test/x', reload: false }] }) === 'a newer navigation replaced it');
  check('a request that started after the navigation is not blamed on it', /canceled by the page itself/.test(C({ error: 'net::ERR_ABORTED', type: 'xhr', startAt: 6000, endAt: 7000, navs })));
  check('nor one that ended long after it', /canceled by the page itself/.test(C({ error: 'net::ERR_ABORTED', type: 'xhr', startAt: 1000, endAt: 5000 + 10000, navs })));
  check('an abort with nothing else to explain it is the page\'s own, and Lumen says it did not block it',
    C({ error: 'net::ERR_ABORTED', type: 'xhr', startAt: 1000, endAt: 2500 }) === 'canceled by the page itself (its own script stopped it: an abort or time-out of its own, a closed stream, or a removed frame); Lumen did not block it');
  check('a network failure gets nothing added (its error says it)', C({ error: 'net::ERR_CONNECTION_REFUSED', type: 'xhr' }) === '' && C({ error: 'net::ERR_TIMED_OUT', type: 'xhr' }) === '');
  check('ERR_FAILED with no navigation (an abort mid-answer, a CORS refusal) is not pinned on the page, and Lumen is cleared', C({ error: 'net::ERR_FAILED', type: 'xhr', startAt: 1, endAt: 2 }) === "failed or canceled mid-answer (the page's own abort, a CORS refusal or a dropped connection: get_console may say); Lumen did not block it");
  check('an answered request gets nothing', C({ error: '' }) === '');
}

// ---- through the capture: a session's listeners, the tab's navigations and the blocker's record
{
  const ses = fakeSession();
  const dbg = new D.PageDebug({ now });
  const wc = fakeWc(ses, 'https://muse.test/app');
  dbg.watch(wc);
  const blocked = new Map([[30, { how: 'stand-in', rule: '/_vercel/speed-insights/script.js' }]]);
  D.setBlockReasons((id) => blocked.get(id) || null);
  const req = (id, over = {}) => ({ id, method: 'POST', url: 'https://muse.test/api/startup?i=1', resourceType: 'xhr', webContentsId: wc.id, ...over });
  const text = () => dbg.network(wc, {}, { pageUrl: wc.url });

  // The page aborts its own startup call.
  ses.listeners.send(req(10));
  clockNow += 1500;
  ses.listeners.error({ ...req(10), error: 'net::ERR_ABORTED' });
  check('the page\'s own abort shows as canceled by the page itself', /POST ERR net::ERR_ABORTED muse\.test\/api\/startup 1500ms xhr \[canceled by the page itself/.test(text()), text());

  // A stand-in: Chromium ends the original as ERR_ABORTED.
  ses.listeners.send(req(30, { method: 'GET', url: 'https://muse.test/_vercel/speed-insights/script.js', resourceType: 'script' }));
  clockNow += 20;
  ses.listeners.error({ ...req(30, { method: 'GET', url: 'https://muse.test/_vercel/speed-insights/script.js', resourceType: 'script' }), error: 'net::ERR_ABORTED' });
  check('a stand-in shows as the blocker\'s, with its filter', /script\.js 20ms script \[blocked by Lumen's ad blocker \(filter \/_vercel\/speed-insights\/script\.js\); the page got an empty stand-in instead\]/.test(text()), text());

  // The AI reloads the page with the startup call in flight (navigate to the same address reloads it).
  ses.listeners.send(req(40));
  clockNow += 3000;
  { // (agent.js wraps the AI's navigate/reload in withAiNavigation, which counts aiNav up while it runs)
    const cap = dbg.captureOf(wc);
    cap.aiNav++;
    wc.emit('did-start-navigation', { url: 'https://muse.test/app', isMainFrame: true, isSameDocument: false });
    cap.aiNav--;
  }
  clockNow += 10;
  ses.listeners.error({ ...req(40), error: 'net::ERR_ABORTED' });
  check('a call cut off by the AI\'s reload says so', /startup 3010ms xhr \[cut off when the page reloaded \(the AI's own navigate\/reload\)\]/.test(text()), text());

  // A navigation inside the page (pushState) is not a reload.
  wc.emit('did-start-navigation', { url: 'https://muse.test/app#approvals', isMainFrame: true, isSameDocument: true });
  check('an in-page navigation is not kept as one', dbg.captureOf(wc).navs.length === 1);
  D.setBlockReasons(null);
}

// ---- the blocker keeps the record, and main.js hands it over
{
  const ab = src('src/features/adblock.js');
  check('the blocker remembers why it blocked each request, for the newest few hundred', /const remember = \(details, how, filter\)/.test(ab) && /reasons\.size > 500/.test(ab));
  check('...stand-ins, cancels and pings are all remembered', /remember\(details, 'stand-in', filter\)/.test(ab) && /remember\(details, name \? 'stand-in' : 'cancel', filter\)/.test(ab) && /remember\(details, 'ping'\)/.test(ab));
  check('...and reasonFor is exported', /^\s+reasonFor, \/\//m.test(ab));
  check('main.js gives page-debug the blocker\'s record', /setBlockReasons\(\(requestId\) => adblock\.reasonFor\(requestId\)\)/.test(src('src/main.js')));
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
