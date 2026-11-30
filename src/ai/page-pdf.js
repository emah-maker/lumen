// [save as pdf] save_pdf: the tab printed to a PDF (what Ctrl+P → Save as PDF makes), saved in the Downloads folder (Lumen's download
// location when one is set) under the page's title or the model's file name, never over another file and never outside that folder, listed
// with the downloads and, in a chat, attached to that chat as a file, so upload_file can put it on a site by its ref without access to the
// user's files. Loaded on the first such call (perf-budget's module count).
const fs = require('fs');
const path = require('path');

const MAX_NAME = 80;
const PAPER = ['Letter', 'Legal', 'Tabloid', 'A3', 'A4', 'A5']; // (features/print-options.js PAPER: the names Electron's printToPDF knows)
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i; // Windows device names: "NUL.pdf" is no file

class PdfError extends Error {} // a message for the model, as it is

// "Unofficial Transcript | Banner" -> "Unofficial Transcript - Banner": what is left once a name is safe for a file in the folder.
function cleanStem(text) {
  const stem = String(text || '').replace(/\s*\|\s*/g, ' - ').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^[. ]+|[. ]+$/g, '').slice(0, MAX_NAME).trim().replace(/[. ]+$/, '');
  return RESERVED.test(stem.split('.')[0]) ? `${stem}_` : stem;
}

// "Unofficial Transcript | Banner" -> "Unofficial Transcript - Banner.pdf"
function pdfName(title, url = '') {
  let host = '';
  try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { /* no address */ }
  return `${cleanStem(title) || cleanStem(host) || 'Page'}.pdf`;
}

// The model's `filename`: a plain name for a file in the download folder, never a path. A folder part, "..", a drive or an absolute path is
// refused (not quietly cut down to its last part: the model learns the PDF always goes to the Downloads folder). ".pdf" is added when missing.
// -> the file name, or '' when none was asked for.
function requestedName(filename) {
  if (filename === undefined || filename === null || filename === '') return '';
  if (typeof filename !== 'string') throw new PdfError('filename must be text: a file name such as "Lab report.pdf".');
  const raw = filename.trim();
  if (/[\\/]/.test(raw) || /^[a-z]:/i.test(raw) || path.isAbsolute(raw) || /^\.+$/.test(raw)) {
    throw new PdfError('filename must be a file name only, not a path or folder: the PDF is always saved in the Downloads folder.');
  }
  const stem = cleanStem(raw.replace(/\.pdf$/i, ''));
  if (!stem) throw new PdfError('That filename has no usable characters. Leave it out to name the PDF after the page.');
  return `${stem}.pdf`;
}

// `name` in `dir`, or "name (2).pdf", "name (3).pdf"... when it is taken.
function freePath(dir, name) {
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 1; i < 1000; i++) {
    const file = path.join(dir, i === 1 ? name : `${stem} (${i})${ext}`);
    if (!fs.existsSync(file)) return file;
  }
  throw new PdfError('The Downloads folder already has too many files of that name.');
}

// Is `file` directly in `dir` (not in a subfolder, not anywhere else)?
function inFolder(dir, file) {
  const rel = path.relative(path.resolve(dir), path.resolve(file));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel) && !/[\\/]/.test(rel);
}

// The tool's options -> webContents.printToPDF's. landscape; background (graphics, on unless false); paper (a known size, else the page's own
// CSS size, as Chrome's Save as PDF does); pages ("1-3, 5", checked like the print preview's box; "all" or none: every page).
function printOptions(input = {}) {
  const out = { printBackground: input.background !== false, landscape: input.landscape === true };
  if (input.paper !== undefined && input.paper !== null && input.paper !== '') {
    const paper = PAPER.find((p) => p.toLowerCase() === String(input.paper).trim().toLowerCase());
    if (!paper) throw new PdfError(`paper must be one of ${PAPER.join(', ')}.`);
    out.pageSize = paper;
  } else out.preferCSSPageSize = true;
  const pages = input.pages === undefined || input.pages === null ? '' : String(input.pages).trim();
  if (pages && !/^all$/i.test(pages)) {
    const parsed = require('../features/print-options').parseRanges(pages);
    if (!parsed.ok) throw new PdfError('pages must be page numbers and ranges such as "1-3, 5".');
    out.pageRanges = parsed.text;
  }
  return out;
}

// A page still settling can fail once; asking again a moment later works (as the print preview does). A range past the last page is said plainly.
async function printOf(wc, options) {
  try { return await wc.printToPDF(options); } catch (err) {
    if (options.pageRanges && /range|page/i.test(String(err?.message || ''))) throw new PdfError(`The page has fewer pages than pages:"${options.pageRanges}" asks for. Leave pages out to save them all.`);
    await new Promise((r) => setTimeout(r, 400));
    if (wc.isDestroyed()) throw err;
    return wc.printToPDF(options);
  }
}

// How many pages a PDF Chromium printed has (its page objects).
const pageCount = (data) => (Buffer.from(data).toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g) || []).length;

// -> the tool's answer. dir: the download folder; input: the tool's own arguments (filename, landscape, background, paper, pages); uploads +
// chatId: the chat's file store (features/upload-files.js), when there is a chat; onSaved(file): lists it (the downloads list, Recent files).
async function savePagePdf(wc, { dir, input = {}, uploads = null, chatId = null, onSaved = () => {} } = {}) {
  const url = wc.getURL();
  if (!/^(https?|file):/i.test(url)) throw new PdfError('Only web pages and local files can be saved as a PDF.');
  if (!dir) throw new PdfError('No Downloads folder to save the PDF in.');
  const name = requestedName(input.filename) || pdfName(wc.getTitle(), url); // (both checked before printing: a bad argument costs no print)
  const options = printOptions(input);
  const data = await printOf(wc, options);
  if (!data?.length) throw new PdfError('The page printed as an empty PDF. Wait for it to load and try again.');
  fs.mkdirSync(dir, { recursive: true });
  let file = '';
  for (let tries = 0; !file; tries++) {
    const next = freePath(dir, name);
    if (!inFolder(dir, next)) throw new PdfError('filename must be a file name only: the PDF is always saved in the Downloads folder.');
    try { fs.writeFileSync(next, data, { flag: 'wx' }); file = next; } catch (err) { if (err.code !== 'EEXIST' || tries > 5) throw err; } // (wx: never over a file that appeared meanwhile)
  }
  try { onSaved(file); } catch { /* listing it is a nicety */ }
  const pages = pageCount(data);
  const lines = [`Saved ${url} as a PDF${pages ? ` (${pages} page${pages === 1 ? '' : 's'})` : ''}: ${file}`, `File name: ${path.basename(file)}`];
  // (what the name came from, so a model does not save again to rename it: a round-13 run saved twice and left a stray PDF)
  if (!requestedName(input.filename)) lines.push(`No filename was given, so it is named after the page's title. If the user wanted another name, tell them this one: saving again would make a second file. Pass filename the first time.`);
  if (path.basename(file) !== name) lines.push(`A file named ${name} was already there, so this one is ${path.basename(file)}.`);
  if (uploads && chatId != null) {
    try {
      const stashed = uploads.stash({ name: path.basename(file), type: 'application/pdf', data });
      const [held] = uploads.adopt(chatId, [stashed.ref]);
      if (held) lines.push(`Attached to this chat as file ref ${held.ref}: upload_file files:["${held.ref}"] puts it on a site.`);
    } catch (err) { lines.push(`(Not attached to the chat: ${err.message})`); }
  }
  return lines.join('\n');
}

module.exports = { savePagePdf, pdfName, requestedName, freePath, inFolder, printOptions, pageCount, PAPER, PdfError };
