// chrome.commands: the keyboard shortcuts an extension's manifest asks for (Bitwarden's autofill, Dark Reader's toggle, uBlock Origin's
// picker). electron-chrome-extensions lists the commands but never fires them, so this reads each extension's `commands`, matches the
// keys the tab (or Lumen's window) receives, and sends `chrome.commands.onCommand` through the library's event router. The special
// `_execute_action` / `_execute_browser_action` / `_execute_page_action` open the extension's popup, or send its click.
//
// Lumen's own shortcuts come first: main.js asks only for a key handleShortcut left alone (event.defaultPrevented is false), so an
// extension that asks for Ctrl+T never gets it. Loaded the first time an extension with commands loads (main.js setupExtensions); nothing
// here runs at start-up otherwise. No settings, no files: the keys are the manifest's.
const { shortcutKey } = require('./shortcut-mod');

const PLATFORM_KEY = { win32: 'windows', darwin: 'mac', linux: 'linux' };
const EXECUTE = new Set(['_execute_action', '_execute_browser_action', '_execute_page_action']);
const NAMED = { comma: ',', period: '.', space: ' ', up: 'arrowup', down: 'arrowdown', left: 'arrowleft', right: 'arrowright', pageup: 'pageup', pagedown: 'pagedown', home: 'home', end: 'end', insert: 'insert', delete: 'delete' };

// "Ctrl+Shift+Y" for one platform as { key, ctrl, alt, shift, meta }, or null when Chrome would refuse it (no Ctrl / Alt / Command, an
// unknown key, the wrong platform's modifier). On macOS "Ctrl" means Command and "MacCtrl" the Control key; elsewhere "Command" and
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
  const last = parts[parts.length - 1].toLowerCase();
  if (NAMED[last]) spec.key = NAMED[last];
  else if (/^[a-z0-9]$/.test(last)) spec.key = last;
  else if (/^f([1-9]|1[0-2])$/.test(last)) spec.key = last;
  else return null;
  return spec;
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

// The commands of one manifest: [{ name, description, shortcut (as the manifest wrote it, '' if none for this platform), spec }].
// `spec` is null for a command with no usable key (listed in getAll, never fired by a key).
function commandsOf(manifest, platform = process.platform) {
  const out = [];
  const list = manifest && typeof manifest.commands === 'object' && manifest.commands ? manifest.commands : {};
  for (const [name, details] of Object.entries(list)) {
    if (!details || typeof details !== 'object') continue;
    const shortcut = suggested(details, platform);
    out.push({ name, description: typeof details.description === 'string' ? details.description : '', shortcut, spec: parseShortcut(shortcut, platform) });
  }
  return out;
}

// deps: { ses, extensions () -> the ElectronChromeExtensions instance, platform? }
function create(deps) {
  const platform = deps.platform || process.platform;
  const ses = deps.ses;
  const byExtension = new Map(); // extension id -> commandsOf(...)
  const set = (ext) => {
    const list = commandsOf(ext.manifest, platform);
    if (list.length) byExtension.set(ext.id, list); else byExtension.delete(ext.id);
  };
  for (const ext of ses.extensions.getAllExtensions()) set(ext);
  ses.extensions.on('extension-loaded', (_e, ext) => set(ext));
  ses.extensions.on('extension-unloaded', (_e, ext) => byExtension.delete(ext.id));

  // chrome.commands.getAll with the real keys (the library answered with an empty shortcut for every command).
  deps.extensions().ctx.router.handle('commands.getAll', ({ extension }) => (byExtension.get(extension.id) || []).map(({ name, description, shortcut }) => ({ name, description, shortcut })));

  function fire(wc, extId, name) {
    const ext = deps.extensions();
    if (EXECUTE.has(name)) {
      const win = ext.ctx.store.tabToWindow.get(wc) || null;
      const [width] = win && !win.isDestroyed() ? win.getSize() : [1000];
      ext.api.browserAction.activateClick({ eventType: 'click', extensionId: extId, tabId: wc.id, anchorRect: { x: Math.max(0, width - 64), y: 0, width: 64, height: 64 } });
      return;
    }
    let tab;
    try { tab = ext.api.tabs.getTabDetails(wc); } catch { tab = undefined; }
    ext.ctx.router.sendEvent(extId, 'commands.onCommand', name, tab);
  }

  // True when an extension's command took the key. `wc` is the tab the command is for (the one in front).
  function handleKey(wc, input) {
    if (!byExtension.size || !wc || wc.isDestroyed() || !input || input.type !== 'keyDown') return false;
    for (const [extId, list] of byExtension) {
      if (!ses.extensions.getExtension(extId)) continue;
      const hit = list.find((c) => c.spec && matches(input, c.spec, platform));
      if (!hit) continue;
      try { fire(wc, extId, hit.name); } catch (err) { console.error('[lumen] extension command failed:', err?.message || err); }
      return true;
    }
    return false;
  }

  return { handleKey, has: () => byExtension.size > 0 };
}

const hasCommands = (manifest) => Boolean(manifest && manifest.commands && typeof manifest.commands === 'object' && Object.keys(manifest.commands).length);

module.exports = { parseShortcut, suggested, matches, commandsOf, hasCommands, create, EXECUTE };
