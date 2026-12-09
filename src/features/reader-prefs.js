// Reader mode's reading choices (the Aa popover in renderer/reader.html): the setting `readerPrefs`.
// Plain data and checks, no Electron, so Settings' validation, the reader page's hand-off and the unit test share one list.
const FONTS = ['serif', 'sans', 'mono'];
const SIZES = [0, 1, 2, 3, 4]; // five steps, 2 is today's 19 px; renderer/reader.css maps each to a size
const WIDTHS = ['narrow', 'medium', 'wide'];
const THEMES = ['app', 'light', 'sepia', 'dark']; // app: follows Lumen's own light or dark
const RATES = [0.75, 1, 1.25, 1.5, 2]; // Listen: speech speed

const DEFAULTS = { font: 'serif', size: 2, width: 'medium', theme: 'app', voice: '', rate: 1 };

const oneOf = (value, list, fallback) => (list.includes(value) ? value : fallback);

// Any stored value -> a complete, valid object. Unknown keys are dropped; a bad field falls back to its default,
// so a hand-edited settings.json never breaks the reader.
function clean(value) {
  const v = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return {
    font: oneOf(v.font, FONTS, DEFAULTS.font),
    size: oneOf(v.size, SIZES, DEFAULTS.size),
    width: oneOf(v.width, WIDTHS, DEFAULTS.width),
    theme: oneOf(v.theme, THEMES, DEFAULTS.theme),
    voice: typeof v.voice === 'string' && v.voice.length <= 200 ? v.voice : DEFAULTS.voice,
    rate: oneOf(Number(v.rate), RATES, DEFAULTS.rate),
  };
}

module.exports = { FONTS, SIZES, WIDTHS, THEMES, RATES, DEFAULTS, clean };
