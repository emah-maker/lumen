// How well searching saved memory by meaning does with the real word table (ai/memory-meaning.js): paraphrases found, and unrelated queries that
// bring something up, at the cut-off Lumen ships. Downloads nothing: give it a folder holding the two files MODEL names.
//   node --expose-gc scripts/measure/measure-memory-meaning.js <folder> [--list]
// Only what the word search misses counts: a query that shares a word with its note is left out. Each query runs against the notes of all sets.
//   dev: the formula was chosen on it. held: looked at after that; the cut-off was then set on dev and held together. fresh: written after the
//   cut-off was set. `none`: queries that no note is about (one whose subject a note does touch, like "favorite movie" with a note on cinema seats, was left out).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MODEL, CUT, createMemoryMeaning } = require('../../src/ai/memory-meaning');
const { createStaticEmbedder } = require('../../src/ai/static-embed');
const { createMemoryStore } = require('../../src/ai/memory');

const SETS = { // notes: [the note, ...queries that mean it]
  dev: {
    notes: [
      ["likes green tea", "what do I drink"],
      ["I'm vegetarian", "dinner recipe without meat"],
      ["Lives in Boston", "which city am I in"],
      ["Allergic to peanuts", "what food should I avoid"],
      ["Always give prices in euros", "what currency should I use"],
      ["Has a dog named Rex", "my pet"],
      ["Works as a nurse at a children's hospital", "what is my job"],
      ["Prefers window seats on flights", "where do I like to sit on a plane"],
      ["Is learning Spanish", "which foreign language am I studying"],
      ["Wife's name is Maria", "who am I married to"],
      ["Drives a 2015 Honda Civic", "what car do I have"],
      ["Plays the guitar on weekends", "musical instrument"],
      ["Runs three miles every morning", "exercise routine"],
      ["Prefers short answers without bullet points", "how should replies be formatted"],
      ["Birthday is on March 14", "when was I born"],
      ["Studies mechanical engineering at Northeastern", "which university do I attend"],
      ["Uses a MacBook Pro for work", "what computer do I own"],
      ["Is afraid of heights", "phobias"],
      ["Favorite color is teal", "which shade do I like best"],
      ["Goes to bed at 10 pm", "what time do I sleep"],
      ["Wears size 11 shoes", "footwear"],
      ["Has two kids, Leo and Ana", "my children"],
      ["Supports Arsenal", "football club"],
      ["Uses metric units", "miles or kilometers"],
      ["Takes the train to work", "how do I commute"],
      ["Can't eat gluten", "celiac bread"],
      ["Budget for the new laptop is 1500 dollars", "how much can I spend on a computer"],
      ["Reads mostly science fiction novels", "what books do I enjoy"],
      ["Prefers to be called Sam", "my nickname"],
      ["Has a meeting with the landlord every first Monday", "rent appointment"],
      ["Hates cilantro", "ingredients to leave out of a recipe", "disliked herbs"],
      ["Doesn't drink alcohol", "is wine ok for the party", "beverage preferences"],
      ["Has type 1 diabetes", "medical conditions", "health issues"],
      ["Mother lives in Chicago", "where are my parents", "family location"],
      ["Wants code examples in Python", "preferred programming language"],
      ["Vacation in Portugal planned for July", "upcoming trip", "summer holiday destination"],
      ["Rents a two-bedroom apartment", "housing situation", "home size"],
      ["Left-handed", "which hand do I write with"],
      ["Watches cooking shows", "television habits"],
      ["Allergic to penicillin", "drug allergies", "which antibiotics are safe"],
      ["Prefers aisle seats at the cinema", "theater seating"],
      ["Likes hiking in the mountains", "outdoor hobbies"],
      ["Thesis is about battery cooling", "research topic"],
      ["Boss is called Priya", "who is my manager"],
      ["Always reply in German", "which language to answer in"],
    ],
    none: ["how tall is the Eiffel Tower", "fix the null pointer bug in this function", "weather forecast tomorrow", "tax deduction rules for small business", "summarize this article", "who won the 1998 election", "photosynthesis", "convert this PDF to Word", "my wifi password", "blood type", "passport number", "insurance policy", "gym membership", "translate this paragraph into French", "quantum entanglement", "best way to remove a stain from carpet", "stock price of Nvidia", "how do volcanoes erupt", "write a cover letter", "git rebase conflict", "history of the Roman empire", "mortgage interest rate", "phone number of my dentist", "what is my zodiac symbol tattoo", "religion", "swimming pool cleaning", "printer driver", "javascript closures", "how to boil an egg", "population of Canada", "define entropy", "flight status UA 231", "resize an image", "capital of Mongolia", "explain the theory of relativity", "newest iPhone release date", "solve this integral", "how to tie a tie", "lyrics to a song", "electricity bill total", "download link for the driver"],
  },
  held: {
    notes: [
      ["Lactose intolerant", "can I have milk", "dairy"],
      ["Favourite cuisine is Thai", "what kind of restaurants do I like", "favorite food"],
      ["Has a cat called Luna", "what animals live with me", "kitten name"],
      ["Plays tennis every Saturday", "sports I do", "weekend activities"],
      ["Works from home on Fridays", "remote work days", "office schedule"],
      ["Took the bar exam in 2022", "am I a lawyer"],
      ["Owns a Pixel 9", "which phone do I use", "smartphone model"],
      ["Is colorblind", "vision problems"],
      ["Grew up in Ohio", "childhood home", "where am I originally from"],
      ["Sister is getting married in June", "family wedding", "sibling"],
      ["Wants dates written day first", "date format"],
      ["Coffee gives him headaches", "caffeine", "what causes my migraines"],
      ["Saving up for a house", "financial goals", "down payment"],
      ["Rides a bicycle to campus", "how do I get to school"],
      ["Listens to jazz while studying", "favorite music", "what songs should play"],
      ["Uses Windows 11", "operating system", "what OS do I run"],
      ["Shirt size is medium", "clothing measurements", "t-shirt"],
      ["Has a peanut-free kitchen because of her son", "is there a nut allergy in the household"],
      ["Dentist is Dr. Lee", "who takes care of my teeth"],
      ["Trains for a marathon in October", "running goals", "upcoming race"],
      ["Prefers formal tone in emails", "how should my messages sound", "writing style"],
      ["Doesn't like spicy dishes", "hot sauce", "how much chili"],
      ["Speaks French and Arabic", "languages I know"],
      ["Graduates in May 2027", "when do I finish college"],
      ["Hates being called buddy", "how to address me"],
    ],
    none: ["boiling point of mercury", "sort an array in C", "who painted the Mona Lisa", "compare these two contracts", "nearest gas station", "what does HTTP 404 mean", "how do airplanes fly", "rewrite this sentence", "box office last weekend", "plant tomatoes", "French revolution causes", "unit test for the parser", "currency of Japan", "remove duplicates in Excel", "lawn mower repair", "is this email a scam", "GDP of Brazil", "make a slide deck", "chess opening theory", "definition of irony", "time zone in Tokyo", "order status", "how to change a tire", "world cup 1990 winner", "DNA replication", "click the submit button", "compress a video", "news today", "calculate 18% of 240", "vaccine side effects", "driving license number", "credit score", "hair color", "voting registration", "lottery numbers", "bus timetable", "what is my IP address", "knitting pattern"],
  },
  fresh: {
    notes: [
      ["Takes his coffee black", "hot beverages", "milk or sugar"],
      ["Son Theo starts kindergarten in September", "when does my kid begin school"],
      ["Keeps kosher", "religious dietary rules", "can I eat pork"],
      ["Has asthma", "breathing trouble", "lung disease"],
      ["Flies out of Logan airport", "departure airport"],
      ["Plays chess online", "board games"],
      ["Runs a small bakery", "my business", "what company do I own"],
      ["Prefers dark mode", "screen theme"],
      ["Owns an electric car", "do I need gasoline", "vehicle type"],
      ["Is saving 300 dollars a month", "monthly savings"],
      ["Loves Korean dramas", "shows to watch tonight"],
      ["Has trouble sleeping", "insomnia"],
      ["Is moving to Seattle next year", "relocation plans"],
      ["Collects vinyl records", "my collection", "albums"],
      ["Prefers to be contacted by email", "best way to reach me"],
    ],
    none: ["Pythagorean theorem", "translate hello to Korean script", "open a new tab", "when was the printing press invented", "rename this file", "what is a black hole", "shipping label", "jazz chord progressions", "password reset", "moon landing", "how many ounces in a pound", "summarise the thread", "CSS grid layout", "lemon tree pruning", "recent earthquakes", "who is the prime minister of Spain", "crossword answer", "merge two PDFs", "screenshot this page", "speed of light"],
  },
};

(async () => {
  const dir = process.argv[2];
  if (!dir) { console.error('usage: measure-memory-meaning.js <folder with model.safetensors and tokenizer.json> [--list]'); process.exit(2); }
  const list = process.argv.includes('--list');
  // Through the real pieces: the "download" serves the folder's files, which the pinned hashes check.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-meaning-'));
  const plain = { encrypt: (t) => t, decrypt: (t) => t };
  const meaning = createMemoryMeaning({ dir: tmp, on: () => true, fetchImpl: async (url) => new Response(fs.readFileSync(path.join(dir, path.basename(url)))) });
  if (!(await meaning.prepare())) throw new Error('the files are not the pinned ones');
  let n = 0;
  const store = createMemoryStore({ file: path.join(tmp, 'memory.json'), ...plain, meaning, now: () => ++n });
  for (const s of Object.values(SETS)) for (const [text] of s.notes) store.add({ text });
  global.gc?.();
  const before = process.memoryUsage().rss;
  let t = performance.now();
  await store.recall('what do I drink');
  const first = performance.now() - t;
  global.gc?.();
  console.log(`first search ${first.toFixed(0)} ms (reads, checks and loads the table), memory +${((process.memoryUsage().rss - before) / 1e6).toFixed(0)} MB`);
  t = performance.now();
  for (let i = 0; i < 20; i++) await store.recall('which antibiotics are safe for me');
  console.log(`then ${((performance.now() - t) / 20).toFixed(1)} ms a search over ${store.list().length} notes; "what do I drink" -> ${(await store.recall('what do I drink')).map((e) => e.text).join(' | ') || 'nothing'}`);

  const near = createStaticEmbedder({ model: fs.readFileSync(path.join(dir, MODEL.files.model.name)), tokenizer: fs.readFileSync(path.join(dir, MODEL.files.tokenizer.name)) });
  const byWords = (q) => new Set(store.search(q, { max: 1000 }).map((e) => e.text));
  for (const [name, s] of Object.entries(SETS)) {
    const asked = s.notes.flatMap(([text, ...qs]) => qs.map((q) => ({ q, text }))).filter((x) => !byWords(x.q).has(x.text));
    let found = 0;
    for (const { q, text } of asked) {
      const hit = (await store.recall(q, { max: 1000 })).some((e) => e.text === text);
      if (hit) found++;
      if (list) console.log(`  ${hit ? 'found ' : 'missed'} ${(near.compare(q)?.(text) ?? 0).toFixed(2)}  ${q} -> ${text}`);
    }
    let wrong = 0;
    for (const q of s.none) {
      const words = byWords(q);
      const extra = (await store.recall(q, { max: 1000 })).filter((e) => !words.has(e.text));
      if (extra.length) { wrong++; if (list) console.log(`  noise   ${q} -> ${extra.map((e) => e.text).join(' | ')}`); }
    }
    console.log(`${name.padEnd(5)} found ${found} of ${asked.length} paraphrases the word search misses (${asked.length ? Math.round((found * 100) / asked.length) : 0}%); ${wrong} of ${s.none.length} unrelated queries brought something up. Cut-off ${CUT}`);
  }
  meaning.unload();
  fs.rmSync(tmp, { recursive: true, force: true });
})().catch((err) => { console.error(err); process.exit(1); });
