// The natural voice's player (src/renderer/tts-player.js), with a stand-in AudioContext and a hand-driven clock: pieces are scheduled back to back,
// each is reported as it begins, the end is reported once after the last, pause freezes the clock, stop plays nothing more, and a new voice or
// speed takes over from the next piece (dropQueued).
const P = require('../../src/renderer/tts-player');

let failures = 0;
const check = (label, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`);
};

function rig() {
  const log = { started: [], ends: 0, states: [], ctxs: [], timers: 0, cleared: 0 };
  const makeContext = (rate) => {
    const ctx = {
      rate, currentTime: 0, state: 'running', sources: [], closed: false, suspends: 0, resumes: 0, destination: {},
      createBuffer: (ch, len, sr) => ({ length: len, sampleRate: sr, duration: len / sr, copyToChannel() {}, getChannelData: () => new Float32Array(len) }),
      createBufferSource() { const s = { buffer: null, connect() {}, start(t) { s.startedAt = t; }, stop() { s.stopped = true; } }; ctx.sources.push(s); return s; },
      suspend() { ctx.state = 'suspended'; ctx.suspends++; },
      resume() { ctx.state = 'running'; ctx.resumes++; },
      close() { ctx.closed = true; },
    };
    log.ctxs.push(ctx);
    return ctx;
  };
  const player = P.create({
    onStart: (meta, index) => log.started.push([meta, index]), onEnd: () => { log.ends++; }, onState: (s) => log.states.push(s),
    makeContext, setTimer: () => { log.timers++; return log.timers; }, clearTimer: () => { log.cleared++; },
  });
  return { player, log, ctx: () => log.ctxs.at(-1) };
}
const piece = (seconds, index, meta) => ({ index, meta, sampleRate: 24000, samples: new Float32Array(Math.round(seconds * 24000)).fill(0.1) });

{
  const { player, log, ctx } = rig();
  player.push(piece(2, 0, 'a'));
  player.push(piece(3, 1, 'b'));
  player.push(piece(1, 2, 'c'));
  const [s0, s1, s2] = ctx().sources.map((s) => s.startedAt);
  check('the first piece starts a moment from now; the next ones follow it with no gap', Math.abs(s0 - 0.04) < 1e-9 && Math.abs(s1 - (s0 + 2)) < 1e-9 && Math.abs(s2 - (s1 + 3)) < 1e-9, `${s0} ${s1} ${s2}`);
  check('the context is made at the audio\'s own rate, once', log.ctxs.length === 1 && ctx().rate === 24000);
  check('playing, with one timer', player.state === 'playing' && log.timers === 1);
  ctx().currentTime = 0.05;
  player.tick();
  check('piece 0 is reported as it begins, with its meta', JSON.stringify(log.started) === '[["a",0]]', JSON.stringify(log.started));
  ctx().currentTime = 2.1;
  player.tick();
  ctx().currentTime = 5.2;
  player.tick();
  check('each piece is reported once, in order', JSON.stringify(log.started) === '[["a",0],["b",1],["c",2]]', JSON.stringify(log.started));
  ctx().currentTime = 7;
  player.tick();
  check('the end is not reported until the engine says no more pieces are coming', log.ends === 0 && player.state === 'playing');
  player.finish();
  check('...then it is, once, and the player is idle with its context closed', log.ends === 1 && player.state === 'idle' && ctx().closed && log.cleared >= 1, `${log.ends} ${player.state}`);
  player.tick();
  check('no second end', log.ends === 1);
}
{
  // finish while the last piece is still playing: the end comes when it has played
  const { player, log, ctx } = rig();
  player.push(piece(2, 0, 'a'));
  player.finish();
  ctx().currentTime = 1;
  player.tick();
  check('finish with a piece still playing does not end it yet', log.ends === 0 && player.state === 'playing');
  ctx().currentTime = 2.1;
  player.tick();
  check('...it ends after the last piece has played', log.ends === 1 && player.state === 'idle');
}
{
  // pause freezes, resume goes on
  const { player, ctx, log } = rig();
  player.push(piece(2, 0, 'a'));
  player.pause();
  check('pause suspends the context and says paused', ctx().state === 'suspended' && player.state === 'paused' && log.states.at(-1) === 'paused');
  player.push(piece(1, 1, 'b'));
  check('a piece that arrives while paused stays suspended', ctx().state === 'suspended' && ctx().resumes === 0);
  player.resume();
  check('resume resumes it', ctx().state === 'running' && player.state === 'playing');
}
{
  // stop plays nothing more and reports no end
  const { player, ctx, log } = rig();
  player.push(piece(2, 0, 'a'));
  player.push(piece(2, 1, 'b'));
  player.stop();
  check('stop stops every source, closes the context and goes idle without an end report', ctx().sources.every((s) => s.stopped) && ctx().closed && player.state === 'idle' && log.ends === 0);
  player.push(piece(1, 0, 'c'));
  check('a new piece after a stop makes a fresh context', log.ctxs.length === 2 && player.state === 'playing');
}
{
  // a piece that comes late starts when it arrives
  const { player, ctx } = rig();
  player.push(piece(1, 0, 'a'));
  ctx().currentTime = 4;
  player.push(piece(1, 1, 'b'));
  check('an underrun: the late piece starts a moment after it arrives, not in the past', Math.abs(ctx().sources[1].startedAt - 4.04) < 1e-9, ctx().sources[1].startedAt);
}
{
  // a new voice or speed: the queued pieces go, the playing one finishes, the new ones follow it
  const { player, ctx, log } = rig();
  for (let i = 0; i < 4; i++) player.push(piece(2, i, `p${i}`));
  ctx().currentTime = 2.5; // piece 1 (2.04 to 4.04) is playing
  player.tick();
  const playing = player.dropQueued();
  check('dropQueued returns the piece playing and stops the ones queued after it', playing === 1 && ctx().sources[0].stopped !== true && ctx().sources[1].stopped !== true && ctx().sources[2].stopped === true && ctx().sources[3].stopped === true, `${playing}`);
  player.push(piece(1, 2, 'new'));
  check('the new piece is scheduled right after the one that was playing', Math.abs(ctx().sources.at(-1).startedAt - 4.04) < 1e-9, ctx().sources.at(-1).startedAt);
  player.finish();
  ctx().currentTime = 5.1;
  player.tick();
  check('...and it plays and ends normally', log.ends === 1 && log.started.map((s) => s[0]).join() === 'p0,p1,new', JSON.stringify(log.started));
}
{
  // nothing played yet
  const { player } = rig();
  check('dropQueued with nothing playing is -1', player.dropQueued() === -1);
  player.finish();
  check('finish with nothing at all is harmless', player.state === 'idle');
}
{
  const { player, log, ctx } = rig();
  player.push(piece(1, 0, 'a'));
  player.push({ index: 1, samples: new Float32Array(0), sampleRate: 24000 });
  check('an empty piece is ignored', ctx().sources.length === 1);
  void log;
}

process.exit(failures ? 1 : 0);
