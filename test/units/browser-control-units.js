// Plain Node: the [browser control] checks that need no page.
//  - agent.js MONEY_CLICK / moneyGate: a click on a control that buys, pays, places an order or donates asks the user every time, from the
//    sidebar's loop, its engines and outside agents (with their no-ask setting on too); a refusal stops the click with a plain error; a click
//    another tool makes (no ensureAllowed context) and a background task's (it asks itself) are not asked twice.
// The page side (what a click changed, what a hover showed, a virtualized list searched by halves) is covered by test/e2e/browser-control-bench.js.
// No Electron, no network, no model.
const { Agent, MONEY_CLICK } = require('../../src/ai/agent');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${detail}`}`); };

function wordUnits() {
  const asks = ['Place order', 'Buy now', 'Buy it now', 'Pay $12.00', 'Pay with PayPal', 'Complete purchase', 'Complete your order', 'Confirm payment', 'Confirm order', 'Order now', 'Donate', 'Purchase', 'place my order'];
  const quiet = ['Add to cart', 'Proceed to checkout', 'Payment methods', 'Save', 'Subscribe to newsletter', 'Choose Pro', 'Order history', 'Apply coupon', 'Paypal settings', 'Buyer protection'];
  for (const a of asks) check(`money words: "${a}" asks`, MONEY_CLICK.test(a));
  for (const q of quiet) check(`money words: "${q}" does not`, !MONEY_CLICK.test(q));
}

async function gateUnits() {
  const tab = { webContents: { getURL: () => 'https://shop.test/cart', isDestroyed: () => false } };
  const browser = { activeTab: () => tab, tabById: () => tab, listTabs: () => [], aiOff: () => false };
  const make = () => {
    const agent = new Agent(browser, () => null);
    agent.taskTab = () => tab;
    agent.asked = [];
    agent.answer = false;
    agent.askApproval = (host, emit, signal, opts) => { agent.asked.push({ host, ...opts }); return Promise.resolve(agent.answer); };
    return agent;
  };
  const allow = (agent, input, extra = {}) => agent.ensureAllowed('click', () => {}, new AbortController().signal, { hosts: new Set(['shop.test']), who: 'Claude', input, ...extra });

  let agent = make();
  let input = { text: 'Place order' };
  await allow(agent, input);
  check('gate: ensureAllowed itself asks nothing on an approved site (the click asks once it knows its target)', agent.asked.length === 0, JSON.stringify(agent.asked));
  let err = null;
  try { await agent.moneyGate(tab.webContents, input, 'Place order'); } catch (e) { err = e; }
  check('gate: the click on "Place order" asks, naming the control and the site, with no "Always"', agent.asked.length === 1 && /wants to click “Place order” on shop\.test/.test(agent.asked[0].title) && agent.asked[0].noAlways === true && agent.asked[0].host === 'shop.test', JSON.stringify(agent.asked));
  check('gate: declined, the click stops with a plain error that says not to try again', err && /did not allow Claude to click “Place order”/.test(err.message) && /Do not try again/.test(err.message), err?.message);

  agent = make(); agent.answer = true;
  input = { element_id: 7 };
  await allow(agent, input);
  err = null;
  try { await agent.moneyGate(tab.webContents, input, 'Pay $12.00'); } catch (e) { err = e; }
  check('gate: by element id too (the label the page gives it); allowed, the click goes on', agent.asked.length === 1 && !err, JSON.stringify(agent.asked) + (err?.message || ''));
  await agent.moneyGate(tab.webContents, input, 'Pay $12.00');
  check('gate: every time (the same click asked again)', agent.asked.length === 2, String(agent.asked.length));

  agent = make();
  input = { text: 'Place order' };
  await allow(agent, input, { external: true, noAsk: true, who: 'Cursor' });
  err = null;
  try { await agent.moneyGate(tab.webContents, input, 'Place order'); } catch (e) { err = e; }
  check("gate: an outside agent with the no-ask setting on is still asked", agent.asked.length === 1 && /Cursor wants to click/.test(agent.asked[0].title) && err, JSON.stringify(agent.asked));

  agent = make();
  input = { text: 'Add to cart' };
  await allow(agent, input);
  await agent.moneyGate(tab.webContents, input, 'Add to cart');
  check('gate: a click that buys nothing asks nothing', agent.asked.length === 0, JSON.stringify(agent.asked));

  agent = make();
  await agent.moneyGate(tab.webContents, { text: 'Place order' }, 'Place order');
  check('gate: a click another tool makes (no ensureAllowed for it) is not asked', agent.asked.length === 0, JSON.stringify(agent.asked));

  agent = make(); agent.riskyStepsAsk = true;
  input = { text: 'Place order' };
  await allow(agent, input);
  await agent.moneyGate(tab.webContents, input, 'Place order');
  check('gate: a background task (which asks for these itself) gets no second card', agent.asked.length === 0, JSON.stringify(agent.asked));
}

(async () => {
  wordUnits();
  await gateUnits();
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
