// Asking the chat to read aloud, in words (renderer/read-aloud.js): typed in the box or dictated, for every AI engine, with no tool for the AI.
//  - parse(text): a message that is ONLY a read-aloud command ("read it aloud", "read this to me", "read the page out loud", "stop reading")
//    is handled here and never sent to the AI. Returns { kind: 'reply' } (read the last reply in this chat), { kind: 'page' } (read the
//    article in the tab), { kind: 'stop', explicit } or null. A bare "stop" is explicit:false: it stops the voice only while one is speaking
//    (otherwise it is an ordinary message).
//  - wantsReadAloud(text): an ordinary request that also asks for it ("summarize this page and read it to me", "..., and read your answer
//    aloud"): sent to the AI unchanged, and its reply is read when it finishes.
// Conservative on purpose: the whole message must be the command, so "read this article and tell me what it says" and "how do I read a file
// aloud in Python" go to the AI as they are. English only (the phrases are matched, not shown: what the page says comes from the locale).
// Loaded by the chat pages (lazily, on a message that mentions reading or speaking) and unit-tested in Node.
(function (root) {
  const OBJ = "(?:it|that|this|them|that one|this one|the (?:last |latest |previous |whole )?(?:answer|reply|response|message)|your (?:last |latest |previous |whole )?(?:answer|reply|response|message)|what you (?:just )?(?:said|wrote))";
  const PAGE = '(?:page|article|tab|post|story|document|site|website|webpage|web page|blog post|text)';
  const LOUD = '(?:aloud|out loud)';
  const PRE = /^(?:(?:ok(?:ay)?|hey|hi|so|now|and|then|alright|right)[,\s]+)*(?:(?:can|could|would|will) you(?: please)?[,\s]+|i(?:'d| would) like you to |i want you to |go ahead and |please[,\s]+|just |lumen[,\s]+)*/;
  const POST = /(?:[,\s]+(?:please|pls|for me|now|thanks|thank you|lumen))+$/;

  const norm = (text) => String(text || '').toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().replace(/[.!?,\s]+$/g, '').replace(PRE, '').replace(POST, '').trim();
  const re = (src) => new RegExp(`^${src}$`);
  const REPLY = [
    re(`read(?: ${OBJ})?(?: back)? ${LOUD}(?: to me)?`),
    re(`read ${OBJ}(?: back)? to me(?: ${LOUD})?`),
    re(`read ${LOUD} ${OBJ}`),
    re(`(?:read|say|speak) ${OBJ} ${LOUD}(?: to me)?`),
    re(`(?:read|speak) ${LOUD}`),
    re(`read me ${OBJ}(?: ${LOUD})?`),
  ];
  const PAGES = [
    re(`read (?:the |this |that |my |current |the current )?(?:current |open |front )?${PAGE}(?: (?:i'?m (?:on|looking at)|i have open|in front|that'?s open))? (?:${LOUD}(?: to me)?|to me(?: ${LOUD})?)`),
    re(`read ${LOUD} (?:the |this |that |my |the current )?(?:current )?${PAGE}`),
    re(`read me (?:the |this |that |my |the current )?(?:current )?${PAGE}(?: ${LOUD})?`),
  ];
  const STOP_EXPLICIT = re(`(?:stop|cancel|end|quit|pause) (?:the )?(?:reading|talking|speaking|read aloud|reading aloud|reading out loud|reading it|reading that|voice|audio|playback)(?: ${LOUD})?`);
  const STOP_BARE = /^(?:stop|stop it|stop that|quiet|shush|be quiet|that'?s enough)$/;

  function parse(text) {
    const s = norm(text);
    if (!s || s.length > 120) return null;
    if (REPLY.some((r) => r.test(s))) return { kind: 'reply' };
    if (PAGES.some((r) => r.test(s))) return { kind: 'page' };
    if (STOP_EXPLICIT.test(s)) return { kind: 'stop', explicit: true };
    if (STOP_BARE.test(s)) return { kind: 'stop', explicit: false };
    return null;
  }

  // "..., and read it to me" at the end of a request: the part after and / then / a comma is a read-aloud of the reply.
  const TAIL = new RegExp(`(?:[,;:.]\\s+|[,;:]\\s*|\\s(?:and|then|&|and then|and also|and please|then please)\\s+)(?:please\\s+)?(?:also\\s+)?(?:read|say|speak)\\s+(?:${OBJ}|(?:the |your )?(?:result|results|summary|translation|list|code|explanation|text))(?:\\s+back)?\\s+(?:${LOUD}(?:\\s+to me)?|to me(?:\\s+${LOUD})?)$`);
  const TAIL_BARE = new RegExp(`(?:[,;]\\s*|\\s(?:and|then|and then)\\s+)(?:please\\s+)?(?:read|speak)\\s+${LOUD}(?:\\s+to me)?$`); // "..., and read aloud"
  function wantsReadAloud(text) {
    const raw = String(text || '').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();
    if (!raw || raw.length > 4000 || parse(raw)) return false;
    const s = raw.toLowerCase().replace(/[.!?\s]+$/g, '').replace(POST, '').trim();
    return TAIL.test(s) || TAIL_BARE.test(s);
  }

  const api = { parse, wantsReadAloud };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.lumenReadAloudCommand = api;
})(typeof window !== 'undefined' ? window : globalThis);
