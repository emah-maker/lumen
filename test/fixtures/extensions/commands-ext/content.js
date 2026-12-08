// Records the commands the background worker reports, on the page, for the test to read.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg && typeof msg.command === 'string') document.documentElement.setAttribute('data-lumen-command', msg.command);
});
