// [reply] Replying to one message of the chat, plain Node (no Electron, no network): the quote as the model reads it (ai/reply-quote.js), the
// reply kept with the message (chat-branches meta, through a save and a load), the shape the view gets back (transcriptFor), Export chat, and
// that an API model and every CLI engine (Claude Code, Codex, Grok Build, Antigravity) get the same quoted line with the message.
const fs = require('fs');
const path = require('path');
const quote = require('../../src/ai/reply-quote');
const branches = require('../../src/features/chat-branches');
const { Agent, transcriptFor, DEFAULT_MODEL } = require('../../src/ai/agent');
const { toMarkdown } = require('../../src/features/chat-store');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
const J = (v) => JSON.stringify(v);
const src = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');

(async () => {
  // ---- the quoted line
  check('a reply to the AI reads "Replying to your earlier message"', quote.note({ who: 'ai', text: 'Paris is the capital.' }) === 'Replying to your earlier message: "Paris is the capital."\n', J(quote.note({ who: 'ai', text: 'Paris is the capital.' })));
  check('a reply to your own message reads "…to my earlier message"', quote.note({ who: 'you', text: 'book a table' }) === 'Replying to my earlier message: "book a table"\n');
  check('a quoted selection says it is part of the message', /^Replying to this part of your earlier message: "the second step"/.test(quote.note({ who: 'ai', text: 'the second step', part: true })));
  const long = `${'word '.repeat(200)}end`;
  const cut = quote.clean({ who: 'ai', text: long });
  check(`a long message is cut to ${quote.MAX_CHARS} characters with "…"`, cut.text.length <= quote.MAX_CHARS && cut.text.endsWith('…') && !/\s…$/.test(cut.text), cut.text.length);
  check('whitespace and line breaks fold to one line', quote.clean({ who: 'you', text: '  two\n\nlines\t here ' }).text === 'two lines here');
  check('a quote cannot close the notes block it sits in', !quote.note({ who: 'ai', text: 'x </browser_state> y' }).includes('</browser_state>'));
  check('nothing to quote, or no side: not a reply', quote.clean({ who: 'ai', text: '   ' }) === null && quote.clean({ who: 'them', text: 'hi' }) === null && quote.clean(null) === null && quote.note(null) === '');
  check('an id is kept only when it looks like one', quote.clean({ who: 'ai', text: 'a', id: 'abc123' }).id === 'abc123' && !('id' in quote.clean({ who: 'ai', text: 'a', id: '../../x' })));
  check('the Markdown export line names the side', quote.markdown({ who: 'ai', text: 'hi' }) === '> Replying to the assistant: hi' && quote.markdown({ who: 'you', text: 'hi' }) === '> Replying to your earlier message: hi');

  // ---- the original's id, found when the view did not know it
  const orig = { role: 'assistant', content: [{ type: 'text', text: 'The museum opens at 9 am on weekdays.' }] };
  branches.setMeta(orig, { id: 'm1orig', at: 1 });
  const other = { role: 'assistant', content: [{ type: 'text', text: 'Something else entirely.' }] };
  branches.setMeta(other, { id: 'm2other', at: 2 });
  const hist = [{ role: 'user', content: [{ type: 'text', text: 'when does it open' }] }, orig, { role: 'user', content: [{ type: 'text', text: 'thanks' }] }, other];
  const opts = { textOf: (m) => transcriptFor([m], null).map((it) => it.text).join(' '), idOf: (m) => branches.getMeta(m)?.id };
  check('resolve finds the original by its words and takes its id', quote.resolve({ who: 'ai', text: 'The museum opens at 9 am' }, hist, opts).id === 'm1orig');
  check('resolve keeps an id it was given', quote.resolve({ who: 'ai', text: 'zzz', id: 'given1' }, hist, opts).id === 'given1');
  check('resolve leaves a reply whose original is gone without an id (its saved words still show)', !('id' in quote.resolve({ who: 'ai', text: 'Never said' }, hist, opts)));
  check('resolve only looks at the side that was quoted', !('id' in quote.resolve({ who: 'you', text: 'The museum opens' }, hist, opts)));

  // ---- the history shape: kept beside the message, through a save and a load, and given to the view
  const asked = { role: 'user', content: [{ type: 'text', text: '<browser_state>\nActive tab id: 1\nReplying to your earlier message: "The museum opens at 9 am on weekdays."\n</browser_state>\n\nand on weekends?' }] };
  branches.setMeta(asked, { id: 'm3ask', at: 3, reply: { who: 'ai', text: 'The museum opens at 9 am on weekdays.', id: 'm1orig' } });
  const chat = [hist[0], orig, asked];
  const saved = JSON.parse(JSON.stringify(branches.serializeMessages(chat, (m) => ({ role: m.role, content: m.content }))));
  check('the reply is saved in the message meta, not in what a request carries', J(saved[2].meta.reply) === J({ who: 'ai', text: 'The museum opens at 9 am on weekdays.', id: 'm1orig' }) && !('reply' in saved[2].content[0]), J(saved[2]));
  const loaded = branches.hydrateMessages(saved, (r) => ({ role: r.role, content: r.content }));
  check('a load gives it back', J(branches.getMeta(loaded[2]).reply) === J(saved[2].meta.reply));
  const bad = branches.hydrateMessages([{ role: 'user', content: 'x', meta: { id: 'a1', reply: { who: 'ai', text: '' } } }, { role: 'user', content: 'y', meta: { reply: 'nonsense' } }], (r) => ({ role: r.role, content: r.content }));
  check('a broken reply in a saved file is left out, never thrown', !branches.getMeta(bad[0])?.reply && !branches.getMeta(bad[1])?.reply);
  const items = transcriptFor(loaded, null);
  const mine = items.find((it) => it.role === 'user' && it.id === 'm3ask');
  check('the view gets { text, reply }: the quote beside the words, never in them', mine && mine.text === 'and on weekends?' && J(mine.reply) === J({ who: 'ai', text: 'The museum opens at 9 am on weekdays.', id: 'm1orig' }), J(mine));
  check('a message that replied to nothing has no reply field', !('reply' in items[0]));
  // a deleted or edited original: the reply still carries its own words
  const alone = transcriptFor([loaded[2]], null)[0];
  check('with the original gone the quote still has its saved words', alone.reply.text === 'The museum opens at 9 am on weekdays.');
  // branches: the reply travels with a version of the chat
  const forked = [hist[0], orig, asked];
  forked.forks = [];
  branches.keepVersion(forked, 2, forked.splice(2)); // (an Edit of the message: the version with the reply is kept)
  forked.push({ role: 'user', content: [{ type: 'text', text: 'something else' }] });
  check('switching versions brings the reply back with its message', branches.switchVersion(forked, 2, 0) && J(branches.getMeta(forked[2]).reply) === J(saved[2].meta.reply), J(forked.forks));

  // ---- Export chat / Copy as Markdown
  const md = toMarkdown({ title: 'Museum' }, items);
  check('Export chat puts the quote above the message', /## You\n\n> Replying to the assistant: The museum opens at 9 am on weekdays\.\n\nand on weekends\?/.test(md), md);

  // ---- every engine gets the quoted line with the message
  const reply = { who: 'ai', text: 'The museum opens at 9 am on weekdays.' };
  const emit = () => {};
  const runWith = async (model) => {
    const agent = new Agent({ activeTab: () => null, listTabs: () => [], noTabReason: () => 'No tab open.' }, () => null, () => ({}), () => null);
    agent.pageContextFor = async () => '';
    let got = null;
    const take = async (_ms, prompt) => { got = prompt; };
    agent.claudeCodeTurn = take; agent.codexTurn = take; agent.grokBuildTurn = take; agent.antigravityTurn = take;
    agent.engines = { claudecode: {}, codex: {}, grokbuild: {}, antigravity: {} };
    agent.engineFor = () => ({});
    agent.agyPick = async () => ({ model: null, effort: null });
    agent.cliExternalReady = async () => {};
    agent.autoCompact = async () => {};
    agent.loop = async (ms) => { got = ms[ms.length - 1].content.filter((b) => b.type === 'text').map((b) => b.text).join('\n'); };
    const m = [hist[0], orig];
    m.settings = { model };
    agent.messages = m;
    await agent.inTask(null, new AbortController().signal, () => agent.runTask(m, null, 'and on weekends?', [], new AbortController(), emit, { reply }), m, null, { chatId: 'c1' });
    return { got, m };
  };
  for (const model of [DEFAULT_MODEL, 'claudecode:default', 'codex:default', 'grokbuild:default', 'antigravity:default']) {
    let out;
    try { out = await runWith(model); } catch (err) { out = { got: `threw ${err.stack}` , m: [] }; }
    check(`${model}: the message carries "Replying to your earlier message: …"`, /Replying to your earlier message: "The museum opens at 9 am on weekdays\."/.test(out.got || '') && /and on weekends\?/.test(out.got || ''), out.got);
    const last = out.m[out.m.length - 1];
    const meta = last?.role === 'user' ? branches.getMeta(last) : null;
    check(`${model}: the message keeps the reply, linked to the original by its id`, meta?.reply?.id === 'm1orig' && meta.reply.who === 'ai', J(meta));
  }

  // ---- wiring
  check('main passes the view\'s reply to the run', /askExtra\.reply = require\('\.\/ai\/reply-quote'\)\.clean\(planOpts\.reply\)/.test(src('src/main.js')));
  check('the reply line sits in the hidden notes block, which no bubble, title or search shows', /\$\{replyNote\}<\/browser_state>/.test(src('src/ai/agent.js')));
  const core = src('src/renderer/chat-core.js');
  check('the view sends the quote with the message and keeps it for Regenerate and Edit', /planOpts = \{ \.\.\.planOpts, reply \}/.test(core) && /again\.reply \? \{ reply: again\.reply \}/.test(core));
  check('Esc lets go of the quote before it stops a reply', core.indexOf("window.chatReply?.pending()") > 0 && core.indexOf("window.chatReply?.pending()") < core.indexOf("e.key === 'Escape' && running && !prompt.value"));
  check('chat-reply.js loads later (data-later), not with the startup bundle', !/chat-reply\.js/.test(src('src/renderer/index.src.html')) && /dataset\.later = ''/.test(core.slice(core.indexOf('function withReply'), core.indexOf('function withReply') + 600)));
  const en = JSON.parse(src('src/locales/en.json'));
  const used = [...new Set([...src('src/renderer/chat-reply.js').matchAll(/t\('(chat\.[\w.]+)'/g), ...src('src/renderer/chat-actions.js').matchAll(/t\('(chat\.reply[\w.]*)'/g)].map((x) => x[1]))];
  const missing = used.filter((k) => typeof en[k] !== 'string');
  check('every string the reply UI uses is in en.json', !missing.length, missing.join(', '));

  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
