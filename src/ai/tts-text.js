// What a voice should say, from a chat reply or an article: text prep for Read aloud and Reader's Listen (ai/local-tts.js, renderer/tts-player.js).
//  - nodeText(element): the words of a reply or article block, read from its DOM: code blocks, buttons and toolbars, thinking and step rows,
//    citation chips and footnote marks are left out, and a formula is read once (its TeX, not also its drawn copy).
//  - speakable(text): markdown and clutter out of a string: code fences, links and bare URLs, symbols, citations like [1], emoji.
//  - chunkBlocks(blocks) / chunkText(text): the sentences, in pieces of a size the voice can start on quickly: the first piece is short
//    (about one sentence, 120 characters at most) so audio starts at once; later ones are up to about 300 characters.
// Loaded by the chat pages, the Reader page and the main process alike; Electron-free and DOM-free (nodeText only walks what it is given):
// test/units/tts-text-units.js.
(function (root) {
  const FIRST_MAX = 120;
  const REST_MAX = 300;
  const MAX_CHUNKS = 600; // a very long article stops here (the reader of 100,000 words gets the first part)

  // ---------- TeX, said aloud ----------
  const GREEK = { alpha: 'alpha', beta: 'beta', gamma: 'gamma', delta: 'delta', epsilon: 'epsilon', varepsilon: 'epsilon', zeta: 'zeta', eta: 'eta', theta: 'theta', lambda: 'lambda', mu: 'mu', nu: 'nu', xi: 'xi', pi: 'pi', rho: 'rho', sigma: 'sigma', tau: 'tau', phi: 'phi', varphi: 'phi', chi: 'chi', psi: 'psi', omega: 'omega', Delta: 'delta', Gamma: 'gamma', Theta: 'theta', Lambda: 'lambda', Pi: 'pi', Sigma: 'sigma', Phi: 'phi', Psi: 'psi', Omega: 'omega' };
  const SYMBOLS = { times: ' times ', cdot: ' times ', div: ' divided by ', pm: ' plus or minus ', mp: ' minus or plus ', leq: ' is less than or equal to ', le: ' is less than or equal to ', geq: ' is greater than or equal to ', ge: ' is greater than or equal to ', neq: ' is not equal to ', ne: ' is not equal to ', approx: ' is approximately ', infty: ' infinity ', sum: ' the sum of ', prod: ' the product of ', int: ' the integral of ', partial: ' partial ', nabla: ' nabla ', to: ' to ', rightarrow: ' goes to ', in: ' in ', ldots: ' and so on ', dots: ' and so on ', cdots: ' and so on ', circ: ' degrees ', degree: ' degrees ', sin: ' sine ', cos: ' cosine ', tan: ' tangent ', log: ' log ', ln: ' natural log ', lim: ' limit ' };
  function texToSpeech(tex) {
    let s = String(tex || '');
    s = s.replace(/\\(?:left|right|big|Big|bigg|Bigg|displaystyle|textstyle|mathrm|mathbf|mathit|boldsymbol|operatorname|mathbb|mathcal)\b\s*/g, '').replace(/\\[,;:!> ]|\\quad|\\qquad/g, ' ');
    // \frac{a}{b}, \sqrt{x}, \text{...}: innermost first, so nesting reads right
    for (let guard = 0; guard < 8; guard++) {
      const before = s;
      s = s.replace(/\\[dt]?frac\s*(\{[^{}]*\})\s*(\{[^{}]*\})/g, (_m, a, b) => ` ${a.slice(1, -1)} over ${b.slice(1, -1)} `)
        .replace(/\\sqrt\s*\[([^\]]*)\]\s*(\{[^{}]*\})/g, (_m, n, a) => ` the ${n}th root of ${a.slice(1, -1)} `)
        .replace(/\\sqrt\s*(\{[^{}]*\})/g, (_m, a) => ` the square root of ${a.slice(1, -1)} `)
        .replace(/\\(?:text|mathrm|textrm|mbox)\s*\{([^{}]*)\}/g, ' $1 ')
        .replace(/\\(?:vec|hat|bar|overline|tilde)\s*\{([^{}]*)\}/g, ' $1 ');
      if (s === before) break;
    }
    s = s.replace(/\^\s*\{?\s*2\s*\}?/g, ' squared ').replace(/\^\s*\{?\s*3\s*\}?/g, ' cubed ')
      .replace(/\^\s*\{([^{}]*)\}/g, ' to the $1 ').replace(/\^\s*([A-Za-z0-9])/g, ' to the $1 ')
      .replace(/_\s*\{([^{}]*)\}/g, ' sub $1 ').replace(/_\s*([A-Za-z0-9])/g, ' sub $1 ');
    s = s.replace(/\\([A-Za-z]+)/g, (_m, name) => (GREEK[name] ? ` ${GREEK[name]} ` : SYMBOLS[name] || ' '));
    s = s.replace(/\\([%$&#_{}])/g, '$1').replace(/\\\\/g, ' ').replace(/[{}]/g, ' ').replace(/\\/g, ' ');
    s = s.replace(/<=/g, ' is less than or equal to ').replace(/>=/g, ' is greater than or equal to ').replace(/=/g, ' equals ').replace(/</g, ' is less than ').replace(/>/g, ' is greater than ').replace(/\+/g, ' plus ').replace(/(^|[\s(])-(?=\s*[\w(])/g, '$1minus ').replace(/(\w)\s*-\s*(?=[\w(])/g, '$1 minus ').replace(/\*/g, ' times ').replace(/(\w)\s*\/\s*(\w)/g, '$1 over $2').replace(/%/g, ' percent ');
    return s.replace(/\s+/g, ' ').trim();
  }

  // ---------- clutter out of a string ----------
  const ZERO_WIDTH = new RegExp(`[${String.fromCharCode(0x200b)}-${String.fromCharCode(0x200d)}${String.fromCharCode(0xfeff)}]`, 'g');
  const SPACES = new RegExp(`[ ${String.fromCharCode(9)}${String.fromCharCode(0xa0)}]+`, 'g');
  function speakable(text) {
    let fence = null; // code fences: their lines are dropped, up to the closing one (or the end, for a reply still being written)
    let s = String(text || '').replace(/\r\n?/g, '\n').split('\n').filter((line) => {
      const m = /^\s*(```|~~~)/.exec(line);
      if (fence) { if (m && m[1] === fence) fence = null; return false; }
      if (m && !new RegExp(`^\\s*${m[1]}.+${m[1]}\\s*$`).test(line)) { fence = m[1]; return false; } // (```one line``` is inline code)
      return true;
    }).join('\n');
    s = s.replace(/<(script|style|pre)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>\n]{1,200}>/g, ' ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]+)\]\((?:[^)\s]+)(?:\s+"[^"]*")?\)/g, '$1') // [text](url) -> text
      .replace(/\[\^?\d{1,3}(?:\s*[,–-]\s*\d{1,3})*\]/g, '') // [1] [1, 2] [3-5] [^2]
      .replace(/\(?\b(?:https?:\/\/|www\.)[^\s)<>\]]+\)?/gi, ' ') // bare URLs (and the brackets around one)
      .replace(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, ' ')
      .replace(/`{1,3}([^`\n]*)`{1,3}/g, '$1')
      .replace(/^\s{0,3}#{1,6}\s*/gm, '')
      .replace(/^\s*>\s?/gm, '')
      .replace(/^\s*([-*_]\s*){3,}$/gm, '') // rules
      .replace(/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/gm, '') // table separators
      .replace(/^\s*[-*+•]\s+/gm, '')
      .replace(/^\s*\d{1,3}[.)]\s+/gm, '')
      .replace(/\*\*([^*\n]+)\*\*|__([^_\n]+)__|~~([^~\n]+)~~/g, (_m, a, b, c) => a || b || c)
      .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, '$1$2')
      .replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,;:!?]|$)/g, '$1$2')
      .replace(/^[ \t]*\|[ \t]*|[ \t]*\|[ \t]*$/gm, '') // a table row's outer bars
      .replace(/\|/g, ', ')
      .replace(ZERO_WIDTH, '')
      .replace(/\p{Extended_Pictographic}️?/gu, '')
      .replace(/[*_~`#^\\]{1,}/g, ' ')
      .replace(SPACES, ' ')
      .replace(/ +([.,;:!?])/g, '$1');
    // each line is its own sentence: a heading or list item without an end mark gets one, so two items are not read as one run-on
    return s.split('\n').map((line) => line.replace(/\s+/g, ' ').trim()).filter((line) => /[\p{L}\p{N}]/u.test(line)).map((line) => (/[.!?…:;]["')\]”’]*$/.test(line) ? line : `${line}.`)).join('\n');
  }

  // ---------- the words of a DOM element ----------
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'BUTTON', 'SVG', 'PRE', 'TEMPLATE', 'IFRAME', 'CANVAS', 'VIDEO', 'AUDIO', 'SELECT', 'TEXTAREA', 'INPUT', 'FORM', 'NAV', 'ASIDE', 'FOOTER']);
  const SKIP_CLASSES = new Set(['reply-meta', 'reply-copy', 'reply-regen', 'reply-retry', 'reply-speak', 'reply-model', 'reply-thumbs', 'reply-note', 'reply-humanize', 'reply-routine', 'reply-suggest', 'code-head', 'code-block', 'thinking', 'step', 'step-group', 'msg-user-actions', 'md-cite', 'fn-ref', 'cite', 'citation', 'chip', 'sr-only', 'read-aloud-status', 'math-failed', 'katex-html']);
  const BLOCK_TAGS = new Set(['P', 'DIV', 'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'FIGCAPTION', 'FIGURE', 'TR', 'SECTION', 'ARTICLE', 'TABLE', 'DL', 'DT', 'DD', 'HR']);
  const classesOf = (node) => String(typeof node.className === 'string' ? node.className : node.getAttribute?.('class') || '').split(/\s+/).filter(Boolean);
  const tagOf = (node) => String(node.tagName || '').toUpperCase();
  const attrOf = (node, name) => (node.getAttribute ? node.getAttribute(name) : null);
  const findTex = (node) => { // the TeX annotation inside a formula (MathML from Temml or KaTeX), or null
    if (tagOf(node) === 'ANNOTATION' && /tex/i.test(attrOf(node, 'encoding') || '')) return node.textContent || '';
    for (const child of node.childNodes || []) { if (child.nodeType === 1) { const t = findTex(child); if (t != null) return t; } }
    return null;
  };

  // element -> text with a line break between blocks, then speakable(). A formula is read from its TeX once: the annotation, not also the
  // drawn copy next to it; one with no TeX is read from its visible text.
  function nodeText(element) {
    let out = '';
    const walk = (node) => {
      if (node.nodeType === 3) { out += node.nodeValue || ''; return; }
      if (node.nodeType !== 1) return;
      const tag = tagOf(node);
      const classes = classesOf(node);
      if (SKIP_TAGS.has(tag) || classes.some((c) => SKIP_CLASSES.has(c) && c !== 'katex-html') || attrOf(node, 'hidden') != null || attrOf(node, 'aria-hidden') === 'true' && !classes.includes('katex')) return;
      if (tag === 'MATH' || classes.includes('katex') || classes.includes('math-inline') || classes.includes('math-block')) {
        const tex = findTex(node);
        const said = tex != null ? texToSpeech(tex) : String(node.textContent || '').replace(/\s+/g, ' ').trim();
        if (said) out += ` ${said} `;
        return;
      }
      if (tag === 'BR') { out += '\n'; return; }
      const block = BLOCK_TAGS.has(tag);
      if (block) out += '\n';
      for (const child of node.childNodes || []) walk(child);
      if (block) out += '\n';
    };
    walk(element);
    return speakable(out);
  }

  // The paragraphs of an article's DOM, in order: one string for each paragraph, list item, heading, quote and caption (the innermost of nested ones).
  function blocksOf(rootElement) {
    const out = [];
    for (const node of rootElement.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, blockquote, figcaption')) {
      if (node.querySelector('p, li, blockquote, h1, h2, h3, h4, h5, h6')) continue;
      const text = nodeText(node);
      if (text) out.push(text);
    }
    return out;
  }

  // ---------- pieces ----------
  let segmenter = null;
  function sentencesOf(text) {
    try {
      segmenter ??= new Intl.Segmenter('en', { granularity: 'sentence' });
      return [...segmenter.segment(text)].map((x) => x.segment.trim()).filter(Boolean);
    } catch {
      return String(text).match(/[^.!?]+[.!?]*["')\]”’]*\s*/g)?.map((x) => x.trim()).filter(Boolean) || [];
    }
  }
  // A sentence longer than `max` -> pieces at a clause break (, ; : and dashes), else at a space, else cut.
  function splitLong(sentence, max) {
    const out = [];
    let rest = sentence.trim();
    while (rest.length > max) {
      let at = -1;
      for (const m of rest.slice(0, max).matchAll(/[,;:–—]\s/g)) at = m.index + 1;
      if (at < max * 0.4) { const sp = rest.lastIndexOf(' ', max); at = sp > 0 ? sp : max; }
      out.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (rest) out.push(rest);
    return out;
  }

  // blocks: strings (a paragraph each, or objects { text }). -> [{ text, block }]: `block` is the index of the block the piece is from
  // (Reader highlights it). Pieces never cross a block. The first piece is short so audio starts at once, and each one after it may be
  // twice as long (up to `rest`): the voice makes audio about twice as fast as it plays, so the next piece is ready when the last one ends.
  function chunkBlocks(blocks, { first = FIRST_MAX, rest = REST_MAX, max = MAX_CHUNKS } = {}) {
    const out = [];
    const limitFor = (n) => Math.min(rest, first * 2 ** Math.min(n, 6));
    for (let b = 0; b < blocks.length && out.length < max; b++) {
      const raw = typeof blocks[b] === 'string' ? blocks[b] : blocks[b]?.text;
      for (const line of speakable(raw).split('\n')) {
        if (!line.trim()) continue;
        const queue = sentencesOf(line);
        let cur = '';
        const flush = () => { if (cur) { out.push({ text: cur, block: b }); cur = ''; } };
        while (queue.length) {
          const s = queue.shift();
          let limit = limitFor(out.length);
          if (s.length > limit) {
            flush();
            limit = limitFor(out.length);
            if (s.length > limit) { const parts = splitLong(s, limit); out.push({ text: parts[0], block: b }); queue.unshift(...parts.slice(1)); continue; }
          }
          if (cur && cur.length + 1 + s.length > limit) { flush(); queue.unshift(s); continue; }
          cur = cur ? `${cur} ${s}` : s;
        }
        flush();
      }
    }
    return out.slice(0, max);
  }
  const chunkText = (text, opts) => chunkBlocks(speakable(text).split('\n'), opts).map((c) => c.text); // (cleaned whole first: a code fence spans lines)

  const api = { nodeText, blocksOf, speakable, texToSpeech, chunkBlocks, chunkText, sentencesOf, FIRST_MAX, REST_MAX, MAX_CHUNKS };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.lumenTtsText = api;
})(globalThis);
