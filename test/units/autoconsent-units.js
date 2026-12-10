// Cookie pop-up refusal (features/autoconsent.js, features/autoconsent-preload.js, the cookieConsent setting): when it runs (the setting, web
// pages only, never a site on the ad blocker's allowed list, never a provider page), what the page-world script contains, that the real package
// loads and gives rules, and that the setting is wired everywhere a setting must be. The page-level flow needs a real consent page and a
// window: it is not covered here.
const fs = require('fs');
const path = require('path');
const { createAutoconsent, shouldRun, wrap, CONFIG } = require('../../src/features/autoconsent');
const { isProviderUrl } = require('../../src/features/adblock');
const { DEFAULTS } = require('../../src/settings/settings-backend');
const FO = require('../../src/features/feature-offers');
const { AREAS, keysOf } = require('../../src/settings/reset-scope');

let failed = 0;
let total = 0;
const check = (name, ok, detail) => { total++; if (!ok) { failed++; console.log(`FAIL ${name}${detail ? ` -- ${detail}` : ''}`); } };
const root = path.join(__dirname, '..', '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

// ---------- when it runs ----------
const on = { cookieConsent: true, adblockAllow: [] };
check('on by default: a setting that is missing means on', shouldRun({}, 'https://www.example.com/'), '');
check('runs on https and http pages', shouldRun(on, 'https://news.example.com/a') && shouldRun(on, 'http://example.com/'), '');
check('off: the setting is false', !shouldRun({ cookieConsent: false }, 'https://www.example.com/'), '');
check('only web pages: not about:, lumen:, file:, data: or a non-string', ['about:blank', 'lumen://settings', 'file:///C:/a.html', 'data:text/html,hi', null, undefined, 5].every((u) => !shouldRun(on, u)), '');
check('a site on the allowed-ads list is left alone, with or without www', !shouldRun({ cookieConsent: true, adblockAllow: ['example.com'] }, 'https://www.example.com/x') && !shouldRun({ cookieConsent: true, adblockAllow: ['example.com'] }, 'https://example.com/'), '');
check('another site on the list does not matter, and a subdomain is its own host (as for the blocker)', shouldRun({ cookieConsent: true, adblockAllow: ['example.com'] }, 'https://other.org/') && shouldRun({ cookieConsent: true, adblockAllow: ['example.com'] }, 'https://shop.example.com/'), '');
check('the ad blocker being off does not turn it off (only the per-site list and its own setting do)', shouldRun({ cookieConsent: true, adblock: false }, 'https://www.example.com/'), '');
check('a broken allow list is ignored, not thrown on', shouldRun({ cookieConsent: true, adblockAllow: 'example.com' }, 'https://www.example.com/'), '');
check('a provider or sign-in page is skipped through the caller\'s test', !shouldRun(on, 'https://accounts.google.com/signin', (u) => isProviderUrl(u, true)) && shouldRun(on, 'https://www.example.com/', (u) => isProviderUrl(u, true)), '');

// ---------- the config: opt out only ----------
check('config: opts out, never in, and no guessing mode', CONFIG.autoAction === 'optOut' && CONFIG.enableHeuristicDetection === false, JSON.stringify(CONFIG));
check('config: runs in the page world and does not prehide (it starts after the page is parsed)', CONFIG.isMainWorld === true && CONFIG.enablePrehide === false, '');
check('config: logs nothing into the page console', Object.values(CONFIG.logs).every((v) => v === false), '');

// ---------- the script a page gets (with a stand-in package) ----------
const rulesSeen = [];
const fake = {
  filterCompactRules: (rules, ctx) => { rulesSeen.push(ctx); return ctx.mainFrame ? { v: 1, s: ['a'], r: [[1]] } : { v: 1, s: [], r: ctx.url.includes('cmp.example') ? [[2]] : [] }; },
  rules: { v: 1, s: [], r: [] },
  lib: '/*LIB*/window.autoconsentReceiveMessage=function(){};',
};
let loads = 0;
let prefs = { cookieConsent: true, adblockAllow: [] };
const ac = createAutoconsent({ readSettings: () => prefs, load: () => { loads++; return fake; } });
check('nothing is loaded until a page asks', loads === 0, '');
const main = ac.scriptFor('https://www.example.com/a', true);
check('a page gets the library, the config and its rules', typeof main === 'string' && main.includes('/*LIB*/') && main.includes('"autoAction":"optOut"') && main.includes('compact:{"v":1'), String(main).slice(0, 120));
check('the rules are chosen for the page\'s address and frame kind', rulesSeen.length === 1 && rulesSeen[0].url === 'https://www.example.com/a' && rulesSeen[0].mainFrame === true, JSON.stringify(rulesSeen));
check('the same host asks the package once more only for its rules: cached', ac.scriptFor('https://www.example.com/b', true) === main && rulesSeen.length === 1 && loads === 1, '');
check('a frame no rule applies to (an ad or widget frame) gets nothing', ac.scriptFor('https://ads.example.net/frame', false) === null, '');
check('a frame with a rule gets a script', typeof ac.scriptFor('https://cmp.example.org/consent', false) === 'string', '');
prefs = { cookieConsent: false, adblockAllow: [] };
check('setting off: no script, and nothing is read', ac.scriptFor('https://www.example.com/a', true) === null, '');
prefs = { cookieConsent: true, adblockAllow: ['example.com'] };
check('an allowed site: no script even for a host already cached', ac.scriptFor('https://www.example.com/a', true) === null, '');
prefs = { cookieConsent: true, adblockAllow: [] };
check('a package that fails to load gives no script and no throw', createAutoconsent({ readSettings: () => prefs, load: () => { throw new Error('missing'); } }).scriptFor('https://x.example.com/', true) === null, '');

// The wrapper: answers the library's init message with the rules, and takes its globals off window.
{
  const sent = [];
  const win = {};
  const code = wrap('window.autoconsentReceiveMessage = function (m) { sent.push(m); }; window.autoconsentHeuristics = {}; window.autoconsentSendMessage({ type: "init", url: "https://a.example/" }); window.autoconsentSendMessage({ type: "popupFound" });', { autoAction: 'optOut' }, { v: 1, s: [], r: [] });
  new Function('window', 'sent', code)(win, sent);
  // (the answer arrives on a microtask)
  Promise.resolve().then(() => Promise.resolve()).then(() => {
    check('wrapper: initResp carries the config and rules; other messages are dropped', sent.length === 1 && sent[0].type === 'initResp' && sent[0].config.autoAction === 'optOut' && sent[0].rules.compact.v === 1 && Array.isArray(sent[0].rules.autoconsent), JSON.stringify(sent));
    check('wrapper: nothing is left on window', !('autoconsentSendMessage' in win) && !('autoconsentReceiveMessage' in win) && !('autoconsentHeuristics' in win), Object.keys(win).join(','));
    finish();
  });
}

// ---------- the real package ----------
{
  const real = createAutoconsent({ readSettings: () => ({ cookieConsent: true, adblockAllow: [] }) });
  const script = real.scriptFor('https://www.example.com/', true);
  check('the installed package loads and gives a script with its bundle and generic rules', typeof script === 'string' && script.length > 300000 && script.includes('autoconsentReceiveMessage'), script && script.length);
  const sub = real.scriptFor('https://www.example.com/', false);
  check('a frame no rule knows is skipped with the real rules too', sub === null, sub && sub.length);
  let parseError = '';
  try { new Function(script); } catch (e) { parseError = e.message; }
  check('the script parses', parseError === '', parseError);
}

// ---------- the setting is wired everywhere a setting must be ----------
check('default: on', DEFAULTS.cookieConsent === true, '');
const offer = FO.OFFERS.find((o) => o.key === 'cookieConsent');
check('"New in Lumen" offers it as a switch in the ad-blocking section', offer && offer.kind === 'toggle' && offer.section === 'privacy-adblock' && offer.since === '0.5.136', JSON.stringify(offer));
const en = JSON.parse(read('src/locales/en.json'));
check('strings: the card, the settings row and its description', ['offers.cookieConsent', 'offers.cookieConsent.desc', 'settings.row.cookieConsent', 'settings.row.cookieConsentDesc'].every((k) => typeof en[k] === 'string' && en[k].length > 5), '');
check('Settings has the row, outside the rows uBlock mode hides', /toggle\('cookieConsent'/.test(read('src/renderer/settings.js')) && /\.\.\.lumenRows,\s*\n\s*\/\/ \[cookie pop-ups\][^\n]*\n\s*withKeywords\(toggle\('cookieConsent'/.test(read('src/renderer/settings.js').replace(/\r\n/g, '\n')), '');
check('the settings bundle has it too', read('src/renderer/settings.bundle.js').includes("toggle('cookieConsent'"), '');
check('the reset button for Privacy and security covers it', keysOf(AREAS.find((a) => a.id === 'privacy')).includes('cookieConsent'), '');
check('docs/settings.md has its row', /\| Refuse cookie pop-ups \| `cookieConsent` \| on \|/.test(read('docs/settings.md')), '');
const adblock = read('src/features/adblock.js');
check('the preload is registered for the main session and for the extra ones', /const CONSENT_PRELOAD = path\.join\(__dirname, 'autoconsent-preload\.js'\)/.test(adblock) && (adblock.match(/registerPreloadScript\(\{ type: 'frame', filePath: CONSENT_PRELOAD \}\)/g) || []).length === 2, '');
// Wired before any page loads, not at the end of setup() (after the filter engine): pages of a first run, and tabs restored behind a
// chat page, load before the engine and were missed (test/e2e/cookie-consent.js's first page).
const mainSrc = read('src/main.js');
check('main wires it before the first window, independent of the filter engine', mainSrc.indexOf('adblock.startConsent();') > 0 && mainSrc.indexOf('adblock.startConsent();') < mainSrc.indexOf('  createWindow(); // (first: the ad blocker') && /function attachSession\(ses\) \{[\s\S]{0,200}registerPreloadScript\(\{ type: 'frame', filePath: CONSENT_PRELOAD \}\)[\s\S]{0,80}if \(blocker\) enableIn\(ses\)/.test(adblock), '');
check('the library is loaded lazily from the handler, never at the top of the blocker', !/^const .*require\('\.\/autoconsent'\)/m.test(adblock) && /require\('\.\/autoconsent'\)/.test(adblock), '');
check('the channel is allowed from web pages only', /\['lumen-autoconsent:script', \['web'\]\]/.test(read('src/browser/ipc-gate.js')), '');
const pkg = JSON.parse(read('package.json'));
check('the package is a dependency, with its license listed in the third-party notices', /^\^?\d/.test(pkg.dependencies['@duckduckgo/autoconsent'] || '') && /@duckduckgo\/autoconsent[^\n]*MPL-2\.0/.test(read('THIRD_PARTY_NOTICES.md')), '');
check('privacy docs: PRIVACY.md and the README say what it does', /Refuse cookie pop-ups/.test(read('PRIVACY.md')) && /Refuse cookie pop-ups/.test(read('README.md')), '');
check('the library\'s files are not copied into src/ (it stays an MPL-2.0 dependency)', !fs.existsSync(path.join(root, 'src', 'vendor', 'autoconsent')) && !/autoconsent\.playwright/.test(read('src/features/autoconsent-preload.js')), '');

function finish() {
  console.log(failed ? `${failed}/${total} FAILED` : `${total}/${total} passed`);
  process.exit(failed ? 1 : 0);
}
