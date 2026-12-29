// A word table small enough for a test, in the two files ai/memory-meaning.js downloads (tokenizer.json, model.safetensors): each word has a
// direction for what it is about, and a length for how telling it is. No network and nothing of the real model.
const crypto = require('crypto');

const DIM = 5; // drinks, animals, places, rules, and the small words every sentence has
const WORDS = {
  '[PAD]': [0, 0, 0, 0, 0], '[UNK]': [0, 0, 0, 0, 0],
  what: [0, 0, 0, 0, 1], do: [0, 0, 0, 0, 1], i: [0, 0, 0, 0, 1], the: [0, 0, 0, 0, 1], a: [0, 0, 0, 0, 1],
  drink: [9, 0, 0, 0, 1], tea: [9, 0, 0, 0, 0], green: [4, 0, 1, 0, 1], likes: [1, 1, 1, 0, 2], juice: [8, 0, 0, 0, 0],
  pet: [0, 9, 0, 0, 1], dog: [0, 9, 0, 0, 0], rex: [0, 5, 0, 0, 1], has: [0, 0, 0, 0, 2],
  city: [0, 0, 9, 0, 1], boston: [0, 0, 9, 0, 0], lives: [0, 1, 4, 0, 1],
  tax: [0, 0, 0, 9, 0], law: [0, 0, 0, 9, 0], '##s': [0, 0, 0, 0, 1], '\u0447': [0, 0, 0, 0, 5], '##\u0430': [0, 0, 0, 0, 5], '##\u0439': [0, 0, 0, 0, 5],
};

function memoryTable() {
  const words = Object.keys(WORDS);
  const vocab = Object.fromEntries(words.map((w, i) => [w, i]));
  const tokenizer = Buffer.from(JSON.stringify({ normalizer: { type: 'BertNormalizer', lowercase: true }, pre_tokenizer: { type: 'BertPreTokenizer' }, model: { type: 'WordPiece', unk_token: '[UNK]', continuing_subword_prefix: '##', max_input_chars_per_word: 100, vocab } }));
  const table = Buffer.from(Float32Array.from(words.flatMap((w) => WORDS[w])).buffer);
  const head = Buffer.from(JSON.stringify({ embeddings: { dtype: 'F32', shape: [words.length, DIM], data_offsets: [0, table.length] } }));
  const size = Buffer.alloc(8);
  size.writeBigUInt64LE(BigInt(head.length));
  const model = Buffer.concat([size, head, table]);
  const file = (name, buf) => ({ name, size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex') });
  return { model, tokenizer, folder: 'test-table', files: { model: file('model.safetensors', model), tokenizer: file('tokenizer.json', tokenizer) } };
}

module.exports = { memoryTable };
