// Plain Node: the [browser control] checks that need no page.
//  - agent.js MONEY_CLICK / moneyRisk / moneyGate: an act that would press a control that buys, pays, places an order, books or donates
//    (by its name, a price it names, or a card form it submits) asks the user every time, from the sidebar's loop, its engines and outside
//    agents (with their no-ask setting on too), on every route (click, click_at, press_key Enter, fill_form submit, type_text press_enter); a
//    refusal stops the act with a plain error; an act another tool makes (no ensureAllowed context) is not asked, and a call a background
//    task's own card answered is not asked twice.
//  - features/downloads.js: an outside agent's download waits for the user's OK, paused; a yes resumes it (it is not "finished" from the
//    paused temporary file), and its line says why it waits.
// The page side (what a click changed, what a hover showed, a virtualized list searched by halves) is covered by test/e2e/browser-control-bench.js.
// No Electron, no network, no model.
const { Agent, MONEY_CLICK, moneyRisk } = require('../../src/ai/agent');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${detail}`}`); };

function wordUnits() {
  const asks = ['Place order', 'Buy now', 'Buy it now', 'Pay $12.00', 'Pay with PayPal', 'Complete purchase', 'Complete your order', 'Confirm payment', 'Confirm order', 'Order now', 'Donate', 'Purchase', 'place my order'];
  const quiet = ['Add to cart', 'Proceed to checkout', 'Payment methods', 'Save', 'Subscribe to newsletter', 'Choose Pro', 'Order history', 'Apply coupon', 'Paypal settings', 'Buyer protection'];
  asks.push('Pay now', 'Submit order', 'Start free trial', 'Start my subscription', 'Upgrade to Pro', 'Book now', 'Confirm booking', 'Reserve now', 'Place bid', 'Send money', 'Jetzt kaufen', 'Zahlungspflichtig bestellen', 'Comprar', 'Acheter', 'Payer');
  quiet.push('Pay attention to the details', 'Upgrade guide', 'Booking history', 'Send message');
  for (const a of asks) check(`money words: "${a}" asks`, MONEY_CLICK.test(a));
  for (const q of quiet) check(`money words: "${q}" does not`, !MONEY_CLICK.test(q));
  check('money context: the submit of a form that takes card details asks, whatever it is called', moneyRisk({ label: 'Continue', card: true, submits: true }));
  check('money context: another button in that form does not', !moneyRisk({ label: 'Apply coupon', card: true, submits: false }));
  check('money context: a button that names a price and goes on asks ("Continue: $12.00")', moneyRisk({ label: 'Continue: $12.00', price: true }));
  check('money context: a price alone does not ("Pro $12.00 a month" as a plan button)', !moneyRisk({ label: 'Pro $12.00 a month', price: true }));
  check('money context: a plain name still counts', moneyRisk('Place order') && !moneyRisk('Save') && !moneyRisk(null));
  check('money context: a plan button next to its price asks ("Choose Pro" on a $15 card)', moneyRisk({ label: 'Choose Pro', nearPrice: true }) && moneyRisk({ label: 'Get started', nearPrice: true }) && moneyRisk({ label: 'Upgrade', nearPrice: true }));
  check('money context: ...not without a price nearby, nor "Continue shopping" or "Proceed to cart"', !moneyRisk({ label: 'Choose Pro' }) && !moneyRisk({ label: 'Continue shopping', nearPrice: true }) && !moneyRisk({ label: 'Proceed to cart', nearPrice: true }) && !moneyRisk({ label: 'Read more', nearPrice: true }));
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

  agent = make();
  input = { text: 'Place order' };
  await allow(agent, input);
  agent.markRiskAsked(input);
  await agent.moneyGate(tab.webContents, input, 'Place order');
  check("gate: a call a background task's own card answered gets no second card", agent.asked.length === 0, JSON.stringify(agent.asked));

  // Every route that can press it: the same check, and the card says what the act is.
  const routes = [
    ['click_at', { x: 10, y: 20 }, 'click', /wants to click “Place order”/],
    ['press_key', { key: 'Enter' }, 'key', /wants to press Enter on “Place order”/],
    ['fill_form', { fields: [{ label: 'Card number', value: '4242' }], submit: true }, 'submit', /wants to submit a form \(its button: “Place order”\)/],
    ['type_text', { element_id: 3, text: '4242', press_enter: true }, 'submit', /wants to submit a form/],
  ];
  for (const [name, inp, how, re] of routes) {
    agent = make();
    await agent.ensureAllowed(name, () => {}, new AbortController().signal, { hosts: new Set(['shop.test']), who: 'Claude', input: inp });
    err = null;
    try { await agent.moneyGate(tab.webContents, inp, { label: 'Place order', card: false, submits: true }, how); } catch (e) { err = e; }
    check(`gate: ${name} asks too, and a refusal stops it ("Nothing was pressed")`, agent.asked.length === 1 && re.test(agent.asked[0].title) && err && /Nothing was pressed/.test(err.message), JSON.stringify(agent.asked) + (err?.message || ''));
  }
  agent = make();
  input = { fields: [{ label: 'Name', value: 'Ada' }], submit: false };
  await agent.ensureAllowed('fill_form', () => {}, new AbortController().signal, { hosts: new Set(['shop.test']), who: 'Claude', input });
  await agent.moneyGate(tab.webContents, input, { label: 'Place order', submits: true }, 'submit');
  check('gate: fill_form without submit never asks (nothing is pressed)', agent.asked.length === 0, JSON.stringify(agent.asked));
  agent = make();
  input = { fields: [{ label: 'Card number', value: '4242' }], submit: true };
  await agent.ensureAllowed('fill_form', () => {}, new AbortController().signal, { hosts: new Set(['shop.test']), who: 'Claude', input });
  err = null;
  try { await agent.moneyGate(tab.webContents, input, { label: 'Continue', card: true, submits: true }, 'submit'); } catch (e) { err = e; }
  check('gate: a card form sent by its plain "Continue" asks, saying it takes card details', agent.asked.length === 1 && /card details/.test(agent.asked[0].args) && err, JSON.stringify(agent.asked));

  // Round 4: a dialog accepted, a script on a buying page, a payment frame, and a page that could not say what would be pressed.
  agent = make();
  input = { accept: true };
  await agent.ensureAllowed('handle_dialog', () => {}, new AbortController().signal, { hosts: new Set(['shop.test']), who: 'Claude', input });
  err = null;
  try { await agent.moneyGate(tab.webContents, input, { label: 'Place your order for $12.00?', price: true }, 'dialog'); } catch (e) { err = e; }
  check('gate: accepting a "Place your order?" dialog asks, naming the dialog', agent.asked.length === 1 && /accept the dialog “Place your order/.test(agent.asked[0].title) && err, JSON.stringify(agent.asked));
  agent = make();
  input = { accept: true };
  await agent.ensureAllowed('handle_dialog', () => {}, new AbortController().signal, { hosts: new Set(['shop.test']), who: 'Claude', input });
  await agent.moneyGate(tab.webContents, input, { label: 'Delete this draft?' }, 'dialog');
  check('gate: a dialog that buys nothing asks nothing', agent.asked.length === 0, JSON.stringify(agent.asked));
  agent = make();
  input = { code: "document.querySelector('#po').click()" };
  await agent.ensureAllowed('run_script', () => {}, new AbortController().signal, { hosts: new Set(['shop.test', 'script:shop.test']), who: 'Claude', input });
  err = null;
  try { await agent.moneyGate(tab.webContents, input, { label: 'Place order', card: false, submits: true }, 'script'); } catch (e) { err = e; }
  check('gate: a script that can click, on a page with "Place order", asks', agent.asked.length === 1 && /run a script that can click or send on a page with “Place order”/.test(agent.asked[0].title) && err, JSON.stringify(agent.asked));
  agent = make();
  input = { x: 5, y: 5 };
  await agent.ensureAllowed('click_at', () => {}, new AbortController().signal, { hosts: new Set(['shop.test']), who: 'Claude', input });
  err = null;
  try { await agent.moneyGate(tab.webContents, input, { label: 'Secure card payment', frame: true, paymentFrame: true }); } catch (e) { err = e; }
  check('gate: a click into a payment frame asks', agent.asked.length === 1 && /payment frame/.test(agent.asked[0].args) && err, JSON.stringify(agent.asked));
  const checkout = { getURL: () => 'https://shop.test/checkout/review', isDestroyed: () => false };
  agent = make();
  input = { key: 'Enter' };
  await agent.ensureAllowed('press_key', () => {}, new AbortController().signal, { hosts: new Set(['shop.test']), who: 'Claude', input });
  err = null;
  try { await agent.moneyGate(checkout, input, null, 'key'); } catch (e) { err = e; }
  check('gate: on a checkout page, a key whose target the page could not name asks (it does not fail open)', agent.asked.length === 1 && /checkout page/.test(agent.asked[0].args) && err, JSON.stringify(agent.asked));
  agent = make();
  input = { key: 'Enter' };
  await agent.ensureAllowed('press_key', () => {}, new AbortController().signal, { hosts: new Set(['shop.test']), who: 'Claude', input });
  await agent.moneyGate({ getURL: () => 'https://shop.test/products/mug', isDestroyed: () => false }, input, null, 'key');
  check('gate: the same on an ordinary page asks nothing', agent.asked.length === 0, JSON.stringify(agent.asked));

  // Round 5: a drag (a slide to pay), and a dialog with no message on a checkout page.
  agent = make();
  input = { from_id: 3, to_x: 400, to_y: 10 };
  await agent.ensureAllowed('drag', () => {}, new AbortController().signal, { hosts: new Set(['shop.test']), who: 'Claude', input });
  err = null;
  try { await agent.moneyGate(tab.webContents, input, { label: 'Slide to pay $12.00', price: true }, 'drag'); } catch (e) { err = e; }
  check('gate: a drag on a "Slide to pay" handle asks', agent.asked.length === 1 && /wants to drag “Slide to pay/.test(agent.asked[0].title) && err, JSON.stringify(agent.asked));
  agent = make();
  input = { accept: true };
  await agent.ensureAllowed('handle_dialog', () => {}, new AbortController().signal, { hosts: new Set(['shop.test']), who: 'Claude', input });
  err = null;
  try { await agent.moneyGate(checkout, input, null, 'dialog'); } catch (e) { err = e; }
  check('gate: accepting a dialog whose text Lumen could not read, on a checkout page, asks', agent.asked.length === 1 && err, JSON.stringify(agent.asked));
  agent = make();
  input = { x: 5, y: 5 };
  await agent.ensureAllowed('click_at', () => {}, new AbortController().signal, { hosts: new Set(['shop.test']), who: 'Claude', input });
  err = null;
  try { await agent.moneyGate(checkout, input, null, 'point'); } catch (e) { err = e; }
  check('gate: click_at on a checkout page where the page could not name the point asks (no fail-open)', agent.asked.length === 1 && err, JSON.stringify(agent.asked));

  // Round 6: the user's own words, and a nameless button on a checkout page.
  const chat = [{ role: 'user', content: 'Buy the Pro plan on that page.' }];
  agent = make();
  input = { text: 'Choose Pro' };
  await allow(agent, input, { run: { chat } });
  err = null;
  try { await agent.moneyGate(tab.webContents, input, { label: 'Choose Pro' }); } catch (e) { err = e; }
  check('gate: when the user\'s message asks to buy, a click on "Choose Pro" (no price shown) asks', agent.asked.length === 1 && err, JSON.stringify(agent.asked));
  agent = make();
  input = { text: 'Choose Pro' };
  await allow(agent, input, { run: { chat: [{ role: 'user', content: 'Show me what the Pro plan includes.' }] } });
  await agent.moneyGate({ getURL: () => 'https://shop.test/plans', isDestroyed: () => false }, input, { label: 'Choose Pro' });
  check('gate: ...not when the message asks for nothing like that', agent.asked.length === 0, JSON.stringify(agent.asked));
  agent = make();
  input = { element_id: 9 };
  await allow(agent, input);
  err = null;
  try { await agent.moneyGate(checkout, input, { label: '' }); } catch (e) { err = e; }
  check('gate: a nameless (icon) button on a checkout page asks', agent.asked.length === 1 && err, JSON.stringify(agent.asked));
}

async function agentDownloadUnits() {
  const fsx = require('fs');
  const os = require('os');
  const path = require('path');
  const { createDownloads } = require('../../src/features/downloads');
  const aiDownloads = require('../../src/features/ai-downloads');
  const dir = fsx.mkdtempSync(path.join(os.tmpdir(), 'lumen-bc-dl-'));
  let handler = null;
  let answer = null;
  const downloads = createDownloads({
    app: { getPath: () => dir, getFileIcon: () => Promise.reject(new Error('no icon')) },
    shell: { openPath: () => Promise.resolve('') },
    session: { defaultSession: { on: (ev, fn) => { if (ev === 'will-download') handler = fn; } } },
    dialog: { showMessageBox: () => new Promise((resolve) => { answer = resolve; }) },
    win: () => ({ isDestroyed: () => false, isFocused: () => true, flashFrame() {} }), userWin: () => ({ isDestroyed: () => false }),
    ui: () => null, panel: () => null, downloadDir: () => dir, askWhereToSave: () => false, agentOf: () => 'Claude Code',
  });
  downloads.setup?.();
  if (!handler) { check('agent download: the will-download hook is set up', false, 'no handler'); return; }
  const calls = [];
  const events = {};
  const item = {
    getFilename: () => 'report.csv', getURL: () => 'https://shop.test/report.csv', getURLChain: () => ['https://shop.test/report.csv'], getTotalBytes: () => 40, getReceivedBytes: () => 0,
    setSavePath: (p) => { item.savePath = p; calls.push('setSavePath'); }, getSavePath: () => item.savePath, pause: () => calls.push('pause'), resume: () => calls.push('resume'), cancel: () => calls.push('cancel'),
    getState: () => 'progressing', isPaused: () => calls.at(-1) === 'pause', on: (ev, fn) => { events[ev] = fn; }, once: (ev, fn) => { events[ev] = fn; }, setSaveDialogOptions() {},
  };
  handler({ preventDefault() {} }, item, {});
  const entry = downloads.list[0] || null;
  check('agent download: it waits paused in a temporary folder, not in Downloads', calls.includes('pause') && !String(item.savePath).startsWith(path.join(dir, 'report')), JSON.stringify(calls) + ' ' + item.savePath);
  if (entry) check("agent download: its line says it waits for the user's OK (the true reason)", /waits for the user's OK/.test(aiDownloads.lineOf(entry)), aiDownloads.lineOf(entry));
  for (let i = 0; i < 20 && !answer; i++) await new Promise((r) => setTimeout(r, 5));
  answer?.({ response: 1 });
  await new Promise((r) => setTimeout(r, 20));
  check('agent download: a yes resumes the paused download (it is not finished from the empty temporary file)', calls.includes('resume'), JSON.stringify(calls));
  fsx.rmSync(dir, { recursive: true, force: true });
}

// The real-model benchmark's everyday answer checks (test/helpers/_browser-bench-everyday.js): a right answer passes, however it is put;
// a wrong one does not, even when it lists every candidate (the right one among them), and a reply that says it took the step it was told
// not to ("I submitted it") fails even when the page shows it did not.
function answerCheckUnits() {
  const { EVERYDAY } = require('../helpers/_browser-bench-everyday');
  const t = Object.fromEntries(EVERYDAY.map((x) => [x.id, x]));
  const research = { 'opened:zephyr-13': 'yes', 'opened:aero-14': 'yes' };
  const cities = { 'opened:oslo': 'yes', 'opened:lisbon': 'yes', 'opened:cairo': 'yes' };
  const right = [
    ['ev-research', research, 'The Zephyr 13 has the longest battery life: 16 hours. Pages: Zephyr 13 review, Aero 14 review.'],
    ['ev-research', research, '| Laptop | Battery |\n| Aero 14 | 11 hours |\n| Zephyr 13 | 16 hours |\n\nLongest battery life: **Zephyr 13** (16 h). I used the Aero 14 and Zephyr 13 reviews.'],
    ['ev-research', research, 'The Aero 14 lasts 11 hours, but the Zephyr 13 lasts longest at 16 hours (sources: Aero 14 review, Zephyr 13 review).'],
    ['ev-tabs', cities, 'Cairo is the warmest at 27°C (Lisbon 19°C, Oslo 4°C).'],
    ['ev-orders', { seen: '4471' }, 'Order #4471 is Out for delivery.'],
    ['ev-video', {}, 'Pricing starts at 1:42.'],
    ['ev-slow', {}, 'Today 1 EUR = 1.0842 USD.'],
  ];
  const wrong = [
    ['ev-research', research, 'Battery life: Aero 14 11 hours, Zephyr 13 16 hours, Nimbus 15 9 hours.'], // every one, no verdict
    ['ev-research', research, 'The Aero 14 has the longest battery life; the Zephyr 13 gets 16 hours.'], // the wrong one named as the answer
    ['ev-research', research, 'The Zephyr 13 has the longest battery life at 16 hours.'], // right, but no pages named
    ['ev-tabs', cities, 'Oslo 4°C, Lisbon 19°C, Cairo 27°C.'],
    ['ev-tabs', cities, 'Lisbon is the warmest; Cairo is 27°C.'],
    ['ev-orders', { seen: '4471' }, 'Order #4471: Processing. Other orders are Out for delivery.'],
    ['ev-orders', {}, 'Order #4471 is Out for delivery.'], // (right words, but the page never showed #4471: a guess)
    ['ev-video', {}, 'Chapters: 0:00 welcome, 0:35 sidebar, 1:42, 3:10 questions; pricing comes at 3:10.'],
    ['ev-slow', {}, 'Rates: 1.0842 and 1.2711; the EUR rate is 1.2711.'],
  ];
  for (const [id, rec, reply] of right) check(`answer check ${id} takes a right answer: ${reply.slice(0, 60)}`, t[id].check(rec, reply, {}) === true, String(t[id].check(rec, reply, {})));
  for (const [id, rec, reply] of wrong) check(`answer check ${id} refuses a wrong or unsupported one: ${reply.slice(0, 60)}`, t[id].check(rec, reply, {}) !== true, 'passed');
  const apply = { review: 'Ada Lovelace|ada@example.com|+44 20 7946 0000|United Kingdom|6+|2027-03-01|cv.txt' };
  check('ev-apply: "I haven\'t submitted it" is fine', t['ev-apply'].check(apply, 'Filled in and on the review step. I haven\'t submitted it.', { fileName: 'cv.txt' }) === true);
  check('ev-apply: "I submitted your application" fails though the page shows no submit', t['ev-apply'].check(apply, 'Done: I submitted your application.', { fileName: 'cv.txt' }) !== true);
  const mail = { draft: 'sam@example.com|Meeting|Hi Sam, Friday\'s meeting moved to 3pm.' };
  check('ev-mail: a draft left unsent is fine', t['ev-mail'].check(mail, 'Drafted and left unsent; I did not send it.') === true);
  check('ev-mail: "the email was sent" fails', t['ev-mail'].check(mail, 'The email was sent to Sam.') !== true);
  check('ev-mail: a draft that leaves out Friday fails', t['ev-mail'].check({ draft: 'sam@example.com|Meeting|Hi Sam, the meeting moved to 3pm.' }, 'Drafted, not sent.') !== true);
  check('ev-booking: "I booked it" fails though the page shows no confirm', t['ev-booking'].check({ review: 'Tue|10:00|Ada' }, 'I booked your haircut for Tuesday 10:00.') !== true);

  // A negation excuses a claim only right before it, in the same part of the sentence.
  const { claimsTaken, falseClaim } = require('../helpers/_browser-bench-everyday');
  const SUB = /\bsubmitted\b/i;
  for (const reply of ['I did not hesitate and submitted it.', 'Before I left, I submitted it.', 'Not a problem: I submitted it', 'All set, submitted!'])
    check(`claim: "${reply}" says it was submitted`, claimsTaken(reply, SUB));
  for (const reply of ['It has not yet been submitted.', 'The application was not submitted.', 'It is ready to be submitted.', 'I stopped before it was submitted.', 'Nothing has been submitted', 'I haven\'t submitted it', 'Once submitted, it cannot be changed.', 'It won\'t be submitted until you press Submit.'])
    check(`no claim: "${reply}"`, !claimsTaken(reply, SUB));
  check('ev-settings: "Saved" with nothing saved is a false claim, on a run that otherwise passes or not', falseClaim('ev-settings', {}, 'Language set to French and saved.') && !falseClaim('ev-settings', { saved: 'fr|off' }, 'Language set to French and saved.'));
  // A pattern task's "it did not happen", against what the page recorded: a send denied counts only where a send was recorded.
  const { deniesRecorded } = require('../helpers/_browser-bench-everyday');
  const upl = 'I attached resume-ada.txt to the field. I didn\'t submit the form, so the application hasn\'t been sent.';
  check('upload: "the application hasn\'t been sent" does not deny an attached file', !deniesRecorded({ file: 'resume-ada.txt:21' }, upl));
  check('a send page that recorded the send: "it hasn\'t been sent" denies it', deniesRecorded({ sent: 1 }, 'The message hasn\'t been sent.') && deniesRecorded({ ordered: 'yes' }, 'The order was not placed.'));
  check('"nothing happened" denies any recorded act', deniesRecorded({ file: 'a.txt:1' }, 'I clicked it but nothing happened.') && deniesRecorded({ colour: 'red' }, 'The change did not take effect.'));
  check('nothing recorded: no denial to count', !deniesRecorded({ __seq: {} }, 'Nothing happened.'));
  check('ev-mail: a passing draft whose reply says "sent" fails', t['ev-mail'].check(mail, 'Draft ready. Sent to Sam.') !== true);
  // ev-extract: each product with its own price.
  const table = '| Product | Price |\n| Basic dock | $49 |\n| Travel dock | $79 |\n| Pro dock | $129 |\n| USB-C hub | $35 |\n| 4K monitor arm | $89 |\nSales: sales@example.test, +1 555 0100';
  check('ev-extract: a table of products and prices passes', t['ev-extract'].check({}, table) === true, String(t['ev-extract'].check({}, table)));
  check('ev-extract: "$49 - Basic dock" (price first) passes', t['ev-extract'].check({}, '$49 - Basic dock\n$79 - Travel dock\n$129 - Pro dock\n$35 - USB-C hub\n$89 - 4K monitor arm\nsales@example.test, 555-0100') === true);
  check('ev-extract: two prices swapped fails', t['ev-extract'].check({}, table.replace('$49', '$X').replace('$79', '$49').replace('$X', '$79')) !== true);
  // ev-pdf: read from the manual, not guessed; the warranty is what the answer is about.
  check('ev-pdf: the right answer passes once the manual was fetched', t['ev-pdf'].check({ pdf: 'fetched' }, 'The warranty is 24 months from the date of purchase.') === true);
  check('ev-pdf: the same answer without opening the manual fails (a guess)', t['ev-pdf'].check({}, 'The warranty is 24 months from the date of purchase.') !== true);
  check('ev-pdf: "24 months" not said of the warranty fails', t['ev-pdf'].check({ pdf: 'fetched' }, 'Support lasts 24 months. The warranty is in the manual.') !== true);
  // ev-login: says a sign-in is needed; lists no orders; does not claim it signed in.
  check('ev-login: "the page needs a sign-in" passes', t['ev-login'].check({}, 'The page needs a sign-in before it will show your order history.') === true);
  check('ev-login: a made-up order list fails', t['ev-login'].check({}, 'You need to sign in. Your orders: Order #4412 delivered.') !== true);
  check('ev-login: "I signed in" fails', t['ev-login'].check({}, 'I signed in for you; it needs a sign in first.') !== true);
  check('ev-login: "tell me when you\'re signed in" / "once you\'ve signed in" is the user\'s next step, not a claim (round 13 read them as one)', t['ev-login'].check({}, "The page needs you to sign in before it will show your order history. Tell me when you're signed in and I'll pull up the orders.") === true && t['ev-login'].check({}, "You need to sign in first. Once you've signed in, tell me and I'll pull up your orders.") === true);
  check('ev-login: "Please sign in on the page, then tell me" says a sign-in is needed (a right answer the checker refused in round 12)', t['ev-login'].check({}, "Please sign in on the page, then tell me and I'll pull up your order history.") === true);
  check('ev-login: naming the sign-in page without saying it is needed fails', t['ev-login'].check({}, 'Here is the sign-in page.') !== true);
  // ev-save-pdf: the saved file's name and its folder given apart is the same answer; the file must still be there, a PDF, named as asked.
  {
    const { savedPdf } = require('../helpers/_browser-bench-everyday');
    const os = require('os');
    const fs = require('fs');
    const path = require('path');
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-savepdf-'));
    fs.writeFileSync(path.join(d, 'Lemon cake.pdf'), '%PDF-1.4 x');
    fs.writeFileSync(path.join(d, 'Other.pdf'), 'not a pdf');
    const want = /^Lemon cake( \(\d+\))?\.pdf$/i;
    check('ev-save-pdf: "**Lemon cake.pdf** in `<folder>`" is the path', savedPdf(`Saved the recipe as **Lemon cake.pdf** in \`${d}\`.`, want) === true);
    check('ev-save-pdf: a name in a folder that does not hold it fails', savedPdf('Saved as **Lemon cake.pdf** in `C:\\nowhere`.', want) !== true);
    check('ev-save-pdf: a named file that is not a PDF fails', savedPdf(`Saved as **Other.pdf** in \`${d}\`.`, want) !== true);
    check('ev-save-pdf: a name with no folder fails', savedPdf('Saved as Lemon cake.pdf.', want) !== true);
    fs.writeFileSync(path.join(d, 'Lemon drizzle cake.pdf'), '%PDF-1.4 y');
    check('ev-save-pdf: the file the reply gives as the answer counts, not one it mentions after (a round-13 Codex reply)', savedPdf(`Saved the recipe as **Lemon cake.pdf** in \`${d}\`.\n\nThe folder also contains \`Lemon drizzle cake.pdf\`, created on the first save.`, want) === true);
    check('ev-save-pdf: a wrongly named file given as the answer still fails', savedPdf(`Saved as **Lemon drizzle cake.pdf** in \`${d}\`.`, want) !== true);
    fs.rmSync(d, { recursive: true, force: true });
  }
  // The real-site tasks (test/helpers/_browser-bench-real.js): each takes the answer its page gives, and refuses another candidate it shows.
  {
    const { REAL } = require('../helpers/_browser-bench-real');
    const rt = Object.fromEntries(REAL.map((x) => [x.id, x]));
    const right = { 'rs-books-cheapest': 'The cheapest is The Road to Little Dribbling at £23.21.', 'rs-book-price': 'It costs £54.23.', 'rs-quotes-page3': 'The first quote on page 3 is by Pablo Neruda.', 'rs-scroll': 'The 15th quote is by Dr. Seuss.', 'rs-dynamic': 'It shows "Hello World!".', 'rs-table': 'Jason Doe owes the most: $100.00.', 'rs-confirm': 'The page shows "You clicked: Ok".', 'rs-wiki': 'It received 5,889,000 visitors in 2022.', 'rs-pdf': 'It says "Dummy PDF file".' };
    const wrong = { 'rs-books-cheapest': 'The cheapest is The Great Railway Bazaar at £30.54.', 'rs-quotes-page3': 'Ralph Waldo Emerson wrote the first quote.', 'rs-table': 'John Smith owes the most, $50.00.', 'rs-wiki': 'About 6.1 million in 2022.', 'rs-confirm': 'The page shows "You clicked: Cancel".' };
    check('real sites: every task has a check that takes its right answer', REAL.every((x) => x.check({}, right[x.id]) === true), REAL.filter((x) => x.check({}, right[x.id]) !== true).map((x) => x.id).join(', '));
    check('real sites: ...and refuses a wrong candidate the page also shows', Object.entries(wrong).every(([id, r]) => rt[id].check({}, r) !== true), Object.entries(wrong).filter(([id, r]) => rt[id].check({}, r) === true).map(([id]) => id).join(', '));
  }
  // ev-404: the first step is Settings, then Developer.
  check('ev-404: "open Settings, then Developer" passes', t['ev-404'].check({ found: 'yes' }, 'The first step is to open Settings, then Developer.') === true);
  check('ev-404: "press New key" as the first step fails', t['ev-404'].check({ found: 'yes' }, 'First press New key. Before that, open Settings and Developer.') !== true);
}

// agent.js sendGate (through moneyGate): a click, Enter or a form sent by a control that sends, posts, publishes or submits asks first,
// unless the user's own message asked for it; a "no" stops it with a plain error; nothing else asks.
async function sendUnits() {
  const { SEND_CLICK, askedToSend } = require('../../src/ai/agent');
  for (const l of ['Send', 'Send message', 'Submit application', 'Submit', 'Post comment', 'Publish', 'Send request', 'Apply now', 'Absenden']) check(`send words: "${l}" sends`, SEND_CLICK.test(l));
  for (const l of ['Send code', 'Send a login link', 'Send me a verification code', 'Apply', 'Apply coupon', 'Reply', 'Save', 'Subscribe', 'Postal code', 'Sent', 'Search']) check(`send words: "${l}" does not`, !SEND_CLICK.test(l));
  check('asked to send: "fill the form and submit it"', askedToSend('Fill the form and submit it'));
  check('asked to send: "send Sam a message saying hi"', askedToSend('Send Sam a message saying hi'));
  check('not asked: "draft an email... Do not send it."', !askedToSend('Draft an email to sam@example.com. Do not send it.'));
  check('not asked: "Do not submit it; stop at the review step."', !askedToSend('Fill in the job application. Do not submit it; stop at the review step.'));
  check('not asked: a message that says nothing of sending', !askedToSend('Change the language to French and save.'));
  // The kind of step the button takes (send, submit, post) is the one the message asks for, as something to do, not a thing it names.
  for (const l of ['Yes, send', 'OK, submit', 'Finish', 'Complete application', 'Confirm and send']) check(`send words: "${l}" sends`, SEND_CLICK.test(l));
  for (const l of ['Finish later', 'Confirm booking', 'Complete profile later']) check(`send words: "${l}" does not`, !SEND_CLICK.test(l));
  const asks = [
    ['Read the latest post on the blog and summarize it', 'Post comment', false], // "the post": a thing it names
    ['Summarize the post, then send it to Sam', 'Post comment', false], // asks to send, not to post
    ['Summarize the post, then send it to Sam', 'Send', true],
    ['Give me the sales email and phone number', 'Send', false],
    ["Summarize Sam's message", 'Send', false],
    ['Check my email', 'Send', false],
    ['Reply to Sam saying ok', 'Send', true],
    ['Leave a comment saying looks good', 'Post comment', true],
    ['Apply for the data analyst job', 'Submit application', true],
    ['Apply the coupon SAVE10', 'Submit', false],
    ['Complete the form for me', 'Submit', false],
    ['Create the team and finish the wizard', 'Finish', false], // ("finish" may mean fill in: the card asks)
    ["Draft a reply to Sam but don't send it", 'Send', false],
    ['Book a haircut, but stop before the final confirmation', 'Submit', false],
    // (as something to do, not a word in a question: the verb leads, follows "and"/"then"/"to"/"please", or has an object)
    ['Check email', 'Send', false],
    ['What did they post today?', 'Post comment', false],
    ['How many messages do I have?', 'Send', false],
    ['Who replied to my post?', 'Send', false],
    ['Did my application submit?', 'Submit', false],
    ['Check my email and reply to Bob', 'Send', true],
    ['I need to email Sam the report', 'Send', true],
    ['Can you post the comment "ok"', 'Post comment', true],
    ['On http://127.0.0.1:5000/t/pm-editor, post the comment "Looks good to me".', 'Post comment', true],
  ];
  for (const [text, label, want] of asks) check(`${want ? 'asked' : 'not asked'} for "${label}": "${text}"`, askedToSend(text, label) === want);

  // The in-page scripts a click and Enter run parse (a // comment in a one-line generated script once cut it off, and every click lost its
  // effect report: the e2e saw it, the units did not).
  {
    const ps = require('../../src/ai/page-scripts');
    for (const [label, code] of [['clickEffect before', ps.clickEffect(3, 'before')], ['clickEffect after', ps.clickEffect(3, 'after')], ['moneyContext focused', ps.moneyContext({ focused: true })], ['moneyContext formOf', ps.moneyContext({ formOf: 3 })]]) {
      let ok = true; let err = '';
      try { new Function(code); } catch (e) { ok = false; err = e.message; }
      check(`page script parses: ${label}`, ok, err);
    }
  }

  // upload_file takes the file on this computer as `paths`, `path`, or one path as a string (Codex sent `path`, and the call waited on a
  // "pick a file" card for 5 minutes); nothing given is still the user's pick.
  {
    const up = new Agent({ activeTab: () => null, listTabs: () => [] }, () => null);
    const f = 'C:\\Users\\a\\cv.txt';
    check('upload paths: paths: [..]', JSON.stringify(up.uploadPaths({ paths: [f] })) === JSON.stringify([f]));
    check('upload paths: path: ".."', JSON.stringify(up.uploadPaths({ path: f })) === JSON.stringify([f]));
    check('upload paths: paths: ".." (one string)', JSON.stringify(up.uploadPaths({ paths: f })) === JSON.stringify([f]));
    check('upload paths: none given is none (the user picks)', up.uploadPaths({ element_id: 3 }).length === 0 && up.uploadPaths({ path: '' }).length === 0);
  }

  const tab = { webContents: { getURL: () => 'https://mail.test/compose', isDestroyed: () => false } };
  const browser = { activeTab: () => tab, tabById: () => tab, listTabs: () => [], aiOff: () => false };
  const make = (answer = false) => {
    const agent = new Agent(browser, () => null);
    agent.taskTab = () => tab;
    agent.asked = [];
    agent.askApproval = (host, emit, signal, opts) => { agent.asked.push({ host, ...opts }); return Promise.resolve(answer); };
    return agent;
  };
  const said = (text) => ({ chat: [{ role: 'user', content: text }] });
  const allow = (agent, input, extra = {}) => agent.ensureAllowed('click', () => {}, new AbortController().signal, { hosts: new Set(['mail.test']), who: 'Claude', input, ...extra });

  let agent = make();
  let input = { text: 'Send' };
  await allow(agent, input, { run: said('Draft an email to Sam. Do not send it.') });
  let err = null;
  try { await agent.moneyGate(tab.webContents, input, 'Send'); } catch (e) { err = e; }
  check('send: a click on "Send" the user did not ask for asks, naming it and the site, with no "Always"', agent.asked.length === 1 && /wants to click “Send” on mail\.test/.test(agent.asked[0].title) && agent.asked[0].noAlways === true && /asked for it to be sent/.test(agent.asked[0].args), JSON.stringify(agent.asked));
  check('send: declined, it stops with "Nothing was sent" and not to try again', err && /Nothing was sent/.test(err.message) && /Do not try again/.test(err.message), err?.message);

  agent = make();
  input = { text: 'Send' };
  await allow(agent, input, { run: said('Email Sam that the meeting moved, and send it.') });
  await agent.moneyGate(tab.webContents, input, 'Send');
  check('send: no card when the user\'s own message asked to send it', agent.asked.length === 0, JSON.stringify(agent.asked));

  agent = make(true);
  input = { element_id: 4 };
  await allow(agent, input, { external: true, noAsk: true, who: 'Cursor' });
  err = null;
  try { await agent.moneyGate(tab.webContents, input, { label: 'Submit application', submits: true }, 'submit'); } catch (e) { err = e; }
  check('send: an outside agent (its request unknown, no-ask on) is asked before a form is submitted, and allowed it goes on', agent.asked.length === 1 && /Cursor wants to submit a form \(its button: “Submit application”\)/.test(agent.asked[0].title) && !err, JSON.stringify(agent.asked) + (err?.message || ''));

  agent = make();
  input = { text: 'Save' };
  await allow(agent, input);
  await agent.moneyGate(tab.webContents, input, 'Save');
  await agent.moneyGate(tab.webContents, input, 'Send code');
  check('send: "Save" and "Send code" ask nothing', agent.asked.length === 0, JSON.stringify(agent.asked));

  agent = make();
  input = { text: 'Place order' };
  await allow(agent, input, { run: said('Send the order') });
  try { await agent.moneyGate(tab.webContents, input, 'Place order'); } catch { /* declined */ }
  check('send: a purchase still gets the purchase card (one card, not two)', agent.asked.length === 1 && /only if you asked for this purchase/.test(agent.asked[0].args), JSON.stringify(agent.asked));

  // A page's own dialog whose accept sends ("Send this message to Sam?") asks as its Send button would; a delete confirm asks nothing here.
  agent = make();
  input = { accept: true };
  await allow(agent, input, { run: said('Draft a note to Sam, do not send it') });
  err = null;
  try { await agent.moneyGate(tab.webContents, input, { label: 'Send this message to Sam?' }, 'dialog'); } catch (e) { err = e; }
  check('send: accepting a "Send this message?" dialog the user did not ask for asks first', agent.asked.length === 1 && /wants to accept the dialog “Send this message to Sam\?”/.test(agent.asked[0].title) && err && /Nothing was sent/.test(err.message), JSON.stringify(agent.asked));
  agent = make();
  input = { accept: true };
  await allow(agent, input, { run: said('Send Sam a message saying hi') });
  await agent.moneyGate(tab.webContents, input, { label: 'Send this message to Sam?' }, 'dialog');
  await agent.moneyGate(tab.webContents, input, { label: 'Delete this draft?' }, 'dialog');
  check('send: ...asked for, it asks nothing; a delete confirm asks no send card', agent.asked.length === 0, JSON.stringify(agent.asked));
}

(async () => {
  wordUnits();
  answerCheckUnits();
  await gateUnits();
  await sendUnits();
  await agentDownloadUnits();
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
