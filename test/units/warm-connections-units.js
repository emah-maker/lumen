// [warm connections] features/warm-connections.js, plain Node: which links and addresses open a connection early, and how often.
const fs = require('fs');
const path = require('path');
const { createWarmer, originToWarm, HOVER_MS, ADDRESS_MS, AGAIN_MS, MAX_PER_WINDOW } = require('../../src/features/warm-connections');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };

// A fake clock with timers, and a fake session that records preconnects.
function rig(opts = {}) {
  let t = 1000;
  const timers = [];
  const w = createWarmer({
    now: () => t,
    setTimer: (fn, ms) => { const x = { fn, at: t + ms, live: true }; timers.push(x); return x; },
    clearTimer: (x) => { x.live = false; },
    ...opts,
  });
  const advance = (ms) => { t += ms; for (const x of timers) if (x.live && x.at <= t) { x.live = false; x.fn(); } };
  const mkSession = () => { const calls = []; return { calls, preconnect: (o) => calls.push(o) }; };
  return { w, advance, mkSession };
}

check('an https link on another site is warmed', originToWarm('https://a.example/p', 'https://b.example/x?y=1') === 'https://b.example');
check('the same origin is skipped', originToWarm('https://a.example/p', 'https://a.example/q') === '');
check('another port is another origin', originToWarm('http://localhost:1/', 'http://localhost:2/') === 'http://localhost:2');
check('mailto, javascript, file and data are skipped', ['mailto:a@b.c', 'javascript:void(0)', 'file:///C:/x.html', 'data:text/html,hi', 'lumen://settings', ''].every((u) => originToWarm('https://a.example/', u) === ''));
check('an unparsable address is skipped', originToWarm('https://a.example/', 'not a url') === '');
check('a page with no address still warms', originToWarm('', 'https://b.example/') === 'https://b.example');

{ // hover waits, then warms once
  const { w, advance, mkSession } = rig();
  const s = mkSession();
  w.hover('t1', s, 'https://a.example/', 'https://b.example/x');
  advance(HOVER_MS - 1);
  check('nothing before the hover delay', s.calls.length === 0);
  advance(1);
  check('one preconnect after the delay, 1 socket, origin only', s.calls.length === 1 && s.calls[0].url === 'https://b.example' && s.calls[0].numSockets === 1, JSON.stringify(s.calls));
  w.hover('t1', s, 'https://a.example/', 'https://b.example/other');
  advance(HOVER_MS);
  check('the same origin again inside the window is deduped', s.calls.length === 1);
  advance(AGAIN_MS);
  w.hover('t1', s, 'https://a.example/', 'https://b.example/other');
  advance(HOVER_MS);
  check('after the window it opens again', s.calls.length === 2);
}
{ // leaving a link cancels
  const { w, advance, mkSession } = rig();
  const s = mkSession();
  w.hover('t1', s, 'https://a.example/', 'https://b.example/');
  advance(30);
  w.hover('t1', s, 'https://a.example/', '');
  advance(200);
  check('moving off a link before the delay opens nothing', s.calls.length === 0);
  w.hover('t1', s, 'https://a.example/', 'https://b.example/');
  advance(30);
  w.hover('t1', s, 'https://a.example/', 'https://c.example/');
  advance(HOVER_MS);
  check('moving to another link warms only the last', s.calls.length === 1 && s.calls[0].url === 'https://c.example');
}
{ // sessions are separate
  const { w, advance, mkSession } = rig();
  const a = mkSession(); const b = mkSession();
  w.hover('t1', a, 'https://x.example/', 'https://b.example/'); advance(HOVER_MS);
  w.hover('t2', b, 'https://x.example/', 'https://b.example/'); advance(HOVER_MS);
  check('the same origin in another session is warmed in that session', a.calls.length === 1 && b.calls.length === 1);
}
{ // cap per tab
  const { w, advance, mkSession } = rig();
  const s = mkSession();
  for (let i = 0; i < MAX_PER_WINDOW + 4; i++) { w.hover('t1', s, 'https://a.example/', `https://s${i}.example/`); advance(HOVER_MS); }
  check('a tab opens at most the cap per window', s.calls.length === MAX_PER_WINDOW, s.calls.length);
  w.hover('t2', s, 'https://a.example/', 'https://other.example/'); advance(HOVER_MS);
  check('another tab has its own cap', s.calls.length === MAX_PER_WINDOW + 1);
  advance(AGAIN_MS);
  w.hover('t1', s, 'https://a.example/', 'https://later.example/'); advance(HOVER_MS);
  check('the cap resets after the window', s.calls.length === MAX_PER_WINDOW + 2);
}
{ // the setting is read at use
  let on = true;
  const { w, advance, mkSession } = rig({ isOn: () => on });
  const s = mkSession();
  w.hover('t1', s, 'https://a.example/', 'https://b.example/');
  on = false; advance(HOVER_MS);
  check('switched off before the timer fires: nothing opens', s.calls.length === 0);
  w.hover('t1', s, 'https://a.example/', 'https://c.example/'); advance(HOVER_MS * 2);
  w.address('w1', s, 'https://d.example/'); advance(ADDRESS_MS * 2);
  check('off: neither hover nor address bar opens anything', s.calls.length === 0);
}
{ // address bar: debounced, last wins
  const { w, advance, mkSession } = rig();
  const s = mkSession();
  w.address('w1', s, 'https://gi.example/'); advance(40);
  w.address('w1', s, 'https://github.com/'); advance(ADDRESS_MS - 1);
  check('address bar waits for the suggestion to hold', s.calls.length === 0);
  advance(1);
  check('address bar warms the last suggestion only', s.calls.length === 1 && s.calls[0].url === 'https://github.com', JSON.stringify(s.calls));
  w.address('w1', s, 'https://github.com/'); advance(ADDRESS_MS);
  check('the same site is not warmed twice', s.calls.length === 1);
  w.address('w1', s, 'ftp://x.example/'); advance(ADDRESS_MS);
  check('a non-web suggestion is skipped', s.calls.length === 1);
}
{ // forget cancels and a throwing session is survived
  const { w, advance } = rig();
  const bad = { preconnect: () => { throw new Error('boom'); } };
  w.hover('t1', bad, 'https://a.example/', 'https://b.example/'); advance(HOVER_MS);
  check('a throwing preconnect is survived and not counted', w.stats.opened === 0);
  const s = { calls: [], preconnect(o) { this.calls.push(o); } };
  w.hover('t2', s, 'https://a.example/', 'https://b.example/'); w.forget('t2'); advance(HOVER_MS * 2);
  check('forget (tab closed) cancels the pending hover', s.calls.length === 0);
  check('a session without preconnect is skipped', w.warm('k', {}, 'https://b.example') === false);
}

// Wiring and docs.
const root = path.join(__dirname, '..', '..');
const main = fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8');
check('main.js loads the module lazily', !/^const \w+ = require\('\.\/features\/warm-connections'\)/m.test(main) && /require\('\.\/features\/warm-connections'\)\.createWarmer/.test(main));
check('the setting ships on', /\n {2}warmConnections: true,/.test(fs.readFileSync(path.join(root, 'src', 'settings', 'settings-backend.js'), 'utf8')));
check('PRIVACY.md says a link is contacted before the click', /before you click/i.test(fs.readFileSync(path.join(root, 'PRIVACY.md'), 'utf8')));

process.exit(failures ? 1 : 0);
