// [antigravity variants] agy lists each effort level as a model of its own ("Gemini 4 Hydrogen (High)", "(Low)"…). The model menu shows
// each model once and its Effort row picks the level; the right variant reaches agy; a chat or a default saved on an old variant
// moves to its base model and level with nothing broken (its conversation goes on). No real agy runs: the sidebar's Antigravity
// engine is the real one with its `agy models` read and its run replaced (global.__agent.engines.antigravity), so the picker,
// main.js and the Agent are all Lumen's own. Hidden window, temp profile.
require('../helpers/_app-reaper'); // first, before playwright: this run's Lumen is stopped when the run ends, however it ends
const { _electron: electron } = require('playwright-core');
const fs = require('fs');
const os = require('os');
const path = require('path');

// The list from the user's screenshot (2026-11-28), as `agy models` prints it: slug, tab, display name.
const MODELS = ['gemini-4-hydrogen-high', 'gemini-4-hydrogen-xhigh', 'gemini-4-hydrogen-medium', 'gemini-4-hydrogen-low', 'gemini-3.8-flash-high', 'gemini-3.8-flash-medium', 'gemini-3.8-flash-low', 'claude-sonnet-4-6', 'claude-opus-4-6', 'gpt-oss-120b-medium'];
const NAMES = { 'gemini-4-hydrogen-high': 'Gemini 4 Hydrogen (High)', 'gemini-4-hydrogen-xhigh': 'Gemini 4 Hydrogen (XHigh)', 'gemini-4-hydrogen-medium': 'Gemini 4 Hydrogen (Medium)', 'gemini-4-hydrogen-low': 'Gemini 4 Hydrogen (Low)', 'gemini-3.8-flash-high': 'Gemini 3.8 Flash (High)', 'gemini-3.8-flash-medium': 'Gemini 3.8 Flash (Medium)', 'gemini-3.8-flash-low': 'Gemini 3.8 Flash (Low)', 'claude-sonnet-4-6': 'Claude Sonnet 4.6 (Thinking)', 'claude-opus-4-6': 'Claude Opus 4.6 (Thinking)', 'gpt-oss-120b-medium': 'GPT-OSS 120B (Medium)' };

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-agy-effort-'));
  const missing = path.join(profile, 'no-such-cli.exe'); // (no real CLI is looked for or started)
  const app = await electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile, ANTHROPIC_API_KEY: 'sk-ant-test', LUMEN_AGY_SIDEBAR: '1', LUMEN_AGY_WARM: '0', LUMEN_AGY_BIN: missing, LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing },
  });
  const ui = await app.firstWindow();
  const errors = [];
  ui.on('pageerror', (e) => errors.push(e.message));
  await ui.waitForSelector('.tab');
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
  const waitFor = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } return v; };
  const J = (v) => JSON.stringify(v);

  // The sidebar's engine: found, `agy models` gives the list above, and each run is recorded and answered at once.
  await app.evaluate((_e, [models, names]) => {
    global.__agyRuns = [];
    const engine = global.__agent.engines.antigravity;
    engine.detect = async () => 'C:\\fake\\agy.exe';
    engine.status = async () => ({ installed: true, signedIn: true, detail: null, models, names });
    engine.modelList = async () => ({ models, names });
    engine.prepare = async () => {};
    engine.run = async (o) => {
      global.__agyRuns.push({ model: o.model, effort: o.effort, sessionId: o.sessionId || null });
      return { text: 'reply', sessionId: o.sessionId || `conv-${global.__agyRuns.length}` };
    };
  }, [MODELS, NAMES]);
  await app.evaluate(() => global.__patchSettings({ replySuggestions: false }));
  await ui.evaluate(() => window.assistant.useAntigravity());
  await ui.evaluate(() => document.getElementById('toggle-sidebar').click());
  await waitFor(() => ui.evaluate(() => Boolean(document.querySelector('#model option[value="antigravity:gemini-4-hydrogen"]'))), 15000);

  const runs = () => app.evaluate(() => global.__agyRuns.slice());
  const send = async (text) => {
    const before = (await runs()).length;
    await ui.fill('#prompt', text);
    await ui.press('#prompt', 'Enter');
    await waitFor(async () => (await runs()).length > before && (await ui.evaluate(() => !document.getElementById('send').classList.contains('stop'))), 12000);
    await ui.waitForTimeout(250);
    return (await runs())[before] || null;
  };
  const button = '.composer-bar .picker-button';
  const open = async () => { await ui.click(button); await ui.waitForSelector('.composer-bar .picker-menu:not([hidden])'); };
  const close = async () => { await ui.keyboard.press('Escape'); await ui.waitForSelector('.composer-bar .picker-menu[hidden]', { state: 'attached' }); };
  const row = () => ui.evaluate(() => {
    const r = document.querySelector('.composer-bar .picker-effort');
    return r && !r.hidden ? { opts: [...r.querySelectorAll('.picker-effort-opt')].map((b) => b.textContent), on: r.querySelector('.picker-effort-opt.on')?.textContent } : null;
  });
  const pickLevel = async (level) => { await open(); await ui.click(`.composer-bar .picker-effort-opt[data-level="${level}"]`); await close(); };
  const chatSettings = () => app.evaluate(() => JSON.parse(JSON.stringify(global.__agent.messages.settings || {})));

  // ---- the model menu: each model once
  const agyIds = await ui.$$eval('#model option', (os) => os.map((o) => o.value).filter((v) => v.startsWith('antigravity:') && v !== 'antigravity:auto'));
  check('the menu lists each Antigravity model once: no "(High)/(Low)…" variants', J(agyIds) === J(['antigravity:default', 'antigravity:gemini-4-hydrogen', 'antigravity:gemini-3.8-flash', 'antigravity:claude-sonnet-4-6', 'antigravity:claude-opus-4-6', 'antigravity:gpt-oss-120b-medium']), J(agyIds));
  const models = await ui.evaluate(() => window.assistant.getSettings().then((s) => s.models.filter((m) => String(m.id).startsWith('antigravity:')).map((m) => ({ id: m.id, name: m.name, efforts: m.efforts }))));
  const hy = models.find((m) => m.id === 'antigravity:gemini-4-hydrogen');
  check('a grouped model is named without its level', hy?.name === 'Gemini 4 Hydrogen' && models.find((m) => m.id === 'antigravity:gemini-3.8-flash')?.name === 'Gemini 3.8 Flash', J(models));

  // ---- the Effort row picks the level, and that variant runs
  await ui.selectOption('#model', 'antigravity:gemini-4-hydrogen');
  await ui.waitForTimeout(300);
  await open();
  let r = await row();
  check('Gemini 4 Hydrogen: the Effort row offers Auto and the four levels agy has (Low..XHigh)', r && r.opts.join() === 'Auto,Low,Med,High,XHigh' && r.on === 'Auto', J(r));
  await close();
  let run = await send('first');
  check('on Auto, the Medium variant runs (no --effort: the slug carries the level)', run && run.model === 'gemini-4-hydrogen-medium' && run.effort === '', J(run));
  await pickLevel('xhigh');
  run = await send('second');
  check('XHigh on the Effort row runs gemini-4-hydrogen-xhigh', run && run.model === 'gemini-4-hydrogen-xhigh' && run.effort === '', J(run));
  check('another level is another agy model: a new conversation (handed the chat), like a model switch', run && run.sessionId === null, J(run));
  run = await send('third');
  check('the same level again goes on with that conversation', run && run.model === 'gemini-4-hydrogen-xhigh' && run.sessionId === 'conv-2', J(run));

  await ui.selectOption('#model', 'antigravity:gemini-3.8-flash');
  await ui.waitForTimeout(300);
  await open();
  r = await row();
  check('Gemini 3.8 Flash offers only its three levels', r && r.opts.join() === 'Auto,Low,Med,High', J(r));
  await close();
  run = await send('fourth');
  check('the chat’s XHigh on a model without it runs that model’s nearest (High)', run && run.model === 'gemini-3.8-flash-high', J(run));
  await pickLevel('low');
  run = await send('fifth');
  check('Low runs gemini-3.8-flash-low', run && run.model === 'gemini-3.8-flash-low', J(run));

  // ---- models with one level or none: no Effort row, run as listed
  for (const id of ['antigravity:claude-sonnet-4-6', 'antigravity:gpt-oss-120b-medium']) {
    await ui.selectOption('#model', id);
    await ui.waitForTimeout(300);
    await open();
    r = await row();
    check(`${id.split(':')[1]}: no Effort row`, r === null, J(r));
    await close();
  }
  run = await send('sixth');
  check('GPT-OSS 120B (Medium) runs as listed, with no --effort', run && run.model === 'gpt-oss-120b-medium' && run.effort === '', J(run));

  // ---- a chat saved on an old variant: base model + level, the same variant runs, its conversation goes on
  // (saved to the chat store the way an older Lumen left it, then opened from the chat list as the user would)
  const oldId = await app.evaluate(() => {
    const store = global.__chats.store();
    const snap = JSON.parse(JSON.stringify(global.__agent.snapshot()));
    snap.title = 'Saved on an old variant';
    snap.settings = { ...snap.settings, model: 'antigravity:gemini-4-hydrogen-high', agySession: 'conv-old', agyModel: 'antigravity:gemini-4-hydrogen-high', agyFull: false };
    delete snap.settings.effort; delete snap.settings.agyVariant;
    const id = store.newId();
    store.save(id, snap);
    store.flush?.();
    return id;
  });
  await ui.click('#new-chat');
  await waitFor(() => ui.evaluate(() => !document.querySelector('.msg')));
  await ui.click('#chat-history');
  await ui.waitForSelector(`#chat-list:not([hidden]) .chat-item[data-id="${oldId}"]`);
  await ui.evaluate((id) => document.querySelector(`.chat-item[data-id="${id}"] .chat-open`).click(), oldId);
  await waitFor(() => app.evaluate((_e, id) => global.__chats.id() === id, oldId));
  if (await ui.evaluate(() => !document.getElementById('chat-list').hidden)) await ui.click('#chat-history');
  await ui.waitForSelector('#chat-list', { state: 'hidden' });
  let s = await chatSettings();
  check('an old chat opens on its base model with the variant’s level as its own effort', s.model === 'antigravity:gemini-4-hydrogen' && s.effort === 'high' && s.agyModel === 'antigravity:gemini-4-hydrogen' && s.agyVariant === 'gemini-4-hydrogen-high', J(s));
  run = await send('after the update');
  check('it runs the same variant and goes on with its conversation', run && run.model === 'gemini-4-hydrogen-high' && run.sessionId === 'conv-old', J(run));
  const shown = await ui.evaluate(() => window.assistant.getSettings().then((x) => ({ model: x.model, effort: x.effort })));
  check('the menu shows it as Gemini 4 Hydrogen, High', shown.model === 'antigravity:gemini-4-hydrogen' && shown.effort === 'high', J(shown));

  // ---- a default saved on an old variant: moves once, its level becoming Settings' Antigravity effort
  await app.evaluate(() => global.__patchSettings({ model: 'antigravity:gemini-3.8-flash-low' }));
  await ui.click('#new-chat');
  await waitFor(() => ui.evaluate(() => !document.querySelector('.msg')));
  const fresh = await ui.evaluate(() => window.assistant.getSettings().then((x) => ({ model: x.model, effort: x.effort })));
  check('a default saved on an old variant shows as its base model', fresh.model === 'antigravity:gemini-3.8-flash', J(fresh));
  run = await send('new chat on the old default');
  check('a new chat on it runs the same variant (Settings’ Antigravity effort took its level)', run && run.model === 'gemini-3.8-flash-low', J(run));

  check('no page errors', errors.length === 0, errors.join(' | '));
  await app.close();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* best effort */ }
  console.log(failures ? `${failures} failed` : 'all passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
