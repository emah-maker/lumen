// [primary source] Follows secondary coverage back to the work it reports on, so /research cites the study, not a story about it.
// A news story, blog post, forum thread or Wikipedia article that the AI adds to the Research board is checked for the paper
// behind it: a DOI or arXiv link in the page (or in the text the AI read), a link to a journal or preprint server. The first
// one that a scholarly database knows is added to the board as its own source, and the AI is told to cite that for the findings.
//
// Pure apart from the injected lookup / fetchPage (research-tools.js passes scholar.lookup and a cookie-less page fetch), so
// test/units/research-units.js runs it offline. Nothing here decides for the AI: it reports what it found and what it added.
const quality = require('./source-quality');
const { findDoi, rawFromHtml } = require('./page-meta');

const SECONDARY = new Set(['news', 'blog', 'forum', 'wikipedia']);
const PAPER_HOSTS = new Set(['journal', 'preprint']);
const MAX_CANDIDATES = 6;
const MAX_LOOKUPS = 2;
const MAX_PAGE_BYTES = 2_000_000;

// What kind of secondary source a record is: 'news', 'blog', 'forum', 'wikipedia', or '' (a paper, an agency page, any other
// web page: a lab or company page is primary for what it says itself, and the first paper it links is rarely "the" source).
function secondaryKind(record) {
  const kind = quality.kindOf(record || {});
  return SECONDARY.has(kind) ? kind : '';
}

const arxivOf = (text) => /arxiv\.org\/(?:abs|pdf)\/([^\s?#"'<>]+?)(?:v\d+)?(?:\.pdf)?(?:[?#"'<>\s]|$)/i.exec(text)?.[1]
  || /\barXiv:\s?(\d{4}\.\d{4,5})(?:v\d+)?\b/i.exec(text)?.[1] || '';

// A DOI hidden in a publisher URL: /doi/10.x/y (most publishers) and nature.com/articles/<id> (Springer Nature's DOI suffix).
function doiOfUrl(url) {
  let u = String(url || '');
  try { u = decodeURIComponent(u); } catch { /* keep it as written */ }
  const direct = findDoi(u);
  if (direct) return direct.replace(/[?#].*$/, '').replace(/\/(full|abstract|pdf|epdf|html)$/i, '');
  const nature = /^https?:\/\/(?:www\.)?nature\.com\/articles\/(s\d{5}-\d{3}-\d{5}-[0-9a-z]|[a-z]+\d{4,})(?:[?#/]|$)/i.exec(u);
  return nature ? `10.1038/${nature[1].toLowerCase()}` : '';
}

const sameUrl = (a, b) => {
  const norm = (u) => { try { const x = new URL(u); return `${x.hostname.replace(/^www\./, '')}${x.pathname.replace(/\/$/, '')}`; } catch { return ''; } };
  return Boolean(norm(a)) && norm(a) === norm(b);
};

// The works a page points at, in page order: [{ doi } | { arxivId } | { url }]. raw: the page facts (page-meta PAGE_SCRIPT /
// rawFromHtml: doiLinks, links, body); texts: page texts the AI read of the same URL.
function candidates(record, { raw = null, texts = [] } = {}) {
  const out = [];
  const seen = new Set();
  const ownDoi = record?.doiFromLink || record?.doiFromText ? '' : String(record?.doi || '').toLowerCase();
  const push = (c) => {
    const key = c.doi ? `doi:${c.doi.toLowerCase()}` : c.arxivId ? `arxiv:${c.arxivId.toLowerCase()}` : `url:${c.url}`;
    if (seen.has(key) || out.length >= MAX_CANDIDATES) return;
    if (c.doi && c.doi.toLowerCase() === ownDoi) return;
    if (c.url && sameUrl(c.url, record?.url)) return;
    seen.add(key);
    out.push(c);
  };
  const fromUrl = (href) => {
    const host = quality.hostOf(href);
    if (!host || !(PAPER_HOSTS.has(quality.kindOfHost(host)) || /(^|\.)doi\.org$/.test(host))) return;
    const doi = doiOfUrl(href);
    const arxivId = !doi && arxivOf(href);
    push(doi ? { doi } : arxivId ? { arxivId } : { url: href.split('#')[0] });
  };
  // A DOI page-meta took from a link or the text of a news page belongs to the study it cites, not to the page.
  if (record?.doi && (record.doiFromLink || record.doiFromText)) push({ doi: String(record.doi) });
  for (const href of Array.isArray(raw?.doiLinks) ? raw.doiLinks : []) fromUrl(href);
  for (const href of Array.isArray(raw?.links) ? raw.links : []) fromUrl(href);
  for (const text of [raw?.body || '', ...texts.map((t) => t.text || '')]) {
    for (const m of String(text).matchAll(/https?:\/\/[^\s"'<>)\]]+/g)) fromUrl(m[0]);
    for (const m of String(text).matchAll(/\b(?:doi:\s?)?(10\.\d{4,9}\/[^\s"'<>]+)/gi)) { const doi = findDoi(m[1]); if (doi) push({ doi }); }
    const ax = /\barXiv:\s?(\d{4}\.\d{4,5})/i.exec(String(text));
    if (ax) push({ arxivId: ax[1] });
  }
  return out;
}

// follow(record, { raw, texts, lookup, fetchPage }) -> null (not secondary, or nothing found) |
//   { kind, original: work | null, via: candidate | null, hints: [candidate] }
// lookup({ doi } | { arxivId }) -> work | null. fetchPage(url) -> html | '' is used only when the page facts and the read texts
// name no work (a URL the AI added by hand, whose links the read text does not keep).
async function follow(record, { raw = null, texts = [], lookup, fetchPage } = {}) {
  const kind = secondaryKind(record);
  if (!kind) return null;
  let found = candidates(record, { raw, texts });
  if (!found.length && !raw && typeof fetchPage === 'function' && record?.url) {
    let html = '';
    try { html = String((await fetchPage(record.url)) || '').slice(0, MAX_PAGE_BYTES); } catch { html = ''; }
    if (html) found = candidates(record, { raw: rawFromHtml(html, record.url), texts });
  }
  if (!found.length) return { kind, original: null, via: null, hints: [] };
  let original = null;
  let via = null;
  let tries = 0;
  for (const c of found) {
    if (!c.doi && !c.arxivId) continue;
    if (tries++ >= MAX_LOOKUPS || typeof lookup !== 'function') break;
    const work = await lookup(c).catch(() => null);
    if (work && work.title) { original = work; via = c; break; }
  }
  return { kind, original, via, hints: found.filter((c) => c !== via).slice(0, 3) };
}

const hintText = (c) => (c.doi ? `doi:${c.doi}` : c.arxivId ? `arXiv:${c.arxivId}` : c.url);

module.exports = { follow, candidates, secondaryKind, doiOfUrl, hintText, sameUrl, SECONDARY };
