// Reasoning effort per AI: the one place that knows which levels each engine or provider takes and how each is passed.
// Settings → AI → "AI providers" keeps one choice per provider in the `aiEffort` setting ({ claudecode: 'high', openai: 'low', … }).
// '' (or no entry) means "the provider's own default": nothing is passed and nothing changes. Pure: no I/O.
//
// How each one takes it (flag names checked offline against `--help`, no model call made):
//   claudecode   claude --effort <low|medium|high|xhigh|max>                        (claude 2.1.288)
//   grokbuild    grok --reasoning-effort <level> (alias --effort); the help names no list, the common three are offered (grok 1.0.46)
//   antigravity  agy --effort <low|medium|high|xhigh|max>                           (agy 1.2.16)
//   codex        codex exec -c model_reasoning_effort=<level>; `codex debug models` lists low..max per model (codex-cli 0.160.0)
//   anthropic    output_config.effort on the Messages API (only models Lumen already sends an effort to)
//   openai       reasoning_effort on Chat Completions (reasoning models: o-series, gpt-5)
//   xai          reasoning_effort (grok-3-mini only: the other Grok models reject it)
//   gemini       reasoning_effort on the OpenAI-compatible endpoint (Gemini 2.5 and newer)
//   openrouter   reasoning: { effort } (a model that doesn't reason ignores it)

const LEVELS = {
  claudecode: ['low', 'medium', 'high', 'xhigh', 'max'],
  grokbuild: ['low', 'medium', 'high'],
  antigravity: ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['low', 'medium', 'high', 'xhigh', 'max'],
  anthropic: ['low', 'medium', 'high'],
  openai: ['minimal', 'low', 'medium', 'high'],
  xai: ['low', 'high'],
  gemini: ['low', 'medium', 'high'],
  openrouter: ['low', 'medium', 'high'],
};
const KEYS = Object.keys(LEVELS);

// A saved value for one provider, or '' when it is not one of that provider's levels.
const clean = (key, value) => (LEVELS[key] && LEVELS[key].includes(String(value || '').toLowerCase()) ? String(value).toLowerCase() : '');

// The whole setting from anything a settings file or page could hold: { key: level } with only valid, non-default entries.
function cleanAll(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  for (const key of KEYS) { const v = clean(key, value[key]); if (v) out[key] = v; }
  return out;
}

// [anthropic] Models whose requests Lumen already sends an effort to (agent.js MODELS[id].effort) take the choice.
const API_MODELS = {
  openai: /^(o\d|gpt-5)/i,
  xai: /grok-3-mini/i,
  gemini: /^gemini-(2\.5|[3-9])/i,
};

// The extra fields for a Chat Completions request on `provider` / `model` (the bare id), or {} when nothing applies.
function chatParams(provider, model, level) {
  const v = clean(provider, level);
  if (!v) return {};
  if (provider === 'openrouter') return { reasoning: { effort: v } };
  const only = API_MODELS[provider];
  return only && only.test(String(model || '')) ? { reasoning_effort: v } : {};
}

// The effort for a Messages API request: only for a model that already carries one (agent.js MODELS[id].effort); else null.
const anthropicEffort = (level, modelHasEffort) => (modelHasEffort ? clean('anthropic', level) || null : null);

// The argv for each CLI ([] for the default).
function cliArgs(engine, level) {
  const v = clean(engine, level);
  if (!v) return [];
  if (engine === 'claudecode' || engine === 'antigravity') return ['--effort', v];
  if (engine === 'grokbuild') return ['--reasoning-effort', v];
  if (engine === 'codex') return ['-c', `model_reasoning_effort=${v}`]; // not valid TOML on its own: Codex then takes the text as it is (codex exec --help), and there is no quote for a .cmd shim to mangle
  return [];
}

// ---- Per chat (the composer's model menu) ----
// A chat can carry its own level (messages.settings.effort). Absent = Auto: the Settings choice for that AI above, or the AI's own default.
const ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const cleanChat = (value) => (ORDER.includes(String(value || '').toLowerCase()) ? String(value).toLowerCase() : '');

// The settings key (LEVELS) for a model id as the picker knows it ('claudecode:default', 'openai:gpt-5', a bare Claude id), or '' for
// one with no effort control (Auto, local models, anything unknown).
function keyOfModel(id) {
  const s = String(id || '');
  if (!s || /^auto(:|$)/.test(s)) return '';
  const i = s.indexOf(':');
  if (i < 0) return 'anthropic';
  const key = s.slice(0, i);
  return LEVELS[key] ? key : '';
}

// The levels a model takes, lowest first ([] = hide the row). anthropicHasEffort: the Claude API model is one Lumen already sends an effort to.
function offered(id, { anthropicHasEffort = false } = {}) {
  const key = keyOfModel(id);
  if (!key) return [];
  if (key === 'anthropic') return anthropicHasEffort ? LEVELS.anthropic.slice() : [];
  const only = API_MODELS[key];
  if (only && !only.test(String(id).slice(String(id).indexOf(':') + 1))) return [];
  return LEVELS[key].slice();
}

// What a request carries for `key`: the chat's own level when set (clamped to the nearest level this AI takes, so "High" survives a
// switch to an AI whose top level is lower), else the Settings level. '' = send nothing.
function pick(key, chatLevel, settingsLevel) {
  const own = cleanChat(chatLevel);
  const levels = LEVELS[key];
  if (!own || !levels) return clean(key, settingsLevel);
  if (levels.includes(own)) return own;
  const at = ORDER.indexOf(own);
  let best = levels[0];
  for (const l of levels) if (Math.abs(ORDER.indexOf(l) - at) < Math.abs(ORDER.indexOf(best) - at)) best = l;
  return best;
}

// Short labels for the small segmented control (LABELS are the full names, kept for tooltips and screen readers).
const SHORT = { minimal: 'Min', low: 'Low', medium: 'Med', high: 'High', xhigh: 'XHigh', max: 'Max' };

const LABELS = { minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Maximum' };

// ---- [antigravity variants] `agy models` lists each effort as a model of its own ("gemini-3.8-flash-high\tGemini 3.8 Flash (High)"),
// so the picker shows one row per base model ('antigravity:gemini-3.8-flash') and the Effort row picks the variant. Parsed from the
// trailing level on the slug ("-high") or the display name ("(High)"), never from a list of today's models: agy's list changes.
const WORD = { minimal: 'minimal', low: 'low', medium: 'medium', med: 'medium', high: 'high', xhigh: 'xhigh', 'x-high': 'xhigh', 'x high': 'xhigh', 'extra high': 'xhigh', 'extra-high': 'xhigh', extrahigh: 'xhigh', max: 'max', maximum: 'max' };
const SLUG_LEVEL = /^(.+?)[-_](minimal|low|medium|med|high|x-?high|extra-?high|max|maximum)$/i;
const NAME_LEVEL = /^(.*\S)\s*\(\s*(minimal|low|medium|med|high|x[- ]?high|extra[- ]?high|max|maximum)\s*\)\s*$/i;
const levelWord = (w) => WORD[String(w || '').toLowerCase()] || '';
const slugify = (s) => String(s).toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '');

// One `agy models` entry as a variant: { base, level, baseName } or null when it names no level. A slug like "gemini-3-pro-max" whose
// display name is known and has no "(Max)" is a model of its own, not a variant. A level only in the name gives a base made from it.
function agyVariant(slug, name = '') {
  const s = String(slug || '');
  const n = NAME_LEVEL.exec(String(name || ''));
  const m = SLUG_LEVEL.exec(s);
  if (m && (n || !name)) return { base: m[1], level: levelWord(m[2]), baseName: n ? n[1] : '' };
  if (n && !m) return { base: slugify(n[1]), level: levelWord(n[2]), baseName: n[1] };
  return null;
}

// `agy models` (slugs and { slug: name }) by base model, in agy's order: [{ base, name, plain, slugs: [{ slug, level, name }] (lowest
// level first) }]. plain: a slug with no level that is the base itself. Two entries with the same base and level keep the first.
function agyGroups(models = [], names = {}) {
  const rows = [];
  const byBase = new Map();
  for (const slug of Array.isArray(models) ? models : []) {
    if (!slug || slug === 'default') continue;
    const v = agyVariant(slug, names[slug]);
    const base = v ? v.base : slug;
    let row = byBase.get(base);
    if (!row) { row = { base, name: '', slugs: [], plain: null }; byBase.set(base, row); rows.push(row); }
    if (!v) { row.plain ||= slug; continue; }
    if (!row.slugs.some((x) => x.level === v.level)) row.slugs.push({ slug, level: v.level, name: names[slug] || '' });
    if (!row.name && v.baseName) row.name = v.baseName;
  }
  for (const row of rows) row.slugs.sort((a, b) => ORDER.indexOf(a.level) - ORDER.indexOf(b.level));
  return rows;
}
// A base with two or more levels is one picker row ('antigravity:<base>') whose Effort row picks the level. A model with one
// variant only ("GPT-OSS 120B (Medium)") stays a row of its own under its exact slug, with no Effort row.
const isGrouped = (row) => Boolean(row && row.slugs.length >= 2);

// The nearest of `levels` to `want` (ties go to the higher one).
function nearest(levels, want) {
  const at = ORDER.indexOf(want);
  let best = levels[0];
  for (const l of levels) { const d = Math.abs(ORDER.indexOf(l) - at); const bd = Math.abs(ORDER.indexOf(best) - at); if (d < bd || (d === bd && ORDER.indexOf(l) > ORDER.indexOf(best))) best = l; }
  return best;
}
const slugAt = (row, want) => { const l = nearest(row.slugs.map((x) => x.level), want); return row.slugs.find((x) => x.level === l).slug; };
// With the Effort row on Auto (and no Settings level), a grouped model runs its Medium (or the level nearest it).
const AGY_DEFAULT_LEVEL = 'medium';

// The last list `agy models` gave (antigravity.js status() keeps it here), used when no list is passed.
const agyKnown = { models: null, names: {} };
function agyRemember(models, names) { if (Array.isArray(models) && models.length) { agyKnown.models = models.slice(); agyKnown.names = { ...(names || {}) }; } }

// What one Antigravity run is given for the chat's pick (the bare part after 'antigravity:') and level (effortFor's result):
// { model: an `agy models` slug or 'default', effort: what --effort gets }. A grouped model's level picks its variant (the nearest
// level it has) and no --effort is added: the slug carries it. On Auto with no level, a base agy also lists bare runs bare. Any other
// slug agy lists (a model with no levels, a pick saved before grouping) runs as it is, and so does anything while no list is known.
// Only agy's own default model takes --effort, as before.
function agyResolve(pickId, level, models = agyKnown.models, names = agyKnown.names) {
  const id = String(pickId || '') || 'default';
  if (id === 'default') return { model: 'default', effort: clean('antigravity', level) };
  const list = Array.isArray(models) ? models : [];
  const rows = agyGroups(list, names);
  const lv = cleanChat(level);
  const row = rows.find((r) => r.base === id && isGrouped(r));
  if (row) return { model: !lv && row.plain ? row.plain : slugAt(row, lv || AGY_DEFAULT_LEVEL), effort: '' };
  if (!list.length || list.includes(id)) return { model: id, effort: '' };
  // A variant agy no longer lists, of a model it still lists levels of: that model's nearest level.
  const v = agyVariant(id);
  const now = v && rows.find((r) => r.base === v.base && r.slugs.length);
  if (now) return { model: slugAt(now, v.level), effort: '' };
  // A base agy doesn't list at all: the slug agy's variants would have ("-medium"), rather than a name agy is sure to refuse.
  return { model: v ? id : `${id}-${lv || AGY_DEFAULT_LEVEL}`, effort: '' };
}

// A pick saved before grouping ('antigravity:gemini-4-hydrogen-high') as { model: 'antigravity:gemini-4-hydrogen', level: 'high' },
// or null when it is not one (or agy's list is not known yet: nothing moves until it is, and such a pick still runs as it is).
function agyLegacy(modelId, models = agyKnown.models, names = agyKnown.names) {
  const m = /^antigravity:(.+)$/.exec(String(modelId || ''));
  if (!m || m[1] === 'default' || m[1] === 'auto' || !Array.isArray(models) || !models.length) return null;
  const slug = m[1];
  const rows = agyGroups(models, names).filter(isGrouped);
  if (rows.some((r) => r.base === slug)) return null; // already a grouped row's id
  const listed = rows.find((r) => r.slugs.some((x) => x.slug === slug));
  if (listed) return { model: `antigravity:${listed.base}`, level: listed.slugs.find((x) => x.slug === slug).level };
  if (models.includes(slug)) return null;
  const v = agyVariant(slug); // (a level agy no longer lists: kept, the run takes the nearest one)
  const now = v && rows.find((r) => r.base === v.base);
  return now ? { model: `antigravity:${now.base}`, level: v.level } : null;
}

// A saved chat's settings on a pre-grouping variant move to its base model with the variant's level as the chat's own effort
// (the same model runs as before), and its conversation's model with it (agyVariant: the slug that conversation runs on, so it
// goes on). true when anything changed.
function agyMigrateChat(settings, models = agyKnown.models, names = agyKnown.names) {
  if (!settings || typeof settings !== 'object') return false;
  let changed = false;
  for (const key of ['model', 'fallbackFrom', 'autoFrom']) {
    const old = agyLegacy(settings[key], models, names);
    if (!old) continue;
    settings[key] = old.model;
    if (key === 'model' || !settings.effort) settings.effort = old.level;
    changed = true;
  }
  const conv = agyLegacy(settings.agyModel, models, names);
  if (conv) { if (!settings.agyVariant) settings.agyVariant = settings.agyModel.slice('antigravity:'.length); settings.agyModel = conv.model; changed = true; }
  return changed;
}

// The picker rows for agy's list: [{ id (the bare part after 'antigravity:'), name, levels }] in agy's order. levels: [] for a row
// with no Effort row. A grouped base's name is its display name without the level ("Gemini 4 Hydrogen"), '' when agy gave none.
function agyPickerRows(models = [], names = {}) {
  const out = [];
  for (const row of agyGroups(models, names)) {
    if (isGrouped(row)) { out.push({ id: row.base, name: row.name, levels: row.slugs.map((x) => x.level) }); continue; }
    if (row.plain) out.push({ id: row.plain, name: names[row.plain] || '', levels: [] });
    for (const x of row.slugs) out.push({ id: x.slug, name: x.name, levels: [] });
  }
  return out;
}

module.exports = { LEVELS, KEYS, LABELS, SHORT, ORDER, cleanChat, keyOfModel, offered, pick, clean, cleanAll, chatParams, anthropicEffort, cliArgs, agyVariant, agyGroups, agyResolve, agyLegacy, agyMigrateChat, agyPickerRows, agyRemember, agyKnown, AGY_DEFAULT_LEVEL };
