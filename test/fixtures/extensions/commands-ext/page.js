// Reports chrome.commands.getAll() and the last command that fired, in the page title, for test/e2e/extension-commands.js.
chrome.commands.getAll((all) => chrome.storage.local.get('last', ({ last }) => { document.title = JSON.stringify({ all, last: last || null }); }));
