// [job run cards] The live cards of a background job run: one per posting, in the Job assistant's chat (under the message that handed the
// postings out) and on the project's Applications page. Loaded with the first card asked for (main.js jobCards), never at start-up.
//
// Pure part (test/units/job-run-cards-units.js):
//   cardOf(item, { live, pageStep, frame }) -> what one card shows: its status chip, the step it is on ("Step 3 of 6: Voluntary disclosures"),
//     whether it waits on the user at a real gate (a question with no saved answer, a sign-in, the final Submit...) and what it needs, in one line.
//   stepOf(item, pageStep) -> { n, of, label | key } | null
//
// Live part, create(deps): a small picture of each posting's tab, refreshed about every 1.5 s while it runs and kept, frozen, when it ends.
// The pictures come from the same capture path as the chat's Browser card (features/tab-capture.js captureThumb, small: lowRes) on the same
// scheduler (features/step-thumbs.js: never two captures at once, a frame equal to the last one is not kept again). They are taken only while
// someone looks: the chat and the Applications page ask for the cards (state()) about once a second while the cards are on screen, and a
// posting whose cards nobody asked for in the last few seconds is not captured. Light graphics: a slower clock.
//   deps: { run(runId) -> { id, name, state, live, projectId, items: [{ ...item, tabId }] } | null, projectRunIds(projectId) -> [runId],
//           tab(tabId) -> webContents | null, capture(wc) -> base64 JPEG | null, probeStep(wc) -> { n, of, label } | null, light() -> boolean,
//           now(), setTimer, clearTimer }
'use strict';

const FINAL = new Set(['done', 'failed', 'skipped', 'stopped']);
// Lumen's own steps for one posting (automations-runtime.js item.phase): the card's "Step n of 6" when the page shows no steps of its own.
const PHASES = ['open', 'fit', 'form', 'fill', 'review', 'submit'];
// The gates where a run stops for the user (automations.js NEEDS): every one is real (nothing is guessed past it).
const NEEDS = new Set(['login', 'captcha', 'questions', 'file', 'noform', 'nosubmit', 'rejected', 'step', 'check', 'verify']);
const STATUS = { queued: 'queued', running: 'working', 'needs-you': 'waiting', review: 'review', done: 'done', failed: 'failed', skipped: 'skipped', stopped: 'stopped' };
const LIVE_MS = 4000; // a posting is captured only while its card was asked for within this long
const MAX_FRAMES = 60; // pictures kept for postings that ended (memory only)

const clip = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const labelOf = (q) => clip(q?.label ?? q, 80);

// The step a posting is on: the form's own steps when its page shows them (a Workday-style "Step 3 of 6", or a progress list with the
// current step marked), else Lumen's (PHASES). None before it starts, and none once it ended.
function stepOf(item, pageStep = null) {
  const status = String(item?.status || '');
  if (!item || status === 'queued' || FINAL.has(status)) return null;
  const ps = pageStep && Number.isInteger(pageStep.n) && Number.isInteger(pageStep.of) && pageStep.n >= 1 && pageStep.of >= pageStep.n && pageStep.of <= 40 ? pageStep : null;
  const phase = status === 'review' ? 'review' : PHASES.includes(item.phase) ? item.phase : 'open';
  if (ps && (phase === 'fill' || phase === 'form' || status === 'needs-you')) return { n: ps.n, of: ps.of, label: clip(ps.label, 60), page: true };
  return { n: PHASES.indexOf(phase) + 1, of: PHASES.length, key: phase };
}

// What one card shows. `live`: its run is going (a card of a run that ended is final, whatever its posting's status says).
function cardOf(item, { live = true, pageStep = null, frame = null } = {}) {
  const raw = String(item?.status || 'queued');
  let status = STATUS[raw] || 'queued';
  if (!live && !FINAL.has(raw)) status = 'stopped'; // (Lumen closed, or the run stopped, with this one unfinished)
  const waiting = status === 'waiting' || status === 'review';
  const need = status === 'waiting' ? (NEEDS.has(item?.need) ? item.need : 'check') : status === 'review' ? 'submit' : '';
  const questions = (Array.isArray(item?.questions) ? item.questions : []).map(labelOf).filter(Boolean);
  return {
    id: String(item?.id || ''),
    url: clip(item?.url, 2000),
    company: clip(item?.company, 120),
    role: clip(item?.role || item?.title, 160),
    status,
    working: status === 'working',
    // [real gates] a card that waits on the user is highlighted, and says what it needs in one line (the renderer words it)
    gate: waiting,
    need,
    questions: questions.slice(0, 3),
    more: Math.max(0, questions.length - 3),
    note: status === 'failed' || status === 'skipped' || (status === 'waiting' && !questions.length) ? clip(item?.note, 200) : '',
    step: live ? stepOf(item, pageStep) : null,
    tab: live && Number.isInteger(item?.tabId),
    ...(frame ? { frame } : {}),
  };
}

// The order cards are drawn in: what waits on the user first, then what works, then the rest as they were handed out.
const RANK = { waiting: 0, review: 1, working: 2, queued: 3, done: 4, failed: 5, skipped: 6, stopped: 7 };
const byNeed = (a, b) => (RANK[a.status] ?? 9) - (RANK[b.status] ?? 9);

function create(deps) {
  const now = deps.now || Date.now;
  const liveMs = deps.liveMs || LIVE_MS;
  const setTimer = deps.setTimer || setTimeout;
  const clearTimer = deps.clearTimer || clearTimeout;
  const watch = new Map(); // `${runId}|${itemId}` -> { thumbs, tabId, polledAt, pageStep }
  const frames = new Map(); // `${runId}|${itemId}` -> { data, seq, at } (the last picture; kept after the posting ends, in order of age)
  let seq = 0;
  let sweep = null;
  const keyOf = (runId, itemId) => `${runId}|${itemId}`;

  const keep = (key, data) => {
    if (!data) return;
    frames.delete(key);
    frames.set(key, { data, seq: ++seq, at: now() });
    while (frames.size > MAX_FRAMES) frames.delete(frames.keys().next().value);
  };
  // One picture of the posting's tab now, and the form's own step while at it (the same moment: what the picture shows).
  async function shoot(w) {
    const wc = deps.tab(w.tabId);
    if (!wc || wc.isDestroyed?.()) return null;
    const url = wc.getURL?.() || '';
    if (!/^https?:/i.test(url)) return null;
    try { w.pageStep = await deps.probeStep?.(wc) || null; } catch { w.pageStep = null; }
    const data = await deps.capture(wc);
    return data ? { data, url, title: wc.getTitle?.() || '', tabId: w.tabId } : null;
  }
  function start(key, tabId) {
    const w = { tabId, polledAt: now(), pageStep: null, thumbs: null };
    const thumbs = require('./step-thumbs').createThumbs({
      capture: () => shoot(w),
      send: (ev) => { if (ev.type === 'thumb' && ev.data) keep(key, ev.data); },
      visible: () => now() - w.polledAt < liveMs,
      intervalMs: deps.intervalMs || (deps.light?.() ? 4000 : 1500), // (about one a second and a half; Light graphics: one in four seconds)
      settleMs: 60,
      setTimer, clearTimer,
    });
    w.thumbs = thumbs;
    watch.set(key, w);
    thumbs.activity();
    if (!sweep) { sweep = setTimer(sweepNow, 10000); sweep.unref?.(); }
    return w;
  }
  function stop(key) { const w = watch.get(key); if (!w) return; watch.delete(key); try { w.thumbs.stop(); } catch { /* done */ } }
  // Postings nobody has asked about for a while: their scheduler stops (it starts again with the next look).
  function sweepNow() {
    sweep = null;
    for (const [key, w] of watch) if (now() - w.polledAt > liveMs * 5) stop(key);
    if (watch.size) { sweep = setTimer(sweepNow, 10000); sweep.unref?.(); }
  }

  // The cards of one run (only `itemIds` when given), each with its picture when it is newer than the one the asker has (`have`: key -> seq).
  function cardsOf(runId, itemIds, have) {
    const run = deps.run(runId);
    if (!run) return null;
    const want = Array.isArray(itemIds) && itemIds.length ? new Set(itemIds.map(String)) : null;
    const items = run.items.filter((i) => !want || want.has(String(i.id)));
    const cards = items.map((item) => {
      const key = keyOf(run.id, item.id);
      const going = run.live && !FINAL.has(item.status) && item.status !== 'queued' && Number.isInteger(item.tabId);
      let w = watch.get(key);
      if (w && (!going || w.tabId !== item.tabId)) { stop(key); w = null; }
      if (going) { w ||= start(key, item.tabId); w.polledAt = now(); }
      const f = frames.get(key);
      const frame = f && f.seq > (Number(have?.[key]) || 0) ? { data: f.data, seq: f.seq, key } : f ? { seq: f.seq, key } : null;
      return cardOf(item, { live: run.live, pageStep: w?.pageStep || null, frame });
    });
    return { runId: run.id, name: clip(run.name, 120), state: run.state, live: Boolean(run.live), cards: cards.sort(byNeed) };
  }

  return {
    // req: { runs: [{ runId, items: [itemId] }] } (a chat message's cards) or { projectId } (the Applications page: the project's live runs);
    // have: { key: seq } the pictures the asker already has. -> { runs: [{ runId, name, state, live, cards }] }
    state(req = {}, have = {}) {
      const ids = req.projectId ? (deps.projectRunIds?.(String(req.projectId)) || []).map((runId) => ({ runId })) : (Array.isArray(req.runs) ? req.runs : []);
      const runs = [];
      for (const r of ids.slice(0, 8)) { const c = cardsOf(String(r?.runId ?? ''), r?.items, have); if (c) runs.push(c); }
      return { runs };
    },
    // A posting's tab is about to close (it ended): one last picture of it first, so its card keeps the page it ended on.
    async finalFrame(tabId, timeoutMs = 800) {
      for (const [key, w] of watch) {
        if (w.tabId !== tabId) continue;
        const shot = await Promise.race([shoot(w).catch(() => null), new Promise((r) => { const h = setTimer(() => r(null), timeoutMs); h.unref?.(); })]);
        if (shot?.data) keep(key, shot.data);
        stop(key);
      }
    },
    watching: () => [...watch.keys()],
    dispose() { for (const key of [...watch.keys()]) stop(key); if (sweep) clearTimer(sweep); sweep = null; },
  };
}

// The form's own steps, read in the posting's tab (its main world, like the Browser card's probe): the current step of a progress list
// (aria-current="step", Workday's progressBarActiveStep), else a "Step 3 of 6" in a heading or a progress element. Page text: shown as
// text only. -> { n, of, label } | null
const STEP_PROBE = `(()=>{try{const clean=(s)=>String(s||'').replace(/\\s+/g,' ').trim();
const cur=document.querySelector('[data-automation-id="progressBarActiveStep"],[aria-current="step"]');
if(cur){const list=cur.parentElement;const sibs=list?[...list.children].filter((c)=>c.tagName===cur.tagName):[cur];const n=sibs.indexOf(cur)+1;
const label=clean(cur.innerText).replace(/^(current step|step)\\s*\\d+\\s*(of|\\/)\\s*\\d+\\s*/i,'').slice(0,60);
if(n>0&&sibs.length>1)return{n,of:sibs.length,label};}
const els=document.querySelectorAll('h1,h2,h3,[role="progressbar"],[class*="step" i],[class*="progress" i]');
for(let i=0;i<els.length&&i<40;i++){const t=clean(els[i].innerText||els[i].getAttribute('aria-valuetext')||'').slice(0,200);
const m=t.match(/\\bstep\\s+(\\d{1,2})\\s*(?:of|\\/)\\s*(\\d{1,2})\\b[\\s:\\-–—]*([^\\n]{0,60})/i);
if(m){const n=+m[1],of=+m[2];if(n>=1&&of>=n)return{n,of,label:clean(m[3])};}}
return null}catch(_){return null}})()`;

module.exports = { cardOf, stepOf, create, STEP_PROBE, PHASES, LIVE_MS };
