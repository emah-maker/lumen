// chrome.commands: the keyboard shortcuts an extension's manifest asks for (Dark Reader's toggle, uBlock Origin's picker). electron-chrome-
// extensions lists the commands but never fires them, so this reads each extension's `commands`, matches the keys the tab (or Lumen's
// window) receives, and sends `chrome.commands.onCommand` through the library's event router. The special `_execute_action` /
// `_execute_browser_action` / `_execute_page_action` open the extension's popup (anchored to its toolbar button), or send its click.
//
// Lumen's keys are never an extension's. A key Lumen (or the page, or the OS) uses is left unassigned, as Chrome does for its own: getAll
// reports '' for it and no press reaches the extension (reserved() below; Ctrl/Cmd with a letter or digit is nearly all Lumen's, and Shift does
// not free a key: Lumen's Ctrl+9 reads Ctrl+Shift+9 too). main.js decides who may hear a key: a research tab hears none, and a tab's own
// session's extensions are the ones that run (an account tab has its own copy). A command marked "global" works only while Lumen is in
// front. Loaded the first time an extension with commands loads (main.js setupExtensions); nothing here runs at start-up otherwise. No
// settings, no files.
const { shortcutKey } = require('./shortcut-mod');

const PLATFORM_KEY = { win32: 'windows', darwin: 'mac', linux: 'linux' };
const EXECUTE = new Set(['_execute_action', '_execute_browser_action', '_execute_page_action']);
const NAMED = { comma: ',', period: '.', space: ' ', up: 'arrowup', down: 'arrowdown', left: 'arrowleft', right: 'arrowright', pageup: 'pageup', pagedown: 'pagedown', home: 'home', end: 'end', insert: 'insert', delete: 'delete' };

// "Ctrl+Shift+Y" for one platform as { key, ctrl, alt, shift, meta }, or null when Chrome would refuse it (no Ctrl / Alt / Command, Ctrl+Alt,
// an unknown key, the wrong platform's modifier). On macOS "Ctrl" means Command and "MacCtrl" the Control key; elsewhere "Command" and
// "MacCtrl" are not keys at all.
function parseShortcut(text, platform = process.platform) {
  if (typeof text !== 'string') return null;
  const parts = text.split('+').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const mac = platform === 'darwin';
  const spec = { key: '', ctrl: false, alt: false, shift: false, meta: false };
  const names = parts.slice(0, -1).map((p) => p.toLowerCase());
  for (const m of names) {
    if (m === 'ctrl') { if (mac) spec.meta = true; else spec.ctrl = true; }
    else if (m === 'alt') spec.alt = true;
    else if (m === 'shift') spec.shift = true;
    else if (m === 'command' && mac) spec.meta = true;
    else if (m === 'macctrl' && mac) spec.ctrl = true;
    else return null;
  }
  if (!(spec.ctrl || spec.alt || spec.meta)) return null; // (Shift alone is not enough)
  if (spec.ctrl && spec.alt) return null; // (Ctrl+Alt is AltGr on many layouts: Chrome refuses it too)
  const last = parts[parts.length - 1].toLowerCase();
  if (NAMED[last]) spec.key = NAMED[last];
  else if (/^[a-z0-9]$/.test(last)) spec.key = last;
  else if (/^f([1-9]|1[0-2])$/.test(last)) spec.key = last;
  else return null;
  return spec;
}

// Keys that are Lumen's, the page's or the OS's, whatever else is held. With Ctrl (Cmd on macOS): every letter and digit (Lumen's own take
// almost all of them: Save, Print, Find, Bookmark, Sidebar, the tab keys; the Edit and macOS app menus the rest: Cmd+Q, M, H, Z, X, C, V),
// the zoom and punctuation keys, Page Up / Down, Delete, Backspace and Space (Ctrl+Shift+Space). The function keys Lumen uses, with any
// modifier. Left free: Alt with a letter, digit or arrow (Dark Reader's Alt+Shift+D), Ctrl with arrows, Home, End, Insert, a period, F1 and F2.
const MOD_KEYS = /^([a-z0-9]|tab|pageup|pagedown|delete|backspace| |,|=|-|\+|_|\[|\]|\/|\?)$/;
const FKEYS = new Set(['f3', 'f4', 'f5', 'f6', 'f11', 'f12']); // find next, close tab, reload, address bar, full screen, dev tools (Alt+F4 is the OS's)
function reserved(spec, platform = process.platform) {
  if (!spec) return false;
  const mac = platform === 'darwin';
  const mod = mac ? spec.meta : spec.ctrl; // (the Control key on macOS is the text-editing key, left to pages)
  if (mod && MOD_KEYS.test(spec.key)) return true;
  if (FKEYS.has(spec.key)) return true;
  if (spec.alt && !mod) {
    if (spec.key === 'arrowleft' || spec.key === 'arrowright' || spec.key === 'home' || spec.key === ' ') return true; // back, forward, the chat page's Home, the window menu
    if (!mac && spec.key === 'd' && !spec.shift) return true; // the address bar (Alt+Shift+D is free)
  }
  return false;
}

// The shortcut a manifest command asks for on this platform ("windows", "mac", "linux", "chromeos", else "default"), as text.
function suggested(command, platform = process.platform) {
  const key = command && command.suggested_key;
  if (typeof key === 'string') return key;
  if (!key || typeof key !== 'object') return '';
  const own = key[PLATFORM_KEY[platform]];
  return typeof own === 'string' ? own : typeof key.default === 'string' ? key.default : '';
}

// What a key press means as a letter/digit/punctuation name: the physical key for letters and digits (Shift turns 9 into "(" and a Greek
// layout turns W into ω; the shortcut means the key), else Lumen's own reading (shortcut-mod.js).
function pressedKey(input) {
  const code = String(input.code || '');
  const m = /^Key([A-Z])$/.exec(code) || /^Digit([0-9])$/.exec(code);
  if (m) return m[1].toLowerCase();
  if (code === 'Comma') return ',';
  if (code === 'Period') return '.';
  return shortcutKey(input);
}

function matches(input, spec, platform = process.platform) {
  if (!input || input.type !== 'keyDown' || input.isAutoRepeat || !spec) return false;
  const mac = platform === 'darwin';
  const ctrl = Boolean(input.control);
  const meta = Boolean(input.meta);
  // Windows / Linux: the Windows key is not Ctrl. macOS: Control and Command are different keys.
  if (mac ? (ctrl !== spec.ctrl || meta !== spec.meta) : (ctrl !== spec.ctrl || meta)) return false;
  return Boolean(input.alt) === spec.alt && Boolean(input.shift) === spec.shift && pressedKey(input) === spec.key;
}

// The commands of one manifest: [{ name, description, shortcut, spec }]. A key that is Lumen's, or that Chrome would refuse, is left
// unassigned: shortcut '' and spec null (listed in getAll, never fired by a key).
function commandsOf(manifest, platform = process.platform) {
  const out = [];
  const list = manifest && typeof manifest.commands === 'object' && manifest.commands ? manifest.commands : {};
  for (const [name, details] of Object.entries(list)) {
    if (!details || typeof details !== 'object') continue;
    const text = suggested(details, platform);
    const parsed = parseShortcut(text, platform);
    const spec = parsed && !reserved(parsed, platform) ? parsed : null;
    out.push({ name, description: typeof details.description === 'string' ? details.description : '', shortcut: spec ? text : '', spec });
  }
  return out;
}

// deps: { extensions () -> the profile's ElectronChromeExtensions, anchor (wc, extensionId) -> Promise<{ x, y, width, height, alignment } | null> (the
// extension's toolbar button, or the puzzle button; main.js asks the UI), platform? }
function create(deps) {
  const platform = deps.platform || process.platform;
  const states = new WeakMap(); // an extensions instance (the profile's, each account's) -> { byExtension }
  const stateOf = (inst) => {
    let st = states.get(inst);
    if (st) return st;
    st = { byExtension: new Map() }; // extension id -> commandsOf(...)
    states.set(inst, st);
    const sx = inst.ctx.session.extensions;
    const set = (ext) => {
      const list = commandsOf(ext.manifest, platform);
      if (list.length) st.byExtension.set(ext.id, list); else st.byExtension.delete(ext.id);
    };
    for (const ext of sx.getAllExtensions()) set(ext);
    sx.on('extension-loaded', (_e, ext) => set(ext));
    sx.on('extension-unloaded', (_e, ext) => st.byExtension.delete(ext.id));
    // chrome.commands.getAll with the real keys (the library answered with an empty shortcut for every command).
    inst.ctx.router.handle('commands.getAll', ({ extension }) => (st.byExtension.get(extension.id) || []).map(({ name, description, shortcut }) => ({ name, description, shortcut })));
    return st;
  };
  stateOf(deps.extensions());

  async function fire(inst, wc, extId, name) {
    if (EXECUTE.has(name)) {
      const win = inst.ctx.store.tabToWindow.get(wc) || null;
      const [width] = win && !win.isDestroyed() ? win.getSize() : [1000];
      const found = await Promise.resolve(deps.anchor?.(wc, extId)).catch(() => null); // the button's rect and the list's alignment, as a click on it passes them
      const { alignment, ...rect } = found || {};
      const anchorRect = found ? rect : { x: Math.max(0, width - 64), y: 0, width: 64, height: 64 };
      inst.api.browserAction.activateClick({ eventType: 'click', extensionId: extId, tabId: wc.id, anchorRect, alignment });
      return;
    }
    let tab;
    try { tab = inst.api.tabs.getTabDetails(wc); } catch { tab = undefined; }
    inst.ctx.router.sendEvent(extId, 'commands.onCommand', name, tab);
  }

  // True when an extension's command took the key. `inst` is the extensions instance of the tab's own session (null: none, so false), `wc`
  // the tab in front. The caller has already ruled out tabs extensions never see (research tabs).
  function handleKey(inst, wc, input) {
    if (!inst || !wc || wc.isDestroyed() || !input || input.type !== 'keyDown') return false;
    const { byExtension } = stateOf(inst);
    if (!byExtension.size) return false;
    for (const [extId, list] of byExtension) {
      if (!inst.ctx.session.extensions.getExtension(extId)) continue;
      const hit = list.find((c) => c.spec && matches(input, c.spec, platform));
      if (!hit) continue;
      fire(inst, wc, extId, hit.name).catch((err) => console.error('[lumen] extension command failed:', err?.message || err));
      return true;
    }
    return false;
  }

  return { handleKey };
}

const hasCommands = (manifest) => Boolean(manifest && manifest.commands && typeof manifest.commands === 'object' && Object.keys(manifest.commands).length);

module.exports = { parseShortcut, reserved, suggested, matches, commandsOf, hasCommands, create, EXECUTE };
