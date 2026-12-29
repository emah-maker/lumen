// [desktop apps] A background task on a command-line engine (features/background-runner.js runCli) that calls the desktop tool, with a stand-in
// engine and a stand-in work tab. A task's browser has no other programs (only the sidebar's has), so the call is refused saying so: not with
// the internal "could not tell which reply" refusal, which would mean runCli no longer names its reply to the tools, and never reaching the
// desktop controller. Plain Node.
require('../helpers/_tmp-cleanup');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const wc = { id: 7, isDestroyed: () => false, getURL: () => 'about:blank', getTitle: () => '', setAudioMuted() {}, setWindowOpenHandler() {}, on() {}, close() {}, session: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, on() {} } };
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return { WebContentsView: class { constructor() { this.webContents = wc; } setBounds() {} }, Notification: class { static isSupported() { return false; } }, BrowserWindow: { getAllWindows: () => [] } };
  return load.call(this, request, ...rest);
};
const runner = require('../../src/features/background-runner');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-bgdesk-'));
  const seen = { asked: 0, outcome: null, repliesDuring: 0, agent: null, signal: null };
  const engine = {
    async run({ runAgent, signal }) {
      seen.agent = runAgent; seen.signal = signal;
      seen.repliesDuring = runAgent.runs.size;
      try {
        await runAgent.ensureAllowed('desktop', () => {}, signal, { hosts: new Set(), who: 'Claude' });
        await runAgent.desktopTool({ action: 'list_apps' });
        seen.outcome = 'used';
      } catch (err) { seen.outcome = err.message; }
      return { text: 'done', sessionId: 's1' };
    },
  };
  const tasks = runner.create({
    file: path.join(dir, 'tasks.json'), encrypt: (s) => s, decrypt: (s) => s, available: () => true,
    ui: () => null, t: (k) => k, test: true, isFocused: () => true,
    readSettings: () => ({ bgTasks: { enabled: true }, aiDesktopControl: true }), writeSettings() {},
    modelOptions: () => [{ id: 'claudecode:sonnet', label: 'Sonnet', engine: 'claudecode' }], currentModel: () => 'claudecode:sonnet', effectiveModel: (m) => m,
    cliStatus: () => ({ claudecode: { installed: true, signedIn: true, loggedIn: true } }),
    cliEngine: async () => ({ engine, release() {} }),
    getClient: () => null, getKey: () => null,
  });
  try {
    const task = tasks.create({ prompt: 'read the part in the other program', model: 'claudecode:sonnet', confirmed: true });
    for (let i = 0; i < 200 && (seen.outcome === null || tasks.runtimes().size); i++) await sleep(25);
    check('the stand-in engine ran and called desktop', seen.outcome !== null, `${task.status} ${task.error}`);
    check('a background task is told it cannot use other apps', /Using other apps is not available here|needs the user in the chat/.test(String(seen.outcome)), seen.outcome);
    check('...and not that Lumen could not tell which reply this is', !/could not tell which reply/.test(String(seen.outcome)), seen.outcome);
    check('the task has one reply while it runs, and none after', seen.repliesDuring === 1 && seen.agent?.runs.size === 0, `${seen.repliesDuring} ${seen.agent?.runs.size}`);
    check('no desktop controller was made for it', !seen.agent?.desktopCtl);
  } catch (err) {
    failures++;
    console.log('FAIL  threw', err.stack);
  }
  tasks.shutdown();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* busy */ }
  console.log(failures ? `${failures} failed` : 'all passed');
  process.exit(failures ? 1 : 0);
})();
