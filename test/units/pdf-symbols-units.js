// [pdf symbols] Greek letters and math signs written in the Symbol font come out of a PDF as private-use characters; symbolize() maps them back.
const { symbolize, garbled, parseCMap, decodeBytes } = require('../../src/features/pdf-text');
const { sparse } = require('../../src/features/pdfjs-text');
let failures = 0;
const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 300)}`}`); };

check('lower-case Greek: U+F061 U+F062 U+F065 -> αβε', symbolize('') === 'αβε', symbolize(''));
check('upper-case Greek: U+F053 -> Σ, U+F057 -> Ω, U+F044 -> Δ', symbolize('') === 'ΣΩΔ', symbolize(''));
check('math signs: ≤ ≥ ≈ ∞ ± →', symbolize('') === '≤≥≈∞±→', symbolize(''));
check('a stress line reads: σn −Q', symbolize('\uf073n \uf02dQ') === 'σn −Q', symbolize('\uf073n \uf02dQ'));
check('ordinary text is untouched', symbolize('Strain rate = K exp(-Q/RT)') === 'Strain rate = K exp(-Q/RT)', '');
check('an unmapped private-use code goes to its plain character or nothing, never a box', !/[-]/.test(symbolize('abc')), symbolize('abc'));
check('garbled() counts private-use and replacement characters', garbled(['� ok', 'fine']) === 2, garbled(['� ok', 'fine']));

// The tall parentheses PowerPoint draws around a fraction are Symbol extension pieces (U+F8EB..).
check('big-parenthesis pieces map to \u239b \u239c \u239d and \u239e \u239f \u23a0', symbolize('\uf8eb\uf8ec\uf8ed\uf8f6\uf8f7\uf8f8') === '\u239b\u239c\u239d\u239e\u239f\u23a0', symbolize('\uf8eb\uf8ec\uf8ed'));
// PowerPoint for Mac: a ToUnicode with white space inside a hex string, and MacRoman bullets / degree signs.
const cmap = parseCMap('1 begincodespacerange\n<00><FF>\nendcodespacerange\n1 beginbfchar\n<22>< 0009 000a 000d >\nendbfchar\n1 beginbfrange\n<21><21><03c3>\nendbfrange');
check('a hex string with white space in a ToUnicode map is read (code 0x22 -> tab, LF, CR)', cmap.map.get(0x22) === '\t\n\r' && cmap.map.get(0x21) === '\u03c3', JSON.stringify([...cmap.map]));
check('a MacRomanEncoding font reads 0xA5 as \u2022 and 0xBC as \u00ba (Latin-1 gave \u00a5 and \u00bc)', decodeBytes([0xa5, 0x20, 0x34, 0x32, 0x37, 0xbc, 0x43], { map: null, twoByte: false, mac: true }) === '\u2022 427\u00baC', decodeBytes([0xa5, 0xbc], { mac: true }));
check('a font that is not MacRoman keeps Latin-1', decodeBytes([0xa5], { map: null, twoByte: false }) === '\u00a5', '');
const text = 'word '.repeat(60);
check('a page of text with unmapped symbols asks pdf.js; clean text does not', sparse([text + '']) === true && sparse([text]) === false, '');
console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
process.exitCode = failures ? 1 : 0;
