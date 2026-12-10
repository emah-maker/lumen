// Cookie pop-up refusal in a web frame (features/autoconsent.js). Once the page is parsed and the browser is idle, the main process is
// asked for the autoconsent script for this address; it answers with nothing when the setting is off, the site is on the ad blocker's
// allowed list, or no rule applies to this frame. The script runs in the page's world (the rules' own eval steps need it) and is
// started after load work so it never competes with the page's first paint. Nothing is left on window.
const { ipcRenderer, webFrame } = require('electron');

if (/^https?:$/.test(location.protocol)) {
  let asked = false;
  const run = () => {
    if (asked) return;
    asked = true;
    try {
      const code = ipcRenderer.sendSync('lumen-autoconsent:script', location.href, window.top === window);
      if (code) webFrame.executeJavaScript(code).catch(() => {});
    } catch {
      // The main process isn't answering (shutting down): the page keeps its pop-up.
    }
  };
  const later = () => {
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, { timeout: 1500 });
    else setTimeout(run, 300);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', later, { once: true });
  else later();
}
