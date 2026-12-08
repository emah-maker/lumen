// Tabs, groups, session and import fixes (plain Node): Ungroup sticks, Undo Organize leaves no dangling group,
// crash recovery keeps live groups, Reopen Closed Window vs tab past the 50-tab cap, a browser import that keeps what it could read.
const fs = require('fs');
const path = require('path');
const { createTabGroups } = require('../../src/browser/tab-groups');
const { windowComesFirst } = require('../../src/features/closed-tabs');
const importer = require('../../src/browser/importer');

let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${detail}`}`); };

function window_(specs, mode = 'topic') {
  let tabs = [];
  const g = createTabGroups({
    getTabs: () => tabs, setTabs: (l) => { tabs = l; },
    urlOf: (t) => t.sleepUrl || '', titleOf: (t) => t.sleepTitle || '',
    textOf: () => '', isWeb: (u) => /^https?:\/\//i.test(u), mode: () => mode, aiTopics: () => false,
  });
  let id = 1;
  for (const [title, url, extra = {}] of specs) tabs.push({ id: id++, sleeping: true, sleepTitle: title, sleepUrl: url, groupId: null, userRemoved: false, ...extra });
  return { g, tabs: () => tabs };
}
const RECIPES = [['Easy Banana Bread Recipe', 'https://a.example/banana-bread'], ['Chocolate Chip Cookie Recipes', 'https://b.example/cookies'], ['Classic Pancake Recipe', 'https://c.example/pancakes']];

// 2. the menu's Ungroup keeps the tabs out; ungroupAll stays plain (organize uses it)
{
  const w = window_(RECIPES);
  const id = w.g.create('Recipes', [1, 2, 3]).id;
  w.g.ungroupByUser(id);
  check('Ungroup: tabs leave the group', w.tabs().every((t) => !t.groupId) && !w.g.groups.has(id));
  check('Ungroup: tabs are marked userRemoved so auto-grouping leaves them', w.tabs().every((t) => t.userRemoved === true));
  const v = window_(RECIPES);
  const id2 = v.g.create('Recipes', [1, 2, 3]).id;
  v.g.ungroupAll(id2);
  check('ungroupAll alone does not mark the tabs', v.tabs().every((t) => !t.groupId && !t.userRemoved));
}

// 3. Undo Organize: a tab that joined an organize-made group meanwhile does not keep a dead groupId
{
  const w = window_(RECIPES.map(([a, b]) => [a, b, { userRemoved: true }]));
  check('organize made a group', w.g.organizeByTopic() >= 1);
  const made = w.tabs()[0].groupId;
  w.tabs().push({ id: 99, sleeping: true, sleepTitle: 'Late', sleepUrl: 'https://z.example/late', groupId: made, userRemoved: false });
  check('undo works', w.g.undoOrganize() === true);
  check('no tab points at a group that is gone', w.tabs().every((t) => !t.groupId || w.g.groups.has(t.groupId)), JSON.stringify(w.tabs().map((t) => t.groupId)));
  const c = window_(RECIPES);
  c.tabs()[0].groupId = 42;
  c.g.cleanup();
  check('cleanup drops a groupId with no group', c.tabs()[0].groupId === null);
}

// Merge Similar Groups with a pinned tab in the group that goes away: it still counts, can be undone, and leaves no dead groupId
{
  const w = window_([['Tokyo trip a', 'https://a.example/a'], ['Tokyo trip b', 'https://b.example/b'], ['Tokyo trip c', 'https://c.example/c'], ['Tokyo trip d', 'https://d.example/d']]);
  w.g.create('Tokyo Trip', [1, 2], { auto: true });
  const from = w.g.create('Tokyo Trip', [3, 4], { auto: true });
  w.tabs()[2].pinned = true;
  const gone = w.g.mergeGroups();
  check('merge with a pinned tab in the merged-away group counts it', gone === 1, String(gone));
  check('...and can be undone', w.g.canUndo() === true);
  check('...no tab points at a group that is gone', w.tabs().every((t) => !t.groupId || w.g.groups.has(t.groupId)) && !w.tabs().find((t) => t.id === 3).groupId && !w.g.groups.has(from.id));
  check('...the kept group is not renamed (2)', [...w.g.groups.values()].every((g) => !/(2)/.test(g.name)), JSON.stringify([...w.g.groups.values()].map((g) => g.name)));
}

// 8. crash recovery: a saved group never replaces a live group of the same id
{
  const w = window_(RECIPES);
  const live = w.g.create('Startup', [1]).id;
  const savedIds = [live, live + 1];
  const map = w.g.restore([{ id: savedIds[0], name: 'Old one', color: 'red' }, { id: savedIds[1], name: 'Old two', color: 'blue' }], { fresh: true });
  check('the live group keeps its name', w.g.groups.get(live).name === 'Startup');
  check('both saved groups were added under new ids', w.g.groups.size === 3 && map.has(savedIds[0]) && map.get(savedIds[0]) !== live && w.g.groups.get(map.get(savedIds[0])).name === 'Old one');
  check('a saved id that is free is kept', w.g.groups.get(map.get(savedIds[1]) ?? savedIds[1]).name === 'Old two');
  const plain = window_(RECIPES);
  const m2 = plain.g.restore([{ id: 5, name: 'A', color: 'red' }]);
  check('without fresh (start-up) ids are kept', plain.g.groups.get(5)?.name === 'A' && m2.size === 0);
}

// 1. Reopen Closed Window vs tab, with the 50-entry cap
{
  check('no closed window: the tab comes first', windowComesFirst(null, { seq: 3 }) === false);
  // 50 tabs closed (seq 1..50), a window closes (after 50), then one more tab closes (seq 51; the list is trimmed back to 50)
  check('a tab closed after the window comes back first, even at the cap', windowComesFirst({ after: 50 }, { seq: 51 }) === false);
  check('no tab closed since the window: the window comes back', windowComesFirst({ after: 50 }, { seq: 50 }) === true);
  check('no closed tabs at all: the window comes back', windowComesFirst({ after: 0 }, undefined) === true);
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main.js'), 'utf8');
  check('main.js stamps each closed tab with a counter and the window with the same one', /seq: \+\+closedSeq/.test(main) && /after: closedSeq/.test(main) && !/after: closedTabs\.length/.test(main));
  // 4. a cancelled "Leave site?" forgets what the close had read
  check('cancelling Leave site clears the pending close values', /response !== 1\) \{ tab\.closing = false; tab\.pendingCloseUrl = tab\.pendingCloseTitle = tab\.pendingCloseHistory = undefined;/.test(main));
  check('a kept AI close clears them too', /tab\.aiCloseKept = true;\s*tab\.pendingCloseUrl = tab\.pendingCloseTitle = tab\.pendingCloseHistory = undefined;/.test(main));
  // 5. an outside agent's window never feeds the user's reopen list
  check('closed agent-window tabs are not offered for reopening', /if \(reopenUrl && !tab\.isolated && !tab\.rec\?\.agent\)/.test(main));
  // 6. a throwing restore does not leave pendingRestore on
  check('pendingRestore is cleared in a finally', /\} finally \{\s*rec\.pendingRestore = false;\s*\}/.test(main));
  check('Ungroup in the menu uses ungroupByUser', /tabGroups\.ungroupByUser\(groupId\)/.test(main));
}

// 9. import: bookmarks survive a failing history
{
  const boom = Object.assign(new Error("EBUSY: resource busy or locked, copyfile 'C:\\Users\\x\\History'"), { code: 'EBUSY' });
  const r = importer.both(() => [{ url: 'https://a.test/', title: 'A' }], () => { throw boom; });
  check('bookmarks are kept when history fails', r.bookmarks.length === 1 && r.history.length === 0);
  check('the warning says history was locked, without the raw error', r.warning === 'history-locked' && !('error' in r));
  const other = importer.both(() => [], () => { throw new Error('malformed'); });
  check('another failure warns "failed"', other.warning === 'history-failed');
  let threw = null;
  try { importer.both(() => { throw boom; }, () => { throw new Error('x'); }); } catch (e) { threw = e; }
  check('both failing still throws', threw === boom);
  check('nothing failed: no warning', !('warning' in importer.both(() => [], () => [])));
  const eperm = Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
  check('Safari EPERM is a Full Disk Access note, not "close the browser"', importer.both(() => [], () => { throw eperm; }, { safari: true }).warning === 'history-access' && importer.both(() => [], () => { throw eperm; }).warning === 'history-locked');
  const setupSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'features', 'setup.js'), 'utf8');
  check('the first-run import hands the warning on to the page', setupSrc.includes('warning: String(result.warning)'));
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main.js'), 'utf8');
  check('a restore that threw after opening tabs still shows one', mainSrc.includes('else if (!tabs.some((x) => x.id === activeId)) switchTab(tabs[0].id)'));
  check('auto-sleep sweeps every window', mainSrc.includes('const recs = [...winRecs].filter((r) => rcAlive(r) && !r.agent);') && mainSrc.includes('await withWindow(rec, () => putToSleep('));
  check('isLocked spots busy files', importer.isLocked(boom) && !importer.isLocked(new Error('bad json')));

  // a real Chromium profile whose History cannot be copied (a folder where the file should be)
  const os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imp-'));
  try {
    fs.writeFileSync(path.join(dir, 'Bookmarks'), JSON.stringify({ roots: { bookmark_bar: { type: 'folder', name: 'Bookmarks bar', children: [{ type: 'url', name: 'Site', url: 'https://site.test/' }] } } }));
    fs.mkdirSync(path.join(dir, 'History')); // copyFileSync of a directory throws
    const got = importer.readBrowser('chrome', dir);
    check('readBrowser keeps the bookmarks when History cannot be copied', got.bookmarks.length === 1 && got.history.length === 0 && /^history-/.test(got.warning || ''), JSON.stringify(got));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const loc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'locales', 'en.json'), 'utf8');
  check('the import notes are localized', ['import.locked', 'import.warning.locked', 'import.warning.failed', 'import.part.history', 'import.part.bookmarks'].every((k) => loc.includes(`"${k}"`)));
}

process.exit(failed ? 1 : 0);
