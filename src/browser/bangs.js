// Bangs and search keywords for the address bar. "!yt cats" (or "cats !yt") searches YouTube for "cats" at once; a bare "!yt"
// opens the site. The table is small and fixed (the idea is DuckDuckGo's and Min's, but not their 14,000-entry list): an
// unknown "!foo" is not a bang and is searched as typed. A keyword the user defines in Settings → General works with or
// without the "!" at the start ("yt cats") and beats a built-in with the same name. Loaded only when the text has a "!" or a
// keyword is defined (search.js), so it costs nothing at startup.

// name -> [site, https URL with %s for the search]
const BUILTIN = {
  g: ['Google', 'https://www.google.com/search?q=%s'],
  gi: ['Google Images', 'https://www.google.com/search?tbm=isch&q=%s'],
  gm: ['Gmail', 'https://mail.google.com/mail/#search/%s'],
  maps: ['Google Maps', 'https://www.google.com/maps/search/%s'],
  tr: ['Google Translate', 'https://translate.google.com/?sl=auto&text=%s'],
  scholar: ['Google Scholar', 'https://scholar.google.com/scholar?q=%s'],
  ddg: ['DuckDuckGo', 'https://duckduckgo.com/?q=%s'],
  b: ['Bing', 'https://www.bing.com/search?q=%s'],
  brave: ['Brave Search', 'https://search.brave.com/search?q=%s'],
  w: ['Wikipedia', 'https://en.wikipedia.org/w/index.php?search=%s'],
  yt: ['YouTube', 'https://www.youtube.com/results?search_query=%s'],
  gh: ['GitHub', 'https://github.com/search?q=%s'],
  so: ['Stack Overflow', 'https://stackoverflow.com/search?q=%s'],
  mdn: ['MDN Web Docs', 'https://developer.mozilla.org/en-US/search?q=%s'],
  npm: ['npm', 'https://www.npmjs.com/search?q=%s'],
  pypi: ['PyPI', 'https://pypi.org/search/?q=%s'],
  py: ['Python docs', 'https://docs.python.org/3/search.html?q=%s'],
  crates: ['crates.io', 'https://crates.io/search?q=%s'],
  arxiv: ['arXiv', 'https://arxiv.org/search/?query=%s'],
  hn: ['Hacker News', 'https://hn.algolia.com/?q=%s'],
  r: ['Reddit', 'https://www.reddit.com/search/?q=%s'],
  x: ['X', 'https://x.com/search?q=%s'],
  tw: ['X', 'https://x.com/search?q=%s'],
  a: ['Amazon', 'https://www.amazon.com/s?k=%s'],
  ebay: ['eBay', 'https://www.ebay.com/sch/i.html?_nkw=%s'],
  imdb: ['IMDb', 'https://www.imdb.com/find/?q=%s'],
  wa: ['Wolfram Alpha', 'https://www.wolframalpha.com/input?i=%s'],
  osm: ['OpenStreetMap', 'https://www.openstreetmap.org/search?query=%s'],
};

const NAME = /^[a-z0-9_-]{1,16}$/;
const MAX_KEYWORDS = 30;
const MAX_USAGE = 60;

const fill = (template, query) => template.split('%s').join(encodeURIComponent(query));
const home = (template) => { try { return `${new URL(template.replace(/%s/g, 'x')).origin}/`; } catch { return null; } };

// The saved keywords, checked: [{ name, keyword, url }]. https only, %s required, no duplicates, the "!" a keyword may be typed
// with is dropped.
function cleanKeywords(value) {
  if (!Array.isArray(value)) return null;
  const seen = new Set();
  const out = [];
  for (const k of value) {
    if (!k || typeof k !== 'object') continue;
    const keyword = String(k.keyword || '').trim().replace(/^!/, '').toLowerCase();
    const url = String(k.url || '').trim();
    if (!NAME.test(keyword) || seen.has(keyword) || !url.includes('%s') || url.length > 500) continue;
    let ok = false;
    try { ok = new URL(url.replace(/%s/g, 'x')).protocol === 'https:'; } catch { ok = false; }
    if (!ok) continue;
    seen.add(keyword);
    out.push({ name: String(k.name || '').trim().slice(0, 40) || keyword, keyword, url });
    if (out.length >= MAX_KEYWORDS) break;
  }
  return out;
}

// How often each bang was used: { yt: 4 }. Local only; kept to the most used MAX_USAGE.
function cleanUsage(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const rows = Object.entries(value).filter(([k, n]) => NAME.test(k) && Number.isFinite(Number(n)) && Number(n) > 0)
    .map(([k, n]) => [k, Math.min(1e6, Math.floor(Number(n)))]).sort((a, b) => b[1] - a[1]).slice(0, MAX_USAGE);
  return Object.fromEntries(rows);
}

// A name -> { id, label, url } (the search URL template), the user's keywords first. `bare`: a word typed without "!" only
// counts for the user's own keywords.
function lookup(word, custom, bare) {
  const id = String(word || '').toLowerCase();
  if (!NAME.test(id)) return null;
  const mine = (custom || []).find((k) => k.keyword === id);
  if (mine) return { id, label: mine.name, url: mine.url, custom: true };
  if (!bare && Object.prototype.hasOwnProperty.call(BUILTIN, id)) return { id, label: BUILTIN[id][0], url: BUILTIN[id][1] };
  return null;
}

const asResult = (hit, query) => ({ ...hit, query, target: query ? fill(hit.url, query) : home(hit.url) });

// `!yt cats`, `cats !yt`, `!yt` (and `yt cats` for a keyword of the user's) -> { id, label, query, target }, or null when the
// text is not a bang: the first word counts before the last, and an unknown or empty "!" is left to the normal search.
function parse(text, custom) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const first = words[0];
  if (first[0] === '!') {
    const hit = lookup(first.slice(1), custom, false);
    if (hit) return asResult(hit, words.slice(1).join(' '));
  } else if (words.length > 1 || (custom || []).length) {
    const hit = lookup(first, custom, true);
    if (hit) return asResult(hit, words.slice(1).join(' '));
  }
  const last = words[words.length - 1];
  if (words.length > 1 && last[0] === '!') {
    const hit = lookup(last.slice(1), custom, false);
    if (hit) return asResult(hit, words.slice(0, -1).join(' '));
  }
  return null;
}

// While a "!" word is still being typed ("!y"): the bangs it could become, most used first, then by name. The exact match
// (if any) is not repeated: it is the top row. `usage`: { id: count }.
function candidates(text, custom, usage, limit = 4) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  let at = -1;
  if (words[0][0] === '!') at = 0;
  else if (words.length > 1 && words[words.length - 1][0] === '!') at = words.length - 1;
  if (at < 0) return [];
  const prefix = words[at].slice(1).toLowerCase();
  if (prefix && !NAME.test(prefix)) return [];
  const query = (at === 0 ? words.slice(1) : words.slice(0, -1)).join(' ');
  const ids = new Set([...Object.keys(BUILTIN), ...(custom || []).map((k) => k.keyword)]);
  const count = (id) => Number((usage || {})[id]) || 0;
  return [...ids].filter((id) => id.startsWith(prefix) && id !== prefix)
    .sort((a, b) => count(b) - count(a) || a.length - b.length || (a < b ? -1 : 1)).slice(0, limit)
    .map((id) => ({ ...asResult(lookup(id, custom, false), query), bang: `!${id}`, text: (at === 0 ? [`!${id}`, query] : [query, `!${id}`]).filter(Boolean).join(' ') }));
}

module.exports = { BUILTIN, cleanKeywords, cleanUsage, lookup, parse, candidates, home, fill };
