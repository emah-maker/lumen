// The AI's tabs stay after the user's (main.js aiTabsLast, browser/tab-groups.js dockLast, styles.css .group-label.ai): however many
// tabs the AIs open, the user's own tabs keep their places at the start of the strip. A tab the user opens while a chat works goes
// before the AI's groups (it used to land after them, and the next chat's group after it); three chats at once keep their labels
// small, so the user's tabs are not squeezed; a chat's kept results stay after the user's tabs (they used to jump to the very start);
// a tab the user asked the AI to open joins the user's tabs. Real Lumen, hidden (LUMEN_TEST_BACKGROUND=1), throwaway profile, a fake
// model through the real open_tab and parallel_tasks paths, local pages. AI_STRIP_SHOTS=<dir>: also saves the strip at each step.
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 15000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await Promise.resolve(fn()).catch(() => null); if (v) return v; await sleep(150); } return v; };
const SHOTS = process.env.AI_STRIP_SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

// global.__turns[who]: the model's turns, each a list of calls (a string: open_tab of that path; several: parallel calls in one turn).
// global.__hold[who]: the final answer waits until released. global.__final[who]: added to the final answer (@ = the pages' address).
const fakeModel = (app, base) => app.evaluate((_e, b) => {
  global.__turns = {};
  global.__hold = {};
  global.__final = {};
  global.__agent.getClient = () => ({ beta: { messages: { stream: (params) => {
    const who = /chat-(\w+)/.exec(JSON.stringify(params.messages[0]))?.[1] || '?';
    const done = params.messages.filter((m) => m.role === 'assistant').length;
    const usage = { input_tokens: 100, output_tokens: 20 };
    const turn = (global.__turns[who] || [])[done];
    const text = turn ? `${who} step ${done + 1}` : `${who} done`;
    const call = (p) => (typeof p === 'string' ? { name: 'open_tab', input: { url: b + p } } : { name: p.name, input: JSON.parse(JSON.stringify(p.input || {}).replace(/"\/(\w[\w-]*)"/g, (_m, x) => JSON.stringify(`${b}/${x}`))) });
    const final = `${text}${global.__final[who] ? ` ${String(global.__final[who]).replace(/@/g, b)}` : ''}`;
    const content = turn ? [{ type: 'text', text }, ...turn.map((p, i) => ({ type: 'tool_use', id: `tu-${who}-${done}-${i}`, ...call(p) }))] : [{ type: 'text', text: final }];
    return {
      async *[Symbol.asyncIterator]() {
        yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } };
        await new Promise((r) => setTimeout(r, 120));
        if (!turn && global.__hold[who]) await global.__hold[who].p;
      },
      finalMessage: async () => ({ role: 'assistant', model: 'claude-opus-5', stop_reason: turn ? 'tool_use' : 'end_turn', content, usage }),
    };
  } } } });
}, base);

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 700)}`}`); };
  const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(`<!doctype html><title>${req.url.slice(1) || 'home'}</title><body><h1>PAGE ${req.url}</h1></body>`); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'aitabslast-'));
  const nope = path.join(profile, 'no-such-cli.exe'); // (the user's installed CLIs stay out of it)
  const app = await electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, LUMEN_AI_TIDY_TEST: '1', ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_CLAUDE_BIN: nope, LUMEN_CODEX_BIN: nope, LUMEN_GROK_BIN: nope, LUMEN_AGY_BIN: nope } });
  try {
    const ui = await app.firstWindow();
    await ui.waitForSelector('.tab');
    const errors = [];
    ui.on('pageerror', (e) => errors.push(e.message));
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed()); w.setSize(1400, 860); });
    await app.evaluate(() => { global.__settings.backend.set('sidebarNewChat', false); });
    await fakeModel(app, base);
    const winId = await app.evaluate(() => global.__windows.list()[0].windowId);
    // The user's own tabs: four pages, on the second one, the sidebar open there.
    const userIds = [];
    for (const p of ['/mail', '/docs', '/news', '/shop']) userIds.push(await app.evaluate((_e, a) => global.__windows.open(a.w, a.u).id, { w: winId, u: base + p }));
    const startTab = (await app.evaluate(() => global.__windows.list()[0].tabs.map((t) => t.id))).find((id) => !userIds.includes(id));
    if (startTab != null) await app.evaluate((_e, id) => global.__notifyClick.closeTab(id), startTab);
    await app.evaluate((_e, id) => global.__aiTabs.switchTo(id), userIds[1]);
    await ui.evaluate(() => document.getElementById('toggle-sidebar').click());
    await ui.waitForSelector('#sidebar', { state: 'visible' });

    const state = () => app.evaluate(() => {
      const w = global.__windows.list()[0];
      const groups = [...global.__tabGroups.groups.values()].map((g) => ({ id: g.id, name: g.name, collapsed: g.collapsed, ai: Boolean(g.aiTabs), kept: g.aiKept != null }));
      return { activeId: w.activeId, groups, tabs: w.tabs.map((t) => { const x = global.__aiTabs.tab(t.id); return { id: t.id, ai: Boolean(x?.openedBy), keep: Boolean(x?.openedBy?.keep), forUser: Boolean(x?.openedBy?.forUser), groupId: t.groupId, url: (t.url || '').replace(/^http:\/\/127\.0\.0\.1:\d+/, '') }; }) };
    });
    const strip = () => ui.evaluate(() => {
      const c = document.querySelector('#tabs');
      const items = [...c.children].filter((el) => el.classList.contains('tab') || el.classList.contains('group-label')).map((el) => ({ k: el.classList.contains('tab') ? 'tab' : 'label', ai: el.classList.contains('ai'), id: el.dataset.id || null, w: Math.round(el.getBoundingClientRect().width) }));
      return { width: Math.round(c.getBoundingClientRect().width), overflow: c.scrollWidth > c.clientWidth + 1, items };
    });
    const shot = async (name) => {
      if (!SHOTS) return;
      const box = await ui.evaluate(() => { const r = document.querySelector('#tabs').getBoundingClientRect(); return { x: 0, y: Math.max(0, r.y - 2), width: window.innerWidth, height: r.height + 4 }; });
      await ui.screenshot({ path: path.join(SHOTS, `${name}.png`), clip: box });
    };
    const send = async (text) => { await ui.fill('#prompt', text); await ui.press('#prompt', 'Enter'); };
    const bodyText = () => ui.evaluate(() => document.body.innerText);
    const hold = (who) => app.evaluate((_e, w) => { let r; const p = new Promise((x) => { r = x; }); global.__hold[w] = { p, r }; }, who);
    const release = (who) => app.evaluate((_e, w) => global.__hold[w]?.r(), who);
    const turns = (who, list) => app.evaluate((_e, a) => { global.__turns[a.who] = a.list; }, { who, list });
    const userNewTab = async (p) => { await app.evaluate(({ ipcMain }, u) => ipcMain.emit('tab:new', {}, u), base + p); await sleep(300); const s = await state(); const id = s.tabs.find((t) => t.url === p)?.id; await app.evaluate((_e, x) => global.__aiTabs.switchTo(x), userIds[1]); return id; };
    // The user's tabs (not the AI's) all come before every AI tab, and the first four are where they were.
    const userFirst = (s) => { const firstAi = s.tabs.findIndex((t) => t.ai && !t.forUser); return firstAi === -1 || s.tabs.slice(firstAi).every((t) => t.ai && !t.forUser); };
    const kept4 = (s) => userIds.every((id, i) => s.tabs[i]?.id === id);
    const fmt = (s) => s.tabs.map((t) => (t.ai ? `A${t.groupId || '-'}${t.keep ? 'k' : ''}${t.forUser ? 'u' : ''}` : `U${t.id}`)).join(' ');
    await shot('0-user-only');
    const userWidth0 = (await strip()).items.find((i) => i.id === String(userIds[0]))?.w || 0;

    // ---- 1. one chat opens 28 pages (three at a time, then one by one); the user opens a tab of their own halfway
    const s1 = [];
    for (let i = 0; i < 8; i++) s1.push([`/a${i}x`, `/a${i}y`, `/a${i}z`]);
    for (let i = 0; i < 4; i++) s1.push([`/a-seq${i}`]);
    await turns('A', s1);
    await hold('A');
    await send('chat-A: research twenty-eight pages');
    await waitFor(async () => /A step 5/.test(await bodyText()), 30000);
    const mine1 = await userNewTab('/user-new');
    await waitFor(async () => /A done/.test(await bodyText()), 40000);
    await sleep(800);
    let s = await state();
    await shot('1-one-chat-running');
    check('one chat at work: the user\'s new tab is with their tabs, before the AI\'s', userFirst(s) && s.tabs.findIndex((t) => t.id === mine1) === 4, fmt(s));
    check('...the user\'s four tabs are where they were, and the user is still on theirs', kept4(s) && s.activeId === userIds[1], `${fmt(s)} active ${s.activeId}`);
    await release('A');
    await waitFor(async () => (await state()).tabs.every((t) => !t.ai), 8000);
    s = await state();
    check('the chat\'s tabs close when it finishes: nothing of it is left in the strip', s.tabs.every((t) => !t.ai) && kept4(s), fmt(s));

    // ---- 2. three chats at once, 10 pages each (two per turn); the user opens a tab while they run
    const mk = (who) => Array.from({ length: 5 }, (_x, i) => [`/${who}${i}p`, `/${who}${i}q`]);
    for (const who of ['B', 'C', 'D']) { await turns(who, mk(who.toLowerCase())); await hold(who); }
    for (const [who, task] of [['B', 'compare laptops'], ['C', 'plan a trip'], ['D', 'find recipes']]) { await ui.click('#new-chat'); await sleep(300); await send(`chat-${who}: ${task}`); }
    await sleep(1200);
    const mine2 = await userNewTab('/user-new-2');
    await waitFor(async () => { const t = await bodyText(); return /B done/.test(t) && /C done/.test(t) && /D done/.test(t); }, 40000);
    await waitFor(async () => (await state()).groups.filter((g) => g.ai).length === 3, 8000);
    await sleep(800);
    s = await state();
    const st = await strip();
    await shot('2-three-chats-running');
    check('three chats at work: one folded group each, all after the user\'s tabs (the new one included)', s.groups.filter((g) => g.ai && g.collapsed).length === 3 && userFirst(s) && s.tabs.findIndex((t) => t.id === mine2) === 5, fmt(s));
    check('...the user\'s four tabs are where they were, and the user is still on theirs', kept4(s) && s.activeId === userIds[1], `${fmt(s)} active ${s.activeId}`);
    const labels = st.items.filter((i) => i.k === 'label' && i.ai);
    const userTabs = st.items.filter((i) => i.k === 'tab' && [...userIds, mine1, mine2].map(String).includes(i.id));
    check('...the AI labels are at most 120 px each', labels.length === 3 && labels.every((l) => l.w <= 120), JSON.stringify(labels));
    check('...and the user\'s tabs stay wider than any AI label (labels give up their width first)', userTabs.length === 6 && userTabs.every((t) => labels.every((l) => t.w >= l.w)), JSON.stringify({ userTabs, labels }));
    check('...the labels take at most a third of the strip, and the strip does not overflow', labels.reduce((n, l) => n + l.w, 0) <= st.width / 3 && !st.overflow, JSON.stringify({ width: st.width, labels, overflow: st.overflow, userWidth0 }));
    for (const who of ['B', 'C', 'D']) await release(who);
    await waitFor(async () => (await state()).tabs.every((t) => !t.ai), 10000);
    check('the three chats\' tabs all close when they finish', (await state()).tabs.every((t) => !t.ai), fmt(await state()));

    // ---- 3. helpers side by side (parallel_tasks), then the chat opens pages and keeps one as a result
    for (const h of ['H1', 'H2', 'H3']) await turns(h, [[{ name: 'read_page', input: {} }]]);
    await turns('E', [[{ name: 'parallel_tasks', input: { tasks: [{ task: 'chat-H1 read the first', url: '/e-h1' }, { task: 'chat-H2 read the second', url: '/e-h2' }, { task: 'chat-H3 read the third', url: '/e-h3' }] } }], ['/e1'], ['/e2'], [{ name: 'open_tab', input: { url: '/e3', keep: true } }]]);
    await app.evaluate(() => { global.__final.E = 'Results: @/e3'; });
    await hold('E');
    await ui.click('#new-chat'); await sleep(300);
    await send('chat-E: check three shops at once');
    await waitFor(async () => /E done/.test(await bodyText()), 40000);
    await sleep(800);
    s = await state();
    await shot('3-helpers-running');
    check('helpers at work: their tabs are after the user\'s', s.tabs.some((t) => t.ai) && userFirst(s) && kept4(s), fmt(s));
    await release('E');
    const keptG = await waitFor(async () => (await state()).groups.find((g) => g.kept), 10000);
    await sleep(1500);
    s = await state();
    await shot('4-helpers-after');
    const keptAt = s.tabs.findIndex((t) => keptG && t.groupId === keptG.id);
    check('the kept result goes into a "Kept from" group after the user\'s tabs (it used to jump to the start of the strip)', Boolean(keptG) && keptAt >= userIds.length + 2 && userFirst(s) && kept4(s), fmt(s));
    check('...and nothing else of the run is left', s.tabs.filter((t) => t.ai).every((t) => t.keep), fmt(s));

    // ---- 4. the user asks the AI to open a page for them: it joins the user's tabs, before the AI's
    await turns('F', [['/guide']]);
    await ui.click('#new-chat'); await sleep(300);
    await send('chat-F: open the guide for me');
    await waitFor(async () => /F done/.test(await bodyText()), 20000);
    const guide = await waitFor(async () => (await state()).tabs.find((t) => t.url === '/guide'), 8000);
    s = await state();
    await shot('5-for-user');
    const guideAt = s.tabs.findIndex((t) => t.id === guide?.id);
    check('a tab the user asked for sits with their tabs, before the AI\'s kept group', Boolean(guide?.forUser) && guideAt === userIds.length + 2 && guideAt < s.tabs.findIndex((t) => t.groupId === keptG?.id) && kept4(s), fmt(s));
    check('no page errors in the window', errors.length === 0, errors.join(' | '));
  } catch (err) {
    failures++;
    console.log(`FAIL  threw: ${err.stack || err}`);
  } finally {
    await app.close().catch(() => {});
    server.close();
  }
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall ai-tabs-last checks passed');
  process.exit(failures ? 1 : 0);
})();
