// Lumen's PDF viewer page (features/pdf-viewer.js): pdf.js (vendor/pdfjs) drawing the document named in the address (?u=<address>)
// into a normal scrolling page: canvases for the pages, a real text layer (selection, copy, the page's own find) and real links.
// The bytes come from lumen-pdf://app/data?u=… (Lumen fetches them with the tab's session and answers byte ranges).
import * as pdfjsLib from '/vendor/pdf.min.mjs';

globalThis.pdfjsLib = pdfjsLib; // pdf_viewer.mjs reads it at load
pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.mjs';
const { EventBus, PDFViewer, PDFLinkService, PDFFindController, LinkTarget } = await import('/vendor/web/pdf_viewer.mjs');

const $ = (id) => document.getElementById(id);
const container = $('viewerContainer');
const params = new URL(location.href).searchParams;
const source = params.get('u') || '';
const base = source.split('#')[0];
const fragment = new URLSearchParams(source.includes('#') ? source.slice(source.indexOf('#') + 1) : '');

const eventBus = new EventBus();
const linkService = new PDFLinkService({ eventBus, externalLinkTarget: LinkTarget.SELF, externalLinkRel: 'noopener noreferrer' });
const findController = new PDFFindController({ linkService, eventBus });
const viewer = new PDFViewer({ container, viewer: $('viewer'), eventBus, linkService, findController, textLayerMode: 1, removePageBorders: true });
linkService.setViewer(viewer);

// The message in the middle of the page: a line of text and, when something went wrong, the buttons that can get the PDF open another way.
const say = (text, actions = []) => {
  const el = $('message');
  el.replaceChildren();
  el.hidden = !text;
  if (!text) return;
  const line = document.createElement('p');
  line.textContent = text;
  el.append(line);
  if (!actions.length) return;
  const row = document.createElement('div');
  row.className = 'actions';
  for (const { label, run, primary } of actions) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    if (primary) button.className = 'primary';
    button.addEventListener('click', run);
    row.append(button);
  }
  el.append(row);
};
const nameOf = () => { try { return decodeURIComponent(new URL(base).pathname.split('/').pop() || '') || 'PDF'; } catch { return 'PDF'; } };
// The name the tab and the header show: the file's own name (what the user saved and looks for: "Chapter 7 final.pdf"), not the
// title written inside the PDF, which is often stale or another document's ("Chapter 4" in a deck reused for chapter 7). The inner
// title is used only when the address gives no real name (".../download?id=3", "view", a bare number, a blob: id); it shows on hover otherwise.
// Pure: test/units/pdf-title-units.js runs it from this file's source.
function pdfTitle(fileName, metaTitle) {
  const name = String(fileName || '').trim();
  const inner = String(metaTitle || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const stem = name.replace(/\.pdf$/i, '');
  const generic = !name || name === 'PDF' || !/[a-z]/i.test(stem) || /^[0-9a-f-]{16,}$/i.test(stem) || /^(download|view|file|document|content|getfile|attachment|pdf|print|export|index|blob|untitled)$/i.test(stem);
  if (generic && inner) return { title: inner, tip: name && name !== 'PDF' ? `${inner} (${name})` : inner };
  return { title: name || 'PDF', tip: inner && inner.toLowerCase() !== stem.toLowerCase() ? `${name}: ${inner}` : name };
}
document.title = nameOf();
$('name').textContent = nameOf();

// ---- zoom
const ZOOMS = ['page-width', 'page-fit', 'auto', '0.5', '0.75', '1', '1.25', '1.5', '2', '3', '4'];
function showScale() {
  const select = $('zoom');
  const value = viewer.currentScaleValue;
  if (ZOOMS.includes(String(value))) { select.value = String(value); return; }
  const custom = $('zoomCustom');
  custom.hidden = false;
  custom.textContent = `${Math.round(viewer.currentScale * 100)}%`;
  select.value = 'custom';
}
eventBus.on('scalechanging', showScale);
$('zoom').addEventListener('change', (e) => { if (e.target.value !== 'custom') viewer.currentScaleValue = e.target.value; });
const zoomIn = () => viewer.increaseScale({ steps: 1 });
const zoomOut = () => viewer.decreaseScale({ steps: 1 });
const zoomReset = () => { viewer.currentScaleValue = 'page-width'; }; // back to how the PDF opened
$('zoomIn').addEventListener('click', zoomIn);
$('zoomOut').addEventListener('click', zoomOut);
// Ctrl+wheel (and a trackpad pinch, which arrives the same way) zooms the document, not the page around it.
container.addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  if (e.deltaY < 0) zoomIn(); else if (e.deltaY > 0) zoomOut();
}, { passive: false });

// ---- pages
const pageBox = $('pageNumber');
// The address keeps the page being read (#page=N, replacing this entry: no history), which is what a saved session reopens the file at.
let pageTimer = 0;
function rememberPage(n) {
  clearTimeout(pageTimer);
  pageTimer = setTimeout(() => {
    try {
      const next = new URLSearchParams(fragment);
      if (n > 1) next.set('page', String(n)); else next.delete('page');
      const hash = next.toString().replace(/%2C/gi, ',');
      const u = new URL(location.href);
      u.searchParams.set('u', base + (hash ? '#' + hash : ''));
      history.replaceState(null, '', u.href);
    } catch {}
  }, 400);
}
eventBus.on('pagechanging', ({ pageNumber }) => { rememberPage(pageNumber); pageBox.value = String(pageNumber); $('prev').disabled = pageNumber <= 1; $('next').disabled = pageNumber >= viewer.pagesCount; });
$('prev').addEventListener('click', () => viewer.previousPage());
$('next').addEventListener('click', () => viewer.nextPage());
pageBox.addEventListener('change', () => {
  const n = Math.round(Number(pageBox.value));
  if (Number.isFinite(n) && n >= 1 && n <= viewer.pagesCount) viewer.currentPageNumber = n; else pageBox.value = String(viewer.currentPageNumber);
});
pageBox.addEventListener('focus', () => pageBox.select());

// ---- find
const findBar = $('findBar');
const findInput = $('findInput');
function openFind() { findBar.hidden = false; findInput.focus(); findInput.select(); if (findInput.value) runFind(''); }
function closeFind() { findBar.hidden = true; eventBus.dispatch('findbarclose', { source: window }); container.focus(); }
function runFind(type) {
  eventBus.dispatch('find', { source: window, type, query: findInput.value, caseSensitive: $('findCase').checked, entireWord: false, highlightAll: true, findPrevious: type === 'again' ? runFind.back : false, matchDiacritics: false });
}
findInput.addEventListener('input', () => runFind(''));
$('findCase').addEventListener('change', () => runFind('casesensitivitychange'));
findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !isImeEnter(e)) { e.preventDefault(); runFind.back = e.shiftKey; runFind('again'); } else if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
});
$('findNext').addEventListener('click', () => { runFind.back = false; runFind('again'); });
$('findPrev').addEventListener('click', () => { runFind.back = true; runFind('again'); });
$('findClose').addEventListener('click', closeFind);
$('findButton').addEventListener('click', openFind);
const showCount = ({ matchesCount }) => {
  const { current, total } = matchesCount || {};
  $('findCount').textContent = !findInput.value ? '' : total ? `${current} of ${total}` : 'No matches';
};
eventBus.on('updatefindmatchescount', ({ matchesCount }) => showCount({ matchesCount }));
eventBus.on('updatefindcontrolstate', ({ matchesCount, state }) => { showCount({ matchesCount }); findInput.classList.toggle('notfound', state === 1); });

// ---- keys the page itself doesn't scroll for
document.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); openFind(); } else if (mod && (e.key === '=' || e.key === '+' || e.code === 'NumpadAdd')) { e.preventDefault(); zoomIn(); } else if (mod && (e.key === '-' || e.code === 'NumpadSubtract')) { e.preventDefault(); zoomOut(); } else if (mod && (e.key === '0' || e.code === 'Numpad0')) { e.preventDefault(); zoomReset(); } else if (e.key === 'Escape' && !findBar.hidden) closeFind();
  else if (!mod && !e.altKey && document.activeElement && !/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName) && ['Home', 'End', 'PageUp', 'PageDown', ' ', 'ArrowUp', 'ArrowDown'].includes(e.key)) container.focus({ preventScroll: true }); // keys go to the scroller
});

// ---- save, print
// Save writes the bytes this page already has: asking the site again fails for a link that works once (a course site's signed file
// link), and Lumen keeps its own copy only for a short while. Before the PDF has opened, Save asks main for it (/data?dl=1).
const saveName = () => { const name = nameOf().replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '_').slice(0, 120) || 'document'; return /\.pdf$/i.test(name) ? name : `${name}.pdf`; };
let saving = false;
$('download').addEventListener('click', (e) => {
  const doc = viewer.pdfDocument;
  if (!doc) { $('download').href = `/data?${new URLSearchParams({ u: base, dl: '1' })}`; return; }
  e.preventDefault();
  if (saving) return;
  saving = true;
  doc.getData().then((bytes) => {
    const href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    const a = Object.assign(document.createElement('a'), { href, download: saveName() });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 60 * 1000);
  }).catch((err) => console.warn('pdf: could not save', err && err.message)).finally(() => { saving = false; });
});
$('print').addEventListener('click', () => window.lumenPdfHost?.print());

// ---- open
const password = $('password');
let pendingPassword = null;
password.addEventListener('submit', (e) => { e.preventDefault(); if (!pendingPassword) return; const cb = pendingPassword; pendingPassword = null; password.hidden = true; cb($('passwordInput').value); $('passwordInput').value = ''; });

// The first page's text, for Organize (main.js readFileText, through executeJavaScript: the page has no IPC): at most `max` characters, nothing for a PDF that did not open.
let docOpened;
let docReady;
const armDoc = () => { docReady = new Promise((resolve) => { docOpened = resolve; }); };
armDoc();
async function firstPageText(max = 300) {
  const d = await docReady;
  if (!d) return '';
  try {
    const content = await (await d.getPage(1)).getTextContent();
    return content.items.map((item) => item.str || '').join(' ').replace(/\s+/g, ' ').trim().slice(0, max);
  } catch { return ''; }
}

// ---- when the PDF does not open
// The viewer is never left on a toast: whatever happens, the page ends on the PDF or on a message that says what went wrong, with the buttons
// that can get the file open another way.
const WATCH_MS = 3000; // Chrome's viewer must have replaced this page within this long, or the message below says so
let attempt = 0; // the current try (an answer to an older one is ignored)
const reasonOf = (err) => {
  const status = Number(err && err.status) || 0;
  if (status === 401 || status === 403 || status === 410) return 'The site refused the link to this PDF. It may have expired or need you to sign in again: open it again from the site.';
  if (status >= 400) return `The site answered with an error (${status}) instead of the PDF.`;
  if (err && err.name === 'InvalidPDFException') return 'The site sent something that is not a PDF (a web page or a damaged file).';
  return 'Lumen could not read this PDF.';
};
const FALLBACK_WHY = {
  download: 'The site sent a download instead of a PDF page, so Chrome’s viewer could not show it either.',
  load: 'Chrome’s viewer could not load it either.',
  moved: 'The tab went somewhere else before Chrome’s viewer opened.',
};
function failed(text, { chrome = true } = {}) {
  console.warn('pdf: showing the message:', text);
  say(text, [
    { label: 'Try again', primary: true, run: () => open({ fresh: true }) },
    ...(chrome && window.lumenPdfHost?.openInChrome ? [{ label: 'Open in Chrome’s viewer', run: () => handOff('opened from the message', '') }] : []),
    { label: 'Download', run: () => $('download').click() }, // (the same Save as the toolbar's)
  ]);
}
// Chrome's viewer shows the same address in place of this page. The answer says whether that happened; with none in WATCH_MS, say so.
async function handOff(why, before) {
  const mine = attempt;
  say('Opening in Chrome’s PDF viewer…');
  const watchdog = setTimeout(() => { if (mine === attempt) failed(`${before}Chrome’s PDF viewer is taking a while to open.`); }, WATCH_MS);
  let result = null;
  try { result = await window.lumenPdfHost.openInChrome(why); } catch { /* answered below */ }
  clearTimeout(watchdog);
  if (mine !== attempt || (result && result.ok)) return; // (when it worked, this page is already gone)
  failed(`${before}${FALLBACK_WHY[result && result.why] || 'Chrome’s viewer could not be opened.'}`, { chrome: !(result && result.why === 'download') });
}

async function open({ fresh = false } = {}) {
  const mine = ++attempt;
  if (!source) { say('There is no PDF in this address.'); return; }
  if (fresh) armDoc();
  say('Opening…');
  const task = pdfjsLib.getDocument({
    url: `/data?${new URLSearchParams(fresh ? { u: base, fresh: '1' } : { u: base })}`, // (fresh: not the copy main kept of an earlier try)
    cMapUrl: '/vendor/cmaps/', cMapPacked: true, standardFontDataUrl: '/vendor/standard_fonts/', wasmUrl: '/vendor/wasm/', iccUrl: '/vendor/iccs/',
    isEvalSupported: false, enableXfa: false,
    fontExtraProperties: true, // (keeps each font's name, which hidePlaceholderFont reads)
    useSystemFonts: true, // (a font a PDF does not carry, such as Symbol, Cambria Math or MT Extra from slides and homework, uses the one installed instead of a box)
  });
  task.onPassword = (update, reason) => {
    say('');
    $('passwordText').textContent = reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD ? 'That password is not right. Try again.' : 'This PDF is password protected.';
    pendingPassword = update;
    password.hidden = false;
    $('passwordInput').focus();
  };
  let doc;
  try { doc = await task.promise; } catch (err) {
    docOpened(null);
    if (mine !== attempt) return;
    const why = `${(err && err.name) || 'Error'}: ${(err && err.message) || ''}`;
    console.warn('pdf: could not open', why);
    if (err && err.name === 'PasswordException') { say('This PDF needs its password.'); return; }
    if (err && err.name === 'MissingPDFException') { failed('The PDF could not be found. It may have been moved or deleted, or its link may have expired.', { chrome: false }); return; }
    const reason = reasonOf(err);
    // pdf.js can refuse a file Chromium's own viewer shows: the same address goes to Chrome's viewer instead of ending on an error.
    // (Not when the site answered with an error status: Chrome would get the same answer.)
    if (window.lumenPdfHost?.openInChrome && !(Number(err && err.status) >= 400)) { handOff(why, `${reason} `); return; }
    failed(reason);
    return;
  }
  if (mine !== attempt) return;
  say('');
  setTimeout(() => $('viewer').classList.add('sized'), 4000); // (never hidden for good, whatever happens to the first size)
  docOpened(doc);
  viewer.setDocument(doc);
  doc.getPage(1).then((page) => watchFonts(page.commonObjs)).catch(() => {});
  linkService.setDocument(doc, null);
  $('pageCount').textContent = `/ ${doc.numPages}`;
  pageBox.value = '1';
  pageBox.disabled = false;
  $('prev').disabled = true;
  $('next').disabled = doc.numPages < 2;
  doc.getMetadata().then(({ info }) => { const shown = pdfTitle(nameOf(), info && info.Title); document.title = shown.title; $('name').textContent = shown.title; $('name').title = shown.tip; }).catch(() => {});
  eventBus.on('pagesinit', () => {
    const z = fragment.get('zoom');
    const zoomValue = z && /^\d+(\.\d+)?$/.test(z.split(',')[0]) ? String(Number(z.split(',')[0]) / 100) : z === 'page-fit' || z === 'page-width' ? z : 'page-width';
    const page = Number(fragment.get('page'));
    initial = { zoomValue, page: Number.isInteger(page) && page >= 1 && page <= doc.numPages ? page : 0 };
    refresh(); // (a view with no size yet waits: the first resize applies it)
    container.focus({ preventScroll: true });
  });
}

// What the user sees must not wait for a scroll. pdf.js draws the pages in view when the document opens, when the view scrolls and when
// the app tells it to; a tab opened behind another one (or while the window was being laid out) has a view of no size, so its pages were
// sized for nothing and drawn for nothing, and nothing told the viewer when the view got its size or came to the front. So: the first scale
// and page wait for a real size, and every change of size or of visibility (and a moment after the document opens) re-applies a "fit"
// scale and asks pdf.js to draw what is in view.
let initial = null;
let sizedAt = '';
function refresh() {
  const w = container.clientWidth; const h = container.clientHeight;
  if (!viewer.pdfDocument || !w || !h) return;
  if (initial) {
    const { zoomValue, page } = initial;
    initial = null;
    viewer.currentScaleValue = zoomValue;
    if (page) viewer.currentPageNumber = page;
    showScale();
    $('viewer').classList.add('sized');
  } else if (sizedAt !== `${w}x${h}` && ['page-width', 'page-fit', 'auto'].includes(String(viewer.currentScaleValue))) {
    const fit = viewer.currentScaleValue;
    viewer.currentScaleValue = fit; // (the fit scale is worked out again for the new size)
  }
  sizedAt = `${w}x${h}`;
  viewer.update();
}
new ResizeObserver(refresh).observe(container);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
window.addEventListener('focus', refresh);
eventBus.on('pagesloaded', () => { requestAnimationFrame(refresh); setTimeout(refresh, 300); });

// What main.js's keyboard handling and the AI's tools call (the page has no IPC of its own).
// Apple's LastResort is the placeholder a Mac export embeds where the source font had no glyph (a dot accent on an equation's ε): its glyphs are boxes with a "?".
// The character is not in the file, so the box only adds noise. pdf.js hands each loaded font to commonObjs: give that font an empty outline.
const hidePlaceholderFont = (font) => { if (font && /LastResort/i.test(font.name || '') && typeof font.getPathGenerator === 'function') { font.getPathGenerator = () => new Path2D(); font.disableFontFace = true; } };
const watchFonts = (commons) => { const resolve = commons.resolve; commons.resolve = function (id, data) { hidePlaceholderFont(data); return resolve.call(this, id, data); }; };
window.lumenPdf = {
  find: openFind, zoomIn, zoomOut, zoomReset, firstPageText,
  state: () => ({ page: viewer.currentPageNumber, pages: viewer.pagesCount, scale: viewer.currentScale, scrollTop: Math.round(container.scrollTop), scrollMax: Math.max(0, container.scrollHeight - container.clientHeight), height: container.clientHeight }),
};
// A font pdf.js cannot draw (a math accent from an equation editor, an odd symbol font) shows as a box: Chrome's viewer draws the same file with its own font engine.
if (window.lumenPdfHost?.openInChrome) { const b = $('chromeView'); b.hidden = false; b.addEventListener('click', () => handOff('opened by the user', '')); }
open();
