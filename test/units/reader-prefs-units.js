// Reader mode's reading choices (features/reader-prefs.js, the readerPrefs setting, renderer/reader.css): plain Node, no window.
const fs = require('fs');
const path = require('path');
const rp = require('../../src/features/reader-prefs');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${detail}`}`); };
const J = (v) => JSON.stringify(v);
const src = (...p) => fs.readFileSync(path.join(__dirname, '..', '..', 'src', ...p), 'utf8');

// ---- validation
check('clean: nothing gives the defaults', J(rp.clean(undefined)) === J(rp.DEFAULTS) && J(rp.clean(null)) === J(rp.DEFAULTS) && J(rp.clean('serif')) === J(rp.DEFAULTS) && J(rp.clean([1])) === J(rp.DEFAULTS));
check('clean: a good value is kept', J(rp.clean({ font: 'mono', size: 4, width: 'wide', theme: 'sepia', voice: 'Zira', rate: 1.5 })) === J({ font: 'mono', size: 4, width: 'wide', theme: 'sepia', voice: 'Zira', rate: 1.5 }));
check('clean: each bad field falls back by itself', J(rp.clean({ font: 'comic', size: 9, width: 'huge', theme: 'neon', voice: 7, rate: 3 })) === J(rp.DEFAULTS), J(rp.clean({ font: 'comic', size: 9, width: 'huge', theme: 'neon', voice: 7, rate: 3 })));
check('clean: one bad field leaves the rest', rp.clean({ font: 'sans', size: -1 }).font === 'sans' && rp.clean({ font: 'sans', size: -1 }).size === 2);
check('clean: a size must be a whole step 0 to 4', rp.clean({ size: 1.5 }).size === 2 && rp.clean({ size: '3' }).size === 2 && rp.clean({ size: 0 }).size === 0 && rp.clean({ size: 4 }).size === 4);
check('clean: a speed is one of the offered ones (a string number counts)', rp.clean({ rate: '2' }).rate === 2 && rp.clean({ rate: 0.1 }).rate === 1 && rp.clean({ rate: NaN }).rate === 1);
check('clean: a long voice name is dropped, unknown keys are not kept', rp.clean({ voice: 'x'.repeat(201) }).voice === '' && !('extra' in rp.clean({ extra: 1 })));
check('clean: five size steps, the middle is the default', rp.SIZES.length === 5 && rp.DEFAULTS.size === 2);
check('clean: it is idempotent', J(rp.clean(rp.clean({ font: 'mono', rate: 2 }))) === J(rp.clean({ font: 'mono', rate: 2 })));

// ---- the setting
const backend = src('settings', 'settings-backend.js');
check('settings: readerPrefs has a default and a validator', /readerPrefs: \{ font: 'serif', size: 2, width: 'medium', theme: 'app', voice: '', rate: 1 \}/.test(backend) && /case 'readerPrefs': return .*reader-prefs'\)\.clean\(value\)/.test(backend));
check('settings: the default in settings-backend equals the module default', (() => { const m = /readerPrefs: (\{[^}]*\})/.exec(backend); return m && J(new Function(`return ${m[1]}`)()) === J(rp.DEFAULTS); })());
check('settings: it is part of Reset settings', /'readerPrefs'/.test(src('settings', 'reset-scope.js')));
check('settings: docs row', /`readerPrefs`/.test(fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'settings.md'), 'utf8')));

// ---- the page: choices, words and themes
const css = src('renderer', 'reader.css');
const html = src('renderer', 'reader.html');
const js = src('renderer', 'reader-controls.js');
const tokens = src('renderer', 'tokens.css');
const locale = JSON.parse(src('locales', 'en.json'));
check('page: every font, size, width and theme has a rule in reader.css', rp.FONTS.slice(1).every((f) => css.includes(`data-font="${f}"`)) && [0, 1, 3, 4].every((n) => css.includes(`data-size="${n}"`)) && ['narrow', 'wide'].every((w) => css.includes(`data-width="${w}"`)) && ['light', 'sepia', 'dark'].every((t) => css.includes(`data-theme="${t}"`)));
check('page: the lists in reader-controls.js match reader-prefs.js', rp.FONTS.every((f) => js.includes(`'${f}'`)) && rp.WIDTHS.every((w) => js.includes(`'${w}'`)) && rp.THEMES.every((t) => js.includes(`'${t}'`)) && js.includes(`RATES = ${J(rp.RATES)}`.replace(/,/g, ', ')) && js.includes(`SIZES = ${rp.SIZES.length}`));
check('page: CSP allows its own stylesheets and no inline ones', /style-src 'self';/.test(html) && !/<style/i.test(html) && !/ style=/i.test(html));
const strings = [.../READER_STRINGS = \[([^\]]*)\]/.exec(src('features', 'page-tools.js'))[1].matchAll(/'(reader\.[\w.]+)'/g)].map((m) => m[1]);
check('page: every string the page asks for is in the locale', strings.length > 20 && strings.every((k) => typeof locale[k] === 'string' && locale[k]), strings.filter((k) => !locale[k]).join());
check('page: every reader.* string the page uses is in the list main sends', [...js.matchAll(/say\(`?'?(reader\.[\w.]+)/g)].every((m) => strings.includes(m[1].replace(/\.$/, ''))));
check('page: it sets focus rings with :focus-visible only', !/:focus\s*[{,]/.test(css) && css.includes(':focus-visible'));
check('page: a reduced-motion rule covers its transitions and animation', /prefers-reduced-motion: reduce\)\s*\{[^}]*animation: none/.test(css));
check('page: no hex colour outside the forced and sepia sets', (() => {
  const outside = css.replace(/:root\[data-theme="(light|dark|sepia)"\]\s*\{[^}]*\}/g, '');
  return !/#[0-9a-f]{3,8}\b/i.test(outside);
})());

// ---- colour: the forced sets repeat tokens.css; every set is readable
const hex = (s) => { const m = /^#([0-9a-f]{6})$/i.exec(s.trim()); return m ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) : null; };
const lum = (rgb) => { const [r, g, b] = rgb.map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const setOf = (name) => { const body = new RegExp(`:root\\[data-theme="${name}"\\]\\s*\\{([^}]*)\\}`).exec(css)[1]; const v = (k) => new RegExp(`--rd-${k}:\\s*([^;]+);`).exec(body)[1].trim(); return { bg: v('bg'), surface: v('surface'), text: v('text'), muted: v('muted'), accent: v('accent') }; };
const tokenSets = (() => {
  const light = /:root \{[^}]*--bg: (#\w+); --surface: (#\w+);[^}]*--text: (#\w+); --muted: (#\w+);[^}]*--accent-text: (#\w+);/.exec(tokens);
  const dark = /prefers-color-scheme: dark\) \{\s*:root \{[^}]*?--bg: (#\w+); --surface: (#\w+);[^}]*--text: (#\w+); --muted: (#\w+);[^}]*--accent-text: (#\w+);/.exec(tokens);
  const to = (m) => ({ bg: m[1], surface: m[2], text: m[3], muted: m[4], accent: m[5] });
  return { light: to(light), dark: to(dark) };
})();
for (const name of ['light', 'dark']) check(`colour: forced ${name} repeats tokens.css`, J(setOf(name)) === J(tokenSets[name]), `${J(setOf(name))} vs ${J(tokenSets[name])}`);
for (const name of ['light', 'dark', 'sepia']) {
  const s = setOf(name);
  const c = (a, b) => ratio(hex(a), hex(b));
  check(`colour: ${name}: text on the page is 4.5:1 or better`, c(s.text, s.bg) >= 4.5, c(s.text, s.bg).toFixed(2));
  check(`colour: ${name}: grey text is 4.5:1 or better`, c(s.muted, s.bg) >= 4.5 && c(s.muted, s.surface) >= 4.5, `${c(s.muted, s.bg).toFixed(2)} ${c(s.muted, s.surface).toFixed(2)}`);
  check(`colour: ${name}: links are 4.5:1 or better`, c(s.accent, s.bg) >= 4.5, c(s.accent, s.bg).toFixed(2));
  check(`colour: ${name}: a chosen button's text is 4.5:1 or better`, c(s.surface, s.accent) >= 4.5, c(s.surface, s.accent).toFixed(2));
  check(`colour: ${name}: text in the popover is 4.5:1 or better`, c(s.text, s.surface) >= 4.5, c(s.text, s.surface).toFixed(2));
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
