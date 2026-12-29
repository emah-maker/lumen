// [corrections] "Remember this?" after the user corrects the AI (ai/memory.js offer / accept and the tool's `suggest`, agent.js memoryTool, the card's
// wiring): a suggestion writes nothing, the user's Save writes once, a note turned down isn't offered again in that chat, secrets are refused, Auto-allow
// and Bypass permissions answer nothing, and temporary chats, background tasks and outside agents never get it. Plain Node: no Electron, no network.
require('../helpers/_tmp-cleanup'); // removes the temp folders this suite makes when it exits, pass or fail
const fs = require('fs');
const os = require('os');
const path = require('path');
const M = require('../../src/ai/memory');
const { Agent } = require('../../src/ai/agent');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`); };
const src = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
const message = async (fn) => { try { await fn(); return ''; } catch (err) { return err.message; } };
const J = JSON.stringify;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-memory-offer-'));
let writes = 0;
const make = (name) => M.createMemoryStore({ file: path.join(dir, name), encrypt: (t) => { writes++; return Buffer.from(t).toString('base64'); }, decrypt: (b) => Buffer.from(b, 'base64').toString() });
const P1 = 'aaaaaaaaaaaaaaaa';

(async () => {
  // ---- the store
  {
    const s = make('store.json');
    const o = s.offer({ text: '  Prices in\n euros ', source: 'c1' });
    check('offer: gives a token and the cleaned text, and writes nothing', /^o\d+$/.test(o.token) && o.text === 'Prices in euros' && writes === 0 && s.list().length === 0 && !fs.existsSync(path.join(dir, 'store.json')));
    const r = s.accept(o.token);
    check('accept: saves it as add does (id, chat, Undo token)', r.entry.text === 'Prices in euros' && r.entry.source === 'c1' && r.token && s.list().length === 1 && writes === 1);
    const again = s.accept(o.token);
    check('accept: a second click writes nothing more and answers the same entry', again.entry.id === r.entry.id && s.list().length === 1 && writes === 1);
    check('offer: what is saved already is not offered, whatever the case and punctuation', s.offer({ text: 'prices, in EUROS.', source: 'c2' }).entry?.id === r.entry.id);
    check('accept: the save can be undone; the used card then saves nothing', s.undo(r.token) && s.list().length === 0 && s.accept(o.token) === null && s.list().length === 0);
    check('offer: a note taken back is not offered again in that chat', s.offer({ text: 'Prices in euros', source: 'c1' }).repeat === true);
    check('accept: an unknown token saves nothing', s.accept('o999') === null && s.accept('m1') === null && s.accept(undefined) === null);

    const d = s.offer({ text: 'Always answer with short bullet lists', source: 'c1' });
    check('declined (or left alone): not offered again in that chat, nor reworded', d.token && s.offer({ text: 'always answer with short bullet lists!', source: 'c1' }).repeat && s.offer({ text: 'Answer always with short bullet lists please', source: 'c1' }).repeat);
    check('...another chat may still offer it', Boolean(s.offer({ text: 'Always answer with short bullet lists', source: 'c9' }).token));

    const old = s.add({ text: 'The robot arm project budget limit is 4000 dollars' });
    const fix = s.offer({ text: 'The robot arm project budget limit is 5000 dollars', source: 'c1' });
    const merged = fix.token && s.accept(fix.token);
    check('a correction of a saved note is offered, and Save updates that note', merged?.merged?.text === old.entry.text && s.list().filter((e) => /robot arm/.test(e.text)).length === 1 && /5000/.test(s.list().find((e) => /robot arm/.test(e.text)).text), J(fix));
    const later = s.offer({ text: 'The robot arm project budget limit is 6000 dollars', source: 'c1' });
    check('...and a later correction of a note that was kept is offered too', Boolean(later.token), J(later));

    const p = s.offer({ text: 'Drawings use inches', source: 'c3', project: P1 });
    check('a project chat\'s note is saved for that project', s.accept(p.token).entry.project === P1);
    const gone = s.offer({ text: 'Tolerances are in microns', source: 'c3', project: P1 });
    s.dropProject(P1);
    check('a deleted project\'s offers go with it', s.accept(gone.token) === null && !s.list().some((e) => e.project === P1));

    const n = s.list().length;
    const why = await message(() => s.offer({ text: 'my password is hunter2', source: 'c1' }));
    check('secrets: refused before a card is shown', /password/.test(why) && /card number/.test(await message(() => s.offer({ text: '4111 1111 1111 1111', source: 'c1' }))) && s.list().length === n);
  }
  // ---- the agent: who may offer, and what the permission modes do
  {
    const state = { on: true, temporary: false };
    const store = make('agent.json');
    let approvals = 0;
    const browser = {
      autoApprove: () => true, bypassPermissions: () => true, // Auto-allow and Bypass permissions, both on
      memory: { on: () => state.on, store: () => store, chatSearch: () => false, chatIdOf: (c) => c.id, isTemporary: () => state.temporary },
    };
    const agent = new Agent(browser, () => null, () => ({}));
    const ask = agent.askApproval.bind(agent);
    agent.askApproval = (...a) => { approvals++; return ask(...a); };
    const newChat = (id, extra = {}) => Object.assign([], { id, settings: { model: 'claude-opus-5-5' }, ...extra });
    // One reply in `chat` that makes these tool calls, as the run does: the permission check, then the tool.
    const reply = async (chat, inputs, gate = {}) => {
      const events = [];
      const out = [];
      await agent.inTask(null, new AbortController().signal, async () => {
        for (const input of inputs) {
          try { await agent.ensureAllowed('memory', (e) => events.push(e), new AbortController().signal, { who: 'Claude', input, ...gate }); out.push(await agent.memoryTool(input)); } catch (err) { out.push(`ERROR ${err.message}`); }
        }
      }, chat);
      return { out, offers: events.filter((e) => e.type === 'memory' && e.action === 'offer'), events };
    };
    const suggest = (text) => ({ action: 'suggest', text });

    const before = writes;
    const a = await reply(newChat('a'), [suggest('Prices in euros')]);
    check('agent: suggest asks for a card with the exact note and tells the model nothing is saved', a.offers.length === 1 && a.offers[0].text === 'Prices in euros' && a.offers[0].tainted === false && /Nothing is saved unless/.test(a.out[0]), J(a));
    check('Bypass permissions and Auto-allow don\'t accept it: nothing saved, no approval asked or answered, no "Allowed automatically" step', writes === before && store.list().length === 0 && approvals === 0 && a.events.length === 1, J(a.events));
    const t = await reply(newChat('t', { tainted: true }), [suggest('Prices in dollars')]);
    check('...in a chat that read outside content too: still only a card, which says so', t.offers.length === 1 && t.offers[0].tainted === true && approvals === 0 && store.list().length === 0, J(t));
    const cli = await reply(newChat('cli', { settings: { model: 'codex:default' } }), [suggest('Prices in yen')]);
    check('...and a command-line engine\'s chat counts as one', cli.offers[0]?.tainted === true);

    const two = await reply(newChat('b'), [suggest('Use metric units'), suggest('Write in British English')]);
    check('at most one offer per reply', two.offers.length === 1 && two.offers[0].text === 'Use metric units' && /Not offered/.test(two.out[1]), J(two));
    const chat = newChat('d');
    await reply(chat, [suggest('Skip the summary at the end')]);
    const re = await reply(chat, [suggest('Skip the summary at the end.')]);
    check('a declined note is not offered again in a later reply of that chat', re.offers.length === 0 && /Do not offer it again/.test(re.out[0]), J(re));
    const next = await reply(chat, [suggest('Dates as day, month, year')]);
    check('...a different one is', next.offers.length === 1);

    const secret = await reply(newChat('s'), [suggest('my password is hunter2'), suggest('Call me Sam')]);
    check('secrets: refused with no card, and the reply may still offer something else', /ERROR Not saved: it looks like a password/.test(secret.out[0]) && secret.offers.length === 1 && secret.offers[0].text === 'Call me Sam', J(secret));

    const none = (r) => r.offers.length === 0 && r.out.every((o) => /^ERROR|^Not offered/.test(o));
    state.on = false;
    const off = newChat('off');
    check('Memory off: the tool isn\'t offered to the model and a suggestion is refused', !agent.memoryOffered(off) && none(await reply(off, [suggest('Likes tea with milk')])));
    state.on = true;
    state.temporary = true;
    check('a temporary chat: the same', !agent.memoryOffered(newChat('tmp')) && none(await reply(newChat('tmp'), [suggest('Likes tea with milk')])));
    state.temporary = false;
    check('a background task (noMemory): the same', none(await reply(newChat('bg', { settings: { model: 'claude-opus-5-5', noMemory: true } }), [suggest('Likes tea with milk')])));
    check('nobody in the chat to ask: no offer', none(await reply(newChat('na'), [suggest('Likes tea with milk')], { noAsk: true })));
    const ext = await reply(newChat('x'), [suggest('Likes tea with milk')], { external: true });
    check('an outside agent over MCP: unknown tool', none(ext) && /Unknown tool/.test(ext.out[0]), J(ext));
    check('nothing in all of this was written', writes === before && store.list().length === 0);
    check('the step label says it is an offer', (await agent.describeStep('memory', suggest('Prices in euros'))) === 'Offering to remember “Prices in euros”');
    check('the tool description grew by nothing (759 characters of schema before)', J(M.TOOL).length <= 759, J(M.TOOL).length);
  }
  // ---- the wiring
  {
    const main = src('src/main.js');
    const skills = src('src/renderer/skills.js');
    check('main: an offer is held to the end of the run and is that reply\'s only card (the skill card is the else)', /msg\.action === 'offer'\) \{ run\.noteOffer \|\|= msg; return; \}/.test(main) && /kind: 'memory', token, text, project, tainted \}\);\s+\} else if \(msg\.type === 'done' && !run\.deleted\) \{ \/\/ \[skills\]/.test(main));
    check('main: Save is refused once Memory is off', /if \(token\.startsWith\('o'\)\) \{\s+if \(!memoryOn\(\)\) return false;/.test(main));
    check('the only caller of accept is that handler', (main.match(/\.accept\(token\)/g) || []).length === 1 && !/\.accept\(/.test(src('src/ai/agent.js')));
    check('the card is in the bundle and its text in en.json', /note-offer-text/.test(src('src/renderer/ui.bundle.js')) && [...skills.matchAll(/tr\('(memory\.[A-Za-z]+)'/g)].every((m) => typeof JSON.parse(src('src/locales/en.json'))[m[1]] === 'string'));
  }

  console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
