// One hidden Lumen on a throwaway profile for an e2e suite, so a suite that covers several things launches the app once:
//   const { app, ui, errors, profile, close } = await launchLumen({ settings: { homeWidgets: [] } });
// `settings` is written as the profile's settings.json before the start. `errors` collects the browser UI's page errors. The user's installed AI
// CLIs are hidden (their LUMEN_*_BIN point at a missing file) unless `env` says otherwise. close() stops the app and removes the profile.
require('./_tmp-cleanup'); // first, before playwright-core: the app is stopped and the profile removed however the run ends
const { _electron: electron } = require('playwright-core');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Asks again until `fn` gives something truthy (a throw counts as "not yet"); -> what it gave last.
const waitFor = async (fn, ms = 8000, every = 80) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await Promise.resolve().then(fn).catch(() => null); if (v) return v; await sleep(every); } return v; };

async function launchLumen({ settings = null, env = {} } = {}) {
  const profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-e2e-')));
  if (settings) fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify(settings));
  const missing = path.join(profile, 'no-such-cli');
  const app = await electron.launch({
    args: [path.join(__dirname, '..', '..')],
    env: { ...process.env, LUMEN_CLAUDE_BIN: missing, LUMEN_CODEX_BIN: missing, LUMEN_GROK_BIN: missing, LUMEN_AGY_BIN: missing, ...env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: profile },
  });
  const close = async () => {
    await app.close().catch(() => {});
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
  };
  try {
    const ui = await app.firstWindow();
    const errors = [];
    ui.on('pageerror', (e) => errors.push(e.message));
    await ui.waitForSelector('.tab');
    return { app, ui, errors, profile, close };
  } catch (err) { await close(); throw err; }
}

module.exports = { launchLumen, waitFor, sleep };
