// Read aloud in the chat (the sidebar and lumen://chat): the reply's Read aloud button, and asking for it in words. Loaded on the first press of
// the button and the first message that mentions reading (window.loadReadAloud, chat-core.js); nothing here is in the startup bundle.
//
// Which voice: the natural on-device one (Kokoro: main downloads it once, makes the audio a piece at a time, tts-player.js plays it) where
// Settings → Read aloud voices and the computer allow, else the computer's own voices (speechSynthesis), which is also the quiet fallback when
// the natural one cannot start. The first press on a computer that could download it asks once (a small row under the reply): the answer is
// remembered. The text never leaves the computer either way.
//
// In words (fromComposer, called by sendComposer for a message that mentions reading): "read it aloud" and the like read the last reply and are
// never sent to the AI; "read the page aloud" reads the tab's article; "stop reading" stops. "...and read it to me" in a request is sent to the AI as
// it is, and its reply is read when it ends (the reply-done event). Matching: ai/read-aloud-command.js; the text of a reply: ai/tts-text.js.
(() => {
  const tr = (key, english) => (window.chatTr ? window.chatTr(key, english) : english);
  const fill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (_m, k) => (k in vars ? vars[k] : `{${k}}`));
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  const SPEAK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6.2h2.2L8 3.5v9L4.7 9.8H2.5z"/><path d="M10.5 5.8a3.2 3.2 0 0 1 0 4.4M12.2 4a5.6 5.6 0 0 1 0 8"/></svg>';
  const STOP = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="4.5" y="4.5" width="7" height="7" rx="1.2"/></svg>';
  const messages = () => document.getElementById('messages');
  const tts = () => window.assistant?.tts;
  const AUTO_MS = 10 * 60 * 1000; // a request that asked for it is read when its reply ends, if that is within this

  let seq = 0;
  let current = null; // { token, bubble, button, kind, parts, row, phase, player, speech, pending, lastBegun, system }
  let armed = null; // { at }: the next reply to end is read aloud
  let known = null; // the last tts.status() (so a press with the computer's voices starts at once, in the same turn as the click)
  let listening = false;

  const refresh = () => (tts()?.status ? tts().status().then((s) => { known = s; return s; }).catch(() => known) : Promise.resolve(null));

  // ---- the button and the row
  function paintButton(button, on) {
    if (!button) return;
    button.innerHTML = on ? STOP : SPEAK;
    button.classList.toggle('on', on);
    button.setAttribute('aria-pressed', String(on));
    button.setAttribute('aria-label', on ? tr('chatpage.stopReading', 'Stop reading') : tr('chatpage.readAloud', 'Read aloud')); // (the tooltip is drawn from the label, as on the other reply buttons)
  }
  const megabytes = (bytes) => `${Math.max(1, Math.round((bytes || 350e6) / 1e6 / 10) * 10)} MB`;
  const actionButton = (label, onclick) => el('button', { type: 'button', className: 'notice-action', textContent: label, onclick });

  // The row under the reply says what is happening. phase: ask | downloading | loading | reading | error | note. Gone when reading ends.
  function setRow(phase, detail = {}) {
    const c = current;
    if (!c) return;
    c.phase = phase;
    const wantRow = phase !== 'reading' || c.kind !== 'button';
    if (!wantRow) { c.row?.remove(); c.row = null; return; }
    if (!c.row) {
      c.row = el('div', { className: 'notice read-aloud-status' });
      c.row.setAttribute('role', 'status');
      if (c.bubble?.isConnected) c.bubble.after(c.row); else messages()?.append(c.row);
    }
    const row = c.row;
    row.dataset.phase = phase;
    row.replaceChildren();
    const say = (text) => row.append(el('span', { className: 'ra-text', textContent: text }));
    if (phase === 'ask') {
      row.append(
        actionButton(fill(tr('readAloud.ask.natural', 'Natural voice: download once (about {size})'), { size: megabytes(known?.bytesNeeded) }), () => answer('natural')),
        actionButton(tr('readAloud.ask.system', 'Use this computer\'s voices'), () => answer('system')),
      );
    } else if (phase === 'downloading') {
      say(fill(tr('readAloud.downloading', 'Downloading the natural voice… {percent}%'), { percent: String(detail.percent ?? 0) }));
      row.append(actionButton(tr('readAloud.cancel', 'Cancel'), () => stop()));
    } else if (phase === 'loading') {
      say(tr('readAloud.loading', 'Starting the voice…'));
      row.append(actionButton(tr('readAloud.cancel', 'Cancel'), () => stop()));
    } else if (phase === 'reading') {
      say(c.kind === 'page' ? tr('readAloud.reading.page', 'Reading the page aloud') : c.kind === 'selection' ? tr('readAloud.reading.selection', 'Reading the selection aloud') : tr('readAloud.reading.reply', 'Reading the reply aloud'));
      row.append(actionButton(tr('readAloud.stop', 'Stop'), () => stop()));
    } else {
      say(detail.text || '');
    }
  }

  function note(text, ms = 4500) { // a line with nothing to stop: "There is no reply to read yet."
    const row = el('div', { className: 'notice read-aloud-status', textContent: text });
    row.setAttribute('role', 'status');
    row.dataset.phase = 'note';
    messages()?.append(row);
    setTimeout(() => row.remove(), ms);
    return row;
  }

  // ---- ending
  function end(c = current) {
    if (!c) return;
    if (current === c) current = null;
    try { c.player?.stop(); } catch { /* none */ }
    try { if (c.system) window.speechSynthesis.cancel(); } catch { /* none */ }
    if (c.speech?.id != null) { try { tts()?.cancel(c.speech.id); } catch { /* gone */ } } else if (c.asked) { try { tts()?.cancel(); } catch { /* gone */ } }
    paintButton(c.button, false);
    c.row?.remove();
    c.row = null;
  }
  function stop() { end(current); }

  // ---- the computer's own voices
  function speakSystem(c) {
    c.system = true;
    const synth = window.speechSynthesis;
    if (!synth) { end(c); return; }
    try { synth.cancel(); } catch { /* none */ }
    const from = Math.max(0, c.fromPart || 0);
    const parts = c.parts.slice(from);
    if (!parts.length) { end(c); return; }
    setRow('reading');
    parts.forEach((part, i) => {
      const u = new SpeechSynthesisUtterance(part);
      u.lang = document.documentElement.lang || navigator.language || 'en-US';
      if (i === parts.length - 1) u.onend = u.onerror = () => { if (current === c) end(c); };
      synth.speak(u);
    });
  }

  // ---- the natural voice
  function natural(c) {
    const T = window.lumenTtsPlayer;
    if (!T || !tts()) { speakSystem(c); return; }
    c.pending = [];
    c.player = T.create({
      onStart: (_meta, index) => { c.lastBegun = index; },
      onEnd: () => { if (current === c) end(c); },
    });
    const st = known || {};
    c.asked = true;
    setRow('loading');
    tts().speak({ chunks: c.parts.slice(c.fromPart || 0), voice: st.voice, speed: st.rate }).then((res) => {
      if (current !== c) { if (res?.id != null) tts().cancel(res.id); return; }
      c.speech = res;
      const queued = c.pending;
      c.pending = null;
      for (const ev of queued) onEvent(ev);
    }, () => { if (current === c) fallback(c); });
  }
  // A press that cannot use the natural voice goes on with the computer's, from the piece that has not played.
  function fallback(c, error) {
    if (current !== c) return;
    const checksum = error?.key === 'readAloud.error.checksum';
    if (c.speech?.id != null) { try { tts().cancel(c.speech.id); } catch { /* gone */ } }
    try { c.player?.stop(); } catch { /* none */ }
    c.speech = null;
    c.asked = false;
    c.fromPart = (c.fromPart || 0) + Math.max(0, (c.lastBegun ?? -1) + 1);
    if (checksum) note(tr('readAloud.error.checksum', 'The natural voice did not download correctly, so it was discarded. Using this computer\'s voices.'), 12000); // (the one failure that is said: a file that did not match is never kept)
    speakSystem(c);
  }
  function onEvent(ev) {
    const c = current;
    if (!c || !ev) return;
    if (!c.speech) { c.pending?.push(ev); return; }
    if (ev.id !== c.speech.id) return;
    if (ev.type === 'preparing') setRow(ev.bytesNeeded > 0 ? 'downloading' : 'loading', { percent: 0 });
    else if (ev.type === 'progress') { if (ev.total) setRow('downloading', { percent: Math.min(100, Math.floor((ev.done * 100) / ev.total)) }); }
    else if (ev.type === 'first') { c.firstMs = ev.ms; document.documentElement.dataset.readAloudFirstMs = String(ev.ms); }
    else if (ev.type === 'chunk') {
      if (c.phase !== 'reading') setRow('reading');
      c.player.push({ index: ev.index, samples: ev.samples, sampleRate: ev.sampleRate, meta: ev.index });
    } else if (ev.type === 'done') { if (ev.cancelled) return; c.player.finish(); }
    else if (ev.type === 'error') fallback(c, ev);
  }

  // ---- starting
  async function start({ bubble = null, button = null, kind = 'button', parts: given = null, forceSystem = false }) {
    stop();
    let parts = given;
    if (!parts) {
      const T = window.lumenTtsText;
      parts = bubble && T ? T.chunkText(T.nodeText(bubble)) : [];
    }
    if (!parts.length) return false;
    const c = { token: ++seq, bubble, button, kind, parts, row: null, phase: '', player: null, speech: null, pending: null, lastBegun: -1, system: false, fromPart: 0 };
    current = c;
    paintButton(button, true);
    listen();
    if (forceSystem || !tts()?.status || (known && known.mode === 'system')) { speakSystem(c); refresh(); return true; } // (the computer's voices: at once, in the click's own turn)
    const st = known && known.mode !== 'ask' ? known : await refresh();
    if (current !== c) return true;
    known = st;
    if (!st || st.mode === 'system') speakSystem(c);
    else if (st.mode === 'ask') setRow('ask');
    else natural(c);
    return true;
  }
  // The first-press question's answer: saved by main; then this press goes on.
  async function answer(choice) {
    const c = current;
    if (!c) return;
    const st = await tts().choose(choice).catch(() => null);
    if (current !== c) return;
    known = st || known;
    c.row?.remove();
    c.row = null;
    if (choice === 'system' || !st || st.mode !== 'natural') speakSystem(c); else natural(c);
  }

  function listen() {
    if (listening) return;
    listening = true;
    tts()?.onEvent?.(onEvent);
    addEventListener('pagehide', stop);
    const box = messages();
    if (box) new MutationObserver(() => { if (current?.bubble && !current.bubble.isConnected) stop(); }).observe(box, { childList: true }); // (its chat left the screen)
    document.addEventListener('lumen:reply-done', (e) => {
      if (!armed || Date.now() - armed.at > AUTO_MS) { armed = null; return; }
      const d = e.detail || {};
      armed = null; // (a reply that was stopped or failed is not read, and neither is the next one)
      if (!d.clean || !d.bubble?.isConnected) return;
      start({ bubble: d.bubble, button: d.bubble.querySelector(':scope > .reply-speak'), kind: 'auto' });
    });
  }

  // ---- in words
  const lastReply = () => [...(messages()?.querySelectorAll(':scope > .msg.assistant') || [])].filter((b) => !b.classList.contains('streaming') && window.lumenTtsText.nodeText(b)).pop() || null;
  async function readReply() {
    const bubble = lastReply();
    if (!bubble) { note(tr('readAloud.noReply', 'There is no reply to read yet.')); return; }
    await start({ bubble, button: bubble.querySelector(':scope > .reply-speak'), kind: 'reply' });
  }
  async function readPage() {
    const page = await tts()?.pageText?.().catch(() => null);
    if (!page || !page.chunks?.length) { note(tr('readAloud.noPage', 'There is no article on this page to read.')); return; }
    await start({ kind: 'page', parts: page.chunks, forceSystem: !page.english });
  }
  // Text selected on a page (right-click → Read aloud: app.js). `english`: the page's language is (else the computer's voices read it).
  async function readText(text, english = true) {
    const T = window.lumenTtsText;
    const parts = T ? T.chunkText(String(text || '')) : [];
    if (!parts.length) { note(tr('readAloud.noText', 'There is no text to read.')); return false; }
    return start({ kind: 'selection', parts, forceSystem: !english });
  }

  // Called by sendComposer with a message that mentions reading: 'handled' (a command: not sent), 'auto' (sent as it is, and read when it ends) or 'send'.
  async function fromComposer(text) {
    listen();
    const C = window.lumenReadAloudCommand;
    if (!C) return 'send';
    const cmd = C.parse(text);
    if (cmd?.kind === 'reply') { await readReply(); return 'handled'; }
    if (cmd?.kind === 'page') { await readPage(); return 'handled'; }
    if (cmd?.kind === 'stop') {
      if (current) { stop(); return 'handled'; }
      if (cmd.explicit) { note(tr('readAloud.notReading', 'Nothing is being read aloud.')); return 'handled'; }
      return 'send';
    }
    if (C.wantsReadAloud(text)) { armed = { at: Date.now() }; return 'auto'; }
    return 'send';
  }

  // The reply's own button.
  function toggle({ button, bubble }) {
    if (current && current.button === button) { stop(); return; }
    start({ bubble, button, kind: 'button' });
  }

  window.readAloud = { toggle, fromComposer, readText, readPage, stop, start, prefetch: refresh, isReading: () => Boolean(current), state: () => (current ? { kind: current.kind, phase: current.phase, system: current.system, firstMs: current.firstMs ?? null } : null) };
  refresh();
})();
