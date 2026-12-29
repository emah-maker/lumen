// "Auto" model: Lumen chooses the model for each request instead of the user pinning one. Pure and local: no
// Electron, no network, no extra model call, and nothing about a page is read or logged here. main.js builds the
// picker's option list, agent.js and the background features hand this module what a request looks like, and ask
// it which of the options should answer (route), what to try when that one fails (escalate) and what to call it
// (the decision's label and reason).
//
//   pick id           'auto' is the one picker id (first in every picker). It is never sent to a provider or a CLI:
//                     it is turned into a concrete option id ('claudecode:sonnet', 'openai:gpt-5-mini') per request.
//   tiers             every option has a capability tier: 'fast' (small, cheap, quick), 'balanced', 'strong'
//                     (flagship / reasoning). tierOf() reads it from the option (`tier`, set by an engine that
//                     knows better) or from its id ('haiku', 'mini', 'flash' -> fast; 'opus', 'pro', 'o3' -> strong).
//   need              what a request asks for (needFor): the task kind or how hard the prompt looks (the same scoring
//                     as features/model-route.js, which Claude Code's own default pick already used), raised by a
//                     /think or deep-research hint, a long conversation or a large attachment, and held down for
//                     a quick lookup, a summary, a translation or a classification.
//   candidates        options that are connected and signed in, not turned off for Auto (`exclude`), not cooling down
//                     after a usage limit or an outage (ai/fallback.js cooldowns), not refused for this account
//                     (denied: a plan that doesn't include the model), able to use tools when the request needs
//                     them, able to see images when it holds some, and able to hold the conversation.
//   choice            the candidate whose tier is nearest the need (a stronger model before a weaker one, which may
//                     not manage), staying with the provider already answering (a cache stays warm, the style stays
//                     the same) or the one the user was on before choosing Auto; then the cheaper, then the
//                     picker's own order. Deterministic: the same inputs always give the same answer.
//   escalate          a model that fails in a way a stronger one may not (the request is too long for it, it can't use
//                     tools) is replaced once by the next candidate: one with a larger context window when the
//                     request was too long, else a stronger tier, or the same tier on another model for an
//                     "not available on your plan" refusal.
//   provider Auto     "<provider>:auto" ('grokbuild:auto', 'openai:auto', 'claudecode:auto', ...): the same router limited to one
//                     provider's models (route's `scope`). A provider's group in the picker gets one when it has two or more models
//                     to choose between. The pick id is kept in the chat (autoFrom) like 'auto'; the model that answers is concrete.
//                     A provider turned off for Auto (Settings) is still used by its own Auto; a single model turned off is not.
//   native default    an engine's own 'default' row (Claude Code's, Grok Build's, Antigravity's) is left to the CLI
//                     when the engine lists no models to choose from: Auto then defers to what the CLI picks.

const fallback = require('./fallback');
const modelRoute = require('../features/model-route');

const AUTO = 'auto';
const TIERS = ['fast', 'balanced', 'strong'];
// Providers and engines that have an Auto of their own ("<key>:auto"), and how they are named in a reason ("Auto (Grok Build): ...").
const SCOPE_NAMES = { anthropic: 'Claude', claudecode: 'Claude Code', grokbuild: 'Grok Build', antigravity: 'Antigravity', codex: 'Codex', openai: 'OpenAI', xai: 'Grok', gemini: 'Gemini', openrouter: 'OpenRouter' };
const SCOPES = Object.keys(SCOPE_NAMES);
// What a pick id asks for: undefined (not an Auto pick), null (the global 'auto') or a provider key ('grokbuild:auto' -> 'grokbuild').
function scopeOf(id) {
  if (id === AUTO) return null;
  const m = /^([a-z][a-z0-9]*):auto$/.exec(String(id || ''));
  return m && SCOPES.includes(m[1]) ? m[1] : undefined;
}
const isAuto = (id) => scopeOf(id) !== undefined;
// An engine's own "Default" row that Settings > "Pick the model for me" turns into that engine's Auto: 'codex:default' -> 'codex'. Claude Code's
// Default is routed by features/model-route.js (claudeCodePlan); the API providers have no Default row (their own Auto is a row of its own).
const ownDefaultScope = (id) => (/^(codex|grokbuild|antigravity):default$/.exec(String(id || '')) || [])[1] || null;
const autoIdOf = (scope) => (scope ? `${scope}:auto` : AUTO);
const scopeName = (scope) => SCOPE_NAMES[scope] || scope;

// Task kinds a caller may name. Each is held to a tier ('chat' and 'agentic' are scored from the prompt).
const KIND_TIER = { quick: 'fast', lookup: 'fast', summary: 'fast', translation: 'fast', classification: 'fast', title: 'fast', code: 'balanced', reasoning: 'strong' };
const KINDS = ['chat', 'agentic', ...Object.keys(KIND_TIER)];

// ---------- what a model is ----------

const bareOf = (id) => String(id || '').replace(/^[a-z][a-z0-9]*:/, '').split('/').pop().toLowerCase();

// The tier of an option. An engine or provider that knows its own tiers sets `tier` on the option; otherwise it
// is read from the model's name, the way the vendors name their lines (Haiku/Sonnet/Opus, mini/base/pro, Flash/Pro).
function tierOf(option) {
  const id = typeof option === 'string' ? option : option?.id;
  if (option?.tier && TIERS.includes(option.tier)) return option.tier;
  const s = bareOf(id);
  if (!s || s === 'default' || s === 'auto') return 'balanced'; // an engine's own default: whatever the CLI picks, in the middle
  // The 2026 lines name their tiers with words of their own (docs/auto-model.md, Research): GPT-6 Luna / Sol / Astra, Gemini 3.7+ Flash.
  if (/(^|[-_. ])luna(?=$|[-_. ])/.test(s)) return 'fast';
  if (/(^|[-_. ])astra(?=$|[-_. ])/.test(s)) return 'strong';
  if (/(^|[-_. ])sol(?=$|[-_. ])/.test(s)) return 'balanced';
  if (/^gemini-3\.(?:[7-9]|\d{2,})-flash(?!-lite)/.test(s)) return 'balanced'; // Google positions Flash 3.7 and later for coding and multi-step agents
  if (/(^|[-_. ])(haiku|nano|lite|mini|flash|small|fast|instant|tiny|light|8b|7b|3b|1b)(?=$|[-_. ])/.test(s) && !/(^|[-_. ])pro(?=$|[-_. ])/.test(s)) {
    return /^o\d.*mini|^o\d.*-mini/.test(s) ? 'balanced' : 'fast'; // o3-mini / o4-mini reason: balanced, not fast
  }
  if (/(^|[-_. ])(opus|fable|ultra|max|pro|reasoner|reasoning|thinking|405b|large|heavy|xhigh)(?=$|[-_. ])/.test(s) && !/non-reasoning/.test(s)) return 'strong';
  if (/^o\d/.test(s)) return 'strong'; // o1, o3, o3-pro
  if (/^gpt-5(?:[.-]\d+)*(?:-(?:codex|chat))?$/.test(s) || /^gpt-5(?:\.\d+)?$/.test(s)) return 'strong'; // the GPT-5 flagship
  if (/^grok-4(?:[.-]\d+)*$/.test(s)) return 'strong';
  if (/(^|[-_. ])(sonnet|codex|medium|70b|turbo|chat)(?=$|[-_. ])/.test(s)) return 'balanced';
  return 'balanced';
}

// Cost class for a tie-break: the catalog's price per million input tokens when known, else the list price of the model families
// the vendors publish (docs/auto-model.md, Research: Anthropic 2026-10-06, OpenAI and xAI 2026-10-09), else by tier. The families matter
// between models of one tier: Opus 5.5 ($4) before Fable ($10), Sonnet ($2) before an unknown "balanced" model.
const LIST_PRICE = [[/fable|mythos/, 10], [/opus/, 4], [/sonnet/, 2], [/haiku/, 0.1], [/astra/, 10], [/(^|[-_. ])sol(?=$|[-_. ])/, 2], [/luna/, 0.1], [/gemini-3\.1-pro/, 2], [/flash-lite/, 0.25]];
function costOf(option) {
  if (Number.isFinite(option?.price) && option.price >= 0) return option.price;
  const bare = bareOf(typeof option === 'string' ? option : option?.id);
  const known = LIST_PRICE.find(([re]) => re.test(bare));
  if (known) return known[1];
  return { fast: 0.5, balanced: 3, strong: 15 }[tierOf(option)];
}

const providerOf = fallback.providerOf;

// ---------- what a request needs ----------

const TOOL_KINDS = new Set(['chat', 'agentic', 'code']);
const LONG_HISTORY_CHARS = 120_000; // a very long conversation is not left to the smallest model (Haiku 5.5 holds far more than it used to)
const HUGE_HISTORY_CHARS = 240_000;
const BIG_ATTACHMENT_CHARS = 80_000; // page text, a PDF, a pasted file: summarising it is no quick lookup

// The tier the request wants and what a model must be able to do for it.
// request: {
//   prompt, kind ('chat' by default), imageCount, tabCount, attachmentChars, historyChars, turns,
//   tools (boolean: tool use is needed; default for chat/agentic/code), hint ('think' | 'deep' | 'fast' | ''),
//   previousTier ('fast'|'balanced'|'strong': the last Auto turn of this chat), followUp tiers see model-route
// }
function needFor(request = {}) {
  const kind = KINDS.includes(request.kind) ? request.kind : 'chat';
  const imageCount = Math.max(0, Number(request.imageCount) || 0);
  const history = Math.max(0, Number(request.historyChars) || 0);
  const attachment = Math.max(0, Number(request.attachmentChars) || 0);
  const hint = String(request.hint || '').toLowerCase();
  const top = hint === 'think' || hint === 'deep' || hint === 'strong'; // asked for the strongest: among the strong, the most capable (not the cheapest)
  const tools = typeof request.tools === 'boolean' ? request.tools : TOOL_KINDS.has(kind);
  let tier;
  let why;
  let situation = kind; // what the request is (browsing, research, a rewrite, ...): the named kinds, or read from the prompt for a chat
  if (kind in KIND_TIER) {
    tier = KIND_TIER[kind];
    why = { quick: 'a quick lookup', lookup: 'a quick lookup', summary: 'a summary', translation: 'a translation', classification: 'a quick classification', title: 'a short title', code: 'code', reasoning: 'a hard problem' }[kind];
    if (kind === 'summary' && attachment > BIG_ATTACHMENT_CHARS) { tier = 'balanced'; why = 'a long summary'; }
  } else {
    const prev = TIERS.includes(request.previousTier) ? { light: 'light', balanced: 'standard', fast: 'light', strong: 'heavy' }[request.previousTier] : null;
    // The situation (browsing, research, a rewrite, an image, ...) sets a floor or ceiling on the scored tier (features/model-route.js).
    // A background task ('agentic') has nobody watching it: it is treated as browsing and never goes to the smallest model.
    const t = modelRoute.tierFor(request.prompt || '', { imageCount, tabCount: request.tabCount || 0, previous: prev ? { tier: prev, turns: Math.max(1, request.turns || 1), kind: request.previousKind } : null, pinned: false, page: request.page === true, unattended: kind === 'agentic', tools });
    tier = { light: 'fast', standard: 'balanced', heavy: 'strong' }[t.tier];
    situation = t.kind;
    why = t.why;
    if (attachment > BIG_ATTACHMENT_CHARS && tier === 'fast' && (situation === 'page' || situation === 'research')) { tier = 'balanced'; why = 'a long page'; } // reading a very long page is no quick lookup
    if (t.followUp && prev && tier === { light: 'fast', standard: 'balanced', heavy: 'strong' }[prev]) why = 'a follow-up';
  }
  // A CLI session already running (its prompt cache is warm) is not handed to a smaller model mid-way.
  if (TIERS.includes(request.floorTier) && TIERS.indexOf(request.floorTier) > TIERS.indexOf(tier) && !(hint === 'fast')) { tier = request.floorTier; why = 'a follow-up in this session'; }
  // The user's own hint wins over the guess: /think and deep research ask for the strongest model, "fast" for the quickest.
  if (hint === 'think' || hint === 'deep' || hint === 'strong') { tier = 'strong'; why = hint === 'deep' ? 'deep research' : 'extra thinking'; }
  else if (hint === 'fast' && kind !== 'reasoning') { tier = 'fast'; why = 'a quick answer'; }
  else {
    // A long conversation or a big attachment lifts the floor: the smallest model loses the thread.
    if (history + attachment > HUGE_HISTORY_CHARS && tier !== 'strong') { tier = 'strong'; why = 'a very long conversation'; }
    else if (history + attachment > LONG_HISTORY_CHARS && tier === 'fast') { tier = 'balanced'; why = 'a long conversation'; }
  }
  // agentic: tool use drives the answer (browsing, research, background tasks): a small model that is weak at it is passed over (route). longContext: the answer needs a lot of text held at once.
  const agentic = tools && (situation === 'browse' || situation === 'research' || situation === 'compare' || kind === 'agentic');
  return { tier, why, top, tools, vision: imageCount > 0, chars: history + attachment, kind, situation, agentic, longContext: situation === 'research' || (situation === 'page' && attachment > 20_000) };
}

// ---------- candidates ----------

// Models the request could go to. Never: a "more models" row, an engine signed out, a model the user turned off for
// Auto, one cooling down, one refused for this account, or one that can't do what the request needs.
// exclude: ids or provider keys ('openai', 'claudecode') the user turned off for Auto. denied: a Set of ids this account was refused.
function candidatesOf(options, need, { exclude = [], denied = null, cooldowns = null, at = Date.now(), allowEngines = true, scope = null } = {}) {
  const off = new Set((exclude || []).map(String));
  // (fallback.usable also drops chat-only models; whether tools are needed is this request's own question, asked below)
  const list = (options || []).filter((o) => o?.id && !isAuto(o.id) && !String(o.id).endsWith(':__more') && !o.more && o.signedIn !== false && !(o.badges || []).includes('sign in'));
  const onlyDefault = new Set(); // engines that list nothing but their own default
  for (const engine of ['claudecode', 'grokbuild', 'antigravity', 'codex']) {
    if (!list.some((o) => providerOf(o.id) === engine && !/:default$/.test(o.id))) onlyDefault.add(engine);
  }
  return list.filter((o) => {
    const p = providerOf(o.id);
    if (p === 'local') return false; // Auto never picks a model on this computer: its name says nothing about what it can do
    // (a provider turned off for Auto is still chosen by its own Auto: that is asking for it by name)
    if (off.has(o.id) || (off.has(p) && scope !== p) || (denied && denied.has(o.id)) || o.gated === true || o.available === false) return false;
    if (scope && p !== scope) return false;
    if (cooldowns?.cooling(o.id, at)) return false;
    const engine = fallback.isEngine(o.id);
    if (engine && !allowEngines) return false;
    // An engine's own default is the "defer to the CLI" choice: used only when the engine has no models to choose from.
    if (/:default$/.test(o.id) && engine && !onlyDefault.has(p)) return false;
    const caps = fallback.capsOf(o.id, options);
    if (need.vision && caps.vision === false) return false;
    if (need.tools && (o.badges || []).includes('chat only')) return false;
    if (!engine && caps.context > 0 && need.chars > fallback.contextChars(o.id, options)) return false;
    return true;
  });
}

// ---------- the choice ----------

const label = (option) => {
  if (!option) return 'Auto';
  const raw = option.name || option.label || bareOf(option.id);
  return `Auto · ${String(raw).replace(/^Claude Code · /, '').replace(/^Claude\s+/, '')}`;
};
const reasonOf = (name, why, scope = null) => `Auto${scope ? ` (${scopeName(scope)})` : ''}: ${name} for ${why}`;
const shortName = (option) => String(option?.name || option?.label || bareOf(option?.id)).replace(/^Claude Code · /, '').replace(/^Claude\s+/, '');

// How far a candidate's tier is from the need. Stronger than needed costs a little, weaker than needed costs more:
// a model that can't manage is worse than one that is only dearer.
const tierCost = (have, want) => { const d = TIERS.indexOf(have) - TIERS.indexOf(want); return d === 0 ? 0 : d > 0 ? 6 * d : 10 * -d; };

// What a situation asks of a model beyond its tier (a cost added to the candidate's score; lower is better).
//   agentic   tool use drives the answer (browsing, research, an unattended task). The smallest models of most families are weak at it: the
//             published computer-use numbers put Haiku 5.5 at 72.4% on OSWorld 2.1 against 48.9% for GPT-6 Luna (Anthropic's launch table, see
//             docs/auto-model.md), and no comparable figure exists for the other small models. So a small model that is not a Haiku counts as
//             one tier too weak: it still answers when it is all there is, but a balanced model of its own provider (or Haiku) is chosen first.
//   long      research and long pages keep a lot of text in view: among equals, the larger window wins (a small nudge, never a tier).
function fitCost(option, need, options) {
  let cost = 0;
  if (need.agentic && need.tier === 'fast' && tierOf(option) === 'fast' && !/haiku/.test(bareOf(option.id)) && !/:default$/.test(option.id)) cost += 8;
  if (need.longContext) {
    const window = fallback.capsOf(option.id, options).context;
    if (window > 0) cost -= Math.min(0.8, Math.log2(Math.max(1, window / 200_000)) / 4);
  }
  return cost;
}

// route({ options, request, ... }) -> { id, tier, need, why, label, reason, option, candidates } | { id: null, reason }
// last: the model the chat's previous Auto turn used: kept when it is still as good as any, so the answer doesn't flip
// between two models of one tier (and a CLI's session isn't restarted for nothing). options: the picker's list. prefer: provider keys to stay with, best first (the chat's last Auto provider, then the
// one the user was on before). previous: { id, tier } of the chat's last Auto turn.
function route({ options = [], request = {}, prefer = [], last = null, exclude = [], denied = null, cooldowns = null, at = Date.now(), allowEngines = true, scope = null, need = null } = {}) {
  need = need || needFor(request);
  let list = candidatesOf(options, need, { exclude, denied, cooldowns, at, allowEngines, scope });
  // Every candidate is cooling: Auto still answers, from the one whose cooldown ends first (a model that is really out of usage fails and
  // fails over as usual). A provider's own Auto keeps returning nothing here: routeOrFallBack hands that turn to another provider.
  if (!list.length && !scope && cooldowns) {
    const waiting = candidatesOf(options, need, { exclude, denied, cooldowns: null, at, allowEngines, scope });
    const soonest = Math.min(...waiting.map((o) => cooldowns.until(o.id, at)));
    list = waiting.filter((o) => cooldowns.until(o.id, at) === soonest);
  }
  if (!list.length) return { id: null, tier: need.tier, need, why: need.why, label: 'Auto', scope, reason: scope ? `Auto: no ${scopeName(scope)} model is available right now` : 'Auto: no model is available right now', candidates: [] };
  const home = (prefer || []).filter(Boolean);
  const score = (o, index) => {
    const p = providerOf(o.id);
    const at0 = home.indexOf(p);
    const stay = at0 === 0 ? 0 : at0 > 0 ? 2 : home.length ? 4 : 0;
    return tierCost(tierOf(o), need.tier) + stay + (o.id === last ? -1.5 : 0) + (need.top ? -1 : 1) * Math.min(0.9, Math.log10(1 + costOf(o)) / 10) + fitCost(o, need, options) + index / 10000;
  };
  const ranked = list.map((o, i) => ({ o, s: score(o, i) })).sort((a, b) => a.s - b.s).map((x) => x.o);
  const best = ranked[0];
  return { id: best.id, tier: tierOf(best), situation: need.situation, need, why: need.why, scope, label: label(best), reason: reasonOf(shortName(best), need.why, scope) + skippedNote(options, need, list, { exclude, denied, cooldowns, at, allowEngines, scope }), option: best, candidates: ranked.map((o) => o.id) };
}

// " (Claude Code skipped: out of usage)": the providers Auto left out only because they hit a usage limit (a cooldown that
// is a limit, not an outage), so the notice says why a model you might expect was not used. Empty when none was.
function skippedNote(options, need, list, args) {
  if (!args.cooldowns) return '';
  const kept = new Set(list.map((o) => o.id));
  const names = [];
  for (const o of candidatesOf(options, need, { ...args, cooldowns: null })) {
    if (kept.has(o.id) || args.cooldowns.entry?.(o.id, args.at)?.kind !== 'limit') continue;
    const name = scopeName(providerOf(o.id));
    if (!names.includes(name)) names.push(name);
  }
  return names.length ? ` (${names.join(', ')} skipped: out of usage)` : '';
}

// route() for a provider's own Auto, with the model fallback behind it: when none of that provider's models can answer (all out of
// usage, unreachable, not on the plan) and `fallbackOn` ("Switch models automatically" in Settings), it behaves like a picked model that
// ran out: the same vendor's other route first (`related`: ['xai'] for 'grokbuild'), then any connected model, said in the reason
// and marked `outOfScope`. `strict` (a background run on a CLI's own Auto, which can only use that CLI) never leaves the provider.
function routeOrFallBack(args = {}, { fallbackOn = false, strict = false, related = [] } = {}) {
  const decision = route(args);
  const scope = args.scope || null;
  if (decision.id || !scope || strict || !fallbackOn) return decision;
  // (the vendor's other route is tried as a whole first, like a picked model's stand-in: a tier mismatch does not send the turn elsewhere)
  let out = null;
  for (const p of related) { const d = route({ ...args, scope: p }); if (d.id) { out = d; break; } }
  out ||= route({ ...args, scope: null, prefer: [...related, ...(args.prefer || [])] });
  if (!out.id) return decision;
  return { ...out, scope, outOfScope: true, reason: `${scopeName(scope)} is unavailable right now, so Auto uses ${label(out.option).replace(/^Auto · /, '')}` };
}

// What to try when `current` failed in a way another model may get past. failure: { kind: 'context' | 'tools' | 'denied' | 'refused' | 'empty' | 'step' }.
// Returns the next route() decision (never `current`, never one already tried) or null when there is nothing better:
//   context  a larger context window (a model that holds what the request holds), else a stronger one
//   refused / empty a stronger tier
//   tools    a model that can use tools
//   denied   another model at the same tier (the account can't use this one); the id is remembered by the caller
//   step     the same step of the task failed twice (loop-guard.js StepFailures): the nearest stronger tier that has a free model, or null when there is none
function escalate({ options = [], current, failure = {}, request = {}, tried = [], prefer = [], exclude = [], denied = null, cooldowns = null, at = Date.now(), allowEngines = true, scope = null } = {}) {
  const kind = failure.kind || 'refused';
  const base = needFor(request);
  const here = (options || []).find((o) => o.id === current);
  const haveTier = here ? tierOf(here) : kind === 'step' ? tierOf(current) : base.tier;
  const skip = new Set([current, ...tried]);
  let need = { ...base };
  if (kind === 'context') need = { ...base, chars: Math.max(base.chars, Number(failure.chars) || 0) + 1 };
  if (kind === 'tools') need = { ...base, tools: true };
  if (kind === 'refused' || kind === 'empty') need = { ...base, tier: TIERS[Math.min(TIERS.length - 1, TIERS.indexOf(haveTier) + 1)] };
  if (kind === 'context') need.tier = TIERS[Math.min(TIERS.length - 1, TIERS.indexOf(haveTier) + 1)];
  if (kind === 'denied') need.tier = haveTier;
  if ((kind === 'refused' || kind === 'empty' || kind === 'step') && TIERS.indexOf(haveTier) === TIERS.length - 1) return null; // already the strongest
  if (kind === 'step') need = { ...base, tools: true };
  let list = candidatesOf(options, need, { exclude, denied, cooldowns, at, allowEngines, scope }).filter((o) => !skip.has(o.id));
  if (kind === 'step') { need.tier = TIERS.slice(TIERS.indexOf(haveTier) + 1).find((t) => list.some((o) => tierOf(o) === t)); list = list.filter((o) => tierOf(o) === need.tier); }
  // Context: a window larger than the failed model's, when both are known.
  const windowOf = (o) => fallback.capsOf(o.id, options).context;
  const had = windowOf(here || { id: current });
  const fit = kind === 'context' && had > 0 ? list.filter((o) => windowOf(o) === 0 || windowOf(o) > had) : list;
  const pool = fit.length ? fit : kind === 'context' ? [] : list;
  if (!pool.length) return null;
  const stronger = (kind === 'refused' || kind === 'empty' || kind === 'context') ? pool.filter((o) => TIERS.indexOf(tierOf(o)) > TIERS.indexOf(haveTier) || kind === 'context') : pool;
  const use = stronger.length ? stronger : pool;
  const decision = route({ options: use, request, prefer: [providerOf(current), ...prefer], exclude, denied, cooldowns, at, allowEngines, scope, need });
  if (!decision.id) return null;
  const why = { context: 'a longer conversation than the last model could take', tools: 'a model that can use tools', denied: 'a model your account can use', refused: 'a second try on a stronger model', empty: 'a second try on a stronger model', step: 'the same step failed twice' }[kind] || 'a second try';
  const name = shortName(decision.option);
  const reason = kind === 'step' ? `Auto${scope ? ` (${scopeName(scope)})` : ''}: moved up to ${name} because ${why}` : reasonOf(name, why, scope);
  return { ...decision, escalated: true, why, reason, label: label(decision.option) };
}

// What kind of failure an error is, for escalate(): 'context' (the request is too long for the model), 'tools' (the
// model takes no tools), 'denied' (the account can't use the model, e.g. a plan without it) or null (not one for a
// stronger model: a usage limit or an outage goes through ai/fallback.js instead).
const TOOLS = /does(?: not|n't) support (tool|function)|tools? (?:are |is )?not supported|no endpoints found that support tool|function calling is not (supported|enabled)/i;
const DENIED = /not available (for|on) your|does not exist or you do not have access|do(?:es)? not have access to (the )?model|model .{0,40}(is )?not (available|found|supported) (for|on|in) your (plan|account|subscription)|requires? (a )?(pro|max|plus|team|paid|higher)\b|upgrade your (plan|subscription)|not included in your (plan|subscription)|no access to (this )?model/i;
function failureOf(err) {
  const text = typeof err === 'string' ? err : [err?.message, err?.error?.message, err?.error?.error?.message].filter(Boolean).join(' ');
  const status = Number(err?.status ?? err?.statusCode) || null;
  if (fallback.isContextError(err)) return { kind: 'context' };
  if ((status === 400 || status === 404 || status === 422 || status === null) && TOOLS.test(text)) return { kind: 'tools' };
  if ((status === 403 || status === 404 || status === 400 || status === null) && DENIED.test(text)) return { kind: 'denied' };
  return null;
}

// Models this account was refused (for the rest of the session): Auto leaves them out, as a plan that doesn't
// include them would. `deny(id)` / `denied()` are kept in memory only, never saved.
function createDenied(ttlMs = 6 * 3600e3) {
  const map = new Map();
  return {
    add(id, at = Date.now()) { if (id) map.set(String(id), at + ttlMs); },
    set(at = Date.now()) { for (const [k, v] of map) if (v <= at) map.delete(k); return new Set(map.keys()); },
    clear() { map.clear(); },
  };
}

// A message that starts with /think, /deep or /fast asks Auto for the strongest or the quickest model for that
// message only. -> { hint, text } with the command taken off the text ('' hint when there is none). The command is
// removed whatever model is picked, so it never reaches a model as words.
const HINTS = { think: 'think', deep: 'deep', fast: 'fast' };
function hintOf(text) {
  const raw = String(text ?? '');
  const m = /^\s*\/(think|deep|fast)(?:\s+([\s\S]*))?$/i.exec(raw);
  if (!m) return { hint: '', text: raw };
  return { hint: HINTS[m[1].toLowerCase()], text: (m[2] || '').trim() };
}

// ---------- provider Auto ----------

// The models a provider's own Auto could choose between (ignoring what a request needs): connected, signed in, usable on this
// account, not an engine's own default (which stands for "let the CLI choose"). The picker offers the provider's Auto when
// there are two or more: with one there is nothing to choose.
function routableOf(options, scope, { exclude = [], denied = null } = {}) {
  const off = new Set((exclude || []).map(String));
  return (options || []).filter((o) => o?.id && !isAuto(o.id) && !o.more && !String(o.id).endsWith(':__more') && providerOf(o.id) === scope
    && o.signedIn !== false && !(o.badges || []).includes('sign in') && o.gated !== true && o.available !== false
    && !(fallback.isEngine(o.id) && /:default$/.test(o.id)) && !off.has(o.id) && !(denied && denied.has(o.id)));
}

// The picker's list with each provider's own Auto first in that provider's group. `pick`: the open chat's pick (its Auto row is kept
// even when the provider has since shrunk to one model, so the picker never shows nothing selected); `last`: the chat's latest
// decision ({ label, reason, scope }), shown on the row of the Auto the chat is on.
function withProviderAutos(options, { pick = null, last = null, exclude = [], describe = () => '', dedupe = false } = {}) {
  const out = [];
  const done = new Set();
  // `dedupe`: with models from one provider only, the picker's own Auto already chooses between exactly those, so a second
  // "Auto" under the provider's heading would be the same row twice (unless the chat is on it: then it stays, selected).
  const usableScopes = new Set((options || []).filter((o) => o?.id && !isAuto(o.id) && !o.more && !String(o.id).endsWith(':__more') && o.signedIn !== false && !(o.badges || []).includes('sign in')).map((o) => providerOf(o.id)));
  for (const o of options || []) {
    const scope = providerOf(o.id);
    if (!done.has(scope) && SCOPES.includes(scope) && !isAuto(o.id) && !o.more) {
      done.add(scope);
      const here = scopeOf(pick) === scope;
      if (here || (routableOf(options, scope, { exclude }).length >= 2 && !(dedupe && usableScopes.size < 2))) {
        const mine = here && last && last.scope === scope ? last : null;
        const text = mine?.reason || describe(scope) || `Lumen picks between ${scopeName(scope)}'s models for each message`;
        // Named for its provider ("Auto · OpenAI"), so it never reads as the picker's own Auto (any provider) at the top.
        const own = fallback.isEngine(o.id) ? `${scopeName(scope)} · Auto` : `Auto · ${scopeName(scope)}`;
        out.push({
          id: autoIdOf(scope), label: own, name: mine?.label || own, ...(mine?.label ? { lastUsed: lastUsedOf(mine.label) } : {}), provider: o.provider || scopeName(scope), group: o.group || scopeName(scope),
          auto: true, autoScope: scope, signedIn: o.signedIn, detail: text, title: text,
        });
      }
    }
    out.push(o);
  }
  return out;
}

// The model name a decision's label carries ("Auto · Haiku" -> "Haiku", "Auto · OpenAI · GPT-5.6" -> "GPT-5.6"): what the picker shows as "last used".
const lastUsedOf = (text) => String(text || '').replace(/^Auto · /, '').replace(/^(Claude Code|Grok Build|Codex|Antigravity|OpenAI|Claude|Grok|Gemini|OpenRouter) · /, '').trim();

// The id the picker's own "Auto" row carries, and what it says. `last` is the chat's latest decision ({ label, reason }).
function pickerEntry({ last = null, describe = '' } = {}) {
  return {
    id: AUTO,
    label: 'Auto', // never a model's name: what it last chose is `lastUsed`, shown labelled as such
    name: last?.label || 'Auto',
    ...(last?.label ? { lastUsed: lastUsedOf(last.label) } : {}),
    provider: '',
    group: '', // no heading: the row sits first, above every provider's group
    auto: true,
    detail: last?.reason || describe || 'Lumen picks the model for each message',
    title: [describe, last?.reason].filter(Boolean).join(' ') || 'Lumen picks the model for each message',
  };
}

// The provider keys Auto may stay with, from the chat's last Auto choice and the pick the user made before Auto.
const preferFrom = ({ lastId = null, home = null } = {}) => [lastId ? providerOf(lastId) : null, home ? providerOf(home) : null].filter(Boolean);

module.exports = { ownDefaultScope, hintOf, HINTS, AUTO, TIERS, KINDS, KIND_TIER, SCOPES, SCOPE_NAMES, isAuto, scopeOf, autoIdOf, scopeName, routableOf, withProviderAutos, tierOf, costOf, needFor, candidatesOf, route, routeOrFallBack,escalate, failureOf, createDenied, pickerEntry, preferFrom, label, reasonOf };
