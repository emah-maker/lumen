// Records that permissions.onAdded reached the (restarted) service worker, as Teleparty's start-after-the-prompt relies on.
chrome.permissions.onAdded.addListener((added) => { chrome.storage.local.set({ added }); });
