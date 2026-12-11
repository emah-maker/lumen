// Reader mode's natural voice (the Listen button, renderer/reader-controls.js). The page has no preload, so it asks main for the audio with a
// logged line (send, from reader-controls.js) and main answers by calling window.lumenReaderTts.event(...) (features/read-aloud.js): which
// paragraph each piece of audio is from, the audio as base64 Float32 samples, and the download's progress. The audio plays through
// renderer/tts-player.js; each piece's paragraph is highlighted as it begins. Main reads the article itself with collect() below, so the
// pieces and the paragraphs are cut the same way on both sides.
(() => {
  const T = () => window.lumenTtsText;
  let hooks = null; // { send(line), blocks() -> [element], onBlock(i), onEnd(), onSystem(info), onAsk(info), onNote(text), onChoice(info) }
  let info = null; // { mode, ready, bytesNeeded, voices: [{ value, label }], setting } from main
  let player = null;
  let blockOf = []; // chunk index -> paragraph index
  let paused = false;
  let listening = false;
  let lang = '';

  const natural = (value) => typeof value === 'string' && value.startsWith('kokoro:');
  const decode = (b64) => {
    const raw = atob(b64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return new Float32Array(bytes.buffer);
  };
  const makePlayer = () => window.lumenTtsPlayer.create({
    onStart: (_meta, index) => { if (blockOf[index] != null) hooks.onBlock(blockOf[index]); },
    onEnd: () => { listening = false; paused = false; hooks.onEnd(); },
  });

  window.lumenReaderTts = {
    init(options, tts, language) { hooks = options; info = tts && typeof tts === 'object' ? tts : null; lang = language || ''; },
    // Is the natural voice offered here (a computer that can run it, English text, not turned off in Settings)?
    available: () => Boolean(info && info.voices?.length && info.mode !== 'system'),
    voices: () => (info?.voices || []),
    natural,
    // Called by main: the paragraphs' text, in the same order the highlight uses.
    collect: () => (hooks && T() ? hooks.blocks().map((node) => T().nodeText(node)) : []),
    // from: the piece to start at; fromBlock: the paragraph to start at instead; fresh: read the article again (a new Listen, not a changed voice).
    start({ from = 0, fromBlock = null, fresh = false, voice = '', speed = 1 } = {}) {
      if (!hooks || !window.lumenTtsPlayer) { hooks?.onSystem(info); return; }
      listening = true;
      paused = false;
      if (player) { try { player.stop(); } catch { /* none */ } }
      player = makePlayer();
      blockOf = [];
      hooks.send(`tts-start ${JSON.stringify({ from, ...(fromBlock !== null ? { fromBlock } : {}), ...(fresh ? { fresh: true } : {}), voice: natural(voice) ? voice : '', speed, lang })}`);
    },
    // A new voice or speed: what is queued goes, the paragraph playing finishes, and the rest is asked again with the new choice.
    retune({ voice = '', speed = 1 } = {}) {
      if (!listening || !player) return;
      const playing = player.dropQueued();
      hooks.send(`tts-start ${JSON.stringify({ from: playing + 1, voice: natural(voice) ? voice : '', speed, lang })}`);
    },
    pause() { if (!listening || paused) return; paused = true; player?.pause(); },
    resume() { if (!listening || !paused) return; paused = false; player?.resume(); },
    stop() {
      if (!listening && !player) return;
      listening = false;
      paused = false;
      try { player?.stop(); } catch { /* none */ }
      player = null;
      blockOf = [];
      hooks?.send('tts-stop');
    },
    choose(answer) { hooks?.send(`tts-choice ${answer}`); },
    isListening: () => listening,
    // Called by main (features/read-aloud.js).
    event(ev) {
      if (!hooks || !ev || typeof ev !== 'object') return;
      if (ev.type === 'system' || ev.type === 'ask') { listening = false; info = { ...info, ...ev }; if (ev.type === 'ask') hooks.onAsk(info); else hooks.onSystem(info); }
      else if (ev.type === 'choice') { info = { ...info, ...ev }; hooks.onChoice(info); }
      else if (ev.type === 'chunks') blockOf = Array.isArray(ev.blocks) ? ev.blocks : [];
      else if (ev.type === 'preparing') hooks.onNote({ phase: ev.bytesNeeded > 0 ? 'downloading' : 'loading', percent: 0 });
      else if (ev.type === 'progress') { if (ev.total) hooks.onNote({ phase: 'downloading', percent: Math.min(100, Math.floor((ev.done * 100) / ev.total)) }); }
      else if (ev.type === 'chunk') {
        if (!listening || !player) return;
        hooks.onNote(null);
        player.push({ index: ev.index, samples: decode(ev.b64), sampleRate: ev.sampleRate || 24000, meta: ev.index });
      } else if (ev.type === 'done') { if (listening && player) player.finish(); }
      else if (ev.type === 'error') {
        // Silently on the computer's own voices, from the paragraph that was not played (a file that failed its check is said).
        const at = player ? Math.max(0, player.lastBegun) : 0;
        const block = blockOf[player && player.lastBegun >= 0 ? at : 0] ?? 0;
        try { player?.stop(); } catch { /* none */ }
        player = null;
        listening = false;
        hooks.onNote(null);
        if (ev.key === 'readAloud.error.checksum') hooks.onNote({ phase: 'checksum' });
        hooks.onSystem(info, block);
      }
    },
  };
  addEventListener('pagehide', () => { try { window.lumenReaderTts.stop(); } catch { /* ignore */ } });
})();
