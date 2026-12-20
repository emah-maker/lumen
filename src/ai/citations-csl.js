// More citation styles for the Research board, rendered by citation-js (MIT: @citation-js/core + plugin-csl, which wraps
// citeproc-js) from the CSL style files in src/vendor/csl/ (citation-style-language/styles, CC BY-SA 3.0: each file keeps its
// attribution header). ai/citations.js keeps the hand-written APA / MLA / Chicago author-date / IEEE / BibTeX / RIS and hands
// the ids below to this file, which loads citation-js on first use: it is never on the startup path.
//
// Lumen's source record (see the header of ai/citations.js) -> CSL-JSON -> citeproc. Electron-free.
const fs = require('fs');
const path = require('path');
const citations = require('./citations');

// id (what the UI and the AI's tool pass) -> the .csl file in src/vendor/csl/ and the name shown to the user.
const CSL_STYLES = {
  harvard: { file: 'harvard-cite-them-right', name: 'Harvard (Cite Them Right)' },
  vancouver: { file: 'elsevier-vancouver', name: 'Vancouver' },
  nature: { file: 'nature', name: 'Nature' },
  acs: { file: 'american-chemical-society', name: 'ACS' },
  ama: { file: 'american-medical-association', name: 'AMA' },
  'chicago-notes': { file: 'chicago-notes-bibliography', name: 'Chicago (notes-bibliography)' },
};
const VENDOR_DIR = path.join(__dirname, '..', 'vendor', 'csl');

let engine = null; // { Cite, loaded: Set }: citation-js, loaded on the first request for an extra style
function load(id) {
  const def = CSL_STYLES[id];
  if (!def) throw new Error(`Unknown citation style: ${id}.`);
  if (!engine) {
    const core = require('@citation-js/core');
    require('@citation-js/plugin-csl');
    engine = { Cite: core.Cite, styles: core.plugins.config.get('@csl').styles, loaded: new Set() };
  }
  if (!engine.loaded.has(id)) {
    engine.styles.set(def.file, fs.readFileSync(path.join(VENDOR_DIR, `${def.file}.csl`), 'utf8'));
    engine.loaded.add(id);
  }
  return def.file;
}

const datePart = (y, m, d) => (y ? { 'date-parts': [[y, m, d].filter(Boolean)] } : undefined);

// A normalised source (citations.normalize) -> one CSL-JSON item. Fields a source doesn't have are left out.
function toCslJson(c, id = '1') {
  const item = { id: String(id), type: c.type, title: c.title };
  const names = c.authors.map((a) => (a.literal ? { literal: a.literal } : { family: a.family, ...(a.given ? { given: a.given } : {}) }));
  if (names.length) item.author = names;
  const issued = datePart(c.year, c.month, c.day);
  if (issued) item.issued = issued;
  const acc = /^(\d{4})-(\d{2})-(\d{2})/.exec(c.accessed);
  if (acc) item.accessed = datePart(Number(acc[1]), Number(acc[2]), Number(acc[3]));
  const website = c.type === 'webpage' ? c.siteName || c.venue : '';
  const container = c.type === 'book' || c.type === 'report' || c.type === 'thesis' ? '' : website || c.venue;
  if (container && !(c.type === 'article' && c.arxivId)) item['container-title'] = container;
  if (c.type === 'article' && c.arxivId) { item.publisher = c.venue || c.publisher || 'arXiv'; item.number = c.arxivId; } // a preprint: the server and its id
  else if (c.publisher) item.publisher = c.publisher;
  if (c.place) item['publisher-place'] = c.place;
  if (c.volume) item.volume = c.volume;
  if (c.issue) item.issue = c.issue;
  if (c.pages) item.page = c.pages;
  if (c.edition) item.edition = c.edition.replace(/\D+$/, '') || c.edition; // CSL wants the number ("2"), the style adds "nd ed."
  if (c.doi) item.DOI = c.doi;
  if (c.url) item.URL = c.url;
  if (c.type === 'thesis') item.genre = 'Thesis';
  return item;
}

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ' };
const decode = (s) => s.replace(/&(?:amp|lt|gt|quot|apos|nbsp);/g, (m) => ENTITIES[m]).replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_m, n) => String.fromCodePoint(parseInt(n, 16)));
const tidy = (s) => s.replace(/\s+/g, ' ').trim();

// citeproc's HTML bibliography -> one string per entry, with only <i>, <b>, <sup>, <sub> left (those carry the style's
// emphasis), the label ("1.", "[1]") and the entry joined by a space.
function entriesOf(html) {
  return String(html).split('<div data-csl-entry-id=').slice(1).map((chunk) => {
    const body = chunk.replace(/^[^>]*>/, '').replace(/<\/div>\s*<div class="csl-right-inline">/g, ' ').replace(/<\/?div[^>]*>/g, '');
    return tidy(body.replace(/<(?!\/?(?:i|b|sup|sub)>)[^>]*>/g, ''));
  }).filter(Boolean);
}
const toText = (h) => decode(h.replace(/<[^>]*>/g, ''));
const toMarkdown = (h) => decode(h.replace(/<\/?i>/g, '*').replace(/<\/?b>/g, '**').replace(/<\/?su[bp]>/g, ''));

// bibliography(sources, id) -> { text, html, markdown, count }, in the order the style asks for (alphabetical, or numbered).
function bibliography(sources, id) {
  const list = (Array.isArray(sources) ? sources : []).map((s) => citations.normalize(s)).filter((c) => c.title || c.authors.length);
  if (!list.length) throw new Error('Nothing to cite: add sources to the research board first.');
  const template = load(id);
  const items = list.map((c, i) => toCslJson(c.title ? c : { ...c, title: 'Untitled' }, i + 1));
  const cite = new engine.Cite(items);
  const entries = entriesOf(cite.format('bibliography', { format: 'html', template, lang: 'en-US' }));
  if (!entries.length) throw new Error('This style could not format the source.');
  return {
    text: entries.map(toText).join('\n'),
    html: entries.map((e) => `<p style="margin:0 0 .6em 2em;text-indent:-2em">${e}</p>`).join(''),
    markdown: entries.map(toMarkdown).join('\n'),
    count: entries.length,
  };
}

// format(source, id) -> { text, html, markdown }: one source.
function format(source, id) {
  const c = citations.normalize(source);
  if (!c.title && !c.authors.length) throw new Error('This source has no title or author to cite.');
  const { text, html, markdown } = bibliography([source], id);
  return { text, html: html.replace(/^<p[^>]*>|<\/p>$/g, ''), markdown };
}

module.exports = { CSL_STYLES, toCslJson, bibliography, format, entriesOf };
