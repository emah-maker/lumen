// Mounts the interactive example and wires the hero's "Try the handoff" action. The rest of the page is plain HTML.
'use strict';

(function main(g) {
  const L = g.Lumen;
  if (!g.React || !g.ReactDOM || !g.htm || !L || !L.mountDemo) return; // the static page and its download buttons still work
  const root = document.getElementById('demo-root');
  if (root) {
    root.classList.add('ready');
    L.mountDemo(root);
  }
  for (const a of document.querySelectorAll('[data-act="try"]')) {
    a.addEventListener('click', (e) => {
      if (!root) return;
      e.preventDefault();
      window.dispatchEvent(new CustomEvent('lumen:try'));
    });
  }
}(window));
