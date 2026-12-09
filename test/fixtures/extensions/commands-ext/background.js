// Tells the page's content script which command fired, and keeps the last one with the tab's address (test/e2e/extension-commands.js reads both).
chrome.commands.onCommand.addListener((command, tab) => {
  chrome.storage.local.set({ last: { command, url: tab ? tab.url : null } });
  if (tab && tab.id >= 0) chrome.tabs.sendMessage(tab.id, { command }).catch(() => {});
});
