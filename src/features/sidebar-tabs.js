// Whether the AI sidebar is open, per tab (main.js "[sidebar per tab]", renderer/app.js showSidebar).
//
// Opening the sidebar in one tab leaves every other tab as it was, whatever chat each shows (main.js passes only a split
// view's other side as a sharer, so the two halves of a pair open and close together). The sidebar's width is not part of
// this: it stays one setting for the window.
//
//   set(tab, open, sharers)    the user (or the app, for that tab) opened or closed the sidebar there; the sharers get
//                              the same answer. Returns the tab ids written.
//   isOpen(tab, sharers)       the state the tab shows. A tab that shares a chat shows the newest answer given to it
//                              or to any tab it shares with, so a tab that joins a chat later takes the chat's state
//                              and a tab that leaves one keeps what it last showed.
//   forget(tab)                the tab closed.
//   snapshot(tabs, sharersOf) / restore(tabs, values)   the saved session: one boolean per tab, in tab order.
// A tab nobody has opened the sidebar in starts closed, or open when `defaultOpen` says so.
//
// And the chat each tab's sidebar showed when it was last closed there, so opening it again on that tab brings the same chat
// back (main.js chat:sidebar-target) instead of a new one:
//   rememberChat(tab, chat)    the sidebar closed on the tab while it showed this chat (null: forget it).
//   chatOf(tab)                that chat, or null (the sidebar was never closed there: the tab has no chat of its own yet).
//   snapshotChats(tabs, openChatOf) / restoreChats(tabs, values, exists)   the saved session: one chat id (or null) per tab;
//                              a tab whose sidebar is open saves the chat it shows now (openChatOf).

function create({ defaultOpen = false } = {}) {
  const records = new Map(); // tab id -> { open, rev }
  const chats = new Map(); // tab id -> the chat its sidebar showed when it was last closed there
  let rev = 0;
  const write = (id, open) => { records.set(id, { open: Boolean(open), rev: ++rev }); };
  const api = {
    isOpen(tabId, sharers = []) {
      let best = null;
      for (const id of [tabId, ...sharers]) {
        const r = records.get(id);
        if (r && (!best || r.rev > best.rev)) best = r;
      }
      return best ? best.open : Boolean(defaultOpen);
    },
    set(tabId, open, sharers = []) {
      if (tabId == null) return [];
      const ids = [...new Set([tabId, ...sharers])];
      for (const id of ids) write(id, open);
      return ids;
    },
    has: (tabId) => records.has(tabId),
    forget: (tabId) => { chats.delete(tabId); return records.delete(tabId); },
    rememberChat(tabId, chatId) {
      if (tabId == null) return;
      if (typeof chatId === 'string' && chatId) chats.set(tabId, chatId);
      else chats.delete(tabId);
    },
    chatOf: (tabId) => chats.get(tabId) ?? null,
    snapshotChats: (tabIds, openChatOf = () => null) => (tabIds || []).map((id) => openChatOf(id) || chats.get(id) || null),
    restoreChats(tabIds, values, exists = () => true) {
      (tabIds || []).forEach((id, i) => { const c = values?.[i]; if (typeof c === 'string' && c && exists(c)) chats.set(id, c); });
    },
    size: () => records.size,
    snapshot: (tabIds, sharersOf = () => []) => (tabIds || []).map((id) => api.isOpen(id, sharersOf(id))),
    // Only open tabs are written back: a closed one is just the default again.
    restore(tabIds, values) {
      (tabIds || []).forEach((id, i) => { if (values?.[i] === true) write(id, true); });
    },
  };
  return api;
}

module.exports = { create };
