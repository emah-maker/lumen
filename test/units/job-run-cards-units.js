// Plain Node: the posting cards of a background job run (features/job-run-cards.js): what each card says (status chip, step, the gate it waits
// at and what it needs), the order they are drawn in, and the live pictures: taken only while the cards are asked for, a new one sent only
// when it is newer than the asker's, the last one kept (frozen) when the posting ends.
const { cardOf, stepOf, create, STEP_PROBE, PHASES } = require('../../src/features/job-run-cards');

let failures = 0;
const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${detail}`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const item = (over = {}) => ({ id: 'i1', url: 'https://jobs.example.com/p/1', company: 'Acme', role: 'ME Co-op', status: 'running', phase: 'fill', need: '', note: '', questions: [], tabId: 7, ...over });

(async () => {
  // ---- the status chip
  const chip = (status, extra) => cardOf(item({ status, ...extra })).status;
  check('running -> working, needs-you -> waiting, review -> review, the rest as they are', chip('running') === 'working' && chip('needs-you') === 'waiting' && chip('review') === 'review' && chip('done') === 'done' && chip('failed') === 'failed' && chip('queued') === 'queued' && chip('skipped') === 'skipped', [chip('running'), chip('needs-you'), chip('review')].join());
  check('a posting left unfinished by a run that ended is stopped, not working', cardOf(item({ status: 'running' }), { live: false }).status === 'stopped' && cardOf(item({ status: 'done' }), { live: false }).status === 'done');

  // ---- real gates: highlighted, with what is needed
  const q = cardOf(item({ status: 'needs-you', need: 'questions', questions: [{ label: 'Work authorization' }, 'Start date', 'Salary', 'Pronouns', 'Veteran status'] }));
  check('waiting on an unknown answer: a gate, need "questions", the first 3 names and how many more', q.gate && q.need === 'questions' && q.questions.join('|') === 'Work authorization|Start date|Salary' && q.more === 2, JSON.stringify(q));
  const r = cardOf(item({ status: 'review' }));
  check('at Review (the final Submit): a gate too, need "submit"', r.gate && r.need === 'submit' && r.status === 'review', JSON.stringify(r));
  check('a sign-in, a CAPTCHA, an unknown need: each a gate (an unknown need is "check")', cardOf(item({ status: 'needs-you', need: 'login' })).need === 'login' && cardOf(item({ status: 'needs-you', need: 'captcha' })).gate && cardOf(item({ status: 'needs-you', need: 'weird' })).need === 'check');
  check('working, queued, done and failed are not gates', ['running', 'queued', 'done', 'failed'].every((s) => !cardOf(item({ status: s })).gate));
  check('a failed posting says why (its note); a working one shows no note', cardOf(item({ status: 'failed', note: 'The tab closed.' })).note === 'The tab closed.' && cardOf(item({ note: 'Checking fit…' })).note === '');
  check('long page text is clipped and made one line', cardOf(item({ company: `A\n\n${'b'.repeat(500)}` })).company.length <= 120 && !/\n/.test(cardOf(item({ company: 'A\nB' })).company));

  // ---- the step
  check('Lumen\'s steps: 6 of them, Filling the form is step 4', PHASES.length === 6 && JSON.stringify(stepOf(item({ phase: 'fill' }))) === JSON.stringify({ n: 4, of: 6, key: 'fill' }));
  check('at Review: step 5 of 6, whatever the phase said', stepOf(item({ status: 'review', phase: 'fill' }))?.n === 5);
  check('the form\'s own steps win while filling ("Step 3 of 6: Voluntary disclosures")', JSON.stringify(stepOf(item({ phase: 'fill' }), { n: 3, of: 6, label: 'Voluntary disclosures' })) === JSON.stringify({ n: 3, of: 6, label: 'Voluntary disclosures', page: true }));
  check('…but not while it is still opening the posting', stepOf(item({ phase: 'open' }), { n: 3, of: 6, label: 'x' })?.key === 'open');
  check('a nonsense page step is ignored (5 of 3, 0 of 2, 90 of 99)', [{ n: 5, of: 3 }, { n: 0, of: 2 }, { n: 90, of: 99 }].every((ps) => stepOf(item({ phase: 'fill' }), ps)?.key === 'fill'));
  check('no step before it starts or once it ended', stepOf(item({ status: 'queued' })) === null && stepOf(item({ status: 'done' })) === null && cardOf(item(), { live: false }).step === null);
  check('the step probe is one expression that reads progress lists and "Step n of m"', typeof STEP_PROBE === 'string' && /progressBarActiveStep/.test(STEP_PROBE) && /aria-current="step"/.test(STEP_PROBE) && STEP_PROBE.trim().endsWith('()'));

  // ---- the live part: fake runtime, tabs and captures
  let clock = 1000;
  const runs = {
    r1: { id: 'r1', name: 'Job assistant', state: 'running', live: true, projectId: 'p1', items: [item({ id: 'a', status: 'running', tabId: 1 }), item({ id: 'b', status: 'queued', tabId: null }), item({ id: 'c', status: 'needs-you', need: 'questions', questions: ['Start date'], tabId: 3 })] },
  };
  let shots = 0;
  const tabs = new Map([[1, { url: 'https://a.example/apply' }], [3, { url: 'https://c.example/apply' }]]);
  const wc = (id) => { const t = tabs.get(id); return t ? { isDestroyed: () => false, getURL: () => t.url, getTitle: () => 'Apply' } : null; };
  const cards = create({
    run: (id) => runs[id] || null,
    projectRunIds: (pid) => Object.values(runs).filter((x) => x.projectId === pid && x.live).map((x) => x.id),
    tab: wc,
    capture: async (w) => { await sleep(2); return `frame-${w.getURL()}-${++shots}`; },
    probeStep: async (w) => (w.getURL().includes('c.example') ? { n: 3, of: 6, label: 'Voluntary disclosures' } : null),
    intervalMs: 30, liveMs: 200, now: () => clock,
  });

  let st = cards.state({ runs: [{ runId: 'r1', items: ['a', 'b', 'c'] }] });
  const order = st.runs[0]?.cards.map((c) => c.id).join('');
  check('the cards come in need order: waiting on you, then working, then queued', order === 'cab', order);
  check('one picture clock per posting with an open tab (the queued one has none)', cards.watching().sort().join() === 'r1|a,r1|c', cards.watching().join());
  await sleep(150);
  st = cards.state({ runs: [{ runId: 'r1' }] }, {});
  const a = st.runs[0].cards.find((c) => c.id === 'a');
  const c = st.runs[0].cards.find((x) => x.id === 'c');
  check('while asked for, each posting gets a picture', a.frame?.data?.startsWith('frame-https://a.example') && c.frame?.data?.startsWith('frame-https://c.example'), JSON.stringify(a.frame));
  check('the page\'s own step comes along with the picture', c.step?.page && c.step.n === 3 && c.step.label === 'Voluntary disclosures', JSON.stringify(c.step));
  const have = { [a.frame.key]: a.frame.seq, [c.frame.key]: c.frame.seq };
  const again = cards.state({ runs: [{ runId: 'r1', items: ['a'] }] }, have).runs[0].cards[0];
  check('a picture the asker already has is not sent again (its seq only)', again.frame && !again.frame.data && again.frame.seq >= a.frame.seq, JSON.stringify(again.frame));
  check('only the postings asked for', cards.state({ runs: [{ runId: 'r1', items: ['b'] }] }).runs[0].cards.length === 1);

  // nobody looks: no captures
  clock += 1000; // (past liveMs since the last ask)
  await sleep(40);
  const before = shots;
  await sleep(150);
  check('cards nobody asked for lately: nothing is captured', shots === before, `${before} -> ${shots}`);
  cards.state({ runs: [{ runId: 'r1' }] }); // looked at again
  await sleep(120);
  check('…and captures start again when they are asked for', shots > before, `${before} -> ${shots}`);

  // a posting ends: its last picture stays, its clock stops
  await cards.finalFrame(1);
  const lastA = cards.state({ runs: [{ runId: 'r1', items: ['a'] }] }).runs[0].cards[0].frame;
  runs.r1.items[0] = item({ id: 'a', status: 'done', tabId: null });
  tabs.delete(1);
  const n0 = shots;
  const doneCard = cards.state({ runs: [{ runId: 'r1', items: ['a'] }] }).runs[0].cards[0];
  check('a posting that ended: Done, its picture kept (frozen), its clock stopped', doneCard.status === 'done' && doneCard.frame?.data === lastA?.data && !cards.watching().includes('r1|a'), JSON.stringify({ s: doneCard.status, w: cards.watching() }));
  await sleep(100);
  const capturedA = shots - n0;
  check('…and nothing more is captured of its tab (only the other posting\'s)', capturedA <= 4, String(capturedA));

  // the Applications page: the project's live runs
  check('by project: its live runs', cards.state({ projectId: 'p1' }).runs.map((x) => x.runId).join() === 'r1' && cards.state({ projectId: 'other' }).runs.length === 0);
  // a run that ended: every card final, no clocks
  runs.r1 = { ...runs.r1, live: false, state: 'stopped' };
  const ended = cards.state({ runs: [{ runId: 'r1' }] }).runs[0];
  check('a run that ended: not live, unfinished postings stopped, no picture clocks left', !ended.live && ended.cards.find((x) => x.id === 'c').status === 'stopped' && cards.watching().length === 0, JSON.stringify(ended.cards.map((x) => x.status)));
  check('a run that is gone: no cards (not an error)', cards.state({ runs: [{ runId: 'nope' }] }).runs.length === 0);
  cards.dispose();

  console.log(failures ? `\n${failures} job-run-cards check(s) failed.` : '\nAll job-run-cards checks passed.');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
