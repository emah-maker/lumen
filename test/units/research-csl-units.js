// The extra citation styles (src/ai/citations-csl.js): CSL-JSON mapping, the styles' output, and that citation-js loads
// only when one of them is asked for. Plain Node: no Electron, no network. The four hand-written styles stay in research-units.js.
require('../helpers/_tmp-cleanup');
const fs = require('fs');
const path = require('path');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 600)}`}`); };
const loaded = () => Object.keys(require.cache).some((k) => /node_modules[\\/]@citation-js[\\/]|node_modules[\\/]citeproc[\\/]/.test(k));

const cite = require('../../src/ai/citations');
const tools = require('../../src/ai/research-tools');

const journal = { title: 'Sleep deprivation and memory', authors: [{ family: 'Zulfiqar', given: 'Najia' }, { family: 'Khan', given: 'A. B.' }], year: 2024, month: 3, venue: 'Annals of King Edward Medical University', volume: '30', issue: '4', pages: '423-428', doi: '10.21649/x', type: 'article-journal' };
const web = { title: 'Sleep and health', authors: [{ literal: 'World Health Organization' }], year: 2023, siteName: 'WHO', url: 'https://who.example/sleep', accessed: '2026-01-02', type: 'webpage' };

// Before any extra style is used, citation-js must not be loaded (startup budget: it is a lazy require).
const first = cite.format(journal, 'apa');
check('the hand-written styles do not load citation-js', first.text.startsWith('Zulfiqar, N.') && !loaded(), first.text);
check('the style lists name every extra style, in the menu order after the four hand-written ones', cite.ALL_STYLES.join() === 'apa,mla,chicago,ieee,harvard,vancouver,nature,acs,ama,chicago-notes,bibtex,ris' && cite.ALL_STYLES.every((id) => cite.STYLE_NAMES[id]), cite.ALL_STYLES.join());
check('the tool\'s style enum is that list (the AI can ask for them)', JSON.stringify(tools.STYLE_ENUM) === JSON.stringify(cite.ALL_STYLES) && tools.BOARD_TOOL.input_schema.properties.style.enum.includes('vancouver'));

const csl = require('../../src/ai/citations-csl');
check('requiring citations-csl alone still loads no citation-js', !loaded());
check('citations.js and citations-csl.js agree on the ids and names', Object.keys(csl.CSL_STYLES).join() === cite.CSL_STYLES.join() && cite.CSL_STYLES.every((id) => csl.CSL_STYLES[id].name === cite.STYLE_NAMES[id]));

// ---------- the CSL-JSON mapping ----------
{
  const j = csl.toCslJson(cite.normalize(journal), 7);
  check('CSL-JSON: a journal article keeps names, date, container, volume, issue, pages and DOI', j.id === '7' && j.type === 'article-journal' && j.author[0].family === 'Zulfiqar' && j.author[1].given === 'A. B.' && JSON.stringify(j.issued) === '{"date-parts":[[2024,3]]}' && j['container-title'] === 'Annals of King Edward Medical University' && j.volume === '30' && j.issue === '4' && j.page === '423–428' && j.DOI === '10.21649/x' && !('URL' in j) && !('publisher' in j), JSON.stringify(j));
  const w = csl.toCslJson(cite.normalize(web));
  check('CSL-JSON: a web page maps its site to container-title, a group author to literal, the access date and the URL', w.type === 'webpage' && w.author[0].literal === 'World Health Organization' && w['container-title'] === 'WHO' && JSON.stringify(w.accessed) === '{"date-parts":[[2026,1,2]]}' && w.URL === 'https://who.example/sleep', JSON.stringify(w));
  const book = csl.toCslJson(cite.normalize({ title: 'A Book', authors: ['Jane Roe'], year: 2001, publisher: 'Press', place: 'Boston', edition: '2nd ed.', venue: 'ignored', type: 'book' }));
  check('CSL-JSON: a book has publisher, place and an edition number (no container); a string author is split into family and given', book.publisher === 'Press' && book['publisher-place'] === 'Boston' && book.edition === '2' && !('container-title' in book) && book.author[0].family === 'Roe' && book.author[0].given === 'Jane', JSON.stringify(book));
  const pre = csl.toCslJson(cite.normalize({ title: 'A preprint', authors: ['Ann Lee'], year: 2022, arxivId: '2201.00001', venue: 'arXiv', type: 'article' }));
  check('CSL-JSON: an arXiv preprint carries its id as number and the server as publisher', pre.type === 'article' && pre.number === '2201.00001' && pre.publisher === 'arXiv' && !('container-title' in pre), JSON.stringify(pre));
  const bare = csl.toCslJson(cite.normalize({ title: 'Only a title' }));
  check('CSL-JSON: a source with only a title has no author, date or container keys', JSON.stringify(Object.keys(bare).sort()) === '["id","title","type"]', JSON.stringify(bare));
}

// ---------- the output ----------
{
  const v = cite.format(journal, 'vancouver');
  check('Vancouver: initials without stops, year;volume:pages abbreviated', v.text === '[1] Zulfiqar N, Khan AB. Sleep deprivation and memory. Annals of King Edward Medical University 2024;30:423–8. https://doi.org/10.21649/x.', v.text);
  check('citation-js is now loaded, once, and only because an extra style was asked for', loaded());
  const n = cite.format(journal, 'nature');
  check('Nature: "&" between authors, bold volume, year in brackets; markdown marks italic and bold', n.text === '1. Zulfiqar, N. & Khan, A. B. Sleep deprivation and memory. Annals of King Edward Medical University 30, 423–428 (2024).' && n.markdown === '1. Zulfiqar, N. & Khan, A. B. Sleep deprivation and memory. *Annals of King Edward Medical University* **30**, 423–428 (2024).' && /<i>Annals of King Edward Medical University<\/i> <b>30<\/b>/.test(n.html) && /&amp;|&#38;/.test(n.html) && !/<div/.test(n.html), `${n.text}\n${n.markdown}\n${n.html}`);
  const h = cite.format(journal, 'harvard');
  check('Harvard (Cite Them Right): (year) after the authors, quoted title, pp.', h.text === 'Zulfiqar, N. and Khan, A.B. (2024) “Sleep deprivation and memory,” Annals of King Edward Medical University, 30(4), pp. 423–428. Available at: https://doi.org/10.21649/x.', h.text);
  const a = cite.format(journal, 'acs');
  check('ACS: semicolon between authors, title case, bold year, italic volume', a.text === '(1) Zulfiqar, N.; Khan, A. B. Sleep Deprivation and Memory. Annals of King Edward Medical University 2024, 30 (4), 423–428. https://doi.org/10.21649/x' && /<b>2024<\/b>, <i>30<\/i>/.test(a.html), a.text);
  const ama = cite.format(journal, 'ama');
  check('AMA: numbered, year;volume(issue):pages, doi', ama.text === '1. Zulfiqar N, Khan AB. Sleep deprivation and memory. Annals of King Edward Medical University. 2024;30(4):423-428. doi:10.21649/x', ama.text);
  const cn = cite.format(journal, 'chicago-notes');
  check('Chicago (notes-bibliography): bibliography entry, inverted first author, no. and 423–28', cn.text === 'Zulfiqar, Najia, and A. B. Khan. “Sleep Deprivation and Memory.” Annals of King Edward Medical University 30, no. 4 (2024): 423–28. https://doi.org/10.21649/x.', cn.text);
}

// ---------- a whole bibliography ----------
{
  const list = [journal, web, { title: 'Alpha', authors: [{ family: 'Abel', given: 'B' }], year: 2001, type: 'book', publisher: 'P' }];
  const alpha = cite.bibliography(list, 'harvard');
  const lines = alpha.text.split('\n');
  check('Harvard bibliography: three entries, alphabetical (Abel, World, Zulfiqar), one paragraph each in the HTML', alpha.count === 3 && lines.length === 3 && /^Abel/.test(lines[0]) && /^World/.test(lines[1]) && /^Zulfiqar/.test(lines[2]) && (alpha.html.match(/<p /g) || []).length === 3, alpha.text);
  const num = cite.bibliography(list, 'vancouver');
  check('Vancouver bibliography: numbered in the order given', /^\[1\] Zulfiqar/.test(num.text.split('\n')[0]) && /^\[3\] Abel/.test(num.text.split('\n')[2]), num.text);
  const hostile = cite.format({ title: 'A <script>alert(1)</script> & title', authors: [{ family: 'O<b>', given: 'X' }], year: 2020 }, 'nature');
  check('markup in a title is escaped in the HTML, never passed through', !/<script|<b>(?!\s*\d)/.test(hostile.html.replace(/<b>\d+<\/b>/g, '')) && /&#60;script&#62;|&lt;script&gt;/.test(hostile.html) && hostile.text.includes('<script>'), hostile.html);
  let err = '';
  try { cite.bibliography([], 'nature'); } catch (e) { err = e.message; }
  let err2 = '';
  try { cite.format({}, 'ama'); } catch (e) { err2 = e.message; }
  check('an empty list and a source with no title or author are refused with a message', /Nothing to cite/.test(err) && /no title or author/.test(err2), `${err} | ${err2}`);
}

// ---------- the vendored style files ----------
{
  const dir = path.join(__dirname, '..', '..', 'src', 'vendor', 'csl');
  const files = Object.values(csl.CSL_STYLES).map((s) => `${s.file}.csl`);
  check('every style file is vendored, unmodified, with its CC BY-SA 3.0 rights line and its authors', files.every((f) => { const x = fs.readFileSync(path.join(dir, f), 'utf8'); return /<rights license="http:\/\/creativecommons\.org\/licenses\/by-sa\/3\.0\/">/.test(x) && /<author>/.test(x) && /<id>http:\/\/www\.zotero\.org\/styles\//.test(x); }), files.join());
  check('nothing but those style files (and no dependent styles) is vendored', fs.readdirSync(dir).filter((f) => f.endsWith('.csl')).sort().join() === files.slice().sort().join(), fs.readdirSync(dir).join());
  const notices = fs.readFileSync(path.join(__dirname, '..', '..', 'THIRD_PARTY_NOTICES.md'), 'utf8');
  check('THIRD_PARTY_NOTICES lists citation-js and the CSL styles with their licenses', /@citation-js\/core/.test(notices) && /citeproc/.test(notices) && /citation-style-language\/styles/.test(notices) && /CC BY-SA 3\.0|CC-BY-SA-3\.0/.test(notices));
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
