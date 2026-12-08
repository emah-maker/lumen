// Small pieces the History, Downloads and Bookmarks pages share: a letter tile for a site, a line icon, and the empty state.
// window.managersUi.tile(host) -> a 20px tile with the site's first letter; .icon(name) -> an svg; .empty({ icon, text, hint, actions }) -> the empty state.
(() => {
  const NS = 'http://www.w3.org/2000/svg';
  // 24px line icons, drawn with currentColor.
  const PATHS = {
    clock: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
    download: 'M12 4v11m0 0-4-4m4 4 4-4M5 19h14',
    bookmark: 'M7 4h10a1 1 0 0 1 1 1v15l-6-4-6 4V5a1 1 0 0 1 1-1Z',
    search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14Zm5-2 4 4',
    file: 'M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm7 0v5h5',
    globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM3 12h18M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9Z',
    activity: 'M4 13h4l2-6 4 12 2-6h4',
  };
  const icon = (name) => {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', PATHS[name] || PATHS.file);
    svg.append(path);
    return svg;
  };
  // A site's first letter in a small tile (the pages have no favicons to show: they are served from lumen:// with img-src data: only).
  // An address of numbers (127.0.0.1) or an IPv6 one gets the globe, not a "1" tile (the tab strip's rule).
  const tile = (host) => /^[\d.]+$/.test(host || '') || String(host || '').startsWith('[') ? glyphTile('globe') : Object.assign(document.createElement('span'), { className: 'site-icon letter', textContent: (String(host || '?').replace(/^www\./, '').charAt(0) || '?').toUpperCase(), ariaHidden: 'true' });
  const glyphTile = (name) => {
    const node = Object.assign(document.createElement('span'), { className: 'site-icon glyph' });
    node.setAttribute('aria-hidden', 'true');
    node.append(icon(name));
    return node;
  };
  // empty({ icon, text, hint, actions: [button, ...] }): an icon, one line of what is missing, one line of what to do, and the buttons.
  const empty = ({ icon: name, text, hint, actions = [] }) => {
    const box = Object.assign(document.createElement('div'), { className: 'empty-state' });
    const parts = [icon(name), Object.assign(document.createElement('p'), { className: 'what', textContent: text })];
    if (hint) parts.push(Object.assign(document.createElement('p'), { className: 'hint', textContent: hint }));
    if (actions.length) parts.push(Object.assign(document.createElement('div'), { className: 'buttons' }));
    box.append(...parts);
    if (actions.length) box.lastChild.append(...actions);
    return box;
  };
  window.managersUi = { icon, tile, glyphTile, empty };
})();
