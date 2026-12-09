// How a text field got its focus. A field that Lumen focused by itself (a page opening on its search box, the chat box) is marked
// data-how="auto"; the accent ring (styles.css, chat-page.css, managers.css, tab-search.css) skips those, so a page does not open
// lit up. A click, a Tab into the field, or the first key typed in it clears the mark and the ring shows, as for keyboard focus.
// (The address bar tracks this itself: app.js, omnibox data-focus.)
(() => {
  const FIELD = 'input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=button]), textarea';
  const MODS = ['Shift', 'Control', 'Alt', 'Meta'];
  let last = -1e9; // the last click or Tab
  const mark = () => { last = performance.now(); };
  document.addEventListener('pointerdown', mark, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Tab') mark(); }, true);
  const tag = (el) => {
    if (!el || !el.matches || !el.matches(FIELD)) return;
    if (performance.now() - last < 600) delete el.dataset.how; else el.dataset.how = 'auto';
  };
  document.addEventListener('focusin', (e) => tag(e.target), true);
  document.addEventListener('keydown', (e) => {
    const el = e.target;
    if (el && el.dataset && el.dataset.how === 'auto' && !MODS.includes(e.key)) delete el.dataset.how;
  }, true);
  if (document.activeElement && document.activeElement !== document.body) tag(document.activeElement); // (focused before this script ran)
})();
