// Link Peek's frame (renderer/link-peek.html, features/link-peek.js): draws the card and its bar where main.js says, and sends the buttons,
// a click on the backdrop and Esc back as actions.
(() => {
  const $ = (id) => document.getElementById(id);
  const card = $('card');
  const bar = $('bar');

  // The buttons' words in the user's language (features/link-peek.js labels; the English in the HTML until the first peek).
  function words(labels) {
    if (!labels) return;
    for (const [id, key] of [['tab', 'openTab'], ['split', 'openSplit'], ['ask', 'ask']]) if (labels[key]) $(id).textContent = labels[key];
    if (labels.close) { $('close').setAttribute('aria-label', labels.close); $('close').title = labels.close; }
    if (labels.toolbar) bar.setAttribute('aria-label', labels.toolbar);
  }

  function show(info) {
    words(info.labels);
    const c = info.card;
    if (c) {
      Object.assign(card.style, { left: `${c.x}px`, top: `${c.y}px`, width: `${c.width}px`, height: `${c.height}px` });
      Object.assign(bar.style, { left: `${c.x}px`, top: `${Math.max(4, c.y - 44)}px`, width: `${c.width}px` });
      document.body.classList.toggle('narrow', c.width < 640);
      document.body.classList.toggle('tiny', c.width < 420);
    }
    // [job run cards] a background job run's tab: the posting's name and "the run keeps going" instead of the address, and Close only
    const run = info.run || null;
    document.body.classList.toggle('run', Boolean(run));
    $('host').textContent = run ? run.name || info.host || '' : info.host || '';
    $('title').textContent = run ? run.note || '' : info.title && info.title !== info.host ? info.title : '';
    bar.title = info.url || '';
    $('split').hidden = info.canSplit === false;
    document.body.classList.toggle('loading', Boolean(info.loading));
  }

  window.linkPeek.on('peek:show', (info) => {
    document.body.classList.remove('opening', 'on');
    show(info);
    void document.body.offsetWidth; // (the open animation plays again for the next peek)
    document.body.classList.add('on');
    if (info.animate) document.body.classList.add('opening');
  });
  window.linkPeek.on('peek:layout', show);
  window.linkPeek.on('peek:info', show);
  window.linkPeek.on('peek:hide', () => document.body.classList.remove('on', 'opening', 'loading'));

  const act = (action) => window.linkPeek.act(action);
  $('backdrop').addEventListener('click', () => act('close'));
  $('tab').addEventListener('click', () => act('tab'));
  $('split').addEventListener('click', () => act('split'));
  $('ask').addEventListener('click', () => act('ask'));
  $('close').addEventListener('click', () => act('close'));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); act('close'); } });
})();
