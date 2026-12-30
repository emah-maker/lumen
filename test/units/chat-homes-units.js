// ai/chat-homes.js: a deleted chat's CLI-engine homes (Antigravity's, Codex's) all go, and the homes of chats that are gone are all
// pruned, through the one list of engines main.js calls. Plain Node, temp folders only.
require('../helpers/_tmp-cleanup'); // removes the temp folders this suite makes when it exits, pass or fail
const fs = require('fs');
const os = require('os');
const path = require('path');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${detail}`}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-chathomes-'));

const homes = require('../../src/ai/chat-homes');
const ag = require('../../src/ai/antigravity');
const cx = require('../../src/ai/codex');

const make = (dir) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'x.txt'), 'x'); return dir; };

(async () => {
  const userData = path.join(tmp, 'userData');
  const engines = [['Antigravity', ag], ['Codex', cx]];
  for (const id of ['a', 'b', 'c', 'chat with spaces']) for (const [, e] of engines) make(e.chatHomeFor(userData, id));

  await homes.removeChatHomes(userData, 'a');
  for (const [name, e] of engines) check(`remove: the deleted chat's ${name} home is gone`, !fs.existsSync(e.chatHomeFor(userData, 'a')));
  for (const [name, e] of engines) check(`remove: other chats' ${name} homes stay`, fs.existsSync(e.chatHomeFor(userData, 'b')) && fs.existsSync(e.chatHomeFor(userData, 'chat with spaces')));
  check('remove: no chat id removes nothing', (await homes.removeChatHomes(userData, '')).every((r) => r === false) && fs.existsSync(ag.chatHomeFor(userData, 'b')));

  const pruned = await homes.pruneChatHomes(userData, new Set(['b', 'chat with spaces']));
  for (const [name, e] of engines) check(`prune: a ${name} home of a chat that is gone is removed`, !fs.existsSync(e.chatHomeFor(userData, 'c')));
  for (const [name, e] of engines) check(`prune: ${name} homes of kept chats stay (a hashed key too)`, fs.existsSync(e.chatHomeFor(userData, 'b')) && fs.existsSync(e.chatHomeFor(userData, 'chat with spaces')));
  check('prune: each engine says what it removed', pruned.length === 2 && pruned.every((g) => JSON.stringify(g) === JSON.stringify(['c'])), JSON.stringify(pruned));
  check('prune: no engine folder yet is not an error', JSON.stringify(await homes.pruneChatHomes(path.join(tmp, 'empty'), new Set(['b']))) === '[[],[]]');

  const mainSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main.js'), 'utf8');
  check('main.js names no CLI engine for chat homes: it calls ai/chat-homes.js', !/\.(removeChatHome|pruneChatHomes)\(/.test(mainSrc.replace(/require\('\.\/ai\/chat-homes'\)\.(removeChatHomes|pruneChatHomes)\(/g, '')) && (mainSrc.match(/require\('\.\/ai\/chat-homes'\)\.removeChatHomes\(/g) || []).length === 2 && (mainSrc.match(/require\('\.\/ai\/chat-homes'\)\.pruneChatHomes\(/g) || []).length === 1);

  // ---------- [temporary chat] its homes go when it is left, at quit and at the next start; only under userData ----------
  const t = path.join(tmp, 'temporary');
  const noteFile = (id) => path.join(t, 'temporary-chats', id);
  for (const id of ['left', 'open', 'normal']) for (const [, e] of engines) make(e.chatHomeFor(t, id));
  homes.noteTemporaryChat(t, 'left');
  homes.noteTemporaryChat(t, 'open');
  homes.noteTemporaryChat(t, 'never sent');
  check('temporary: a chat is noted when it begins (no chat id notes nothing)', fs.existsSync(noteFile('left')) && fs.existsSync(noteFile('open')) && (homes.noteTemporaryChat(t, ''), fs.readdirSync(path.join(t, 'temporary-chats')).length === 3));
  await homes.removeTemporaryChatHomes(t, 'left');
  check('temporary: leaving it removes its homes from every engine, not a normal chat\'s', engines.every(([, e]) => !fs.existsSync(e.chatHomeFor(t, 'left')) && fs.existsSync(e.chatHomeFor(t, 'normal'))));
  for (const [, e] of engines) make(e.chatHomeFor(t, 'left')); // (a process that was still closing wrote again, or Lumen crashed)
  const swept = homes.sweepTemporaryChats(t, new Set(['open']));
  check('temporary: the sweep removes what was left, with no chat history needed', engines.every(([, e]) => !fs.existsSync(e.chatHomeFor(t, 'left'))) && !fs.existsSync(noteFile('left')) && !fs.existsSync(noteFile('never sent')) && swept.includes('left'), JSON.stringify(swept));
  check('temporary: one still in use stays, and so does a normal chat', engines.every(([, e]) => fs.existsSync(e.chatHomeFor(t, 'open')) && fs.existsSync(e.chatHomeFor(t, 'normal'))) && fs.existsSync(noteFile('open')));
  homes.sweepTemporaryChats(t, [], { keepNotes: true });
  check('temporary: quitting removes the one still open', engines.every(([, e]) => !fs.existsSync(e.chatHomeFor(t, 'open')) && fs.existsSync(e.chatHomeFor(t, 'normal'))));
  check('temporary: at quit its note stays, so the next start looks again', fs.existsSync(noteFile('open')));
  homes.sweepTemporaryChats(t);
  check('temporary: the next start drops the note once the folders are gone', !fs.existsSync(noteFile('open')));

  // the quit waits for the processes it stopped, and never longer than its limit
  const { killTree, killedExited } = require('../../src/ai/cli-utils');
  const { EventEmitter } = require('events');
  const fake = () => Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, killed: false, pid: 1, kill() {} });
  const took = async (ms) => { const from = Date.now(); await killedExited(ms); return Date.now() - from; };
  const quiet = () => Object.assign(new EventEmitter(), { on() {} });
  const slow = fake();
  killTree(slow, { platform: 'win32', run: quiet });
  setTimeout(() => slow.emit('exit', 0), 150);
  const waited = await took(3000);
  check('temporary: the wait ends when a stopped process has exited', waited >= 100 && waited < 2500, waited);
  killTree(fake(), { platform: 'win32', run: quiet });
  const bounded = await took(200);
  check('temporary: a process that never exits holds the wait no longer than its limit', bounded >= 150 && bounded < 2000, bounded);
  check('temporary: a profile with none is not an error', JSON.stringify(homes.sweepTemporaryChats(path.join(tmp, 'empty'))) === '[]');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failures ? `\n${failures} FAILED` : '\nAll chat-home checks passed');
  process.exit(failures ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
