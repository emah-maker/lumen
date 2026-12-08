// chrome.commands shortcuts (browser/extension-commands.js), plain Node: the manifest's key text per platform, matching a key press
// (Ctrl vs Command vs MacCtrl, pinned per platform), and the commands of a manifest. No Electron.
const X = require('../../src/browser/extension-commands');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const key = (o) => ({ type: 'keyDown', key: '', code: '', control: false, meta: false, alt: false, shift: false, ...o });

// parsing
check('Windows: Ctrl+Shift+Y', same(X.parseShortcut('Ctrl+Shift+Y', 'win32'), { key: 'y', ctrl: true, alt: false, shift: true, meta: false }));
check('macOS: Ctrl means Command', same(X.parseShortcut('Ctrl+Shift+Y', 'darwin'), { key: 'y', ctrl: false, alt: false, shift: true, meta: true }));
check('macOS: Command+Y is Command, MacCtrl+Y is the Control key', X.parseShortcut('Command+Y', 'darwin').meta === true && X.parseShortcut('MacCtrl+Y', 'darwin').ctrl === true && X.parseShortcut('MacCtrl+Y', 'darwin').meta === false);
check('Windows / Linux: Command and MacCtrl are not keys', X.parseShortcut('Command+Y', 'win32') === null && X.parseShortcut('MacCtrl+Y', 'linux') === null);
check('Alt+Shift+9, Ctrl+Comma, Alt+F5, Ctrl+Up, Alt+Space parse', ['Alt+Shift+9', 'Ctrl+Comma', 'Alt+F5', 'Ctrl+Up', 'Alt+Space', 'Alt+Shift+PageDown'].every((s) => X.parseShortcut(s, 'win32')));
check('Ctrl+Alt is refused (AltGr), as in Chrome, on every platform', ['Ctrl+Alt+PageDown', 'Ctrl+Alt+9', 'MacCtrl+Alt+Y'].every((s) => X.parseShortcut(s, 'win32') === null) && X.parseShortcut('MacCtrl+Alt+Y', 'darwin') === null && X.parseShortcut('Command+Alt+Y', 'darwin') !== null);
check('a key alone, Shift alone, an unknown key or a non-string are refused', ['Y', 'Shift+Y', 'Ctrl+Nope', 'Ctrl+', '', 'Ctrl+Shift', 'Ctrl+F13', 'Win+Y'].every((s) => X.parseShortcut(s, 'win32') === null) && X.parseShortcut(null, 'win32') === null && X.parseShortcut({}, 'win32') === null);

// suggested_key per platform
const cmd = { suggested_key: { default: 'Ctrl+Shift+L', mac: 'Command+Shift+L', linux: 'Alt+L' } };
check('suggested_key: the platform\'s own, else default', X.suggested(cmd, 'darwin') === 'Command+Shift+L' && X.suggested(cmd, 'linux') === 'Alt+L' && X.suggested(cmd, 'win32') === 'Ctrl+Shift+L' && X.suggested({ suggested_key: 'Alt+Q' }, 'win32') === 'Alt+Q' && X.suggested({}, 'win32') === '');

// matching
const W = 'win32';
const M = 'darwin';
const ctrlShiftY = X.parseShortcut('Ctrl+Shift+Y', W);
check('Windows: Ctrl+Shift+Y matches, without Shift or with Alt it does not', X.matches(key({ key: 'Y', code: 'KeyY', control: true, shift: true }), ctrlShiftY, W) && !X.matches(key({ key: 'y', code: 'KeyY', control: true }), ctrlShiftY, W) && !X.matches(key({ key: 'Y', code: 'KeyY', control: true, shift: true, alt: true }), ctrlShiftY, W));
check('Windows: the Windows key is not Ctrl', !X.matches(key({ key: 'Y', code: 'KeyY', meta: true, shift: true }), ctrlShiftY, W) && !X.matches(key({ key: 'Y', code: 'KeyY', control: true, meta: true, shift: true }), ctrlShiftY, W));
const cmdShiftY = X.parseShortcut('Ctrl+Shift+Y', M);
check('macOS: Ctrl+Shift+Y asks for Command, so Command matches and Control does not', X.matches(key({ key: 'Y', code: 'KeyY', meta: true, shift: true }), cmdShiftY, M) && !X.matches(key({ key: 'Y', code: 'KeyY', control: true, shift: true }), cmdShiftY, M));
const macCtrl = X.parseShortcut('MacCtrl+Y', M);
check('macOS: MacCtrl+Y matches Control only', X.matches(key({ key: 'y', code: 'KeyY', control: true }), macCtrl, M) && !X.matches(key({ key: 'y', code: 'KeyY', meta: true }), macCtrl, M) && !X.matches(key({ key: 'y', code: 'KeyY', control: true, meta: true }), macCtrl, M));
check('a digit with Shift (key is "(") still matches by its physical key', X.matches(key({ key: '(', code: 'Digit9', alt: true, shift: true }), X.parseShortcut('Alt+Shift+9', W), W));
check('a Greek layout letter matches by its physical key', X.matches(key({ key: 'ω', code: 'KeyW', control: true, shift: true }), X.parseShortcut('Ctrl+Shift+W', W), W));
check('comma, period, arrows and F-keys match', X.matches(key({ key: ',', code: 'Comma', control: true }), X.parseShortcut('Ctrl+Comma', W), W) && X.matches(key({ key: 'ArrowUp', code: 'ArrowUp', control: true }), X.parseShortcut('Ctrl+Up', W), W) && X.matches(key({ key: 'F5', code: 'F5', alt: true }), X.parseShortcut('Alt+F5', W), W));
check('key up, auto-repeat, and no spec do not match', !X.matches(key({ type: 'keyUp', key: 'Y', code: 'KeyY', control: true, shift: true }), ctrlShiftY, W) && !X.matches(key({ key: 'Y', code: 'KeyY', control: true, shift: true, isAutoRepeat: true }), ctrlShiftY, W) && !X.matches(key({ key: 'Y', code: 'KeyY', control: true, shift: true }), null, W));

// a manifest's commands
const manifest = {
  commands: {
    'toggle': { suggested_key: { default: 'Alt+Shift+D' }, description: 'Toggle' },
    '_execute_action': { suggested_key: { default: 'Ctrl+Shift+9' } },
    'no-key': { description: 'No shortcut' },
    'bad-key': { suggested_key: { default: 'Shift+X' } },
    'junk': null,
  },
};
const list = X.commandsOf(manifest, W);
check('commandsOf: every object command is listed, with its key text and description', same(list.map((c) => c.name), ['toggle', '_execute_action', 'no-key', 'bad-key']) && list[0].shortcut === 'Alt+Shift+D' && list[0].description === 'Toggle' && list[2].shortcut === '' && list[1].description === '', JSON.stringify(list));
check('commandsOf: only a usable key has a spec; Ctrl+Shift+9 is tab 9 for Lumen, so _execute_action has none and getAll says empty', Boolean(list[0].spec) && list[1].spec === null && list[1].shortcut === '' && list[2].spec === null && list[3].spec === null);
check('commandsOf: no commands, or none in the manifest, gives an empty list; hasCommands tells them apart', same(X.commandsOf({}, W), []) && same(X.commandsOf(null, W), []) && X.hasCommands(manifest) && !X.hasCommands({}) && !X.hasCommands({ commands: {} }) && !X.hasCommands(undefined));
check('_execute_action and its older names open the popup', ['_execute_action', '_execute_browser_action', '_execute_page_action'].every((n) => X.EXECUTE.has(n)) && !X.EXECUTE.has('toggle'));

// Lumen's keys are left unassigned (a key it uses, whatever Shift does), as Chrome does for its own
const R = (text, platform = W) => X.reserved(X.parseShortcut(text, platform), platform);
check('reserved: Bitwarden Ctrl+Shift+Y / L / 9 and Linux Ctrl+Shift+U are Lumen keys', ['Ctrl+Shift+Y', 'Ctrl+Shift+L', 'Ctrl+Shift+9', 'Ctrl+Shift+U'].every((k) => R(k)));
check('reserved: Ctrl+T, Ctrl+Shift+T, Ctrl+W, Ctrl+Shift+Space, Ctrl+Shift+C, Ctrl+Tab, Ctrl+Comma, Ctrl+Shift+V', ['Ctrl+T', 'Ctrl+Shift+T', 'Ctrl+W', 'Ctrl+Shift+Space', 'Ctrl+Shift+C', 'Ctrl+PageDown', 'Ctrl+Comma', 'Ctrl+Shift+V'].every((k) => R(k)));
check('reserved: Alt+Left / Right, Alt+D (not on macOS), F5, Alt+F12', R('Alt+Left') && R('Alt+Right') && R('Alt+D') && !R('Alt+Shift+D') && !R('Alt+D', M) && R('Ctrl+F5') && R('Alt+F12'));
check('free: Dark Reader Alt+Shift+D and Alt+Shift+A, Alt+Shift+9, Ctrl+Up, Ctrl+Period, Alt+F2', ['Alt+Shift+D', 'Alt+Shift+A', 'Alt+Shift+9', 'Ctrl+Up', 'Ctrl+Period', 'Alt+F2'].every((k) => !R(k)));
check('reserved on macOS: Command with a letter (Cmd+Q, M, Z, Shift+Cmd+Y), Cmd+Alt+I; free: MacCtrl+Y', ['Command+Q', 'Command+M', 'Command+Z', 'Ctrl+Shift+Y', 'Command+Alt+I'].every((k) => R(k, M)) && !R('MacCtrl+Y', M) && !R('Alt+Shift+9', M));
check('reserved: nothing is reserved when there is no spec', X.reserved(null) === false);

process.exit(failures ? 1 : 0);
