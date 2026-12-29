// The new-tab page's own rules, without a window: src/renderer/newtab*.{html,js}, features/{newtab-images,widget-edit,widget-layout}.js, the saved list of removed tiles.
// (Its animated backgrounds have a suite of their own, newtab-effects-units.js: it advances a clock through minutes of frames.)
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const IMG = require('../../src/features/newtab-images');
const WE = require('../../src/features/widget-edit');
const WL = require('../../src/features/widget-layout');
const { cleanHiddenTiles, validate, DEFAULTS } = require('../../src/settings/settings-backend');
const { check, part, finish } = require('../helpers/_checks')();

const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
const html = read('src/renderer/newtab.html');
const bar = read('src/renderer/newtab-scrollbar.js');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// newtab-scrollbar.js on a stand-in page `scrollHeight` tall in a 1000 x 500 window: the classes it sets on <html>, its listeners, what it adds to <body>.
function scrollingPage(scrollHeight) {
  const listeners = {};
  const classes = new Set();
  const mk = () => ({ style: {}, children: [], setAttribute() {}, appendChild(c) { this.children.push(c); }, addEventListener() {} });
  const root = { clientWidth: 1000, clientHeight: 500, scrollHeight, scrollTop: 0, nodeType: 1, classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) } };
  const body = mk();
  const win = { addEventListener() {} };
  vm.runInNewContext(bar, {
    document: { documentElement: root, scrollingElement: root, body, createElement: mk, addEventListener: (t, f) => { listeners[t] = f; } },
    window: win, ResizeObserver: class { observe() {} }, setTimeout: () => 0, getComputedStyle: (n) => ({ overflowY: n.overflowY || 'visible' }),
  });
  return { classes, listeners, body, win };
}

// newtab-park.js on a stand-in page with two TradingView frames and a clock of its own.
const park = read('src/renderer/newtab-park.js');
function parkingPage(startHidden = false) {
  const listeners = [];
  const doc = { hidden: startHidden, addEventListener: (t, f) => { if (t === 'visibilitychange') listeners.push(f); } };
  const frame = (a) => ({ attrs: { src: a }, isConnected: true, getAttribute(n) { return this.attrs[n] ?? null; }, set src(v) { this.attrs.src = v; }, get src() { return this.attrs.src; } });
  const frames = [frame('https://s.tradingview.com/widgetembed/?symbol=A'), frame('https://s.tradingview.com/embed-widget/mini-symbol-overview/?x=1')];
  doc.querySelectorAll = (sel) => (sel === '.tradingview iframe' ? frames : []);
  const timers = [];
  let clock = 0;
  const ctx = { document: doc, setTimeout: (f, ms) => { const t = { f, at: clock + ms, dead: false }; timers.push(t); return t; }, clearTimeout: (t) => { if (t) t.dead = true; } };
  vm.runInNewContext(park, ctx);
  const advance = (ms) => { clock += ms; for (const t of timers) if (!t.dead && t.at <= clock) { t.dead = true; t.f(); } };
  const set = (hidden) => { doc.hidden = hidden; listeners.forEach((f) => f()); };
  return { frames, advance, set };
}

(async () => {
  await part('calm', () => {
    const js = read('src/renderer/newtab.js');
    const edit = read('src/renderer/newtab-edit.js');
    const preload = read('src/preload/newtab-preload.js');
    const main = read('src/main.js');
    check('new tab calm: the pencil rests hidden, shows on hover or focus, and stays faint only where there is no hover', /\.hdr-edit \{ opacity: 0;/.test(html) && /\(hover: none\) \{ \.hdr-edit \{ opacity: 0\.35/.test(html) && /\.hdr-edit:focus-visible/.test(html));
    check('new tab calm: the shortcut hint rests hidden and a .show class (first focus, toggle hover or focus, a note) reveals it', /\.mode-hint \{[^}]*opacity: 0/.test(html) && /\.mode-hint\.show \{ opacity: 1/.test(html) && /lumen\.home\.modeHint/.test(js) && /classList\.toggle\('show'/.test(js) && /classList\.add\('show'\)/.test(js));
    check('new tab calm: section headings are 12px, 600, uppercase, 12px above their tiles', /\n\s+h2 \{ margin: 0 0 12px; font-size: 12px; font-weight: 600;[^}]*text-transform: uppercase/.test(html));
    check('new tab calm: the first-run tip is narrow, fades after the first click, key or scroll (no timer) and is remembered', /\.w-firstrun \{[^}]*max-width: min\(340px/.test(edit) && /'pointerdown', 'keydown', 'wheel'/.test(edit) && !/setTimeout\(dismissFirst/.test(edit) && /store\.set\('lumen\.home\.editHint', '1'\)/.test(edit));
    check('new tab calm: the page keeps room under its last section for the corner buttons', /--main-room, 96px/.test(html) && /ROOM = 96/.test(bar));
    check('new tab Esc: the page asks main only for a bare Esc with focus on the page, nothing typed and nothing open', /e\.key !== 'Escape' \|\| e\.defaultPrevented/.test(js) && /a !== document\.body/.test(js) && /getElementById\('q'\)\?\.value/.test(js) && /closeEmpty\(\)/.test(js));
    check('new tab Esc: main closes only the front new-tab tab and never the last one', /closeEmpty: \(\) => ipcRenderer\.invoke\('newtab-ai:esc-close'\)/.test(preload) && /ipcMain\.handle\('newtab-ai:esc-close'[\s\S]{0,300}tab\.id !== activeId[\s\S]{0,120}< 2\) return false;[\s\S]{0,80}requestCloseTab\(tab\.id\)/.test(main));
  });

  await part('scrollbar', () => {
    check('new tab scrollbar: no reserved gutter, native scrollbar off for every background', !/scrollbar-gutter\s*:\s*stable/.test(html) && /html\s*\{\s*scrollbar-width:\s*none/.test(html) && /html::-webkit-scrollbar\s*\{\s*display:\s*none/.test(html));
    check('new tab scrollbar: the thumb is a fixed overlay, hidden until html.show-scrollbar', /#sbar\s*\{[^}]*position:\s*fixed[^}]*opacity:\s*0/.test(html) && /html\.show-scrollbar #sbar\s*\{\s*opacity:\s*1/.test(html));
    check('new tab scrollbar: the script is loaded by the page', /<script src="newtab-scrollbar\.js"><\/script>/.test(html));
    const { classes, listeners: { mousemove: move }, body } = scrollingPage(2000);
    check('new tab scrollbar: hidden while the pointer is away from the edge', !classes.has('show-scrollbar'));
    move({ clientX: 990, clientY: 10 });
    check('new tab scrollbar: shown with the pointer within 16px of the right edge', classes.has('show-scrollbar'));
    move({ clientX: 500, clientY: 10 });
    check('new tab scrollbar: hidden again when the pointer leaves the edge', !classes.has('show-scrollbar'));
    const thumbH = body.children[0].children[0].style.height;
    check('new tab scrollbar: thumb height follows the visible share (500/2000 of 500px = 125px)', thumbH === '125px', thumbH);
  });

  // The page's room under its content exists only for a page that scrolls anyway.
  await part('page room', () => {
    const grid = read('src/renderer/newtab-widgets-grid.js');
    // pageRoom: room only under content that runs past the window
    check('page room: content that fits the window gets none', WL.pageRoom(500, 800, 32) === 0 && WL.pageRoom(800, 800, 32) === 0 && WL.pageRoom(800.4, 800, 32) === 0);
    check('page room: content past the window gets its room', WL.pageRoom(801, 800, 32) === 32 && WL.pageRoom(1500, 800, 48) === 48);
    check('page room: cards that end inside the last 32px of the window do not make it scroll (the old +32 did)', 800 - 10 + WL.pageRoom(790, 800, 32) <= 800);
    check('the cards\' page height uses pageRoom, not a fixed +32', /WL\.pageRoom\(lowest,/.test(grid) && !/bottom \+ 32 \+ slack/.test(grid));
    check('the centre column\'s bottom padding is a variable the scrollbar script drops while the column fits', /padding:\s*var\(--main-pad, 88px\) 0 var\(--main-room, 96px\)/.test(html) && /--main-room/.test(bar) && /pageRoom/.test(bar));
    check('no CSS overscroll-behavior on card areas (it would also stop a wheel over an area that does not scroll)', !/overscroll-behavior/.test(html));
  });

  // A card's scrolling area at its end takes the wheel instead of handing it to the page.
  await part('wheel', () => {
    const { listeners, win } = scrollingPage(500);
    const absorbs = win.newtabWheelAbsorbs;
    const style = (n) => ({ overflowY: n.overflowY || 'visible' });
    const area = (o, parent) => ({ nodeType: 1, parentElement: parent || null, overflowY: 'auto', clientHeight: 100, scrollHeight: 500, scrollTop: 0, ...o });
    const card = area({ overflowY: 'visible', scrollHeight: 100 });
    check('wheel: a list with room below keeps the wheel for itself (the browser scrolls it)', absorbs(area({ scrollTop: 0 }, card), 120, style) === false);
    check('wheel: a list at its bottom absorbs a wheel down', absorbs(area({ scrollTop: 400 }, card), 120, style) === true);
    check('wheel: a list at its top absorbs a wheel up, and has room for one down', absorbs(area({ scrollTop: 0 }, card), -120, style) === true && absorbs(area({ scrollTop: 0 }, card), 120, style) === false);
    check('wheel: an area that does not overflow lets the page have the wheel', absorbs(area({ scrollHeight: 100 }, card), 120, style) === false);
    check('wheel: an overflow-hidden area lets the page have the wheel', absorbs(area({ overflowY: 'hidden' }, card), 120, style) === false);
    const outer = area({ scrollTop: 0 }, card);
    check('wheel: an inner list at its end hands the wheel to an outer area that can still scroll', absorbs(area({ scrollTop: 400 }, outer), 120, style) === false);
    check('wheel: nothing scrolls under the pointer: not absorbed', absorbs(card, 120, style) === false);
    // the listener itself: ctrl+wheel (zoom) and handled wheels are left alone
    const fake = (o) => { const e = { deltaX: 0, deltaY: 120, ctrlKey: false, metaKey: false, defaultPrevented: false, target: area({ scrollTop: 400 }, card), prevented: false, preventDefault() { this.prevented = true; }, ...o }; listeners.wheel(e); return e.prevented; };
    check('wheel: at the end of a list the wheel is prevented', fake({}) === true);
    check('wheel: Ctrl + wheel (page zoom) is never prevented', fake({ ctrlKey: true }) === false && fake({ metaKey: true }) === false);
    check('wheel: a wheel somebody handled (a stack switching cards) is left alone', fake({ defaultPrevented: true }) === false);
    check('wheel: a sideways wheel is left alone', fake({ deltaX: 200, deltaY: 10 }) === false);
  });

  // The "/" shortcut's guard (features/widget-edit.js isSlashShortcut): it focuses search only when nothing is being typed in.
  await part('"/" shortcut', () => {
    const body = { tagName: 'BODY', isContentEditable: false };
    const textarea = { tagName: 'TEXTAREA' };
    const input = { tagName: 'INPUT' };
    const select = { tagName: 'SELECT' };
    const editable = { tagName: 'DIV', isContentEditable: true };
    const host = { tagName: 'MY-WIDGET', shadowRoot: { activeElement: input } };
    const other = { tagName: 'X' };
    // [what, taken as the shortcut?, target, focused element, the event's extras, its composed path]
    for (const [what, want, target, focused, extra = {}, through = [target, body]] of [
      ['"/" on the page body focuses search', true, body, body],
      ['"/" with nothing focused focuses search', true, body, null],
      ['"/" in a textarea is ignored', false, textarea, textarea],
      ['"/" in an input is ignored', false, input, input],
      ['"/" in a select is ignored', false, select, select],
      ['"/" in a contenteditable is ignored', false, editable, editable],
      ['"/" in a shadow-DOM input is ignored (retargeted to the host, path has the input)', false, host, host, {}, [input, host, body]],
      ['"/" in a closed shadow root is ignored (focus chain says so)', false, host, host, {}, [host, body]],
      ['"/" in a shadow-DOM textarea found only by the path is ignored', false, other, body, {}, [textarea, other]],
      ['IME composition is ignored', false, body, body, { isComposing: true }],
      ['keyCode 229 is ignored', false, body, body, { keyCode: 229 }],
      ['ctrlKey held is ignored', false, body, body, { ctrlKey: true }],
      ['metaKey held is ignored', false, body, body, { metaKey: true }],
      ['altKey held is ignored', false, body, body, { altKey: true }],
      ['an already handled key is ignored', false, body, body, { defaultPrevented: true }],
      ['other keys are ignored', false, body, body, { key: 'a' }],
    ]) check(what, Boolean(WE.isSlashShortcut({ key: '/', target, composedPath: () => through, ...extra }, focused)) === want);
  });

  // Tiles the user removed (settings newTabHiddenTiles): the list is checked, deduped, lower-cased and bounded before it is saved.
  await part('removed tiles', () => {
    check('default is empty', same(DEFAULTS.newTabHiddenTiles, { favorites: [], frequent: [] }));
    check('non-objects are refused', cleanHiddenTiles(null) === null && cleanHiddenTiles('x') === null);
    const c = cleanHiddenTiles({ favorites: ['https://a.test/', 'https://a.test/', 'javascript:alert(1)', 5, 'http://b.test/x'], frequent: ['Example.COM', 'bad host', 'example.com', 7] });
    check('favorites: web URLs only, deduped', same(c.favorites, ['https://a.test/', 'http://b.test/x']), JSON.stringify(c));
    check('frequent: hosts, lower-cased', same(c.frequent, ['example.com']), JSON.stringify(c));
    check('a missing list is empty', same(cleanHiddenTiles({}), { favorites: [], frequent: [] }));
    check('lists are capped', cleanHiddenTiles({ frequent: Array.from({ length: 900 }, (_, i) => `h${i}.test`) }).frequent.length === 500);
    check('validate() uses it', same(validate('newTabHiddenTiles', { favorites: ['https://a.test/'] }), { favorites: ['https://a.test/'], frequent: [] }));
  });

  // Pictures in the Ask AI box (features/newtab-images.js): what is accepted, the limits, what main keeps of a call.
  await part('Ask AI pictures', () => {
    check('limits: ten pictures of 25 MB', IMG.MAX_IMAGES === 10 && IMG.MAX_BYTES === 25 * 1024 * 1024, `${IMG.MAX_IMAGES} ${IMG.MAX_BYTES}`);
    // The type: from the MIME type, else (some systems give a dropped photo none) from the name; a stated non-picture type is not rescued by its name.
    for (const [what, file, want] of [
      ['a stated picture type', { type: 'image/png', name: 'a' }, 'image/png'],
      ['no type, a picture\'s name', { type: '', name: 'Photo.JPG' }, 'image/jpeg'],
      ['a text file named like a picture is not one', { type: 'text/plain', name: 'a.png' }, ''],
      ['HEIC is refused here as in the chat', { type: 'image/heic', name: 'a.heic' }, ''],
      ['no type, a text file\'s name', { type: '', name: 'notes.txt' }, ''],
    ]) check(`type: ${what}`, IMG.typeOf(file) === want, IMG.typeOf(file));

    const pic = (name, size = 100, type = 'image/png') => ({ name, type, size });
    let p = IMG.plan(0, [pic('a.png'), pic('b.png', 0), pic('c.txt', 10, 'text/plain'), pic('d.png', IMG.MAX_BYTES + 1)]);
    check('plan: takes the picture and leaves out the empty, the non-picture and the too big one', same(p.take.map((t) => t.file.name), ['a.png']), JSON.stringify(p.take));
    check('plan: says why each was left out', same(p.problems.map((x) => x.code), ['empty', 'notImage', 'big']), JSON.stringify(p.problems));
    p = IMG.plan(8, [pic('a.png'), pic('b.png'), pic('c.png'), pic('d.png')]);
    check('plan: with eight there already, two more fit', p.take.length === 2, String(p.take.length));
    check('plan: ...and it says two were over the limit', same(p.problems, [{ code: 'limit', name: '2' }]), JSON.stringify(p.problems));
    check('plan: a full box takes none', IMG.plan(10, [pic('a.png')]).take.length === 0);

    const bytes = (n) => new Uint8Array(n).fill(7);
    const cleaned = IMG.clean([
      { type: 'image/png', data: bytes(4).buffer, name: 'a.png' },
      { type: 'image/jpeg', data: bytes(3), name: 5 },
      { type: 'text/html', data: bytes(3) }, { type: 'image/png', data: bytes(0) }, { type: 'image/png', data: 'str' }, null, { type: 'image/gif' },
    ]);
    check('clean: main keeps only the well-formed pictures', cleaned.length === 2, String(cleaned.length));
    check('clean: ...as Buffers, with their names', Buffer.isBuffer(cleaned[0].data) && cleaned[0].data.length === 4 && cleaned[0].name === 'a.png');
    check('clean: a name that is not text is dropped', cleaned[1].name === '', String(cleaned[1].name));
    check('clean: at most ten', IMG.clean(Array.from({ length: 15 }, () => ({ type: 'image/png', data: bytes(2) }))).length === 10);
    check('clean: anything that is not a list is none', same(IMG.clean('nope'), []));
  });

  // Frames of a page that stays hidden are sent to a blank page and get their address back when it is shown.
  await part('parked TradingView frames', () => {
    const { frames, advance, set } = parkingPage();
    const a = frames[0].src; const b = frames[1].src;
    set(true);
    advance(30e3);
    check('hidden 30 s: the charts are still loaded', frames[0].src === a && frames[1].src === b);
    advance(20e3);
    check('hidden 50 s: each TradingView frame is a blank page', frames[0].src === 'about:blank' && frames[1].src === 'about:blank');
    set(false);
    check('shown: each has its address back', frames[0].src === a && frames[1].src === b);
    set(true); advance(10e3); set(false); advance(60e3);
    check('hidden and shown again within the wait: nothing was parked', frames[0].src === a && frames[1].src === b);
    set(true); advance(50e3);
    frames[0].src = 'https://s.tradingview.com/widgetembed/?symbol=A&theme=dark'; // the card changed theme while parked
    set(false);
    check('an address set meanwhile (a theme change) is kept, not overwritten', frames[0].src.endsWith('theme=dark') && frames[1].src === b);
    set(true); advance(50e3); set(false);
    check('a second round parks and restores again', frames[0].src.endsWith('theme=dark') && frames[1].src === b);
  });
  await part('parked TradingView frames: a page that loaded hidden', () => {
    const { frames, advance, set } = parkingPage(true);
    const a = frames[0].src;
    advance(50e3);
    check('a page that loaded hidden (the spare page, a background tab) parks too, with no event', frames[0].src === 'about:blank');
    set(false);
    check('…and is restored when shown', frames[0].src === a);
    check('newtab.html loads it', html.includes('<script src="newtab-park.js"></script>'));
  });
  await part('background effects rest too', () => {
    const fx = read('src/renderer/newtab-effects.js');
    check('effect: asks for no animation frame while hidden, frees its canvas after a while, and starts again when shown', /if \(document\.hidden \|\| calm\) return;/.test(fx) && /FREE_AFTER_MS/.test(fx) && /addEventListener\('visibilitychange', run\.onVisibility\)/.test(fx) && /removeEventListener\('visibilitychange', run\.onVisibility\)/.test(fx));
    check('effect: the canvas is capped in pixels (a huge window)', /MAX_PIXELS/.test(fx));
  });
  finish();
})();
