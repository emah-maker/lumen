// ---------- PDF text for the AI's read_pdf tool ----------
// A small, dependency-free text extractor (Node zlib only): it finds the objects in the file (plain
// and inside object streams), walks the page tree, and reads the text-showing operators of each
// page's content streams, decoding strings through the font's ToUnicode map when it has one.
// It covers the ordinary "text PDF"; scanned pages (images), encrypted files and exotic encodings
// come back empty or refused with a plain message. The text is untrusted page content: agent.js
// wraps it and treats it like read_page output. Also here: the page-range parser, the file name
// shown on the approval card, and the per-chat permission gate (pure, so test/units/units.js covers it).
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { fileURLToPath } = require('url');

const MAX_BYTES = 50 * 1024 * 1024; // larger files are refused
const MAX_CHARS = 30000; // text returned per call; the rest is offered as "next pages"
const MAX_PAGES = 5000;

class PdfError extends Error {}

// What the AI is told about read_pdf (agent.js and snapshot.js both use these, so every registry agrees).
// The per-call cap (MAX_CHARS) is not stated here: a cut-off read names the pages to ask for next.
const READ_PDF_DESCRIPTION = 'Read a PDF or .pptx deck in a tab (asks the user once); pages (slides) are marked "--- Page N of M ---"; query finds pages.';
const READ_PDF_PROPERTIES = {
  tab_id: { type: 'integer' },
  pages: { type: 'string', description: 'e.g. "3", "1-5", "4-"' },
  from: { type: 'integer' },
  query: { type: 'string', description: 'Case-insensitive' },
};

// ---- objects ----
const WS = /\s/;

// The value of `/Key` in a dictionary's text: a balanced << >> or [ ], a "n g R" reference, a name,
// a number or a (string). '' when the key is absent.
function valueOf(dict, key) {
  const re = new RegExp(`/${key}(?![A-Za-z0-9_.#-])`);
  const m = re.exec(dict);
  if (!m) return '';
  let i = m.index + m[0].length;
  while (i < dict.length && WS.test(dict[i])) i++;
  const start = i;
  if (dict.startsWith('<<', i) || dict[i] === '[') {
    let depth = 0;
    for (; i < dict.length; i++) {
      if (dict.startsWith('<<', i) || dict[i] === '[') { depth++; if (dict[i] === '<') i++; }
      else if (dict.startsWith('>>', i) || dict[i] === ']') { depth--; if (dict[i] === '>') i++; if (depth === 0) return dict.slice(start, i + 1); }
    }
    return dict.slice(start);
  }
  const ref = /^(\d+)\s+(\d+)\s+R\b/.exec(dict.slice(i, i + 40));
  if (ref) return ref[0];
  const token = /^(\/[^\s/<>[\]()]*|[^\s/<>[\]()]+|\((?:\\.|[^\\)])*\))/.exec(dict.slice(i, i + 400));
  return token ? token[0] : '';
}
const refsIn = (text) => [...String(text).matchAll(/(\d+)\s+\d+\s+R\b/g)].map((m) => Number(m[1]));

function inflate(data) {
  try { return zlib.inflateSync(data); } catch {}
  try { return zlib.inflateSync(data, { finishFlush: zlib.constants.Z_SYNC_FLUSH }); } catch {}
  return null;
}

// obj number -> { dict: string, data: Buffer|null (decoded stream) }
function parseObjects(buf) {
  const s = buf.toString('latin1');
  if (!s.includes('%PDF-')) throw new PdfError('This is not a PDF file.');
  const objects = new Map();
  const streams = [];
  const re = /(?:^|[\r\n\s])(\d+)\s+(\d+)\s+obj\b/g;
  let m;
  while ((m = re.exec(s))) {
    const num = Number(m[1]);
    const from = m.index + m[0].length;
    const streamAt = s.indexOf('stream', from);
    const endAt = s.indexOf('endobj', from);
    let dict;
    let data = null;
    if (streamAt !== -1 && (endAt === -1 || streamAt < endAt)) {
      dict = s.slice(from, streamAt);
      let dataStart = streamAt + 6;
      if (s[dataStart] === '\r') dataStart++;
      if (s[dataStart] === '\n') dataStart++;
      let dataEnd = s.indexOf('endstream', dataStart);
      if (dataEnd === -1) dataEnd = s.length;
      const raw = buf.subarray(dataStart, dataEnd);
      const filter = valueOf(dict, 'Filter');
      if (!filter) data = raw;
      else if (/^\[?\s*\/(FlateDecode|Fl)\s*\]?$/.test(filter)) data = inflate(raw);
      re.lastIndex = Math.max(re.lastIndex, dataEnd);
    } else {
      dict = s.slice(from, endAt === -1 ? s.length : endAt);
    }
    objects.set(num, { dict, data });
    if (data && /\/Type\s*\/ObjStm/.test(dict)) streams.push(num);
  }
  for (const num of streams) { // objects packed into object streams
    const { dict, data } = objects.get(num);
    const n = Number(valueOf(dict, 'N'));
    const first = Number(valueOf(dict, 'First'));
    const text = data.toString('latin1');
    const nums = text.slice(0, first).trim().split(/\s+/).map(Number);
    for (let k = 0; k < n && k * 2 + 1 < nums.length; k++) {
      const begin = first + nums[k * 2 + 1];
      const end = k + 1 < n ? first + nums[k * 2 + 3] : text.length;
      if (!objects.has(nums[k * 2])) objects.set(nums[k * 2], { dict: text.slice(begin, end), data: null });
    }
  }
  if (/\/Encrypt\b/.test(s.slice(-4096)) || [...objects.values()].some((o) => !o.data && /\/Filter\s*\/Standard/.test(o.dict))) {
    throw new PdfError('This PDF is encrypted, so its text cannot be read.');
  }
  return objects;
}

// ---- pages ----
function pageList(objects) {
  let root = null;
  for (const [num, o] of objects) if (/\/Type\s*\/Catalog\b/.test(o.dict)) root = num;
  const pagesRef = root === null ? null : refsIn(valueOf(objects.get(root).dict, 'Pages'))[0];
  const pages = [];
  const seen = new Set();
  const walk = (num, inherited) => {
    if (seen.has(num) || pages.length >= MAX_PAGES || !objects.has(num)) return;
    seen.add(num);
    const { dict } = objects.get(num);
    const resources = valueOf(dict, 'Resources') || inherited;
    const kids = valueOf(dict, 'Kids');
    if (kids && !/\/Type\s*\/Page\b(?!s)/.test(dict)) for (const kid of refsIn(kids)) walk(kid, resources);
    else pages.push({ num, dict, resources });
  };
  if (pagesRef !== null && pagesRef !== undefined) walk(pagesRef, '');
  else { // damaged file: no catalog; take every page object in file order
    for (const [num, o] of objects) if (/\/Type\s*\/Page\b(?!s)/.test(o.dict)) pages.push({ num, dict: o.dict, resources: valueOf(o.dict, 'Resources') });
  }
  return pages;
}

const resolveDict = (objects, value) => {
  const ref = /^(\d+)\s+\d+\s+R$/.exec(String(value).trim());
  return ref ? objects.get(Number(ref[1]))?.dict || '' : String(value);
};

// ToUnicode CMap -> { map: Map(code -> string), twoByte }
function parseCMap(text) {
  // A hex string may hold white space (PDF 7.3.4.3): <22>< 0009 000a 000d > is one two-digit code and one three-character answer (PowerPoint for Mac writes these).
  text = text.replace(/<([0-9a-fA-F\s]*)>/g, (all, hex) => `<${hex.replace(/\s+/g, '')}>`);
  const map = new Map();
  let twoByte = /<0000>\s*<FFFF>/i.test(text);
  const u16 = (hex) => { let out = ''; for (let i = 0; i + 3 < hex.length + 1 && i < hex.length; i += 4) out += String.fromCharCode(parseInt(hex.slice(i, i + 4).padEnd(4, '0'), 16)); return out; };
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const p of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) { map.set(parseInt(p[1], 16), u16(p[2])); if (p[1].length > 2) twoByte = true; }
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const p of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]+)>|\[([^\]]*)\])/g)) {
      const lo = parseInt(p[1], 16);
      const hi = Math.min(parseInt(p[2], 16), lo + 65535);
      if (p[1].length > 2) twoByte = true;
      if (p[3] !== undefined) {
        const base = u16(p[3]);
        for (let c = lo; c <= hi; c++) map.set(c, base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + (c - lo)));
      } else {
        [...p[4].matchAll(/<([0-9a-fA-F]*)>/g)].forEach((q, k) => { if (lo + k <= hi) map.set(lo + k, u16(q[1])); });
      }
    }
  }
  return { map, twoByte };
}

function fontsOf(objects, resources, cache) {
  const fonts = new Map();
  const dict = resolveDict(objects, resources);
  const fontDict = resolveDict(objects, valueOf(dict, 'Font'));
  for (const m of fontDict.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g)) {
    const num = Number(m[2]);
    if (!cache.has(num)) {
      const fdict = objects.get(num)?.dict || '';
      const tu = refsIn(valueOf(fdict, 'ToUnicode'))[0];
      const cmapText = tu !== undefined && objects.get(tu)?.data ? objects.get(tu).data.toString('latin1') : null;
      const cmap = cmapText ? parseCMap(cmapText) : null;
      // A ToUnicode with no entries at all (PowerPoint's paragraph-end marker font: a glyph with no letter behind it) says the font carries no text; its codes are not Latin-1.
      if (cmapText && !/beginbf(?:char|range)/.test(cmapText)) { cache.set(num, { map: null, twoByte: false, none: true }); fonts.set(m[1], cache.get(num)); continue; }
      cache.set(num, cmap || { map: null, twoByte: /\/Subtype\s*\/Type0/.test(fdict), mac: /\/Encoding\s*\/MacRomanEncoding/.test(fdict) });
    }
    fonts.set(m[1], cache.get(num));
  }
  return fonts;
}

// ---- content streams ----
function unescapeString(raw) {
  const bytes = [];
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c !== '\\') { bytes.push(c.charCodeAt(0)); continue; }
    const n = raw[++i];
    if (n === undefined) break;
    if (/[0-7]/.test(n)) {
      let oct = n;
      while (oct.length < 3 && /[0-7]/.test(raw[i + 1] || '')) oct += raw[++i];
      bytes.push(parseInt(oct, 8) & 255);
    } else if (n === '\r') { if (raw[i + 1] === '\n') i++; }
    else if (n !== '\n') bytes.push({ n: 10, r: 13, t: 9, b: 8, f: 12 }[n] ?? n.charCodeAt(0));
  }
  return bytes;
}

// A font that names MacRomanEncoding (a Mac's PowerPoint / Keynote export: Callister's slides, most lecture decks) has \u2022 at 0xA5, \u00ba at 0xBC and so on; read as Latin-1 they came out as \u00a5 and \u00bc.
let macDecoder = null;
function macRoman(code) { macDecoder ||= new TextDecoder('macintosh'); return macDecoder.decode(Uint8Array.of(code)); }
function decodeBytes(bytes, font) {
  if (font?.none) return '';
  if (font?.map?.size || font?.twoByte) {
    const step = font.twoByte ? 2 : 1;
    let out = '';
    for (let i = 0; i + step <= bytes.length; i += step) {
      const code = step === 2 ? (bytes[i] << 8) | bytes[i + 1] : bytes[i];
      const mapped = font.map?.get(code);
      if (mapped !== undefined) out += mapped;
      else if (!font.map && step === 2 && code >= 32 && code < 0xd800) out += String.fromCharCode(code);
      else if (step === 1 && code >= 32) out += String.fromCharCode(code);
    }
    return out;
  }
  let out = '';
  for (const b of bytes) if (b >= 32 || b === 9) out += b >= 0x80 && font?.mac ? macRoman(b) : String.fromCharCode(b);
  return out;
}

// [pdf symbols] Slides and homework made in Word / PowerPoint / MathType write Greek letters and math signs in the Symbol font, whose codes
// come out of a PDF as private-use characters (U+F061 for α) or, from a reader that ignores the font, as the plain Latin letter. This maps
// the private-use ones (U+F020 to U+F0FF = Adobe Symbol code 0x20 to 0xFF) to the real characters; the rest of a page is untouched.
const SYMBOL_SET = 'ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ';
const SYMBOL_LOW = 'αβχδεφγηιϕκλμνοπθρστυϖωξψζ';
const SYMBOL_HIGH = { 0x22: '∀', 0x24: '∃', 0x2a: '∗', 0x2d: '−', 0x40: '≅', 0xa2: '′', 0xa3: '≤', 0xa5: '∞', 0xab: '↔', 0xac: '←', 0xad: '↑', 0xae: '→', 0xaf: '↓', 0xb0: '°', 0xb1: '±', 0xb2: '″', 0xb3: '≥', 0xb4: '×', 0xb5: '∝', 0xb6: '∂', 0xb7: '•', 0xb8: '÷', 0xb9: '≠', 0xba: '≡', 0xbb: '≈', 0xc4: '⊗', 0xc5: '⊕', 0xc6: '∅', 0xc7: '∩', 0xc8: '∪', 0xc9: '⊃', 0xca: '⊇', 0xcb: '⊄', 0xcc: '⊂', 0xcd: '⊆', 0xce: '∈', 0xcf: '∉', 0xd0: '∠', 0xd1: '∇', 0xd5: '∏', 0xd6: '√', 0xd7: '⋅', 0xd8: '¬', 0xd9: '∧', 0xda: '∨', 0xdb: '⇔', 0xdc: '⇐', 0xdd: '⇑', 0xde: '⇒', 0xdf: '⇓', 0xe5: '∑', 0xf2: '∫' };
function symbolChar(code) {
  if (code >= 0x41 && code <= 0x5a) return SYMBOL_SET[code - 0x41];
  if (code >= 0x61 && code <= 0x7a) return SYMBOL_LOW[code - 0x61];
  return SYMBOL_HIGH[code];
}
// Adobe's Symbol extension pieces (the tall parentheses, brackets and braces drawn around a fraction) sit at U+F8EB to U+F8FE.
const SYMBOL_PIECES = { 0xf8eb: '\u239b', 0xf8ec: '\u239c', 0xf8ed: '\u239d', 0xf8ee: '\u23a1', 0xf8ef: '\u23a2', 0xf8f0: '\u23a3', 0xf8f1: '\u23a7', 0xf8f2: '\u23a8', 0xf8f3: '\u23a9', 0xf8f4: '\u23aa', 0xf8f5: '\u23ae', 0xf8f6: '\u239e', 0xf8f7: '\u239f', 0xf8f8: '\u23a0', 0xf8f9: '\u23a4', 0xf8fa: '\u23a5', 0xf8fb: '\u23a6', 0xf8fc: '\u23ab', 0xf8fd: '\u23ac', 0xf8fe: '\u23ad' };
function symbolize(text) {
  return String(text).replace(/[\uf8eb-\uf8fe]/g, (c) => SYMBOL_PIECES[c.charCodeAt(0)]).replace(/[\uf020-\uf0ff]/g, (c) => { const code = c.charCodeAt(0) - 0xf000; return symbolChar(code) ?? (code < 0x7f ? String.fromCharCode(code) : ''); });
}
// How much of a page is private-use or replacement characters (symbols nobody mapped): a reader that returns these has not read the page.
const garbled = (pages) => (pages || []).reduce((n, p) => n + (String(p).match(/[\ue000-\uf8ff\ufffd]/g) || []).length, 0);

function pageText(content, fonts) {
  const s = content.toString('latin1');
  let out = '';
  let font = null;
  const operands = [];
  let i = 0;
  const newline = () => { if (out && !out.endsWith('\n')) out += '\n'; };
  // Table rows: a Word / LaTeX table puts every cell in its own text object (BT..ET) with a Tm, so the end of one is a line break only
  // when the next one starts at another height. lastY is the height of the last Tm; etPending is an ET whose break is not decided yet.
  let lastY = null;
  let etPending = false;
  const settle = (sameRow) => { if (!etPending) return; etPending = false; if (sameRow) { if (out && !/\s$/.test(out)) out += ' '; } else newline(); };
  const show = (bytes) => { settle(false); out += decodeBytes(bytes, font); };
  while (i < s.length) {
    const c = s[i];
    if (WS.test(c)) { i++; continue; }
    if (c === '(') {
      let depth = 1;
      let j = i + 1;
      for (; j < s.length && depth; j++) {
        if (s[j] === '\\') j++;
        else if (s[j] === '(') depth++;
        else if (s[j] === ')') depth--;
      }
      operands.push({ str: unescapeString(s.slice(i + 1, j - 1)) });
      i = j;
    } else if (c === '<' && s[i + 1] !== '<') {
      const j = s.indexOf('>', i);
      const hex = s.slice(i + 1, j === -1 ? s.length : j).replace(/\s+/g, '');
      const bytes = [];
      for (let k = 0; k < hex.length; k += 2) bytes.push(parseInt(hex.slice(k, k + 2).padEnd(2, '0'), 16));
      operands.push({ str: bytes });
      i = j === -1 ? s.length : j + 1;
    } else if (c === '<' || c === '>') { i += s[i + 1] === c ? 2 : 1; }
    else if (c === '[') { operands.push({ open: true }); i++; }
    else if (c === ']') {
      const at = operands.map((o) => o.open).lastIndexOf(true);
      const items = operands.splice(at < 0 ? 0 : at);
      operands.push({ array: items.slice(1) });
      i++;
    } else if (c === '/') {
      const m = /^\/[^\s/<>[\]()]*/.exec(s.slice(i, i + 200));
      operands.push({ name: m[0].slice(1) });
      i += m[0].length;
    } else if (c === '%') { const j = s.indexOf('\n', i); i = j === -1 ? s.length : j + 1; }
    else {
      const m = /^[^\s/<>[\]()%]+/.exec(s.slice(i, i + 200));
      const tok = m ? m[0] : s[i];
      i += tok.length || 1;
      if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(tok)) { operands.push({ num: Number(tok) }); continue; }
      switch (tok) {
        case 'Tf': font = fonts.get(operands[operands.length - 2]?.name) || null; break;
        case 'Tj': if (operands.at(-1)?.str) show(operands.at(-1).str); break;
        case "'": newline(); if (operands.at(-1)?.str) show(operands.at(-1).str); break;
        case '"': newline(); if (operands.at(-1)?.str) show(operands.at(-1).str); break;
        case 'TJ':
          for (const item of operands.at(-1)?.array || []) {
            if (item.str) show(item.str);
            else if (item.num !== undefined && item.num < -200 && out && !/[\s]$/.test(out)) out += ' ';
          }
          break;
        case 'Td': case 'TD': settle(false); lastY = null; if (operands.at(-1)?.num) newline(); else if (out && !/\s$/.test(out)) out += ' '; break;
        case 'T*': settle(false); lastY = null; newline(); break;
        case 'ET': etPending = true; break;
        case 'Tm': {
          const y = operands.length >= 6 ? operands.at(-1)?.num : undefined;
          const same = y !== undefined && lastY !== null && Math.abs(y - lastY) < 0.75;
          if (etPending) settle(same); else if (y !== undefined && lastY !== null && !same) newline(); else if (out && !/\s$/.test(out)) out += ' ';
          lastY = y === undefined ? null : y;
          break;
        }
        default: break;
      }
      operands.length = 0;
    }
    if (operands.length > 512) operands.splice(0, operands.length - 64);
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// "3", "2-5", "4-" (to the end), "1-3,7" -> sorted unique 1-based page numbers within [1, total].
function parsePageRange(spec, total) {
  if (spec === undefined || spec === null || String(spec).trim() === '') return Array.from({ length: total }, (_, k) => k + 1);
  const wanted = new Set();
  for (const part of String(spec).split(',')) {
    const m = /^\s*(\d+)?\s*(-)?\s*(\d+)?\s*$/.exec(part);
    if (!m || (!m[1] && !m[3])) throw new PdfError(`Bad page range "${String(spec).slice(0, 40)}". Use e.g. "1-5", "3" or "4-".`);
    const lo = m[1] ? Number(m[1]) : 1;
    const hi = m[2] ? (m[3] ? Number(m[3]) : total) : lo;
    for (let p = Math.max(1, lo); p <= Math.min(total, hi); p++) wanted.add(p);
  }
  return [...wanted].sort((a, b) => a - b);
}

// Every page's text, in order: string[] (index 0 = page 1). This is the expensive step; callers cache it.
function extractPages(buf) {
  const objects = parseObjects(buf);
  const list = pageList(objects);
  if (!list.length) throw new PdfError('No pages were found in this PDF.');
  const cache = new Map();
  return list.map((page) => {
    const contents = refsIn(valueOf(page.dict, 'Contents')).map((num) => objects.get(num)?.data).filter(Boolean);
    return contents.length ? symbolize(pageText(Buffer.concat(contents.flatMap((c) => [c, Buffer.from('\n')])), fontsOf(objects, page.resources, cache))).replace(/[\n\r]*\r[\n\r]*/g, '\n') : '';
  });
}

const NO_TEXT = '(no text on this page; it may be a scan or an image)';
// One page as the AI sees it: a marker line, then the text.
const pageBlock = (n, total, body) => `--- Page ${n} of ${total} ---
${body || NO_TEXT}`;

const SNIPPET_RADIUS = 90; // characters of context each side of a hit
const MAX_HIT_PAGES = 40; // pages listed for a query
const MAX_SNIPPETS_PER_PAGE = 2;

// Case-insensitive search of one page's text (whitespace collapsed, so a phrase that wraps across
// lines still matches). -> { count, snippets: [string] }
function findInPage(body, query) {
  const needle = String(query).trim().replace(/\s+/g, ' ').toLowerCase();
  if (!needle) return { count: 0, snippets: [] };
  const flat = String(body).replace(/\s+/g, ' ');
  const hay = flat.toLowerCase();
  const snippets = [];
  let count = 0;
  let last = -Infinity;
  for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + needle.length)) {
    count++;
    if (snippets.length < MAX_SNIPPETS_PER_PAGE && at - last > SNIPPET_RADIUS) {
      const from = Math.max(0, at - SNIPPET_RADIUS);
      const to = Math.min(flat.length, at + needle.length + SNIPPET_RADIUS);
      snippets.push(`${from > 0 ? '…' : ''}${flat.slice(from, to).trim()}${to < flat.length ? '…' : ''}`);
      last = at;
    }
  }
  return { count, snippets };
}

// -> { numPages, pages: [n…] (returned), text, truncated, next, hits? }
// Without `query`: the wanted pages, each under a "--- Page N of M ---" marker, up to maxChars.
// With `query`: only the pages (within the range) that contain it, with a snippet or two each.
function formatPages(texts, { pages: spec, query, maxChars = MAX_CHARS, noun = 'PDF' } = {}) {
  const total = texts.length;
  const wanted = parsePageRange(spec, total);
  if (!wanted.length) throw new PdfError(`This ${noun} has ${total} page${total === 1 ? '' : 's'}; that range has none.`);
  if (query !== undefined && query !== null && String(query).trim() !== '') {
    const hits = [];
    for (const n of wanted) {
      const found = findInPage(texts[n - 1], query);
      if (found.count) hits.push({ page: n, ...found });
    }
    const shown = hits.slice(0, MAX_HIT_PAGES);
    const lines = shown.map((h) => `Page ${h.page} (${h.count} match${h.count === 1 ? '' : 'es'}): ${h.snippets.join(' | ')}`);
    const searched = spec ? `pages ${String(spec).trim()}` : `all ${total} pages`;
    let text = hits.length
      ? `"${String(query).trim()}" found on ${hits.length} page${hits.length === 1 ? '' : 's'} (${hits.map((h) => h.page).slice(0, MAX_HIT_PAGES).join(', ')}${hits.length > MAX_HIT_PAGES ? ', …' : ''}), searched ${searched}:
${lines.join('\n')}`
      : `"${String(query).trim()}" was not found in ${searched}. ${texts.every((t) => !t) ? `This ${noun} has no extractable text${noun === 'PDF' ? ' (scanned?)' : ''}.` : 'Try a shorter or differently spelled query; text is matched case-insensitively.'}`;
    if (hits.length > MAX_HIT_PAGES) text += `
(${hits.length - MAX_HIT_PAGES} more pages match; narrow with pages:"${shown[shown.length - 1].page + 1}-".)`;
    return { numPages: total, pages: shown.map((h) => h.page), text, truncated: false, next: null, hits: hits.map((h) => ({ page: h.page, count: h.count })) };
  }
  const parts = [];
  const done = [];
  let used = 0;
  let truncated = false;
  let next = null;
  for (const n of wanted) {
    const block = pageBlock(n, total, texts[n - 1]);
    if (used + block.length > maxChars) {
      truncated = true;
      if (!done.length) { parts.push(`${block.slice(0, maxChars)}…`); done.push(n); next = wanted.find((p) => p > n) ?? null; }
      else next = n;
      break;
    }
    parts.push(block);
    done.push(n);
    used += block.length + 2;
  }
  return { numPages: total, pages: done, text: parts.join('\n\n'), truncated, next };
}

// The page the user has on screen and its neighbours, for a message that points at what is in front of them ("what is the answer for number 4"):
// a question that runs over a page break is still in the text, and a whole document is not sent for one page's question. The page on screen
// goes first and whole (cut only when it alone is over the budget), then the next page and the one before it, each whole or left out (a page
// cut in the middle is worse than none), up to maxChars of text. -> { numPages, current, pages: [n…] ascending, text, truncated }
const WINDOW_CHARS = 6000;
function windowAround(texts, current, { maxChars = WINDOW_CHARS, radius = 1 } = {}) {
  const total = texts.length;
  if (!total) throw new PdfError('No pages were found in this PDF.');
  const at = Math.min(total, Math.max(1, Math.floor(Number(current)) || 1));
  const order = [at];
  for (let d = 1; d <= radius; d++) { if (at + d <= total) order.push(at + d); if (at - d >= 1) order.push(at - d); }
  const picked = [];
  let used = 0;
  for (const n of order) {
    const block = pageBlock(n, total, texts[n - 1]);
    if (!picked.length) { picked.push([n, block.length > maxChars ? `${block.slice(0, maxChars)}…` : block]); used += Math.min(block.length, maxChars) + 2; continue; }
    if (used + block.length + 2 > maxChars) continue;
    picked.push([n, block]);
    used += block.length + 2;
  }
  picked.sort((a, b) => a[0] - b[0]);
  const pages = picked.map(([n]) => n);
  const truncated = pages.length < total;
  return { numPages: total, current: at, pages, text: picked.map(([, b]) => b).join('\n\n'), truncated };
}
// The page a PDF address asks for (#page=3, also inside a lumen-pdf viewer address's own fragment), or 0.
function pageFromAddress(address) {
  const m = /[#&]page=(\d{1,5})(?![\d])/i.exec(String(address || '').replace(/%23/gi, '#').replace(/%26/gi, '&').replace(/%3D/gi, '='));
  return m ? Number(m[1]) : 0;
}

const WHOLE_DOCUMENT = /\b(?:summari[sz]e|summary|overview|outline|tl;?dr|gist|whole|entire|all (?:of )?(?:the |its )?(?:pages|document|pdf|file|questions)|every (?:page|question)|table of contents|how many (?:pages|questions)|what(?:'s| is) (?:this|the) (?:pdf|document|file|paper|handout|exam|test|worksheet) about)\b/i;
// Does the message want the document as a whole (a summary, an overview, every question) rather than the part in front of the user?
const wantsWholeDocument = (text) => WHOLE_DOCUMENT.test(String(text ?? ''));

// The page range read_pdf was asked for: pages, else from:N as "N-" (a bad or missing from reads from page 1).
function pagesArg(input = {}) {
  const spec = input.pages;
  if (spec !== undefined && spec !== null && String(spec).trim() !== '') return String(spec);
  const from = Math.floor(Number(input.from));
  return Number.isFinite(from) && from > 1 ? `${from}-` : undefined;
}

// What the answer says about where it stopped, so the model asks for the rest instead of giving up:
// "Pages 1-4 of 6 shown. Call read_pdf again with from:5 for the rest." '' when the last page was shown (or for a query).
function continuation(out, { cut = false } = {}) {
  if (!out.pages.length || out.hits) return '';
  const last = out.pages[out.pages.length - 1];
  const next = out.next ?? (last < out.numPages ? last + 1 : null);
  if (!next) return '';
  const first = out.pages[0];
  return `Pages ${first === last ? first : `${first}-${last}`} of ${out.numPages} shown${cut ? ` (cut off at ${MAX_CHARS} characters)` : ''}. Call read_pdf again with from:${next} for the rest, or use query to find a page.`;
}

// [pdf text] Every page's text, from the small reader above, or from pdf.js (features/pdfjs-text.js, loaded only then) when the small one
// found next to nothing: fonts without a ToUnicode map read as "•" or empty, and the file looked like a scan.
async function readPages(buf) {
  let first = null;
  let error = null;
  try { first = extractPages(buf); } catch (err) { error = err; }
  if (first && first.some((p) => (String(p).match(/[\p{L}\p{N}]/gu) || []).length >= 40) && garbled(first) < 3) return first; // (the quick test: no module to load)
  return require('./pdfjs-text').betterPages(buf, first, error);
}

function extractPdfText(buf, opts = {}) {
  return formatPages(extractPages(buf), opts);
}

// Parsed pages are kept per PDF so a second read_pdf call (another range, a query) neither
// downloads nor parses again. Key: address without fragment, plus the file's size and mtime for
// local files so an edited file is re-read. Small LRU.
const PAGE_CACHE = new Map();
const PAGE_CACHE_MAX = 6;
function cacheGet(key) {
  const hit = PAGE_CACHE.get(key);
  if (hit) { PAGE_CACHE.delete(key); PAGE_CACHE.set(key, hit); }
  return hit;
}
function cachePut(key, texts) {
  PAGE_CACHE.set(key, texts);
  while (PAGE_CACHE.size > PAGE_CACHE_MAX) PAGE_CACHE.delete(PAGE_CACHE.keys().next().value);
}
async function fileStamp(url) {
  if (!/^file:/i.test(url)) return '';
  try { const st = await fs.promises.stat(fileURLToPath(url)); return `|${st.size}|${st.mtimeMs}`; } catch { return ''; }
}
async function loadPdfPages(session, url) {
  const key = pdfKey(url) + (await fileStamp(url));
  const cached = cacheGet(key);
  if (cached) return cached;
  const texts = await readPages(await loadPdfBytes(session, url));
  cachePut(key, texts);
  return texts;
}

// ---- what the approval card and result say about the file ----
// The file name only, never a folder: "report.pdf". Control characters removed, length capped.
function pdfName(url) {
  let name = '';
  try {
    const u = new URL(url);
    name = u.protocol === 'file:' ? path.basename(fileURLToPath(u)) : decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
  } catch {}
  name = name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80);
  return name || 'this PDF';
}
// The key a permission is remembered under: the address without query or fragment.
function pdfKey(url) {
  try { const u = new URL(url); u.hash = ''; u.search = ''; return u.href; } catch { return String(url || ''); }
}

// ---- per-chat permission ----
// `holder` is what lives as long as the chat (agent.js taintHolder: the chat's messages array, else
// the task scope or MCP session); `holder.pdfAllowed` remembers the PDFs the user allowed. `ask` shows
// the card ("Allow the AI to read <name>?") and resolves true or false. A denial is not remembered.
async function requirePdfPermission(holder, url, ask) {
  const key = pdfKey(url);
  const allowed = holder ? (holder.pdfAllowed ||= new Set()) : new Set();
  if (allowed.has(key)) return true;
  if (!(await ask(pdfName(url)))) return false;
  allowed.add(key);
  return true;
}

// The PDF's bytes: a local file read from disk, a web PDF fetched with the tab's session (its
// cookies, as the viewer did). Errors never carry the local path.
async function loadPdfBytes(session, url) {
  if (/^file:/i.test(url)) {
    try {
      const file = fileURLToPath(url);
      if ((await fs.promises.stat(file)).size > MAX_BYTES) throw new PdfError('This PDF is too large to read (over 50 MB).');
      return await fs.promises.readFile(file);
    } catch (err) {
      throw err instanceof PdfError ? err : new PdfError('The PDF file could not be read (it may have been moved or deleted).');
    }
  }
  const res = await session.fetch(url, { credentials: 'include', signal: AbortSignal.timeout(30000) }).catch(() => null);
  if (!res || !res.ok) throw new PdfError('The PDF could not be downloaded.');
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body || []) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new PdfError('This PDF is too large to read (over 50 MB).');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

module.exports = { parseCMap, decodeBytes, symbolize, garbled, pagesArg, continuation, READ_PDF_DESCRIPTION, READ_PDF_PROPERTIES, extractPdfText, extractPages, readPages, formatPages, windowAround, pageFromAddress, wantsWholeDocument, WINDOW_CHARS, findInPage, loadPdfPages, pageBlock, PAGE_CACHE, loadPdfBytes, parsePageRange, pdfName, pdfKey, requirePdfPermission, PdfError, MAX_BYTES, MAX_CHARS };
