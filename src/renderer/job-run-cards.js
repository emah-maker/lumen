// [job run cards] A background job run, one card per posting: a small live picture of its tab, the company and role, the step it is on
// ("Step 3 of 6: Voluntary disclosures") and a status chip (Working, Waiting on you, At Review, unsubmitted, Done, Failed). A posting that
// waits on the user at a real gate (a question with no saved answer, a sign-in, the final Submit...) is highlighted and says what it needs in
// one line. A click opens its tab full size in a card over the page (main.js jobcards:open, link-peek.js openRun), to watch it or take over;
// Close or Esc comes back here and the run goes on.
// Loaded with the first card (chat-core.js loadJobCards, chat-job-board.js), never with the window: the UI bundle's budget.
//   window.jobRunCards.mount(box, { req, head, api }) -> { refresh(), dispose(), el }
//     req: { runs: [{ runId, items }] } (a chat message's postings) or { projectId } (the Applications page: the project's live runs)
//     head: a line above the cards (the chat's "Applying in the background: 2 postings."), or ''
//     api: window.assistant.jobCards (main.js 'jobcards': (req, have) -> where they stand; ({ open: { runId, itemId } }) -> the tab in a view)
// The cards ask main for where they stand about once a second while they are on screen (in view, the page not hidden): main takes the
// pictures only then (features/job-run-cards.js). A run that ended is asked once more, then its cards stay as they ended, picture frozen.
(() => {
  if (window.jobRunCards) return;
  const POLL_MS = 1200;
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k !== null && k !== undefined && k !== false && k !== '')); return n; };
  const fill = (s, v) => (v ? String(s).replace(/\{(\w+)\}/g, (w, k) => (k in v ? String(v[k]) : w)) : String(s));
  const tr = (key, en, vars) => { const s = window.t?.(key, vars); return s && s !== key ? s : fill(en, vars); };

  const CHIP = {
    queued: ['jobCards.status.queued', 'Queued'],
    working: ['jobCards.status.working', 'Working'],
    waiting: ['jobCards.status.waiting', 'Waiting on you'],
    review: ['jobCards.status.review', 'At Review, unsubmitted'],
    done: ['jobCards.status.done', 'Done'],
    failed: ['jobCards.status.failed', 'Failed'],
    skipped: ['jobCards.status.skipped', 'Skipped'],
    stopped: ['jobCards.status.stopped', 'Stopped'],
  };
  const PHASE = {
    open: ['jobCards.step.open', 'Opening the posting'],
    fit: ['jobCards.step.fit', 'Checking fit, tailoring the résumé'],
    form: ['jobCards.step.form', 'Getting to the form'],
    fill: ['jobCards.step.fill', 'Filling the form'],
    review: ['jobCards.step.review', 'Review'],
    submit: ['jobCards.step.submit', 'Submitting'],
  };
  // What a posting waiting on the user needs, in one line (features/job-run-cards.js need).
  const NEED = {
    submit: ['jobCards.need.submit', 'Filled, stopped before the final Submit: check it, then submit.'],
    questions: ['jobCards.need.questions', 'Needs your answer: {list}'],
    file: ['jobCards.need.file', 'Needs a file: {list}'],
    login: ['jobCards.need.login', 'Sign in on the page, then continue.'],
    captcha: ['jobCards.need.captcha', 'Solve the CAPTCHA on the page.'],
    verify: ['jobCards.need.verify', 'Confirm the new account from the site’s email.'],
    noform: ['jobCards.need.noform', 'No form found: open it and get to the form.'],
    nosubmit: ['jobCards.need.nosubmit', 'No Submit button found: submit it yourself.'],
    rejected: ['jobCards.need.rejected', 'The site refused it: {list}'],
    step: ['jobCards.need.step', 'A recorded step didn’t work: do it on the page.'],
    check: ['jobCards.need.check', 'Couldn’t tell if it went through: take a look.'],
  };

  function needLine(c) {
    if (!c.gate) return c.status === 'failed' || c.status === 'skipped' ? c.note : '';
    const [key, en] = NEED[c.need] || NEED.check;
    const list = c.questions.join(', ') + (c.more ? ` ${tr('jobCards.need.more', '+{n} more', { n: c.more })}` : '');
    if (/\{list\}/.test(en) && !list) return c.note || tr(NEED.check[0], NEED.check[1]);
    return tr(key, en, { list });
  }
  function stepLine(c) {
    const s = c.step;
    if (!s) return c.status === 'queued' ? tr('jobCards.queuedLine', 'Starts when the one before it is done') : '';
    const label = s.page ? s.label : tr(...(PHASE[s.key] || PHASE.open));
    return label ? tr('jobCards.stepOf', 'Step {n} of {of}: {label}', { n: s.n, of: s.of, label }) : tr('jobCards.stepOfBare', 'Step {n} of {of}', { n: s.n, of: s.of });
  }

  function mount(box, { req = {}, head = '', api = window.assistant?.jobCards } = {}) {
    const root = el('div', { className: 'jrc' });
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', tr('jobCards.label', 'Postings being applied to'));
    if (head) root.append(el('div', { className: 'jrc-head' }, head));
    const grid = el('div', { className: 'jrc-grid' });
    root.append(grid);
    box.append(root);
    const have = {}; // picture key -> seq (main sends a picture only when it is newer)
    const pics = new Map(); // picture key -> data URL
    const cards = new Map(); // `${runId}|${itemId}` -> { node, parts }
    let timer = null;
    let inView = true;
    let disposed = false;
    let ended = false;
    let busy = false;

    const seen = () => inView && !document.hidden && root.isConnected;
    function cardNode(runId, c) {
      const key = `${runId}|${c.id}`;
      let entry = cards.get(key);
      if (!entry) {
        const img = el('img', { className: 'jrc-img', alt: '' });
        img.hidden = true;
        const ph = el('span', { className: 'jrc-ph' });
        const shot = el('div', { className: 'jrc-shot' }, img, ph, el('span', { className: 'jrc-live' }));
        const title = el('div', { className: 'jrc-title' });
        const chip = el('span', { className: 'jrc-chip' });
        const step = el('div', { className: 'jrc-step' });
        const need = el('div', { className: 'jrc-need' });
        const node = el('button', { type: 'button', className: 'jrc-card' }, shot, el('div', { className: 'jrc-body' }, el('div', { className: 'jrc-top' }, title, chip), step, need));
        node.dataset.run = runId;
        node.dataset.item = c.id;
        node.addEventListener('click', () => open(runId, c.id, node));
        entry = { node, img, ph, title, chip, step, need };
        cards.set(key, entry);
      }
      const name = c.company || (() => { try { return new URL(c.url).hostname.replace(/^www\./, ''); } catch { return ''; } })() || tr('jobCards.posting', 'Posting');
      entry.title.replaceChildren(el('strong', {}, name), c.role ? el('span', { className: 'jrc-role' }, c.role) : null);
      entry.node.title = c.url || '';
      entry.chip.textContent = tr(...(CHIP[c.status] || CHIP.queued));
      entry.node.className = `jrc-card s-${c.status}${c.gate ? ' gate' : ''}`;
      entry.node.dataset.status = c.status;
      const stepText = stepLine(c);
      entry.step.textContent = stepText;
      entry.step.hidden = !stepText;
      const needText = needLine(c);
      entry.need.textContent = needText;
      entry.need.hidden = !needText;
      const label = [name, c.role, tr(...(CHIP[c.status] || CHIP.queued)), stepText, needText].filter(Boolean).join('. ');
      entry.node.setAttribute('aria-label', `${label}. ${tr('jobCards.openHint', 'Open to watch it')}`);
      if (c.frame?.key) {
        if (c.frame.data) { pics.set(c.frame.key, `data:image/jpeg;base64,${c.frame.data}`); have[c.frame.key] = c.frame.seq; }
        const src = pics.get(c.frame.key);
        if (src && entry.img.dataset.seq !== String(have[c.frame.key])) { entry.img.src = src; entry.img.dataset.seq = String(have[c.frame.key]); }
        entry.img.hidden = !src;
        entry.ph.hidden = Boolean(src);
      }
      return entry.node;
    }

    function draw(state) {
      const runs = state?.runs || [];
      const nodes = [];
      for (const r of runs) for (const c of r.cards) nodes.push(cardNode(r.runId, c));
      // (kept in place when nothing moved: a card under the pointer is not rebuilt)
      if (nodes.length !== grid.children.length || nodes.some((n, i) => grid.children[i] !== n)) grid.replaceChildren(...nodes);
      root.hidden = !nodes.length;
      root.classList.toggle('ended', runs.length > 0 && runs.every((r) => !r.live));
    }
    async function poll() {
      timer = null;
      if (disposed || busy) return;
      if (!seen()) { arm(); return; }
      busy = true;
      let state = null;
      try { state = await api?.(req, have); } catch { /* main is busy: the next look */ }
      busy = false;
      if (disposed) return;
      if (state) {
        draw(state);
        if (state.off || !(state.runs || []).some((r) => r.live)) { ended = true; return; } // (ended: frozen as it ended)
      }
      arm();
    }
    const arm = () => { if (!disposed && !ended && !timer) timer = setTimeout(poll, POLL_MS); };
    async function open(runId, itemId, node) {
      node.disabled = true;
      try { await api?.({ open: { runId, itemId } }); } finally { node.disabled = false; }
    }
    const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver((list) => { inView = list.some((e) => e.isIntersecting); if (inView && !ended && !timer) poll(); }) : null;
    io?.observe(root);
    const onVis = () => { if (!document.hidden && !ended && !timer) poll(); };
    document.addEventListener('visibilitychange', onVis);
    poll();
    return {
      el: root,
      ended: () => ended,
      refresh() { ended = false; clearTimeout(timer); timer = null; poll(); },
      dispose() { disposed = true; clearTimeout(timer); io?.disconnect(); document.removeEventListener('visibilitychange', onVis); },
    };
  }

  window.jobRunCards = { mount };
})();
