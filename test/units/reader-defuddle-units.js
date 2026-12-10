// [article extraction] ai/page-reading.js pickArticle: Defuddle (vendor/defuddle) first, Mozilla Readability as the fallback
// when Defuddle throws or finds too little text. Used by Reader mode (features/page-tools.js) and read_urls. Plain Node:
// the two libraries are stand-ins here (no DOM), and the generated page scripts are only checked to parse.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const reading = require('../../src/ai/page-reading');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };

const long = `<p>${'A real paragraph of article text. '.repeat(20)}</p>`; // ~700 chars of text
const doc = { cloneNode() { return { cloned: true }; } };

const Defuddle = (result, calls = []) => class { constructor(d, o) { calls.push({ d, o }); } parse() { if (result instanceof Error) throw result; return result; } };
const Readability = (result, calls = []) => class { constructor(d) { calls.push(d); } parse() { if (result instanceof Error) throw result; return result; } };

// 1. Defuddle succeeds: its article is used, Readability is never run, and Defuddle is told not to fetch anything.
{
  const dcalls = [];
  const rcalls = [];
  const a = reading.pickArticle(doc, {
    Defuddle: Defuddle({ content: long, title: 'D title', author: 'Ann', site: 'Example', language: 'en' }, dcalls),
    Readability: Readability({ content: long, title: 'R title' }, rcalls),
  }, { url: 'https://x.test/a' });
  check('defuddle: its article is used', a && a.engine === 'defuddle' && a.title === 'D title' && a.content === long, JSON.stringify(a));
  check('defuddle: author, site and language map to byline, siteName and lang', a && a.byline === 'Ann' && a.siteName === 'Example' && a.lang === 'en', JSON.stringify(a));
  check('defuddle: Readability is not run when Defuddle found enough', rcalls.length === 0);
  check('defuddle: called on the live document with the url and useAsync: false (no third-party fetches)', dcalls.length === 1 && dcalls[0].d === doc && dcalls[0].o.url === 'https://x.test/a' && dcalls[0].o.useAsync === false, JSON.stringify(dcalls[0]?.o));
}

// 2. Defuddle throws: Readability's article is used (on a copy of the document, tidied by prep).
{
  const rcalls = [];
  let prepped = null;
  const a = reading.pickArticle(doc, {
    Defuddle: Defuddle(new Error('boom')),
    Readability: Readability({ content: long, title: 'R title', byline: 'Bob', siteName: 'Site', dir: 'rtl', lang: 'ar' }, rcalls),
  }, { prep: (copy) => { prepped = copy; } });
  check('fallback: Defuddle throws -> Readability article', a && a.engine === 'readability' && a.title === 'R title' && a.byline === 'Bob' && a.dir === 'rtl' && a.lang === 'ar', JSON.stringify(a));
  check('fallback: Readability gets a clone, tidied by prep', rcalls.length === 1 && rcalls[0].cloned === true && prepped === rcalls[0], JSON.stringify(rcalls));
}

// 3. Defuddle returns too little text: Readability wins when it found more, Defuddle's stays when it found more.
{
  const few = '<p>Short.</p>';
  const a = reading.pickArticle(doc, { Defuddle: Defuddle({ content: few, title: 'D' }), Readability: Readability({ content: long, title: 'R' }) }, {});
  check('fallback: too little text from Defuddle -> Readability when it found more', a && a.engine === 'readability', JSON.stringify(a));
  const b = reading.pickArticle(doc, { Defuddle: Defuddle({ content: `<p>${'x'.repeat(150)}</p>`, title: 'D' }), Readability: Readability({ content: few, title: 'R' }) }, {});
  check('fallback: a short Defuddle article still beats a shorter Readability one', b && b.engine === 'defuddle', JSON.stringify(b));
  const c = reading.pickArticle(doc, { Defuddle: Defuddle({ content: '<div><script>var x = "' + 'y'.repeat(500) + '"</script></div>' }), Readability: Readability(null) }, {});
  check('fallback: script text does not count as article text', c === null, JSON.stringify(c));
}

// 4. Neither finds anything, or a library is missing / fails: null, never a throw.
{
  check('none: both empty -> null', reading.pickArticle(doc, { Defuddle: Defuddle(null), Readability: Readability(null) }, {}) === null);
  check('none: both throw -> null', reading.pickArticle(doc, { Defuddle: Defuddle(new Error('a')), Readability: Readability(new Error('b')) }, {}) === null);
  const a = reading.pickArticle(doc, { Readability: Readability({ content: long, title: 'R' }) }, {});
  check('missing Defuddle: Readability alone still works', a && a.engine === 'readability');
  check('missing both: null', reading.pickArticle(doc, {}, {}) === null);
}

// 5. The vendored Defuddle bundle loads and exposes its constructor the way the page scripts use it (self.Defuddle).
{
  const ctx = { };
  ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(reading.defuddleSource(), ctx);
  check('vendor: the bundle defines self.Defuddle', typeof ctx.Defuddle === 'function', typeof ctx.Defuddle);
  check('vendor: licence and notice ship with it', /MIT License/.test(fs.readFileSync(path.join(__dirname, '../../src/vendor/defuddle/LICENSE'), 'utf8')) && /Defuddle \d/.test(fs.readFileSync(path.join(__dirname, '../../src/vendor/defuddle/README.txt'), 'utf8')));
}

// 6. The generated read_urls script still parses, and carries both libraries and the picker.
{
  const src = reading.backgroundReadScript();
  let parses = true;
  try { new vm.Script(src); } catch (err) { parses = false; check('read_urls script parses', false, err.message); }
  if (parses) check('read_urls script parses', true);
  check('read_urls script uses pickArticle with Defuddle and Readability', /function pickArticle/.test(src) && /pickArticle\(document, \{ Defuddle: self\.Defuddle, Readability \}/.test(src) && /function Readability/.test(src));
  check('read_urls script is still gated on isProbablyReaderable', src.indexOf('isProbablyReaderable(document)) return null') > 0);
}

process.exit(failures ? 1 : 0);
