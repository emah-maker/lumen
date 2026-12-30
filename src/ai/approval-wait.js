// [approval wait] An MCP client gives each tool call a time limit, and many stop waiting after about a minute: Claude Code's HTTP
// per-request timer is 60 s unless the server entry sets `timeout` (claude-code.js mcpConfigFor sets ENGINE_TOOL_TIMEOUT_MS for
// Lumen's own runs), Codex's tool_timeout_sec defaults to 60 (codex.js sets 600), and an outside agent's client is not Lumen's to set.
// A call that is waiting on one of Lumen's approval cards (a site, a PDF, an upload, a purchase...) the user has not answered yet
// would end in a bare timeout there, and the model would carry on from partial data as if the tool had said nothing. So the MCP
// path (features/ai-agents.js mcpCallToolFor) races each call against its own open cards: when one has been waiting longer than
// the client's limit allows, the call returns a plain "waiting for the user's OK" result instead, and the call itself is parked,
// not ended: its card stays open, and the same call again (same tool, same input) picks it up, so an answer given later is used
// and nothing runs twice. Loaded lazily (the first card, the first MCP call): not a startup module.
const { AsyncLocalStorage } = require('async_hooks');

const ENGINE_TOOL_TIMEOUT_MS = 30 * 60 * 1000; // the `timeout` Lumen's own Claude Code runs get for its MCP entry
const OUTSIDE_WAIT_MS = 50 * 1000; // under the common 60 s client limit, with room for the reply to travel
const PARK_MS = 15 * 60 * 1000; // a parked call's finished result is kept this long for the call to come again

const als = new AsyncLocalStorage();

// A watch for one tool call: its approval cards that are open now, and who to tell when that changes.
function watch() { return { cards: new Map(), wakes: new Set() }; }

// Runs fn with `w` as the watch its cards report to (askApproval calls opened() inside it).
function within(w, fn) { return als.run(w, fn); }

const wakeAll = (w) => { for (const fn of [...w.wakes]) fn(); };

// askApproval: a card was shown. -> closed(), to call when it is answered or voided (from any context: the watch is kept here).
// `hooks` { message(tool, secs): the "waiting" text in place of the usual one; gaveUp, rejoined } (a question card, agent.js askUserTool): gaveUp runs when the call is answered "waiting" instead (the client has
// its result, so a pick now has no call to go to); rejoined when the same call comes again (the card waits for it once more).
function opened(text, hooks = null) {
  const w = als.getStore();
  if (!w) return () => {};
  const key = Symbol('card');
  w.cards.set(key, { text: String(text || 'an approval card'), since: Date.now(), ...(hooks || {}) });
  wakeAll(w);
  return () => { if (w.cards.delete(key)) wakeAll(w); };
}

// Resolves with { result } when `running` settles, or with { waiting: card, mine } once a card has been open for limitMs. `watches`:
// [{ w, from, mine }]: the call's own watch, and those of earlier parked calls it may be queued behind (mine: false); a card's time
// counts from its own start or `from`, whichever is later (a call that comes again gets the full limit afresh). running never rejects.
function race(running, watches, limitMs) {
  return new Promise((resolve) => {
    let timer = null;
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      for (const { w } of watches) w.wakes.delete(arm);
      resolve(v);
    };
    function arm() {
      clearTimeout(timer);
      if (done) return;
      let next = Infinity;
      for (const { w, from = 0, mine = true } of watches) {
        for (const card of w.cards.values()) {
          const left = Math.max(card.since, from) + limitMs - Date.now();
          if (left <= 0) { try { card.gaveUp?.(); } catch { /* a hook never breaks the wait */ } finish({ waiting: card, mine }); return; }
          next = Math.min(next, left);
        }
      }
      if (next < Infinity) { timer = setTimeout(arm, next); timer.unref?.(); }
    }
    for (const { w } of watches) w.wakes.add(arm);
    arm();
    running.then((result) => finish({ result }), (err) => finish({ result: { content: [{ type: 'text', text: String(err?.message || err) }], isError: true } }));
  });
}

// The text the model gets instead of a timeout.
function waitingText(tool, card, ms, mine = true) {
  const secs = Math.max(1, Math.round(ms / 1000));
  if (mine && card.message) return card.message(tool, secs); // (not a question card: a desktop run paused because the user took over)
  if (!mine) {
    return `Waiting for the user's OK: this call is queued behind an earlier call on the same tab, whose card ("${card.text.slice(0, 160)}") has not been answered yet (${secs} s). `
      + `This is not the tool's result. Tell the user the card is waiting in Lumen and ask them to answer it, then call the earlier tool again with its same input, and ${tool} again with this same input: this call is kept too, and runs once (never twice).`;
  }
  return `Waiting for the user's OK: Lumen is showing them a card ("${card.text.slice(0, 160)}") and it has not been answered yet (${secs} s). `
    + 'This is not the tool\'s result: do not answer from what you have so far or guess what it would have returned. '
    + `Tell the user the card is waiting in Lumen and ask them to answer it, then call ${tool} again with the same input: the card stays open, `
    + 'and that call picks up their answer (it runs once, never twice). If they decline it, that call says so.';
}

// The same call came again and joins `entry` (a parked one): its cards wait for the client once more.
function rejoin(entry) { for (const card of entry?.watch?.cards?.values?.() || []) { try { card.rejoined?.(); } catch { /* ignore */ } } }

module.exports = { rejoin, ENGINE_TOOL_TIMEOUT_MS, OUTSIDE_WAIT_MS, PARK_MS, watch, within, opened, race, waitingText };
