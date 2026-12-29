// [memory by meaning] Searching saved memory by meaning (ai/memory-meaning.js, ai/static-embed.js, recall() in ai/memory.js).
// Plain Node: no Electron, no network. The word table is a small one of the suite's own (test/helpers/memory-table.js); the real one is measured with
// scripts/measure/measure-memory-meaning.js.
require('../helpers/_tmp-cleanup'); // removes the temp folders this suite makes when it exits, pass or fail
const fs = require('fs');
const os = require('os');
const path = require('path');
const M = require('../../src/ai/memory');
const { createMemoryMeaning, MODEL, MAX_HITS } = require('../../src/ai/memory-meaning');
const { createStaticEmbedder } = require('../../src/ai/static-embed');
const { memoryTable } = require('../helpers/memory-table');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
const throws = (fn) => { try { fn(); return false; } catch { return true; } };
const table = memoryTable();
const model = { folder: table.folder, files: table.files, url: (name) => `https://models.test/${name}` };
const bytesOf = (url) => (url.endsWith('tokenizer.json') ? table.tokenizer : table.model);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-meaning-'));
const keychain = { encrypt: (text) => `K:${Buffer.from(text).toString('base64')}`, decrypt: (enc) => Buffer.from(enc.slice(2), 'base64').toString() };
const filesUnder = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));

// A profile folder, the meaning part over it, and a memory store using it. serve(url) -> Buffer | Response | Promise.
function setup({ on = true, serve = bytesOf, ...extra } = {}) {
  const dir = tmp();
  const state = { on, asked: [], clock: 1000 };
  const fetchImpl = async (url, init) => { state.asked.push({ url, init }); const r = await serve(url, init); return Buffer.isBuffer(r) ? new Response(r) : r; };
  const meaning = createMemoryMeaning({ dir: path.join(dir, 'memory-search'), on: () => state.on, fetchImpl, model, now: () => state.clock, ...extra });
  const store = M.createMemoryStore({ file: path.join(dir, 'memory.json'), ...keychain, meaning });
  const texts = async (query, opts) => (await store.recall(query, opts)).map((e) => e.text);
  const tool = (query, project = null) => M.runTool({ action: 'search', query }, { store, project });
  return { dir, state, meaning, store, texts, tool };
}
const P1 = 'a'.repeat(16);
const P2 = 'b'.repeat(16);

(async () => {
  // ---- the embedder
  {
    const e = createStaticEmbedder(table);
    const near = e.compare('What do I DRINK?');
    check('embedder: a paraphrase scores high, another subject low', near('likes green tea') > 0.6 && near('has a dog') < 0.2 && near('lives Boston') < 0.2, [near('likes green tea'), near('has a dog'), near('lives Boston')].join());
    check('embedder: accents, case and punctuation do not matter', JSON.stringify(e.embed('Téa!')) === JSON.stringify(e.embed('tea')) && e.compare('teas')('tea') > 0.9);
    check('embedder: words it does not know give no comparison', e.compare('qwxz') === null && e.embed('qwxz') === null && e.compare('') === null && near('qwxz') === 0);
    check('embedder: an alphabet known only letter by letter is not compared (any two texts in it would match)', e.compare('\u0447\u0430\u0439') === null);
    const odd = Buffer.concat([Buffer.alloc(1), table.model]).subarray(1); // (a buffer that starts off a multiple of 4)
    check('embedder: the table reads the same wherever its bytes start', createStaticEmbedder({ model: odd, tokenizer: table.tokenizer }).compare('drink')('tea') === e.compare('drink')('tea'));
    check('embedder: a file that is something else is refused', throws(() => createStaticEmbedder({ model: Buffer.from('<html>not a model</html>'), tokenizer: table.tokenizer })) && throws(() => createStaticEmbedder({ model: table.model, tokenizer: '{"model":{"type":"BPE"}}' })) && throws(() => createStaticEmbedder({ model: table.model.subarray(0, 200), tokenizer: table.tokenizer })));
  }

  // ---- the user's example, through the tool
  {
    const t = setup();
    const tea = t.store.add({ text: 'likes green tea' }).entry;
    t.store.add({ text: 'Has a dog' });
    t.store.add({ text: 'Lives in Boston' });
    check('download: starts with the first save, from the pinned addresses, and says nothing about the note', await t.meaning.prepare() && t.state.asked.length === 2 && t.state.asked.every((a) => /^https:\/\/models\.test\/(model\.safetensors|tokenizer\.json)$/.test(a.url) && !a.init.body && !a.init.headers), JSON.stringify(t.state.asked));
    check('download: nothing is loaded until a search needs it', !t.meaning.loaded());
    const found = await t.tool('what do I drink');
    check('"what do I drink" finds "likes green tea", and only it', found === `Close in meaning only (may be about something else; use one only if it fits):\n[${tea.id}] (note) likes green tea`, found);
    check('an unrelated query finds nothing', (await t.tool('tax law')) === 'No saved memory matches.' && (await t.tool('qwxz')) === 'No saved memory matches.');
    check('no query lists everything, without comparing', (await t.tool('')).split('\n').length === 3);
    const asked = t.state.asked.length;
    await t.tool('my pet');
    check('the files are downloaded once', t.state.asked.length === asked && t.meaning.loaded());

    // stale notes
    t.store.update(tea.id, { text: 'likes law' });
    check('an edited note is compared by its new text', !(await t.texts('what do I drink')).length);
    const juice = t.store.add({ text: 'Juice' });
    check('a new note is found at once', (await t.texts('what do I drink')).join() === 'Juice');
    t.store.forget(juice.entry.id);
    check('a forgotten note is not found', !(await t.texts('what do I drink')).length);

    // on disk
    const model2 = Object.values(table.files).map((f) => f.name);
    const other = filesUnder(t.dir).filter((f) => !model2.includes(path.basename(f)));
    check('disk: only the model files and the encrypted memory.json, with no vector in it', other.length === 1 && path.basename(other[0]) === 'memory.json' && !/tea|dog|Boston|vector/i.test(fs.readFileSync(other[0], 'utf8')) && Object.keys(JSON.parse(keychain.decrypt(JSON.parse(fs.readFileSync(other[0], 'utf8')).enc)).entries[0]).join() === 'id,text,kind,source,created,updated', other.join());
  }

  // ---- words and meaning together
  {
    const t = setup();
    await t.meaning.prepare();
    t.store.add({ text: 'Tea at four' });
    t.store.add({ text: 'Keeps juice in the car' });
    check('a word hit comes first, then what only the meaning finds', (await t.texts('tea')).join('|') === 'Tea at four|Keeps juice in the car', await t.texts('tea'));
    check('the AI is told which ones only the meaning found', /^\[\w+\] \(note\) Tea at four\nClose in meaning only \([^\n]*\):\n\[\w+\] \(note\) Keeps juice in the car$/.test(await t.tool('tea')) && !/Close in meaning/.test(await t.tool('four')), await t.tool('tea'));
    for (let i = 0; i < 24; i++) t.store.add({ text: `drink${i} qwxz${i}` });
    const words = t.store.search('drink', { max: 20 }).map((e) => e.id);
    const both = (await t.store.recall('drink', { max: 20 })).map((e) => e.id);
    check('every word hit stays, in its order; the meaning hits come on top', words.length === 20 && both.slice(0, 20).join() === words.join() && both.length === 22, both.length);
    for (let i = 0; i < 9; i++) t.store.add({ text: `Juice qwxz${i} zxq${i}` });
    check(`at most ${MAX_HITS} notes by meaning alone`, (await t.texts('drink')).length === 10 + MAX_HITS);
  }

  // ---- projects
  {
    const t = setup();
    await t.meaning.prepare();
    t.store.add({ text: 'Juice for the demo', project: P1 });
    t.store.add({ text: 'Green tea' });
    check('project: its notes are found in its chats only; general ones everywhere', (await t.texts('what do I drink', { project: P1 })).length === 2 && (await t.texts('what do I drink', { project: P2 })).join() === 'Green tea' && !/Juice/.test(await t.tool('what do I drink')));
  }

  // ---- every way it can be missing: the word search, the same shape, no error
  const words = async (label, t, { asks } = {}) => {
    if (!t.store.list().length) { t.store.add({ text: 'likes green tea' }); }
    const hit = await t.tool('green');
    const none = await t.tool('what do I drink');
    check(`fallback: ${label}: words still search, no error`, /^\[[a-f0-9]{8}\] \(note\) likes green tea$/.test(hit) && none === 'No saved memory matches.' && (asks === undefined || t.state.asked.length === asks), `${hit} / ${none} / ${t.state.asked.length}`);
  };
  {
    const off = setup({ on: false });
    await words('Memory off', off, { asks: 0 });
    check('off: no folder, no load', !(await off.meaning.prepare()) && !fs.existsSync(path.join(off.dir, 'memory-search')) && !off.meaning.loaded());

    let release;
    const slow = setup({ serve: () => new Promise((resolve) => { release = resolve; }) });
    slow.meaning.prepare();
    while (!release) await new Promise((r) => { setTimeout(r, 5); });
    await words('still downloading', slow, { asks: 1 });
    release(new Response('', { status: 503 }));
    await slow.meaning.prepare();

    const offline = setup({ serve: () => { throw new Error('offline'); } });
    await offline.meaning.prepare();
    await words('offline', offline, { asks: 1 });
    offline.state.clock += 31 * 60 * 1000;
    await offline.tool('drink');
    await offline.meaning.prepare();
    check('a failed download is tried again later, not at each search', offline.state.asked.length === 2, offline.state.asked.length);

    const bad = Buffer.from(table.model);
    bad[bad.length - 1] ^= 1;
    const wrong = setup({ serve: (url) => (url.endsWith('.json') ? table.tokenizer : bad) });
    check('checksum: a file that differs by one bit is refused and nothing of it is kept', !(await wrong.meaning.prepare()) && !wrong.meaning.installed() && !filesUnder(path.join(wrong.dir, 'memory-search')).length);
    await words('checksum mismatch', wrong, { asks: 1 });
    wrong.state.clock += 24 * 60 * 60 * 1000;
    await words('checksum mismatch, a day later (not asked for again in this run)', wrong, { asks: 1 });

    const big = setup({ serve: () => new Response(Buffer.concat([table.model, Buffer.alloc(9)])) });
    await big.meaning.prepare();
    await words('a larger file than expected', big);
    const cut = setup({ serve: (url) => new Response(bytesOf(url).subarray(0, 50)) });
    await cut.meaning.prepare();
    await words('a cut-off file', cut);
    const stalled = setup({ stallMs: 20, serve: (_url, init) => new Promise((_r, reject) => { init.signal.addEventListener('abort', () => reject(new Error('aborted'))); }) });
    const alive = setTimeout(() => {}, 5000); // (the stall timer alone may not hold the process)
    check('a download that stalls is dropped', !(await stalled.meaning.prepare()));
    clearTimeout(alive);
    await words('a stalled download', stalled);

    const damaged = setup();
    await damaged.meaning.prepare();
    fs.writeFileSync(path.join(damaged.dir, 'memory-search', table.folder, 'model.safetensors'), bad); // the right size, other bytes
    await words('damaged on disk since', damaged);
    check('damaged: the files are removed, to be downloaded again', !damaged.meaning.installed());

    const broken = setup({ read: () => Promise.reject(new Error('EACCES')) });
    await broken.meaning.prepare();
    await words('files that cannot be read', broken);
    const never = setup({ waitMs: 20, read: () => new Promise((r) => { setTimeout(() => r(table.model), 300); }) });
    await never.meaning.prepare();
    await words('a load that takes too long', never);
    const plain = M.createMemoryStore({ file: path.join(tmp(), 'memory.json'), ...keychain });
    plain.add({ text: 'likes green tea' });
    check('fallback: a store with no meaning part', (await plain.recall('green')).length === 1 && !(await plain.recall('what do I drink')).length);
    const crash = M.createMemoryStore({ file: path.join(tmp(), 'memory.json'), ...keychain, meaning: { prepare() {}, matcher: async () => () => { throw new Error('x'); } } });
    crash.add({ text: 'likes green tea' });
    check('fallback: a comparison that throws', (await crash.recall('green')).length === 1);
  }

  // ---- turned off after use, and idle
  {
    const t = setup({ idleMs: 30 });
    await t.meaning.prepare();
    t.store.add({ text: 'Green tea' });
    await t.texts('what do I drink');
    check('idle: the table is loaded, then let go', t.meaning.loaded() && await new Promise((r) => { setTimeout(() => r(!t.meaning.loaded()), 150); }));
    check('idle: the next search loads it again', (await t.texts('what do I drink')).length === 1);
    t.state.on = false;
    check('off: turning Memory off lets the table go and searches words', !(await t.texts('what do I drink')).length && !t.meaning.loaded());
  }

  // ---- a file that can't be read is still never written over
  {
    const dir = tmp();
    const file = path.join(dir, 'memory.json');
    fs.writeFileSync(file, '{"enc":"other keys"}');
    const s = M.createMemoryStore({ file, encrypt: keychain.encrypt, decrypt: () => { throw new Error('other keys'); }, meaning: { prepare() {}, matcher: async () => () => [] } });
    check('unreadable: a search finds nothing and leaves the file', !(await s.recall('tea')).length && s.readOnly && fs.readFileSync(file, 'utf8') === '{"enc":"other keys"}');
  }

  // ---- the pins and the wiring
  {
    const src = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
    check('pins: a fixed revision over https, with sizes and hashes', Object.values(MODEL.files).every((f) => f.size > 0 && /^[0-9a-f]{64}$/.test(f.sha256) && /^https:\/\/huggingface\.co\/minishlab\/potion-base-4M\/resolve\/[0-9a-f]{40}\//.test(MODEL.url(f.name))));
    check('wiring: main loads it lazily, only with Memory on', /const memoryMeaning = lazy\(/.test(src('src/main.js')) && /matcher: async \(\) => \(memoryOn\(\) \? memoryMeaning\.matcher\(\) : null\)/.test(src('src/main.js')));
    check('wiring: background tasks search the same way and get nothing that writes', /store: \(\) => \(\{ recall: deps\.memory\.recall \}\)/.test(src('src/features/background-runner.js')));
  }

  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
