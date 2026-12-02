// The AI's tabs stay after the user's (browser/tab-groups.js dockLast; main.js aiTabsLast), plain Node: no Electron.
// However many tabs the AI opens, the user's own tabs keep their places and their order at the start of the strip; the AI's
// groups (one per chat) and loose AI tabs sit after them, in the order they came. A tab the user opens goes before the AI's.
const { dockLast } = require('../../src/browser/tab-groups');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${detail}`}`); };
const u = (id, extra = {}) => ({ id, ...extra });
const a = (id, groupId = null, extra = {}) => ({ id, ai: true, groupId, ...extra });
const isDock = (t) => Boolean(t.ai) && !t.pinned;
const order = (list) => list.map((t) => t.id).join(',');

{
  const tabs = [u(1), u(2), u(3)];
  const r = dockLast(tabs, isDock);
  check('no AI tabs: nothing moves', !r.moved && r.list === tabs, order(r.list));
}
{
  const tabs = [u(1), u(2), a(10, 1), a(11, 1), u(3)];
  const r = dockLast(tabs, isDock);
  check('a tab the user opens after an AI group goes before it', r.moved && order(r.list) === '1,2,3,10,11', order(r.list));
}
{
  const tabs = [u(1), a(10, 1), u(2), a(20, 2), a(11, 1), u(3), a(21, 2)];
  const r = dockLast(tabs, isDock);
  check('interleaved AI tabs of two chats: the user\'s keep their order, then each chat\'s group whole, in the order they came', order(r.list) === '1,2,3,10,11,20,21', order(r.list));
}
{
  const tabs = [u(1, { pinned: true }), u(2), a(10, 1), a(11, 1), u(3), a(12)];
  const r = dockLast(tabs, isDock);
  check('pinned tabs stay first, a loose AI tab joins the AI\'s at the end', order(r.list) === '1,2,3,10,11,12', order(r.list));
}
{
  const tabs = [u(1), u(2, { groupId: 5 }), a(10, 5), u(3, { groupId: 5 }), u(4)];
  const r = dockLast(tabs, isDock);
  check('an AI tab inside a group of the user\'s stays with that group (a group never splits)', !r.moved && order(r.list) === '1,2,10,3,4', order(r.list));
}
{
  const tabs = [u(1), a(10, 1), a(11, 1), u(2), a(12, 1, { pinned: true })];
  const r = dockLast(tabs, isDock);
  check('a group with one tab that is not the AI\'s (pinned here) is left where it is', order(r.list).startsWith('1,10,11'), order(r.list));
}
{
  const tabs = [u(1), u(2), a(10, 1), a(11, 1), a(20, 2)];
  const r = dockLast(tabs, isDock);
  check('already in order: nothing moves, the same list comes back', !r.moved && r.list === tabs, order(r.list));
}
{
  const tabs = [u(1), a(10, 1), u(2)];
  const before = order(tabs);
  dockLast(tabs, isDock);
  check('the input list is not changed in place', order(tabs) === before, order(tabs));
  check('a bad list or no predicate: empty, nothing moved', !dockLast(null, isDock).moved && dockLast(null, isDock).list.length === 0 && !dockLast(tabs).moved);
}
{
  // The user's positions: the index of each of their tabs is the same before and after any number of AI tabs open.
  let tabs = [u(1), u(2), u(3), u(4)];
  const at = () => [1, 2, 3, 4].map((id) => tabs.findIndex((t) => t.id === id)).join(',');
  const start = at();
  for (let i = 0; i < 30; i++) { tabs = [...tabs, a(100 + i, 1 + (i % 3))]; tabs = dockLast(tabs, isDock).list; }
  tabs = dockLast([...tabs, u(5)], isDock).list;
  check('30 AI tabs from 3 chats: the user\'s 4 tabs are where they were', at() === start, at());
  check('...and the user\'s new tab is 5th, right after theirs', tabs[4].id === 5, order(tabs));
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall ai-tab-dock checks passed');
process.exit(failures ? 1 : 0);
