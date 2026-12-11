// Plain Node: what the AI button does when it opens the sidebar (renderer/sidebar-open.js, wired in renderer/app.js):
// start a new chat, reuse an empty one, or keep the chat that was open (setting off, or the open carries an intent).
const fs = require('fs');
const path = require('path');
const { sidebarOpenPlan } = require('../../src/renderer/sidebar-open');
const { DEFAULTS, validate } = require('../../src/settings/settings-backend');

let failures = 0;
const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${detail}`}`); };
const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8').replace(/\r\n/g, '\n');
const plan = (o) => sidebarOpenPlan(o);

// the decision
check('on, chat has messages: a new chat', plan({ setting: true, empty: false }) === 'new');
check('on, chat already empty: reuse it (empty chats do not pile up)', plan({ setting: true, empty: true }) === 'reuse');
check('off, chat has messages: keep the chat as it was', plan({ setting: false, empty: false }) === 'keep');
check('off, chat empty: keep', plan({ setting: false, empty: true }) === 'keep');
check('an intent (a chat to show, Ask AI, an approval, an agent event) always keeps the chat, setting on', plan({ setting: true, empty: false, intent: true }) === 'keep' && plan({ setting: true, empty: true, intent: true }) === 'keep');
check('an intent keeps it with the setting off too', plan({ setting: false, intent: true }) === 'keep');
check('busy (the chat of this tab is working, waits for an OK or finished unread): keep it, whatever the setting says and whether or not the chat looks empty', plan({ setting: true, empty: false, busy: true }) === 'keep' && plan({ setting: true, empty: true, busy: true }) === 'keep' && plan({ setting: false, busy: true }) === 'keep');
check('no arguments: the setting counts as on (the default), the chat as not empty... unless told', plan() === 'new' && plan({ empty: true }) === 'reuse');
// [sidebar keeps its chat]
check('kept (the sidebar was closed on this tab with a chat, main put it back): keep it, setting on or off, empty or not', plan({ setting: true, empty: false, kept: true }) === 'keep' && plan({ setting: true, empty: true, kept: true }) === 'keep' && plan({ setting: false, kept: true }) === 'keep');
check('gone (that chat was deleted since): a new chat, or the open one reused when empty, also with the setting off', plan({ setting: true, gone: true }) === 'new' && plan({ setting: false, gone: true }) === 'new' && plan({ setting: false, empty: true, gone: true }) === 'reuse');
check('gone does not beat an intent or a run waiting for an OK', plan({ gone: true, intent: true }) === 'keep' && plan({ gone: true, busy: true }) === 'keep');

// the setting
check('setting: on by default, a real on/off value', DEFAULTS.sidebarNewChat === true && validate('sidebarNewChat', false) === false && validate('sidebarNewChat', 'no') === null, JSON.stringify([DEFAULTS.sidebarNewChat, validate('sidebarNewChat', false), validate('sidebarNewChat', 'no')]));
const backend = read('src/settings/settings-backend.js');
check('setting: carried to the UI with the other preferences, and a change is pushed at once', /sidebarNewChat: p\.sidebarNewChat !== false/.test(backend) && /key === 'sidebarNewChat'( \|\| key === '\w+')*\) \(deps\.broadcastUi/.test(backend));
check('setting: ui-prefs.js keeps it where app.js reads it', /window\.lumenSidebarNewChat = p\.sidebarNewChat !== false/.test(read('src/renderer/ui-prefs.js')));
const settings = read('src/renderer/settings.js');
const en = JSON.parse(read('src/locales/en.json'));
check('Settings → AI: a "Sidebar button starts a new chat" switch, placed before "One chat per tab", with a short description', settings.indexOf("toggle('sidebarNewChat'") > 0 && settings.indexOf("toggle('sidebarNewChat'") < settings.indexOf("toggle('oneChatPerTab'") && en['settings.ai.sidebarNewChat'] === 'Sidebar button starts a new chat' && en['settings.ai.sidebarNewChatDesc'].length < 130);

// the wiring: only the button and its shortcut ask; every other way to open the sidebar keeps its chat
const app = read('src/renderer/app.js');
check('app.js: the button and the Ctrl+J event both go through toggleSidebarByHand', /\$\('toggle-sidebar'\)\.onclick = \(\) => \{[\s\S]*?toggleSidebarByHand\(\);/.test(app) && /onToggleSidebar\(\(\) => toggleSidebarByHand\(\)\)/.test(app));
check('app.js: a new chat is only started when the sidebar is closed (opening), through the New chat button', /if \(opening\) \{[\s\S]*?sidebarOpenPlan\([\s\S]*?plan === 'new'\) \$\('new-chat'\)\.click\(\)/.test(app));
check('app.js: a run waiting for an OK counts as an intent', /dataset\.attention === 'approval'/.test(app) && /approval-pending/.test(app));
check('app.js: a notification, a chat to show and the "Ask AI" routes open the sidebar with showSidebar(true), never the toggle', /onOpenChat\?\.\(async[\s\S]*?showSidebar\(true\)/.test(app) && /needSidebar = \(\) => \{[^}]*showSidebar\(true\)/.test(app));
check('tasks and research panels open the sidebar without a new chat', /showSidebarFor/.test(read('src/renderer/tasks.js')) && /showSidebarFor/.test(read('src/renderer/research.js')) && /window\.showSidebarFor = /.test(app));
check('app.js: before a new chat is considered, main is asked which chat of this tab works / waits / is unread, and that chat is taken', app.indexOf('sidebarTarget') > 0 && app.indexOf('sidebarTarget') < app.indexOf('chatTakeView') && app.indexOf('chatTakeView') < app.indexOf('busy: Boolean(target?.view)'));
check('main.js answers chat:sidebar-target for the front tab of a window (its chat, or the run working in it), preload asks it', read('src/main.js').includes("ipcMain.handle('chat:sidebar-target'") && read('src/preload/preload.js').includes("ipcRenderer.invoke('chat:sidebar-target'"));
check('index.src.html loads sidebar-open.js before app.js', (() => { const h = read('src/renderer/index.src.html'); return h.indexOf('sidebar-open.js') > 0 && h.indexOf('sidebar-open.js') < h.indexOf('src="app.js"'); })());

// Ask AI starts a new chat even over a working or unread one: main only keeps a run that waits for an OK, and the other entry points start new chats
check('app.js asks main only about live runs (liveOnly): a chat working in the tab or waiting for an OK holds the button, one that finished unread does not', /sidebarTarget\?\.\(\{ liveOnly: true, remembered: true \}\)/.test(app) && /liveOnly === true\) return null/.test(read('src/main.js')) && /liveOnly: o\.liveOnly === true/.test(read('src/preload/preload.js')));
check('[sidebar keeps its chat] the open asks for the chat this tab was closed on: preload passes "remembered", main answers it when no run holds the tab, closing remembers it', /remembered: o\.remembered === true/.test(read('src/preload/preload.js')) && /if \(!hit\) return opts\?\.remembered === true \? (\(opener && openerTarget\(wc, front, opener\)\) \|\| )?rememberedTarget\(wc, front\) : null;/.test(read('src/main.js')) && /if \(!open && tabAnywhere\(id\)\) rememberSidebarChat\(id, event\?\.sender\);/.test(read('src/main.js')));
check('[sidebar keeps its chat] app.js: a kept chat keeps the button, a chat deleted since starts over', /kept: target\?\.reason === 'kept'/.test(app) && /gone: target\?\.reason === 'gone'/.test(app));
{
  const core = read('src/renderer/chat-core.js');
  check('[sidebar keeps its chat] chat-core: a chat put away while the sidebar is closed keeps the place it was last read at (placeNow, noted on scroll while shown)', /const last = hidden && placeNow && stashKey\(placeNow\.id\) === stashKey\(id\) \? placeNow : null;/.test(core) && /!viewHidden\(\)\) placeNow = \{ id: shownChatId/.test(core) && /const keepReading = \(\) => \{\r?\n {2}keepReadingNow\(\);\r?\n {2}notePlace\(\);/.test(core));
  check('[sidebar keeps its chat] chat-core: the kept place is not applied to a half-drawn chat (flushLazyHistory while restoring)', /if \(!lazyItems\) \{ if \(pendingView && !restoring\) applyView\(\); return; \}/.test(core));
  check('[sidebar keeps its chat] chat-core: a place given back is held from the bottom for a moment (stand-ins taking their size, older slices drawn above), until the reader scrolls', /if \(!p\.atTop\) heldView = \{ fromBottom: p\.fromBottom, until: performance\.now\(\) \+ HOLD_VIEW_MS \};/.test(core) && /holdingView\(\) \? Math\.max\(0, messages\.scrollHeight - messages\.clientHeight - heldView\.fromBottom\)/.test(core) && /const keepReadingNow = \(\) => \{\r?\n {2}if \(holdingView\(\) && !restoring/.test(core) && /pendingOpen = null; heldView = null; \}/.test(core));
}
check('[sidebar keeps its chat] the saved session carries each tab\'s sidebar chat', /sidebarChats: sidebarTabs\.snapshotChats\(/.test(read('src/main.js')) && /sidebarTabs\.restoreChats\(\[tab\.id\]/.test(read('src/main.js')));
check('main.js picks the chat with chat-runs sidebarPick', /chatRunsLib\.sidebarPick\(hits\)/.test(read('src/main.js')));
{
  const { sidebarPick } = require('../../src/features/chat-runs');
  const h = (id, reason, startedAt) => ({ id, reason, startedAt });
  check('sidebarPick: nothing, nothing', sidebarPick([]) === null && sidebarPick() === null);
  check('sidebarPick: a single running chat', sidebarPick([h('a', 'running', 5)]).id === 'a');
  check('sidebarPick: several running: the most recently started', sidebarPick([h('a', 'running', 5), h('b', 'running', 9), h('c', 'running', 7)]).id === 'b');
  check('sidebarPick: a run waiting for an OK outranks a later running one', sidebarPick([h('a', 'approval', 1), h('b', 'running', 9)]).id === 'a');
  check('sidebarPick: running outranks unread, whatever the order', sidebarPick([h('u', 'unread', 99), h('r', 'running', 1)]).id === 'r');
  check('sidebarPick: only unread: the first (the tab\'s own chat)', sidebarPick([h('own', 'unread', 1), h('x', 'unread', 5)]).id === 'own');
}
// [sidebar opens on the AI's chat] a tab the AI opened, never shown with a sidebar, opens on the chat that opened it
{
  const { openerChat } = require('../../src/features/chat-runs');
  check('openerChat: a tab the AI opened, sidebar never opened there: the chat that opened it', openerChat({ fromChat: 'c1' }) === 'c1' && openerChat({ fromChat: 'c1', hadSidebar: false, agentWindow: false }) === 'c1');
  check('openerChat: the sidebar was opened or closed there before: null (the tab keeps its own chat)', openerChat({ fromChat: 'c1', hadSidebar: true }) === null);
  check('openerChat: a tab the user opened (no opener chat): null (today\'s behaviour)', openerChat({ fromChat: null }) === null && openerChat({}) === null && openerChat() === null && openerChat({ fromChat: '' }) === null && openerChat({ fromChat: 7 }) === null);
  check('openerChat: an outside app\'s own window: null (no chats there)', openerChat({ fromChat: 'c1', agentWindow: true }) === null);
  const main = read('src/main.js');
  const handler = main.slice(main.indexOf("ipcMain.handle('chat:sidebar-target'"), main.indexOf('function rememberedTarget('));
  check('main.js: the opener is only looked for on the AI button\'s open (remembered), and a qualifying tab drops the chat it only carries from the hits', /const opener = opts\?\.remembered === true \? aiTabOpener\(front\) : null;/.test(handler) && /\[opener \? null : chatBind\.chatOf\(front\), \.\.\.ownsFront\]/.test(handler));
  check('main.js: a run working in the tab still wins; with none, the opener chat shows before the remembered one (a qualifying tab has none)', /if \(!hit\) return opts\?\.remembered === true \? \(opener && openerTarget\(wc, front, opener\)\) \|\| rememberedTarget\(wc, front\) : null;/.test(handler));
  check('main.js: aiTabOpener reads the tab\'s fromChat, whether its sidebar was ever opened/closed (sidebarTabs has / chatOf), and its window', /function aiTabOpener\(front\) \{[\s\S]*?chatRunsLib\.openerChat\(\{ fromChat: hit\?\.t\.fromChat, hadSidebar: sidebarTabs\.has\(front\) \|\| sidebarTabs\.chatOf\(front\) != null, agentWindow: Boolean\(hit\?\.rec\?\.agent\) \}\)/.test(main));
  check('main.js: openerTarget skips a deleted chat, shares the tab with the chat (its home stays), and answers reason "opener"', /function openerTarget\(wc, front, cid\) \{[\s\S]*?pendingDeletes\.has\(cid\)[\s\S]*?chatBind\.bind\(front, chatId, \{ share: true \}\)[\s\S]*?reason: 'opener'/.test(main));
  check('app.js: any answer with a view other than "kept" keeps the chat (busy), so "opener" holds the button whatever the setting', /busy: Boolean\(target\?\.view\) && target\.reason !== 'kept'/.test(app) && sidebarOpenPlan({ setting: true, empty: false, busy: true }) === 'keep');
  check('ai-manners: the opener chat is kept on the tab after the user takes it over (fromChat survives handOver)', (() => { const m = require('../../src/features/ai-manners'); const t = {}; m.markOpened(t, { chatId: 'c9', runId: 1 }); m.handOver(t); return t.fromChat === 'c9' && t.openedBy === null; })());
}
check('"Ask AI about this" and the command bar ask in a new chat unless the open one is empty (askInFreshChat)', /onAskSelection\(\(text\) => \{[\s\S]*?askInFreshChat\(/.test(app) && /cmdbar:ask'[\s\S]*?askInFreshChat\(text\)/.test(app) && /function askInFreshChat\(text\) \{\s*if \(!\$\('empty'\)\.hidden\) \$\('new-chat'\)\.click\(\);/.test(read('src/renderer/chat-core.js')));
check('the new-tab page\'s Ask AI with nothing typed opens the chat page on a new chat (fresh)', /fresh: true/.test(read('src/features/chat-page.js')) && /first\?\.fresh/.test(read('src/renderer/chat-page.js')));

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
