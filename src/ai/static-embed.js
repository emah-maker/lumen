// A static embedding model (the Model2Vec family) in plain JavaScript: text in, a vector for its meaning out. The model is a table with
// one row per word piece; a text's vector is the average of its pieces' rows, scaled to length 1, so there is no neural network to run, no native addon
// and nothing that differs between Windows, macOS and Linux. ai/memory-meaning.js downloads the two files and uses this.
//
// tokenizer.json: Hugging Face's format, a BERT WordPiece one (BertNormalizer, BertPreTokenizer). model.safetensors: an 8-byte length, a JSON
// header, then the raw little-endian float32 table under the name `embeddings`. Both are checked here: anything else throws.
// test/units/memory-meaning-units.js runs it on a small table of its own.

const MAX_WORD = 100; // characters: a longer "word" is unknown (the tokenizer's max_input_chars_per_word)

// BertNormalizer: control characters go, any space is a space, CJK characters stand alone, lower case, accents off.
const CJK = /[\u4e00-\u9fff\u3400-\u4dbf\u{20000}-\u{2a6df}\u{2a700}-\u{2ceaf}\uf900-\ufaff\u{2f800}-\u{2fa1f}]/gu;
const normalize = (text) => String(text ?? '')
  .replace(/[\t\n\r]/g, ' ').replace(/[\p{C}\ufffd]/gu, '').replace(/\p{White_Space}/gu, ' ')
  .replace(CJK, ' $& ').normalize('NFD').replace(/\p{Mn}/gu, '').toLowerCase();
// BertPreTokenizer: words between spaces, each punctuation mark on its own (every ASCII symbol counts as one).
const split = (text) => text.match(/[!-/:-@[-`{-~\p{P}]|[^\s!-/:-@[-`{-~\p{P}]+/gu) || [];

function readTokenizer(json) {
  const t = JSON.parse(json);
  const m = t?.model;
  if (m?.type !== 'WordPiece' || !m.vocab || t.normalizer?.type !== 'BertNormalizer' || t.normalizer.lowercase !== true) throw new Error('not a WordPiece tokenizer');
  const prefix = m.continuing_subword_prefix || '##';
  const vocab = new Map(Object.entries(m.vocab));
  // The ids of a text's word pieces, longest first. A word that can't be pieced together is left out (the model skips unknown ones).
  // Pieces of one letter. An alphabet the model never learned (Cyrillic, kana) comes apart into them, and any two texts in it look alike.
  const letters = new Set();
  for (const [piece, id] of vocab) if (/^\p{L}$/u.test(piece.startsWith(prefix) ? piece.slice(prefix.length) : piece)) letters.add(id);
  const ids = (text) => {
    const out = [];
    for (const word of split(normalize(text))) {
      const chars = [...word];
      if (chars.length > MAX_WORD) continue;
      const mine = [];
      for (let at = 0; at < chars.length;) {
        let end = chars.length;
        let id;
        while (end > at && (id = vocab.get((at ? prefix : '') + chars.slice(at, end).join(''))) === undefined) end--;
        if (id === undefined) { mine.length = 0; break; }
        mine.push(id);
        at = end;
      }
      out.push(...mine);
    }
    return out;
  };
  return { ids, letters };
}

function readTable(buf) {
  const head = Number(buf.readBigUInt64LE(0));
  if (!(head > 0 && head < 1e6)) throw new Error('not a safetensors file');
  const e = JSON.parse(buf.toString('utf8', 8, 8 + head)).embeddings;
  const [rows, dim] = e?.shape || [];
  const [from, to] = e?.data_offsets || [];
  if (e?.dtype !== 'F32' || !(rows > 0 && dim > 0) || to - from !== rows * dim * 4 || 8 + head + to > buf.length) throw new Error('not a float32 embedding table');
  const start = buf.byteOffset + 8 + head + from;
  const table = start % 4 ? new Float32Array(buf.buffer.slice(start, start + to - from)) : new Float32Array(buf.buffer, start, rows * dim); // (a float array must start on a multiple of 4)
  return { table, rows, dim };
}

// { dim, embed(text), compare(query) }.
// embed(text): the model's own vector (length 1), or null when no word of it is known.
// compare(query) -> (text) => how close the text's meaning is, about 0 (nothing in common) to 1, or null when the query has no known word.
//   A row is longer the rarer and more telling its word is ("tea" 93, "what" 28, "the" 2), so each piece counts by its row's squared length:
//   the "what do I" of a question hardly weighs. The score is the mean of two: the angle between the two averages, and, over the query's
//   pieces, how near each one's closest piece in the text is. A short note says one thing in few words, and there the pair finds more than
//   either alone (docs/memory.md has the measurements).
function createStaticEmbedder({ model, tokenizer }) {
  const { ids, letters } = readTokenizer(tokenizer);
  const { table, rows, dim } = readTable(model);
  const lengths = new Float32Array(rows);
  for (let r = 0, at = 0; r < rows; r++, at += dim) {
    let s = 0;
    for (let i = 0; i < dim; i++) s += table[at + i] * table[at + i];
    lengths[r] = Math.sqrt(s);
  }
  const known = (text) => ids(text).filter((id) => id < rows && lengths[id] > 0 && !letters.has(id));
  const unit = (v) => { const len = Math.sqrt(dot(v, v)); if (!len) return null; for (let i = 0; i < v.length; i++) v[i] /= len; return v; };
  const average = (list, weight) => {
    const v = new Float32Array(dim);
    for (const id of list) for (let i = 0, at = id * dim, w = weight(id); i < dim; i++) v[i] += table[at + i] * w;
    return unit(v);
  };
  const byLength = (id) => lengths[id]; // (the row carries its length once already: squared in all)
  const embed = (text) => average(ids(text).filter((id) => id < rows), () => 1);
  function compare(query) {
    const mine = known(query);
    const q = average(mine, byLength);
    if (!q) return null;
    const total = mine.reduce((n, id) => n + lengths[id] * lengths[id], 0);
    return (text) => {
      const theirs = known(text);
      const v = average(theirs, byLength);
      if (!v) return 0;
      let near = 0;
      for (const a of mine) {
        let best = -1;
        for (const b of theirs) {
          let s = 0;
          for (let i = 0, x = a * dim, y = b * dim; i < dim; i++) s += table[x + i] * table[y + i];
          s /= lengths[a] * lengths[b];
          if (s > best) best = s;
        }
        near += best * lengths[a] * lengths[a];
      }
      return (dot(q, v) + near / total) / 2;
    };
  }
  return { dim, embed, compare };
}
function dot(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }

module.exports = { createStaticEmbedder };
