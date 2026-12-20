// [cookie pop-ups] Refuses cookie-consent pop-ups for the person (setting cookieConsent), with DuckDuckGo's autoconsent library
// (@duckduckgo/autoconsent, MPL-2.0, used as a dependency and not modified). Its rules know how to find the consent banner of the
// common consent platforms and click "Reject all" / "Only necessary"; unlike the ad blocker's cosmetic lists, which only hide a
// banner, this also clears a consent wall that blocks the page until it is answered.
//
// How it runs: features/autoconsent-preload.js (in every web frame, like adblock-preload.js) asks the main process for a script once the
// page is parsed and idle; scriptFor() answers with the library's own browser bundle plus the rules for that page's address and a
// config (opt out, nothing else). The script runs in the page's world, where the rules' eval steps need to run, and leaves nothing on
// window. No network: the rules ship with the app (node_modules/@duckduckgo/autoconsent/rules/compact-rules.json).
// Heavy: nothing here is required at startup; features/adblock.js loads this file when the first web frame asks.
const fs = require('fs');
const path = require('path');

const hostOf = (url) => {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
};

// Whether this page gets its pop-up answered: the setting is on (default), it is a web page, and the site is not on the ad blocker's
// "Sites allowed to show ads" list (adblockAllow: a site the person switched Lumen's blocking off for is left exactly as it is).
// `skipUrl` is the caller's test for pages never to touch (sign-in providers, captcha challenges).
function shouldRun(prefs, url, skipUrl) {
  if (!prefs || prefs.cookieConsent === false) return false;
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false;
  const host = hostOf(url);
  if (!host) return false;
  const allow = Array.isArray(prefs.adblockAllow) ? prefs.adblockAllow : [];
  if (allow.includes(host)) return false;
  return !(skipUrl && skipUrl(url));
}

// The config the library runs with. Opt out only: it never accepts, and never uses its guessing (heuristic) mode, which clicks
// buttons on pages no rule knows. Prehiding is off because the script starts after the page is parsed, not at document start.
const CONFIG = Object.freeze({
  enabled: true,
  autoAction: 'optOut',
  disabledCmps: [],
  enablePrehide: false,
  enableCosmeticRules: true,
  enableGeneratedRules: true,
  isMainWorld: true,
  enableHeuristicDetection: false,
  enablePopupMutationObserver: false,
  logs: { lifecycle: false, rulesteps: false, detectionsteps: false, evals: false, errors: false, messages: false, waits: false },
});

// The page-world script: the library's bundle reads its sender from window.autoconsentSendMessage and publishes
// window.autoconsentReceiveMessage; both are taken back off window at once, and the library's first message (init) is answered with
// the rules and config instead of a background script's.
function wrap(lib, config, rules) {
  return `(function(){var w=window,recv;w.autoconsentSendMessage=function(m){if(m&&m.type==='init')Promise.resolve().then(function(){recv({type:'initResp',config:${JSON.stringify(config)},rules:{autoconsent:[],compact:${JSON.stringify(rules)}}});});};\n${lib}\n;recv=w.autoconsentReceiveMessage;try{delete w.autoconsentSendMessage;delete w.autoconsentReceiveMessage;delete w.autoconsentHeuristics;}catch(e){}})();`;
}

// `load()` gives { filterCompactRules, rules, lib } and is only called when a page first needs it (tests pass their own).
function loadPackage() {
  const entry = require.resolve('@duckduckgo/autoconsent');
  return {
    filterCompactRules: require('@duckduckgo/autoconsent').filterCompactRules,
    rules: JSON.parse(fs.readFileSync(require.resolve('@duckduckgo/autoconsent/rules/compact-rules.json'), 'utf8')),
    lib: fs.readFileSync(path.join(path.dirname(entry), 'autoconsent.playwright.js'), 'utf8'),
  };
}

function createAutoconsent({ readSettings, skipUrl, load = loadPackage }) {
  let pkg = null;
  const cache = new Map(); // `${main}|${host}` -> script (the rules depend on the host, not the path)
  // A script for this frame, or null (setting off, an allowed site, a page nothing applies to: most ad and widget frames).
  function scriptFor(url, mainFrame) {
    if (!shouldRun(readSettings(), url, skipUrl)) return null;
    const key = `${mainFrame ? 1 : 0}|${new URL(url).hostname}`;
    if (cache.has(key)) return cache.get(key);
    let script = null;
    try {
      pkg = pkg || load();
      const rules = pkg.filterCompactRules(pkg.rules, { url, mainFrame: Boolean(mainFrame) });
      script = mainFrame || (rules.r && rules.r.length) ? wrap(pkg.lib, CONFIG, rules) : null;
    } catch {
      script = null; // a broken install: pages load as they would without the setting
    }
    if (cache.size >= 40) cache.clear();
    cache.set(key, script);
    return script;
  }
  return { scriptFor };
}

module.exports = { createAutoconsent, shouldRun, wrap, CONFIG, hostOf };
