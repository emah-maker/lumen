// Plays the natural voice (ai/tts-engine.js makes the audio, a piece of text at a time): one player for the chat's Read aloud and Reader's Listen.
// The pieces arrive while the first ones play, and are scheduled back to back on one AudioContext, so there is no gap between them unless the
// engine is slower than the speech (then the next piece starts as soon as it arrives). It reports each piece as it begins (Reader highlights
// that paragraph), pauses and resumes (the context is suspended, so a piece in progress stops where it is), and stops.
//
//   const player = lumenTtsPlayer.create({ onStart(meta, index), onEnd(), onState(state) });
//   player.push({ index, samples (Float32Array), sampleRate, meta }); ...; player.finish();   // finish: no more pieces are coming
//   player.pause(); player.resume(); player.stop();
//   player.dropQueued() -> the index of the piece playing (-1: none yet); the pieces after it that were queued are dropped, so a new voice or speed
//   (a new request for the pieces after that one) takes over from the next piece.
// Loaded lazily by the chat pages and by Reader mode (a page of its own); the AudioContext is made on the first piece, from a click the user made.
// Browser-free in its logic (the context, the timer and the clock are injected): test/units/tts-player-units.js.
(function (root) {
  const TICK_MS = 50;
  const LEAD = 0.04; // seconds: the first piece starts a moment after it is scheduled

  function create({ onStart, onEnd, onState, makeContext, setTimer, clearTimer } = {}) {
    const Ctx = typeof root !== 'undefined' ? (root.AudioContext || root.webkitAudioContext) : null;
    const newContext = makeContext || ((rate) => new Ctx(rate ? { sampleRate: rate } : undefined));
    const startTimer = setTimer || ((fn, ms) => setInterval(fn, ms));
    const endTimer = clearTimer || ((id) => clearInterval(id));
    let ctx = null;
    let items = []; // { index, meta, start, end, src, began }
    let nextTime = 0;
    let finished = false;
    let state = 'idle'; // idle | playing | paused
    let timer = null;
    let lastBegun = -1;

    const setState = (s) => { if (s !== state) { state = s; try { onState?.(s); } catch { /* a listener's problem */ } } };
    const stopTimer = () => { if (timer != null) { endTimer(timer); timer = null; } };

    function tick() {
      if (!ctx) return;
      const now = ctx.currentTime;
      for (const item of items) {
        if (!item.began && now >= item.start) {
          item.began = true;
          lastBegun = item.index;
          try { onStart?.(item.meta, item.index); } catch { /* a listener's problem */ }
        }
      }
      if (finished && items.length && items.every((i) => i.began && now >= i.end)) end();
    }

    function end() {
      stopTimer();
      items = [];
      finished = false;
      lastBegun = -1;
      setState('idle');
      closeContext();
      try { onEnd?.(); } catch { /* a listener's problem */ }
    }

    function closeContext() {
      const c = ctx;
      ctx = null;
      nextTime = 0;
      try { c?.close?.(); } catch { /* already closed */ }
    }

    function push({ index, samples, sampleRate = 24000, meta }) {
      if (!samples || !samples.length) { if (finished && !items.length) end(); return; }
      if (!ctx) { ctx = newContext(sampleRate); nextTime = 0; }
      if (state === 'idle') setState('playing');
      const buffer = ctx.createBuffer(1, samples.length, sampleRate);
      if (buffer.copyToChannel) buffer.copyToChannel(samples, 0); else buffer.getChannelData(0).set(samples);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(ctx.destination);
      const start = Math.max(nextTime, ctx.currentTime + LEAD);
      const dur = samples.length / sampleRate;
      src.start(start);
      nextTime = start + dur;
      items.push({ index, meta, start, end: nextTime, src, began: false });
      if (timer == null) timer = startTimer(tick, TICK_MS);
      if (ctx.state === 'suspended' && state !== 'paused') { try { ctx.resume(); } catch { /* the user has not interacted yet */ } }
    }

    return {
      push,
      // No more pieces are coming: the end is reported when the last one has played.
      finish() { finished = true; if (!ctx || !items.length) { if (state !== 'idle') end(); return; } tick(); },
      pause() { if (state !== 'playing' || !ctx) return; try { ctx.suspend(); } catch { /* nothing to pause */ } setState('paused'); },
      resume() { if (state !== 'paused' || !ctx) return; try { ctx.resume(); } catch { /* gone */ } setState('playing'); },
      stop() {
        stopTimer();
        for (const i of items) { try { i.src.onended = null; i.src.stop(); } catch { /* not started */ } }
        items = [];
        finished = false;
        lastBegun = -1;
        closeContext();
        setState('idle');
      },
      dropQueued() {
        if (!ctx) return -1;
        const now = ctx.currentTime;
        const keep = [];
        for (const i of items) {
          if (i.began || now >= i.start) { i.began = true; keep.push(i); } else { try { i.src.stop(); } catch { /* not started */ } }
        }
        items = keep;
        finished = false;
        nextTime = keep.length ? keep[keep.length - 1].end : 0;
        return keep.length ? keep[keep.length - 1].index : -1;
      },
      tick,
      get state() { return state; },
      get lastBegun() { return lastBegun; },
    };
  }

  const api = { create };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.lumenTtsPlayer = api;
})(typeof window !== 'undefined' ? window : globalThis);
