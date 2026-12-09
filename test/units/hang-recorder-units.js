// Plain Node checks (no Electron) of the hang recorder (features/hang-recorder.js): the label table, the ring and its wraparound, the
// breadcrumbs left open by a block, the watchdog's state machine on a fake clock, the 200-line file cap, and the recorder's cost.
const hr = require('../../src/features/hang-recorder');

let failures = 0;
const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
const clock = () => { let t = 1e6; const f = () => t; f.add = (d) => { t += d; }; return f; };

// ---- labels: ids are small ints, the same name is the same id, names are safe, a full table falls back to "other"
{
  const rec = hr.create({ now: clock() });
  const a = rec.label('ipc:view:freeze'); const b = rec.label('layout');
  check('labels: distinct names get distinct ids, the same name the same id', a !== b && rec.label('ipc:view:freeze') === a, `${a} ${b}`);
  check('labels: the worker side reads them back from the shared table', rec.nameOf(a) === 'ipc:view:freeze' && hr.labelOf(new Uint8Array(rec.sab), b) === 'layout', rec.nameOf(a));
  check('labels: a URL is never kept', hr.safeLabel('https://example.com/a?b=1') === 'redacted' && hr.safeLabel('ftp://x') === 'redacted', hr.safeLabel('https://example.com'));
  check('labels: odd characters are replaced and the length is bounded', !/[^\w:.\-/ ]/.test(hr.safeLabel('a<b>"cé')) && hr.safeLabel('x'.repeat(200)).length === 63, hr.safeLabel('a<b>"c'));
  const r2 = hr.create({ now: clock() });
  let last = 0;
  for (let i = 0; i < 1500; i++) last = r2.label(`l${i}`);
  check('labels: past the table they become "other" and the id stays in range', r2.nameOf(last) === 'other' && last === hr.LABELS - 1 && r2.nameOf(r2.label('l0')) === 'l0', r2.nameOf(last));
}

// ---- the ring: begin/end, nesting, wraparound
{
  const now = clock(); const rec = hr.create({ now });
  const outer = rec.begin(rec.label('outer')); now.add(5); const inner = rec.begin(rec.label('inner'));
  let a = rec.snapshot();
  check('ring: two begun breadcrumbs are both open, outermost first', JSON.stringify(a.open) === '["outer","inner"]', JSON.stringify(a.open));
  now.add(7); rec.end(inner); now.add(3); rec.end(outer);
  a = rec.snapshot();
  check('ring: ended breadcrumbs are not open and carry their length', a.open.length === 0 && a.recent.find((e) => e.l === 'inner').ms === 7 && a.recent.find((e) => e.l === 'outer').ms === 15, JSON.stringify(a));
  const id = rec.label('x'); let stuck;
  for (let i = 0; i < 200; i++) { const s = rec.begin(id); if (i === 3) stuck = s; else rec.end(s); } // one never ends, then the ring fills past it
  check('ring: wraparound keeps the newest 64 and drops the old open one', rec.entries().length === hr.RING && rec.snapshot().open.length === 0 && rec.entries()[0].seq === 202 - hr.RING + 1, JSON.stringify(rec.snapshot().open));
  rec.end(stuck); // its slot belongs to a newer breadcrumb now: must not mark that one ended
  const open = rec.begin(rec.label('late'));
  const openNow = rec.snapshot().open.join();
  rec.end(open);
  check('ring: a late end for an overwritten slot changes nothing', openNow === 'late' && rec.snapshot().open.length === 0, openNow);
}

// ---- mark: returns the result, ends on a throw, and a block shows as open from outside
{
  const rec = hr.create({ now: clock() });
  check('mark: returns the result and passes both arguments', rec.mark('m', (a, b) => a + b, 2, 3) === 5, '');
  let threw = false; try { rec.mark('boom', () => { throw new Error('x'); }); } catch { threw = true; }
  check('mark: a throw still ends the breadcrumb', threw && rec.snapshot().open.length === 0, JSON.stringify(rec.snapshot()));
  let during; rec.mark('block', () => { during = rec.snapshot().open.slice(); });
  check('mark: while the function runs the label is open', during.join() === 'block', during);
}

// ---- ipc wrapping: the listener records itself, passes arguments, and removeListener still finds the original
{
  const rec = hr.create({ now: clock() });
  const EventEmitter = require('events');
  const ipc = new EventEmitter(); const handlers = new Map();
  ipc.handle = (c, l) => handlers.set(c, l);
  hr.wrapIpc(ipc, rec);
  let seen;
  const l = (e, x) => { seen = [e, x, rec.snapshot().open.join()]; return 7; };
  ipc.on('a:b', l); ipc.handle('c:d', l);
  ipc.emit('a:b', 'ev', 9);
  check('ipcMain.on: the listener runs with its arguments and shows open while it runs', seen[0] === 'ev' && seen[1] === 9 && seen[2] === 'ipc:a:b', JSON.stringify(seen));
  const r = handlers.get('c:d')('ev', 1);
  check('ipcMain.handle: the result is returned and the channel is the label', r === 7 && seen[2] === 'ipc:c:d', JSON.stringify(seen));
  ipc.removeListener('a:b', l);
  check('ipcMain: removeListener with the original still works', ipc.listenerCount('a:b') === 0, ipc.listenerCount('a:b'));
}

// ---- the watchdog on a fake clock: a hang is named, a provisional line at 3 s, one final line, no line for quick stalls
{
  const now = clock(); const rec = hr.create({ now }); const lines = [];
  const dog = hr.createWatchdog({ sab: rec.sab, sink: (e) => lines.push(e), version: '9.9.9' });
  let mono = 0; const wallOf = () => now(); // (main's beats and the worker's wall clock are one clock, as in the app)
  const look = () => { mono += 200; now.add(200); dog.tick(mono, wallOf()); };
  const step = (ms) => { for (let t = 0; t < ms; t += 200) look(); }; // main silent
  const heart = (ms) => { for (let t = 0; t < ms; t += 200) { rec.beat(); look(); } }; // main beating
  dog.tick(mono, wallOf());
  heart(2000); rec.mark('fine', () => 1);
  check('watchdog: a beating main writes nothing', lines.length === 0, JSON.stringify(lines));
  step(800); rec.beat(); look();
  check('watchdog: a stall under a second writes nothing', lines.length === 0, JSON.stringify(lines));
  rec.beat(); look();
  const s = rec.begin(rec.label('ipc:test:block')); const s2 = rec.begin(rec.label('layout'));
  step(2000);
  check('watchdog: nothing is written before 3 s', lines.length === 0, JSON.stringify(lines));
  step(1400);
  check('watchdog: one provisional line at 3 s, naming the open breadcrumbs', lines.length === 1 && lines[0].provisional === true && lines[0].open.join() === 'ipc:test:block,layout' && lines[0].durationMs >= 3000 && lines[0].v === '9.9.9', JSON.stringify(lines));
  step(1000);
  check('watchdog: still only one provisional line', lines.length === 1, lines.length);
  rec.end(s2); rec.end(s); rec.beat(); look();
  const fin = lines[1] || {};
  check('watchdog: main answering writes the final line with the same id, the duration and the labels', lines.length === 2 && !fin.provisional && fin.id === lines[0].id && fin.durationMs === 4350 && fin.open.join() === 'ipc:test:block,layout', JSON.stringify(lines));
  check('watchdog: the line holds only time, labels and the version', Object.keys(fin).sort().join() === 'durationMs,id,open,recent,slow,time,v' && fin.recent.every((e) => /^[\w:.\- /]+$/.test(e.l)), Object.keys(fin));
  const before = lines.length; heart(2000);
  check('watchdog: back to quiet after the hang', lines.length === before, lines.length);
}
{ // a hang over before 3 s gives one final line and no provisional one; a slow breadcrumb that ended is named
  const now = clock(); const rec = hr.create({ now }); const lines = [];
  const dog = hr.createWatchdog({ sab: rec.sab, sink: (e) => lines.push(e) });
  let mono = 0; const wallOf = () => now() + mono * 0; // (the ring's clock and the watchdog's wall clock are the same one)
  const look = () => { mono += 200; now.add(200); dog.tick(mono, wallOf()); };
  dog.tick(mono, wallOf()); rec.beat(); look();
  const s = rec.begin(rec.label('slowone'));
  for (let i = 0; i < 8; i++) look(); // 1.6 s stuck
  rec.end(s); rec.beat(); look();
  check('watchdog: a 1.6 s hang gives one final line, no provisional one', lines.length === 1 && !lines[0].provisional && lines[0].durationMs >= 1400 && lines[0].open.join() === 'slowone', JSON.stringify(lines));
  check('watchdog: the breadcrumb that took long is named in slow', lines[0] && lines[0].slow.some((e) => e.l === 'slowone' && e.ms >= 1500), JSON.stringify(lines[0] && lines[0].slow));
}
{ // the watchdog's own thread not running (sleep, a stepped clock) is not a hang
  const rec = hr.create({ now: clock() }); const lines = [];
  const dog = hr.createWatchdog({ sab: rec.sab, sink: (e) => lines.push(e) });
  dog.tick(0, 1e12); rec.beat(); dog.tick(200, 1e12 + 200);
  dog.tick(60200, 1e12 + 60200); // a minute passes between two looks
  dog.tick(60400, 1e12 + 60400); dog.tick(61800, 1e12 + 61800);
  rec.beat(); dog.tick(62000, 1e12 + 62000);
  check('watchdog: a gap in the worker\'s own looks (sleep) writes nothing', lines.length === 0, JSON.stringify(lines));
  const dog2 = hr.createWatchdog({ sab: rec.sab, sink: (e) => lines.push(e) });
  dog2.tick(0, 1e12); dog2.tick(200, 1e12 + 200 + 3600e3); dog2.tick(400, 1e12 + 400 + 3600e3); dog2.tick(1600, 1e12 + 1600 + 3600e3);
  rec.beat(); dog2.tick(1800, 1e12 + 1800 + 3600e3);
  check('watchdog: a wall clock that jumped is not a hang either', lines.length === 0, JSON.stringify(lines));
}

// ---- quiet: the beat and the worker's look stop together, restart on wake, and the time stopped is never a hang
{
  check('beat: 250 ms, with a hang still a full second (four beats)', hr.BEAT_MS === 250 && hr.HANG_MS === 1000 && hr.BEAT_MS * 4 <= hr.HANG_MS, `${hr.BEAT_MS} ${hr.HANG_MS}`);
  const timers = new Set(); let beats = 0; const posts = [];
  const setT = (fn) => { const t = { fn }; timers.add(t); return t; };
  const clearT = (t) => { timers.delete(t); };
  const pulse = hr.createPulse({ beat: () => { beats++; }, post: (m) => posts.push(m), setTimer: setT, clearTimer: clearT });
  pulse.start(); pulse.start();
  check('pulse: start beats once and holds one timer, however often it is called', beats === 1 && timers.size === 1 && pulse.state().running, `${beats} ${timers.size}`);
  pulse.pause(); pulse.pause();
  check('pulse: pause stops the timer and tells the worker once', timers.size === 0 && !pulse.state().running && posts.length === 1 && posts[0].pause === true, JSON.stringify(posts));
  pulse.resume(); pulse.resume();
  check('pulse: resume beats first, tells the worker, restarts the timer, once', beats === 2 && timers.size === 1 && posts.length === 2 && posts[1].pause === false, `${beats} ${timers.size} ${JSON.stringify(posts)}`);
  const idle = hr.createPulse({ beat: () => { beats++; }, post: (m) => posts.push(m), setTimer: setT, clearTimer: clearT });
  pulse.resume();
  check('pulse: a resume while beating does nothing', timers.size === 1 && posts.length === 2, `${timers.size} ${posts.length}`);
  // A recorder told to pause before it started (a window minimised during load) and then to resume must beat: the pulse knows it is paused.
  const before = beats; idle.pause(); idle.resume();
  check('pulse: pause before start, then resume: the beat starts and the worker is told both', beats === before + 1 && timers.size === 2 && posts.length === 4 && posts[2].pause === true && posts[3].pause === false, `${beats} ${timers.size} ${JSON.stringify(posts)}`);
  const never = hr.createPulse({ beat: () => { beats++; }, post: (m) => posts.push(m), setTimer: setT, clearTimer: clearT });
  never.resume();
  check('pulse: a resume on a pulse that was never started or paused starts it (a beat that cannot get stuck)', timers.size === 3 && never.state().running, `${timers.size}`);
  pulse.stop(); idle.stop(); never.stop(); check('pulse: stop clears the timer', timers.size === 0, timers.size);
}
{ // the worker's poll: stopped while paused, and a long quiet stretch (even with a beat that stopped) writes no hang after resume
  let wall = 5e11; const rec = hr.create({ now: () => wall }); const lines = [];
  const dog = hr.createWatchdog({ sab: rec.sab, sink: (e) => lines.push(e) });
  let mono = 0; const timers = new Set();
  const poll = hr.createPoll({ dog, mono: () => mono, wall: () => wall, setTimer: (fn) => { const t = { fn }; timers.add(t); return t; }, clearTimer: (t) => timers.delete(t) });
  const run = (ms) => { for (let t = 0; t < ms; t += 200) { mono += 200; wall += 200; for (const x of [...timers]) x.fn(); } };
  poll.start(); poll.start();
  check('poll: one timer however often it starts', timers.size === 1 && poll.running(), timers.size);
  for (let i = 0; i < 10; i++) { rec.beat(); run(200); }
  poll.pause();
  check('poll: pause stops the timer', timers.size === 0 && !poll.running(), timers.size);
  mono += 600e3; wall += 600e3; // ten minutes with nothing beating and nothing looking
  rec.beat(); poll.resume(); run(800); // (main beats first, then tells the worker: the pulse's resume; a silent main after that would be a real freeze)
  check('no false hang after resume: the stopped stretch is not a freeze', lines.length === 0 && dog.state().ep === null, JSON.stringify(lines));
  rec.beat(); run(400);
  run(1600); // a real freeze after the resume is still seen (a final line comes when main answers)
  rec.beat(); run(200);
  check('watchdog: a real freeze after a resume is still recorded', lines.length === 1 && !lines[0].provisional && lines[0].durationMs >= 1600, JSON.stringify(lines));
}
{ // reset forgets a freeze that was under way, so a recorder paused and resumed starts clean
  let wall = 1e12; const rec = hr.create({ now: () => wall }); const lines = [];
  const dog = hr.createWatchdog({ sab: rec.sab, sink: (e) => lines.push(e) });
  rec.beat(); dog.tick(0, wall); for (let t = 200; t <= 1600; t += 200) { wall = 1e12 + t; dog.tick(t, wall); }
  const had = dog.state().ep !== null;
  dog.reset();
  wall = 1e12 + 1800; rec.beat(); dog.tick(1800, wall); wall = 1e12 + 2000; dog.tick(2000, wall); wall = 1e12 + 2200; rec.beat(); dog.tick(2200, wall);
  check('watchdog: reset drops a freeze under way and its next look is a new baseline', had && dog.state().ep === null && lines.length === 0, JSON.stringify(lines));
}

// ---- phase sweep: a block of main against 250 ms beats and 200 ms looks, over every phase of both
{
  const trial = (beatMs, D, a, p, drift) => { // a: where in a beat interval the block starts; p: the worker's look phase
    let wallNow = 1e12;
    const rec = hr.create({ now: () => wallNow }); const lines = [];
    const dog = hr.createWatchdog({ sab: rec.sab, sink: (e) => lines.push(e), beatMs });
    const B = Math.ceil(2000 / beatMs) * beatMs; const X = B + a; const E = X + D;
    const beats = [];
    for (let t = 0; t <= B; t += beatMs) beats.push(t);
    for (let t = E; t < E + 3000; t += beatMs) beats.push(t); // one overdue beat when main is free again, then regular ones
    const polls = []; for (let pt = (B + p) - 2000; pt < E + 3000; pt += 200 + drift) polls.push(pt);
    const ev = [...beats.map((t) => ({ t, kind: 'b' })), ...polls.map((t) => ({ t, kind: 'p' }))].sort((x, y) => x.t - y.t || (x.kind === 'b' ? -1 : 1));
    for (const e of ev) { wallNow = 1e12 + e.t; if (e.kind === 'b') rec.beat(); else dog.tick(e.t, wallNow); }
    return lines.filter((l) => !l.provisional);
  };
  let shortHits = 0; let longMisses = 0; let n = 0; let badDuration = 0;
  for (let a = 0; a < hr.BEAT_MS; a += 5) for (let p = 0; p < 200; p += 5) {
    n++;
    if (trial(hr.BEAT_MS, 900, a, p, 0.5).length) shortHits++;
    const r = trial(hr.BEAT_MS, 1500, a, p, 0.5);
    if (r.length !== 1) longMisses++; else if (r[0].durationMs < 1000 || r[0].durationMs > 1600) badDuration++;
  }
  check(`sweep (${n} phases): a 900 ms block never writes a line`, shortHits === 0, `${shortHits} of ${n}`);
  check(`sweep (${n} phases): a 1.5 s block is caught in every phase, with one line`, longMisses === 0, `${longMisses} of ${n}`);
  check('sweep: the line for a 1.5 s block is between 1 s and 1.6 s long', badDuration === 0, `${badDuration} of ${n}`);
  let band = 0; let m = 0;
  for (let a = 0; a < hr.BEAT_MS; a += 5) for (let p = 0; p < 200; p += 5) { m++; if (trial(hr.BEAT_MS, 1100, a, p, 0.5).length) band++; }
  console.log(`INFO  a 1.1 s block is caught in ${(100 * band / m).toFixed(0)}% of phases (blocks of 1.0 to 1.4 s depend on the phase: the cost of a 250 ms beat)`);
}

// ---- the file: the last 200 lines, a final line replaces its provisional one
{
  let text = '';
  for (let i = 0; i < 250; i++) text = hr.nextFile(text, { id: i, durationMs: 1000 + i, open: [], recent: [] });
  const lines = text.trim().split('\n');
  check('file: capped to the last 200 lines', lines.length === 200 && JSON.parse(lines[0]).id === 50 && JSON.parse(lines[199]).id === 249 && hr.countHangs(text) === 200, lines.length);
  let t = hr.nextFile('', { id: 7, provisional: true, durationMs: 3100, open: ['a'], recent: [] });
  t = hr.nextFile(t, { id: 8, provisional: true, durationMs: 3100, open: [], recent: [] });
  t = hr.nextFile(t, { id: 7, durationMs: 5000, open: ['a'], recent: [] });
  const ids = t.trim().split('\n').map((l) => JSON.parse(l));
  check('file: the final line replaces the provisional one with its id and leaves others', ids.length === 2 && ids[0].id === 8 && ids[1].id === 7 && !ids[1].provisional, JSON.stringify(ids));
  check('file: a damaged line is dropped when a final line is added, not fatal', hr.nextFile('{bad\n', { id: 1, durationMs: 1 }).trim().split('\n').length === 1, '');
  check('file: lines end with \\n only', t.endsWith('\n') && !t.includes('\r'), JSON.stringify(t.slice(-3)));
}

// ---- cost: reported; the check is only a very generous bound, so a noisy machine does not fail it
{
  const rec = hr.create(); const id = rec.label('bench');
  const N = 2e6; const fn = (a) => a + 1;
  let x = 0;
  for (let i = 0; i < 2e5; i++) { const s = rec.begin(id); x = fn(x); rec.end(s); x = rec.mark('bench', fn, x); } // warm up
  let t0 = process.hrtime.bigint();
  for (let i = 0; i < N; i++) x = fn(x);
  const base = Number(process.hrtime.bigint() - t0) / N;
  t0 = process.hrtime.bigint();
  for (let i = 0; i < N; i++) { const s = rec.begin(id); x = fn(x); rec.end(s); }
  const withBc = Number(process.hrtime.bigint() - t0) / N;
  t0 = process.hrtime.bigint();
  for (let i = 0; i < N; i++) x = rec.mark('bench', fn, x);
  const withMark = Number(process.hrtime.bigint() - t0) / N;
  console.log(`INFO  overhead per breadcrumb: begin+end ${Math.max(0, withBc - base).toFixed(0)} ns, mark() with a name lookup ${Math.max(0, withMark - base).toFixed(0)} ns (a bare call ${base.toFixed(1)} ns)`);
  check('cost: a breadcrumb is far below a microsecond', withBc - base < 1000 && withMark - base < 1000, `${withBc - base} ${withMark - base}`);
}

// ---- install: quiet before the recorder starts (a window minimised or the screen locked during startup), then awake
{
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-hang-')), 'hangs.jsonl');
  const rec = hr.install({ app: null, ipcMain: {}, BrowserWindow: null, file, version: 't' });
  const count = () => Atomics.load(new Int32Array(rec.sab), 0);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  (async () => {
    rec.pause(); // the scheduler says quiet before rec.start() has run
    rec.start();
    await sleep(3600); // longer than the 3 s of silence that writes a provisional line
    const quietBeats = count();
    check('install: paused before start: no beat and no false freeze while quiet', quietBeats === 0 && !fs.existsSync(file), `${quietBeats} ${fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''}`);
    rec.resume();
    const c0 = count();
    await sleep(1500);
    check('install: resume after a pause-before-start: the beat runs (about four a second)', count() - c0 >= 4, count() - c0);
    check('install: ...and still no line', !fs.existsSync(file), fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
    rec.stop();
    try { fs.rmSync(path.dirname(file), { recursive: true, force: true }); } catch { /* temp */ }
  })().then(() => {
    if (failures) { console.log('\n' + failures + ' FAILED'); process.exit(1); }
    console.log('\nall passed');
    process.exit(0);
  });
}
