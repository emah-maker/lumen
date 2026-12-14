// [reply] Replying to one message of the chat, as in a messaging app (renderer/chat-reply.js draws it). Plain data, no Electron.
//
// A reply is { who, text, id?, part? }:
//   who   'ai' (a reply of the AI's) or 'you' (a message of the user's)
//   text  the quoted words, whitespace folded and cut at MAX_CHARS: kept with the message (its meta, features/chat-branches.js), so the
//         quote still shows when the original is edited, deleted or on another version of the chat
//   id    the original message's id (chat-branches meta), when it is known: the quote links to it
//   part  true when only a selection of the message was quoted
// The model is told in the message's hidden notes (<browser_state>, never shown in the bubble), the same for every engine:
//   Replying to your earlier message: "…"   (the AI's)        Replying to my earlier message: "…"   (the user's own)
const MAX_CHARS = 300;

// Folded to one line and cut at `max` characters (a word is not split when a space is near), with "…" when cut.
function snip(text, max = MAX_CHARS) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.7 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

// A reply as the view sent it, checked: null when it is not one.
function clean(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const who = raw.who === 'ai' || raw.who === 'you' ? raw.who : null;
  const text = snip(raw.text);
  if (!who || !text) return null;
  return { who, text, ...(typeof raw.id === 'string' && /^[\w-]{1,24}$/.test(raw.id) ? { id: raw.id } : {}), ...(raw.part === true ? { part: true } : {}) };
}

// The line the model reads. A "</" in the quote can't close the notes block it sits in.
function note(reply) {
  const r = clean(reply);
  if (!r) return '';
  const whose = r.who === 'ai' ? 'your' : 'my';
  const what = r.part ? `this part of ${whose} earlier message` : `${whose} earlier message`;
  return `Replying to ${what}: "${r.text.replace(/<\//g, '<​/')}"\n`;
}

// The original's id, when the view did not know it (a message drawn live, before the chat was saved): the latest message of that side whose
// words hold the quote. `textOf(m)`: a message's own words; `idOf(m)`: its id. Returns the reply with the id, or as it was.
function resolve(reply, messages, { textOf, idOf }) {
  const r = clean(reply);
  if (!r || r.id || !Array.isArray(messages)) return r;
  const role = r.who === 'ai' ? 'assistant' : 'user';
  const probe = r.text.replace(/…$/, '').slice(0, 80).trim();
  if (!probe) return r;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role !== role) continue;
    let words;
    try { words = String(textOf(m) || '').replace(/\s+/g, ' '); } catch { continue; }
    if (!words.includes(probe)) continue;
    const id = idOf(m);
    return typeof id === 'string' && /^[\w-]{1,24}$/.test(id) ? { ...r, id } : r;
  }
  return r;
}

// The quote as Markdown, for Export chat and Copy as Markdown: "> Replying to the assistant: …".
function markdown(reply) {
  const r = clean(reply);
  if (!r) return '';
  return `> ${r.who === 'ai' ? 'Replying to the assistant' : 'Replying to your earlier message'}: ${r.text}`;
}

module.exports = { MAX_CHARS, snip, clean, note, resolve, markdown };
