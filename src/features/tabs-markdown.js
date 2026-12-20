// Copy tabs as Markdown: "Copy as Markdown" on the tab menu, "Copy group as Markdown" on a group's menu, and the command bar's
// "Copy this window's tabs as Markdown" / "Copy all windows' tabs as Markdown". Pure: window data in, text out. main.js reads the tabs
// (copyTabsMarkdown) and puts the text on the clipboard; this file is loaded the first time one of those actions runs.
//
// A window is { private?, tabs: [{ title, url, group?, groupName?, hidden?, account?, isolated? }] }. A tab with a `group` (any id) belongs to
// that group, named `groupName`. Left out: tabs that are not web pages (Lumen's own pages), AI tabs hidden from the strip, account and
// research tabs, and every private window unless `fromPrivate` says the action was run from one.

const WEB = /^https?:\/\//i;

// A title inside [ ]: the characters that would end the link text or the link early are escaped, and a line break is a space.
const escapeTitle = (text) => String(text || '').replace(/\s+/g, ' ').trim().replace(/[\\[\])]/g, (c) => `\\${c}`);
// An address inside ( ): spaces and parentheses would end it early, so they are written as their %-codes.
const escapeUrl = (url) => String(url || '').trim().replace(/[\s()<>]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);

const line = (tab) => `- [${escapeTitle(tab.title || tab.url) || escapeTitle(tab.url)}](${escapeUrl(tab.url)})`;

const keep = (tab) => Boolean(tab && WEB.test(String(tab.url || '')) && !tab.hidden && !tab.account && !tab.isolated);

// One window's tabs as blocks: the ungrouped tabs first (no heading), then each group under `### name`, in the order the groups first appear.
function windowBlocks(tabs, { groups }) {
  const loose = [];
  const byGroup = new Map();
  for (const tab of tabs) {
    if (groups && tab.group != null && tab.group !== '') {
      if (!byGroup.has(tab.group)) byGroup.set(tab.group, { name: tab.groupName, lines: [] });
      byGroup.get(tab.group).lines.push(line(tab));
    } else loose.push(line(tab));
  }
  const blocks = [];
  if (loose.length) blocks.push(loose.join('\n'));
  for (const g of byGroup.values()) blocks.push(`### ${escapeTitle(g.name) || 'Group'}\n${g.lines.join('\n')}`);
  return blocks;
}

// opts: { windows: bool (a "## Window N" heading for each window), groups: bool (default true: group headings), fromPrivate: bool }.
// Returns { text, count }. With nothing to copy, text is ''.
function format(windows, opts = {}) {
  const groups = opts.groups !== false;
  const out = [];
  let count = 0;
  let n = 0;
  for (const w of Array.isArray(windows) ? windows : []) {
    if (!w || (w.private && !opts.fromPrivate)) continue;
    const tabs = (Array.isArray(w.tabs) ? w.tabs : []).filter(keep);
    if (!tabs.length) continue;
    count += tabs.length;
    n += 1;
    const blocks = windowBlocks(tabs, { groups });
    if (opts.windows) blocks.unshift(`## Window ${n}`);
    out.push(blocks.join('\n\n'));
  }
  return { text: out.length ? `${out.join('\n\n')}\n` : '', count };
}

module.exports = { format, escapeTitle, escapeUrl };
