// Reports chrome.commands.getAll() in the page title, for test/e2e/extension-commands.js.
chrome.commands.getAll((list) => { document.title = JSON.stringify(list); });
