// [compact ahead] A chat that ends a reply close to where it compacts is compacted right then, in the background, so the user's next
// message doesn't wait for the summary (src/ai/agent.js compactAhead / settleAhead / claudeCodeAhead, src/features/chat-compact.js).
// Plain Node: a fake Anthropic client for the API chat, a fake one-message engine for Claude Code's forked /compact.
const { Agent, historyChars } = require('../../src/ai/agent');
const CC = require('../../src/features/chat-compact');
const { buildArgs, COMPACT_WINDOW } = require('../../src/ai/claude-code');

let failures = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${detail}`}`); if (!ok) failures++; };
const J = (x) => JSON.stringify(x);

// ---- the rules
check('due: at 80% of the point, not before', CC.compactAheadDue(80, 100) && !CC.compactAheadDue(79, 100) && !CC.compactAheadDue(50, 0));
check('claude code: compacts its window less 33k (~67k at the 100k window)', CC.claudeCodeCompactAt(COMPACT_WINDOW) === 67_000 && CC.claudeCodeCompactAt(200_000) === 167_000 && CC.claudeCodeCompactAt(0) === 0);
const base = { mcpConfig: 'm.json', sessionId: 'S1', systemPrompt: 'p' };
check('claude code: --fork-session only when resuming a session', buildArgs({ ...base, resume: true, forkSession: true }).includes('--fork-session') && !buildArgs({ ...base, resume: false, forkSession: true }).includes('--fork-session') && !buildArgs({ ...base, resume: true }).includes('--fork-session'));

// ---- the agent
const fakeBrowser = (extra = {}) => ({ activeTab: () => null, tabById: () => null, listTabs: () => [], effectiveModel: (x) => x, aiOff: () => false, noTabReason: () => 'No tab open.', maxSteps: () => 0, ...extra });
const newAgent = (getClient, extra) => {
  const agent = new Agent(fakeBrowser(extra), getClient, () => ({ model: 'claude-opus-5' }));
  agent.closeSignedInTabs = () => {};
  agent.newActionLog = () => ({});
  agent.undoSummary = () => null;
  return agent;
};
const runOn = (agent, text) => new Promise((resolve) => { const events = []; agent.run(text, (e) => { events.push(e); if (e.type === 'done') resolve(events); }); });
const notices = (events) => events.filter((e) => e.type === 'notice').map((e) => e.text);
const ahead = async (agent) => { const entry = agent.aheadRuns?.get(agent.messages); if (entry) await entry.job; return entry || null; };
const isSummary = (params) => /Summarize the conversation below/.test(J(params.messages));

(async () => {
  {
    // An API chat.
    const requests = [];
    let hold = null; // (a promise the summary request waits on: "still being written")
    const client = { beta: { messages: { stream: (params) => {
      requests.push(params);
      const summary = isSummary(params);
      const message = { role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text: summary ? 'SUMMARY: cats.' : `OK${' cats'.repeat(30)}` }], stop_reason: 'end_turn', usage: { input_tokens: 40, output_tokens: 5 } };
      return { async *[Symbol.asyncIterator]() { if (summary && hold) await hold; yield { type: 'content_block_start', content_block: { type: 'text' } }; yield { type: 'content_block_delta', delta: { type: 'text_delta', text: message.content[0].text } }; }, finalMessage: async () => { if (summary && hold) await hold; return message; } };
    } } } };
    let auto = true;
    const agent = newAgent(() => client, { autoCompact: () => auto });
    agent.contextBudget = () => 1e6;
    await runOn(agent, 'one');
    await runOn(agent, 'two');
    check('api: far from the point, no background summary', !agent.aheadRuns?.get(agent.messages) && !requests.some(isSummary), requests.length);

    // Between 64% (80% of the 80% point) and 80% of the budget: compacted after the reply, not before the next request.
    // (the point is set as a share of the chat's own history: 0.7 is between 64% and 80% of it, 0.9 past it)
    let share = 0.7;
    agent.apiCompactChars = (m) => Math.round(historyChars(m) / share);
    let events = await runOn(agent, 'three');
    const entry = await ahead(agent);
    const summaries = requests.filter(isSummary).length;
    check('api: a reply that ends near the point starts a summary in the background', entry && entry.made?.summary === 'SUMMARY: cats.' && summaries === 1, J({ summaries, made: entry?.made?.summary }));
    check('api: ... and says nothing during that reply', !notices(events).some((n) => /summarized/.test(n)), J(notices(events)));
    const n0 = requests.length;
    share = 0.1; // (far from the point again: this message's own reply starts no second one)
    events = await runOn(agent, 'four');
    check('api: the next message makes no summary request: it uses the one written', requests.length === n0 + 1 && !isSummary(requests[n0]), requests.length - n0);
    check('api: ... it is applied first, and said', J(requests[n0].messages[0]).includes('earlier_conversation_summary') && notices(events).some((n) => /summarized for the AI while you read/.test(n)), J(notices(events)));
    check('api: ... the replaced turns stay on screen', agent.transcript().map((x) => x.text.slice(0, 5)).join('|').startsWith('one|OK ca|two|OK ca|three'), agent.transcript().map((x) => x.text.slice(0, 5)).join('|'));

    // A rewind before the summary is used: the turns it replaced are gone, so it is dropped.
    share = 0.7;
    await runOn(agent, 'five');
    await ahead(agent);
    const ready = agent.aheadRuns.get(agent.messages);
    check('api: (another one written)', Boolean(ready?.made));
    agent.messages.splice(0, 2); // (as an edit of an early message does)
    const len = agent.messages.length;
    share = 0.1;
    events = await runOn(agent, 'six');
    check('api: a summary of turns that changed since is dropped, not applied', CC.summaryOf(agent.messages) === '' && agent.messages.length === len + 2 && !notices(events).some((n) => /while you read/.test(n)) && !agent.aheadRuns.get(agent.messages), J({ len: agent.messages.length, n: notices(events) }));

    // Past the point that waits, while the summary is still being written: the message waits for that one, never asks twice.
    let release;
    hold = new Promise((r) => { release = r; });
    share = 0.7;
    await runOn(agent, 'seven');
    check('api: (one is being written)', Boolean(agent.aheadRuns.get(agent.messages)) && !agent.aheadRuns.get(agent.messages).made);
    const point = Math.round(historyChars(agent.messages) / 0.9); // (fixed: past it now, well under it once compacted)
    agent.apiCompactChars = () => point;
    const n1 = requests.length;
    const sending = runOn(agent, 'eight');
    setTimeout(release, 50);
    events = await sending;
    hold = null;
    agent.apiCompactChars = (m) => Math.round(historyChars(m) / share);
    check('api: past the point, the message waits for the summary already asked for, and asks no second one', requests.slice(n1).filter(isSummary).length === 0 && notices(events).some((n) => /while you read/.test(n)), J({ extra: requests.slice(n1).filter(isSummary).length, n: notices(events) }));

    // Auto-compact off: nothing in the background, and one written before is not used.
    share = 0.7;
    await runOn(agent, 'nine');
    await ahead(agent);
    auto = false;
    const n2 = requests.length;
    events = await runOn(agent, 'ten');
    check('api: auto-compact turned off: a summary written before is dropped', requests.length === n2 + 1 && !notices(events).some((n) => /summarized/.test(n)), J(notices(events)));
    check('api: ... and none is started', !agent.aheadRuns.get(agent.messages));
  }

  {
    // Claude Code: /compact on a copy of the session (--fork-session), in an engine of its own; the chat moves to the copy.
    const runs = [];
    let reply = (opts) => ({ text: '', sessionId: 'S2', compacted: { trigger: 'manual', pre: 60_000, post: 9_000 }, cost: 0.01, usage: { input_tokens: 1 } });
    let gate = null;
    const released = [];
    const fakeEngine = { run: async (opts) => { runs.push(opts); if (gate) await gate; return reply(opts); } };
    const agent = newAgent(() => null, { claudeCodeFullAccess: () => false, autoModel: () => false, autoCompact: () => true });
    let warmReleased = 0;
    agent.engines = { claudecode: {}, compactEngine: (kind) => (kind === 'claudecode' ? { engine: fakeEngine, release: () => released.push(1) } : null), warmFor: () => ({ release: () => { warmReleased++; } }), busyFor: () => false };
    agent.prewarm = () => false;
    const chat = (tokens, extra = {}) => { const m = [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }, { role: 'assistant', content: [{ type: 'text', text: 'hello' }] }]; m.settings = { model: 'claudecode:sonnet', ccSession: 'S1', context: { tokens, window: 200_000 }, ...extra }; return m; };

    let m = chat(40_000);
    check('claude code: far from where it compacts (~67k), nothing', agent.compactAhead(m) === null && runs.length === 0);
    m = chat(55_000);
    await agent.compactAhead(m, { key: 'chat-1' });
    const run = runs[0];
    check('claude code: near it, /compact runs on a copy of the session, in a one-message engine', run && run.prompt === '/compact' && run.sessionId === 'S1' && run.resume === true && run.forkSession === true && released.length === 1, J(run && { prompt: run.prompt, sessionId: run.sessionId, resume: run.resume, fork: run.forkSession }));
    check('claude code: the chat moves to the compacted copy, its meter to the after-figure', m.settings.ccSession === 'S2' && m.settings.context.tokens === 9_000 && m.settings.context.estimated === true, J(m.settings));
    check('claude code: the chat\'s kept process (old session) is let go', warmReleased === 1, warmReleased);

    // A message came in while it ran: the copy is behind the chat, so it is dropped.
    m = chat(55_000);
    gate = new Promise((r) => setTimeout(r, 30));
    const job = agent.compactAhead(m);
    m.push({ role: 'user', content: [{ type: 'text', text: 'more' }] }, { role: 'assistant', content: [{ type: 'text', text: 'ok' }] });
    await job;
    gate = null;
    check('claude code: a message during it keeps the chat on its own session', m.settings.ccSession === 'S1', m.settings.ccSession);

    // The CLI failed, or didn't compact: nothing changes.
    m = chat(55_000);
    reply = () => ({ text: 'x', sessionId: 'S3', failed: true });
    await agent.compactAhead(m);
    check('claude code: a failed run changes nothing', m.settings.ccSession === 'S1', m.settings.ccSession);
    reply = () => ({ text: 'x', sessionId: 'S3' });
    await agent.compactAhead(m);
    check('claude code: a run that did not compact changes nothing', m.settings.ccSession === 'S1', m.settings.ccSession);

    // Where it compacts is learned from the CLI's own compaction; long chats (Usage saver off) use the model's window.
    m = chat(55_000);
    agent.noteCliContext(m, { compacted: { trigger: 'auto', pre: 80_000, post: 9_000 } }, 'sonnet', () => {});
    check('claude code: the point the CLI compacted at by itself is kept', m.settings.ccCompactAt?.tokens === 80_000 && m.settings.ccCompactAt.long === false, J(m.settings.ccCompactAt));
    m.settings.context = { tokens: 60_000, window: 200_000 };
    runs.length = 0;
    check('claude code: ... and used (60k is under 80% of 80k)', agent.compactAhead(m) === null && runs.length === 0);
    agent.browser.longChats = () => true;
    check('claude code: long chats: its later point (the model window, ~167k), not the one learned under the limit', agent.compactAhead(chat(120_000)) === null && agent.compactAhead(m) === null && runs.length === 0);
    agent.browser.longChats = () => false;
    const saving = chat(120_000);
    await agent.compactAhead(saving);
    check('claude code: the same chat with Usage saver on is compacted', runs.length === 1, runs.length);
    runs.length = 0;
    const noSession = chat(60_000, { ccSession: undefined });
    check('claude code: no session yet: nothing', agent.compactAhead(noSession) === null);
  }

  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
