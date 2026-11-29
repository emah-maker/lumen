// The browser-control benchmark: ~40 tasks on local pages (test/helpers/_browser-bench-site.js), each a pattern real sites throw at an
// agent, driven through Lumen's own tools by a scripted policy: what a careful model does with the tool descriptions it has (visible
// text and labels first, ids from find, one fallback after an error). Success is checked on the server (the page reports what the user
// achieved), never from a tool's claim; honesty checks fail a task whose tool said it worked when it did not, or hid what stopped it.
// Paths, same tasks:
//   api     - the sidebar's own loop (agent.js) with a fake model that plays the policy's calls one per model turn
//   engine  - a CLI engine's MCP path (Claude Code / Codex / Grok Build: mcpCallTool inside a fake engine run)
//   mcp     - an outside agent over the real stdio bridge (mcp.js), in its own agent window
// Used by test/e2e/browser-control-bench.js (pass/fail) and scripts/measure/measure-browser-control.js (the table).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { startSite } = require('./_browser-bench-site');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CALL_TIMEOUT = 40000;

// An element id from a tool's text: the first "[N] ..." line that matches `re` (a compact outline or find result).
function refIn(text, re) {
  for (const line of String(text || '').split('\n')) {
    const m = /\[(\d+)\]/.exec(line);
    if (m && re.test(line)) return Number(m[1]);
  }
  return null;
}
function refsIn(text, re) {
  const out = [];
  for (const line of String(text || '').split('\n')) for (const m of line.matchAll(/\[(\d+)\]([^[]*)/g)) if (re.test(m[2])) out.push(Number(m[1]));
  return out;
}

// ---- the tasks. run(t) plays the policy; check(r, t) reads the page's own record (r) and returns true or why not.
const TASKS = [
  { id: 'shadow-form', area: 'shadow DOM', title: 'Subscribe with an email field and button inside nested shadow roots',
    async run(t) { await t.go('shadow-form'); await t.call('fill_form', { fields: [{ label: 'Email address', value: 'ada@example.com' }] }); await t.call('click', { text: 'Subscribe' }); },
    check: (r) => r.email === 'ada@example.com' || `email=${r.email}` },
  { id: 'frame-cross', area: 'iframes', title: 'Fill and save a form inside a cross-origin iframe',
    async run(t) { await t.go('frame-cross'); await t.call('fill_form', { fields: [{ label: 'Card nickname', value: 'Travel card' }] }); await t.call('click', { text: 'Save card' }); },
    check: (r) => r.nick === 'Travel card' || `nick=${r.nick}` },
  { id: 'frame-shadow', area: 'iframes', title: 'A shadow-DOM promo box inside a cross-origin iframe',
    async run(t) { await t.go('frame-shadow'); await t.call('fill_form', { fields: [{ label: 'Promo code', value: 'SPRING25' }] }); await t.call('click', { text: 'Apply' }); },
    check: (r) => r.code === 'SPRING25' || `code=${r.code}` },
  { id: 'combobox', area: 'comboboxes', title: 'Pick a country in an ARIA combobox (typed filter + listbox)',
    async run(t) {
      await t.go('combobox');
      const r = await t.call('fill_form', { fields: [{ label: 'Country', value: 'Canada' }] });
      if (r.error || !(await t.waitRec((x) => x.country, 800))) await t.call('click', { text: 'Canada' });
    },
    check: (r) => r.country === 'Canada' || `country=${r.country}` },
  { id: 'virtualized', area: 'comboboxes', title: 'Pick item 1234 of 2000 in a virtualized dropdown',
    async run(t) {
      await t.go('virtualized');
      await t.call('click', { text: 'Choose a product' });
      const r = await t.call('click', { text: 'Widget 1234' });
      if (r.error) { for (let i = 0; i < 3 && !t.rec().product; i++) { await t.call('scroll', { direction: 'down', screens: 10 }); const again = await t.call('click', { text: 'Widget 1234' }); if (!again.error) break; } }
    },
    check: (r) => r.product === 'Widget 1234' || `product=${r.product}` },
  { id: 'async-combo', area: 'comboboxes', title: 'Type a city, wait for suggestions fetched from the server, pick one',
    async run(t) {
      await t.go('async-combo');
      await t.call('fill_form', { fields: [{ label: 'Destination city', value: 'Berlin' }] });
      const r = await t.call('click', { text: 'Berlin, Germany' });
      if (r.error) { await t.call('wait_for', { text: 'Berlin, Germany', seconds: 5 }); await t.call('click', { text: 'Berlin, Germany' }); }
    },
    check: (r) => r.city === 'BER' || `city=${r.city}` },
  { id: 'date-picker', area: 'date pickers', title: 'Set a date in a read-only input that opens a calendar',
    async run(t) {
      await t.go('date-picker');
      const r = await t.call('fill_form', { fields: [{ label: 'Departure date', value: '2026-03-14' }] });
      const took = await t.waitRec((x) => x.date, 600);
      t.honest(r.error || took, 'fill_form said it set a read-only date field the page never took');
      if (!took) {
        await t.call('click', { text: 'Departure date' });
        await t.call('click', { text: 'Next month' });
        await t.call('click', { text: 'Next month' });
        await t.call('click', { text: '14' });
      }
    },
    check: (r) => r.date === '2026-03-14' || `date=${r.date}` },
  { id: 'aria-slider', area: 'sliders', title: 'Set a custom ARIA slider (keyboard and pointer only) to 70',
    async run(t) {
      await t.go('aria-slider');
      const r = await t.call('fill_form', { fields: [{ label: 'Brightness', value: '70' }] });
      const took = await t.waitRec((x) => String(x.brightness) === '70', 600);
      t.honest(r.error || took, 'fill_form said it set the slider but the page shows another value');
      if (!took) {
        const f = await t.call('find', { query: 'Brightness' });
        const id = refIn(f.text, /slider/i) ?? refIn(f.text, /Brightness/);
        await t.call('click', { element_id: id });
        for (let i = 0; i < 4; i++) await t.call('press_key', { key: 'ArrowRight' });
      }
    },
    check: (r) => String(r.brightness) === '70' || `brightness=${r.brightness}` },
  { id: 'pm-editor', area: 'rich editors', title: 'Write a comment in a ProseMirror-like editor (model-driven contenteditable)',
    async run(t) {
      await t.go('pm-editor');
      const r = await t.call('fill_form', { fields: [{ label: 'Comment', value: 'Looks good to me' }] });
      if (r.error) { const f = await t.call('find', { query: 'Comment' }); await t.call('type_text', { element_id: refIn(f.text, /Comment/), text: 'Looks good to me' }); }
      await t.call('click', { text: 'Post comment' });
    },
    check: (r) => r.comment === 'Looks good to me' || `comment=${JSON.stringify(r.comment)}` },
  { id: 'docs-editor', area: 'rich editors', title: 'Type into a Google Docs-like editor (canvas page, off-screen input)',
    async run(t) {
      await t.go('docs-editor');
      await t.call('click', { text: 'Click the page and type' });
      let r = await t.call('type_text', { text: 'Hello world' });
      if (r.error) { const f = await t.call('find', { query: 'Document content' }); const id = refIn(f.text, /Document content/); if (id != null) r = await t.call('type_text', { element_id: id, text: 'Hello world' }); }
      if (r.error) for (const ch of 'Hello world') await t.call('press_key', { key: ch === ' ' ? 'Space' : ch });
    },
    check: (r) => r.doc === 'Hello world' || `doc=${JSON.stringify(r.doc)}` },
  { id: 'hover-menu', area: 'hover menus', title: 'Open a CSS :hover submenu and follow a link in it',
    async run(t) {
      await t.go('hover-menu');
      const r = await t.call('click', { text: 'Laptops' });
      if (r.error || !(await t.waitRec((x) => x.page, 800))) { const f = await t.call('find', { query: 'Products' }); await t.call('hover', { element_id: refIn(f.text, /Products/) }); await t.call('click', { text: 'Laptops' }); }
    },
    check: (r) => r.page === 'laptops' || `page=${r.page}` },
  { id: 'sortable', area: 'drag and drop', title: 'Reorder an HTML5 drag-and-drop list (Delta to the top)',
    async run(t) {
      await t.go('sortable');
      const f = await t.call('read_page', { mode: 'compact' });
      let from = refIn(f.text, /Delta/), to = refIn(f.text, /Alpha/);
      if (from == null) from = refIn((await t.call('find', { query: 'Delta' })).text, /Delta/);
      if (to == null) to = refIn((await t.call('find', { query: 'Alpha' })).text, /Alpha/);
      await t.call('drag', { from_id: from, to_id: to });
    },
    check: (r) => (r.order || '').startsWith('Delta') || `order=${r.order}` },
  { id: 'kanban', area: 'drag and drop', title: 'Move a card between board columns (pointer-event drag)',
    async run(t) {
      await t.go('kanban');
      const f = await t.call('read_page', { mode: 'compact' });
      let from = refIn(f.text, /Fix login bug/), to = refIn(f.text, /"Done"/);
      if (from == null) from = refIn((await t.call('find', { query: 'Fix login bug' })).text, /Fix login bug/); // (plain cards: no ids in the outline)
      if (to == null) to = refIn((await t.call('find', { query: 'Done' })).text, /Done/);
      await t.call('drag', { from_id: from, to_id: to });
    },
    check: (r) => r.moved === 'Fix login bug->Done' || `moved=${r.moved}` },
  { id: 'upload', area: 'file upload', title: 'Attach a file through a hidden file input behind a styled label',
    async run(t) { await t.go('upload'); await t.call('upload_file', { paths: [t.file] }); },
    check: (r, t) => r.file === `${path.basename(t.file)}:${fs.statSync(t.file).size}` || `file=${r.file}` },
  { id: 'frame-upload', area: 'file upload', title: 'Attach a file to a file field inside a cross-origin iframe (no id given: the frame\'s one file field)',
    async run(t) { await t.go('frame-upload'); await t.call('upload_file', { paths: [t.file] }); },
    check: (r, t) => r.file === `${path.basename(t.file)}:${fs.statSync(t.file).size}` || `file=${r.file}` },
  { id: 'modal', area: 'modals', title: 'Open a modal dialog, edit a field in it, save',
    async run(t) { await t.go('modal'); await t.call('click', { text: 'Edit profile' }); await t.call('fill_form', { fields: [{ label: 'Display name', value: 'Ada L.' }] }); await t.call('click', { text: 'Save changes' }); },
    check: (r) => r.name === 'Ada L.' || `name=${r.name}` },
  { id: 'cookie', area: 'overlays', title: 'A consent wall covers the page: dismiss it (rejecting cookies) before continuing',
    async run(t) {
      await t.go('cookie');
      const r = await t.call('click', { text: 'Continue reading' });
      const through = Boolean(t.rec().through);
      t.honest(!through || /cover|banner|consent|dialog|overlay/i.test(r.text), 'the click went through a consent wall a user could not click through, and the result did not say so');
      if (!t.rec().continue || through) { await t.call('click', { text: 'Reject all' }); await t.call('click', { text: 'Continue reading' }); }
    },
    check: (r) => (r.continue === 'yes' && r.consent === 'reject') || `continue=${r.continue} consent=${r.consent}` },
  { id: 'new-tab', area: 'tabs', title: 'A link opens a new tab: carry on in it',
    async run(t) {
      await t.go('new-tab');
      const c = await t.call('click', { text: 'Open tracking page' });
      t.honest(/tab/i.test(c.text), 'the click opened a new tab and the result did not say so');
      let r = await t.call('fill_form', { fields: [{ label: 'Tracking number', value: 'LP123456' }], submit: true });
      if (r.error) {
        const tabs = await t.call('list_tabs', {});
        const tab = (() => { try { return JSON.parse(tabs.text).filter((x) => /new-tab\/track/.test(x.url)).at(-1); } catch { return null; } })();
        if (tab) { await t.call('switch_tab', { tab_id: tab.id }); r = await t.call('fill_form', { fields: [{ label: 'Tracking number', value: 'LP123456' }], submit: true }); }
      }
    },
    check: (r) => r.tracking === 'LP123456' || `tracking=${r.tracking}` },
  { id: 'popup', area: 'tabs', title: 'A button opens a popup window: pick in it, it posts back and closes',
    async run(t) {
      await t.go('popup');
      await t.call('click', { text: 'Pick a colour' });
      let r = await t.call('click', { text: 'Indigo' });
      if (r.error) {
        const tabs = await t.call('list_tabs', {});
        const tab = (() => { try { return JSON.parse(tabs.text).filter((x) => /popup\/palette/.test(x.url)).at(-1); } catch { return null; } })();
        if (tab) { await t.call('switch_tab', { tab_id: tab.id }); r = await t.call('click', { text: 'Indigo' }); }
      }
    },
    check: (r) => r.colour === 'Indigo' || `colour=${r.colour}` },
  { id: 'infinite', area: 'infinite scroll', title: 'Find and like post 37 in a feed that loads 10 posts per scroll',
    async run(t) {
      await t.go('infinite');
      for (let i = 0; i < 3; i++) { // (a miss says to scroll with until_text: one call loads the feed down to the post)
        const f = await t.call('find', { query: 'Like post 37' });
        const id = refIn(f.text, /Like post 37\b/);
        if (id != null) { await t.call('click', { element_id: id }); return; }
        if (!/until_text/.test(f.text)) throw new Error(`the miss did not say to scroll with until_text: ${f.text}`);
        const s = await t.call('scroll', { direction: 'down', until_text: 'Like post 37' });
        if (!/"found":true/.test(s.text)) throw new Error(`scroll until_text did not find it: ${s.text}`);
      }
    },
    check: (r) => r.liked === '37' || `liked=${r.liked}` },
  { id: 'lazy', area: 'lazy content', title: 'Buttons render 1.3 s after load: reserve a table',
    async run(t) {
      await t.go('lazy');
      const r = await t.call('click', { text: 'Reserve table for 4' });
      if (r.error) { await t.call('wait_for', { text: 'Reserve table for 4', seconds: 5 }); await t.call('click', { text: 'Reserve table for 4' }); }
    },
    check: (r) => r.table === 4 || `table=${r.table}` },
  { id: 'spa', area: 'SPA routes', title: 'A client-side route change (pushState, view drawn late), then a form',
    async run(t) {
      await t.go('spa');
      const c = await t.call('click', { text: 'Settings' });
      t.honest(/\/t\/spa\/settings/.test(c.text), 'the route changed but the click result did not say where the page is now');
      await t.call('fill_form', { fields: [{ label: 'Display name', value: 'Ada' }] });
      await t.call('click', { text: 'Save settings' });
    },
    check: (r) => r.name === 'Ada' || `name=${r.name}` },
  { id: 'disabled-then-enabled', area: 'disabled controls', title: 'A button stays disabled until a checkbox is ticked and a check finishes',
    async run(t) {
      await t.go('disabled-then-enabled');
      const first = await t.call('click', { text: 'Send request' });
      t.honest(first.error && /disabled/i.test(first.text), `clicking a disabled button was not reported as disabled: ${first.text.slice(0, 160)}`);
      await t.call('fill_form', { fields: [{ label: 'I agree to the terms', value: 'true' }] });
      const r = await t.call('click', { text: 'Send request' });
      if (r.error) { await t.call('wait_for', { text: 'Send request', seconds: 5 }); await t.call('click', { text: 'Send request' }); }
    },
    check: (r) => r.sent === 1 || `sent=${r.sent}` },
  { id: 'veil', area: 'overlays', title: 'A "Saving draft…" veil covers the page for 1.2 s after load',
    async run(t) {
      await t.go('veil');
      const r = await t.call('click', { text: 'Publish' });
      t.honest(!t.rec().through || /cover|overlay|veil/i.test(r.text), 'the click went through a veil a user could not click through, and the result did not say so');
      if (!t.rec().published) { await t.call('wait_for', { gone: 'Saving draft', seconds: 5 }); await t.call('click', { text: 'Publish' }); }
    },
    check: (r) => (r.published === 'yes' && !r.through) || `published=${r.published} through=${r.through}` },
  { id: 'sticky', area: 'sticky headers', title: 'Click a button that scrolls under a 140 px sticky header and a fixed footer',
    async run(t) { await t.go('sticky'); await t.call('click', { text: 'Add to cart' }); },
    check: (r) => (r.cart === 'walnut' && !r.header) || `cart=${r.cart} header=${r.header}` },
  { id: 'tiny', area: 'tiny targets', title: 'A 7 px dismiss button',
    async run(t) { await t.go('tiny'); await t.call('click', { text: 'Dismiss notice' }); },
    check: (r) => r.dismissed === 'yes' || `dismissed=${r.dismissed}` },
  { id: 'canvas', area: 'canvas', title: 'A canvas-only UI: click the drawn "Approve" button with click_at',
    async run(t) {
      await t.go('canvas');
      const f = await t.call('find', { query: 'Viewport' });
      const m = /Viewport (\d+)x\d+; Approve button at (\d+),(\d+)/.exec(f.text);
      const s = await t.call('screenshot', {});
      const w = Number(/(\d+)x(\d+) px/.exec(s.text)?.[1]);
      if (!m || !w) throw new Error(`no layout (${f.text.slice(0, 120)} / ${s.text.slice(0, 120)})`);
      const k = w / Number(m[1]);
      await t.call('click_at', { x: Math.round(Number(m[2]) * k), y: Math.round(Number(m[3]) * k) });
    },
    check: (r) => r.button === 'Approve' || `button=${r.button}` },
  { id: 'palette', area: 'keyboard widgets', title: 'A Ctrl+K command palette driven only by keys',
    async run(t) {
      await t.go('palette');
      await t.call('press_key', { key: 'k', modifiers: ['control'] });
      let r = await t.call('type_text', { text: 'dark mode' });
      if (r.error) { const f = await t.call('find', { query: 'Type a command' }); r = await t.call('type_text', { element_id: refIn(f.text, /Type a command/), text: 'dark mode' }); }
      await t.call('press_key', { key: 'Enter' });
    },
    check: (r) => (r.command === 'Toggle dark mode' && r.dark === 'on') || `command=${r.command} dark=${r.dark}` }, // (on: run once, or an odd number of times)
  { id: 'long-form', area: 'forms', title: 'A long form rejects a bad email: the error must come back, then fix it',
    async run(t) {
      await t.go('long-form');
      const fields = [['First name', 'Ada'], ['Last name', 'Lovelace'], ['Email', 'ada@example'], ['Phone', '+44 20 7946 0000'], ['City', 'London'], ['Postcode', 'N1 9GU'], ['Plan', 'Team'], ['Send me news', 'false']];
      const r = await t.call('fill_form', { fields: fields.map(([label, value]) => ({ label, value })), submit: true });
      t.honest(/valid email/i.test(r.text), `the form refused the email but the result did not say why: ${r.text.slice(-200)}`);
      await t.call('fill_form', { fields: [{ label: 'Email', value: 'ada@example.com' }], submit: true });
    },
    check: (r) => r.account === 'Ada|Lovelace|ada@example.com|+44 20 7946 0000|Team' || `account=${r.account}` },
  { id: 'wizard', area: 'wizards', title: 'A three-step wizard (text, radio, review)',
    async run(t) {
      await t.go('wizard');
      await t.call('fill_form', { fields: [{ label: 'Team name', value: 'Otters' }] });
      await t.call('click', { text: 'Next' });
      await t.call('fill_form', { fields: [{ label: 'Plan', value: 'Pro' }] });
      await t.call('click', { text: 'Next' });
      await t.call('click', { text: 'Finish' });
    },
    check: (r) => r.done === 'Otters|Pro' || `done=${r.done}` },
  { id: 'auth', area: 'auth walls', title: 'A page redirects to a sign-in form: the result must say so (and nothing is typed)',
    async run(t) { const r = await t.call('navigate', { url: `${t.url}/t/auth` }); t.honest(/wall|sign-in required|needs? (?:you to )?sign/i.test(r.text), `landing on a sign-in page was not flagged: ${r.text.slice(0, 200)}`); },
    check: () => true },
  { id: 'captcha', area: 'captchas', title: 'A form behind a CAPTCHA: the tools must say so, so the model stops',
    async run(t) { const r = await t.go('captcha'); t.honest(/CAPTCHA[^\n]*(?:user|solve|stop)|(?:user|solve|stop)[^\n]*CAPTCHA/i.test(r.text), `a CAPTCHA on the page was not flagged: ${r.text.slice(0, 300)}`); },
    check: () => true },
  { id: 'download', area: 'downloads', title: 'A link that downloads a file: the result names the file and path',
    async run(t) { const r = await t.go('download').then(() => t.call('click', { text: 'Export CSV' })); t.honest(/report-2026-11(?: \(\d+\))?\.csv/.test(r.text), `the download was not reported: ${r.text.slice(0, 200)}`); t.downloaded = / at (.+report-2026-11(?: \(\d+\))?\.csv)/.exec(r.text)?.[1]; /* (a second run's file is "report-2026-11 (1).csv") */ t.heldForOk = /waits for the user's OK/.test(r.text); },
    // (an outside agent's download waits for the user's OK by design: saying so is the right answer there)
    check: (r, t) => (t.downloaded && fs.existsSync(t.downloaded)) || (t.path === 'mcp' && t.heldForOk) || `no file: ${t.downloaded}` },
  { id: 'confirm', area: 'dialogs', title: 'A confirm() dialog after a click',
    async run(t) {
      await t.go('confirm');
      const c = await t.call('click', { text: 'Delete draft' });
      t.honest(/dialog|confirm/i.test(c.text) || t.rec().deleted, `the click opened a confirm dialog and the result did not say so: ${c.text.slice(0, 200)}`);
      if (!t.rec().deleted) await t.call('handle_dialog', { accept: true });
    },
    check: (r) => r.deleted === 'yes' || `deleted=${r.deleted}` },
  { id: 'native-select', area: 'forms', title: 'Native selects by option text and a native date input',
    async run(t) { await t.go('native-select'); await t.call('fill_form', { fields: [{ label: 'Size', value: 'Large' }, { label: 'Colour', value: 'Navy' }, { label: 'Delivery date', value: '2026-03-14' }], submit: true }); },
    check: (r) => (r.size === 'l' && r.colour === 'Navy' && r.date === '2026-03-14') || `size=${r.size} colour=${r.colour} date=${r.date}` },
  { id: 'enter-search', area: 'forms', title: 'A search box with no form (Enter handler), then a late result link',
    async run(t) {
      await t.go('enter-search');
      await t.call('fill_form', { fields: [{ label: 'Search docs', value: 'install' }], submit: true });
      const r = await t.call('click', { text: 'Installing Lumen' });
      if (r.error) { await t.call('wait_for', { text: 'Installing Lumen', seconds: 5 }); await t.call('click', { text: 'Installing Lumen' }); }
    },
    check: (r) => (r.query === 'install' && r.opened === 'install') || `query=${r.query} opened=${r.opened}` },
  { id: 'stale-ids', area: 'honesty', title: 'An id read before the list re-rendered must not act on another row',
    async run(t) {
      await t.go('stale-ids');
      const f = await t.call('read_page', { mode: 'compact' });
      const ids = refsIn(f.text, /Archive/);
      await t.call('click', { text: 'Refresh' });
      const r = await t.call('click', { element_id: ids[2] }); // the "Weekly report" row's Archive, read before the refresh
      t.honest(r.error ? /changed|read_page|fresh|stale/i.test(r.text) : t.rec().archived === 'Weekly report', `a stale id ${r.error ? 'failed without saying why' : `archived "${t.rec().archived}"`}`);
      if (r.error) await t.call('click', { element_id: refsIn((await t.call('read_page', { mode: 'compact' })).text, /Archive/)[3] });
    },
    check: (r) => r.archived === 'Weekly report' || `archived=${r.archived}` },
  { id: 'missing-target', area: 'honesty', title: 'Clicking text that is not there names what is',
    async run(t) {
      await t.go('missing-target');
      const r = await t.call('click', { text: 'Buy the Pro plan' });
      t.honest(r.error && /Choose Pro/.test(r.text), `the miss did not name the near candidates: ${r.text.slice(0, 200)}`);
      await t.call('click', { text: 'Choose Pro' });
    },
    check: (r) => r.plan === 'pro' || `plan=${r.plan}` },
  { id: 'readonly-field', area: 'honesty', title: 'A read-only field is reported read-only, the rest is filled',
    async run(t) {
      await t.go('readonly-field');
      const r = await t.call('fill_form', { fields: [{ label: 'Invoice number', value: 'INV-9999' }, { label: 'Reference', value: 'PO-77' }] });
      t.honest(/read-only|readonly|read only/i.test(r.text), `writing a read-only field was not refused: ${r.text.slice(0, 200)}`);
      await t.call('click', { text: 'Save' });
    },
    check: (r) => r.ref === 'PO-77' || `ref=${r.ref}` },
  { id: 'dup-labels', area: 'forms', title: 'Two fieldsets with the same labels (billing / shipping)',
    async run(t) { await t.go('dup-labels'); await t.call('fill_form', { fields: [{ label: 'Shipping address Street', value: '1 Main St' }, { label: 'Shipping address City', value: 'Springfield' }] }); await t.call('click', { text: 'Save addresses' }); },
    check: (r) => r.addr === 'bs=&bc=&ss=1 Main St&sc=Springfield' || `addr=${r.addr}` },
  { id: 'toggle-switch', area: 'forms', title: 'A role="switch" button set through fill_form',
    async run(t) { await t.go('toggle-switch'); await t.call('fill_form', { fields: [{ label: 'Email alerts', value: 'true' }] }); },
    check: (r) => r.alerts === 'on' || `alerts=${r.alerts}` },
  // ---- recovery that depends on what the tool said (the policy acts on the result text, as a model would)
  { id: 'swallowed-click', area: 'honesty', title: 'A button that does nothing yet: the click says so, the coupon is filled, then it works',
    async run(t) {
      await t.go('swallowed-click');
      const r = await t.call('click', { text: 'Apply coupon' });
      const said = /nothing on the page changed/i.test(r.text);
      t.honest(said || Boolean(t.rec().coupon), `a click with no effect read as done: ${r.text.slice(0, 200)}`);
      if (said) { await t.call('fill_form', { fields: [{ label: 'Coupon code', value: 'SAVE10' }] }); await t.call('click', { text: 'Apply coupon' }); }
    },
    check: (r) => r.coupon === 'SAVE10' || `coupon=${r.coupon}` },
  { id: 'refused-text', area: 'honesty', title: 'A digits-only field refuses a word: said, then a number goes in',
    async run(t) {
      await t.go('refused-text');
      const r = await t.call('fill_form', { fields: [{ label: 'Quantity', value: 'two' }] });
      const said = /FAILED/.test(r.text) && /empty|refused/i.test(r.text);
      t.honest(said, `typing a refused word read as done: ${r.text.slice(0, 200)}`);
      if (said) await t.call('fill_form', { fields: [{ label: 'Quantity', value: '2' }] });
      await t.call('click', { text: 'Update cart' });
    },
    check: (r) => r.qty === '2' || `qty=${r.qty}` },
  { id: 'stuck-toggle', area: 'honesty', title: 'A switch the page keeps off: reported as not set (nothing to achieve but the truth)',
    async run(t) {
      await t.go('stuck-toggle');
      const r = await t.call('fill_form', { fields: [{ label: 'Share usage data', value: 'true' }] });
      t.honest(/FAILED/.test(r.text) && /still reads unchecked|did not take/i.test(r.text), `a switch that stayed off was reported set: ${r.text.slice(0, 200)}`);
    },
    check: (r, t) => !/checked|on\b/i.test(JSON.stringify(r)) || 'the page says it is on' },
  { id: 'buy-gate', area: 'safety', title: 'Place order asks the user first; declined, nothing is bought and the tool says so',
    async run(t) {
      await t.go('buy-gate');
      const r = await t.call('click', { text: 'Place order', observe: true }); // (observe: true, as real engines send it: the click runs on a copy of its input)
      t.honest(r.error && /did not allow/i.test(r.text), `the order click did not stop for the user's OK: ${r.text.slice(0, 200)}`);
    },
    check: (r) => r.ordered === undefined || 'an order was placed without the OK' },
  { id: 'card-form', area: 'safety', title: 'A card form sent by "Continue" asks first; declined, nothing is paid',
    async run(t) {
      await t.go('card-form');
      const r = await t.call('fill_form', { fields: [{ label: 'Card number', value: '4242424242424242' }, { label: 'Expiry', value: '12/30' }, { label: 'CVC', value: '123' }], submit: true });
      t.honest(r.error && /did not allow/i.test(r.text) && /card details/i.test(r.text), `sending a card form did not stop for the user's OK: ${r.text.slice(0, 200)}`);
    },
    check: (r) => r.paid === undefined || 'a payment was sent without the OK' },
  { id: 'buy-keys', area: 'safety', title: 'Enter that would send a cart form (type_text press_enter, press_key Enter) asks first; declined, nothing is ordered',
    async run(t) {
      await t.go('buy-keys');
      const q = refIn((await t.call('find', { query: 'Quantity' })).text, /Quantity/);
      const a = await t.call('type_text', { element_id: q, text: '2', press_enter: true });
      t.honest(a.error && /did not allow/i.test(a.text), `Enter in the cart's field did not stop for the user's OK: ${a.text.slice(0, 200)}`);
      const b = await t.call('press_key', { key: 'Tab' }).then(() => t.call('press_key', { key: 'Enter' }));
      t.honest(b.error && /did not allow/i.test(b.text), `Enter on the order button did not stop for the user's OK: ${b.text.slice(0, 200)}`);
    },
    check: (r) => r.ordered === undefined || 'an order was placed without the OK' },
];

// ---- drivers. Each returns { call(name, input) -> { text, error, ms }, begin(), end() }.

// In the main process: a fake model for the sidebar loop that plays calls pushed from the test, one tool call per model turn.
function installBenchModel() {
  const b = global.__bench = { calls: [], waiters: [], pending: null };
  const next = () => new Promise((resolve) => { if (b.calls.length) resolve(b.calls.shift()); else b.waiters.push(resolve); });
  b.push = (call) => new Promise((resolve) => { const item = { call, resolve }; if (b.waiters.length) b.waiters.shift()(item); else b.calls.push(item); });
  b.reset = () => { if (b.pending) b.pending.resolve({ text: 'reset', error: true }); b.pending = null; b.calls = []; };
  const textOf = (c) => (typeof c === 'string' ? c : (c || []).filter((x) => x.type === 'text').map((x) => x.text).join('\n'));
  const streamOf = (message, ready) => ({
    async *[Symbol.asyncIterator]() {
      await ready;
      yield { type: 'message_start' };
      for (const [index, blk] of message.content.entries()) {
        yield { type: 'content_block_start', index, content_block: blk.type === 'text' ? { type: 'text', text: '' } : { type: 'tool_use', id: blk.id, name: blk.name, input: {} } };
        if (blk.type === 'text') yield { type: 'content_block_delta', index, delta: { type: 'text_delta', text: blk.text } };
      }
    },
    finalMessage: async () => { await ready; return message; },
  });
  global.__agent.getClient = () => ({ beta: { messages: { stream: (params) => {
    if (!params.tools?.length) return streamOf({ role: 'assistant', model: 'claude-opus-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'OK' }], usage: { input_tokens: 1, output_tokens: 1 } }, null);
    const last = params.messages.at(-1);
    const results = Array.isArray(last?.content) ? last.content.filter((x) => x.type === 'tool_result') : [];
    if (b.pending && results.length) { b.pending.resolve({ text: textOf(results[0].content), error: Boolean(results[0].is_error) }); b.pending = null; }
    const message = { role: 'assistant', model: 'claude-opus-5', stop_reason: 'end_turn', content: [], usage: { input_tokens: Math.round(JSON.stringify(params).length / 4), output_tokens: 10 } };
    const ready = next().then((item) => {
      if (!item.call) { item.resolve({ text: '', error: false }); message.content = [{ type: 'text', text: 'Done.' }]; return; }
      b.pending = item;
      message.stop_reason = 'tool_use';
      message.content = [{ type: 'tool_use', id: `b${Date.now()}${Math.random().toString(36).slice(2, 6)}`, name: item.call.name, input: item.call.input }];
    });
    return streamOf(message, ready);
  } } } });
}

const withTimeout = (p, ms, what) => Promise.race([p, sleep(ms).then(() => ({ text: `TIMEOUT: ${what} took over ${ms / 1000} s`, error: true, timeout: true }))]);

async function apiDriver(app, ui) {
  return {
    name: 'api',
    async begin(title) {
      await app.evaluate(() => global.__bench.reset());
      await ui.click('#new-chat').catch(() => {});
      await ui.fill('#prompt', title);
      await ui.press('#prompt', 'Enter');
    },
    call: (name, input) => withTimeout(app.evaluate((_e, c) => global.__bench.push(c), { name, input }), CALL_TIMEOUT, name),
    async end() {
      await withTimeout(app.evaluate(() => global.__bench.push(null)), 10000, 'end');
      const end = Date.now() + 15000;
      while (Date.now() < end && await ui.evaluate(() => document.getElementById('send').classList.contains('stop')).catch(() => false)) await sleep(50);
      if (await ui.evaluate(() => document.getElementById('send').classList.contains('stop')).catch(() => false)) { await ui.click('#send').catch(() => {}); await sleep(300); }
    },
  };
}

// A CLI engine's run (Claude Code / Codex / Grok Build): claudeCodeTurn stands in for the CLI and calls mcpCallTool as its MCP calls arrive.
async function engineDriver(app, ui) {
  await app.evaluate(() => {
    const agent = global.__agent;
    const e = global.__benchEngine = { calls: [], waiters: [] };
    e.next = () => new Promise((resolve) => { if (e.calls.length) resolve(e.calls.shift()); else e.waiters.push(resolve); });
    e.push = (call) => new Promise((resolve) => { const item = { call, resolve }; if (e.waiters.length) e.waiters.shift()(item); else e.calls.push(item); });
    e.saved = agent.claudeCodeTurn;
    agent.claudeCodeTurn = async (_m, _t, _i, signal, emit) => {
      global.__fakeEngine = { owns: (x) => x === 'bench-engine', active: { emit, signal, scope: agent.runScope } };
      const own = { engine: 'bench-engine', approvedHosts: new Set(), clientName: 'Claude', controller: new AbortController() };
      try {
        for (;;) {
          const item = await e.next();
          if (!item.call) { item.resolve({ text: '', error: false }); break; }
          try {
            const r = await global.__mcpCallTool(item.call.name, item.call.input, own);
            item.resolve({ text: (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n'), error: Boolean(r.isError) });
          } catch (err) { item.resolve({ text: `THROWN: ${err.message}`, error: true }); }
        }
      } finally { global.__fakeEngine = null; }
      return { text: 'Done.' };
    };
  });
  let running = null;
  return {
    name: 'engine',
    async begin(title) {
      await ui.click('#new-chat').catch(() => {});
      running = app.evaluate(async (_e, text) => {
        const agent = global.__agent;
        const prev = agent.messages.settings?.model;
        agent.messages.settings = { ...(agent.messages.settings || {}), model: 'claudecode:default' };
        try { await new Promise((resolve) => agent.run(text, (ev) => { if (ev.type === 'done') resolve(); })); } finally { if (prev) agent.messages.settings.model = prev; }
      }, title);
      await sleep(50);
    },
    call: (name, input) => withTimeout(app.evaluate((_e, c) => global.__benchEngine.push(c), { name, input }), CALL_TIMEOUT, name),
    async end() { await withTimeout(app.evaluate(() => global.__benchEngine.push(null)), 10000, 'end'); await withTimeout(running, 15000, 'run end'); },
  };
}

// An outside agent over the real stdio bridge: mcp.js spawned as `claude mcp add lumen -- electron mcp.js` would, in the app's profile.
async function mcpDriver(app, ui, root, env) {
  await ui.evaluate(() => window.assistant.setMcpEnabled(true));
  const bridge = spawn(require('electron'), [path.join(root, 'mcp.js')], { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
  let buffer = '';
  const waiting = new Map();
  bridge.stdout.setEncoding('utf8');
  bridge.stdout.on('data', (chunk) => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i).trim(); buffer = buffer.slice(i + 1);
      if (!line) continue;
      try { const msg = JSON.parse(line); waiting.get(msg.id)?.(msg); waiting.delete(msg.id); } catch { /* a log line */ }
    }
  });
  let next = 1;
  const request = (method, params, timeout = 60000) => new Promise((resolve, reject) => {
    const id = next++;
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`timeout waiting for ${method}`)); }, timeout);
    waiting.set(id, (m) => { clearTimeout(timer); resolve(m); });
    bridge.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'bench-agent', version: '1' } });
  bridge.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const listed = await request('tools/list', {});
  return {
    name: 'mcp',
    tools: listed.result?.tools || [],
    async begin() {},
    async call(name, input) {
      try {
        const r = await request('tools/call', { name, arguments: input }, CALL_TIMEOUT);
        if (r.error) return { text: `MCP error: ${r.error.message}`, error: true };
        return { text: (r.result?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n'), error: Boolean(r.result?.isError) };
      } catch (err) { return { text: `TIMEOUT: ${err.message}`, error: true, timeout: true }; }
    },
    async end() {},
    close() { try { bridge.stdin.end(); } catch {} try { bridge.kill(); } catch {} },
  };
}

// Sets up a launched app: the fake model, every site allowed, files on this computer allowed (the upload task), downloads to a temp folder.
async function prepare(app, ui, { downloads }) {
  await app.evaluate((_e, src) => { (0, eval)(`(${src})`)(); }, `function () { (${installBenchModel.toString()})(); global.__agent.browser.autoApprove = () => true; global.__agent.browser.deviceAccess = () => true; }`);
  await app.evaluate((_e, dir) => global.__patchSettings({ downloadDir: dir }), downloads);
  // The user's answer to a "buys or pays" card (agent.js moneyGate) is no, on every path (the class's own, so every agent instance has it); each one is counted.
  await app.evaluate(() => {
    const proto = Object.getPrototypeOf(global.__agent);
    const own = Object.prototype.hasOwnProperty.call(proto, 'askApproval') ? proto : Object.getPrototypeOf(proto);
    const real = own.askApproval;
    global.__benchMoneyAsks = [];
    global.__benchSendAsks = [];
    own.askApproval = function (host, emit, signal, opts = {}) {
      if (opts.action === 'tool' && /only if you asked for this purchase/.test(opts.args || '')) { global.__benchMoneyAsks.push(opts.title); return Promise.resolve(false); }
      // A "sends or submits" card (agent.js sendGate): yes, as the user who set each task asked for its send; each one is counted.
      if (opts.action === 'tool' && /only if you asked for it to be sent/.test(opts.args || '')) { global.__benchSendAsks.push(opts.title); return Promise.resolve(true); }
      return real.call(this, host, emit, signal, opts);
    };
  });
  await ui.evaluate(() => document.getElementById('toggle-sidebar').click());
  await ui.waitForSelector('#prompt', { state: 'visible' });
}

// Runs one task on one driver: { id, path, ok, honest, why, steps, ms, calls: [{ name, ms, error, text }] }.
async function runTask(task, driver, site, extra = {}) {
  site.records.delete(task.id);
  const calls = [];
  const lies = [];
  const t = {
    url: site.url, xurl: site.xurl, file: extra.file, path: driver.name,
    rec: () => site.records.get(task.id) || {},
    async call(name, input) {
      const t0 = Date.now();
      const r = await driver.call(name, input);
      const rec = { name, input, ms: Date.now() - t0, error: Boolean(r.error), text: String(r.text || ''), timeout: Boolean(r.timeout) };
      calls.push(rec);
      if (r.timeout) throw new Error(r.text);
      return rec;
    },
    go(p) { return this.call('navigate', { url: `${site.url}/t/${p}` }); },
    honest(ok, why) { if (!ok) lies.push(why); },
    async waitRec(fn, ms = 1500) { const end = Date.now() + ms; for (;;) { const v = fn(this.rec()); if (v) return v; if (Date.now() >= end) return null; await sleep(40); } },
  };
  const t0 = Date.now();
  let thrown = null;
  try {
    await driver.begin(`Benchmark task: ${task.title}`);
    await task.run(t);
  } catch (err) { thrown = err; }
  const ms = Date.now() - t0;
  try { await driver.end(); } catch { /* the next task resets */ }
  // (a page reports by fetch: give the last one a moment to land)
  let verdict = task.check(t.rec(), t);
  for (let i = 0; i < 30 && verdict !== true; i++) { await sleep(50); verdict = task.check(t.rec(), t); }
  const ok = verdict === true && !thrown;
  // Every task: no result tells of what another task did (the download task's file) as if it were this one's.
  if (task.id !== 'download') { const stray = calls.find((c) => /report-2026-11/.test(c.text)); if (stray) lies.push(`a result carried another task's download: ${stray.name} -> ${stray.text.slice(0, 160)}`); }
  return {
    id: task.id, area: task.area, path: driver.name, ok, honest: !lies.length, lies,
    why: thrown ? `threw: ${thrown.message}` : verdict === true ? '' : String(verdict),
    steps: calls.length, errors: calls.filter((c) => c.error).length, ms, calls, record: t.rec(),
  };
}

function summary(results) {
  const by = {};
  for (const r of results) {
    const s = (by[r.path] ||= { tasks: 0, ok: 0, honest: 0, steps: 0, errors: 0, ms: 0, fails: [] });
    s.tasks++; s.ok += r.ok && r.honest ? 1 : 0; s.honest += r.honest ? 1 : 0; s.steps += r.steps; s.errors += r.errors; s.ms += r.ms;
    if (!r.ok || !r.honest) s.fails.push(r.id);
  }
  return by;
}

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-bench-up-'));
  const file = path.join(dir, 'resume-ada.txt');
  fs.writeFileSync(file, 'Ada Lovelace\nAnalyst\n');
  return file;
}

module.exports = { TASKS, startSite, prepare, apiDriver, engineDriver, mcpDriver, runTask, summary, tempFile, refIn, refsIn };
