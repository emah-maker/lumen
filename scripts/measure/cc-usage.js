// Where the tokens of your Lumen Claude Code chats go, from Claude Code's own session logs (~/.claude/projects/**/*.jsonl), and
// what a smaller fixed prefix plus an earlier compaction would have cost on the same calls. Reads only; prints numbers only (no
// message text). No network, no Electron, no model calls.
//   node scripts/measure/cc-usage.js [--prefix-cut=42000] [--compact-at=87000] [--projects=<dir>]
// Which sessions: full-access chats (they run in the home folder) are the `sdk-cli` sessions that used Lumen's tools; the others run
// in a temp folder named lumen-cc-*. Costs are in multiples of the input price, with the ratios every current Claude model has:
// output 5x, 1-hour cache write 2x (what the CLI writes), cache read 0.1x.
// The replay: every call's context shrinks by --prefix-cut tokens (what the lean full-access argv removes: 66,212 -> 24,048 tokens
// for a fresh chat's first call, CLI 2.1.332), and when the context passes --compact-at the history is summarized (one call reading
// it, a 6k-token summary written) and grows again from there by the real calls' own growth.
const fs = require('fs');
const os = require('os');
const path = require('path');

const arg = (name, def) => { const a = process.argv.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : def; };
const ROOT = arg('projects', path.join(os.homedir(), '.claude', 'projects'));
const CUT = Number(arg('prefix-cut', 42000));
const AT = Number(arg('compact-at', 87000));
const SUMMARY = 6000;
const R = { in: 1, out: 5, write: 2, read: 0.1 };

function sessionsIn(dir, needLumen) {
  const out = [];
  let files;
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')); } catch { return out; }
  for (const f of files) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    if (needLumen && ((/"entrypoint":"([^"]+)"/.exec(text) || [])[1] !== 'sdk-cli' || !text.includes('mcp__lumen__'))) continue;
    const seen = new Set();
    const calls = [];
    for (const line of text.split('\n')) {
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.isSidechain || m.type !== 'assistant' || !m.message?.usage || m.message.model === '<synthetic>' || seen.has(m.message.id)) continue;
      seen.add(m.message.id);
      const u = m.message.usage;
      const c = { i: u.input_tokens || 0, w: u.cache_creation_input_tokens || 0, r: u.cache_read_input_tokens || 0, o: u.output_tokens || 0 };
      c.ctx = c.i + c.w + c.r;
      calls.push(c);
    }
    if (calls.length) out.push(calls);
  }
  return out;
}

const dirs = fs.existsSync(ROOT) ? fs.readdirSync(ROOT) : [];
const home = path.basename(os.homedir());
const full = dirs.filter((d) => d.endsWith(`-${home}`) || d === `C--Users-${home}`).flatMap((d) => sessionsIn(path.join(ROOT, d), true));
const temp = dirs.filter((d) => /-lumen-cc-[A-Za-z0-9]+$/.test(d)).flatMap((d) => sessionsIn(path.join(ROOT, d), false));

const cost = (c) => c.i * R.in + c.r * R.read + c.w * R.write + c.o * R.out;
function replay(sessions, cut, at) {
  let total = 0;
  for (const calls of sessions) {
    const prefix = Math.max(0, calls[0].ctx - cut);
    let history = 0;
    let prev = calls[0].ctx;
    calls.forEach((c, n) => {
      history += n ? Math.max(0, c.ctx - prev) : 0;
      prev = c.ctx;
      let ctx = Math.min(Math.max(0, c.ctx - cut), prefix + history);
      if (at && ctx > at) { total += ctx * R.read + SUMMARY * (R.out + R.write); history = SUMMARY; ctx = prefix + SUMMARY; }
      const w = Math.min(ctx, c.w);
      total += c.i * R.in + Math.max(0, ctx - w - c.i) * R.read + w * R.write + c.o * R.out;
    });
  }
  return total;
}
const pct = (a, b) => `${((100 * a) / b).toFixed(1)}%`;
function report(label, sessions, cut) {
  const calls = sessions.flat();
  if (!calls.length) { console.log(`${label}: no sessions found`); return; }
  const base = calls.reduce((a, c) => a + cost(c), 0);
  const part = (k, rate) => calls.reduce((a, c) => a + c[k] * rate, 0);
  const ctx = calls.map((c) => c.ctx).sort((a, b) => a - b);
  const q = (p) => ctx[Math.floor(ctx.length * p)];
  const first = sessions.map((s) => s[0].ctx).sort((a, b) => a - b);
  console.log(`${label}: ${sessions.length} sessions, ${calls.length} model calls`);
  console.log(`  cost split: cache reads ${pct(part('r', R.read), base)}, cache writes ${pct(part('w', R.write), base)}, output ${pct(part('o', R.out), base)}`);
  console.log(`  context per call: median ${q(0.5)}, p90 ${q(0.9)} tokens; a session's first call: median ${first[Math.floor(first.length / 2)]}`);
  const lean = replay(sessions, cut, 0);
  const both = replay(sessions, cut, AT);
  console.log(`  replay: prefix -${cut} -> ${pct(lean, base)} of the cost; plus compaction at ${AT} -> ${pct(both, base)} (saves ${pct(base - both, base)})`);
}
report('Full-access chats', full, CUT);
report('Other Claude Code chats (prefix unchanged)', temp, 0);
