// The extension's own page (stands in for Teleparty's popup): the test calls these.
window.inject = async (tabId) => {
  try { const r = await chrome.scripting.executeScript({ target: { tabId }, func: () => document.title }); return { ok: true, title: r[0].result }; } catch (e) { return { ok: false, error: e.message }; }
};
window.ask = (origins) => chrome.permissions.request({ origins }).catch((e) => `ERR ${e.message}`);
window.has = (origins) => chrome.permissions.contains({ origins });
