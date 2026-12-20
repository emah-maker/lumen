// Bangs and search keywords in the address bar (src/browser/bangs.js, search.js, omnibox.js): "!yt cats", "cats !yt", a bare "!yt",
// unknown bangs and punctuation left to the normal search, the user's keywords, their checks, and the ranking of the offers.
// Pure logic, no Electron.
const assert = require('assert');
const bangs = require('../../src/browser/bangs');
const { resolveInput } = require('../../src/browser/search');
const { classify } = require('../../src/browser/omnibox');

const google = (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}`;
const go = (text, custom) => resolveInput(text, 'google', custom);

// ---- the table: https, one %s, a real URL
for (const [id, [label, url]] of Object.entries(bangs.BUILTIN)) {
  assert.ok(/^[a-z0-9_-]{1,16}$/.test(id), `${id} is a plain name`);
  assert.ok(label, `${id} has a site name`);
  assert.ok(url.startsWith('https://') && url.split('%s').length === 2, `${id} is https with one %s`);
  assert.strictEqual(new URL(url.replace('%s', 'x')).protocol, 'https:');
}
assert.ok(Object.keys(bangs.BUILTIN).length >= 25 && Object.keys(bangs.BUILTIN).length <= 40, 'a small table, not DuckDuckGo\'s list');

// ---- at the start, at the end, bare
assert.strictEqual(go('!yt cats'), 'https://www.youtube.com/results?search_query=cats');
assert.strictEqual(go('cats !yt'), 'https://www.youtube.com/results?search_query=cats');
assert.strictEqual(go('  !W   lumen browser  '), 'https://en.wikipedia.org/w/index.php?search=lumen%20browser', 'case and spaces do not matter');
assert.strictEqual(go('!yt'), 'https://www.youtube.com/', 'a bare bang opens the site');
assert.strictEqual(go('!gh'), 'https://github.com/');
assert.strictEqual(go('!yt cats !w'), 'https://www.youtube.com/results?search_query=cats%20!w', 'the first bang wins; the rest is the query');
assert.strictEqual(go('!w !yt'), 'https://en.wikipedia.org/w/index.php?search=!yt');

// ---- encoding
assert.strictEqual(go('!so c++ a&b=c #1 100%'), 'https://stackoverflow.com/search?q=c%2B%2B%20a%26b%3Dc%20%231%20100%25');
assert.strictEqual(go('!w $& $1 $`'), 'https://en.wikipedia.org/w/index.php?search=%24%26%20%241%20%24%60', 'replacement patterns are not special');
assert.strictEqual(go('!w café'), 'https://en.wikipedia.org/w/index.php?search=caf%C3%A9');
assert.strictEqual(go('!w https://evil.example/?x'), 'https://en.wikipedia.org/w/index.php?search=https%3A%2F%2Fevil.example%2F%3Fx', 'a URL in the query stays a query');

// ---- not bangs: searched as typed
for (const text of ['!foo', '!foo bar', 'bar !foo', 'hello!', '!!!', '!', '! yt cats', 'wow! yt', 'hi !', 'what is 5!', '!yt!', 'a!yt', '!thisnameiswaytoolong cats']) {
  assert.strictEqual(go(text), google(text), `${text} is a normal search`);
  assert.strictEqual(classify(text, 'google').kind, 'search');
}
assert.strictEqual(go('yt cats'), google('yt cats'), 'a built-in needs its "!"');
assert.strictEqual(go('github.com'), 'https://github.com', 'addresses are untouched');
assert.strictEqual(go('https://example.com/!w'), 'https://example.com/!w');
assert.strictEqual(go('javascript:alert(1) !yt'), google('javascript:alert(1) !yt'), 'a javascript: text is only ever searched');

// ---- the user's keywords
const mine = bangs.cleanKeywords([
  { name: 'Docs', keyword: 'dd', url: 'https://docs.example.com/find?q=%s' },
  { name: 'My YouTube', keyword: '!YT', url: 'https://yt.example.org/s?term=%s' },
]);
assert.strictEqual(mine.length, 2);
assert.strictEqual(mine[1].keyword, 'yt', 'the "!" is dropped and the keyword lowercased');
assert.strictEqual(go('dd lumen', mine), 'https://docs.example.com/find?q=lumen', 'a keyword works without "!"');
assert.strictEqual(go('!dd lumen', mine), 'https://docs.example.com/find?q=lumen', 'and with it');
assert.strictEqual(go('lumen !dd', mine), 'https://docs.example.com/find?q=lumen', 'and at the end with it');
assert.strictEqual(go('lumen dd', mine), google('lumen dd'), 'but not at the end without it');
assert.strictEqual(go('dd', mine), 'https://docs.example.com/', 'a bare keyword opens the site');
assert.strictEqual(go('yt cats', mine), 'https://yt.example.org/s?term=cats', 'a keyword of the user\'s beats the built-in');
assert.strictEqual(go('!yt cats', mine), 'https://yt.example.org/s?term=cats');
assert.strictEqual(go('!w x', mine), 'https://en.wikipedia.org/w/index.php?search=x', 'the built-ins still work');
assert.strictEqual(go('weather in boston', mine), google('weather in boston'), 'other searches are untouched');
assert.strictEqual(go('dd.example.com', mine), 'https://dd.example.com', 'an address is not a keyword');
assert.strictEqual(classify('yt cats', 'google', mine).kind, 'bang');
assert.deepStrictEqual([classify('!yt cats', 'google').site, classify('!yt cats', 'google').query, classify('!yt cats', 'google').id], ['YouTube', 'cats', 'yt']);
assert.strictEqual(classify('!yt', 'google').url, 'https://www.youtube.com/');

// ---- what a saved keyword must be
const bad = bangs.cleanKeywords([
  { name: 'http', keyword: 'a1', url: 'http://example.com/?q=%s' },
  { name: 'no %s', keyword: 'a2', url: 'https://example.com/' },
  { name: 'script', keyword: 'a3', url: 'javascript:alert(%s)' },
  { name: 'file', keyword: 'a4', url: 'file:///c:/x?%s' },
  { name: 'spaces', keyword: 'a b', url: 'https://example.com/?q=%s' },
  { name: 'empty', keyword: '', url: 'https://example.com/?q=%s' },
  { name: 'long', keyword: 'x'.repeat(17), url: 'https://example.com/?q=%s' },
  { name: 'ok', keyword: 'ok', url: 'https://example.com/?q=%s' },
  { name: 'dup', keyword: 'OK', url: 'https://other.example.com/?q=%s' },
  null, 7, 'x',
]);
assert.deepStrictEqual(bad.map((k) => k.keyword), ['ok'], 'https only, %s required, a plain unique keyword');
assert.strictEqual(bad[0].url, 'https://example.com/?q=%s');
assert.strictEqual(bangs.cleanKeywords('nope'), null);
assert.strictEqual(bangs.cleanKeywords(Array.from({ length: 50 }, (_, i) => ({ keyword: `k${i}`, url: 'https://e.example/?q=%s' }))).length, 30, 'at most 30');
assert.strictEqual(bangs.cleanKeywords([{ keyword: 'zz', url: 'https://e.example/?q=%s' }])[0].name, 'zz', 'the name defaults to the keyword');

// ---- offers while "!y" is typed: most used first, the exact match not repeated
const names = (text, custom, usage) => bangs.candidates(text, custom, usage).map((c) => c.bang);
assert.deepStrictEqual(names('!y'), ['!yt']);
assert.deepStrictEqual(names('!g'), ['!gh', '!gi', '!gm'], 'no use yet: shorter name, then alphabetical (!g itself is the top row)');
assert.deepStrictEqual(names('!g', null, { gm: 5, gi: 2 }), ['!gm', '!gi', '!gh'], 'use counts rank the offers');
assert.strictEqual(names('!').length, 4, 'a lone "!" offers the most used');
assert.deepStrictEqual(names('!', null, { npm: 9 })[0], '!npm');
assert.deepStrictEqual(names('cats !y'), ['!yt']);
assert.strictEqual(bangs.candidates('!y cats')[0].text, '!yt cats');
assert.strictEqual(bangs.candidates('cats !y')[0].text, 'cats !yt');
assert.strictEqual(bangs.candidates('!y cats')[0].target, 'https://www.youtube.com/results?search_query=cats');
assert.deepStrictEqual(names('!zzz'), []);
assert.deepStrictEqual(names('hello'), [], 'no "!" word, no offers');
assert.deepStrictEqual(names('!dd', mine), ['!ddg'], 'an exact keyword is the top row, not repeated as an offer');
assert.ok(names('!d', mine).includes('!dd') && names('!d', mine).includes('!ddg'), 'the user\'s keywords are offered too');

// ---- the use counts
assert.deepStrictEqual(bangs.cleanUsage({ yt: 3, 'bad name': 2, w: -1, x: 'a', g: 2.7 }), { yt: 3, g: 2 });
assert.strictEqual(bangs.cleanUsage([1]), null);
assert.strictEqual(Object.keys(bangs.cleanUsage(Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`k${i}`, i + 1])))).length, 60, 'the 60 most used are kept');

// ---- a plain search never loads the module
delete require.cache[require.resolve('../../src/browser/bangs')];
const search2 = require('../../src/browser/search');
search2.resolveInput('weather in boston', 'google', []);
search2.resolveInput('github.com', 'google');
assert.ok(!require.cache[require.resolve('../../src/browser/bangs')], 'bangs.js loads only for a "!" or a keyword');

console.log('bangs-units: ok');
