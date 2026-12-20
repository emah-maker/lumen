// [email codes] features/email-codes.js in Node: the code (or link) taken out of real-looking verification emails from ADP, Workday, Greenhouse,
// iCIMS and others; the sender match (the site's own domain, a platform's mail domain, the site's name; never another sender); the time
// window (mail from before the sign-in is never used, nor a message used once); the page scan (code fields, split boxes, a "check your email"
// page, a text-message step left alone); and finish() end to end with a stand-in mailbox and page: it waits for the mail, enters the code,
// opens only a link on the site's domain, and nothing it returns (what the AI reads) ever holds the code. Also the sign_in tool's text.
// No Electron, no network.
const EC = require('../../src/features/email-codes');
const agent = require('../../src/ai/agent');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 300)}`}`); };

const T0 = Date.parse('2026-12-14T15:00:00Z');
const MAILS = {
  adp: {
    id: 'adp1', at: T0 + 20000, from: 'securityservices_noreply@adp.com', fromName: 'ADP Security Services',
    subject: 'Your ADP security code',
    html: `<html><head><style>.x{color:red}</style></head><body><table><tr><td><img src="https://www.adp.com/logo.png" alt="ADP"></td></tr>
<tr><td><p>Hello,</p><p>Use the following security code to verify your identity. This code expires in 15 minutes.</p>
<p style="font-size:24px"><strong>748392</strong></p><p>If you didn't request this code, you can ignore this email.</p>
<p>ADP, Inc. | One ADP Boulevard, Roseland, NJ 07068 | © 2026 ADP, Inc. All rights reserved.</p>
<p><a href="https://www.adp.com/privacy.aspx">Privacy</a> | <a href="https://www.adp.com/legal.aspx">Legal</a></p></td></tr></table></body></html>`,
  },
  workday: {
    id: 'wd1', at: T0 + 30000, from: 'pennengineering@myworkday.com', fromName: 'PennEngineering',
    subject: 'Verify your candidate account',
    text: 'Hi,\r\n\r\nThank you for creating a candidate account with PennEngineering.\r\nPlease verify your email address by clicking the link below.\r\n\r\nVerify Account: https://wd5.myworkdayjobs.com/en-US/PennEngineering/activate/a1b2c3d4e5?redirect=%2Fjobs\r\n\r\nThis link expires in 24 hours.\r\n\r\nPennEngineering Talent Acquisition\r\n5190 Old Easton Road, Danboro, PA 18916\r\n',
    html: '<p>Thank you for creating a candidate account with PennEngineering.</p><p><a href="https://wd5.myworkdayjobs.com/en-US/PennEngineering/activate/a1b2c3d4e5?redirect=%2Fjobs&amp;lang=en">Verify Account</a></p><p><a href="https://www.workday.com/en-us/privacy.html">Privacy</a></p>',
  },
  workdayCode: {
    id: 'wd2', at: T0 + 31000, from: 'pennengineering@myworkday.com', fromName: 'PennEngineering',
    subject: 'Your verification code',
    text: 'Your one-time verification code is:\n\n   K7Q2M9\n\nEnter this code on the sign-in page to continue. The code is valid for 10 minutes.\n',
  },
  greenhouse: {
    id: 'gh1', at: T0 + 40000, from: 'no-reply@us.greenhouse-mail.io', fromName: 'Greenhouse',
    subject: 'Security code for your application to Acme Robotics',
    html: '<div><p>Hi Sam,</p><p>Copy and paste this code into the security code field on your application:</p><h1 style="letter-spacing:4px">Xr7Pq2Lm</h1><p>After you enter the code, resubmit your application.</p><p>Greenhouse Software, 228 Park Ave S, New York, NY 10003</p></div>',
  },
  greenhouseDigits: {
    id: 'gh2', at: T0 + 41000, from: 'no-reply@greenhouse.io', fromName: 'Greenhouse',
    subject: 'Verify your email',
    text: 'Your verification code is 503 917. It expires in 30 minutes.\n',
  },
  icims: {
    id: 'ic1', at: T0 + 50000, from: 'donotreply@icims.com', fromName: 'Acme Careers',
    subject: 'Login Verification',
    html: '<table><tr><td>A login attempt requires verification. Enter the following passcode:</td></tr><tr><td><b>61 84 22</b></td></tr><tr><td>&nbsp;</td></tr><tr><td><b>203948</b></td></tr><tr><td>This passcode will expire in 10 minutes. Call 1-800-555-0199 with questions. Reference 2026-77812.</td></tr></table>',
  },
  subjectCode: { id: 'sc1', at: T0 + 60000, from: 'noreply@lever.co', fromName: 'Lever', subject: '849201 is your Lever verification code', text: 'Thanks for applying. Questions? Write to support.\n© 2026 Lever' },
  newsletter: { id: 'nl1', at: T0 + 25000, from: 'news@adp.com', fromName: 'ADP', subject: 'ADP Payroll Trends 2026', text: 'Join 40000 businesses. Call 800-225-5237. Offer ends 12/31/2026. Suite 400, Roseland, NJ 07068.' },
};

// ---- codes
const code = (m) => EC.extract(m, EC.senderTerms('workforcenow.adp.com'))?.code;
check('ADP: the code in a bold paragraph after "Use the following security code" (not the zip, year or "15 minutes")', code(MAILS.adp) === '748392', code(MAILS.adp));
check('Workday: an alphanumeric code alone on the line after the keyword', code(MAILS.workdayCode) === 'K7Q2M9', code(MAILS.workdayCode));
check('Greenhouse: a mixed-case 8-character code in a heading', EC.extract(MAILS.greenhouse, EC.senderTerms('job-boards.greenhouse.io'))?.code?.toUpperCase() === 'XR7PQ2LM' || EC.extract(MAILS.greenhouse, EC.senderTerms('job-boards.greenhouse.io'))?.code === 'Xr7Pq2Lm', JSON.stringify(EC.extract(MAILS.greenhouse, EC.senderTerms('job-boards.greenhouse.io'))));
check('Greenhouse: "503 917" with a space comes out as 503917', code(MAILS.greenhouseDigits) === '503917', code(MAILS.greenhouseDigits));
check('iCIMS: the passcode under "Enter the following passcode", not the phone number or reference', ['618422', '203948'].includes(code(MAILS.icims)), code(MAILS.icims));
check('a code in the subject ("849201 is your Lever verification code")', code(MAILS.subjectCode) === '849201', code(MAILS.subjectCode));
check('a newsletter from the same domain gives no code (numbers in an address, phone, date)', !code(MAILS.newsletter), code(MAILS.newsletter));
check('no code in a mail that has none', !EC.codeIn('Welcome', 'Thanks for signing up. Your account is ready.'));
check('a year is never the code', !EC.codeIn('Your verification code', 'Copyright 2026'), EC.codeIn('Your verification code', 'Copyright 2026'));

// ---- links
const wdTerms = EC.senderTerms('wd5.myworkdayjobs.com');
check('Workday: the Verify Account link on myworkdayjobs.com, entities decoded', EC.extract(MAILS.workday, wdTerms, 'link')?.link === 'https://wd5.myworkdayjobs.com/en-US/PennEngineering/activate/a1b2c3d4e5?redirect=%2Fjobs&lang=en', JSON.stringify(EC.extract(MAILS.workday, wdTerms, 'link')));
check('a link to another domain (a tracker) is never taken', EC.linkIn('<a href="https://click.tracker.example/r?u=https%3A%2F%2Fwd5.myworkdayjobs.com%2Factivate">Verify</a>', '', wdTerms) === '');
check('a privacy or unsubscribe link on the site is never taken', EC.linkIn('<a href="https://www.adp.com/privacy.aspx">Privacy</a><a href="https://www.adp.com/unsubscribe?verify=1">Unsubscribe</a>', '', EC.senderTerms('workforcenow.adp.com')) === '');
check('an http:// link is never taken', EC.linkIn('<a href="http://adp.com/verify?t=1">Verify</a>', '', EC.senderTerms('adp.com')) === '');

// ---- sender match
const adpTerms = EC.senderTerms('workforcenow.adp.com');
check('terms: ADP is adp.com and the name adp', adpTerms.domains.includes('adp.com') && adpTerms.names.includes('adp'), JSON.stringify(adpTerms));
check('terms: a Workday tenant has myworkday.com and the company name', wdTerms.domains.includes('myworkday.com') && wdTerms.names.length >= 0 && EC.senderTerms('pennengineering.wd5.myworkdayjobs.com').names.includes('pennengineering'), JSON.stringify(EC.senderTerms('pennengineering.wd5.myworkdayjobs.com')));
check('match: the site\'s own domain', EC.fromSite(MAILS.adp, adpTerms));
check('match: a subdomain of a platform alias (us.greenhouse-mail.io for greenhouse.io)', EC.fromSite(MAILS.greenhouse, EC.senderTerms('boards.greenhouse.io')));
check('match: the sender\'s name is the site\'s name', EC.fromSite({ from: 'no-reply@sendgrid.net', fromName: 'Acme Robotics Careers' }, EC.senderTerms('careers.acmerobotics.com')));
check('no match: another company', !EC.fromSite({ from: 'security@paypal.com', fromName: 'PayPal' }, adpTerms));
check('no match: a look-alike domain (adp.com.evil.example)', !EC.fromSite({ from: 'x@adp.com.evil.example', fromName: 'Security' }, adpTerms));
check('no match: a domain that only ends in the same letters (notadp.com)', !EC.fromSite({ from: 'x@notadp.com', fromName: 'Codes' }, adpTerms));
check('no match: a generic name never counts (a site called accounts.example)', EC.senderTerms('accounts.google.com').names.every((n) => n !== 'accounts'));

// ---- the time window and picking
const since = T0;
const old = { ...MAILS.adp, id: 'adp-old', at: T0 - 60000, html: MAILS.adp.html.replace('748392', '111111') };
const pickAdp = (msgs, used = new Set()) => EC.pick(msgs, { terms: adpTerms, since, used });
check('pick: mail from before the sign-in is never used', pickAdp([old])?.code === undefined);
check('pick: the newest matching mail wins', pickAdp([old, MAILS.adp, { ...MAILS.adp, id: 'adp2', at: T0 + 90000, html: MAILS.adp.html.replace('748392', '222333') }])?.code === '222333');
check('pick: another sender\'s code is never used', pickAdp([{ ...MAILS.subjectCode, at: T0 + 1 }]) === null);
check('pick: a message used once is not used again', pickAdp([MAILS.adp], new Set(['adp1'])) === null);
check('window: Lumen\'s own sign-in on the site is the start (less 30 s)', EC.windowStart({ site: 'a.com', at: T0 }, 'a.com', T0 + 60000) === T0 - 30000);
check('window: another site\'s sign-in does not count: 5 minutes back', EC.windowStart({ site: 'b.com', at: T0 }, 'a.com', T0 + 60000) === T0 + 60000 - 300000);
check('window: a sign-in older than 15 minutes does not count', EC.windowStart({ site: 'a.com', at: T0 }, 'a.com', T0 + 16 * 60000) === T0 + 16 * 60000 - 300000);
const q = EC.gmailQuery(adpTerms, T0);
check('Gmail search: from the site\'s domain or name, after the start', /^from:\(adp\.com OR adp\) after:\d+$/.test(q) && Number(q.split('after:')[1]) === Math.floor(T0 / 1000) - 60, q);

// ---- the page
const f = (o) => ({ type: 'text', autocomplete: '', name: '', id: '', label: '', maxLength: -1, visible: true, disabled: false, readOnly: false, ...o });
check('page: a field marked one-time-code', JSON.stringify(EC.codeFields([f({ type: 'email', name: 'email' }), f({ autocomplete: 'one-time-code' })])) === '[1]');
check('page: a field labelled Verification code', JSON.stringify(EC.codeFields([f({ label: 'Verification code' })])) === '[0]');
check('page: six single-character boxes', EC.codeFields([0, 1, 2, 3, 4, 5].map(() => f({ type: 'tel', maxLength: 1 }))).length === 6);
check('page: a zip or promo code field is not a code field', EC.codeFields([f({ name: 'zipcode' }), f({ label: 'Promo code' })]).length === 0);
check('page: a hidden field is not one', EC.codeFields([f({ autocomplete: 'one-time-code', visible: false })]).length === 0);
check('page: "Check your email" is an email step', EC.stepOf('Check your email. We sent a link to s***@example.com.') === 'email');
check('page: a text-message step is left alone', EC.stepOf('We sent a security code to your phone ending in 42 by text message.') === 'other');
check('page: an ordinary page is no step', EC.stepOf('Search jobs. Apply now.') === '');
check('page scripts are valid JavaScript', (() => { try { new Function(EC.scanScript()); new Function(EC.enterScript('12"34')); new Function(EC.clearScript()); return true; } catch (e) { return e.message; } })() === true);
check('the enter script carries the code as a JSON string (no injection)', EC.enterScript('1\'"); alert(1); //').includes(JSON.stringify('1\'"); alert(1); //')));

(async () => {
  // ---- finish(): a stand-in page and mailbox
  const run = async ({ pages, inbox, site = 'workforcenow.adp.com', waitMs = 9000, openFails = false }) => {
    let t = T0 + 10000;
    const log = [];
    const deps = {
      now: () => t, sleep: async (ms) => { t += ms; log.push(`sleep ${ms}`); },
      waitMs, pollMs: 3000,
      scan: async () => pages.shift() || { step: '', code: 0, error: false },
      enter: async (c) => { log.push({ enter: c }); return 'submitted'; },
      clear: async () => { log.push('clear'); return 1; },
      open: async (u) => { if (openFails) throw new Error('x'); log.push({ open: u }); },
      settle: async () => { log.push('settle'); },
      mail: async ({ query, terms, since: s }) => { log.push({ query }); return typeof inbox === 'function' ? inbox(t, terms, s) : inbox; },
    };
    const r = await EC.finish(deps, { site, since: T0 });
    return { r, log };
  };
  EC._used.clear();
  const a = await run({ pages: [{ step: 'email', code: 1, error: false }, { step: '', code: 0, error: false }], inbox: (t) => (t >= T0 + 16000 ? [old, MAILS.adp, MAILS.newsletter, MAILS.subjectCode] : [old]) });
  check('finish: waits for the mail, then enters its code once and the page moves on', a.r.ok && a.r.did === 'code' && a.r.from === 'adp.com' && a.log.filter((x) => x.enter).length === 1 && a.log.find((x) => x.enter).enter === '748392' && a.log.includes('sleep 3000'), JSON.stringify(a));
  check('finish: what the AI gets back never holds the code', !JSON.stringify(a.r).includes('748392'), JSON.stringify(a.r));
  const said = agent.signInSaid({ ok: true, did: 'signed-in', site: 'workforcenow.adp.com', email: a.r });
  check('finish: the sign_in text says it was verified, without the code', /verif/i.test(said) && !said.includes('748392'), said);
  const again = await run({ pages: [{ step: 'email', code: 1, error: false }], inbox: [MAILS.adp], waitMs: 3000 });
  check('finish: the same mail is never used twice (no mail -> no-mail)', !again.r.ok && again.r.reason === 'no-mail', JSON.stringify(again.r));
  const wrong = await run({ pages: [{ step: 'email', code: 1, error: false }, { step: 'email', code: 1, error: true }], inbox: [{ ...MAILS.adp, id: 'adp9' }] });
  check('finish: a code the site refuses is cleared from the field: not-taken', !wrong.r.ok && wrong.r.reason === 'not-taken' && wrong.log.includes('clear'), JSON.stringify(wrong));
  const none = await run({ pages: [{ step: '', code: 0, error: false }], inbox: [] });
  check('finish: no email step on the page: the mailbox is never read', !none.r.ok && none.r.reason === 'no-step' && !none.log.some((x) => x.query), JSON.stringify(none));
  const sms = await run({ pages: [{ step: 'other', code: 0, error: false }], inbox: [] });
  check('finish: a text-message step: not handled, the mailbox is never read', sms.r.reason === 'other-step' && !sms.log.some((x) => x.query), JSON.stringify(sms));
  const link = await run({ site: 'wd5.myworkdayjobs.com', pages: [{ step: 'email', code: 0, error: false }], inbox: [MAILS.workday] });
  check('finish: a "check your email" page with no field: the link on the site\'s domain is opened', link.r.ok && link.r.did === 'link' && link.log.some((x) => x.open && x.open.startsWith('https://wd5.myworkdayjobs.com/')), JSON.stringify(link));
  check('finish: the link never reaches the AI either', !JSON.stringify(link.r).includes('a1b2c3d4e5'));
  const slow = await run({ pages: [{ step: 'email', code: 1, error: false }], inbox: [], waitMs: 9000 });
  check('finish: gives up after the wait with no-mail', !slow.r.ok && slow.r.reason === 'no-mail' && slow.log.filter((x) => x.query).length === 4, JSON.stringify(slow.log));
  const broken = await run({ pages: [{ step: 'email', code: 1, error: false }], inbox: () => { throw new Error('LOGIN failed'); } });
  check('finish: a mailbox error stops at once and says so', !broken.r.ok && broken.r.reason === 'mailbox' && /LOGIN/.test(broken.r.detail), JSON.stringify(broken.r));

  // ---- the sign_in tool's words
  const noBox = agent.signInSaid({ ok: true, did: 'signed-in', site: 'adp.com', email: { ok: false, reason: 'no-mailbox' } });
  check('sign_in text: no mailbox connected: ask the user, and how to connect one', /Apps and connections/.test(noBox) && /ask the user/i.test(noBox), noBox);
  const noMail = agent.signInSaid({ ok: false, reason: 'none', site: 'adp.com', email: { ok: false, reason: 'no-mail', want: 'code' } });
  check('sign_in text: no mail came: says so', /no email|didn.t arrive|no mail/i.test(noMail), noMail);

  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
