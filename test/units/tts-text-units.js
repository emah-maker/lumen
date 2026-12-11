// What a voice says (src/ai/tts-text.js), pure Node: markdown and clutter out of text, the words of a reply's DOM (code, buttons, citation
// chips and the formula's drawn copy left out), TeX read aloud, and the pieces the text is cut into (a short first one).
const T = require('../../src/ai/tts-text');

let failures = 0;
const check = (label, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 600)}`}`);
};

// A small DOM: just what nodeText reads (nodeType, tagName, className, getAttribute, childNodes, textContent), built from a tiny HTML subset.
function parse(html) {
  const root = { nodeType: 1, tagName: 'DIV', className: '', attrs: {}, childNodes: [], getAttribute: () => null };
  const stack = [root];
  const re = /<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>|([^<]+)/g;
  const VOID = new Set(['br', 'hr', 'img']);
  let m;
  const textOf = (n) => (n.nodeType === 3 ? n.nodeValue : n.childNodes.map(textOf).join(''));
  const attach = (n) => { Object.defineProperty(n, 'textContent', { get: () => textOf(n) }); };
  while ((m = re.exec(html))) {
    const top = stack[stack.length - 1];
    if (m[5] != null) { top.childNodes.push({ nodeType: 3, nodeValue: m[5].replace(/&amp;/g, '&') }); continue; }
    const [, close, tag, rest, selfClose] = m;
    if (close) { if (stack.length > 1) stack.pop(); continue; }
    const attrs = {};
    for (const a of rest.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attrs[a[1]] = a[2] ?? '';
    const node = { nodeType: 1, tagName: tag.toUpperCase(), className: attrs.class || '', childNodes: [], getAttribute: (k) => (k in attrs ? attrs[k] : null) };
    attach(node);
    top.childNodes.push(node);
    if (!selfClose && !VOID.has(tag.toLowerCase())) stack.push(node);
  }
  attach(root);
  return root;
}

// ---- speakable: clutter out of a string
check('markdown marks go, the words stay', T.speakable('# Title\n\nSome **bold** and _soft_ and ~~struck~~ text.') === 'Title.\nSome bold and soft and struck text.', JSON.stringify(T.speakable('# Title\n\nSome **bold** and _soft_ and ~~struck~~ text.')));
check('a code fence is dropped, and so is one that never closes', T.speakable('Run it:\n```bash\nnpm install\n```\nDone.') === 'Run it:\nDone.' && T.speakable('Here:\n```js\nconst a = 1;') === 'Here:', JSON.stringify(T.speakable('Run it:\n```bash\nnpm install\n```\nDone.')));
check('inline code keeps its words, without the backticks', T.speakable('Use `npm test` now.') === 'Use npm test now.');
check('URLs, links and images: bare URLs and images go, a link keeps its words', T.speakable('See https://example.com/a?b=1 and [the docs](https://x.dev/y) ![logo](a.png) www.site.org now.') === 'See and the docs now.', T.speakable('See https://example.com/a?b=1 and [the docs](https://x.dev/y) ![logo](a.png) www.site.org now.'));
check('citations like [1], [2, 3] and [^4] go', T.speakable('It rose 4% [1]. Then fell [2, 3][^4].') === 'It rose 4%. Then fell.', T.speakable('It rose 4% [1]. Then fell [2, 3][^4].'));
check('list items and headings each end a sentence', T.speakable('Groceries\n- apples\n- 3 oranges\n1. pears') === 'Groceries.\napples.\n3 oranges.\npears.', JSON.stringify(T.speakable('Groceries\n- apples\n- 3 oranges\n1. pears')));
const table = ['| a | b |', '|---|---|', '| 1 | 2 |', '', '---', 'End'].join('\n');
check('table borders and rules go, the cells stay', T.speakable(table) === 'a, b.\n1, 2.\nEnd.', JSON.stringify(T.speakable(table)));
check('emoji, zero-width marks and non-breaking spaces go', T.speakable(`Great job ${String.fromCodePoint(0x1f389)}${String.fromCharCode(0x200b)} done${String.fromCharCode(0xa0)}now`) === 'Great job done now.');
check('an empty or symbol-only line is dropped', T.speakable('***\n\n.\nWords here') === 'Words here.', JSON.stringify(T.speakable('***\n\n.\nWords here')));
check('html tags in text go', T.speakable('Hello <b>there</b> <script>alert(1)</script>friend') === 'Hello there friend.', T.speakable('Hello <b>there</b> <script>alert(1)</script>friend'));

// ---- TeX
check('a fraction, a power and a square root are said as words', T.texToSpeech(String.raw`\frac{a+b}{2} = x^2 \times \sqrt{y}`) === 'a plus b over 2 equals x squared times the square root of y', T.texToSpeech(String.raw`\frac{a+b}{2} = x^2 \times \sqrt{y}`));
check('greek letters, subscripts and \\text are said as words', T.texToSpeech(String.raw`\alpha_{i} \leq \pi r^{n} \text{ units}`) === 'alpha sub i is less than or equal to pi r to the n units', T.texToSpeech(String.raw`\alpha_{i} \leq \pi r^{n} \text{ units}`));

// ---- nodeText: a reply's DOM
const reply = parse([
  '<p>The answer is <b>42</b>, see <a class="md-cite" href="x">[1]</a>.<sup class="fn-ref">1</sup></p>',
  '<pre><code>let x = 1;</code></pre>',
  '<div class="code-head">js <button>Copy</button></div>',
  '<ul><li>First point</li><li>Second point</li></ul>',
  '<div class="thinking">hidden thoughts</div><div class="step">Read the page</div>',
  '<p>Area: <span class="katex"><span class="katex-mathml"><math><semantics><mrow><mi>x</mi><mn>2</mn></mrow><annotation encoding="application/x-tex">x^2</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">x2</span></span> units.</p>',
  '<p>Temml: <math><semantics><mi>y</mi><annotation encoding="application/x-tex">\\frac{1}{2}</annotation></semantics></math> done</p>',
  '<div class="reply-meta"><button class="reply-copy">Copy</button> <span>Sonnet</span></div>',
].join(''));
const said = T.nodeText(reply);
check('a reply: code, buttons, thinking, steps, citation chips and the toolbar are left out', !/let x|Copy|thoughts|Read the page|\[1\]|Sonnet|js\b/.test(said), said);
check('...its prose and list items stay, each its own sentence', /The answer is 42, see\./.test(said) && /First point\.\nSecond point\./.test(said), said);
check('a drawn formula is read once, from its TeX (not also its visible copy)', /Area: x squared units\./.test(said) && !/x2/.test(said), said);
check('a bare MathML formula is read from its TeX annotation', /Temml: 1 over 2 done/.test(said), said);
check('an element with hidden or aria-hidden is skipped', T.nodeText(parse('<p>Seen</p><p hidden>Not</p><p aria-hidden="true">Nor</p>')) === 'Seen.', T.nodeText(parse('<p>Seen</p><p hidden>Not</p><p aria-hidden="true">Nor</p>')));
check('<br> is a break between sentences', T.nodeText(parse('<p>Line one<br>Line two</p>')) === 'Line one.\nLine two.', T.nodeText(parse('<p>Line one<br>Line two</p>')));

// ---- pieces
const sentence = (n) => `This is sentence number ${n} and it has a handful of words in it.`;
const para = Array.from({ length: 12 }, (_, i) => sentence(i)).join(' ');
const chunks = T.chunkText(para);
check('the first piece is short (120 characters at most)', chunks[0].length <= 120 && chunks[0].length > 20, chunks[0].length);
check('later pieces are at most 300 characters and grow from the first', chunks.slice(1).every((c) => c.length <= 300) && chunks[1].length > chunks[0].length && chunks.length >= 4, chunks.map((c) => c.length).join(','));
check('no words are lost or reordered by the cut', chunks.join(' ').replace(/\s+/g, ' ') === para, chunks.join(' | '));
check('pieces end at sentence ends', chunks.every((c) => /[.!?]$/.test(c)), chunks.join(' | '));
const longSentence = `${'word '.repeat(90)}ends here, and then`.trim() + '.';
const cut = T.chunkText(longSentence);
check('a very long sentence is cut at a break, every piece within its limit', cut.length >= 2 && cut[0].length <= 120 && cut.every((c) => c.length <= 300) && cut.join(' ').split(/\s+/).length === longSentence.split(/\s+/).length, cut.map((c) => c.length).join(','));
check('a long unbroken string is cut without hanging', T.chunkText('x'.repeat(1000)).every((c) => c.length <= 300));
check('empty text gives no pieces', T.chunkText('').length === 0 && T.chunkText('```\ncode only\n```').length === 0 && T.chunkText(null).length === 0);
const blocks = T.chunkBlocks(['Title of the article', 'First paragraph has a couple of sentences. Here is the second one.', '', 'Last bit.']);
check('pieces by block: each knows its block, none crosses one, empty blocks are skipped', blocks.map((b) => b.block).join(',') === '0,1,3', JSON.stringify(blocks));
check('...and the very first piece of an article is the short one', blocks[0].block === 0 && blocks[0].text === 'Title of the article.', JSON.stringify(blocks[0]));
check('a huge article is capped', T.chunkBlocks(Array.from({ length: 5000 }, (_, i) => sentence(i))).length === T.MAX_CHUNKS);
check('an abbreviation does not end a piece early', T.chunkText('Dr. Smith went to Washington D.C. on Jan. 5th for a long visit.').length === 1);

process.exit(failures ? 1 : 0);
