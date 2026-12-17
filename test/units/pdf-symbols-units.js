// [pdf symbols] Greek letters and math signs written in the Symbol font come out of a PDF as private-use characters; symbolize() maps them back.
const { symbolize, garbled } = require('../../src/features/pdf-text');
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
const text = 'word '.repeat(60);
check('a page of text with unmapped symbols asks pdf.js; clean text does not', sparse([text + '']) === true && sparse([text]) === false, '');
console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
process.exitCode = failures ? 1 : 0;
