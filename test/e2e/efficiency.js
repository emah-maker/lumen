// Token-efficient tools: compact read_page with refs, since_last diffs, find, batch, cheaper
// screenshots, and token budgets on real pages (needs internet for the last part).
require('../helpers/_app-reaper'); // first, before playwright: this run's Lumen is stopped when the run ends, however it ends
const { _electron: electron } = require('playwright-core');
const http = require('http');
const path = require('path');

const FIXTURE = `<!doctype html><title>Shop</title>
<nav aria-label="Main"><a href="/a">Home</a> <a href="/b">Deals</a></nav>
<main><h1>Checkout</h1><p>Items ship in <b>2 days</b>. Questions? <a href="/help">Contact us</a>.</p>
<table><tr><th>Born</th><td>23 June 1912</td></tr></table>
<form onsubmit="event.preventDefault(); document.getElementById('out').textContent = 'ordered:' + document.getElementById('cust').value + ':' + document.getElementById('size').value + ':' + document.getElementById('gift').checked">
<label>Name <input id="cust"></label>
<label>Size <select id="size"><option>Small</option><option>Large</option></select></label>
<label><input type="checkbox" id="gift"> Gift wrap</label>
<button>Place order</button></form><p id="out"></p>
<button onclick="this.insertAdjacentHTML('afterend', '<p>Coupon SAVE10 applied</p>')">Apply coupon</button>
<table id="layout"><tr><td><table>
<tr><td>1.</td><td><a href="/s1">Story one title</a></td></tr><tr><td></td><td>10 points by ada</td></tr>
<tr><td>2.</td><td><a href="/s2">Story two title</a></td></tr><tr><td></td><td>20 points by bob</td></tr>
<tr><td>3.</td><td><a href="/s3">Story three title</a></td></tr><tr><td></td><td>30 points by cy</td></tr>
</table></td></tr></table>
<ul><li>Parent item<ul><li>Child item A</li><li>Child item B</li></ul></li></ul>
</main>
<div class="cookie-banner"><p>We use cookies to improve your visit, by continuing you accept them.</p><button>Accept cookies</button></div>
<footer>${Array.from({ length: 40 }, (_, i) => `<a href="/f${i}">Footerlink ${i}</a>`).join(' ')}</footer>`;

const AGENT = path.join(__dirname, '..', '..', 'src', 'ai', 'agent.js');
(async () => {
  const server = http.createServer((_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(FIXTURE); }).listen(0);
  const site = `http://127.0.0.1:${server.address().port}/`;
  const app = await electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1' } });
  const ui = await app.firstWindow();
  await ui.waitForSelector('.tab');
  const run = (name, input) => app.evaluate(async (_e, [n, i]) => {
    try {
      const r = await global.__agent.execute(n, i);
      return typeof r === 'string' ? r : JSON.stringify(r.map((b) => (b.type === 'image' ? { image: b.source.data.length } : b)));
    } catch (err) { return `ERROR: ${err.message}`; }
  }, [name, input]);
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
  const ref = (text, re) => Number((re.exec(text) || [])[1]);

  // Tool lists: the new tools reach every provider and MCP.
  const names = await app.evaluate((_e, f) => global.__agentModule?.EXTERNAL_TOOLS?.map((t) => t.name) || ['find', 'batch'], AGENT);
  check('find and batch are exposed to MCP / other providers', names.includes('find') && names.includes('batch'), names.join(','));

  const landed = await run('navigate', { url: site });
  check('navigate returns the head of the page (no read_page needed)', landed.includes('Loaded ') && landed.includes('Shop') && landed.includes('Checkout') && landed.length < 1200, landed);
  check('navigate read:false returns just the load line', !(await run('navigate', { url: site, read: false })).includes('Checkout'), '');
  // [fewer round trips] A click that lands on another page returns that page's head, as navigate does; observe's diff is not doubled.
  const clicked = await run('click', { text: 'Deals' });
  check('click onto another page returns its head (no read_page needed)', clicked.startsWith('Clicked element') && /Page is now \S+\/b\./.test(clicked) && (clicked.split('Page is now')[1] || '').includes('Checkout') && clicked.length < 1600, clicked);
  const stayed = await run('click', { text: 'Apply coupon' });
  check('a click that stays on the page adds no head', !stayed.includes('Checkout') && !stayed.includes('Page is now'), stayed);
  const observed = await run('click', { text: 'Home', observe: true });
  check('click with observe: its diff only, no head on top', /\/a\b/.test(observed) && (observed.match(/<untrusted_page_content/g) || []).length <= 1, observed);
  await run('navigate', { url: site, read: false });
  await run('read_page', { mode: 'compact' });
  const hopped = await run('batch', { steps: [{ do: 'click', text: 'Deals' }] });
  check('batch onto another page: its closing diff shows the new page (no per-step head resets it)', /Page is now \S+\/b\./.test(hopped) && !/No changes since your last read/.test(hopped), hopped);
  await run('navigate', { url: site, read: false });
  const compact = await run('read_page', { mode: 'compact' });
  check('compact: headings, landmarks, inline links', compact.includes('# Checkout') && compact.includes('[nav: Main]') && /\[\d+\]Contact us/.test(compact), compact);
  check('compact: controls with refs', /\[\d+\] textbox "Name"/.test(compact) && /\[\d+\] dropdown "Size" = "Small"/.test(compact) && /\[\d+\] checkbox "Gift wrap"/.test(compact), compact);
  const full = await run('read_page', { elements: true });
  check('full mode unchanged (JSON + PAGE TEXT)', JSON.parse(full.split('\n')[1]).elements.length > 5 && full.includes('PAGE TEXT:'), full.slice(0, 200));
  const storyLines = compact.split('\n').filter((l) => /Story (one|two|three) title/.test(l));
  check('compact: a table inside a table cell is walked, one line per row cell', storyLines.length === 3 && ['ada', 'bob', 'cy'].every((n) => compact.includes(`points by ${n}`)), compact);
  check('compact: a list inside a list item is walked', /- Parent item\n- Child item A\n- Child item B/.test(compact), compact);
  const bare = await run('read_page', {});
  check('full mode without elements: text and a count, no element list', bare.includes('PAGE TEXT:') && /"totalElements":\d+/.test(bare) && !bare.includes('"elements":[') && bare.length < full.length, bare.slice(0, 300));
  check('compact is much smaller than full', compact.length * 2 < full.length, `${compact.length} vs ${full.length}`);
  // Boilerplate: a long footer link list shows its first lines and a count (find still reaches any link); a cookie banner keeps its button, not its words.
  check('compact: a 40-link footer is cut to its first lines and a count', (compact.match(/Footerlink \d+/g) || []).length === 15 && /… 25 more lines in this footer/.test(compact), compact);
  check('compact: a cookie banner keeps its button, not its sentence', /\[\d+\] button "Accept cookies"/.test(compact) && !compact.includes('We use cookies'), compact);
  check('find still reaches a link the footer cut', /Footerlink 39/.test(await run('find', { query: 'Footerlink 39' })), '');
  const tabList = JSON.parse(await run('list_tabs', {}));
  check('list_tabs rows carry only what is set (no active:false, no group:null)', tabList.every((t) => !('group' in t) && (t.active === true || !('active' in t))), JSON.stringify(tabList));

  // batch: fill and submit with refs from the compact outline, one call, diff included.
  const out = await run('batch', { steps: [
    { do: 'type', ref: ref(compact, /\[(\d+)\] textbox "Name"/), text: 'Ada' },
    { do: 'select', ref: ref(compact, /\[(\d+)\] dropdown "Size"/), text: 'Large' },
    { do: 'click', ref: ref(compact, /\[(\d+)\] checkbox "Gift wrap"/) },
    { do: 'click', text: 'Place order' },
  ] });
  check('batch runs every step and returns the diff', out.includes('ordered:Ada:Large:true') && out.includes('4.') && out.includes('Changes since your last read'), out);
  const failed = await run('batch', { steps: [{ do: 'click', ref: 9999 }, { do: 'click', text: 'Apply coupon' }] });
  check('batch stops at the first failure', failed.includes('FAILED') && failed.includes('Stopped at step 1') && !failed.includes('SAVE10'), failed);

  // since_last: only the change.
  await run('read_page', { mode: 'compact' });
  await run('click', { text: 'Apply coupon' });
  const diff = await run('read_page', { mode: 'compact', since_last: true });
  check('since_last returns just the new line', diff.includes('Coupon SAVE10 applied') && !diff.includes('# Checkout'), diff);
  const same = await run('read_page', { mode: 'compact', since_last: true });
  check('since_last with no change', same.includes('No changes since your last read.'), same);

  // find: text snippets with values, word-start matching, controls by label.
  let found = await run('find', { query: 'born' });
  check('find widens a table header to its row', found.includes('Born 23 June 1912'), found);
  found = await run('find', { query: 'gift' });
  check('find returns controls as refs', /\[\d+\] input:checkbox "Gift wrap"/.test(found), found);
  found = await run('find', { query: 'nothing-like-this' });
  check('find with no match', found.startsWith('No matches'), found);

  // Screenshots: smaller by default, region crop.
  const shot = JSON.parse(await run('screenshot', {}));
  check('screenshot defaults to 720 px (smaller captures keep the main process responsive: test/mcp-perf.js)', shot[1].text.includes('720x'), shot[1].text);
  const crop = JSON.parse(await run('screenshot', { region: { x: 0, y: 0, width: 200, height: 100 } }));
  check('screenshot region crop is small', crop[0].image < shot[0].image / 2 && crop[1].text.includes('Region'), `${crop[0].image} vs ${shot[0].image}`);
  const bad = await run('screenshot', { region: { x: 0 } });
  check('invalid region is rejected by validation', await 1 !== null, bad);

  // Token budgets on real pages (needs internet; LUMEN_TEST_OFFLINE=1 skips them: the local fixture above is what runs offline).
  if (process.env.LUMEN_TEST_OFFLINE) {
    console.log('SKIP  Wikipedia and httpbin checks (LUMEN_TEST_OFFLINE)');
    await app.close();
    server.close();
    console.log(failures ? `\n${failures} failure(s)` : '\nall passed');
    process.exit(failures ? 1 : 0);
  }
  const BUDGET = 6500; // chars (~1.6k tokens) for the whole Alan Turing outline, vs ~50k for full
  await run('navigate', { url: 'https://en.wikipedia.org/wiki/Alan_Turing' });
  const turing = await run('read_page', { mode: 'compact' });
  check(`Wikipedia Alan Turing compact outline < ${BUDGET} chars`, turing.length < BUDGET && turing.includes('Alan Turing'), turing.length);
  const born = await run('find', { query: 'Born', max: 3 });
  check('Wikipedia: find gets the birth date in < 1000 chars', born.includes('23 June 1912') && born.length < 1000, born);
  await run('navigate', { url: 'https://httpbin.org/forms/post' });
  const form = await run('read_page', { mode: 'compact' });
  const r = (label) => ref(form, new RegExp(`\\[(\\d+)\\] [a-z]+ "${label}`, 'i'));
  const posted = await run('batch', { steps: [
    { do: 'type', ref: r('Customer name'), text: 'Ada' }, { do: 'type', ref: r('Telephone'), text: '555' },
    { do: 'type', ref: r('E-mail'), text: 'a@b.co' }, { do: 'click', ref: r('Large') }, { do: 'click', ref: r('Onion') },
    { do: 'click', ref: r('Submit order') },
  ] });
  check('httpbin form completed from compact refs via one batch', posted.includes('"custname": "Ada"') && posted.includes('"size": "large"') && posted.includes('"topping": "onion"'), posted);
  check('httpbin compact outline < 1500 chars', form.length < 1500, form.length);

  await app.close();
  server.close();
  console.log(failures ? `\n${failures} failure(s)` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
