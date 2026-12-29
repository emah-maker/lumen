// TradingView's cards on the new-tab page, in one hidden app (the pure rules are in test/units/tradingview-units.js; a chart that comes back after a
// network change is test/e2e/tradingview-refresh-ui.js). The frames load TradingView's own pages; nothing here needs a sign-in. The parts:
//   small sizes (features/tradingview-fit.js): a card of 2 x 2 cells has a frame of about 68 px, where the full chart is all toolbar, a watchlist's tab
//     row eats the first rows and the mini price clips: the page swaps what the frame shows by its size, shrinks the mini view, and swaps back;
//   scheme, wallpaper and interval: the chart follows dark and light, is dark on a wallpaper page (whose cards are dark whatever the scheme), and its
//     interval menu reloads it at the picked bar size and remembers the pick; the mini chart and the watchlist take a date range instead;
//   the watchlist: Settings imports a list from the (stand-in) account, saves it linked, and the card follows the account on refresh. The account's
//     answer is global.__tvLists (main.js only uses it in test mode).
'use strict';
const { launchLumen, sleep } = require('../helpers/_lumen-app'); // first: it loads the app reaper before playwright
const fs = require('fs');
const path = require('path');
const { check, part, finish } = require('../helpers/_checks')();

const CHART = 'wtvchart01';
const MINI = 'wtvmini001';
const LIST = 'wtvlist001';
const AUTO = 'wtvauto001';
const widgets = [
  { id: CHART, type: 'tradingview', tv: { symbol: 'NASDAQ:AAPL', interval: 'D', view: 'chart', theme: 'light' }, x: 0, y: 0, w: 2, h: 2 },
  { id: MINI, type: 'tradingview', tv: { symbol: 'NASDAQ:AAPL', interval: 'D', view: 'mini', theme: 'light' }, x: 3, y: 0, w: 2, h: 2 },
  { id: LIST, type: 'tradingview', tv: { view: 'watchlist', theme: 'light', chart: true, symbols: ['###Tech', 'NASDAQ:AAPL', 'NASDAQ:TSLA', '###Crypto', 'BINANCE:BTCUSDT', '###Index', 'SPX'] }, x: 6, y: 0, w: 2, h: 2 },
  { id: AUTO, type: 'tradingview', tv: { symbol: 'NASDAQ:AAPL', interval: 'D', view: 'mini', theme: 'auto' }, x: 9, y: 0, w: 4, h: 3 },
];
const TECH = { id: 11, name: 'Tech', symbols: ['###Big', 'NASDAQ:AAPL', 'NASDAQ:MSFT'], active: true };
const CRYPTO = { id: 12, name: 'Crypto', symbols: ['BINANCE:BTCUSDT'] };

(async () => {
  const { app, profile, close: quit } = await launchLumen({ settings: { homeWidgets: widgets } });
  try {
    const page = (code) => app.evaluate((_e, c) => global.__wtab.webContents.executeJavaScript(c), code);
    const newTab = () => app.evaluate(() => new Promise((res) => { const t = global.__agent.browser.openTab(); global.__wtab = t; t.webContents.once('did-finish-load', res); }));
    // The page's prefers-color-scheme, emulated (the in-app setting drives it through nativeTheme, which a background test window does not pass on).
    const scheme = (v) => app.evaluate(async (_e, val) => { const d = global.__wtab.webContents.debugger; if (!d.isAttached()) d.attach('1.3'); await d.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: val }] }); }, v);
    // settings.json is written off the main thread, so the file can lag what Settings shows: flush first (main.js __settingsFlush), then read.
    const settingsFile = async () => { await app.evaluate(() => { if (global.__settingsFlush) global.__settingsFlush(); }); return JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8')); };
    const noCards = () => app.evaluate(() => { for (const w of global.__widgets.list()) global.__widgets.remove(w.id); global.__widgets.resetLayout(); }); // (and the sizes last used are forgotten)

    await part('small sizes', async () => {
      await newTab();
      // What one card's frame shows now: the embed's path, its tabs and chart switch (watchlist), and how it is shrunk.
      const look = (id) => page(`(() => {
        const c = document.querySelector('.w-card[data-id="${id}"]'); const f = c && c.querySelector('iframe'); const box = c && c.querySelector('.tv-fit');
        if (!f || !f.getAttribute('src')) return null;
        const u = new URL(f.getAttribute('src')); let opts = null;
        try { opts = JSON.parse(decodeURIComponent(u.hash.slice(1))); } catch {}
        const r = box.getBoundingClientRect();
        return { path: u.pathname, tabs: opts && opts.tabs ? opts.tabs.length : 0, chart: opts ? opts.showChart : null, transform: f.style.transform, fw: f.style.width, box: [Math.round(r.width), Math.round(r.height)], over: box.scrollWidth > box.clientWidth + 1 };
      })()`);
      const until = async (id, test, tries = 60) => { let got = null; for (let i = 0; i < tries; i++) { got = await look(id).catch(() => null); if (got && test(got)) return got; await sleep(150); } return got; };
      const place = (rects) => app.evaluate((_e, r) => global.__widgets.layout(r), rects);
      const scaleOf = (g) => (g && g.transform ? Number(/scale\(([\d.]+)\)/.exec(g.transform)?.[1]) : 1);

      // ---- small: 2 x 2 cells ----
      const chartSmall = await until(CHART, (g) => g.path === '/embed-widget/mini-symbol-overview/');
      check('small chart: the 2 x 2 card shows the mini price view, not the full chart’s toolbar', chartSmall && chartSmall.path === '/embed-widget/mini-symbol-overview/', JSON.stringify(chartSmall));
      check('small chart: the frame is shrunk to fit and nothing overflows the card', chartSmall && scaleOf(chartSmall) < 1 && scaleOf(chartSmall) >= 0.6 && !chartSmall.over, JSON.stringify(chartSmall));
      const miniSmall = await until(MINI, () => true);
      check('small mini: the price view stays the price view, shrunk to fit', miniSmall && miniSmall.path === '/embed-widget/mini-symbol-overview/' && scaleOf(miniSmall) < 1 && !miniSmall.over, JSON.stringify(miniSmall));
      const listSmall = await until(LIST, () => true);
      check('small watchlist: one flat list with no tab row and no chart on top', listSmall && listSmall.path === '/embed-widget/market-overview/' && listSmall.tabs === 1 && listSmall.chart === false && !listSmall.over, JSON.stringify(listSmall));

      // ---- grown: the same cards swap back to the full views ----
      await place([{ id: CHART, x: 0, y: 0, w: 6, h: 6 }, { id: MINI, x: 6, y: 0, w: 4, h: 3 }, { id: LIST, x: 0, y: 7, w: 6, h: 8 }]);
      const chartBig = await until(CHART, (g) => g.path === '/widgetembed/');
      check('big chart: the full chart is back once the card has room', chartBig && chartBig.path === '/widgetembed/' && !chartBig.transform && !chartBig.over, JSON.stringify(chartBig));
      const miniBig = await until(MINI, (g) => !g.transform);
      check('big mini: shown at full size, no shrinking', miniBig && miniBig.path === '/embed-widget/mini-symbol-overview/' && !miniBig.transform, JSON.stringify(miniBig));
      const listBig = await until(LIST, (g) => g.tabs === 3);
      check('big watchlist: its tab row and chart are back', listBig && listBig.tabs === 3 && listBig.chart === true, JSON.stringify(listBig));

      // ---- and small again ----
      await place([{ id: CHART, x: 0, y: 0, w: 2, h: 2 }, { id: MINI, x: 3, y: 0, w: 2, h: 2 }, { id: LIST, x: 6, y: 0, w: 2, h: 2 }]);
      const chartAgain = await until(CHART, (g) => g.path === '/embed-widget/mini-symbol-overview/');
      const listAgain = await until(LIST, (g) => g.tabs === 1);
      check('shrinking again swaps back to the compact views', chartAgain && chartAgain.path === '/embed-widget/mini-symbol-overview/' && listAgain && listAgain.tabs === 1 && listAgain.chart === false, JSON.stringify([chartAgain, listAgain]));

      // ---- theme: the mini view is see-through, and follows the page's light/dark switch ----
      const clear = (id) => page(`(() => { const f = document.querySelector('.w-card[data-id="${id}"] iframe'); return f && { cls: f.className, bg: getComputedStyle(f).backgroundColor, theme: f.getAttribute('src') ? (() => { try { return JSON.parse(decodeURIComponent(new URL(f.getAttribute('src')).hash.slice(1))).colorTheme; } catch { return null; } })() : null, src: f.getAttribute('src') }; })()`);
      await place([{ id: CHART, x: 0, y: 0, w: 6, h: 6 }]);
      let bigChart = null;
      for (let i = 0; i < 40; i++) { bigChart = await clear(CHART); if (bigChart && /widgetembed/.test(bigChart.src)) break; await sleep(150); }
      check('theme: the full chart paints its own background (opaque white behind it until it loads)', bigChart && !/tv-clear/.test(bigChart.cls) && bigChart.bg === 'rgb(255, 255, 255)', JSON.stringify(bigChart));
      const miniNow = await clear(MINI);
      check('theme: the mini price view is see-through, so a dark card shows through instead of a white box', miniNow && /tv-clear/.test(miniNow.cls) && miniNow.bg === 'rgba(0, 0, 0, 0)', JSON.stringify(miniNow));
      await scheme('light');
      await sleep(500);
      check('theme: auto in light mode asks TradingView for the light theme', (await clear(AUTO)).theme === 'light', JSON.stringify(await clear(AUTO)));
      await scheme('dark');
      let dk = null;
      for (let i = 0; i < 40; i++) { dk = await clear(AUTO); if (dk && dk.theme === 'dark') break; await sleep(150); }
      check('theme: switching the page to dark loads the dark address (and keeps the see-through frame)', dk && dk.theme === 'dark' && /tv-clear/.test(dk.cls) && dk.bg === 'rgba(0, 0, 0, 0)', JSON.stringify(dk));
      await sleep(1500);
      const reloaded = await page(`(() => { const f = document.querySelector('.w-card[data-id="${AUTO}"] iframe'); return f.getAttribute('src') !== 'about:blank' && f.src.includes('%22colorTheme%22%3A%22dark%22'); })()`);
      check('theme: the frame ends on the dark address (a hash-only change is routed through a blank page so the widget restarts)', reloaded === true, String(reloaded));
    });

    // One chart card (6 x 5 cells) alone on a new tab page with this background.
    const withChart = (name, { tv = {}, background = 'plain' }, run) => part(name, async () => {
      await noCards();
      await app.evaluate((_e, v) => global.__settings.backend.set('newTabBackground', v), background);
      const id = await app.evaluate(async (_e, cfg) => {
        const { widget } = await global.__widgets.save({ type: 'tradingview', tv: cfg });
        global.__widgets.layout([{ id: widget.id, x: 0, y: 0, w: 6, h: 5 }]);
        return widget.id;
      }, { symbol: 'NASDAQ:CONL', interval: 'D', view: 'chart', theme: 'auto', ...tv });
      await newTab();
      const src = async () => { for (let i = 0; i < 60; i++) { const u = await page(`(() => { const f = document.querySelector('.w-card.tradingview iframe'); return f && f.getAttribute('src'); })()`); if (u && u !== 'about:blank') return new URL(u); await sleep(150); } return null; }; // (a theme change reloads the embed through about:blank on purpose, newtab-widgets.js load(): that step is not the chart's address)
      const theme = async () => { await sleep(800); const u = await src(); return u && u.searchParams.get('theme'); };
      await run({ id, src, theme });
    });

    await withChart('scheme and interval', {}, async ({ id, src, theme }) => {
      await scheme('dark');
      let t = await theme();
      check('dark scheme: the chart loads with theme=dark', t === 'dark', t);
      await scheme('light');
      t = await theme();
      check('switching to light reloads the chart with theme=light', t === 'light', t);
      await scheme('dark');
      t = await theme();
      check('and to dark again', t === 'dark', t);

      check('the card head has an interval menu starting at the stored interval', await page(`document.querySelector('.w-card.tradingview .tv-interval')?.value === 'D'`), 'no menu');
      await page(`(() => { const m = document.querySelector('.w-card.tradingview .tv-interval'); m.value = '60'; m.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await sleep(500);
      const u = await src();
      check('picking 1h reloads the chart at interval=60, theme kept', u && u.searchParams.get('interval') === '60' && u.searchParams.get('theme') === 'dark', u && u.href);
      await sleep(800);
      const saved = (await settingsFile()).homeWidgets.find((w) => w.id === id);
      check('the pick is saved as the widget’s Interval (what Settings edits)', saved?.tv?.interval === '60' && saved.tv.symbol === 'NASDAQ:CONL', JSON.stringify(saved));
      await newTab();
      await scheme('dark');
      const again = await src();
      check('a new tab opens the chart at the saved interval, menu showing it', again && again.searchParams.get('interval') === '60' && (await page(`document.querySelector('.w-card.tradingview .tv-interval')?.value`)) === '60', again && again.href);
    });

    await withChart('wallpaper', { background: 'aurora' }, async ({ theme }) => {
      await scheme('light');
      check('wallpaper page: its cards are dark, so the chart is too, even when the scheme is light', await page(`document.body.classList.contains('on-media')`) && (await theme()) === 'dark', 'light chart');
    });

    // The mini chart and the watchlist take a date range near the interval, in their options.
    for (const [view, extraTv, path_] of [['mini', {}, '/embed-widget/mini-symbol-overview/'], ['watchlist', { symbols: ['NASDAQ:AAPL', 'NASDAQ:MSFT'] }, '/embed-widget/market-overview/']]) {
      await withChart(`date range, ${view}`, { tv: { view, ...extraTv } }, async ({ src }) => {
        await scheme('dark');
        let u = await src();
        const range = (x) => JSON.parse(decodeURIComponent(x.hash.slice(1))).dateRange;
        check(`${view}: loads ${path_} at the range for the stored 1 day (1M)`, u && u.pathname === path_ && range(u) === '1M', u && u.href);
        await page(`(() => { const m = document.querySelector('.w-card.tradingview .tv-interval'); m.value = 'W'; m.dispatchEvent(new Event('change', { bubbles: true })); })()`);
        await sleep(800);
        u = await src();
        check(`${view}: picking 1 week reloads it with the 12M range`, u && range(u) === '12M', u && u.href);
      });
    }

    await part('the watchlist and the account', async () => {
      await noCards();
      await app.evaluate(() => global.__settings.backend.set('newTabBackground', 'plain'));
      const account = (lists) => app.evaluate((_e, l) => { global.__tvCalls = 0; global.__tvLists = async () => { global.__tvCalls++; return l; }; }, lists);
      const W = (method, ...args) => app.evaluate((_e, [m, a]) => global.__widgets[m](...a), [method, args]);

      // Signed out: TradingView answers with its sample list, whose id is null.
      await account([{ id: null, name: 'Watchlist', symbols: ['###Indices', 'SPCFD:SPX'] }]);
      const out = await W('tradingviewLists');
      check('signed out, the account has no lists of the user’s', out.signedIn === false && out.lists.length === 0, JSON.stringify(out));

      const settingsId = await app.evaluate(() => global.__settings.open('widgets'));
      const sp = (code) => app.evaluate((_e, [id, c]) => global.__settings.contents(id).executeJavaScript(c), [settingsId, code]);
      const until = async (code, tries = 40) => { for (let i = 0; i < tries; i++) { if (await sp(code).catch(() => false)) return true; await sleep(150); } return false; };
      await until("Boolean(document.body.dataset.ready && document.getElementById('widget-add-tradingview'))");
      await sp("document.getElementById('widget-add-tradingview').click()");
      await sp("{ const v = document.getElementById('widget-tv-view'); v.value = 'watchlist'; v.dispatchEvent(new Event('change', { bubbles: true })); }");
      const shown = await sp("(() => { const rowHidden = (id) => document.getElementById(id).closest('.row').hidden; return { symbol: rowHidden('widget-tv-symbol'), symbols: !rowHidden('widget-tv-symbols'), sync: !rowHidden('widget-tv-sync') }; })()");
      check('Settings: Watchlist swaps the one-symbol box for the symbols list and its switches', shown.symbol && shown.symbols && shown.sync, JSON.stringify(shown));

      await sp("document.getElementById('widget-tv-import').click()");
      check('Settings: importing while signed out says so and offers Sign in to TradingView', await until("/not signed in/.test(document.getElementById('widget-tv-note').textContent) && !document.getElementById('widget-tv-signin').hidden"), await sp("document.getElementById('widget-tv-note').textContent"));

      await account([TECH, CRYPTO, { id: 13, name: 'Empty', symbols: [] }]);
      await sp("document.getElementById('widget-tv-import').click()");
      check('Settings: signed in, the lists with symbols are offered, the active one picked and filled in', await until("document.querySelectorAll('#widget-tv-lists option').length === 2 && document.getElementById('widget-tv-symbols').value.includes('NASDAQ:MSFT')") && (await sp("document.getElementById('widget-tv-signin').hidden && !document.getElementById('widget-tv-lists').hidden")), await sp("document.getElementById('widget-tv-note').textContent"));
      await sp("{ const l = document.getElementById('widget-tv-lists'); l.value = '12'; l.dispatchEvent(new Event('change')); }");
      check('Settings: picking another list fills in its symbols', (await sp("document.getElementById('widget-tv-symbols').value")) === 'BINANCE:BTCUSDT', await sp("document.getElementById('widget-tv-symbols').value"));
      await sp("{ const l = document.getElementById('widget-tv-lists'); l.value = '11'; l.dispatchEvent(new Event('change')); }");
      await sp("document.getElementById('widget-save').click()");
      await until("!document.getElementById('widget-form')");
      let saved = ((await settingsFile()).homeWidgets || []).find((w) => w.type === 'tradingview');
      check('Settings: the watchlist is saved linked to the account list, sync on, the account’s sections kept', saved && saved.tv.view === 'watchlist' && saved.tv.list?.id === 11 && saved.tv.sync === true && saved.tv.symbols.join() === '###Big,NASDAQ:AAPL,NASDAQ:MSFT', JSON.stringify(saved));
      const item = await sp("[...document.querySelectorAll('.widget-item')].map((e) => e.textContent).join('|')");
      check('Settings: the list row says which list, how many symbols, and that it syncs', /Tech · 2 symbols · synced/.test(item), item);

      // The account changes: a refresh shows the new symbols without touching settings.json.
      await account([{ ...TECH, symbols: ['NASDAQ:NVDA', 'NASDAQ:AMD', 'NASDAQ:AAPL'] }]);
      await sleep(15500); // a widget is fetched at most every 15 s (MIN_REFRESH), even when asked; a forced refresh re-reads the account
      await app.evaluate((_e, id) => global.__widgets.refresh(global.__widgets.list().find((w) => w.id === id), { force: true }), saved.id);
      let card = (await W('forPage')).find((c) => c.id === saved.id);
      const tabs = JSON.parse(decodeURIComponent(new URL(card.data.dark).hash.slice(1))).tabs;
      check('sync: the card follows the account list', tabs[0].symbols.map((s) => s.s).join() === 'NASDAQ:NVDA,NASDAQ:AMD,NASDAQ:AAPL' && card.data.synced && (await app.evaluate(() => global.__tvCalls)) === 1, JSON.stringify(tabs));

      // Signed out later: the last symbols stay, with a note.
      await account([]);
      await sleep(15500);
      await app.evaluate((_e, id) => global.__widgets.refresh(global.__widgets.list().find((w) => w.id === id), { force: true }), saved.id);
      card = (await W('forPage')).find((c) => c.id === saved.id);
      check('sync: signed out later, the card keeps the stored symbols and asks to sign in', /Sign in to TradingView/.test(card.data.note) && /NASDAQ%3AMSFT/.test(card.data.light), card.data.note);

      // The new-tab page frames TradingView's market overview, sandboxed, with the note above it.
      await newTab();
      let got = null;
      for (let i = 0; i < 40 && !got; i++) {
        got = await page(`(() => { const c = document.querySelector('.w-card[data-id="${saved.id}"]'); const f = c && c.querySelector('iframe'); return f && f.getAttribute('src') ? { cls: c.className, src: f.getAttribute('src'), sandbox: f.getAttribute('sandbox'), note: (c.querySelector('.tv-note') || {}).textContent || '', title: f.title } : null; })()`);
        if (!got) await sleep(150);
      }
      check('new tab: the watchlist card frames TradingView’s market overview, sandboxed without top navigation', got && /tv-watchlist/.test(got.cls) && new URL(got.src).pathname === '/embed-widget/market-overview/' && !/allow-top-navigation/.test(got.sandbox) && got.title === 'Tech from TradingView', JSON.stringify(got));
      check('new tab: the sync note shows on the card', got && /Sign in to TradingView/.test(got.note), got && got.note);

      // Editing the symbols by hand unlinks the list (so the typed list isn't overwritten by the next sync).
      await sp(`document.querySelector('.widget-item[data-id="${saved.id}"]').click()`);
      await until("Boolean(document.getElementById('widget-tv-symbols'))");
      await sp("{ const a = document.getElementById('widget-tv-symbols'); a.value += '\\nNYSE:SPY'; a.dispatchEvent(new Event('input', { bubbles: true })); }");
      await sp("document.getElementById('widget-save').click()");
      await until("!document.getElementById('widget-form')");
      saved = (await settingsFile()).homeWidgets.find((w) => w.id === saved.id);
      check('Settings: typing over an imported list unlinks it and keeps what was typed', saved && !saved.tv.list && saved.tv.symbols.includes('NYSE:SPY'), JSON.stringify(saved && saved.tv));
    });
  } finally {
    await quit();
  }
  finish();
})().catch((e) => { console.error(e); process.exit(1); });
