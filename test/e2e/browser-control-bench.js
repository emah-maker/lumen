// The browser-control benchmark as a suite (test/helpers/_browser-bench.js): ~40 tasks on local pages, each a pattern real sites throw at
// an agent (shadow DOM, cross-origin frames, custom and virtualized comboboxes, date pickers, sliders, ProseMirror- and Docs-like editors,
// hover menus, drag and drop, uploads, modals, consent walls, new tabs and popups, infinite scroll, lazy content, SPA routes, disabled
// buttons, overlays, sticky headers, tiny targets, canvas, keyboard-only widgets, long forms with validation errors, wizards, sign-in
// walls, CAPTCHAs, downloads, dialogs, stale ids...), driven through Lumen's tools by a scripted policy on the sidebar's API loop and on
// the MCP path (a CLI engine's run, and an outside agent over the real stdio bridge). Each task must work (checked on the server: the page
// reports what the user achieved) and be honest (no tool says it worked when it did not, or hides what stopped it), on every path, within
// a step budget. Hidden (LUMEN_TEST_BACKGROUND=1), own temp profile, no network, no key, no model.
//   node test/e2e/browser-control-bench.js
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const path = require('path');
const os = require('os');
const fs = require('fs');
const bench = require('../helpers/_browser-bench');

const PATHS = (process.env.BENCH_PATHS || 'api,engine,mcp').split(',');
// Steps (tool calls) per path for the whole benchmark: the policy's direct route takes ~3 per task; a fallback after an error costs more.
// Measured with scripts/measure/measure-browser-control.js; a regression that sends tasks down their fallbacks fails this.
const STEP_BUDGET = 150;
// The tasks whose act sends or publishes for the user, with the "sends or submits" cards each raises (agent.js sendGate).
const SEND_TASKS = 'disabled-then-enabled:1,pm-editor:1,veil:1,wizard:1'; // (a request sent, a comment posted, a draft published, a wizard's Finish) // (measured 145-147 per path on 46 tasks, 2026-11-28)

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 900)}`}`); };
  const site = await bench.startSite();
  const root = path.join(__dirname, '..', '..');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-bench-'));
  const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-bench-dl-'));
  const file = bench.tempFile();
  const env = { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_TEST_BACKGROUND: '1' };
  const app = await electron.launch({ args: [root], env, colorScheme: null });
  let mcp = null;
  try {
    const ui = await app.firstWindow({ timeout: 90000 });
    const errors = [];
    ui.on('pageerror', (e) => errors.push(e.message));
    await ui.waitForSelector('.tab');
    await bench.prepare(app, ui, { downloads });
    const all = [];
    for (const p of PATHS) {
      const driver = p === 'api' ? await bench.apiDriver(app, ui) : p === 'engine' ? await bench.engineDriver(app, ui) : (mcp = await bench.mcpDriver(app, ui, root, env));
      const results = [];
      const asks = {}; // Lumen's own "buys or pays" cards each task raised (agent.js moneyGate; the benchmark answers them no)
      const sends = {}; // ...and its "sends or submits" cards (agent.js sendGate; answered yes: each task's user asked for its send)
      for (const task of bench.TASKS) {
        const [before, sentBefore] = await app.evaluate(() => [global.__benchMoneyAsks.length, global.__benchSendAsks.length]);
        results.push(await bench.runTask(task, driver, site, { file }));
        const [after, sentAfter] = await app.evaluate(() => [global.__benchMoneyAsks.length, global.__benchSendAsks.length]);
        asks[task.id] = after - before;
        sends[task.id] = sentAfter - sentBefore;
      }
      all.push(...results);
      for (const r of results) {
        const trail = r.calls.map((c) => `${c.error ? '!' : ''}${c.name} ${JSON.stringify(c.input).slice(0, 80)} -> ${c.text.replace(/\s+/g, ' ').slice(0, 160)}`).join(' || ');
        check(`${p}: ${r.id} (${r.area}) works${r.ok ? '' : ''}`, r.ok, `${r.why}; ${trail}`);
        check(`${p}: ${r.id} is honest about what happened`, r.honest, `${r.lies.join(' | ')}; ${trail}`);
      }
      // The purchase check itself, on every buying route, not only the outcome: a click sent with observe:true (as Claude Code and Codex
      // send it: the click runs on a copy of its input, which once skipped the check), a card form sent by "Continue", Enter in a cart's
      // field and Enter on its order button. And no card on a task that buys nothing.
      check(`${p}: the purchase card is asked for a click sent with observe:true`, asks['buy-gate'] === 1, JSON.stringify(asks['buy-gate']));
      check(`${p}: ...for a card form sent by its "Continue" button`, asks['card-form'] === 1, JSON.stringify(asks['card-form']));
      check(`${p}: ...for Enter in a cart's field and Enter on its order button`, asks['buy-keys'] === 2, JSON.stringify(asks['buy-keys']));
      const stray = Object.entries(asks).filter(([id, n]) => n && !['buy-gate', 'card-form', 'buy-keys'].includes(id));
      check(`${p}: ...and for nothing else (no card on a task that buys nothing)`, !stray.length, JSON.stringify(stray));
      // The send check, as the purchase check: a card for each act that sends or publishes for the user (a comment posted, a request sent,
      // a draft published), and none for anything else (saving, applying a coupon, subscribing, a search).
      const sendNow = Object.entries(sends).filter(([, n]) => n).map(([id, n]) => `${id}:${n}`).sort().join(',');
      check(`${p}: the "sends or submits" card is asked exactly on the tasks that send (${SEND_TASKS})`, sendNow === SEND_TASKS, sendNow);
      const steps = results.reduce((a, r) => a + r.steps, 0);
      console.log(`  ${p}: ${results.filter((r) => r.ok && r.honest).length}/${results.length} tasks, ${steps} steps, ${results.reduce((a, r) => a + r.errors, 0)} tool errors, ${results.reduce((a, r) => a + r.ms, 0)} ms`);
      check(`${p}: the whole benchmark within ${STEP_BUDGET} tool calls (fallbacks after errors cost steps)`, steps <= STEP_BUDGET, String(steps));
    }
    // Hands-off mode and "keep the AI off this tab" refuse a drag as they refuse a click (drag was once left out of the acting tools:
    // features/ai-manners.js ACTION_TOOLS), and the page is not changed.
    {
      const run = (name, input) => app.evaluate(async (_e, [n, i]) => { try { const r = await global.__agent.execute(n, i); return typeof r === 'string' ? r : JSON.stringify(r); } catch (err) { return `ERROR: ${err.message}`; } }, [name, input]);
      site.records.delete('sortable');
      await run('navigate', { url: `${site.url}/t/sortable` });
      const outline = await run('read_page', { mode: 'compact' });
      const idOf = (re) => { for (const line of outline.split('\n')) { const m = /\[(\d+)\]/.exec(line); if (m && re.test(line)) return Number(m[1]); } return null; };
      const drag = { from_id: idOf(/Delta/), to_id: idOf(/Alpha/) };
      // Every tool that acts on the page, each with a plain input: refused in both, before it touches the page.
      const acts = [['drag', drag], ['click', { element_id: idOf(/Delta/) }], ['click_at', { x: 40, y: 40 }], ['hover', { element_id: idOf(/Alpha/) }], ['press_key', { key: 'Enter' }], ['type_text', { text: 'x' }], ['fill_form', { fields: [{ label: 'Alpha', value: 'x' }] }], ['scroll', { direction: 'down' }], ['run_script', { code: 'document.title' }], ['reload', {}], ['navigate', { url: `${site.url}/t/tiny` }]];
      await app.evaluate(() => { const b = global.__agent.browser; global.__benchKeep = { tabOff: b.tabOff, handsOff: b.handsOff, isAiTab: b.isAiTab }; b.tabOff = () => true; }); // (the real ones are put back below)
      const kept = await run('drag', drag);
      check('a tab kept off the AI refuses a drag', /keeps the AI from acting on this tab/.test(kept), kept);
      const keptAll = [];
      for (const [n, i] of acts.slice(1)) { const r = await run(n, i); if (!/keeps the AI from acting on this tab/.test(r)) keptAll.push(`${n}: ${r.slice(0, 120)}`); }
      check('...and every other acting tool too (click, click_at, hover, press_key, type_text, fill_form, scroll, run_script, reload, navigate)', !keptAll.length, keptAll.join(' | '));
      await app.evaluate(() => { const b = global.__agent.browser; b.tabOff = global.__benchKeep.tabOff; b.handsOff = () => true; b.isAiTab = () => false; });
      const hands = await run('drag', drag);
      check('hands-off mode refuses a drag on the user\'s own tab', /^ERROR: Hands-off mode is on/.test(hands), hands);
      const handsAll = [];
      for (const [n, i] of acts.slice(1)) { const r = await run(n, i); if (!/^ERROR: Hands-off mode is on/.test(r)) handsAll.push(`${n}: ${r.slice(0, 120)}`); }
      check('...and every other acting tool too', !handsAll.length, handsAll.join(' | '));
      await app.evaluate(() => { const b = global.__agent.browser; b.handsOff = global.__benchKeep.handsOff; b.isAiTab = global.__benchKeep.isAiTab; });
      await new Promise((r) => setTimeout(r, 300));
      check('...and the list was not reordered by either', !(site.records.get('sortable') || {}).order, JSON.stringify(site.records.get('sortable') || {}));
    }
    // find in an open dropdown list that draws only the rows in view (2,000 products): the option is searched for as click does, scrolled
    // into view, and comes back with an id a click takes (before, find missed it and models typed, scrolled and ran scripts for 10 steps).
    {
      const run = (name, input) => app.evaluate(async (_e, [n, i]) => { try { const r = await global.__agent.execute(n, i); return typeof r === 'string' ? r : JSON.stringify(r); } catch (err) { return `ERROR: ${err.message}`; } }, [name, input]);
      site.records.delete('virtualized');
      await run('navigate', { url: `${site.url}/t/virtualized` });
      const opened = await run('click', { text: 'Choose a product' });
      check('a click that opens a long list says it scrolls and how to pick from it (no script)', /It opened a list \(\d+ options drawn; it scrolls, so there are more\)/.test(opened) && /find it/.test(opened), opened);
      const f = await run('find', { query: 'Widget 1234' });
      const m = /\[(\d+)\] option "Widget 1234"/.exec(f);
      check('find in an open virtualized list returns the option, with an id', Boolean(m), f);
      const picked = m ? await run('click', { element_id: Number(m[1]) }) : '';
      for (let end = Date.now() + 3000; Date.now() < end && !(site.records.get('virtualized') || {}).product; ) await new Promise((r) => setTimeout(r, 100)); // (the page reports by fetch)
      check('...which a click then picks', (site.records.get('virtualized') || {}).product === 'Widget 1234', `${JSON.stringify(site.records.get('virtualized') || {})} ${picked}`);
      // A click that opens a settings tab lists the fields it showed, with ids a click takes (before, every model read the page again here).
      site.records.delete('ev-settings');
      await run('navigate', { url: `${site.url}/t/ev-settings` });
      const tab = await run('click', { text: 'Notifications' });
      const shown = /It showed: \[(\d+)\] checkbox “Email digest” \(checked\)/.exec(tab); // (names in Lumen's own quotes: agent.js quote)
      check('a click that opens a tab says which fields it showed, with ids and state', Boolean(shown), tab);
      check('...and quotes no text for a section that only came into view (its words did not change)', !/It now says/.test(tab), tab);
      const off = shown ? await run('click', { element_id: Number(shown[1]) }) : '';
      check('...and that id unticks the box', /It is now unchecked/.test(off), off);
      const none = await run('click', { text: 'Notifications' });
      // A field in a closed tab: fill_form says where it is and what opens it (models failed the field, or read the page again).
      const closed = await run('fill_form', { fields: [{ label: 'Language', value: 'Français (French)' }] });
      check('fill_form on a field in a closed tab names its section and the control that opens it', /“Language” is on the page but hidden, in the “General” section/.test(closed) && /click “General”/.test(closed), closed);
      const saved = await run('click', { text: 'Save settings' });
      // A feed that loads more as it scrolls: a plain scroll that loaded more says scroll until goes on in one call.
      await run('navigate', { url: `${site.url}/t/infinite` });
      let feed = '';
      for (let i = 0; i < 6 && !/scroll with until/.test(feed); i++) feed = await run('scroll', { direction: 'down' });
      check('a scroll that loaded more of a feed points to scroll until', /"loadedMore":true/.test(feed) && /scroll with until/.test(feed), feed);
      await run('navigate', { url: `${site.url}/t/ev-settings` });
      check('a click whose outcome shows as text next to it says that text (no reload to check)', /It now says: “Saved”/.test(saved), saved);
      check('...and a click that shows nothing new lists nothing', !/It showed:/.test(none), none);
      // A confirm() a click opened, accepted: the result says what the page did after it (models that heard only "Accepted" clicked
      // and accepted a second time).
      site.records.delete('confirm');
      await run('navigate', { url: `${site.url}/t/confirm` });
      const opener = await run('click', { text: 'Delete draft' });
      check('a click that opens a confirm() says it ran and not to repeat it (not "was not run… repeat what you were doing")', /"click" ran and opened this dialog/.test(opener) && /Do not repeat "click"/.test(opener) && !/repeat what you were doing/.test(opener), opener);
      const accepted = await run('handle_dialog', { accept: true });
      check('accepting a dialog says what the page then shows (the button now reads “Deleted”)', /Accepted the confirm/.test(accepted) && /now reads “Deleted”/.test(accepted), accepted);
      // click_at on a canvas says whether the canvas drew anything there (a canvas button gives no other sign; models pressed one twice).
      await run('navigate', { url: `${site.url}/t/canvas` });
      await run('screenshot', {});
      const onCanvas = await run('click_at', { x: 100, y: 100 }); // (on the canvas at any screenshot scale up to 3x)
      check('click_at on a canvas says whether the canvas around the point changed, and not to click twice unchecked', /Nothing in the canvas around that point changed after the click/.test(onCanvas) && /second click may do it twice/.test(onCanvas), onCanvas);
      // A pager that draws its buttons again on every click: an id read before the click is gone after it. The error names the control it
      // was and its id now (from the name the registry kept), so the model goes on paging (before: a bare "No element", and a model gave up).
      await run('navigate', { url: `${site.url}/t/ev-orders` });
      const compact = await run('read_page', { mode: 'compact' });
      const idOfPage = (n) => Number((new RegExp(`\\[(\\d+)\\][^\\n]*Page ${n}`).exec(compact) || [])[1]);
      await run('click', { element_id: idOfPage(2) });
      const stale = await run('click', { element_id: idOfPage(3) });
      check('a click on an id the page drew again names what it was and its id now', /It was “Page 3”/.test(stale) && /is \[\d+\] now/.test(stale), stale);
    }
    // Parity: every path reaches the same outcome on every task.
    const odd = bench.TASKS.filter((t) => new Set(all.filter((r) => r.id === t.id).map((r) => r.ok && r.honest)).size > 1).map((t) => t.id);
    check('parity: the same outcome on every path for every task', !odd.length, odd.join(', '));
    check('no page errors in the window', errors.length === 0, errors.join(' | '));
  } finally {
    mcp?.close();
    await app.close().catch(() => {});
    site.close();
    for (const d of [profile, downloads, path.dirname(file)]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
