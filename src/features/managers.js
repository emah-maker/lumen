// The Bookmarks, Reading list and Downloads pages (renderer/bookmarks.html, readinglist.html, downloads.html), and lumen://tasks
// (renderer/mission.html, whose calls are main.js's: features/mission-control.js).
// Like the History page, each is a local file in an ordinary tab. Only a tab opened as that page
// gets managers-preload.js, the preload exposes its API only to that page's own document, and
// every call below checks that it came from the top frame of such a tab showing that page. The AI
// agent never sees these tabs (agent.js agentUrl: no file:// pages), so it can't drive them.
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const bookmarkHtml = () => require('./bookmark-html'); // (bookmark import/export, loaded on first use)
const chatPage = require('./chat-page'); // lumen://chat opens and is switched to like these pages, with its own preload

const BOOKMARKS_URL = pathToFileURL(path.join(__dirname, '..', 'renderer', 'bookmarks.html')).href;
const DOWNLOADS_URL = pathToFileURL(path.join(__dirname, '..', 'renderer', 'downloads.html')).href;
const READINGLIST_URL = pathToFileURL(path.join(__dirname, '..', 'renderer', 'readinglist.html')).href;
const MISSION_URL = pathToFileURL(path.join(__dirname, '..', 'renderer', 'mission.html')).href; // lumen://tasks: everything the AI is doing (features/mission-control.js)
const AUTOMATIONS_URL = pathToFileURL(path.join(__dirname, '..', 'renderer', 'automations.html')).href; // lumen://automations (features/automations-runtime.js; main.js answers it)
const PAGES = { bookmarks: BOOKMARKS_URL, readinglist: READINGLIST_URL, downloads: DOWNLOADS_URL, tasks: MISSION_URL, automations: AUTOMATIONS_URL, chat: chatPage.CHAT_URL };
const PRELOAD = path.join(__dirname, 'managers-preload.js');
const preloadFor = (page) => (page === 'chat' ? chatPage.PRELOAD : PRELOAD);

const pageOf = (url) => {
  const bare = String(url || '').split(/[?#]/)[0];
  return Object.keys(PAGES).find((k) => bare === PAGES[k]) || null;
};

const MAX_TITLE = 500;
const MAX_FOLDER = 500; // a path: 'Work/Projects/2026'
const cleanTitle = (t) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE);
const cleanFolder = (f) => String(f ?? '').split('/').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean).join('/').slice(0, MAX_FOLDER);
const webUrl = (u) => {
  try {
    const parsed = new URL(String(u).trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
};

// deps: { ipcMain, dialog, win, tabs, alive, openTab, switchTab, bookmarks, saveBookmarks(list, layout?), bookmarkLayout() (settings.bookmarkLayout),
//         bookmarksChanged, downloads, hostOf, readingList (the store, made on first use), readingIcon(host) }
function createManagers(deps) {
  // The file pickers, replaceable by tests (test/e2e/managers.js): native dialogs can't be clicked there.
  const pickers = {
    save: (w, options) => deps.dialog.showSaveDialog(w, options),
    open: (w, options) => deps.dialog.showOpenDialog(w, options),
  };
  // A manager tab: the tab records which page it was opened as (tab.managerPage).
  const tabFor = (event, page) => deps.tabs().find((t) => t.managerPage === page && deps.alive(t) && t.view.webContents === event.sender);
  const fromPage = (event, page) => Boolean(tabFor(event, page))
    && event.senderFrame === event.sender.mainFrame && pageOf(event.senderFrame?.url) === page;

  // One tab per page: switch to it if it's open.
  function open(page) {
    const existing = deps.tabs().find((t) => t.managerPage === page && deps.alive(t) && pageOf(t.view.webContents.getURL()) === page);
    if (existing) { deps.switchTab(existing.id); return existing.id; }
    return deps.openTab(PAGES[page], { managerPage: page }).id;
  }

  // ---- bookmarks ----
  const list = () => deps.bookmarks().map((b) => ({ url: b.url, title: b.title || '', folder: b.folder || '' }));
  function save(next, layout) {
    deps.saveBookmarks(next.map((b) => ({ url: b.url, title: b.title, ...(b.folder ? { folder: b.folder } : {}) })), layout);
    deps.bookmarksChanged();
    pushBookmarks();
  }
  function add({ url, title, folder } = {}) {
    const href = webUrl(url);
    if (!href) return { ok: false, error: 'Enter a web address (http or https).' };
    const all = list();
    if (all.some((b) => b.url === href)) return { ok: false, error: 'That page is already bookmarked.' };
    all.push({ url: href, title: cleanTitle(title) || deps.hostOf(href) || href, folder: cleanFolder(folder) });
    save(all);
    return { ok: true };
  }
  function update({ url, title, newUrl, folder } = {}) {
    const all = list();
    const entry = all.find((b) => b.url === url);
    if (!entry) return { ok: false, error: 'That bookmark no longer exists.' };
    const href = newUrl === undefined ? entry.url : webUrl(newUrl);
    if (!href) return { ok: false, error: 'Enter a web address (http or https).' };
    if (href !== entry.url && all.some((b) => b.url === href)) return { ok: false, error: 'Another bookmark already has that address.' };
    entry.url = href;
    if (title !== undefined) entry.title = cleanTitle(title) || deps.hostOf(href) || href;
    if (folder !== undefined) entry.folder = cleanFolder(folder);
    save(all);
    return { ok: true };
  }
  function remove(url) {
    const all = list();
    const next = all.filter((b) => b.url !== url);
    if (next.length === all.length) return false;
    save(next);
    return true;
  }
  // Undo of a removal (the Bookmarks page): the bookmark goes back where it was in the list.
  function restore({ url, title, folder, index } = {}) {
    const href = webUrl(url);
    if (!href) return { ok: false, error: 'Enter a web address (http or https).' };
    const all = list();
    if (all.some((b) => b.url === href)) return { ok: true }; // already back (added again by hand)
    const at = Number.isInteger(index) ? Math.max(0, Math.min(index, all.length)) : all.length;
    all.splice(at, 0, { url: href, title: cleanTitle(title) || deps.hostOf(href) || href, folder: cleanFolder(folder) });
    save(all);
    return { ok: true };
  }
  // Adds bookmarks from a Netscape file, skipping addresses already bookmarked. Folders inside folders, the file's order and its
  // empty folders come along (bookmark-html.js mergeImport, into settings.bookmarkLayout).
  const stored = () => list().map((b) => ({ url: b.url, title: b.title, ...(b.folder ? { folder: b.folder } : {}) }));
  // Returns { added, trimmed, tooLarge }: trimmed when the file held more links than one import takes, tooLarge when what is left after
  // the icons are cut out is still over the limit (nothing is read then).
  function importDetailed(raw) {
    const lib = bookmarkHtml();
    const html = lib.stripIcons(raw);
    if (html.length > lib.MAX_TEXT) return { added: 0, trimmed: false, tooLarge: true };
    const parsed = lib.parseNetscapeTree(html);
    const urls = new Map();
    const items = [];
    for (const b of parsed.list) {
      const href = webUrl(b.url);
      if (!href || urls.has(b.url)) continue;
      urls.set(b.url, href);
      const folder = cleanFolder(b.folder);
      items.push({ url: href, title: cleanTitle(b.title) || deps.hostOf(href) || href, ...(folder ? { folder } : {}) });
    }
    const order = {};
    for (const [p, keys] of Object.entries(parsed.order)) order[p] = keys.map((k) => (k.startsWith('u:') ? (urls.has(k.slice(2)) ? `u:${urls.get(k.slice(2))}` : null) : k)).filter(Boolean);
    const merged = lib.mergeImport(stored(), deps.bookmarkLayout?.(), { list: items, folders: parsed.folders, order });
    if (merged.added || merged.emptyAdded) save(merged.list, deps.bookmarkLayout ? merged.layout : undefined);
    return { added: merged.added, trimmed: Boolean(parsed.trimmed), tooLarge: false };
  }
  const importHtml = (raw) => importDetailed(raw).added;
  const exportHtml = () => bookmarkHtml().toNetscape(stored(), deps.bookmarkLayout?.());

  function pushBookmarks() {
    for (const t of deps.tabs()) if (t.managerPage === 'bookmarks' && deps.alive(t)) t.view.webContents.send('bookmarks:changed');
  }
  function pushReadingList() {
    for (const t of deps.tabs()) if (t.managerPage === 'readinglist' && deps.alive(t)) t.view.webContents.send('readinglist:changed');
  }
  function pushDownloads() {
    for (const t of deps.tabs()) if (t.managerPage === 'downloads' && deps.alive(t)) t.view.webContents.send('downloads:changed');
  }

  function setup() {
    const { ipcMain } = deps;
    const on = (channel, page, fn, denied) => ipcMain.handle(channel, (event, ...args) => (fromPage(event, page) ? fn(event, ...args) : denied));
    on('bookmarks:list', 'bookmarks', () => list(), []);
    on('bookmarks:add', 'bookmarks', (_e, b) => add(b), { ok: false, error: 'Not allowed' });
    on('bookmarks:update', 'bookmarks', (_e, b) => update(b), { ok: false, error: 'Not allowed' });
    on('bookmarks:remove', 'bookmarks', (_e, url) => remove(url), false);
    on('bookmarks:restore', 'bookmarks', (_e, b) => restore(b), { ok: false, error: 'Not allowed' });
    on('bookmarks:open', 'bookmarks', (_e, url) => { const href = webUrl(url); if (href) deps.openTab(href); return Boolean(href); }, false);
    on('bookmarks:export', 'bookmarks', async () => {
      const w = deps.win();
      const { canceled, filePath } = await pickers.save(w, {
        title: 'Export Bookmarks', defaultPath: 'bookmarks.html', filters: [{ name: 'Bookmarks (HTML)', extensions: ['html', 'htm'] }],
      });
      if (canceled || !filePath) return { ok: false };
      await fs.promises.writeFile(filePath, exportHtml(), 'utf8');
      return { ok: true, count: list().length };
    }, { ok: false });
    on('bookmarks:import', 'bookmarks', async () => {
      const w = deps.win();
      const { canceled, filePaths } = await pickers.open(w, {
        title: 'Import Bookmarks', properties: ['openFile'], filters: [{ name: 'Bookmarks (HTML)', extensions: ['html', 'htm'] }],
      });
      if (canceled || !filePaths?.[0]) return { ok: false };
      const stat = await fs.promises.stat(filePaths[0]);
      if (stat.size > bookmarkHtml().MAX_RAW) return { ok: false, tooLarge: true };
      const r = importDetailed(await fs.promises.readFile(filePaths[0], 'utf8'));
      if (r.tooLarge) return { ok: false, tooLarge: true };
      return { ok: true, added: r.added, ...(r.trimmed ? { trimmed: true, max: bookmarkHtml().MAX_IMPORT } : {}) };
    }, { ok: false });

    // The Reading list page. Opening a page marks it read; every change reaches the page through the store's own change event (main.js).
    const reading = () => deps.readingList();
    const withIcon = (e) => ({ url: e.url, title: e.title, host: e.host, savedAt: e.savedAt, read: e.read, icon: deps.readingIcon?.(e.host) || '' });
    on('readinglist:list', 'readinglist', () => reading().list().map(withIcon), []);
    on('readinglist:open', 'readinglist', (e, url, opts) => { const href = webUrl(url); if (!href || !reading().has(href)) return false; reading().markRead(href); if (!(opts?.peek && deps.peek?.(href, e.sender))) deps.openTab(href); return true; }, false); // [link peek] a click peeks (a tab when Link Peek is off); Ctrl+click or a middle click opens a tab
    on('readinglist:remove', 'readinglist', (_e, url) => reading().remove(String(url)), false);
    on('readinglist:restore', 'readinglist', (_e, item) => reading().restore(item), false);
    on('readinglist:mark', 'readinglist', (_e, url, read) => reading().markRead(String(url), read !== false), false);
    on('readinglist:markall', 'readinglist', () => reading().markAllRead(), 0);

    on('downloads:list', 'downloads', () => deps.downloads.summary(), []);
    on('downloads:act', 'downloads', (_e, id, action) => deps.downloads.act(Number(id), String(action)), false);
    on('downloads:folder', 'downloads', () => { deps.openFolder(); return true; }, false);
  }

  return { setup, open, fromPage, pageOf, PAGES, PRELOAD, preloadFor, pushDownloads, pushReadingList, pushBookmarks, pickers, add, update, remove, restore, importHtml, exportHtml, list };
}

module.exports = { createManagers, pageOf, BOOKMARKS_URL, READINGLIST_URL, DOWNLOADS_URL, MISSION_URL, PRELOAD, preloadFor };
