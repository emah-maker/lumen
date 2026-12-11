// The sidebar's chat history (features/chat-store.js keeps the chats): open an earlier chat, or
// rename, export or delete one. Also keeps the usage line under the header current (tokens and
// estimated cost of the open chat, features/chat-usage.js).
// Uses chat-core.js's $, clearChatView, showHistory and prompt, and chat-items.js (same page, loaded before this file).

(() => {
  const api = window.assistant?.chats;
  if (!api) return;
  const button = $('chat-history');
  const panel = $('chat-list');
  const usageLine = $('chat-usage');

  function refreshUsage(text) {
    // The one usage line under the header: this chat's tokens and cost, said as such ("This chat: 1.5k tokens · ~$0.01").
    // Today's total is not a second line: it is in the context meter's tooltip and Settings → Usage.
    usageLine.dataset.usage = text || '';
    usageLine.textContent = text ? window.chatTr('chats.usage.line', 'This chat: {usage}').replace('{usage}', text) : '';
    usageLine.hidden = !text;
    usageLine.title = text ? window.chatTr('chats.usage.title', 'Tokens and estimated cost of this chat') : '';
  }

  const iconButton = window.chatIconButton;
  let knownProjects = []; // (the list's projects, for each row's "Move to project")
  const item = window.createChatItems({
    api,
    open: (id) => openChat(id),
    share: (id) => openChat(id, { share: true }), // "Also show in this tab"
    rerender: () => render(),
    cleared: () => { clearChatView(); refreshUsage(''); },
    extra: (chat) => (window.sidebarProjects && knownProjects.length ? [window.sidebarProjects.moveButton(chat, { projects: knownProjects, rerender: render })] : []),
  });

  // [projects] The open chat's project strip, the Projects block in the list and "Move to project" are sidebar-projects.js: it loads (with
  // chat-projects.js and sidebar-projects.css) the first time a project exists, so none of it is in the startup bundle.
  let projectsLoad = null;
  const loadProjects = () => (projectsLoad ||= new Promise((resolve) => {
    const add = (el) => new Promise((ok, fail) => { el.onload = ok; el.onerror = fail; (el.rel ? document.head : document.body).append(el); });
    const css = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: 'sidebar-projects.css' });
    const projectCss = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: 'chat-projects.css' });
    Promise.all([add(projectCss), add(css), add(Object.assign(document.createElement('script'), { src: 'chat-projects.js' }))])
      .then(() => add(Object.assign(document.createElement('script'), { src: 'sidebar-projects.js' }))).then(resolve, () => { projectsLoad = null; resolve(); });
  }));
  let projectAsk = 0;
  async function checkProject() { // the open chat's project, and whether there are projects at all
    const mine = ++projectAsk;
    const r = await api.currentProject?.().catch(() => null);
    if (!r || mine !== projectAsk) return;
    if (r.count || r.project) { await loadProjects(); window.sidebarProjects?.set(r); } else window.sidebarProjects?.set(r);
  }

  const tools = window.chatListTools;
  let view = 'chats'; // or 'archived'
  let searchBox = null;
  let redraw = () => {};
  const search = tools.searcher(api, () => redraw());
  const live = tools.liveOrder(panel, () => { if (!panel.hidden && !panel.querySelector('.chat-rename-input')) render(); });
  const rowList = Object.assign(document.createElement('ul'), { className: 'chat-items' });
  // One redraw at a time, and the newest answer wins: chats:changed, New chat and a hover release can all ask at once, and each used
  // to draw on its own (a slower api.list() landing after a newer one drew the older list again).
  let drawing = null;
  let drawAgain = false;
  function render() {
    if (drawing) { drawAgain = true; return drawing; }
    drawing = (async () => { try { let n = 0; do { drawAgain = false; await draw(); } while (drawAgain && ++n < 3); } finally { drawing = null; } })();
    return drawing;
  }
  async function draw() {
    const focusedRow = document.activeElement?.closest?.('.chat-item');
    const focusedId = panel.contains(focusedRow) ? focusedRow.dataset.id : null;
    const focusedAt = focusedId ? [...panel.querySelectorAll('.chat-item')].indexOf(focusedRow) : -1;
    const { current, chats: fresh, projects } = await api.list();
    knownProjects = projects || [];
    if (knownProjects.length) await loadProjects();
    const names = new Map((projects || []).map((p) => [p.id, p.name]));
    const chats = live.order(fresh).map((c) => (c.project && names.has(c.project) ? { ...c, projectName: names.get(c.project) } : c)); // (a row says which project it is in)
    const play = live.flip();
    const head = document.createElement('div');
    head.className = 'chat-list-head';
    const title = Object.assign(document.createElement('h2'), { textContent: window.chatTr('chats.title', 'Chats') });
    const close = iconButton('close', window.chatTr('chats.close', 'Close'));
    close.onclick = () => closePanel(true);
    head.append(title, close);

    // The search box is there as soon as there is a chat; what was typed survives a redraw.
    const typing = document.activeElement === searchBox;
    searchBox = chats.length ? tools.search((q) => search.set(q)) : null;
    if (!searchBox) search.clear(); // (no chats left: no box, so no filter either)
    if (searchBox) searchBox.value = search.query;
    const archivedCount = chats.filter((c) => c.archived).length;
    if (!archivedCount && view === 'archived') view = 'chats';
    const views = archivedCount || view === 'archived' ? tools.views(view, archivedCount, (v) => { view = v; render(); }) : null;
    const list = rowList; // (the same list every time: its rows that did not change stay as they are, see drawList)
    function drawList() {
      const query = search.query;
      const shown = tools.pick(chats, { query, view, hits: search.hits, folded: window.sidebarProjects ? tools.folded(knownProjects) : null }); // (a project's chats are under it in the Projects block)
      const rows = [];
      for (const g of tools.group(shown)) rows.push(tools.heading(g.label), ...g.chats.map((chat) => item(chat, chat.id === current)));
      if (!shown.length && (query || view === 'archived')) rows.push(Object.assign(document.createElement('li'), { className: 'chat-list-empty', textContent: query ? window.chatTr('chats.noMatch', 'No chats match') : window.chatTr('chats.noArchived', 'No archived chats') }));
      tools.keep(list, rows); // (no flash on a burst of redraws: a running chat's spinner, the Done row)
    }
    redraw = drawList;
    drawList();
    const block = window.sidebarProjects && knownProjects.length ? window.sidebarProjects.block({ projects: knownProjects, chats, current, open: openChat, rerender: render, close: () => closePanel(false) }) : null;
    const first = !knownProjects.length ? Object.assign(document.createElement('button'), { type: 'button', className: 'chat-project-hint', textContent: window.chatTr('chatpage.project.new', 'New project') }) : null; // (the first project is made from here)
    if (first) first.onclick = async () => { await loadProjects(); window.sidebarProjects?.newProject(); };
    tools.keep(panel, [head, ...(block ? [block] : first ? [first] : []), ...(searchBox ? [searchBox] : []), ...(views ? [views] : []), list], { reuse: false }); // (the list stays in place, so its rows are not re-inserted)
    play();
    if (typing && searchBox) searchBox.focus();
    else if (focusedId) { // the same row, or after a delete the one now in its place
      const rows = [...list.querySelectorAll('.chat-item')];
      const row = rows.find((r) => r.dataset.id === focusedId) || rows[Math.min(focusedAt, rows.length - 1)];
      (row?.querySelector('.chat-open') || searchBox || close).focus();
    }
    if (!chats.length) panel.append(Object.assign(document.createElement('p'), { className: 'chat-list-empty', textContent: window.chatTr('chats.empty', 'No saved chats yet. Chats appear here after the first reply.') }));
  }
  tools.arrows(panel);

  async function openChat(id, { share = false } = {}) {
    const view = await (share ? api.share(id) : api.open(id));
    if (!view) return false; // gone (deleted, or unreadable on this machine): the row says so, then the list redraws (chat-items.js moveHere)
    clearChatView();
    shownChatId = view.id || null;
    showHistory(view.items);
    resumeLive(view.live); // still running: its reply goes on here
    refreshUsage(view.usage);
    window.followChatEffort?.(view.effort); // the opened chat's own reasoning effort
    window.followChatLongMemory?.(view.longMemory === true); // [long memory]
    window.chatUsageMeter?.refresh(); // the context bar follows the chat that is open now
    closePanel(false);
    prompt.focus();
    return true;
  }

  async function openPanel() {
    await render();
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    button.classList.add('active');
    (panel.querySelector('.chat-item.current .chat-open') || panel.querySelector('.chat-open') || panel.querySelector('.chat-close'))?.focus();
  }
  function closePanel(refocus) {
    if (panel.hidden) return;
    panel.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    button.classList.remove('active');
    if (refocus) button.focus();
  }

  button.onclick = () => (panel.hidden ? openPanel() : closePanel(true));
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closePanel(true); }
  });
  $('new-chat').addEventListener('click', () => closePanel(false));

  api.onUsage(refreshUsage);
  api.list().then((r) => refreshUsage(r.currentUsage)).catch(() => {});
  // A chat started or stopped running, needs an OK, or finished unseen: its row's mark changes.
  api.onChanged?.(() => { checkProject(); if (!panel.hidden && !panel.querySelector('.chat-rename-input')) render(); });
  checkProject();

  // openChat(id): a notification was clicked (app.js), or a message moves back to the last chat
  // (chat-core.js askOnNewTopic). The chat already open stays as it is. True when that chat is open.
  window.chatList = { refreshUsage, refreshOpen: () => { if (!panel.hidden && !panel.querySelector('.chat-rename-input')) render(); }, open: openPanel, close: closePanel, openChat: async (id) => { if (!id) return false; const { current } = await api.list(); return id === current ? true : openChat(id); } };
})();
