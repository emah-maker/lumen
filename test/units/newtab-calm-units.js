// New-tab calm pass (src/renderer/newtab.html, newtab.js, newtab-edit.js, newtab-scrollbar.js, preload/newtab-preload.js, main.js): pure checks, no window.
const fs = require('fs');
const path = require('path');

module.exports = async function newtabCalmUnits(check) {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
  const html = read('src/renderer/newtab.html');
  const js = read('src/renderer/newtab.js');
  const edit = read('src/renderer/newtab-edit.js');
  const bar = read('src/renderer/newtab-scrollbar.js');
  const preload = read('src/preload/newtab-preload.js');
  const main = read('src/main.js');

  check('new tab calm: the pencil rests hidden, shows on hover or focus, and stays faint only where there is no hover', /\.hdr-edit \{ opacity: 0;/.test(html) && /\(hover: none\) \{ \.hdr-edit \{ opacity: 0\.35/.test(html) && /\.hdr-edit:focus-visible/.test(html), '');
  check('new tab calm: the shortcut hint rests hidden and a .show class (first focus, toggle hover or focus, a note) reveals it', /\.mode-hint \{[^}]*opacity: 0/.test(html) && /\.mode-hint\.show \{ opacity: 1/.test(html) && /lumen\.home\.modeHint/.test(js) && /classList\.toggle\('show'/.test(js) && /classList\.add\('show'\)/.test(js), '');
  check('new tab calm: section headings are 12px, 600, uppercase, 12px above their tiles', /\n\s+h2 \{ margin: 0 0 12px; font-size: 12px; font-weight: 600;[^}]*text-transform: uppercase/.test(html), '');
  check('new tab calm: the first-run tip is narrow, fades after the first click, key or scroll (or 15 s) and is remembered', /\.w-firstrun \{[^}]*max-width: min\(340px/.test(edit) && /'pointerdown', 'keydown', 'wheel'/.test(edit) && /setTimeout\(dismissFirst, 15000\)/.test(edit) && /store\.set\('lumen\.home\.editHint', '1'\)/.test(edit), '');
  check('new tab calm: the page keeps room under its last section for the corner buttons', /--main-room, 96px/.test(html) && /ROOM = 96/.test(bar), '');
  check('new tab Esc: the page asks main only for a bare Esc with focus on the page, nothing typed and nothing open', /e\.key !== 'Escape' \|\| e\.defaultPrevented/.test(js) && /a !== document\.body/.test(js) && /getElementById\('q'\)\?\.value/.test(js) && /closeEmpty\(\)/.test(js), '');
  check('new tab Esc: main closes only the front new-tab tab and never the last one', /closeEmpty: \(\) => ipcRenderer\.invoke\('newtab-ai:esc-close'\)/.test(preload) && /ipcMain\.handle\('newtab-ai:esc-close'[\s\S]{0,300}tab\.id !== activeId[\s\S]{0,120}< 2\) return false;[\s\S]{0,80}requestCloseTab\(tab\.id\)/.test(main), '');
};

if (require.main === module) {
  let failed = 0;
  let total = 0;
  module.exports((name, ok, detail) => { total++; if (!ok) { failed++; console.log(`FAIL ${name}${detail ? ` -- ${detail}` : ''}`); } })
    .then(() => { console.log(`${total - failed}/${total} passed`); process.exit(failed ? 1 : 0); })
    .catch((err) => { console.error(err); process.exit(1); });
}
