// A long AI task keeps going while nobody watches ([unattended runs]), in the real app with a fake model (hidden, own temp profile, no
// network, no key):
//  - the computer is kept from sleeping (features/keep-awake.js) for exactly as long as a sidebar run works;
//  - a run waiting for an OK tells the user again while the card is still open (10, 30 and 60 minutes; shortened here), and stops
//    reminding once the card is answered.
//   node test/e2e/unattended-runs.js
require('../helpers/_tmp-cleanup');
const { _electron: electron } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 10000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await Promise.resolve(fn()).catch(() => null); if (v) return v; await sleep(80); } return v; };

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };
  const server = http.createServer((_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>Work</title><h1>Work</h1><button>Go on</button>'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-unattended-'));
  const app = await electron.launch({ args: [path.join(__dirname, '..', '..')], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_TEST_BACKGROUND: '1' }, colorScheme: null });
  try {
    const ui = await app.firstWindow({ timeout: 90000 });
    const errors = [];
    ui.on('pageerror', (e) => errors.push(e.message));
    await ui.waitForSelector('.tab');
    // A fake model that plays scripted turns; a turn may wait first (a slow model, a long tool).
    await app.evaluate(() => {
      const fake = global.__fake = { turns: [], at: 0 };
      global.__agent.getClient = () => ({ beta: { messages: { stream: (params) => {
        const turn = params.tools?.length ? fake.turns[fake.at++] : null;
        const content = turn?.call ? [{ type: 'tool_use', id: `t${Date.now()}`, name: turn.call.name, input: turn.call.input }] : [{ type: 'text', text: 'Done.' }];
        const message = { role: 'assistant', model: 'claude-opus-5', stop_reason: turn?.call ? 'tool_use' : 'end_turn', content, usage: { input_tokens: 10, output_tokens: 2 } };
        const ready = new Promise((r) => setTimeout(r, turn?.waitMs || 0));
        return { async *[Symbol.asyncIterator]() { await ready; yield { type: 'message_start' }; }, finalMessage: async () => { await ready; return message; } };
      } } } });
    });
    await ui.evaluate(() => document.getElementById('toggle-sidebar').click());
    await ui.waitForSelector('#prompt', { state: 'visible' });
    const awakeState = () => app.evaluate(() => global.__keepAwakeState?.() || null);
    await app.evaluate(() => { global.__keepAwakeState = () => { const p = Object.keys(require.cache).find((k) => /features[\\/]keep-awake\.js$/.test(k)); return p ? require.cache[p].exports.state() : { held: 0, blocking: false, loaded: false }; }; });
    const running = () => ui.evaluate(() => document.getElementById('send').classList.contains('stop'));
    const send = async (text) => { await ui.fill('#prompt', text); await ui.press('#prompt', 'Enter'); };

    // ---- 1. keep-awake for exactly the run
    check('before any run, nothing holds the computer awake', !(await awakeState())?.blocking, JSON.stringify(await awakeState()));
    await app.evaluate(() => { global.__fake.turns = [{ waitMs: 1500 }]; global.__fake.at = 0; });
    await send('A slow answer, please');
    const during = await waitFor(async () => { const s = await awakeState(); return s?.blocking ? s : null; }, 5000);
    check('while the run works, the computer is kept from sleeping (system sleep only), with the reason', during?.blocking && during.reasons.includes('AI run'), JSON.stringify(during));
    await waitFor(async () => !(await running()), 15000);
    const after = await waitFor(async () => { const s = await awakeState(); return s && !s.blocking ? s : null; }, 5000);
    check('when the run ends, the block is let go', after && !after.blocking && after.held === 0, JSON.stringify(after));

    // ---- 2. an OK that waits is told again while the card is open
    await app.evaluate(() => { global.__approvalRemindMs = 400; global.__toldUser = []; global.__agent.browser.autoApprove = () => false; });
    await ui.click('#new-chat').catch(() => {});
    await app.evaluate((_e, url) => { global.__fake.turns = [{ call: { name: 'navigate', input: { url } } }, { call: { name: 'click', input: { text: 'Go on' } } }, {}]; global.__fake.at = 0; }, `${base}/work`);
    await send('Open the work page and go on');
    const card = await waitFor(() => ui.evaluate(() => document.querySelector('.approval .approval-actions button') ? true : null), 15000);
    check('the run stops at the site OK card', Boolean(card), 'no card');
    const reminded = await waitFor(async () => { const told = await app.evaluate(() => (global.__toldUser || []).filter((t) => t.kind === 'approval').length); return told >= 3 ? told : null; }, 6000);
    check('while the card waits, the user is told again (first notice plus reminders)', reminded >= 3, String(reminded));
    const answered = await app.evaluate(() => { const a = global.__agent; const id = a.approvalSeq; a.resolveApproval(id, true); return id; });
    await waitFor(async () => !(await running()), 15000);
    const before = await app.evaluate(() => (global.__toldUser || []).filter((t) => t.kind === 'approval').length);
    await sleep(1500);
    const later = await app.evaluate(() => (global.__toldUser || []).filter((t) => t.kind === 'approval').length);
    check('once the card is answered, the reminders stop', later === before, `${before} -> ${later} (answered ${answered})`);
    check('no page errors in the window', errors.length === 0, errors.join(' | '));
  } finally {
    await app.close().catch(() => {});
    server.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
