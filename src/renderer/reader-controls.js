// Reader mode's buttons (renderer/reader.html): Summarize, Listen, and the Aa popover with font, text size, line width and theme.
// The page has no preload, so a choice is saved by logging one "lumen-reader:" line that the main process reads (features/page-tools.js),
// and the words come in with the article (data.strings, from locales/en.json). Everything applies at once through data-* attributes on <html>.
// Listen reads the article aloud: with the natural on-device voice where the computer can run it (renderer/reader-tts.js: main makes the audio),
// else with the voices already on this computer (speechSynthesis, local voices only). Nothing is sent anywhere.
(() => {
  const SIGNAL = 'lumen-reader:';
  const LIMITS = { font: ['serif', 'sans', 'mono'], width: ['narrow', 'medium', 'wide'], theme: ['app', 'light', 'sepia', 'dark'] };
  const SIZES = 5;
  const RATES = [0.75, 1, 1.25, 1.5, 2];
  const root = document.documentElement;
  let prefs = { font: 'serif', size: 2, width: 'medium', theme: 'app', voice: '', rate: 1 };
  let strings = {};
  let nonce = ''; // from main, with the article: a line without it is ignored (main, features/page-tools.js)
  const send = (line) => console.debug(`${SIGNAL}${nonce} ${line}`);
  const say = (key, fallback = '') => strings[key] || fallback || key;

  function el(tag, props = {}, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    }
    node.append(...kids);
    return node;
  }
  const icon = (d) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    svg.append(path);
    return svg;
  };
  const ICONS = { play: 'M5 3l8 5-8 5z', pause: 'M5 3v10M11 3v10', stop: 'M4 4h8v8H4z', summary: 'M3 4h10M3 8h10M3 12h6' };

  // ---------- choices ----------
  function apply() {
    root.dataset.font = prefs.font;
    root.dataset.size = String(prefs.size);
    root.dataset.width = prefs.width;
    root.dataset.theme = prefs.theme;
  }
  function save() { send(`prefs ${JSON.stringify(prefs)}`); }
  function change(patch) {
    prefs = { ...prefs, ...patch };
    apply();
    refreshControls();
    save();
  }
  function accept(value) {
    const v = value && typeof value === 'object' ? value : {};
    const pick = (x, list, fallback) => (list.includes(x) ? x : fallback);
    prefs = {
      font: pick(v.font, LIMITS.font, 'serif'),
      size: Number.isInteger(v.size) && v.size >= 0 && v.size < SIZES ? v.size : 2,
      width: pick(v.width, LIMITS.width, 'medium'),
      theme: pick(v.theme, LIMITS.theme, 'app'),
      voice: typeof v.voice === 'string' ? v.voice : '',
      rate: pick(Number(v.rate), RATES, 1),
    };
  }

  // ---------- Listen ----------
  const synthOf = () => window.speechSynthesis || null;
  let voices = [];
  let state = 'idle'; // idle | playing | paused
  let index = 0;
  let run = 0; // bumped on every start and stop, so an old utterance's end does nothing
  let current = null;
  let ui = null;
  let engineNow = ''; // 'natural' | 'system' while listening
  let noteTimer = null;
  const tts = () => window.lumenReaderTts;
  const wantsNatural = () => Boolean(tts()?.available()) && (!prefs.voice || tts().natural(prefs.voice));

  function localVoices() {
    try { return (synthOf()?.getVoices() || []).filter((v) => v.localService); } catch { return []; }
  }
  function chosenVoice() {
    const lang = (root.lang || '').toLowerCase();
    return voices.find((v) => v.name === prefs.voice)
      || voices.find((v) => lang && v.lang.toLowerCase().startsWith(lang.split('-')[0]) && v.default)
      || voices.find((v) => lang && v.lang.toLowerCase().startsWith(lang.split('-')[0]))
      || voices.find((v) => v.default) || voices[0] || null;
  }
  function blocks() {
    const out = [document.getElementById('title')];
    for (const node of document.getElementById('article').querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, blockquote, figcaption')) {
      if (node.querySelector('p, li, blockquote, h1, h2, h3, h4, h5, h6')) continue; // the inner one is read
      out.push(node);
    }
    return out.filter((node) => node.textContent.trim());
  }
  function mark(node) {
    current?.classList.remove('speaking');
    current = node;
    if (!node) return;
    node.classList.add('speaking');
    const box = node.getBoundingClientRect();
    if (box.top < 72 || box.bottom > innerHeight - 24) node.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  function speakAt(i) {
    const synth = synthOf();
    const list = blocks();
    const mine = ++run;
    try { synth?.cancel(); } catch { /* nothing was speaking */ }
    if (!synth || i >= list.length) { stop(); return; }
    index = i;
    engineNow = 'system';
    state = 'playing';
    mark(list[i]);
    const u = new SpeechSynthesisUtterance(list[i].textContent.trim());
    const voice = chosenVoice();
    u.rate = prefs.rate;
    if (voice) { try { u.voice = voice; } catch { u.lang = voice.lang; } u.lumenVoice = voice.name; }
    if (!u.lang && root.lang) u.lang = root.lang;
    u.onend = () => { if (mine === run && state === 'playing') speakAt(i + 1); };
    u.onerror = (e) => { if (mine === run && e.error !== 'canceled' && e.error !== 'interrupted') stop(); };
    synth.speak(u);
    refreshControls();
  }
  function stop() {
    run++;
    try { synthOf()?.cancel(); } catch { /* ignore */ }
    try { tts()?.stop(); } catch { /* ignore */ }
    engineNow = '';
    state = 'idle';
    index = 0;
    mark(null);
    showNote(null);
    refreshControls();
  }
  // The natural voice: main makes the audio and the page plays it (reader-tts.js); the paragraph being read is highlighted as it begins.
  function startNatural(from = 0, fromBlock = null) {
    run++;
    try { synthOf()?.cancel(); } catch { /* ignore */ }
    engineNow = 'natural';
    state = 'playing';
    showNote({ phase: 'loading' });
    refreshControls();
    tts().start({ from, fromBlock, fresh: fromBlock !== null || from === 0, voice: prefs.voice, speed: prefs.rate });
  }
  // A small card under the buttons: the voice loading, its download, the first-time choice. null hides it.
  function showNote(note, { keep = 0 } = {}) {
    if (!ui?.note) return;
    clearTimeout(noteTimer);
    if (!note) { ui.note.hidden = true; ui.note.replaceChildren(); return; }
    ui.note.hidden = false;
    ui.note.replaceChildren();
    if (note.phase === 'ask') {
      const mb = `${Math.max(1, Math.round((note.bytes || 350e6) / 1e7) * 10)} MB`;
      const natural = el('button', { type: 'button', class: 'tool', text: say('reader.listen.ask').replace('{size}', mb) });
      const system = el('button', { type: 'button', class: 'tool', text: say('reader.listen.askSystem') });
      natural.addEventListener('click', () => tts().choose('natural'));
      system.addEventListener('click', () => tts().choose('system'));
      ui.note.append(natural, system);
    } else {
      const text = note.phase === 'downloading' ? say('reader.listen.downloading').replace('{percent}', String(note.percent ?? 0)) : note.phase === 'checksum' ? say('reader.listen.checksum') : say('reader.listen.loading');
      ui.note.append(el('span', { class: 'label', text }));
    }
    if (keep) noteTimer = setTimeout(() => showNote(null), keep);
  }
  function toggleListen() {
    const synth = synthOf();
    if (state === 'idle') { if (wantsNatural()) startNatural(0); else speakAt(0); }
    else if (engineNow === 'natural') { if (state === 'playing') { tts().pause(); state = 'paused'; } else { tts().resume(); state = 'playing'; } refreshControls(); }
    else if (state === 'playing') { try { synth.pause(); } catch { /* ignore */ } state = 'paused'; refreshControls(); }
    else { try { synth.resume(); } catch { /* ignore */ } state = 'playing'; refreshControls(); }
  }
  function refreshVoices() {
    voices = localVoices();
    if (!ui) return;
    const nat = tts()?.available() ? tts().voices() : [];
    const none = voices.length === 0 && nat.length === 0;
    ui.listen.hidden = none;
    ui.listenRows.hidden = none;
    const wanted = chosenVoice()?.name || '';
    const system = voices.map((v) => el('option', { value: v.name, text: `${v.name} (${v.lang})` }));
    ui.voice.replaceChildren(...(nat.length
      ? [el('optgroup', { label: say('reader.listen.natural') }, ...nat.map((v) => el('option', { value: v.value, text: v.label }))), ...(system.length ? [el('optgroup', { label: say('reader.listen.system') }, ...system)] : [])]
      : system));
    const chosen = [...ui.voice.options].some((o) => o.value === prefs.voice) ? prefs.voice : nat.length ? nat[3]?.value || nat[0].value : wanted;
    ui.voice.value = chosen;
    if (none && state !== 'idle') stop();
  }

  // ---------- the buttons and the popover ----------
  function segment(group, labelKey, values, labelOf, className) {
    const row = el('div', { class: 'row', role: 'group', 'aria-label': say(labelKey) }, el('span', { class: 'label', 'aria-hidden': 'true', text: say(labelKey) }));
    const seg = el('div', { class: 'seg' });
    const buttons = values.map((value) => {
      const b = el('button', { type: 'button', 'data-group': group, 'data-value': value, text: labelOf(value) });
      if (className) b.classList.add(`${className}-${value}`);
      b.addEventListener('click', () => change({ [group]: value }));
      return b;
    });
    seg.append(...buttons);
    row.append(seg);
    return row;
  }
  function build(pop) {
    const bigger = el('button', { type: 'button', 'aria-label': say('reader.size.larger'), text: 'A+', 'data-step': '1' });
    const smaller = el('button', { type: 'button', 'aria-label': say('reader.size.smaller'), text: 'A-', 'data-step': '-1' });
    const step = el('span', { class: 'step', 'aria-live': 'polite' });
    for (const b of [smaller, bigger]) b.addEventListener('click', () => change({ size: Math.min(SIZES - 1, Math.max(0, prefs.size + Number(b.dataset.step))) }));
    const sizeRow = el('div', { class: 'row', role: 'group', 'aria-label': say('reader.size') }, el('span', { class: 'label', 'aria-hidden': 'true', text: say('reader.size') }), el('div', { class: 'stepper' }, smaller, step, bigger));
    const voice = el('select', { 'aria-label': say('reader.listen.voice') });
    voice.addEventListener('change', () => {
      change({ voice: voice.value });
      if (state !== 'playing') return;
      const wantNatural = wantsNatural();
      if (engineNow === 'natural' && wantNatural) tts().retune({ voice: prefs.voice, speed: prefs.rate }); // (from the next paragraph piece)
      else if (wantNatural) startNatural(0, index); // (the computer's voice to a natural one, from the paragraph being read)
      else { try { tts()?.stop(); } catch { /* ignore */ } speakAt(index); }
    });
    const speed = el('select', { 'aria-label': say('reader.listen.speed') }, ...RATES.map((r) => el('option', { value: String(r), text: `${r}x` })));
    speed.addEventListener('change', () => {
      change({ rate: Number(speed.value) });
      if (state !== 'playing') return;
      if (engineNow === 'natural') tts().retune({ voice: prefs.voice, speed: prefs.rate });
      else speakAt(index);
    });
    const listenRows = el('div', { class: 'row' }, el('hr'), el('span', { class: 'label', 'aria-hidden': 'true', text: say('reader.listen') }), voice, speed);
    pop.append(
      segment('font', 'reader.font', LIMITS.font, (v) => say(`reader.font.${v}`), 'f'),
      sizeRow,
      segment('width', 'reader.width', LIMITS.width, (v) => say(`reader.width.${v}`)),
      segment('theme', 'reader.theme', LIMITS.theme, (v) => say(`reader.theme.${v}`)),
      listenRows,
    );
    return { step, smaller, bigger, voice, speed, listenRows };
  }
  function refreshControls() {
    if (!ui) return;
    for (const b of ui.pop.querySelectorAll('.seg button')) b.setAttribute('aria-pressed', String(prefs[b.dataset.group] === b.dataset.value));
    ui.step.textContent = say('reader.size.step').replace('{n}', String(prefs.size + 1)).replace('{total}', String(SIZES));
    ui.smaller.disabled = prefs.size <= 0;
    ui.bigger.disabled = prefs.size >= SIZES - 1;
    ui.speed.value = String(prefs.rate);
    const label = say(state === 'playing' ? 'reader.listen.pause' : state === 'paused' ? 'reader.listen.resume' : 'reader.listen');
    ui.listen.replaceChildren(icon(state === 'playing' ? ICONS.pause : ICONS.play), document.createTextNode(label));
    ui.listen.setAttribute('aria-pressed', String(state !== 'idle'));
    ui.stop.hidden = state === 'idle';
  }
  function setOpen(open) {
    ui.pop.hidden = !open;
    ui.aa.setAttribute('aria-expanded', String(open));
    if (open) refreshVoices();
  }
  function mount() {
    const tools = document.getElementById('tools');
    const summarize = el('button', { type: 'button', class: 'tool', id: 'summarize' }, icon(ICONS.summary), document.createTextNode(say('reader.summarize')));
    summarize.addEventListener('click', () => send('summarize'));
    const listen = el('button', { type: 'button', class: 'tool', id: 'listen', hidden: '' });
    listen.addEventListener('click', toggleListen);
    const stopButton = el('button', { type: 'button', class: 'tool', id: 'stop', 'aria-label': say('reader.listen.stop'), title: say('reader.listen.stop'), hidden: '' }, icon(ICONS.stop));
    stopButton.addEventListener('click', stop);
    const aa = el('button', { type: 'button', class: 'tool aa', id: 'aa', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-controls': 'reading-options', 'aria-label': say('reader.options'), title: say('reader.options'), text: 'Aa' });
    const pop = el('div', { class: 'pop', id: 'reading-options', role: 'dialog', 'aria-label': say('reader.options'), hidden: '' });
    const note = el('div', { class: 'pop tts-note', role: 'status', hidden: '' });
    tools.replaceChildren(summarize, listen, stopButton, aa, pop, note);
    ui = { ...build(pop), pop, aa, listen, stop: stopButton, note };
    aa.addEventListener('click', () => setOpen(ui.pop.hidden));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !ui.pop.hidden) { e.preventDefault(); const inside = tools.contains(document.activeElement); setOpen(false); if (inside) aa.focus(); }
    });
    tools.addEventListener('focusout', (e) => { if (!ui.pop.hidden && e.relatedTarget && !tools.contains(e.relatedTarget)) setOpen(false); });
    document.addEventListener('pointerdown', (e) => { if (ui && !ui.pop.hidden && !tools.contains(e.target)) setOpen(false); });
    tools.hidden = false;
    refreshVoices();
    refreshControls();
  }

  window.lumenReaderControls = {
    // Called by reader.js with each article: the saved choices go on first, so the page never shows the old look.
    init(data) {
      strings = data.strings || {};
      nonce = typeof data.nonce === 'string' ? data.nonce : '';
      accept(data.prefs);
      apply();
      tts()?.init({
        send, blocks,
        onBlock: (i) => { index = i; mark(blocks()[i] || null); },
        onEnd: () => stop(),
        onNote: (n) => showNote(n, n?.phase === 'checksum' ? { keep: 12000 } : {}),
        onAsk: (info) => { engineNow = ''; state = 'idle'; mark(null); refreshControls(); showNote({ phase: 'ask', bytes: info?.bytesNeeded }); },
        onChoice: (info) => { refreshVoices(); if (wantsNatural() && info?.mode === 'natural') startNatural(0); else if (voices.length) { showNote(null); speakAt(0); } else showNote(null); },
        onSystem: (info, block) => { refreshVoices(); showNote(null, {}); if (voices.length) speakAt(block || 0); else stop(); },
      }, data.tts, data.lang);
      stop();
      if (!ui) mount();
      else { refreshVoices(); refreshControls(); }
    },
    refreshVoices, // (a test that swaps in its own speechSynthesis calls this)
    text: () => `${document.getElementById('title').textContent}\n\n${document.getElementById('article').innerText}`.trim(),
  };
  window.lumenReaderText = () => window.lumenReaderControls.text();
  try { synthOf()?.addEventListener('voiceschanged', refreshVoices); } catch { /* no speech here */ }
  // Speech belongs to this page: it stops when the tab navigates, reloads or closes.
  addEventListener('pagehide', () => { try { synthOf()?.cancel(); } catch { /* ignore */ } });
})();
