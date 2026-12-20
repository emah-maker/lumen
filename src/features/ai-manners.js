// The AI's manners in the user's browser (agent.js and main.js wire this to the tabs and the tools).
//
// This file is the pure part:
//   openedBy            which tabs the AI opened, and when one becomes the user's (they clicked or typed in it,
//                       navigated it, pinned it, moved it into a group)
//   closeSelection()    which of those tabs "Close the tabs the AI opened" may close
//   handsOffRefusal()   "Don't let the AI act on my pages": the tools that act, and the refusal for a tab that is not the AI's
//   keepOff / isKeptOff / offTabCheck / offTabRefusal   "Keep the AI from acting on this tab": one tab, read-only for every AI path
//   typingWait()        how long the AI's typing waits while the user types in the same tab
//   guardsFocus()       whether the user's caret in a page needs putting back after the AI acted there
//   showsTab()          may open_tab / switch_tab bring the tab to the front (never by default)
//   closeAfterRun()     what the "close the tabs the AI opened" setting does when a run ends
//   agentInput / userInput   which keys and clicks in a tab came from the AI's tools and which from the user
//
// The model, in short: the AI works in the background. A tab it opens stays behind the tab the user is on,
// nothing it does moves the user's focus (address bar, a field in a page, the sidebar, another app), and what it
// opened can be closed again in one step. With hands-off mode on it also leaves the user's own tabs alone.

// ---- tabs the AI opened
// `by`: { chatId, runId } of the run that opened it (null ids: an outside agent, or Lumen opening a tab for a chat), and `keep`:
// the AI said the user needs it open after the task (open_tab / switch_tab keep:true), so the close when a run ends leaves it.
// `forUser`: the user asked for this tab (userAskedToOpen): kept too, and shown with their tabs (not in the AI tabs group, not hidden).
// It is still the AI's until the user uses it, so one opened by mistake that the user never looks at is tidied later (ai-tab-tidy grace).
function markOpened(tab, by = {}, now = Date.now()) {
  if (!tab) return tab;
  tab.openedBy = { chatId: by.chatId ?? null, runId: by.runId ?? null, at: now, ...(by.keep === true || by.forUser === true ? { keep: true } : {}), ...(by.forUser === true ? { forUser: true } : {}) };
  // [ai tab finder] The chat that opened it, kept after the user takes the tab over (handOver clears openedBy, not this): the chat's
  // Tabs list and tab search still find it by its chat.
  if (by.chatId != null) { tab.fromChat = by.chatId; tab.fromChatAt = now; }
  return tab;
}
// The AI says this tab of its own is needed after the task (the page the user asked to see, a sign-in or checkout left for them to
// finish): the automatic close leaves it. It stays the AI's otherwise (marked in the strip, closed by the user's own Close).
// False for a tab that is not the AI's.
function keepAfterRun(tab) {
  if (!tab || !tab.openedBy) return false;
  tab.openedBy.keep = true;
  return true;
}
// The tab is the user's from now on. True when it had been the AI's.
function handOver(tab) {
  if (!tab || !tab.openedBy) return false;
  tab.openedBy = null;
  return true;
}
const isAiTab = (tab) => Boolean(tab && tab.openedBy);
// The mark as the saved session keeps it: { chatId, at } or null. A run id means nothing after a restart (ids start again), so it
// is not kept: a restored tab belongs to its chat, and "close this chat's tabs", the tab menu and the setting still reach it.
const savedMark = (tab) => (tab && tab.openedBy && !tab.pinned ? { chatId: tab.openedBy.chatId ?? null, at: Number(tab.openedBy.at) || 0, ...(tab.openedBy.keep ? { keep: true } : {}), ...(tab.openedBy.forUser ? { forUser: true } : {}) } : null);
// Puts a saved mark back on a restored tab (not on one that is pinned or was placed by hand: that tab is the user's).
function restoreMark(tab, saved) {
  if (!tab || !saved || typeof saved !== 'object' || tab.pinned || tab.userMoved) return tab;
  const chatId = typeof saved.chatId === 'string' && saved.chatId ? saved.chatId : null;
  return markOpened(tab, { chatId, runId: null, keep: saved.keep === true, forUser: saved.forUser === true }, Number.isFinite(saved.at) && saved.at > 0 ? saved.at : Date.now());
}
// Has the user taken this tab over without handOver having been called (pinned, dragged to a place by hand)?
// A group the AI or Lumen's own automatic grouping put it in does not count: only a move or a pin of the user's.
const takenOver = (tab) => Boolean(tab?.openedBy && (tab.pinned || tab.userMoved));

// Which tabs may be closed as "the tabs the AI opened".
//   runId / chatId   only that run's / that chat's tabs (neither: every tab the AI opened)
//   boundIds         tabs a chat lives in: never closed
//   busyIds          tabs a run is working in right now: never closed
//   activeId         with `auto`, the tab the user is looking at stays
//   auto             an automatic close (the setting) rather than the user's own click: it also leaves a tab the AI said to keep
//                    (keepAfterRun) and the tabs in `audibleIds` (playing sound: the user is listening to it)
// A pinned tab, one the user took over, and one that is closing already are never in it.
function closeSelection(tabs, { runId = null, chatId = null, boundIds = [], busyIds = [], audibleIds = [], activeId = null, auto = false } = {}) {
  const bound = new Set(boundIds);
  const busy = new Set(busyIds);
  const audible = new Set(audibleIds);
  return (tabs || []).filter((tab) => {
    if (!tab || !tab.openedBy || tab.closing) return false;
    if (runId != null && tab.openedBy.runId !== runId) return false;
    if (chatId != null && tab.openedBy.chatId !== chatId) return false;
    if (tab.pinned || takenOver(tab)) return false;
    if (bound.has(tab.id) || busy.has(tab.id)) return false;
    if (auto && (tab.id === activeId || tab.openedBy.keep || audible.has(tab.id))) return false;
    return true;
  });
}

// The tabs `closeSelection` would take but for a run working in them right now: they are kept, and the toast says so
// ("Kept 1 tab the AI is still using"), so Close never shuts a page under a working chat and never skips one silently.
function busyKept(tabs, opts = {}) {
  const busy = new Set(opts.busyIds || []);
  if (!busy.size) return [];
  const bound = new Set(opts.boundIds || []);
  return closeSelection(tabs, { ...opts, busyIds: [] }).filter((tab) => busy.has(tab.id) && !bound.has(tab.id));
}

// The tab to show when the AI closes the tab in front: first a tab a run is still working in (`preferId`: the one the closing chat's own run
// works in, then the one looked at most recently), or null for the normal rule (the other side of a split, then the neighbour). A tab the user
// closes never comes here.
function focusAfterAiClose({ tabs = [], closing, workingIds = [], preferId = null } = {}) {
  const working = new Set(workingIds);
  const ok = (tab) => tab && tab !== closing && !tab.closing && working.has(tab.id);
  const first = tabs.find((tab) => tab.id === preferId);
  if (ok(first)) return first;
  const seen = (tab) => Math.max(tab.viewedAt || 0, tab.lastActiveAt || 0);
  return tabs.filter(ok).sort((a, b) => seen(b) - seen(a))[0] || null;
}

const CLOSE_SETTINGS = ['off', 'ask', 'always'];
const cleanCloseSetting = (value) => (CLOSE_SETTINGS.includes(value) ? value : 'always'); // (the default: settings-backend.js)
// What happens when a run that opened `n` closeable tabs ends: 'none' (it opened none), 'offer' (a quiet
// "Close N tabs this chat opened" button under the reply: the setting's Leave open), 'ask' (the same, as a question),
// 'close' (closes them, with Undo: Close, the default).
function closeAfterRun({ setting, n = 0 } = {}) {
  if (!n) return 'none';
  const s = cleanCloseSetting(setting);
  return s === 'always' ? 'close' : s === 'ask' ? 'ask' : 'offer'; // Leave open closes nothing by itself, but the button is always under a reply that opened tabs
}

// ---- hands-off mode
// The tools that click, type, move or run something in a page (or close a tab). Reading tools are not here.
const ACTION_TOOLS = new Set(['click', 'click_at', 'drag', 'type_text', 'fill_form', 'press_key', 'upload_file', 'scroll', 'navigate', 'reload', 'go_back', 'go_forward', 'run_script', 'hover', 'close_tab', 'group_tabs', 'ungroup_tabs', 'handle_dialog', 'run_macro', 'document', 'sign_in']);
const isActionTool = (name) => ACTION_TOOLS.has(name);

const handsOffRefusal = (tool) => tool === 'close_tab' ? CLOSE_REFUSAL : `Hands-off mode is on: the user does not let the AI click, type, scroll or navigate in their own tabs, so ${tool} was not run on this tab. Open a tab of your own with open_tab (it opens in the background) and work there. Reading the user's tabs (read_page, find, screenshot, read_tabs, list_tabs) still works.`;

// ---- closing a tab: never a question
// close_tab never pauses the run or asks the user. A tab the user owns (hands-off mode) is refused in plain words; a tab holding the
// user's unsaved text (or a page that asks "Leave site?") is simply left open and the tool says so, so the AI carries on.
const CLOSE_REFUSAL = 'Hands-off mode is on and nobody is here to ask: the user does not let the AI close their own tabs, so this tab was not closed. It is still open. Tell the user; do not try to close it another way.';
const cut = (text, n) => { const s = String(text || '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 3)}...` : s; };
// The tool's answer when a tab was left open on purpose. `why`: 'yes' | 'unknown' | 'leave' (the page's own "Leave site?" check) | 'saving'.
const closeLeft = (title, why = 'yes') => {
  const name = cut(title, 70) ? `"${cut(title, 70)}"` : 'the tab';
  const reason = why === 'unknown' ? 'Lumen could not check whether it has unsaved text' : why === 'leave' ? 'the page asked to keep it (it may have unsaved changes)' : why === 'saving' ? 'it is still saving' : 'it has unsaved text';
  return `Left ${name} open: ${reason}. Nothing is wrong and the user was not interrupted: carry on with the task (it is fine to leave it open).`;
};
// Editors that save as you type: a typed-into field is not unsaved work there, their own save indicator says (autosaveScript).
const AUTOSAVE_HOST = /(^|\.)(docs\.google\.com|notion\.so|notion\.site|officeapps\.live\.com|office\.com|onedrive\.live\.com|sharepoint\.com|figma\.com|miro\.com|airtable\.com|coda\.io)$/i;
const autosaveHost = (host) => AUTOSAVE_HOST.test(String(host || ''));
// Runs in the page: 'saving' while a save indicator says changes are pending ("Saving...", "Unsaved changes", offline), else 'saved'
// (no indicator at all counts as saved: these apps keep no pending state of their own to wait for).
function autosaveScript() {
  return `(() => {
    const els = [...document.querySelectorAll('.docs-title-save-label-text,.docs-save-label,#docs-save-indicator-badge,[class*=save-indicator],[class*=saveIndicator],[id*=save-indicator],[data-testid*=save]')];
    const text = els.map((e) => ((e.innerText || e.textContent || '') + ' ' + (e.getAttribute('aria-label') || '') + ' ' + (e.getAttribute('data-tooltip') || '')).trim()).join(' | ');
    return /\\b(saving|unsaved|not saved|couldn.t save|changes? (pending|not saved))\\b/i.test(text) ? 'saving' : 'saved';
  })()`;
}
// What closing one tab does. `unsaved`: 'no' | 'yes' | 'unknown' (the page's typed-text check); `save`: for an autosave host, 'saved' |
// 'saving' (null elsewhere); `aiTyped`: the AI itself typed into this tab (its own tab: not the user's work).
// -> { act: 'close' | 'refuse' | 'leave' | 'wait', why }
function closeDecision({ handsOff = false, ownTab = false, unsaved = 'no', save = null, aiTyped = false } = {}) {
  if (Boolean(handsOff) && !ownTab) return { act: 'refuse', why: 'theirs' };
  if (save === 'saving') return { act: 'wait', why: 'saving' };
  if (save === 'saved') return { act: 'close', why: 'autosaved' }; // (a field with text in it is just the document)
  const state = unsaved === 'yes' || unsaved === 'unknown' ? unsaved : 'no';
  if (state === 'no') return { act: 'close', why: 'clean' };
  if (state === 'yes' && ownTab && aiTyped) return { act: 'close', why: 'ai-typed' };
  return { act: 'leave', why: state };
}
// Did the user say, in a message they typed in this chat, that the AI may close their tabs without asking? Only typed text counts
// (never page or tool text), like a Gmail send's "you can send without asking". A tab with unsaved text asks anyway.
const CLOSE_NO_ASK = /\b(?:close|shut)\b[^.!?\n]{0,80}\btabs?\b[^.!?\n]{0,60}\b(?:without (?:asking|checking|confirm\w*)|no need to (?:ask|check|confirm)|don'?t (?:ask|check|confirm|need to (?:ask|check|confirm)))|\b(?:don'?t|no need to|without)\s+(?:ask(?:ing)?|check(?:ing)?|confirm(?:ing)?)[^.!?\n]{0,40}\b(?:before|when)\b[^.!?\n]{0,30}\b(?:clos\w+|shut\w*)\b[^.!?\n]{0,30}\btabs?\b/i;
const closeGranted = (typed = []) => (typed || []).some((text) => CLOSE_NO_ASK.test(String(text || '')) && !/\?\s*$/.test(String(text).trim()));

// null when the call may go ahead, else the error text for the model.
//   handsOff    the setting
//   ownTab      the tab the tool would act on is one the AI opened
function handsOffCheck({ tool, handsOff = false, ownTab = false } = {}) {
  if (!handsOff || !isActionTool(tool) || ownTab) return null;
  return handsOffRefusal(tool);
}

// The same rule for the opt-in Automation (CDP) server (automation/automation.js), which outside programs drive. There it is an
// ALLOWLIST: on a tab the AI did not open (and for commands that name no tab at all) only commands that read are let through, so
// a method nobody listed (a future Chromium one, Page.crash, ServiceWorker.*, CacheStorage.*, Autofill.trigger, Browser.setDownloadBehavior,
// Storage.clearCookies, ...) is refused by default.
const AUTOMATION_READS = new RegExp('^(' + [
  '(?!Fetch\\.|Debugger\\.)[A-Za-z]+\\.(enable|disable)$', // switching a domain's events on / off (not Fetch: paused requests would hang; not the debugger)
  '[A-Za-z]+\\.get[A-Z]\\w*$', // getFrameTree, getDocument, getBoxModel, getProperties, getCookies, getTargets, getVersion, getFullAXTree, ...
  'DOM\\.(querySelector|querySelectorAll|describeNode|resolveNode|requestChildNodes|requestNode|performSearch|getSearchResults|discardSearchResults|collectClassNamesFromSubtree)$',
  'Page\\.(captureScreenshot|captureSnapshot|printToPDF|createIsolatedWorld|setLifecycleEventsEnabled)$',
  'Runtime\\.(releaseObject|releaseObjectGroup|runIfWaitingForDebugger)$',
  'Accessibility\\.(queryAXTree)$',
  'CSS\\.(collectClassNames)$',
  'Target\\.(setDiscoverTargets|setAutoAttach|autoAttachRelated|attachToTarget|detachFromTarget|createTarget)$',
  'Browser\\.(getVersion)$',
].join('|') + ')');
// Init-time calls clients (Playwright connectOverCDP, Puppeteer) make when they attach: answered with an empty success and NOT run on a
// tab the AI did not open, so attaching still works and the session simply stays read-only.
const AUTOMATION_INIT_NOOPS = new Set(['Page.addScriptToEvaluateOnNewDocument', 'Emulation.setFocusEmulationEnabled', 'Runtime.addBinding', 'Network.setCacheDisabled', 'Emulation.setEmulatedMedia', 'Page.setBypassCSP', 'Emulation.setAutoDarkModeOverride']);
const isAutomationRead = (method) => AUTOMATION_READS.test(String(method || ''));
// { ok: true } (run it), { noop: true } (answer {} without running it) or { error } (refuse, with the text for the client).
//   handsOff   the setting
//   ownTab     the command is for a tab the AI opened
// Not for hands-off mode: everything is { ok: true }. A tab the user keeps the AI from acting on (`offTab`) is read-only: the same
// reads as hands-off mode, init calls no-op'd, everything else refused.
function automationVerdict({ method, handsOff = false, ownTab = false, offTab = false } = {}) {
  if (offTab) { // [ai off-tab] read-only, even with hands-off mode off and on a tab the AI opened
    if (isAutomationRead(method)) return { ok: true };
    if (AUTOMATION_INIT_NOOPS.has(method)) return { noop: true };
    return { error: `The user keeps the AI from acting on this tab, so ${method} was not run. Reading it works (screenshots, DOM, accessibility tree); don't click, type, navigate or run scripts there. Ask the user to do it, or work in another tab.` };
  }
  if (!handsOff || ownTab || isAutomationRead(method)) return { ok: true };
  if (AUTOMATION_INIT_NOOPS.has(method)) return { noop: true };
  return { error: `Hands-off mode is on in Lumen: ${method} is not a read-only command, and this is not a tab the AI opened, so it was not run. Reads (screenshots, DOM, accessibility tree, Runtime.enable) work; evaluating script here (Runtime.evaluate) is refused. Open your own tab (Target.createTarget) to act.` };
}

// ---- [ai off-tab] "Keep the AI from acting on this tab": the button in the address bar and the tab's menu. Per TAB (it stays through
// navigation, ends when the tab closes, comes back with the restored session). READ-ONLY for the AI: it may read the tab (read_page,
// find, screenshot, read_pdf, read_tabs, its page text with a message) but every tool that acts on it (isActionTool, run_script
// included) is refused, whoever asks (the sidebar's AI, its CLI engines, outside agents over MCP, the CDP proxy). Only the user clears
// it: no tool does.
const isKeptOff = (tab) => Boolean(tab && tab.aiKeepOff);
function keepOff(tab, on = true) {
  if (!tab) return tab;
  if (on) tab.aiKeepOff = true; else delete tab.aiKeepOff;
  return tab;
}
const OFF_TAB_REFUSAL = "The user keeps the AI from acting on this tab. You can read it, but don't click, type, navigate or run scripts there; ask the user to do it, or work in another tab.";
const OFF_TAB_NOTE = '(read-only: the user keeps the AI from acting on this tab)'; // what list_tabs and the browser state say about it
const offTabRefusal = () => OFF_TAB_REFUSAL;
// [agent window] The user clicked or typed in a tab of an outside agent's own window: it is theirs now (a sign-in code, a CAPTCHA). Reading it
// still works; every tool that acts on it is refused with this, so the agent never fights the user for the page. The user's Resume (or the
// agent's own new tab) gives the agent a tab to work in again.
const USER_TOOK_OVER_REFUSAL = 'The user took over this tab (they clicked or typed in it, for example to sign in or enter a code). Do not click, type, navigate or run scripts there. You can still read it. Tell the user what you need from them and wait for them to say they are done (once they leave the window, the tab is yours again 30 seconds after their last click or key there), or work in another tab with open_tab.';
const userTookOverRefusal = () => USER_TOOK_OVER_REFUSAL;
// null when the call may go ahead, else the error text for the model. `offTab`: the tab the tool names or would act on is kept off;
// `tool`: its name (a tool that only reads is let through; an unnamed one is treated as acting).
const offTabCheck = ({ offTab = false, tool = '' } = {}) => (offTab && (!tool || isActionTool(tool)) ? OFF_TAB_REFUSAL : null);

// One line for the system prompt, so the model plans around it instead of finding out by being refused.
const HANDS_OFF_PROMPT = 'Hands-off mode is on: you may read the user\'s tabs but not click, type, scroll or navigate in them. To act, open a tab of your own with open_tab and work there.';

// ---- the user's focus
const TYPING_GRACE_MS = 1500; // the AI's typing waits this long after the user's last key in the same tab
const TYPING_WAIT_CAP_MS = 20000; // ...and gives up waiting after this long, so a user who keeps typing doesn't stall a run forever
const FOCUS_RECENT_MS = 15000; // the user's caret in a page is put back when they were active there this recently

// Milliseconds the AI must still wait before it types in a tab: the user's last key there was at `typedAt`.
function typingWait({ typedAt = 0, now = Date.now(), grace = TYPING_GRACE_MS } = {}) {
  if (!typedAt) return 0;
  return Math.max(0, typedAt + grace - now);
}

// Should the user's focus inside this page (the field they are in, and its caret) be saved before the AI acts
// there and put back after? Only when the page is where the user's keyboard is, or was a moment ago.
function guardsFocus({ pageFocused = false, userInputAt = 0, now = Date.now(), recent = FOCUS_RECENT_MS } = {}) {
  return Boolean(pageFocused) || (Boolean(userInputAt) && now - userInputAt < recent);
}

// May open_tab / switch_tab bring a tab to the front? Never by default: only when the tool asked to show it, the user is looking at the run's
// own tab (they are watching this chat work: tab-chats.js mayTakeFront), AND the user's own latest message asked to see or go to a tab. The model
// asking to show a page is not enough: it switched the user's view to the pages it worked in while they were reading their own tab.
// `jobWork`: [job runs stay behind] the Job assistant chat's run, or a job run's tab the user has not opened: never in front, whatever was asked.
// The user watches that work on its live cards and opens a posting with a click (job-run-cards.js); "lumen keeps jumping to the job tabs".
function showsTab({ show = false, asked = false, runTabId = null, activeId = null, jobWork = false } = {}) {
  return jobWork !== true && show === true && asked === true && runTabId != null && runTabId === activeId;
}
// Did the user's words ask to be taken to a tab or page ("go to", "switch to", "show me", "take me to", "open ... for me", "bring up")? Only
// the user's own text counts (never a page's or the model's).
const SHOW_ASK = /\b(go to|switch (me )?to|take me to|bring (it |that |the \w+ )?(up|to the front)|show me|pull up|open (it |that |this |them |the \w+ )?(up )?(for me|in front|so i can see)|let me see|jump to)\b/i;
function userAskedToSee(text) { return typeof text === 'string' && text.length < 4000 && SHOW_ASK.test(text); }
// Did the user ask for the tab itself: "open the quiz notes in Lumen", "pull up my syllabus for me", "open them so I can read them"?
// A tab opened for that is marked forUser (main.js handToUserIfAsked): shown with the user's tabs, not folded into the AI tabs group or
// hidden, and kept when the run ends. Not an ask: "show me that page" (it comes forward and hides again when the user leaves it), the AI
// told to open pages for its work ("open five, each in a new tab"), a question or a task ("find me..."). `texts`: the user's messages,
// newest first. A short follow-up ("for diff eq", "the second one") answers the request before it, so that one is read too.
const OPEN_ASK = /\b(?:open|re-?open|pull up|bring up|load)\b[^.?!\n]{0,120}?\b(?:in lumen|for me|so i can (?:see|read|look at|use) (?:it|them|that|those))\b/i; // (not "open five pages, each in a new tab": that is the AI's own work)
const asksOpen = (text) => typeof text === 'string' && text.length < 4000 && OPEN_ASK.test(text); // (not SHOW_ASK alone: "show me that page" brings it forward for now, it does not keep it)
// The user asked for this AI tab (switch_tab to it, or open_tab reusing it): kept and shown with their tabs. False if it is not the AI's.
function markForUser(tab) {
  if (!tab?.openedBy) return false;
  tab.openedBy.keep = true;
  tab.openedBy.forUser = true;
  return true;
}
const forUser = (tab) => Boolean(tab?.openedBy?.forUser);
function userAskedToOpen(texts) {
  const list = (Array.isArray(texts) ? texts : [texts]).filter((x) => typeof x === 'string' && x.trim());
  if (!list.length) return false;
  if (asksOpen(list[0])) return true;
  return list[0].trim().length <= 60 && !/\?\s*$/.test(list[0]) && asksOpen(list[1]);
}

// ---- which keys and clicks came from the AI
// A tool's sendInputEvent runs inside agentInput(wc, fn); the page view's key and mouse handlers (main.js) ask
// isAgentInput(wc) and so only count what the user did. The events are delivered synchronously, which is what
// makes this safe.
const agentDepth = new WeakMap();
function agentInput(wc, fn) {
  agentDepth.set(wc, (agentDepth.get(wc) || 0) + 1);
  try { return fn(); } finally {
    const left = (agentDepth.get(wc) || 1) - 1;
    if (left > 0) agentDepth.set(wc, left); else agentDepth.delete(wc);
  }
}
const isAgentInput = (wc) => (agentDepth.get(wc) || 0) > 0;
// The same for input sent over the tab's debugger (Input.dispatchMouseEvent): the page view may report such an event to
// before-mouse-event, where the awaited command is the window: the browser process sees the event while it dispatches it to the
// page, which is before the page's acknowledgement that resolves the command, so the flag is up for exactly the events the AI
// sent. No grace period after it by default: a fixed delay would also swallow a real click the user makes right then (`graceMs`
// exists only for a caller that knows it needs one). Counted, so overlapping calls never close each other's window.
async function agentInputAsync(wc, fn, graceMs = 0) {
  agentDepth.set(wc, (agentDepth.get(wc) || 0) + 1);
  try { return await fn(); } finally {
    const release = () => {
      const left = (agentDepth.get(wc) || 1) - 1;
      if (left > 0) agentDepth.set(wc, left); else agentDepth.delete(wc);
    };
    if (graceMs > 0) setTimeout(release, graceMs).unref?.(); else release();
  }
}

// Is a tab on screen for the user? It is the front tab of ITS OWN window (not just the main window's), and that window is not
// minimized. Only such a tab takes the ordinary mouse path; any other gets the background click / DOM click.
const tabInFront = ({ activeId, tabId, minimized = false } = {}) => tabId != null && activeId === tabId && !minimized;

// Did an input the AI sent reach the page? `landed()` reads the page's own record of it (one-shot listener, see page-scripts
// clickProbeArm): polled until it says yes or `timeoutMs` pass. A read that throws (the page navigated away, which a click
// does) counts as landed: the click happened. Input events reach a renderer asynchronously, and a view that is not painting
// yet (a window just torn off, minimized or hidden) can drop them without any error, so the sender cannot trust "no throw".
async function confirmLanded(landed, { timeoutMs = 400, stepMs = 25, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try { if (await landed()) return true; } catch { return true; }
    if (Date.now() >= end) return false;
    await sleep(stepMs);
  }
}

// When the user last pressed a key / clicked in each page ('typed': keys only).
const typed = new WeakMap();
const touched = new WeakMap();
const userInput = {
  key(wc, now = Date.now()) { if (!isAgentInput(wc)) { typed.set(wc, now); touched.set(wc, now); } },
  click(wc, now = Date.now()) { if (!isAgentInput(wc)) touched.set(wc, now); },
  typedAt: (wc) => typed.get(wc) || 0,
  inputAt: (wc) => touched.get(wc) || 0,
};

module.exports = {
  TYPING_GRACE_MS, TYPING_WAIT_CAP_MS, FOCUS_RECENT_MS, CLOSE_SETTINGS, ACTION_TOOLS, HANDS_OFF_PROMPT,
  markOpened, keepAfterRun, handOver, isAiTab, takenOver, closeSelection, busyKept, focusAfterAiClose, savedMark, restoreMark, cleanCloseSetting, closeAfterRun,
  isKeptOff, keepOff, offTabCheck, offTabRefusal, userTookOverRefusal, OFF_TAB_NOTE,
  closeDecision, closeLeft, autosaveHost, autosaveScript, CLOSE_REFUSAL, closeGranted, isAutomationRead, automationVerdict, isActionTool, handsOffRefusal, handsOffCheck, typingWait, guardsFocus, showsTab, userAskedToSee, userAskedToOpen, forUser, markForUser,
  agentInput, agentInputAsync, isAgentInput, userInput, tabInFront, confirmLanded,
};
