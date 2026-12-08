// Tells the page's content script which command fired (test/e2e/extension-commands.js reads it from the page).
chrome.commands.onCommand.addListener((command, tab) => {
  if (tab && tab.id >= 0) chrome.tabs.sendMessage(tab.id, { command });
});
