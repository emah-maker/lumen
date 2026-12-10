// Link hints (features/link-hints.js), pure node: the labels, the typing, the page scripts' shape and the wiring.
const fs = require('fs');
const path = require('path');
const H = require('../../src/features/link-hints');
const P = require('../../src/features/link-hints-page');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 300)}`}`); };
const read = (p) => fs.readFileSync(path.join(__dirname, '..', '..', p), 'utf8').replace(/\r\n/g, '\n');

// ---- labels
const prefixFree = (labels) => labels.every((a, i) => labels.every((b, j) => i === j || !b.startsWith(a)));
for (const n of [1, 2, 8, 9, 10, 40, 81, 82, 200, 500]) {
  const l = H.assignLabels(n);
  check(`${n} labels: that many, unique, none the start of another, home-row letters only`, l.length === n && new Set(l).size === n && prefixFree(l) && l.every((x) => /^[asdfghjkl]+$/.test(x)), l.slice(0, 12).join(','));
}
check('no elements: no labels', H.assignLabels(0).length === 0);
check('up to 9 elements get one letter each', H.assignLabels(9).every((l) => l.length === 1));
check('one element still gets a label', H.assignLabels(1)[0].length >= 1);
check('the length grows with the count (up to 81 two letters, then three)', Math.max(...H.assignLabels(81).map((l) => l.length)) === 2 && Math.max(...H.assignLabels(82).map((l) => l.length)) === 3);
check('most labels are as short as they can be (30 elements: no label of 3 letters)', Math.max(...H.assignLabels(30).map((l) => l.length)) === 2);

// ---- filtering and typing
const labels = H.assignLabels(30);
check('matching() keeps the labels that start with the typed text', H.matching(labels, 'a').every((i) => labels[i].startsWith('a')) && H.matching(labels, 'a').length > 1);
check('matching() with nothing typed is all of them', H.matching(labels, '').length === 30);
let t = H.createTyping(labels);
const long = labels.find((l) => l.length === 2);
let r = t.type(long[0]);
check('the first letter of a two-letter label is not done', r.done === null && !r.ignored, JSON.stringify(r));
r = t.type(long[1]);
check('the last letter is done, with the label\'s index', r.done === labels.indexOf(long), JSON.stringify(r));
t = H.createTyping(labels);
check('a letter on no label is ignored', t.type('z').ignored === true && t.typed === '');
check('a capital counts as the letter (Shift is read from the key event)', H.createTyping(labels).type(long[0].toUpperCase()).ignored === false);
t = H.createTyping(labels);
t.type(long[0]);
check('Backspace removes one letter', t.back() === '' && t.typed === '');
check('Backspace with nothing typed says so', t.back() === null);
const one = H.createTyping(H.assignLabels(5));
check('a one-letter label is done at once', one.type('a').done === 0);

// ---- the page scripts
for (const [name, code] of [['collect', P.collect()], ['render', P.render(['a', 'sd'], { bg: 'rgb(1 2 3)', fg: 'rgb(255 255 255)' })], ['mark', P.mark('s')], ['clear', P.clear()], ['activate', P.activate(3)]]) {
  let ok = true; let err = '';
  try { new Function(`return ${code}`); } catch (e) { ok = false; err = e.message; }
  check(`the ${name} script is valid JavaScript`, ok, err);
}
const render = P.render(['a'], { bg: 'rgb(1 2 3)', fg: 'rgb(255 255 255)' });
check('labels sit in a closed shadow root, take no clicks, at the top of the stack', /mode: 'closed'/.test(render) && /pointer-events:none/.test(render) && /2147483647/.test(render));
check('label text is 12px or more', /font:700 13px/.test(render));
check('colours come from the caller, no palette in the script', !/#[0-9a-f]{3,6}\b/i.test(render.replace(/rgb\(255 255 255\)|rgb\(1 2 3\)/g, '')), render.match(/#[0-9a-f]{3,6}\b/i)?.[0]);
check('collect reuses the AI\'s clickable list', P.collect().includes('a[href]') && P.collect().includes('[role=button]'));
check('collect skips Lumen\'s own marked elements and tiny or covered ones', /data-lumen-ui/.test(P.collect()) && /elementFromPoint/.test(P.collect()));

// ---- where a label goes
const R = (l, t, w, h) => ({ l, t, w, h });
const sz = { w: 20, h: 18 };
let at = P.placeLabel(R(100, 50, 80, 20), R(100, 50, 80, 20), sz, 800, 600, [], []);
check('first choice: just left of the first line, 2px off it, centred on it', at.mode === 'left' && at.x === 100 - 2 - 20 && at.y === 50 + 10 - 9, JSON.stringify(at));
at = P.placeLabel(R(100, 50, 300, 60), R(100, 50, 300, 20), sz, 800, 600, [], []);
check('a wrapped link: centred on its first line, not the whole box', at.mode === 'left' && at.y === 50 + 10 - 9, JSON.stringify(at));
at = P.placeLabel(R(10, 50, 80, 20), R(10, 50, 80, 20), sz, 800, 600, [], []);
check('no room on the left (window edge): above the top-left corner, bottom 2px into the element', at.mode === 'above' && at.x === 10 && at.y === 50 + 2 - 18, JSON.stringify(at));
at = P.placeLabel(R(100, 50, 80, 20), R(100, 50, 80, 20), sz, 800, 600, [R(60, 45, 36, 30)], []);
check('another element on the left: above', at.mode === 'above', JSON.stringify(at));
at = P.placeLabel(R(100, 50, 80, 20), R(100, 50, 80, 20), sz, 800, 600, [R(60, 45, 36, 30), R(95, 20, 100, 30)], []);
check('left and above both taken: over the top-left corner', at.mode === 'inside' && at.x === 100 && at.y === 50, JSON.stringify(at));
at = P.placeLabel(R(100, 50, 80, 20), R(100, 50, 80, 20), sz, 800, 600, [], [{ x: 78, y: 51, w: 20, h: 18 }]);
check('a label already there: the next one moves on', at.mode !== 'left', JSON.stringify(at));
at = P.placeLabel(R(5, 0, 80, 20), R(5, 0, 80, 20), sz, 800, 600, [], []);
check('at the top left of the window: inside it, never off screen', at.x >= 0 && at.y >= 0 && at.x + 20 <= 800 && at.y + 18 <= 600, JSON.stringify(at));
at = P.placeLabel(R(790, 590, 80, 20), R(790, 590, 80, 20), sz, 800, 600, [], []);
check('at the bottom right: kept inside the window', at.x + 20 <= 800 && at.y + 18 <= 600, JSON.stringify(at));
check('the page script carries the placement function', P.render(['a'], { bg: 'x', fg: 'y' }).includes('function placeLabel'));

// ---- the controller, with a fake page
function fakeWc() {
  const sent = []; const handlers = new Map();
  return {
    id: 7, sent, isDestroyed: () => false, getZoomFactor: () => 1.25,
    executeJavaScriptInIsolatedWorld: async (_w, [{ code }]) => (code.includes('window.__lumenHints = { items') ? [{ x: 10, y: 20, w: 50, h: 20, kind: 'link', href: 'https://example.com/a' }, { x: 10, y: 60, w: 50, h: 20, kind: 'button', href: '' }] : /activate/.test(code) || code.includes('f.kind') ? { x: 40, y: 30 } : true),
    sendInputEvent: (e) => sent.push(e),
    on: (e, fn) => handlers.set(e, fn), removeListener: (e) => handlers.delete(e), handlers,
  };
}
(async () => {
  const opened = [];
  const hints = H.create({ eligible: () => true, colors: () => ({ bg: 'x', fg: 'y' }), openBackground: (_wc, url) => opened.push(url) });
  const wc = fakeWc();
  check('start shows hints', (await hints.start(wc)) === true && hints.active(wc));
  const key = (k, extra = {}) => hints.key(wc, { type: 'keyDown', key: k, ...extra });
  check('a stray letter is taken and ends nothing', key('z') === true && hints.active(wc));
  check('Escape cancels and is taken', key('Escape') === true && !hints.active(wc));
  await hints.start(wc);
  check('Space (scrolling) cancels and goes on to the page', key(' ') === false && !hints.active(wc));
  await hints.start(wc);
  check('Ctrl+T cancels and goes on to the browser', key('t', { control: true }) === false && !hints.active(wc));
  await hints.start(wc);
  const [first] = ['a', 's'];
  check('a full label is taken', key(first) === true);
  await new Promise((r) => setTimeout(r, 30));
  check('the label clicks the element (zoom applied to the point)', wc.sent.some((e) => e.type === 'mouseDown' && e.x === 50 && e.y === 38), JSON.stringify(wc.sent));
  check('the hints are over after a click', !hints.active(wc));
  wc.sent.length = 0;
  await hints.start(wc);
  key('a', { shift: true });
  await new Promise((r) => setTimeout(r, 30));
  check('Shift on the last letter of a link opens it in a background tab, no click', opened[0] === 'https://example.com/a' && !wc.sent.length, JSON.stringify([opened, wc.sent]));
  await hints.start(wc);
  check('starting again while showing puts them away', (await hints.start(wc)) === false && !hints.active(wc));
  const off = H.create({ eligible: () => false, colors: () => ({}), openBackground() {} });
  check('a page that is not eligible gets no hints', (await off.start(fakeWc())) === false);

  // ---- the wiring
  const main = read('src/main.js');
  check('main loads the module lazily', /const linkHints = lazy\(\(\) => require\('\.\/features\/link-hints'\)/.test(main) && !/^const \w+ = require\('\.\/features\/link-hints/m.test(main));
  check('main gives the keys to the hints while they show', /linkHints\[LOADED\] && linkHints\.active\(wc\) && linkHints\.key\(wc, input\)/.test(main));
  check('a click or the wheel cancels', /linkHints\.cancel\(wc\)/.test(main) && /mouse\.type === 'mouseWheel'/.test(main));
  check('the chord is Ctrl/Cmd+Shift+.', /input\.code === 'Period'/.test(main) && /startLinkHints\(wc\)/.test(main));
  check('F only starts them with the setting on', /linkHintsKey === true/.test(main) && /ipcMain\.on\('page-first-keys:f'/.test(main));
  const pre = read('src/preload/page-first-keys-preload.js');
  check('the preload reports F only outside a field and when the page left it alone', /e\.key === 'f'/.test(pre) && /inField\(e\)/.test(pre) && /!e\.defaultPrevented/.test(pre));
  const be = read('src/settings/settings-backend.js');
  check('the setting is off by default', /linkHintsKey: false/.test(be));
  const SH = require('../../src/features/shortcuts-help');
  check('the shortcut sheet lists link hints', SH.SECTIONS.some((s) => s.entries.some(([l]) => l === 'shortcuts.linkHints')));
  check('the command bar lists and runs link hints', /'link-hints'/.test(read('src/renderer/command-bar.js')) && /'link-hints'/.test(read('src/features/command-bar.js')) && /linkHints:/.test(main));
  const en = JSON.parse(read('src/locales/en.json'));
  check('the strings exist', ['commandBar.act.linkHints', 'shortcuts.linkHints', 'settings.row.linkHintsKey', 'settings.row.linkHintsKeyDesc', 'offers.linkHintsKey', 'offers.linkHintsKey.desc'].every((k) => en[k]));

  if (failures) { console.log(`${failures} failed`); process.exit(1); }
  console.log('all passed');
})();
