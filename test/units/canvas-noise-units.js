// [hide activity] Fingerprint protection's canvas noise (preload/activity-preload.js install), plain Node: the page script runs in a
// vm with a stand-in canvas API. A mostly empty canvas (a line of text) must come back changed on every site, never as it was: with
// 12 picks that skipped transparent pixels it came back unchanged on about 1 site in 15 (seen in the 0.5.136 release check).
const vm = require('vm');
const { install } = require('../../src/preload/activity-preload');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${detail}`}`); };

const W = 220; const H = 40;
// The picture a page drew: `opaque` pixels drawn (spread over the canvas), the rest transparent.
const picture = (opaque) => {
  const data = new Uint8ClampedArray(W * H * 4);
  const step = Math.floor((W * H) / Math.max(1, opaque));
  for (let p = 0, k = 0; k < opaque; p += step, k++) data.set([200, 100, 50, 255], p * 4);
  return data;
};

// getImageData of a canvas showing `data`, read through the page script installed for `seed` on `host`.
function read(seed, host, data) {
  const sandbox = {};
  const ctx = vm.createContext(sandbox);
  vm.runInContext(`
    window = globalThis;
    location = { hostname: ${JSON.stringify(host)}, origin: 'https://' + ${JSON.stringify(host)}, protocol: 'https:', pathname: '/', ancestorOrigins: [] };
    globalThis.CanvasRenderingContext2D = class CanvasRenderingContext2D { getImageData() { return { data: new Uint8ClampedArray(this.src), width: ${W}, height: ${H} }; } putImageData() {} drawImage() {} }
    globalThis.HTMLCanvasElement = class HTMLCanvasElement { getContext() { return new CanvasRenderingContext2D(); } toDataURL() { return ''; } toBlob() {} }
    globalThis.Document = class Document { createElement() { return new HTMLCanvasElement(); } }
    navigator = {};
  `, ctx);
  vm.runInContext(`(${install})(${JSON.stringify({ tab: false, size: false, fp: true, gpc: false, seed })})`, ctx);
  sandbox.__src = data;
  return vm.runInContext('(() => { const c = new CanvasRenderingContext2D(); c.src = __src; return c.getImageData(0, 0, 220, 40).data; })()', ctx);
}
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

const text = picture(400); // about 5% of the canvas drawn, like a line of text
const unchanged = [];
for (let s = 0; s < 300; s++) if (same(read(`seed-${s}`, 'site-a.test', text), text)) unchanged.push(s);
check('a mostly empty canvas is changed on every one of 300 sites/starts', unchanged.length === 0, `unchanged for ${unchanged.length}: ${unchanged.slice(0, 10).join(',')}`);

const one = picture(1);
const lone = read('seed-1', 'site-a.test', one);
check('a canvas with a single drawn pixel is changed too', !same(lone, one), 'unchanged');
const changedAt = [...lone.keys()].filter((i) => lone[i] !== one[i]);
check('…and only that pixel\'s color channels moved', changedAt.length >= 1 && changedAt.every((i) => one[i - (i % 4) + 3] === 255 && i % 4 !== 3), JSON.stringify(changedAt));

const blank = new Uint8ClampedArray(W * H * 4);
check('a blank canvas stays blank', same(read('seed-1', 'site-a.test', blank), blank), 'changed');

const a1 = read('seed-7', 'site-a.test', text); const a2 = read('seed-7', 'site-a.test', text); const b = read('seed-7', 'site-b.test', text);
check('the same on one site, another on another site', same(a1, a2) && !same(a1, b), 'not per site');
const diff = [...a1.keys()].filter((i) => a1[i] !== text[i]);
check('by a hair: at most 12 lowest bits flipped', diff.length >= 1 && diff.length <= 12 && diff.every((i) => Math.abs(a1[i] - text[i]) === 1), JSON.stringify(diff.map((i) => [a1[i], text[i]])));

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
