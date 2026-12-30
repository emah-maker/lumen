// The CLI engines that keep a home folder per chat (cli-utils.js chatHomes): named here once, so a deleted chat's homes all go
// (removeChatHomes) and the homes of chats that are gone are all pruned (pruneChatHomes) without main.js listing each engine.
// Each engine's module loads only when this is called; one engine failing never stops the others. Both resolve once every engine is done
// (main.js does not wait; the tests do).
const fs = require('fs');
const path = require('path');
const ENGINES = [() => require('./antigravity'), () => require('./codex')]; // Antigravity (conversation), Codex (thread)

function removeChatHomes(userData, chatId) {
  return Promise.all(ENGINES.map((engine) => engine().removeChatHome(userData, chatId).catch(() => false)));
}
// `keep`: the ids of every chat still there (never an empty list from a history that could not be read).
function pruneChatHomes(userData, keep) {
  return Promise.all(ENGINES.map((engine) => engine().pruneChatHomes(userData, keep).catch(() => [])));
}

// [temporary chat] A temporary chat is never in the history, so pruning alone would keep its homes for as long as that history is
// empty. Its homes hold the conversation, with every picture the AI was shown (agy keeps them). It is noted here when it begins
// (<userData>/temporary-chats/<key>, an empty file), and its homes are removed when the user leaves it (main.js
// leftTemporaryChat); sweepTemporaryChats removes what a quit or a crash left, at quit and at the next start.
// Only folders under <userData> are touched, never a CLI's own home in the user's folder.
const HOME_DIRS = ['antigravity-chats', 'codex-chats']; // the folders of the ENGINES above
const temporaryDir = (userData) => path.join(userData, 'temporary-chats');
const keyOf = (chatId) => require('./cli-utils').chatHomes('temporary-chats').chatKey(chatId);

function noteTemporaryChat(userData, chatId) {
  if (!chatId) return;
  try {
    fs.mkdirSync(temporaryDir(userData), { recursive: true });
    fs.writeFileSync(path.join(temporaryDir(userData), keyOf(chatId)), '');
  } catch { /* leaving the chat still removes its homes */ }
}

// Removes one key's homes; true when both are really gone (a process still holding one: false).
function removeHomes(userData, key) {
  let gone = true;
  for (const dir of HOME_DIRS) {
    const home = path.join(userData, dir, key);
    try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 }); } catch { /* in use: next time */ }
    if (fs.existsSync(home)) gone = false;
  }
  return gone;
}

// The user left it: its homes go now, synchronously (the caller has just checked that no one uses them). The note stays for the
// sweep, in case a process still held one.
function removeTemporaryChatHomes(userData, chatId) { return removeHomes(userData, keyOf(chatId)); }

// Synchronous (it runs while Lumen quits). `open`: temporary chats still in use. A note stays until both folders are really gone,
// and past that with `keepNotes` (at quit: a process on its way out could still write, so the next start looks again).
// Returns the keys cleared.
function sweepTemporaryChats(userData, open = [], { keepNotes = false } = {}) {
  const busy = new Set([...open].filter(Boolean).map(keyOf));
  let notes;
  try { notes = fs.readdirSync(temporaryDir(userData)); } catch { return []; }
  return notes.filter((key) => {
    if (busy.has(key)) return false;
    const gone = removeHomes(userData, key);
    if (gone && !keepNotes) { try { fs.rmSync(path.join(temporaryDir(userData), key), { force: true }); } catch { /* next time */ } }
    return gone;
  });
}

module.exports = { removeChatHomes, pruneChatHomes, noteTemporaryChat, removeTemporaryChatHomes, sweepTemporaryChats };
