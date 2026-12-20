// lumen://chat > Projects > Open project: a project's home base, the page you work from (like the projects of Claude and ChatGPT, but it knows the browser).
// Loaded the first time a project is opened (chat-page.js adds this script and chat-project-page.css then), never with the page.
//   window.chatProjectPage.open({ api, id, host, focus? })   focus: 'instructions' opens the instructions for editing
//     host: { chats(), projects(), openChat(id), newChat(project, text?, { model?, files? }), editFolder(project), moveChats(ids, projectId), moveToNewProject(chat),
//             cleared?(), undoToast(text, ms, undo), toast(text), models() -> [{ value, label }], currentModel?(), closed(), refresh(),
//             keep?(project) -> bool (a temporary project kept), flag?(project, 'pinned' | 'archived', on) }
//   window.chatProjectPage.close() / .isOpen() / .refresh() / .id()
// What it shows, top to bottom: the header (name, a one-line goal, and the quick actions: New chat, Add files, Open folder, ⋯), the box that
// starts a chat in the project (model, attach), "Continue where you left off" (the latest chats as cards: what was said last, when, and a mark
// while one is working), the chats with a search that looks in them and in the files, and beside them an overview of what the AI works from:
// instructions (read here, edited on request), the sources (files, web pages and whole websites, in one list), the folder, the defaults a new chat starts with, and what the AI saved
// in the project's chats (memory). Nothing here is a form that is always open.
// Three views under the header: Overview (all of the above), Memory (the notes, all of them, full width) and Settings (instructions, defaults, permissions,
// the folder, and the project itself: keep a temporary one, pin, archive, export, delete). A temporary or archived project says so above them.
// [project templates] A Job applications project looks its own (a briefcase, the job colours, a "Job applications" badge) and opens on a fourth
// view, Applications: the job dashboard (chat-job-board.js and .css, loaded the first time one is shown). Settings → Type (and ⋯) switches any
// project to it and back; switching back hides the dashboard and keeps the tracker.
(() => {
  const tr = (key, english, vars) => { const out = window.chatTr ? window.chatTr(key, english) : english; return vars ? out.replace(/\{(\w+)\}/g, (w, n) => (n in vars ? String(vars[n]) : w)) : out; };
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  const kb = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
  const KIND = { pdf: 'PDF', docx: 'Word', pptx: 'PowerPoint', eml: 'Email', text: 'Text', image: 'Picture' };
  const ACCEPT = '.pdf,.docx,.pptx,.eml,.txt,.md,.markdown,.csv,.tsv,.json,.log,.xml,.yaml,.yml,.html,.htm,.rtf,.tex,.bib,.py,.js,.ts,.java,.c,.cpp,.h,.cs,.go,.rs,.rb,.sql,.ini,.toml,.png,.jpg,.jpeg,.gif,.webp';
  const MAX_BYTES = 60 * 1024 * 1024;
  const SHOWN_SOURCES = 6; // the Sources card lists this many; "Show all" has the rest
  const SHOWN_CHATS = 30; // the chat list shows this many; "Show all" has the rest
  const ICON = {
    folder: '<path d="M2.5 4.5a1 1 0 0 1 1-1h3l1.2 1.5h4.8a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z"/>',
    plus: '<path d="M8 3.5v9M3.5 8h9"/>',
    spark: '<path d="M8 2.5l1.3 3.7 3.7 1.3-3.7 1.3L8 12.5l-1.3-3.7L3 7.5l3.7-1.3z"/>',
    pencil: '<path d="M3 13l.7-2.8 7-7a1.4 1.4 0 0 1 2 2l-7 7z"/>',
    trash: '<path d="M3.5 5h9M6.5 5V3.5h3V5M5 5l.5 8h5L11 5"/>',
    refresh: '<path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.5v3h-3"/>',
    page: '<path d="M4 2.5h5l3 3v8H4zM9 2.5v3h3"/>',
    tabs: '<path d="M2.5 6h11v6.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1zM2.5 6V4.5a1 1 0 0 1 1-1h3l1 1.5"/>',
    clip: '<path d="M10.5 5.5 6 10a1.5 1.5 0 0 0 2.1 2.1l4.6-4.6a3 3 0 0 0-4.2-4.2L3.8 8.2a4.5 4.5 0 0 0 6.4 6.4l3-3"/>',
    send: '<path d="M8 12.5v-9M4 7l4-4 4 4"/>',
    more: '<circle cx="3.5" cy="8" r="1.1"/><circle cx="8" cy="8" r="1.1"/><circle cx="12.5" cy="8" r="1.1"/>',
    x: '<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>',
    info: '<circle cx="8" cy="8" r="5.8"/><path d="M8 7.3v3.4M8 5.3v.1"/>',
    open: '<path d="M9.5 2.5h4v4M13.5 2.5 8.5 7.5M6.5 3.5h-2a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2v-2"/>',
    globe: '<circle cx="8" cy="8" r="5.5"/><path d="M2.5 8h11M8 2.5c1.7 1.6 2.5 3.4 2.5 5.5S9.7 11.9 8 13.5C6.3 11.9 5.5 10.1 5.5 8S6.3 4.1 8 2.5z"/>',
    sliders: '<path d="M2.5 4.5h11M2.5 11.5h11"/><circle cx="10.5" cy="4.5" r="1.6"/><circle cx="5.5" cy="11.5" r="1.6"/>',
    book: '<path d="M8 4.2C6.8 3.3 5 3 2.5 3v9.3c2.5 0 4.3.3 5.5 1.2 1.2-.9 3-1.2 5.5-1.2V3C11 3 9.2 3.3 8 4.2zM8 4.2v9.3"/>', // [project presets] Coursework
    code: '<path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5M9 3l-2 10"/>', // Code project
    flask: '<path d="M6.2 2.5h3.6M6.8 2.5v3.8L3 12.4a.8.8 0 0 0 .7 1.1h8.6a.8.8 0 0 0 .7-1.1L9.2 6.3V2.5M4.6 10h6.8"/>', // Research
    expand: '<path class="cp-full-in" d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/><path class="cp-full-out" d="M6 2.5V6H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5"/>', // [job page controls] Full screen, as the chat header's
    rail: '<rect x="2.5" y="3.5" width="11" height="9" rx="2"/><path d="M6.5 3.5v9"/>', // Show chat list
    briefcase: '<rect x="2" y="5" width="12" height="8.5" rx="1.5"/><path d="M5.5 5V3.8a1.3 1.3 0 0 1 1.3-1.3h2.4a1.3 1.3 0 0 1 1.3 1.3V5M2 8.8h12M7 8.8v1.2h2V8.8"/>',
  };
  const JOB = 'job-applications';
  const isJob = (p) => p?.template === JOB;
  // [project presets] Every template's project looks its own: its mark, a badge with its name, and three first questions under the box that
  // starts a chat (features/project-templates.js list(): read once). The colours are the theme's accent, as the job dashboard's are.
  const TPL = { [JOB]: ['briefcase', 'Job applications'], coursework: ['book', 'Coursework'], coding: ['code', 'Code project'], research: ['flask', 'Research'] };
  const tplOf = (p) => (TPL[p?.template] ? p.template : '');
  let templatesAsked = null;
  const templateList = (api) => (templatesAsked ||= Promise.resolve(api.projectTemplates?.()).then((l) => (Array.isArray(l) ? l : [])).catch(() => { templatesAsked = null; return []; }));
  // [project templates] the job dashboard's script and stylesheet, the first time one is shown (marked data-later: not part of the page's start)
  let boardLoading = null;
  const loadJobBoard = () => (window.chatJobBoard ? Promise.resolve(true) : (boardLoading ||= new Promise((done) => {
    const css = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: 'chat-job-board.css' });
    const js = Object.assign(document.createElement('script'), { src: 'chat-job-board.js', onload: () => done(true), onerror: () => { boardLoading = null; done(false); } });
    css.dataset.later = '';
    js.dataset.later = '';
    document.head.append(css);
    document.body.append(js);
  })));
  // [project tools] the Tools view's script and stylesheet (chat-project-tools.js), the first time a project's tools are shown
  let toolsLoading = null;
  const loadTools = () => (window.chatProjectTools ? Promise.resolve(true) : (toolsLoading ||= new Promise((done) => {
    const css = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: 'chat-project-tools.css' });
    const js = Object.assign(document.createElement('script'), { src: 'chat-project-tools.js', onload: () => done(true), onerror: () => { toolsLoading = null; done(false); } });
    css.dataset.later = '';
    js.dataset.later = '';
    document.head.append(css);
    document.body.append(js);
  })));
  window.chatLoadProjectTools = loadTools; // (the New project dialog, chat-projects.js, loads it the same way)
  // [about you] the About you view's script and stylesheet (chat-project-about.js), the first time it is shown
  let aboutLoading = null;
  const loadAbout = () => (window.chatProjectAbout ? Promise.resolve(true) : (aboutLoading ||= new Promise((done) => {
    const css = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: 'chat-project-about.css' });
    const js = Object.assign(document.createElement('script'), { src: 'chat-project-about.js', onload: () => done(true), onerror: () => { aboutLoading = null; done(false); } });
    css.dataset.later = '';
    js.dataset.later = '';
    document.head.append(css);
    document.body.append(js);
  })));
  const icon = (name, className = '') => { const s = el('span', { className: `pjp-ic ${className}`.trim() }); s.setAttribute('aria-hidden', 'true'); s.innerHTML = `<svg viewBox="0 0 16 16">${ICON[name]}</svg>`; return s; };

  let page = null; // { root, id, ... } while a project page is open

  const host = () => page.host;
  // A card: a heading row (title, a small "what is this" tooltip, then the card's own buttons) over its body.
  const card = (title, { tip = '', actions = [], className = '' } = {}) => {
    const c = el('section', { className: `pjp-card ${className}`.trim() });
    const head = el('div', { className: 'pjp-card-head' }, el('h2', { className: 'pjp-h', textContent: title }));
    if (tip) { const i = el('span', { className: 'pjp-tip', title: tip, tabIndex: 0 }); i.setAttribute('role', 'img'); i.setAttribute('aria-label', tip); i.append(icon('info')); head.append(i); }
    head.append(el('span', { className: 'pjp-grow' }), ...actions);
    const body = el('div', { className: 'pjp-card-body' });
    c.append(head, body);
    c.head = head;
    c.body = body;
    return c;
  };
  const note = (text) => el('p', { className: 'pjp-note', textContent: text });
  const status = () => { const s = el('p', { className: 'pjp-status' }); s.setAttribute('role', 'status'); return s; };
  const button = (label, run, className = '') => { const b = el('button', { type: 'button', className: `btn small ${className}`.trim(), textContent: label }); b.onclick = run; return b; };
  const quiet = (label, run, className = '') => { const b = el('button', { type: 'button', className: `pjp-link ${className}`.trim(), textContent: label }); b.onclick = run; return b; };
  // A button that needs a second click ("Remove" > "Click again to remove").
  const twoStep = (label, again, run, className = '') => {
    const b = button(label, () => {
      if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = again; setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = label; } }, 4000); return; }
      b.disabled = true;
      run();
    }, className);
    return b;
  };
  const grow = (text, min, max) => { text.style.height = 'auto'; text.style.height = `${Math.min(Math.max(text.scrollHeight + 2, min), max)}px`; };

  // ---- instructions: read as text, edited when asked (Edit, or a click on the text); Ctrl+Enter saves, Escape leaves
  function instructionsCard(data) {
    const { limits } = data;
    const tip = tr('projectws.instructions.note', 'Sent to the AI with every chat in this project, on every model. Up to {n} characters. Together with the list of files and pages, about {m} characters go with each message; anything longer is cut.', { n: limits.instructions, m: limits.instructions + limits.index });
    const edit = button(tr('projectws.edit', 'Edit'), () => start());
    const root = card(tr('chatpage.project.instructions', 'Instructions'), { tip, actions: [edit], className: 'pjp-instructions' });
    const say = status();
    const view = () => {
      page.editing.delete('instructions');
      const text = data.project.instructions || '';
      edit.hidden = false;
      edit.textContent = text ? tr('projectws.edit', 'Edit') : tr('projectws.instructions.add', 'Add');
      if (!text) { root.body.replaceChildren(note(tr('projectws.instructions.empty', 'No instructions yet. Say how the AI should work here: the tone, who it is for, what to avoid.')), say); return; }
      const read = el('p', { className: 'pjp-instr-text clamped', textContent: text, tabIndex: 0, title: tr('projectws.instructions.click', 'Click to edit') });
      read.onclick = () => { if (!getSelection()?.toString()) start(); };
      read.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !isImeEnter(e)) { e.preventDefault(); start(); } });
      const more = quiet(tr('projectws.showMore', 'Show more'), () => { const open = read.classList.toggle('clamped'); more.textContent = open ? tr('projectws.showMore', 'Show more') : tr('projectws.showLess', 'Show less'); more.setAttribute('aria-expanded', String(!open)); });
      more.hidden = true;
      root.body.replaceChildren(read, more, say);
      requestAnimationFrame(() => { more.hidden = read.scrollHeight <= read.clientHeight + 1 && read.classList.contains('clamped'); });
    };
    function start() {
      page.editing.add('instructions');
      edit.hidden = true;
      const text = el('textarea', { className: 'pjp-text', rows: 6, maxLength: limits.instructions, value: data.project.instructions || '', placeholder: tr('chatpage.project.hint', 'How should the AI work in this project? For example: answer in a formal tone, or the audience is first-year students.') });
      text.setAttribute('aria-label', tr('chatpage.project.instructions', 'Instructions'));
      const count = el('span', { className: 'pjp-count' });
      const save = button(tr('chatpage.project.save', 'Save'), async () => {
        save.disabled = true;
        const sending = text.value;
        const out = await page.api.saveProject({ id: page.id, name: data.project.name, instructions: sending }).catch(() => null);
        save.disabled = false;
        if (out && !out.error) { data.project = out; say.textContent = tr('projectws.saved', 'Saved.'); view(); host().refresh(); } else say.textContent = tr('chatpage.project.failed', 'Could not save the project.');
      }, 'primary');
      const cancel = button(tr('chatpage.project.cancel', 'Cancel'), () => { say.textContent = ''; view(); });
      const show = () => { count.textContent = `${text.value.length.toLocaleString()} / ${limits.instructions.toLocaleString()}`; };
      text.addEventListener('input', () => { say.textContent = ''; show(); grow(text, 120, 360); });
      text.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !isImeEnter(e)) { e.preventDefault(); save.click(); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel.click(); }
      });
      root.body.replaceChildren(text, el('div', { className: 'pjp-line pjp-between' }, el('span', { className: 'pjp-note', textContent: tr('projectws.instructions.line', 'Sent with every chat in this project.') }), count), el('div', { className: 'pjp-line pjp-end' }, say, cancel, save));
      show();
      grow(text, 120, 360);
      text.focus();
      text.setSelectionRange(text.value.length, text.value.length);
    }
    root.start = start;
    view();
    return root;
  }

  // ---- sources: the files, web pages and whole websites the AI can use in this project, in one list. One Add menu (upload files, a web page, a whole
  // website, the pages open in your tabs), files and links dropped on the card, and a ⋯ menu on each row (Open, Re-read, Rename, Remove). Storage is
  // what it was: files in the project's files store, pages and websites as the project's `links` ({ url, title, added, named?, site? }).
  const svg = (name) => `<svg viewBox="0 0 16 16">${ICON[name]}</svg>`;
  const asUrl = (text) => {
    let raw = String(text || '').trim();
    if (!raw) return null;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) raw = `https://${raw}`;
    try { const u = new URL(raw); return /^https?:$/.test(u.protocol) && u.hostname.includes('.') ? u : null; } catch { return null; }
  };
  const looksLikeSite = (text) => { const u = asUrl(text); return Boolean(u) && (u.pathname === '/' || u.pathname.endsWith('/')); };
  const hostShown = (url) => { try { return new URL(url).host.replace(/^www\./, ''); } catch { return url; } };
  const pathShown = (url) => { try { const u = new URL(url); return u.pathname === '/' ? '' : `${u.pathname}${u.search}`; } catch { return ''; } };
  const favicon = (src) => {
    const fallback = () => icon('globe', 'pjp-row-ic');
    if (!src) return fallback();
    const img = el('img', { className: 'pjp-fav', src, alt: '', width: 18, height: 18 });
    img.setAttribute('aria-hidden', 'true');
    img.onerror = () => img.replaceWith(fallback());
    return img;
  };

  function sourcesCard(data) {
    const say = status();
    const input = el('input', { type: 'file', multiple: true, accept: ACCEPT, hidden: true, tabIndex: -1 });
    input.setAttribute('aria-hidden', 'true');
    const add = el('button', { type: 'button', className: 'btn small pjp-add-source' });
    add.append(icon('plus'), document.createTextNode(tr('projectws.sources.add', 'Add')));
    add.setAttribute('aria-haspopup', 'menu');
    const tip = tr('projectws.sources.note', 'Files are read on this computer and kept as text, encrypted in your profile; they are never uploaded. A web page or website is fetched only when a chat needs it, and the AI asks first if it has read other pages. Only then does a passage go to your AI provider.');
    const root = card(tr('projectws.sources', 'Sources'), { tip, actions: [add], className: 'pjp-sources' });
    const count = el('span', { className: 'pjp-badge' });
    root.head.querySelector('h2').after(count);
    const panel = el('div', { className: 'pjp-panel', hidden: true });
    const list = el('ul', { className: 'pjp-list pjp-src-list' });
    list.setAttribute('aria-label', tr('projectws.sources', 'Sources'));
    const foot = el('div', { className: 'pjp-line pjp-foot' });
    const empty = el('div', { className: 'pjp-drop' }, el('span', { className: 'pjp-drop-title', textContent: tr('projectws.sources.empty', 'Add files, web pages or websites') }), el('span', { className: 'pjp-note', textContent: tr('projectws.sources.empty.hint', 'Drop them here or use Add. The AI reads them only when a chat needs them.') }));
    let all = false;
    let editing = ''; // the row being renamed (a file id or an address)
    let removing = ''; // the file whose removal is being confirmed
    const busy = new Set(); // addresses being read

    const items = () => [
      ...(data.project.folders || []).map((d, i) => ({ type: 'folder', key: `d:${d.id}`, added: Number.MAX_SAFE_INTEGER - i, d })), // [linked folders] first: they hold the most
      ...(data.files || []).map((f) => ({ type: 'file', key: `f:${f.id}`, added: f.added || 0, f })),
      ...(data.project.links || []).map((l) => ({ type: l.site ? 'site' : 'page', key: `${l.site ? 's' : 'p'}:${l.url}`, added: l.added || 0, l })),
    ].sort((a, b) => b.added - a.added);
    const nameOf = (it) => (it.type === 'folder' ? it.d.name : it.type === 'file' ? it.f.name : it.l.title || hostShown(it.l.url));
    const metaOf = (it) => {
      if (it.type === 'folder') return it.d.kind === 'drive' ? tr('projectws.folders.drive', 'Google Drive folder · the AI reads it with the Drive connector') : `${tr('projectws.folders.local', 'Folder')} · ${it.d.path}`; // [linked folders]
      if (it.type === 'file') return [KIND[it.f.kind] || it.f.kind, kb(it.f.size || 0), it.f.chars ? tr('projectws.chars', '{n} characters', { n: it.f.chars.toLocaleString() }) : ''].filter(Boolean).join(' · ') + (it.f.cut ? ` · ${tr('projectws.cut', 'cut: very long')}` : '');
      if (busy.has(it.l.url)) return tr('projectws.sources.reading', 'Reading the page…');
      const host = hostShown(it.l.url);
      const path = pathShown(it.l.url);
      if (it.type === 'site') return path ? `${host}${path} · ${tr('projectws.sources.site', 'Website')}` : `${host} · ${tr('projectws.sources.site', 'Website')} · ${tr('projectws.sources.whole', 'whole site')}`;
      return it.l.title ? `${host}${path && path.length < 28 ? path : ''}` : `${host}${path}`;
    };
    const closePanel = () => { panel.hidden = true; panel.replaceChildren(); };
    const report = (text) => { say.textContent = text || ''; };
    const changed = () => { draw(); host().refresh(); page.sub?.(); };
    const setProject = (project) => { data.project = project; };

    // ---- the rows
    function row(it) {
      const li = el('li', { className: `pjp-row pjp-src ${it.type}` });
      if (it.type === 'folder') li.dataset.folder = it.d.id; else if (it.type === 'file') li.dataset.file = it.f.id; else li.dataset.url = it.l.url;
      li.dataset.kind = it.type;
      const lead = it.type === 'folder' ? icon('folder', 'pjp-kind pjp-kind-folder') : it.type === 'file' ? el('span', { className: 'pjp-kind', textContent: (KIND[it.f.kind] || it.f.kind || '').slice(0, 4) }) : favicon(it.l.icon);
      const key = it.type === 'folder' ? it.d.id : it.type === 'file' ? it.f.id : it.l.url;
      if (removing === key) {
        const yes = button(tr('projectws.remove', 'Remove'), async () => {
          yes.disabled = true;
          const out = await page.api.projectFileRemove(page.id, it.f.id).catch(() => null);
          removing = '';
          if (out) { data.files = out.files; data.totals = out.totals; changed(); } else { report(tr('projectws.removeFailed', 'Could not remove the file.')); draw(); }
        }, 'danger');
        const no = button(tr('chatpage.project.cancel', 'Cancel'), () => { removing = ''; draw(); });
        li.classList.add('confirm');
        li.setAttribute('role', 'alert');
        li.append(lead, el('span', { className: 'pjp-row-main' }, el('span', { className: 'pjp-row-name', textContent: tr('projectws.sources.removeAsk', 'Remove “{name}”?', { name: nameOf(it) }) }), el('span', { className: 'pjp-row-meta', textContent: tr('projectws.sources.removeNote', 'This cannot be undone.') })), no, yes);
        queueMicrotask(() => no.focus());
        return li;
      }
      let main;
      if (editing === key) {
        const field = el('input', { type: 'text', className: 'pjp-input pjp-rename', value: it.type === 'folder' ? it.d.name : it.type === 'file' ? it.f.name : it.l.title || '', maxLength: 120, placeholder: it.type === 'file' ? '' : hostShown(it.l.url) });
        field.setAttribute('aria-label', tr('projectws.sources.rename.label', 'Name for {name}', { name: nameOf(it) }));
        let done = false;
        const finish = async (save) => {
          if (done) return;
          done = true;
          editing = '';
          const next = field.value.trim();
          if (save && it.type === 'folder' && next && next !== it.d.name) {
            const out = await page.api.projectFolders(page.id, { rename: { id: it.d.id, name: next } }).catch(() => null);
            if (out && !out.error) setProject(out); else report(tr('projectws.sources.renameFailed', 'Could not rename it.'));
          } else if (save && it.type === 'file' && next && next !== it.f.name) {
            const out = await page.api.projectFileRename(page.id, it.f.id, next).catch(() => null);
            if (out?.ok) data.files = out.files; else report(out?.error || tr('projectws.sources.renameFailed', 'Could not rename it.'));
          } else if (save && it.type !== 'file' && it.type !== 'folder' && next !== (it.l.title || '')) {
            const out = await page.api.projectLink(page.id, { rename: { url: it.l.url, title: next } }).catch(() => null);
            if (out && !out.error) setProject(out); else report(tr('projectws.sources.renameFailed', 'Could not rename it.'));
          }
          changed();
        };
        field.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !isImeEnter(e)) { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); } });
        field.addEventListener('blur', () => finish(true));
        main = el('span', { className: 'pjp-row-main' }, field);
        queueMicrotask(() => { field.focus(); field.select(); });
      } else {
        const text = [el('span', { className: 'pjp-row-name', textContent: nameOf(it), title: it.type === 'folder' ? it.d.path || '' : it.type === 'file' ? [it.f.name, it.f.summary].filter(Boolean).join('\n') : it.l.url }), el('span', { className: 'pjp-row-meta', textContent: metaOf(it) })];
        if (it.type === 'folder') { main = el('button', { type: 'button', className: 'pjp-row-main pjp-row-open', title: it.d.path || '' }); main.append(...text); main.onclick = () => page.api.projectFolders(page.id, { open: it.d.id }).catch(() => null); } else if (it.type === 'file') main = el('span', { className: 'pjp-row-main' }, ...text);
        else {
          main = el('button', { type: 'button', className: 'pjp-row-main pjp-row-open', title: it.l.url });
          main.append(...text);
          main.onclick = () => window.assistant?.openLink?.(it.l.url);
        }
      }
      const more = el('button', { type: 'button', className: 'icon-btn pjp-row-more', title: tr('chats.more', 'More actions') });
      more.setAttribute('aria-label', tr('projectws.sources.actions', 'Actions for {name}', { name: nameOf(it) }));
      more.setAttribute('aria-haspopup', 'menu');
      more.append(icon('more'));
      more.onclick = () => window.chatProjects.menu({ anchor: more, label: nameOf(it), items: rowMenu(it), onClose: () => { if (!document.activeElement || document.activeElement === document.body) more.focus(); } });
      li.append(lead, main, more);
      return li;
    }
    function rowMenu(it) {
      const rename = { label: tr('projectws.sources.rename', 'Rename'), icon: svg('pencil'), run: () => { editing = it.type === 'folder' ? it.d.id : it.type === 'file' ? it.f.id : it.l.url; draw(); } };
      if (it.type === 'folder') return [{ label: tr('projectws.sources.open', 'Open'), icon: svg('open'), run: () => page.api.projectFolders(page.id, { open: it.d.id }).catch(() => null) }, rename, { label: tr('projectws.remove', 'Remove'), icon: svg('trash'), run: () => removeFolder(it.d) }]; // [linked folders]
      if (it.type === 'file') return [rename, { label: tr('projectws.remove', 'Remove'), icon: svg('trash'), run: () => { removing = it.f.id; draw(); } }];
      return [
        { label: tr('projectws.sources.open', 'Open'), icon: svg('open'), run: () => window.assistant?.openLink?.(it.l.url) },
        { label: tr('projectws.sources.reread', 'Re-read the page'), icon: svg('refresh'), run: () => reread(it.l.url) },
        rename,
        { label: tr('projectws.remove', 'Remove'), icon: svg('trash'), run: () => removeLink(it.l) },
      ];
    }
    // [linked folders] unlinking only forgets the folder: nothing in it is touched (Undo links it again)
    async function removeFolder(d) {
      const out = await page.api.projectFolders(page.id, { remove: d.id }).catch(() => null);
      if (!out || out.error) { report(tr('projectws.sources.removeFailed', 'Could not remove it.')); return; }
      setProject(out);
      changed();
      host().undoToast(tr('projectws.folders.removed', 'Unlinked “{name}”. Nothing in it was changed.', { name: d.name }), 8000, async () => {
        const back = await page.api.projectFolders(page.id, { restore: d }).catch(() => null);
        if (!back || back.error) return false;
        setProject(back);
        draw();
        host().refresh();
        return true;
      });
    }
    async function linkFolder() {
      const out = await page.api.projectFolders(page.id, { add: 'local' }).catch(() => null);
      if (!out || out.error) { report(out?.error === 'full' ? tr('projectws.folders.full', 'A project links up to 12 folders.') : out?.error === 'home' || out?.error === 'root' ? tr('projectws.folders.tooBig', 'Pick a folder inside it: a whole drive or your home folder would let the AI read everything.') : tr('projectws.folders.failed', 'Could not link that folder.')); return; }
      setProject(out);
      changed();
    }
    function drivePanel() {
      const url = el('input', { type: 'url', className: 'pjp-input', placeholder: tr('projectws.folders.drive.placeholder', 'drive.google.com/drive/folders/…') });
      url.setAttribute('aria-label', tr('projectws.folders.drive.label', 'The Drive folder’s address'));
      const name = el('input', { type: 'text', className: 'pjp-input', maxLength: 120, placeholder: tr('projectws.folders.drive.name', 'Name (optional)') });
      name.setAttribute('aria-label', tr('projectws.folders.drive.name', 'Name (optional)'));
      const go = button(tr('projectws.sources.add.go', 'Add'), async () => {
        go.disabled = true;
        const out = await page.api.projectFolders(page.id, { add: 'drive', url: url.value, name: name.value }).catch(() => null);
        go.disabled = false;
        if (!out || out.error) { report(out?.error === 'drive' ? tr('projectws.folders.drive.bad', 'That is not a Google Drive folder’s address (it has /folders/ in it).') : out?.error === 'full' ? tr('projectws.folders.full', 'A project links up to 12 folders.') : tr('projectws.folders.failed', 'Could not link that folder.')); url.focus(); return; }
        setProject(out);
        closePanel();
        report('');
        changed();
      }, 'primary');
      const cancel = button(tr('chatpage.project.cancel', 'Cancel'), () => { closePanel(); draw(); add.focus(); });
      panel.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !isImeEnter(e) && e.target.tagName === 'INPUT') { e.preventDefault(); go.click(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel.click(); } });
      panel.hidden = false;
      panel.replaceChildren(el('p', { className: 'pjp-panel-title', textContent: tr('projectws.folders.drive.title', 'Link a Google Drive folder') }), url, name, el('div', { className: 'pjp-line' }, go, cancel), note(tr('projectws.folders.drive.note', 'The AI lists and reads its files with the Drive connector (Google Drive must be connected and on in this project’s Tools). Nothing in it is changed.')));
      draw();
      url.focus();
    }
    async function removeLink(l) {
      const out = await page.api.projectLink(page.id, { remove: l.url }).catch(() => null);
      if (!out || out.error) { report(tr('projectws.sources.removeFailed', 'Could not remove it.')); return; }
      setProject(out);
      changed();
      host().undoToast(tr('projectws.sources.removed', 'Removed “{name}”', { name: l.title || hostShown(l.url) }), 8000, async () => {
        const back = await page.api.projectLink(page.id, { add: { url: l.url, title: l.title || '', site: l.site === true } }).catch(() => null);
        if (!back || back.error) return false;
        setProject(back);
        draw();
        host().refresh();
        return true;
      });
    }
    // Re-read: the page's title (and icon), from a tab that has it open, else one request; only when asked (or just after a link is added).
    async function reread(url, quiet = false) {
      busy.add(url);
      draw();
      const out = await page.api.projectLink(page.id, { refresh: url }).catch(() => null);
      busy.delete(url);
      if (out && !out.error) setProject(out); else if (!quiet) report(out?.error === 'gone' ? '' : tr('projectws.sources.unreachable', 'Could not read that page right now.'));
      draw();
      host().refresh();
    }

    function draw() {
      const rows = items();
      count.textContent = rows.length ? String(rows.length) : '';
      count.hidden = !rows.length;
      const shown = all ? rows : rows.slice(0, SHOWN_SOURCES);
      list.replaceChildren(...shown.map(row));
      list.hidden = !rows.length;
      empty.hidden = Boolean(rows.length) || !panel.hidden;
      foot.hidden = !rows.length;
      foot.replaceChildren(...(rows.length > SHOWN_SOURCES ? [quiet(all ? tr('projectws.showLess', 'Show less') : tr('projectws.showAll', 'Show all {n}', { n: rows.length }), () => { all = !all; draw(); })] : []), el('span', { className: 'pjp-note', textContent: tr('projectws.sources.line', 'The AI reads these only when a chat needs them.') }));
    }

    // ---- Add: files
    async function addFiles(fileList) {
      const files = [...fileList];
      if (!files.length) return;
      report('');
      const problems = [];
      let done = 0;
      for (let i = 0; i < files.length; i += 2) {
        const batch = [];
        for (const f of files.slice(i, i + 2)) {
          if (f.size > MAX_BYTES) { problems.push(`${f.name}: ${tr('projectws.tooBig', 'too large (over {n} MB)', { n: MAX_BYTES / 1048576 })}`); continue; }
          try { batch.push({ name: f.name, bytes: await f.arrayBuffer() }); } catch { problems.push(`${f.name}: ${tr('projectws.unreadable', 'could not be read')}`); }
        }
        report(tr('projectws.reading', 'Reading {n} of {total}…', { n: Math.min(i + 1, files.length), total: files.length }));
        if (!batch.length) continue;
        const out = await page.api.projectFilesAdd(page.id, batch).catch(() => null);
        if (!out) { problems.push(tr('projectws.addFailed', 'Could not add the files.')); continue; }
        for (const r of out.results) if (r.ok) done++; else problems.push(`${r.name}: ${r.error}`);
        data.totals = out.totals;
        data.files = out.files;
        draw();
      }
      report([done ? tr('projectws.added', 'Added {n}.', { n: done }) : '', ...problems].filter(Boolean).join(' '));
      changed();
    }
    input.onchange = () => { const picked = [...input.files]; input.value = ''; addFiles(picked); };

    // ---- Add: a web page or a whole website (one line: the address, and which it is)
    function linkPanel(kind) {
      let chosen = kind;
      let touched = false;
      const url = el('input', { type: 'text', className: 'pjp-input', placeholder: tr('projectws.sources.url.placeholder', 'docs.python.org/3/ or a page address'), inputMode: 'url', spellcheck: false });
      url.setAttribute('aria-label', tr('projectws.sources.url.label', 'Web address'));
      const seg = el('div', { className: 'pjp-seg' });
      seg.setAttribute('role', 'group');
      seg.setAttribute('aria-label', tr('projectws.sources.kind', 'What to add'));
      const hint = el('p', { className: 'pjp-note' });
      const buttons = {};
      for (const [value, label] of [['page', tr('projectws.sources.kind.page', 'Just this page')], ['site', tr('projectws.sources.kind.site', 'The whole site')]]) {
        const b = el('button', { type: 'button', className: 'pjp-seg-btn', textContent: label });
        b.onclick = () => { chosen = value; touched = true; sync(); url.focus(); };
        buttons[value] = b;
        seg.append(b);
      }
      function sync() {
        for (const [value, b] of Object.entries(buttons)) { b.setAttribute('aria-pressed', String(chosen === value)); b.classList.toggle('on', chosen === value); }
        const u = asUrl(url.value);
        const where = u ? `${hostShown(u.href)}${u.pathname === '/' ? '' : u.pathname}` : '';
        hint.textContent = chosen === 'site'
          ? tr('projectws.sources.hint.site', 'The AI can search and read pages under {where} when a chat needs them (a few at a time).', { where: where || tr('projectws.sources.hint.address', 'this address') })
          : '';
        hint.hidden = !hint.textContent;
      }
      url.addEventListener('input', () => { if (!touched) chosen = looksLikeSite(url.value) ? 'site' : 'page'; sync(); say.textContent = ''; });
      const go = button(tr('projectws.sources.add.go', 'Add'), async () => {
        const u = asUrl(url.value);
        if (!u) { report(tr('projectws.pages.invalid', 'That is not a web address (http or https).')); url.focus(); return; }
        go.disabled = true;
        const site = chosen === 'site';
        const out = await page.api.projectLink(page.id, { add: { url: u.href, title: '', site } }).catch(() => null);
        go.disabled = false;
        if (!out || out.error) { report(out?.error === 'full' ? tr('projectws.pages.full', 'A project holds up to 25 pages and websites.') : tr('projectws.pages.invalid', 'That is not a web address (http or https).')); return; }
        setProject(out);
        closePanel();
        report('');
        changed();
        const added = (out.links || []).find((l) => (l.site === true) === site && (site ? l.url.startsWith(`${u.origin}`) : l.url === u.href.replace(/#.*$/, '')) && !l.title);
        if (added) reread(added.url, true);
      }, 'primary');
      const cancel = button(tr('chatpage.project.cancel', 'Cancel'), () => { closePanel(); draw(); add.focus(); });
      url.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !isImeEnter(e)) { e.preventDefault(); go.click(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel.click(); } });
      panel.hidden = false;
      panel.replaceChildren(seg, el('div', { className: 'pjp-line pjp-nowrap' }, url, go, cancel), hint);
      sync();
      draw();
      url.focus();
    }

    // ---- Add: pages that are open in your tabs (titles and icons, tick the ones to add)
    async function tabsPanel() {
      const tabs = await page.api.projectTabs(page.id).catch(() => null);
      const choose = new Set();
      const body = el('ul', { className: 'pjp-list pjp-tabs' });
      body.setAttribute('aria-label', tr('projectws.sources.tabs', 'Open tabs'));
      const go = button('', async () => {
        go.disabled = true;
        const out = await page.api.projectAddTab(page.id, [...choose]).catch(() => null);
        if (out?.project) setProject(out.project);
        closePanel();
        report(out?.ok ? tr('projectws.sources.tabs.added', 'Added {n}.', { n: out.added }) + (out.already ? ` ${tr('projectws.sources.tabs.already', '{n} already here.', { n: out.already })}` : '') : out?.reason === 'full' ? tr('projectws.pages.full', 'A project holds up to 25 pages and websites.') : tr('projectws.pages.notweb', 'That tab is not a web page.'));
        changed();
      }, 'primary');
      const refreshGo = () => { go.textContent = choose.size > 1 ? tr('projectws.sources.tabs.addN', 'Add {n} tabs', { n: choose.size }) : tr('projectws.sources.tabs.add1', 'Add tab'); go.disabled = !choose.size; };
      for (const t of tabs || []) {
        const box = el('input', { type: 'checkbox', disabled: t.added });
        box.onchange = () => { if (box.checked) choose.add(t.id); else choose.delete(t.id); refreshGo(); };
        const li = el('li', { className: 'pjp-tab' });
        const label = el('label', { className: 'pjp-tab-label' }, box, favicon(t.icon), el('span', { className: 'pjp-row-main' }, el('span', { className: 'pjp-row-name', textContent: t.title || hostShown(t.url), title: t.url }), el('span', { className: 'pjp-row-meta', textContent: t.added ? `${hostShown(t.url)} · ${tr('projectws.sources.tabs.in', 'already added')}` : hostShown(t.url) })));
        li.append(label);
        body.append(li);
      }
      const cancel = button(tr('chatpage.project.cancel', 'Cancel'), () => { closePanel(); draw(); add.focus(); });
      panel.hidden = false;
      panel.replaceChildren(el('p', { className: 'pjp-panel-title', textContent: tr('projectws.sources.tabs.title', 'Add open tabs') }), ...(tabs?.length ? [body] : [note(tr('projectws.sources.tabs.none', 'No web pages are open.'))]), el('div', { className: 'pjp-line pjp-end' }, cancel, ...(tabs?.length ? [go] : [])));
      refreshGo();
      panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel.click(); } });
      draw();
      (body.querySelector('input:not(:disabled)') || cancel).focus();
    }

    add.onclick = () => window.chatProjects.menu({
      anchor: add, label: tr('projectws.sources.add', 'Add'),
      items: [
        { label: tr('projectws.sources.upload', 'Upload files…'), icon: svg('clip'), run: () => input.click() },
        { label: tr('projectws.sources.menu.page', 'Add a web page…'), icon: svg('page'), run: () => linkPanel('page') },
        { label: tr('projectws.sources.menu.site', 'Add a whole website…'), icon: svg('globe'), run: () => linkPanel('site') },
        { label: tr('projectws.sources.menu.tabs', 'Add open tabs…'), icon: svg('tabs'), run: () => tabsPanel() },
        { label: tr('projectws.folders.menu.local', 'Link a folder on this computer…'), icon: svg('folder'), run: () => linkFolder() }, // [linked folders]
        { label: tr('projectws.folders.menu.drive', 'Link a Google Drive folder…'), icon: svg('folder'), run: () => drivePanel() },
      ],
      onClose: () => { if (!document.activeElement || document.activeElement === document.body) add.focus(); },
    });
    root.pick = () => input.click();
    root.link = linkPanel;
    root.body.append(panel, empty, list, foot, say, input);
    if (!data.keychain) root.body.prepend(note(tr('projectws.nokeychain', 'Files need your system’s secure storage (the keychain), which is not available here, so they cannot be kept.')));
    // files and links dropped on the card
    const wants = (e) => { const types = [...(e.dataTransfer?.types || [])]; return types.includes('Files') || types.includes('text/uri-list'); };
    for (const type of ['dragenter', 'dragover']) root.addEventListener(type, (e) => { if (wants(e)) { e.preventDefault(); root.classList.add('dropping'); } });
    root.addEventListener('dragleave', (e) => { if (!root.contains(e.relatedTarget)) root.classList.remove('dropping'); });
    root.addEventListener('drop', async (e) => {
      e.preventDefault();
      root.classList.remove('dropping');
      if (e.dataTransfer?.files?.length) { addFiles(e.dataTransfer.files); return; }
      const dropped = String(e.dataTransfer?.getData('text/uri-list') || '').split(/\r?\n/).filter((l) => l && !l.startsWith('#')).slice(0, 10);
      for (const link of dropped) {
        const u = asUrl(link);
        if (!u) continue;
        const out = await page.api.projectLink(page.id, { add: { url: u.href, title: '' } }).catch(() => null);
        if (out && !out.error) { setProject(out); const l = out.links.find((x) => !x.site && x.url === u.href.replace(/#.*$/, '')); changed(); if (l && !l.title) reread(l.url, true); } else if (out?.error === 'full') { report(tr('projectws.pages.full', 'A project holds up to 25 pages and websites.')); break; }
      }
    });
    draw();
    return root;
  }

  // ---- folder: where the project lives on this computer (set up and changed in the project's editor, host.editFolder)
  const swapFolder = (old, data) => { const next = folderCard(data); old.replaceWith(next); return next; };
  // The project's plain files (INSTRUCTIONS.md, AGENTS.md, sources.md, Sources/, project.json): on or off, and a way to look at the folder now.
  function plainFiles(card, data) {
    const p = data.project;
    const box = el('div', { className: 'pjp-plain' });
    const say = status();
    if (p.portable) {
      box.append(note(tr('projectws.portable.on', 'Plain files here: INSTRUCTIONS.md, AGENTS.md, sources.md and Sources/. Edits made elsewhere are picked up when you return to Lumen.')));
      const check = button(tr('projectws.portable.check', 'Check the folder'), async () => {
        check.disabled = true;
        const out = await page.api.projectFolder(page.id, 'sync').catch(() => null);
        check.disabled = false;
        let msg = out?.missing ? tr('chatpage.project.folder.missing', 'Folder missing') : out?.changed ? tr('projectws.portable.picked', 'Picked up changes from the folder.') : tr('projectws.portable.none', 'No changes in the folder.');
        if (out?.conflicts?.length) msg += ` ${tr('projectws.portable.conflicts', 'Both sides changed: the other text is kept in {names}.', { names: out.conflicts.join(', ') })}`;
        if (out?.changed) await reload(); // (the cards are drawn again: the line goes on the new one)
        const live = page?.side.querySelector('.pjp-folder .pjp-status') || say;
        live.textContent = msg;
      });
      const off = button(tr('projectws.portable.off', 'Stop'), async () => {
        const out = await page.api.projectFolder(page.id, 'portable', false).catch(() => null);
        if (out?.ok && out.project) { data.project = out.project; swapFolder(card, data); }
      });
      off.title = tr('projectws.portable.off.tip', 'Stop keeping plain files. The files in the folder stay where they are.');
      box.append(el('div', { className: 'pjp-line' }, check, off), say);
      return box;
    }
    const ask = el('div', { className: 'pjp-line' });
    const on = button(tr('projectws.portable.turnOn', 'Keep as plain files…'), () => {
      on.hidden = true;
      const sure = note(tr('projectws.portable.note', 'INSTRUCTIONS.md and AGENTS.md (the name coding agents look for), sources.md, project.json and the files you add in Sources/. They are plain files and are not encrypted: anyone who can open the folder can read them. Lumen reads them again when you change them in another program. Files already added keep only their text, encrypted in Lumen; they are not copied out.'));
      const go = button(tr('projectws.portable.write', 'Write the files'), async () => {
        go.disabled = true;
        const out = await page.api.projectFolder(page.id, 'portable', true).catch(() => null);
        if (out?.ok && out.project) { data.project = out.project; swapFolder(card, data); host().refresh(); await reload(); } else { go.disabled = false; say.textContent = tr('projectws.portable.failed', 'Could not write the files.'); }
      }, 'primary');
      const no = button(tr('chatpage.project.cancel', 'Cancel'), () => { sure.remove(); ask2.remove(); on.hidden = false; on.focus(); });
      const ask2 = el('div', { className: 'pjp-line' }, no, go);
      box.prepend(sure);
      box.append(ask2);
      go.focus();
    });
    ask.append(on);
    box.append(ask, say);
    return box;
  }
  function folderCard(data) {
    const p = data.project;
    const root = card(tr('chatpage.project.folder', 'Folder'), { tip: p.folder ? tr('projectws.folder.note', 'Chats of this project are saved here as Markdown files unless you turn that off in the project’s settings.') : '', className: 'pjp-folder' });
    if (p.folder) {
      root.body.append(el('p', { className: `pjp-path${p.folderMissing ? ' missing' : ''}`, textContent: p.folderMissing ? `${tr('chatpage.project.folder.missing', 'Folder missing')}: ${p.folder}` : p.folder, title: p.folder }));
      root.body.append(el('div', { className: 'pjp-line' },
        p.folderMissing ? button(tr('chatpage.project.folder.missingFix', 'Folder missing…'), () => host().editFolder(data.project), 'primary') : button(tr('chatpage.project.folder.open', 'Open folder'), () => page.api.projectFolder(page.id, 'open').catch(() => null)),
        button(tr('projectws.folder.change', 'Change…'), () => host().editFolder(data.project))));
      if (!p.folderMissing) root.body.append(plainFiles(root, data));
    } else {
      root.body.append(note(tr('chatpage.project.folder.none', 'This project has no folder yet.')));
      const say = status();
      const make = button(tr('projectws.folder.save', 'Save project to a folder'), async () => {
        make.disabled = true;
        const out = await page.api.projectFolder(page.id, 'save-folder').catch(() => null);
        if (out?.ok && out.project) { data.project = out.project; swapFolder(root, data); host().refresh(); page.sub?.(); host().toast(tr('projectws.folder.saved', 'Saved to {path}', { path: out.folder })); } else { make.disabled = false; say.textContent = tr('projectws.folder.saveFailed', 'Could not make the folder.'); }
      });
      root.body.append(el('div', { className: 'pjp-line' }, make, button(tr('projectws.folder.add', 'Add a folder…'), () => host().editFolder(data.project))), say);
      root.body.append(note(tr('projectws.folder.saveNote', 'Makes a folder with the instructions and sources as plain files and the chats as Markdown.')));
    }
    return root;
  }

  // ---- defaults: a summary, and the controls when asked
  function defaultsCard(data) {
    const models = (host().models?.() || []).filter((m) => m.value && !m.value.includes('__'));
    const label = (value) => (value ? models.find((m) => m.value === value)?.label || value : tr('projectws.defaults.usual', 'My usual model'));
    const edit = button(tr('projectws.edit', 'Edit'), () => { editing = !editing; draw(); });
    const root = card(tr('projectws.defaults', 'Defaults'), { tip: tr('projectws.defaults.note', 'A new chat in this project starts with these. The model and Plan first can still be changed in the chat. The tools of another chat are not affected.'), actions: [edit], className: 'pjp-defaults' });
    let editing = false;
    const say = status();
    function draw() {
      edit.textContent = editing ? tr('projectws.done', 'Done') : tr('projectws.edit', 'Edit');
      const d = data.project.defaults || {};
      if (!editing) {
        const bits = [label(d.model), d.plan ? tr('projectws.defaults.plan.on', 'Plan first') : '', d.assistant === false ? tr('projectws.defaults.assistant.off', 'New chat each time') : ''].filter(Boolean); // ([project tools] the apps, servers and skills are on the Tools card)
        root.body.replaceChildren(el('p', { className: 'pjp-summary', textContent: bits.join(' · ') }), say);
        return;
      }
      const model = el('select', { className: 'pjp-select' });
      model.setAttribute('aria-label', tr('projectws.defaults.model', 'Model for new chats'));
      model.append(el('option', { value: '', textContent: tr('projectws.defaults.usual', 'My usual model') }));
      for (const m of models) model.append(el('option', { value: m.value, textContent: m.label }));
      if (d.model && !models.some((m) => m.value === d.model)) model.append(el('option', { value: d.model, textContent: d.model }));
      model.value = d.model || '';
      const check = (text, on) => { const input = el('input', { type: 'checkbox', checked: on }); return { input, label: el('label', { className: 'pjp-check' }, input, el('span', { textContent: text })) }; };
      const plan = check(tr('projectws.defaults.plan', 'Plan first: the AI only reads and shows a plan before it acts'), d.plan === true);
      // [project assistant] on: the page's box continues one ongoing chat; off: it starts a new chat each time
      const helper = check(tr('projectws.defaults.assistant', 'Assistant: the box on the project page continues one ongoing chat (off: it starts a new chat each time)'), d.assistant !== false);
      const save = async () => {
        const out = await page.api.projectDefaults(page.id, { model: model.value, plan: plan.input.checked, assistant: helper.input.checked }).catch(() => null);
        say.textContent = out ? tr('projectws.saved', 'Saved.') : tr('chatpage.project.failed', 'Could not save the project.');
        if (out) { const was = data.project.assistant; data.project = out; page.data.project = out; page.syncModel?.(); if (was !== out.assistant) page.redrawStart?.(); }
      };
      for (const n of [model, plan.input, helper.input]) n.onchange = save;
      root.body.replaceChildren(el('label', { className: 'pjp-field' }, el('span', { textContent: tr('projectws.defaults.model', 'Model for new chats') }), model), plan.label, helper.label, say);
    }
    draw();
    return root;
  }

  // ---- [about you] the Overview's About you card (a project with a profile, so a Job applications one): how much is filled in, the base
  // résumé, and a button to the About you view, where it is all edited.
  function aboutCard(data) {
    if (!isJob(data.project) && !data.project.profileId) return null;
    const root = card(tr('about.title', 'About you'), { tip: tr('about.tip', 'What the AI knows about you in this project, so you don’t have to tell it again: your details, base résumé, highlights and saved answers. The AI adds what you tell it; you can change anything.'), actions: [button(tr('about.open', 'Open'), () => page.setView?.('about'))], className: 'pjp-about' });
    const line = el('p', { className: 'pjp-summary', textContent: tr('projecttpl.apps.loading', 'Loading…') });
    root.body.append(line);
    const me = page;
    page.api.projectAbout?.(data.project.id).then((out) => {
      if (me !== page || !root.isConnected) return;
      const a = out?.about;
      if (!a) { line.textContent = tr('about.none', 'Nothing saved yet.'); return; }
      line.textContent = [tr('about.filled', '{n} of {total} details', { n: a.filled, total: a.total }), a.resume ? tr('about.resumeIs', 'base résumé: {name}', { name: a.resume.name }) : tr('about.noResume', 'no base résumé yet'), a.answers.length ? tr('about.answersN', '{n} saved answers', { n: a.answers.length }) : ''].filter(Boolean).join(' · ');
      if (!a.resume) root.body.append(el('div', { className: 'pjp-line' }, button(tr('about.files.choose', 'Choose file…'), () => page.setView?.('about'), 'primary')));
    }).catch(() => { if (root.isConnected) line.textContent = tr('about.failed', 'Could not read your profile.'); });
    return root;
  }

  // ---- [project tools] the Overview's Tools card: what this project's chats get (apps, MCP servers, skills) in a line, the apps it still
  // needs connected, and Manage, which opens the Tools view (chat-project-tools.js, loaded here the first time).
  function toolsCard(data) {
    const root = card(tr('projecttools.title', 'Tools'), { tip: tr('projecttools.tip', 'The apps, MCP servers and skills this project’s chats can use. A new chat here gets these; chats outside the project are not affected.'), actions: [button(tr('projecttools.manageBtn', 'Manage'), () => page.setView?.('tools'))], className: 'pjp-tools' });
    const line = el('p', { className: 'pjp-summary', textContent: tr('projecttpl.apps.loading', 'Loading…') });
    root.body.append(line);
    const me = page;
    Promise.all([loadTools(), page.api.projectTools ? page.api.projectTools(data.project.id).catch(() => null) : null]).then(([ok, out]) => {
      if (me !== page || !root.isConnected) return;
      if (!ok || !out?.catalog) { line.textContent = tr('projecttools.failed', 'Could not read your apps and tools.'); return; }
      line.textContent = window.chatProjectTools.summary(out.catalog, tr);
      const missing = out.catalog.all.apps ? [] : out.catalog.apps.filter((a) => a.on && !a.connected);
      if (missing.length) root.body.append(el('div', { className: 'pjp-line' }, el('span', { className: 'pjp-note pjp-warn', textContent: tr('projecttools.missing', 'Not connected yet: {names}', { names: missing.map((a) => a.name).join(', ') }) }), button(tr('projecttools.connectBtn', 'Connect…'), () => page.setView?.('tools'), 'primary')));
    });
    return root;
  }

  // ---- [project permissions] how much the AI asks in this project's chats, and the sites allowed with Always in them
  // (features/permission-mode.js; kept on this computer only). "Use default" follows Settings → AI. Background tasks bypass only with
  // Settings → AI's own background switch (a project can't turn that on), and the list removes a site with two clicks.
  function permissionsCard(data) {
    const root = card(tr('projectws.perm', 'Permissions'), { tip: tr('projectws.perm.note', 'How much the AI asks in this project’s chats. Use default follows Settings → AI. Kept on this computer only: it is not synced or written to the project’s folder.'), className: 'pjp-perm' });
    const say = status();
    const save = async (patch) => {
      const out = await page.api.projectPermissions?.(page.id, patch).catch(() => null);
      say.textContent = out ? tr('projectws.saved', 'Saved.') : tr('chatpage.project.failed', 'Could not save the project.');
      if (out) { data.project = out; draw(); }
    };
    function draw() {
      const p = data.project || {};
      const mode = el('select', { className: 'pjp-select', id: 'pjp-perm-mode' });
      mode.setAttribute('aria-label', tr('projectws.perm.mode', 'Asking before it acts'));
      for (const [v, label] of [['', tr('projectws.perm.default', 'Use default (Settings → AI)')], ['ask', tr('settings.ai.permissionMode.ask', 'Ask')], ['auto', tr('settings.ai.permissionMode.auto', 'Auto-allow actions')], ['bypass', tr('settings.ai.permissionMode.bypass', 'Bypass permissions')]]) mode.append(el('option', { value: v, textContent: label }));
      mode.value = ['ask', 'auto', 'bypass'].includes(p.permissionMode) ? p.permissionMode : '';
      mode.onchange = () => save({ permissionMode: mode.value || null });
      const parts = [el('label', { className: 'pjp-field' }, el('span', { textContent: tr('projectws.perm.mode', 'Asking before it acts') }), mode)];
      if (p.permissionMode === 'bypass') {
        parts.push(el('p', { className: 'pjp-note pjp-warn', textContent: tr('sidebar.perm.bypass.desc', 'Skips every card.') }));
        parts.push(note(tr('projectws.perm.background', 'Background tasks and routines of this project bypass only if Settings → AI → “Bypass in background tasks and routines too” is also on.')));
      }
      const hosts = Array.isArray(p.allowedHosts) ? p.allowedHosts : [];
      parts.push(el('h3', { className: 'pjp-sub', textContent: tr('projectws.perm.sites', 'Sites always allowed here') }));
      if (!hosts.length) parts.push(note(tr('projectws.perm.sites.none', 'None yet. “Always allow … in this project” on a site’s card adds it here; other chats still ask.')));
      else {
        const list = el('ul', { className: 'pjp-list', id: 'pjp-perm-sites' });
        list.setAttribute('aria-label', tr('projectws.perm.sites', 'Sites always allowed here'));
        for (const h of hosts) {
          const li = el('li', { className: 'pjp-row' });
          li.dataset.host = h;
          li.append(el('div', { className: 'pjp-row-main' }, el('span', { className: 'pjp-row-text', textContent: h })),
            twoStep(tr('projectws.remove', 'Remove'), tr('projectws.removeAgain', 'Click again to remove'), () => save({ allowedHosts: hosts.filter((x) => x !== h) }), 'pjp-row-btn'));
          list.append(li);
        }
        parts.push(list);
      }
      root.body.replaceChildren(...parts, say);
    }
    draw();
    return root;
  }

  // ---- memory: what the AI saved in this project's chats
  function memoryCard(data) {
    const list = el('ul', { className: 'pjp-list' });
    list.setAttribute('aria-label', tr('projectws.memory', 'Memory'));
    const root = card(tr('projectws.memory', 'Memory'), { tip: tr('projectws.memory.note', 'Saved in this project’s chats, so only its chats see it, next to your general memory.'), className: 'pjp-memory' });
    const count = el('span', { className: 'pjp-badge' });
    root.head.querySelector('h2').after(count);
    const empty = note(data.memoryOn ? tr('projectws.empty.memory', 'Nothing saved for this project yet. The AI saves what you decide here (goals, deadlines, names), and you can add a note yourself.') : tr('projectws.memory.off', 'Memory is off. Turn it on in Settings → AI → Instructions and memory, and what the AI saves in this project’s chats is kept here.'));
    // [project memory] Add a note yourself, edit one (click its text), pin it (always sent first, never pushed out), forget it; a filter once
    // there are many, the first SHOWN_MEMORY with "Show all", and a line offering to forget what nobody has touched for months.
    const SHOWN_MEMORY = 8;
    const say = status();
    let filter = '';
    let all = false;
    const change = async (what) => {
      const out = await page.api.projectMemory(page.id, what).catch(() => null);
      if (!out) { say.textContent = tr('projectws.memory.failed', 'Could not change memory.'); return false; }
      data.memory = out.memory;
      data.stale = out.stale;
      say.textContent = out.ok ? '' : out.error;
      draw();
      return out.ok;
    };
    const search = el('input', { type: 'search', className: 'pjp-input pjp-memory-filter', placeholder: tr('projectws.memory.filter', 'Filter notes') });
    search.setAttribute('aria-label', tr('projectws.memory.filter', 'Filter notes'));
    search.addEventListener('input', () => { filter = search.value.trim().toLowerCase(); draw(); });
    const more = quiet('', () => { all = !all; draw(); }, 'pjp-memory-more');
    const tidy = el('p', { className: 'pjp-note pjp-memory-tidy' });
    const editor = (value, onSave, onDone) => {
      const input = el('input', { type: 'text', className: 'pjp-input', value, maxLength: 300 });
      input.setAttribute('aria-label', tr('projectws.memory.input', 'Note'));
      const save = button(tr('chatpage.project.save', 'Save'), async () => { const v = input.value.trim(); if (!v) return; save.disabled = true; const ok = await onSave(v); save.disabled = false; if (ok) onDone(); }, 'primary');
      const cancel = button(tr('chatpage.project.cancel', 'Cancel'), () => onDone());
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !isImeEnter(e)) { e.preventDefault(); save.click(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel.click(); }
      });
      const box = el('div', { className: 'pjp-memory-edit' }, input, save, cancel);
      requestAnimationFrame(() => input.focus());
      return box;
    };
    const addBox = el('div', { className: 'pjp-memory-add' });
    addBox.hidden = true;
    const add = button(tr('projectws.memory.add', 'Add'), () => {
      add.hidden = true;
      addBox.hidden = false;
      page.editing.add('memory');
      const done = () => { addBox.hidden = true; addBox.replaceChildren(); add.hidden = false; page.editing.delete('memory'); };
      addBox.replaceChildren(editor('', (v) => change({ add: v }), done));
    });
    add.hidden = !data.memoryOn;
    root.head.append(add);
    function row(e) {
      const li = el('li', { className: `pjp-row${e.pinned ? ' pinned' : ''}` });
      li.dataset.memory = e.id;
      const text = el('span', { className: 'pjp-row-text', textContent: e.text, tabIndex: 0, title: tr('projectws.instructions.click', 'Click to edit') });
      const main = el('div', { className: 'pjp-row-main' }, text);
      if (e.pinned) main.prepend(el('span', { className: 'pjp-chip pjp-pin-chip', textContent: tr('projectws.memory.pinned', 'Pinned') }));
      const edit = () => {
        page.editing.add('memory');
        li.replaceChildren(editor(e.text, (v) => change({ update: { id: e.id, text: v } }), () => { page.editing.delete('memory'); draw(); }));
      };
      text.onclick = () => { if (!getSelection()?.toString()) edit(); };
      text.addEventListener('keydown', (k) => { if (k.key === 'Enter' && !isImeEnter(k)) { k.preventDefault(); edit(); } });
      const pin = button(e.pinned ? tr('projectws.memory.unpin', 'Unpin') : tr('projectws.memory.pin', 'Pin'), () => change({ pin: { id: e.id, on: !e.pinned } }), 'pjp-row-btn pjp-memory-pin');
      pin.title = tr('projectws.memory.pinTip', 'A pinned note always goes to the AI first and is never pushed out.');
      li.append(main, pin, twoStep(tr('projectws.forget', 'Forget'), tr('projectws.forgetAgain', 'Click again to forget'), async () => {
        const ok = await page.api.projectMemoryForget(page.id, e.id).catch(() => false);
        if (ok) { data.memory = data.memory.filter((x) => x.id !== e.id); data.stale = (data.stale || []).filter((x) => x !== e.id); draw(); } else li.querySelector('button:last-child').disabled = false;
      }, 'pjp-row-btn'));
      return li;
    }
    function draw() {
      const entries = data.memory || [];
      count.textContent = entries.length ? String(entries.length) : '';
      count.hidden = !entries.length;
      search.hidden = entries.length <= SHOWN_MEMORY;
      const shown = filter ? entries.filter((e) => e.text.toLowerCase().includes(filter)) : entries;
      const cut = all || filter ? shown : shown.slice(0, SHOWN_MEMORY);
      list.replaceChildren(...cut.map(row));
      list.hidden = !cut.length;
      more.hidden = Boolean(filter) || shown.length <= SHOWN_MEMORY;
      more.textContent = all ? tr('projectws.showLess', 'Show less') : tr('projectws.showAll', 'Show all {n}', { n: shown.length });
      empty.hidden = Boolean(entries.length);
      const old = (data.stale || []).length;
      tidy.hidden = !old;
      if (old) {
        tidy.replaceChildren(el('span', { textContent: tr(old === 1 ? 'projectws.memory.stale1' : 'projectws.memory.stale', old === 1 ? '1 note hasn’t changed in 6 months. ' : '{n} notes haven’t changed in 6 months. ', { n: old }) }),
          twoStep(tr('projectws.memory.tidy', 'Forget them'), tr('projectws.forgetAgain', 'Click again to forget'), () => change({ tidy: data.stale.slice() }), 'pjp-memory-tidy-btn'));
      }
    }
    root.body.append(empty, addBox, search, list, more, tidy, say);
    draw();
    return root;
  }

  // ---- [ai preferences] Settings view: what the AI changed when asked in a chat (ai/preferences.js: this project's goal, new-chat defaults and notes,
  // and the browser's look), newest first, each with Undo. Kept for this run of Lumen; the chat's own row has the same Undo.
  function aiChangesCard() {
    const prefs = window.assistant?.preferences;
    if (!prefs?.list) return null;
    const root = card(tr('prefs.card', 'Changed by the AI'), { tip: tr('prefs.card.tip', 'Settings the AI changed when you asked in a chat: this project’s goal, defaults and notes, and how the browser looks. Undo puts the old value back. The AI never changes permissions, privacy or security.'), className: 'pjp-ai-changes' });
    const say = status();
    const me = page;
    const draw = async () => {
      const list = await prefs.list(me.id).catch(() => []);
      if (me !== page) return;
      if (!list.length) { root.body.replaceChildren(note(tr('prefs.none', 'Nothing yet. Say it in a chat here (“use dark mode”, “remember I cite in APA”) and the change shows here with Undo.')), say); return; }
      const ul = el('ul', { className: 'pjp-list pjp-ai-list' });
      ul.setAttribute('aria-label', tr('prefs.card', 'Changed by the AI'));
      for (const e of list.slice(0, 12)) {
        const li = el('li', { className: `pjp-row pjp-ai-change${e.undone ? ' undone' : ''}` });
        li.dataset.token = e.token;
        const where = e.scope === 'app' ? tr('prefs.scope.app', 'Browser') : tr('prefs.scope.project', 'This project');
        li.append(el('div', { className: 'pjp-row-main' },
          el('span', { className: 'pjp-row-text', textContent: tr('prefs.changed', 'Changed {label}: {from} → {to}', { label: e.label, from: e.from, to: e.to }) }),
          el('span', { className: 'pjp-row-meta', textContent: [where, when(e.at), e.undone ? tr('prefs.undoneShort', 'undone') : ''].filter(Boolean).join(' · ') })));
        if (!e.undone) {
          const undo = button(tr('memory.undo', 'Undo'), async () => {
            undo.disabled = true;
            const r = await prefs.undo(e.token).catch(() => 'gone');
            say.textContent = tr(r === 'undone' ? 'prefs.undone' : r === 'changed' ? 'prefs.changedSince' : 'prefs.gone', r === 'undone' ? 'Undone: back as it was.' : r === 'changed' ? 'Changed again since, so it was left as it is.' : 'Can’t be undone any more.');
            if (r === 'undone' && e.scope === 'project') await reload(true);
            if (root.isConnected) draw();
          }, 'pjp-ai-undo');
          li.append(undo);
        }
        ul.append(li);
      }
      root.body.replaceChildren(ul, say);
    };
    root.body.append(note(tr('projecttpl.apps.loading', 'Loading…')));
    draw();
    return root;
  }

  // ---- [project places] Key documents and Where things are: what the project's chats opened, read, edited or cited, most used first
  // (ai/project-places.js). Open, rename (click the name), pin, remove; documents first, then the folders and sites the chats keep coming back to.
  const PLACE_KIND = { file: 'File', pdf: 'PDF', doc: 'Word', sheet: 'Sheet', slides: 'Slides', drive: 'Drive', onedrive: 'OneDrive', web: 'Web', folder: 'Folder', site: 'Site' };
  const SHOWN_PLACES = 6;
  // ---- [project templates] Applications: a project made from the Job applications template (features/project-templates.js). Its
  // automation profile in short (Edit profile opens lumen://automations), a count per stage, the newest applications (the AI logs them
  // with the applications tool; its automations' submits count too) and Export CSV. Drawn empty first, filled when the tracker answers.
  function applicationsCard(data) {
    if (data.project?.template !== 'job-applications' || typeof page.api.projectApplications !== 'function') return null;
    const root = card(tr('projecttpl.apps', 'Applications'), { tip: tr('projecttpl.apps.tip', 'The applications in this project: the ones the AI logged after you submitted, and the ones its automations submitted. Kept on this computer with your automations, encrypted.'), className: 'pjp-apps' });
    const say = status();
    const id = page.id;
    const day = (t) => (t ? new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '');
    root.head.append(
      button(tr('projecttpl.apps.profile', 'Edit profile'), () => page.api.projectApplications(id, 'open').catch(() => null)),
      button(tr('projecttpl.apps.export', 'Export CSV'), async () => {
        const out = await page.api.projectApplications(id, 'export').catch(() => null);
        say.textContent = out?.ok ? tr('projecttpl.apps.exported', 'Saved.') : out?.canceled ? '' : tr('projecttpl.apps.exportFailed', 'Could not save the file.');
      }),
    );
    root.body.append(note(tr('projecttpl.apps.loading', 'Loading…')));
    page.api.projectApplications(id, 'get').then((t) => {
      if (!t || !root.isConnected) return;
      const parts = [];
      const p = t.profile;
      parts.push(note(p ? tr('projecttpl.apps.profileLine', 'Profile “{name}”: résumé {resume}, cover letter {cover}.', { name: p.name, resume: p.resume || tr('projecttpl.apps.none', 'not chosen yet'), cover: p.cover || tr('projecttpl.apps.none', 'not chosen yet') }) : tr('projecttpl.apps.noProfile', 'No automation profile yet: Edit profile makes one.')));
      const counts = (t.stages || []).filter((st) => t.counts?.[st]).map((st) => `${t.counts[st]} ${tr(`projecttpl.stage.${st}`, st)}`);
      parts.push(note(t.total ? counts.join(' · ') : tr('projecttpl.apps.empty', 'Nothing yet. Ask in a chat here: “tailor my résumé for this posting”, and after you submit, the AI logs it.')));
      if (t.entries?.length) {
        const list = el('ul', { className: 'pjp-list pjp-apps-list' });
        for (const e of t.entries.slice(0, 12)) {
          const li = el('li', { className: 'pjp-row pjp-app' });
          const label = el('span', { className: 'pjp-row-text', textContent: [e.company || '?', e.role].filter(Boolean).join(' — '), title: e.url || '' });
          if (e.url) { label.tabIndex = 0; label.setAttribute('role', 'link'); label.onclick = () => window.assistant?.openLink?.(e.url); label.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !isImeEnter(ev)) window.assistant?.openLink?.(e.url); }); }
          li.append(el('div', { className: 'pjp-row-main' }, el('span', { className: `pjp-chip pjp-stage ${e.stage}`, textContent: tr(`projecttpl.stage.${e.stage}`, e.stage) }), label, el('span', { className: 'pjp-place-loc', textContent: day(e.at) })));
          list.append(li);
        }
        parts.push(list);
        if (t.total > 12) parts.push(note(tr('projecttpl.apps.more', '{n} more in the CSV.', { n: t.total - 12 })));
      }
      parts.push(say);
      root.body.replaceChildren(...parts);
    }).catch(() => { root.body.replaceChildren(note(tr('projecttpl.apps.failed', 'Could not read the tracker.'))); });
    return root;
  }

  function placesCard(data) {
    const root = card(tr('projectws.places', 'Key documents'), { tip: tr('projectws.places.tip', 'Where this project’s documents are: what its chats opened, read or edited, most used first. Each chat in the project gets this list, so the AI can open the right one straight away. Kept on this computer, encrypted.'), className: 'pjp-places' });
    const say = status();
    let all = false;
    const change = async (what) => {
      const out = await page.api.projectPlaces(page.id, what).catch(() => null);
      if (!out) { say.textContent = tr('projectws.places.failed', 'Could not change the list.'); return false; }
      if (what.open === undefined) { data.places = out.places; draw(); }
      say.textContent = out.ok ? '' : out.error;
      return out.ok;
    };
    const row = (p) => {
      const li = el('li', { className: `pjp-row pjp-place${p.pinned ? ' pinned' : ''}` });
      li.dataset.place = p.id;
      const name = el('span', { className: 'pjp-row-text pjp-place-name', textContent: p.label, tabIndex: 0, title: tr('projectws.places.rename', 'Click to rename') });
      const where = el('span', { className: 'pjp-place-loc', textContent: p.loc, title: p.loc });
      const main = el('div', { className: 'pjp-row-main pjp-place-main' }, el('span', { className: 'pjp-chip pjp-place-kind', textContent: tr(`projectws.places.kind.${p.kind}`, PLACE_KIND[p.kind] || 'Link') }), name, where);
      const rename = () => {
        page.editing.add('places');
        const input = el('input', { type: 'text', className: 'pjp-input', value: p.label, maxLength: 80 });
        input.setAttribute('aria-label', tr('projectws.places.name', 'Name'));
        let settled = false;
        const done = async (keep) => { if (settled) return; settled = true; page.editing.delete('places'); if (keep && input.value.trim() !== p.label) await change({ rename: { id: p.id, label: input.value } }); else draw(); };
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !isImeEnter(e)) { e.preventDefault(); done(true); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); } });
        input.addEventListener('blur', () => done(true));
        name.replaceWith(input);
        input.focus();
        input.select();
      };
      name.onclick = rename;
      name.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !isImeEnter(e)) { e.preventDefault(); rename(); } });
      li.append(main,
        button(tr('projectws.sources.open', 'Open'), () => change({ open: p.id }), 'pjp-row-btn pjp-place-open'),
        button(p.pinned ? tr('projectws.memory.unpin', 'Unpin') : tr('projectws.memory.pin', 'Pin'), () => change({ pin: { id: p.id, on: !p.pinned } }), 'pjp-row-btn pjp-place-pin'),
        button(tr('projectws.places.remove', 'Remove'), () => change({ remove: p.id }), 'pjp-row-btn pjp-place-remove'));
      return li;
    };
    function draw() {
      const list = data.places || [];
      const docs = list.filter((p) => p.kind !== 'folder' && p.kind !== 'site');
      const spots = list.filter((p) => p.kind === 'folder' || p.kind === 'site');
      const parts = [];
      if (!data.memoryOn) parts.push(note(tr('projectws.places.off', 'Memory is off. With it on (Settings → AI → Instructions and memory), the documents this project’s chats use are listed here.')));
      else if (!list.length) parts.push(note(tr('projectws.places.empty', 'Nothing yet. The documents, pages and Drive files this project’s chats open or edit show up here, most used first.')));
      if (docs.length) {
        const ul = el('ul', { className: 'pjp-list pjp-places-docs' });
        ul.setAttribute('aria-label', tr('projectws.places', 'Key documents'));
        ul.append(...(all ? docs : docs.slice(0, SHOWN_PLACES)).map(row));
        parts.push(ul);
        if (docs.length > SHOWN_PLACES) parts.push(quiet(all ? tr('projectws.showLess', 'Show less') : tr('projectws.showAll', 'Show all {n}', { n: docs.length }), () => { all = !all; draw(); }, 'pjp-places-more'));
      }
      if (spots.length) {
        parts.push(el('h3', { className: 'pjp-h3', textContent: tr('projectws.places.where', 'Where things are') }));
        const ul = el('ul', { className: 'pjp-list pjp-places-spots' });
        ul.setAttribute('aria-label', tr('projectws.places.where', 'Where things are'));
        ul.append(...spots.slice(0, SHOWN_PLACES).map(row));
        parts.push(ul);
      }
      parts.push(say);
      root.body.replaceChildren(...parts);
    }
    draw();
    return root;
  }

  // ---- chats
  const when = (ms) => {
    if (!ms) return '';
    const d = new Date(ms);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    const y = new Date(now); y.setDate(now.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return tr('chats.yesterday', 'Yesterday');
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
  };
  const mine = () => host().chats().filter((c) => c.project === page.id && !c.archived);
  const myChats = () => mine().sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.updated || 0) - (a.updated || 0));
  const BADGE = { running: ['Running', 'projectws.badge.running'], queued: ['Waiting for a turn', 'projectws.badge.queued'], approval: ['Needs your OK', 'projectws.badge.approval'], unread: ['New reply', 'projectws.badge.unread'] };
  const badgeOf = (c) => (BADGE[c.badge] ? el('span', { className: `pjp-badge-live ${c.badge}`, textContent: tr(BADGE[c.badge][1], BADGE[c.badge][0]) }) : null);
  function chatRow(c) {
    const li = el('li', { className: `pjp-chat${c.pinned ? ' pinned' : ''}` });
    li.dataset.chat = c.id;
    const live = badgeOf(c);
    const open = el('button', { type: 'button', className: 'pjp-chat-open' },
      el('span', { className: 'pjp-chat-title', textContent: c.title || tr('chats.untitled', 'Chat') }),
      el('span', { className: 'pjp-chat-when' }, ...(live ? [live] : []), document.createTextNode([c.pinned ? tr('chats.pinned', 'Pinned') : '', when(c.updated)].filter(Boolean).join(' · '))));
    open.onclick = () => host().openChat(c.id);
    const acts = el('div', { className: 'pjp-chat-acts' });
    const label = c.title || tr('chats.untitled', 'Chat');
    const act = (name, text, run) => { const b = window.chatIconButton(name, `${text}: ${label}`); b.title = text; b.onclick = run; return b; };
    acts.append(
      act(c.pinned ? 'unpin' : 'pin', c.pinned ? tr('chats.unpin', 'Unpin') : tr('chats.pin', 'Pin to top'), async (e) => {
        e.currentTarget.disabled = true;
        const ok = await page.api.pin(c.id, !c.pinned).catch(() => false);
        if (ok === false) e.currentTarget.disabled = false; else host().refresh();
      }),
      act('project', tr('chatpage.project.move', 'Move to project'), (e) => {
        window.chatProjects.picker({ api: page.api, chat: c, projects: host().projects(), anchor: e.currentTarget, onPick: (pid) => host().moveChats([c.id], pid), onDone() {}, onNew: (chat) => host().moveToNewProject(chat) });
      }),
      act('delete', tr('chats.delete', 'Delete'), async (e) => {
        const b = e.currentTarget;
        b.disabled = true;
        const out = await page.api.remove(c.id).catch(() => null);
        if (!out) { b.disabled = false; host().toast(tr('chats.deleteFailed', 'Could not delete')); return; }
        if (out.cleared) host().cleared?.();
        if (out.undo) host().undoToast(tr('chats.deleted', 'Chat deleted'), out.undoMs || 8000, async () => { const ok = await page.api.undoRemove(c.id); host().refresh(); return ok; });
        host().refresh();
      }));
    li.append(open, acts);
    return li;
  }

  // "Continue where you left off": the chats that are working first, then the latest, as cards with what was said last.
  function recentSection() {
    const root = el('section', { className: 'pjp-recent' });
    root.setAttribute('aria-labelledby', 'pjp-recent-h');
    const allChats = quiet('', () => page.setView?.('overview'), 'pjp-all-chats'); // [job page chat] on the Applications view: the whole list is on Overview
    const head = el('div', { className: 'pjp-sec-head' }, el('h2', { className: 'pjp-h pjp-h-big', id: 'pjp-recent-h', textContent: tr('projectws.recent', 'Continue where you left off') }), el('span', { className: 'pjp-grow' }), allChats);
    const grid = el('div', { className: 'pjp-cards' });
    root.append(head, grid);
    let timer = null;
    const pick = () => {
      const all = mine();
      const working = all.filter((c) => c.badge === 'running' || c.badge === 'queued' || c.badge === 'approval').sort((a, b) => (b.updated || 0) - (a.updated || 0));
      const rest = all.filter((c) => !working.includes(c)).sort((a, b) => (b.updated || 0) - (a.updated || 0));
      return [...working, ...rest].slice(0, 4);
    };
    // what each card says is read in main once (with the page) and again when a card's chat changed
    async function snippets(cards) {
      const stale = cards.filter((c) => page.snipAt[c.id] !== c.updated);
      if (!stale.length || page.snipBusy) return;
      const me = page;
      me.snipBusy = true;
      const seen = Object.fromEntries(stale.map((c) => [c.id, c.updated]));
      const data = await me.api.project(me.id).catch(() => null);
      me.snipBusy = false;
      if (me !== page || !data) return;
      for (const [id, text] of Object.entries(data.snippets || {})) me.snips[id] = text;
      for (const id of Object.keys(seen)) me.snipAt[id] = seen[id];
      draw(false);
    }
    function draw(ask = true) {
      const cards = pick();
      root.hidden = !cards.length;
      allChats.textContent = tr('projectws.allChats', 'All {n} chats', { n: mine().length });
      grid.replaceChildren(...cards.map((c) => {
        const b = el('button', { type: 'button', className: `pjp-chat-card${c.badge === 'running' ? ' live' : ''}` });
        b.dataset.chat = c.id;
        const live = badgeOf(c);
        b.append(
          el('span', { className: 'pjp-cc-title', textContent: c.title || tr('chats.untitled', 'Chat') }),
          el('span', { className: 'pjp-cc-snip', textContent: page.snips[c.id] || '' }),
          el('span', { className: 'pjp-cc-foot' }, ...(live ? [live] : []), el('span', { className: 'pjp-cc-when', textContent: when(c.updated) })));
        b.onclick = () => host().openChat(c.id);
        return b;
      }));
      if (ask) { clearTimeout(timer); timer = setTimeout(() => { if (page) snippets(cards); }, 500); }
    }
    root.draw = draw;
    return root;
  }

  // The chats section: a heading with the count and the search box, the rows (or an empty state), and the search's results in their place.
  function chatsSection() {
    const root = el('section', { className: 'pjp-chats-sec' });
    root.setAttribute('aria-labelledby', 'pjp-chats-h');
    const count = el('span', { className: 'pjp-chats-count' });
    const head = el('div', { className: 'pjp-chats-head' }, el('h2', { className: 'pjp-h pjp-h-big', id: 'pjp-chats-h', textContent: tr('projectws.chats', 'Chats') }), count);
    const search = searchBox();
    head.append(search.input);
    const list = el('ul', { className: 'pjp-chat-list' });
    list.setAttribute('aria-label', tr('projectws.chats', 'Chats'));
    const more = el('div', { className: 'pjp-more', hidden: true });
    const emptyState = el('div', { className: 'pjp-empty-state' },
      el('p', { className: 'pjp-empty-title', textContent: tr('projectws.chats.empty.title', 'No chats yet') }),
      el('p', { className: 'pjp-note', textContent: tr('projectws.chats.empty.text', 'Write above to start the first one. You can also drag a chat from the list onto this project, or use a chat’s ⋯ menu.') }));
    let all = false;
    const draw = () => {
      const rows = myChats();
      const shown = all ? rows : rows.slice(0, SHOWN_CHATS);
      list.replaceChildren(...shown.map(chatRow));
      emptyState.hidden = rows.length > 0;
      list.hidden = !rows.length || Boolean(search.input.value.trim());
      more.hidden = rows.length <= SHOWN_CHATS || list.hidden;
      more.replaceChildren(...(rows.length > SHOWN_CHATS ? [button(all ? tr('projectws.showLess', 'Show less') : tr('projectws.chats.showAll', 'Show all {n} chats', { n: rows.length }), () => { all = !all; draw(); })] : []));
      count.textContent = rows.length ? String(rows.length) : '';
      page.recent?.draw();
      if (page.sub) page.sub();
    };
    page.list = list;
    page.redraw = draw;
    draw();
    root.append(head, search.out, list, more, emptyState);
    return root;
  }

  // ---- search: the project's chats and files
  function searchBox() {
    const input = el('input', { type: 'search', className: 'pjp-input pjp-search-input', placeholder: tr('projectws.search', 'Search this project’s chats and sources') });
    input.setAttribute('aria-label', tr('projectws.search', 'Search this project’s chats and sources'));
    const out = el('div', { className: 'pjp-results', hidden: true });
    out.setAttribute('aria-live', 'polite');
    let timer = null;
    let seq = 0;
    const run = async () => {
      const q = input.value.trim();
      const me = ++seq;
      page.list.hidden = Boolean(q) || !myChats().length;
      page.root.querySelector('.pjp-more').hidden = Boolean(q) || page.root.querySelector('.pjp-more').childElementCount === 0;
      page.root.querySelector('.pjp-empty-state').hidden = Boolean(q) || myChats().length > 0;
      out.hidden = !q;
      if (!q) return;
      const lower = q.toLowerCase();
      const inProject = (id) => host().chats().some((c) => c.id === id && c.project === page.id);
      const [chatHits, fileHits] = await Promise.all([page.api.search(q).catch(() => []), page.api.projectSearch(page.id, q).catch(() => [])]);
      if (me !== seq) return;
      const byTitle = host().chats().filter((c) => c.project === page.id && (c.title || '').toLowerCase().includes(lower)).map((c) => ({ id: c.id, snippet: '' }));
      const chats = [...byTitle, ...(Array.isArray(chatHits) ? chatHits : []).filter((h) => inProject(h.id) && !byTitle.some((b) => b.id === h.id))];
      const rows = [];
      if (chats.length) {
        rows.push(el('h3', { className: 'pjp-h3', textContent: tr('projectws.chats', 'Chats') }));
        for (const h of chats.slice(0, 20)) {
          const c = host().chats().find((x) => x.id === h.id);
          const b = el('button', { type: 'button', className: 'pjp-hit' }, el('span', { className: 'pjp-row-name', textContent: c?.title || tr('chats.untitled', 'Chat') }), el('span', { className: 'pjp-row-sum', textContent: h.snippet || '' }));
          b.dataset.chat = h.id;
          b.onclick = () => host().openChat(h.id);
          rows.push(b);
        }
      }
      const pageHits = (page.data.project.links || []).filter((l) => (l.title || '').toLowerCase().includes(lower) || l.url.toLowerCase().includes(lower)).slice(0, 10);
      if (fileHits.length || pageHits.length) {
        rows.push(el('h3', { className: 'pjp-h3', textContent: tr('projectws.sources', 'Sources') }));
        for (const h of fileHits) rows.push(el('div', { className: 'pjp-hit file' }, el('span', { className: 'pjp-row-name', textContent: h.file }), el('span', { className: 'pjp-row-sum', textContent: h.snippet })));
        for (const l of pageHits) {
          const b = el('button', { type: 'button', className: 'pjp-hit page' }, el('span', { className: 'pjp-row-name', textContent: l.title || hostShown(l.url) }), el('span', { className: 'pjp-row-sum', textContent: `${hostShown(l.url)}${pathShown(l.url)}${l.site ? ` · ${tr('projectws.sources.site', 'Website')}` : ''}` }));
          b.dataset.url = l.url;
          b.onclick = () => window.assistant?.openLink?.(l.url);
          rows.push(b);
        }
      }
      if (!rows.length) rows.push(el('p', { className: 'pjp-note', textContent: tr('projectws.search.none', 'Nothing in this project matches.') }));
      out.replaceChildren(...rows);
    };
    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 220); });
    return { input, out };
  }

  // ---- the box that starts a chat in this project: the real composer's parts (message, attach, model), Enter sends
  function composer(data) {
    const form = el('form', { className: 'pjp-composer' });
    // [project assistant] The box talks to the project's assistant: its one ongoing main chat (a job project's is the Job assistant, which hands
    // applications out to runs). With the assistant off in Defaults (main.js projectPage: assistant false) it starts a new chat each time.
    const assistant = data.project.assistant === true && Boolean(host().jobAssistant);
    const job = assistant && isJob(data.project);
    const say = assistant ? (job ? {
      title: tr('jobs.assistant.title', 'Job assistant'),
      hint: tr('jobs.assistant.hint', 'One chat: it applies in the background and tells you what needs you.'),
      placeholder: tr('jobs.assistant.placeholder', 'Tell your Job assistant what to apply to, or ask how it’s going…'),
      label: tr('jobs.assistant.label', 'Message for your Job assistant'),
      go: tr('jobs.assistant.send', 'Send to your Job assistant'),
    } : {
      title: tr('projectws.assistant.title', 'Assistant'),
      hint: tr('projectws.assistant.hint', 'One ongoing chat that knows this project. New chat starts a separate one.'),
      placeholder: tr('projectws.assistant.placeholder', 'Ask anything about {name}, or pick up where you left off…', { name: data.project.name }),
      label: tr('projectws.assistant.label', 'Message for this project’s assistant'),
      go: tr('projectws.assistant.send', 'Send to the assistant'),
    }) : {
      title: tr('projectws.compose.title', 'New chat'),
      hint: tr('projectws.compose.hint', 'Uses this project’s instructions, files and defaults.'),
      placeholder: tr('projectws.compose.placeholder', 'Start a chat in {name}…', { name: data.project.name }),
      label: tr('projectws.compose.label', 'Message for a new chat in this project'),
      go: tr('projectws.compose.go', 'Start chat'),
    };
    form.classList.toggle('assistant', assistant);
    const mainId = assistant ? data.project.mainChat || '' : '';
    const openMain = el('button', { type: 'button', className: 'pjp-compose-open', hidden: !mainId || !host().chats().some((c) => c.id === mainId), textContent: tr('projectws.assistant.open', 'Open the chat') });
    openMain.onclick = () => host().openChat(mainId);
    const badge = el('span', { className: 'pjp-compose-mark' });
    badge.append(icon(assistant ? 'spark' : 'plus'));
    form.append(el('div', { className: 'pjp-compose-head' }, badge, el('div', { className: 'pjp-compose-who' }, el('span', { className: 'pjp-compose-title', textContent: say.title }), el('span', { className: 'pjp-compose-hint', textContent: say.hint })), openMain));
    const text = el('textarea', { className: 'pjp-compose-text', rows: 2, placeholder: say.placeholder });
    text.setAttribute('aria-label', say.label);
    const picked = el('div', { className: 'pjp-attached', hidden: true });
    let files = [];
    const drawFiles = () => {
      picked.hidden = !files.length;
      picked.replaceChildren(...files.map((f, i) => {
        const x = el('button', { type: 'button', className: 'pjp-chip-x' });
        x.setAttribute('aria-label', tr('projectws.compose.detach', 'Remove {name}', { name: f.name }));
        x.append(icon('x'));
        x.onclick = () => { files.splice(i, 1); drawFiles(); text.focus(); };
        return el('span', { className: 'pjp-chip' }, el('span', { className: 'pjp-chip-name', textContent: f.name, title: f.name }), x);
      }));
    };
    const input = el('input', { type: 'file', multiple: true, hidden: true, tabIndex: -1 });
    input.setAttribute('aria-hidden', 'true');
    input.onchange = () => { files = [...files, ...input.files].slice(0, 10); input.value = ''; drawFiles(); };
    const attach = el('button', { type: 'button', className: 'icon-btn pjp-attach', title: tr('projectws.compose.attach', 'Attach files') });
    attach.setAttribute('aria-label', tr('projectws.compose.attach', 'Attach files'));
    attach.append(icon('clip'));
    attach.onclick = () => input.click();
    // The model a new chat starts on: the project's default, else the one in use. A pick here is for this chat only.
    const model = el('select', { className: 'pjp-model' });
    model.setAttribute('aria-label', tr('projectws.compose.model', 'Model for this chat'));
    let touched = false;
    const fill = () => {
      const models = (host().models?.() || []).filter((m) => m.value && !m.value.includes('__'));
      const want = page.data.project.defaults?.model || host().currentModel?.() || models[0]?.value || '';
      model.replaceChildren(...models.map((m) => el('option', { value: m.value, textContent: m.label })));
      if (want && !models.some((m) => m.value === want)) model.append(el('option', { value: want, textContent: want }));
      if (!touched) model.value = want;
    };
    fill();
    model.hidden = !model.options.length;
    model.onchange = () => { touched = true; };
    page.syncModel = () => { if (!touched) fill(); };
    const goLabel = say.go;
    const go = el('button', { type: 'submit', className: 'btn primary pjp-go', title: goLabel });
    go.setAttribute('aria-label', goLabel);
    go.append(icon('send'));
    form.append(text, picked, el('div', { className: 'pjp-compose-bar' }, el('div', { className: 'pjp-compose-left' }, attach, model), go), input);
    const grows = () => grow(text, 52, 240);
    text.addEventListener('input', grows);
    form.onsubmit = (e) => {
      e.preventDefault();
      if (!text.value.trim() && !files.length) { text.focus(); return; }
      go.disabled = true;
      (assistant ? host().jobAssistant : host().newChat)(page.data.project, text.value, { model: touched ? model.value : '', files });
    };
    text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !isImeEnter(e)) { e.preventDefault(); form.requestSubmit(); } });
    // files dropped on the box are attached to the chat it starts
    form.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); e.stopPropagation(); form.classList.add('dropping'); } });
    form.addEventListener('dragleave', (e) => { if (!form.contains(e.relatedTarget)) form.classList.remove('dropping'); });
    form.addEventListener('drop', (e) => { if (!e.dataTransfer?.files?.length) return; e.preventDefault(); e.stopPropagation(); form.classList.remove('dropping'); files = [...files, ...e.dataTransfer.files].slice(0, 10); drawFiles(); });
    page.composerText = text;
    return form;
  }
  // [project presets] the template's first questions, under the box: a click puts one in the box (it is sent with Enter, so it can be changed first)
  function startersRow() {
    const row = el('div', { className: 'pjp-starters', hidden: true });
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', tr('projectws.starters', 'Ideas to start with'));
    const id = tplOf(page.data.project);
    if (!id) return row;
    const me = page;
    templateList(page.api).then((list) => {
      const t = list.find((x) => x.id === id);
      if (me !== page || !Array.isArray(t?.starters) || !t.starters.length) return;
      row.replaceChildren(...t.starters.map((q, i) => {
        const b = el('button', { type: 'button', className: 'pjp-starter', textContent: tr(`projecttpl.starter.${id}.${i}`, q) });
        b.onclick = () => { const box = page.composerText; if (!box) return; box.value = b.textContent; box.dispatchEvent(new Event('input')); box.focus(); box.setSelectionRange(box.value.length, box.value.length); };
        return b;
      }));
      row.hidden = false;
    });
    return row;
  }

  // ---- the page: the header, then the box, the latest chats and all of them on the left, the overview on the right (under them on a narrow window)
  async function open({ api, id, host: h, focus = '', view = '' }) {
    close(false);
    const data = await api.project(id).catch(() => null);
    if (!data) return false;
    const root = el('section', { className: 'pjp', id: 'cp-project-page' });
    page = { api, id, host: h, root, data, list: null, redraw: null, sub: null, composerText: null, recent: null, side: null, editing: new Set(), snips: { ...(data.snippets || {}) }, snipAt: {}, snipBusy: false, cards: {} };
    for (const c of h.chats()) if (c.project === id) page.snipAt[c.id] = c.updated;
    page.listed = h.projects().some((p) => p.id === id); // (refresh closes the page once the project has left the list)
    root.setAttribute('aria-label', data.project.name);
    const back = el('button', { type: 'button', className: 'pjp-back' });
    back.append(el('span', { className: 'pjp-back-arrow', textContent: '←' }), tr('projectws.back', 'Chats'));
    back.onclick = () => close();
    const title = el('input', { type: 'text', className: 'pjp-title', value: data.project.name, maxLength: 60 });
    title.setAttribute('aria-label', tr('chatpage.project.name', 'Project name'));
    const rename = async () => {
      const name = title.value.trim();
      if (!name) { title.value = data.project.name; return; }
      if (name === data.project.name) return;
      const out = await api.saveProject({ id, name }).catch(() => null);
      if (out && !out.error) { data.project = out; root.setAttribute('aria-label', out.name); page.composerText?.setAttribute('placeholder', tr('projectws.compose.placeholder', 'Start a chat in {name}…', { name: out.name })); h.refresh(); } else title.value = data.project.name;
    };
    title.addEventListener('blur', rename);
    title.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !isImeEnter(e)) { e.preventDefault(); title.blur(); } else if (e.key === 'Escape') { title.value = data.project.name; title.blur(); } });
    const desc = el('input', { type: 'text', className: 'pjp-desc', value: data.project.description || '', maxLength: 200, placeholder: tr('projectws.desc.placeholder', 'Add a goal or a short description…') });
    desc.setAttribute('aria-label', tr('projectws.desc.label', 'What this project is for'));
    const saveDesc = async () => {
      const text = desc.value.trim();
      if (text === (data.project.description || '')) return;
      const out = await api.saveProject({ id, name: data.project.name, description: text }).catch(() => null);
      if (out && !out.error) { data.project = out; desc.value = out.description || ''; h.refresh(); } else desc.value = data.project.description || '';
    };
    desc.addEventListener('blur', saveDesc);
    desc.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !isImeEnter(e)) { e.preventDefault(); desc.blur(); } else if (e.key === 'Escape') { desc.value = data.project.description || ''; desc.blur(); } });
    const sub = el('p', { className: 'pjp-sub' });
    page.sub = () => {
      const n = mine().length;
      const f = (page.data.files || []).length;
      const l = (page.data.project.links || []).filter((x) => !x.site).length;
      const w = (page.data.project.links || []).filter((x) => x.site).length;
      const part = (count, one, many) => (count ? tr(count === 1 ? one[0] : many[0], count === 1 ? one[1] : many[1], { n: count }) : '');
      sub.textContent = [part(n, ['projectws.count.chat', '{n} chat'], ['projectws.count.chats', '{n} chats']) || tr('projectws.count.none', 'No chats yet'), part(f, ['projectws.count.file', '{n} file'], ['projectws.count.files', '{n} files']), part(l, ['projectws.count.page', '{n} page'], ['projectws.count.pages', '{n} pages']), part(w, ['projectws.count.site', '{n} website'], ['projectws.count.sites', '{n} websites'])].filter(Boolean).join(' · ');
    };
    // quick actions
    const fresh = el('button', { type: 'button', className: 'btn small primary pjp-new-chat' });
    fresh.append(icon('plus'), document.createTextNode(tr('projectws.newChat', 'New chat')));
    fresh.onclick = () => { fresh.disabled = true; h.newChat(page.data.project, ''); };
    const addFiles = el('button', { type: 'button', className: 'btn small pjp-add-files' });
    addFiles.append(icon('clip'), document.createTextNode(tr('projectws.addFiles.short', 'Add files')));
    addFiles.onclick = () => { page.side.querySelector('.pjp-sources').pick(); };
    const folder = el('button', { type: 'button', className: 'btn small pjp-open-folder', hidden: !data.project.folder });
    folder.append(icon('open'), document.createTextNode(tr('chatpage.project.folder.open', 'Open folder')));
    folder.onclick = () => { if (page.data.project.folderMissing) h.editFolder(page.data.project); else api.projectFolder(id, 'open').catch(() => null); };
    const more = el('button', { type: 'button', className: 'btn small icon pjp-more-btn', title: tr('chats.more', 'More actions') });
    more.setAttribute('aria-label', tr('chats.more', 'More actions'));
    more.setAttribute('aria-haspopup', 'menu');
    more.append(icon('more'));
    const confirm = el('div', { className: 'pjp-confirm', hidden: true });
    confirm.setAttribute('role', 'alert');
    const askDelete = () => {
      confirm.hidden = false;
      const del = button(tr('chatpage.project.delete', 'Delete project'), async () => {
        del.disabled = true;
        const ok = await api.removeProject(id).catch(() => false);
        if (!ok) { del.disabled = false; return; }
        const name = data.project.name;
        close();
        h.undoToast(tr('projectws.deleted', 'Deleted “{name}”', { name }), 10000, async () => {
          const back2 = await api.restoreProject(id).catch(() => null);
          h.refresh();
          return Boolean(back2);
        });
        h.refresh();
      }, 'danger');
      const keep = button(tr('chatpage.project.cancel', 'Cancel'), () => { confirm.hidden = true; more.focus(); });
      confirm.replaceChildren(el('span', { textContent: tr('projectws.deleteAsk', 'Delete this project? Its chats stay, out of any project.') }), el('span', { className: 'pjp-grow' }), keep, del);
      del.focus();
    };
    async function exportProject() { const out = await api.projectFolder(id, 'export').catch(() => null); if (out?.ok) h.toast(tr('projectws.export.done', 'Exported {n} files to {path}', { n: out.count, path: out.path })); else if (out && out.reason !== 'canceled') h.toast(tr('projectws.export.failed', 'Could not export the project.')); }
    more.onclick = () => {
      window.chatProjects.menu({
        anchor: more, label: data.project.name,
        items: [
          { label: tr('projectws.addFiles', 'Add files…'), icon: svg('clip'), run: () => addFiles.click() },
          { label: tr('projectws.folder', 'Folder and more…'), icon: '<svg viewBox="0 0 16 16"><path d="M2.5 4.5a1 1 0 0 1 1-1h3l1.2 1.5h4.8a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z"/></svg>', run: () => h.editFolder(page.data.project) },
          { label: tr('projectws.export', 'Export project…'), icon: svg('open'), run: exportProject },
          ...(isJob(page.data.project) || page.data.jobs !== false ? [{ label: isJob(page.data.project) ? tr('projecttpl.type.toStandard', 'Make it a standard project') : tr('projecttpl.type.toJob', 'Make it a Job applications project'), icon: `<svg viewBox="0 0 16 16">${ICON.briefcase}</svg>`, run: () => setType(isJob(page.data.project) ? '' : JOB) }] : []), // ([job add-on] off: not offered)
          { label: tr('chatpage.project.delete', 'Delete project'), icon: '<svg viewBox="0 0 16 16"><path d="M3.5 5h9M6.5 5V3.5h3V5M5 5l.5 8h5L11 5"/></svg>', run: askDelete },
        ],
        onClose: () => { if (!document.activeElement || document.activeElement === document.body) more.focus(); },
      });
    };
    const job = isJob(data.project);
    const tpl = tplOf(data.project); // [project presets]
    const mark = el('div', { className: 'pjp-mark' });
    mark.append(icon(tpl ? TPL[tpl][0] : 'folder'));
    root.classList.toggle('pjp-job', job);
    root.classList.toggle('pjp-tpl', Boolean(tpl));
    if (tpl) root.dataset.template = tpl;
    const badge = tpl ? el('span', { className: 'pjp-type-badge', textContent: tr(`projecttpl.${tpl}`, TPL[tpl][1]) }) : null;
    // [job page controls] the chat header's own controls, on every project page (its header is hidden while a project shows): Show chat list
    // when the list is folded, and Full screen. They press the chat header's buttons, so the shortcuts, the saved choice and the state are one.
    const ctl = (name, label, target, className) => {
      const b = el('button', { type: 'button', className: `icon-btn pjp-ctl ${className}`, title: label });
      b.setAttribute('aria-label', label);
      b.append(icon(name));
      b.onclick = () => document.getElementById(target)?.click();
      return b;
    };
    const railBtn = ctl('rail', tr('chatpage.rail.show', 'Show sidebar'), 'cp-rail-open', 'pjp-rail-open');
    railBtn.title = document.getElementById('cp-rail-open')?.title || railBtn.title; // (with its key: Ctrl+B or ⌘B)
    const fullBtn = ctl('expand', tr('chatpage.full.title', 'Full screen (F11)'), 'cp-fullscreen', 'cp-full-btn pjp-full');
    fullBtn.setAttribute('aria-pressed', String(Boolean(document.fullscreenElement)));
    if (document.fullscreenElement) { fullBtn.title = tr('chatpage.full.exit.title', 'Exit full screen (F11 or Esc)'); fullBtn.setAttribute('aria-label', tr('chatpage.full.exit', 'Exit full screen')); }
    const topbar = el('div', { className: 'pjp-topbar' }, railBtn, back, el('span', { className: 'pjp-grow' }), fullBtn);
    const head = el('header', { className: 'pjp-head' }, topbar,
      el('div', { className: 'pjp-head-row' },
        mark,
        el('div', { className: 'pjp-head-text' }, ...[badge, title, desc, sub].filter(Boolean)),
        el('div', { className: 'pjp-actions' }, folder, fresh, more)),
      confirm);
    // [temp projects] [project list] what the project is (temporary, archived), above the views
    const notice = el('div', { className: 'pjp-notice', hidden: true });
    notice.setAttribute('role', 'status');
    const keepIt = async () => { const ok = await h.keep?.(page.data.project); if (ok) await reload(true); };
    const unarchive = async () => { await h.flag?.(page.data.project, 'archived', false); await reload(true); };
    const drawNotice = () => {
      const p = page.data.project;
      if (p.temporary) notice.replaceChildren(el('span', { className: 'pjp-notice-text', textContent: `${tr('projectws.temp.title', 'Temporary project.')} ${p.expires ? window.chatProjects.expiresText(p.expires) : ''}. ${tr('projectws.temp.note', 'Its chats stay in your chat list.')}` }), button(tr('projectws.temp.keep', 'Keep as project'), keepIt, 'primary pjp-keep'));
      else if (p.archived) notice.replaceChildren(el('span', { className: 'pjp-notice-text', textContent: tr('projectws.archived.note', 'This project is archived: it is out of your project lists. Its chats still work.') }), button(tr('projectws.list.unarchive', 'Move out of archive'), unarchive, 'pjp-unarchive'));
      notice.hidden = !p.temporary && !p.archived;
      notice.classList.toggle('temp', Boolean(p.temporary));
    };
    // Overview / Memory / Settings
    const VIEWS = [...(job ? [['jobs', tr('projecttpl.view.jobs', 'Applications')]] : []), ['overview', tr('projectws.view.overview', 'Overview')], ...(job || data.project.profileId ? [['about', tr('about.title', 'About you')]] : []), ['tools', tr('projecttools.title', 'Tools')], ['memory', tr('projectws.view.memory', 'Memory')], ['settings', tr('projectws.view.settings', 'Settings')]];
    const tabs = el('div', { className: 'pjp-tabs' });
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', tr('projectws.view.label', 'Project views'));
    const viewBox = el('div', { className: 'pjp-view', hidden: true });
    viewBox.setAttribute('role', 'tabpanel');
    const tabButtons = VIEWS.map(([v, label]) => {
      const b = el('button', { type: 'button', className: 'pjp-tab', textContent: label });
      b.dataset.view = v;
      b.setAttribute('role', 'tab');
      b.onclick = () => setView(v);
      b.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        const at = VIEWS.findIndex(([x]) => x === v);
        const next = VIEWS[(at + (e.key === 'ArrowRight' ? 1 : -1) + VIEWS.length) % VIEWS.length][0];
        setView(next);
        tabs.querySelector(`[data-view="${next}"]`)?.focus();
      });
      return b;
    });
    tabs.append(...tabButtons);
    // [project drive] Save to Google Drive: a switch (off until turned on for this project; not for a temporary one), when it was last saved,
    // and Save now. It says plainly when Google Drive isn't connected.
    const driveSays = (v) => {
      if (v?.error === 'temporary') return tr('projectws.drive.temp', 'Keep it as a project first: a temporary project isn’t saved to Drive.');
      if (v?.error === 'connect' || (v && !v.connected)) return tr('projectws.drive.connect', 'Connect Google Drive first: Settings → Apps and connections → Google Drive.');
      if (v?.error) return tr('projectws.drive.failed', 'Could not save to Google Drive: {why}', { why: v.error });
      if (v?.on && v.saved) return tr('projectws.drive.saved', 'Saved to Google Drive (Lumen/Projects) {when}.', { when: new Date(v.saved).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) });
      if (v?.on) return tr('projectws.drive.on', 'Saving to Google Drive (Lumen/Projects)…');
      return tr('projectws.drive.off', 'Save this project to Google Drive, in Lumen/Projects: its notes, key documents, instructions, settings and chats, as Markdown and JSON. Its files are not uploaded.');
    };
    function driveLine(p, line) {
      const say = el('span', { className: 'pjp-setting-text pjp-drive-say' });
      say.setAttribute('role', 'status');
      const toggle = button('', () => run({ on: !state.on }), 'pjp-drive-toggle');
      const now = button(tr('projectws.drive.now', 'Save now'), () => run({ save: true }), 'pjp-drive-now');
      let state = { on: Boolean(p.drive), saved: p.driveSaved || 0, error: p.driveError || '', connected: true };
      const show = (v) => { state = { ...state, ...v }; say.textContent = driveSays(v ? { ...state, ...v } : state); toggle.textContent = state.on ? tr('projectws.drive.stop', 'Stop saving to Drive') : tr('projectws.drive.start', 'Save to Drive'); toggle.setAttribute('aria-pressed', String(state.on)); now.hidden = !state.on; };
      async function run(change) {
        toggle.disabled = now.disabled = true;
        if (change.on || change.save) say.textContent = tr('projectws.drive.saving', 'Saving to Google Drive…');
        const v = await page.api.projectDrive(page.id, change).catch(() => null);
        toggle.disabled = now.disabled = false;
        show(v || { error: tr('projectws.drive.unknown', 'no answer') });
        h.refresh();
      }
      show(null);
      const row = line('', toggle, now);
      row.classList.add('pjp-drive');
      row.querySelector('.pjp-setting-text').replaceWith(say);
      return row;
    }
    // [project templates] Type: Standard or Job applications. Switching adds the template's instructions after the project's own, its folder and
    // its automation profile; nothing of the project is removed. Back to Standard: the dashboard is hidden, the tracker and profile are kept.
    async function setType(type) {
      const out = await api.saveProject({ id, name: page.data.project.name, type }).catch(() => null);
      if (!out || out.error) { h.toast(tr('chatpage.project.failed', 'Could not save the project.')); return; }
      h.toast(type ? (out.typeNote === 'long' ? tr('projecttpl.type.long', 'Now a Job applications project. Its instructions are long, so the job rules were not added to them: add what you need in Settings → Instructions.') : tr('projecttpl.type.on', 'Now a Job applications project: open Applications to see the dashboard.')) : tr('projecttpl.type.off', 'Now a standard project. The applications tracker is kept: switch back any time.'));
      await open({ api, id, host: h, view: type ? 'jobs' : 'settings' });
      h.refresh(); // (the sidebar's mark; after the page is drawn again, so its refresh finds the new type in place)
    }
    function typeLine(p, line) {
      const group = el('div', { className: 'pjp-type-switch' });
      group.setAttribute('role', 'radiogroup');
      group.setAttribute('aria-label', tr('projecttpl.type', 'Project type'));
      const choices = [['', tr('projecttpl.type.standard', 'Standard')], [JOB, tr('projecttpl.job-applications', 'Job applications')], ['coursework', tr('projecttpl.coursework', 'Coursework')], ['coding', tr('projecttpl.coding', 'Code project')], ['research', tr('projecttpl.research', 'Research')]]; // ([project tools] the tool templates: their instructions only; the apps stay as the Tools view has them)
      const jobsOff = page.data.jobs === false; // [job add-on] off: no Job applications choice
      for (const [value, label] of choices) {
        if (jobsOff && value === JOB) continue;
        const on = (p.template || '') === value;
        const b = el('button', { type: 'button', className: `pjp-type-opt${on ? ' on' : ''}${value === JOB ? ' job' : ''}`, textContent: label });
        b.setAttribute('role', 'radio');
        b.setAttribute('aria-checked', String(on));
        b.onclick = () => { if (!on) { for (const x of group.children) x.disabled = true; setType(value); } };
        group.append(b);
      }
      if (jobsOff) return line(tr('projecttpl.type.noteBasic', 'Type. A type adds its instructions for the AI and the apps its chats get. Your files, chats and memory stay as they are.'), group);
      return line(isJob(p) ? tr('projecttpl.type.jobNote', 'Type: Job applications. The dashboard, the tracker and the job rules for the AI. Standard hides them and keeps your applications.') : tr('projecttpl.type.note', 'Type. Job applications adds a dashboard, an applications tracker, a résumé folder and job rules for the AI. Your files, chats and memory stay as they are.'), group);
    }
    // the Settings view's own card: the project as a whole
    const projectCard = () => {
      const p = page.data.project;
      const root2 = card(tr('projectws.settings.project', 'Project'), { className: 'pjp-project-card' });
      const line = (text, ...buttons) => el('div', { className: 'pjp-setting' }, el('span', { className: 'pjp-setting-text', textContent: text }), ...buttons);
      const rows = [];
      rows.push(typeLine(p, line));
      if (p.temporary) rows.push(line(`${tr('projectws.temp.title', 'Temporary project.')} ${p.expires ? window.chatProjects.expiresText(p.expires) : ''}.`, button(tr('projectws.temp.keep', 'Keep as project'), keepIt, 'primary pjp-keep')));
      if (!p.archived) rows.push(line(p.pinned ? tr('projectws.settings.pinned', 'Pinned to the top of your projects.') : tr('projectws.settings.unpinned', 'Listed by your sort order.'), button(p.pinned ? tr('projectws.list.unpin', 'Unpin') : tr('projectws.list.pin', 'Pin to top'), async () => { await h.flag?.(page.data.project, 'pinned', !page.data.project.pinned); await reload(true); }, 'pjp-pin')));
      rows.push(line(p.archived ? tr('projectws.settings.archived', 'Archived: out of your project lists.') : tr('projectws.settings.archive', 'Archive it to take it out of your lists. Nothing is deleted.'), button(p.archived ? tr('projectws.list.unarchive', 'Move out of archive') : tr('projectws.list.archive', 'Archive'), async () => { await h.flag?.(page.data.project, 'archived', !page.data.project.archived); if (page) await reload(true); }, 'pjp-archive')));
      rows.push(driveLine(p, line));
      rows.push(line(tr('projectws.settings.export', 'A zip with the instructions, sources, chats and memory.'), button(tr('projectws.export', 'Export project…'), exportProject)));
      rows.push(line(tr('projectws.settings.delete', 'Its chats stay, out of any project. Undo is offered for a moment.'), button(tr('chatpage.project.delete', 'Delete project'), askDelete, 'danger pjp-delete')));
      root2.body.append(...rows);
      return root2;
    };
    function setView(v) {
      const was = page.view;
      page.view = v;
      root.dataset.view = v;
      for (const b of tabButtons) { const on = b.dataset.view === v; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; b.classList.toggle('on', on); }
      cols.hidden = v !== 'overview';
      if (page.start && page.start.parentNode !== cols) cols.prepend(page.start, page.recent); // [job page chat] back from the Applications view
      viewBox.hidden = v === 'overview';
      page.board?.dispose?.(); // [job dashboard look] (gives Ctrl+K back to the command bar)
      page.board = null;
      if (v === 'jobs') { // [project templates] the dashboard
        const holder = el('div', { className: 'pjp-jobs' });
        // [job page chat] the same box that starts a chat and the latest chats as on every project's Overview, compact, over the dashboard
        const dock = el('div', { className: 'pjp-job-chat' }, page.start, page.recent);
        viewBox.replaceChildren(dock, holder);
        loadJobBoard().then((ok) => {
          if (!holder.isConnected) return;
          if (!ok) { holder.replaceChildren(note(tr('projecttpl.apps.failed', 'Could not read the tracker.'))); return; }
          page.board = window.chatJobBoard.draw(holder, { api, id, tr, openLink: (url) => window.assistant?.openLink?.(url), toast: (t) => h.toast(t), newChat: (text) => h.newChat(page.data.project, text) }); // (newChat: Find jobs with a job skill of the user's own)
        });
      } else if (v === 'memory') { const m = memoryCard(page.data); m.querySelector('.pjp-memory-more:not([hidden])')?.click(); viewBox.replaceChildren(m, placesCard(page.data)); } // (the notes, then the project's key documents)
      else if (v === 'about') { // [about you]
        const holder = el('div', { className: 'pjp-about-view' });
        viewBox.replaceChildren(holder);
        loadAbout().then((ok) => {
          if (!holder.isConnected) return;
          if (!ok) { holder.replaceChildren(note(tr('about.failed', 'Could not read your profile.'))); return; }
          window.chatProjectAbout.view(holder, { api, id, tr, onSaved: (p) => { page.data.project = p; h.refresh(); } });
        });
      } else if (v === 'tools') { // [project tools] the model and plan first, then the apps, MCP servers and skills
        const holder = el('div', { className: 'pjp-tools-view' });
        viewBox.replaceChildren(el('div', { className: 'pjp-settings' }, defaultsCard(page.data)), holder);
        loadTools().then((ok) => {
          if (!holder.isConnected) return;
          if (!ok) { holder.replaceChildren(note(tr('projecttools.failed', 'Could not read your apps and tools.'))); return; }
          page.tools = window.chatProjectTools.view(holder, { api, id, tr, onSaved: (p) => { page.data.project = p; h.refresh(); } });
        });
      } else if (v === 'settings') viewBox.replaceChildren(el('div', { className: 'pjp-settings' }, ...[projectCard(), instructionsCard(page.data), permissionsCard(page.data), folderCard(page.data), aiChangesCard()].filter(Boolean))); // ([ai preferences] what the AI changed, with Undo)
      else { viewBox.replaceChildren(); if (was && was !== 'overview') reload(true); } // (the overview's cards show what changed in the other views)
    }
    page.setView = (v) => { setView(v); tabs.querySelector('.pjp-tab.on')?.focus(); }; // [project tools] the Overview's Tools card
    page.extras = () => { drawNotice(); if (page.view && !['overview', 'tools', 'about'].includes(page.view) && !page.editing.size) setView(page.view); }; // ([about you] that view keeps itself too: a box being typed in) // (the Tools view keeps itself: redrawn, a Connect in progress would be lost)
    page.recent = recentSection();
    page.start = el('div', { className: 'pjp-start' }, composer(data), startersRow()); // [project presets] the box and the template's first questions
    page.redrawStart = () => { const box = page.start.querySelector('.pjp-composer'); if (box) box.replaceWith(composer(page.data)); };
    const main = [page.start, page.recent, chatsSection()];
    const instructions = instructionsCard(data);
    const side = el('aside', { className: 'pjp-side' }, ...[applicationsCard(data), aboutCard(data)].filter(Boolean), instructions, sourcesCard(data), toolsCard(data), folderCard(data), defaultsCard(data), permissionsCard(data), memoryCard(data), placesCard(data));
    side.setAttribute('aria-label', tr('projectws.side', 'Project overview'));
    page.side = side;
    page.sub();
    page.recent.draw();
    const cols = el('div', { className: 'pjp-cols' }, ...main, side);
    root.append(el('div', { className: 'pjp-wrap' }, head, notice, tabs, cols, viewBox));
    drawNotice();
    setView(VIEWS.some(([x]) => x === view) ? view : job ? 'jobs' : 'overview');
    const mount = document.querySelector('.cp-main');
    document.getElementById('chat-root').hidden = true;
    mount.append(root);
    document.body.classList.add('cp-project-open');
    window.addEventListener('focus', onFocus);
    page.instructions = instructions;
    if (focus === 'instructions') { setView('overview'); instructions.scrollIntoView({ block: 'nearest' }); instructions.start(); } else if (page.view === 'overview' || page.view === 'jobs') page.composerText.focus({ preventScroll: true }); else tabs.querySelector('.pjp-tab.on')?.focus(); // ([project assistant] the box is where the page starts)
    return true;
  }
  function close(notify = true) {
    if (!page) return;
    const { root, host: h } = page;
    page.board?.dispose?.(); // [job dashboard look]
    page = null;
    window.removeEventListener('focus', onFocus);
    root.remove();
    const chat = document.getElementById('chat-root');
    if (chat) chat.hidden = false;
    document.body.classList.remove('cp-project-open');
    if (notify) h.closed?.();
  }
  // The chats changed (a run started, a reply came, a chat moved) or the project did, in this view or in the sidebar: the lists redraw, and the
  // header and the overview follow an edit made elsewhere (never while something here is being edited).
  // Everything the overview shows, read again (the project's folder was changed outside, a source was added elsewhere). Not while something is being edited here.
  async function reload(force = false) {
    if (!page || (!force && page.editing.size) || page.syncing) return;
    page.syncing = true;
    const me = page;
    const fresh = await me.api.project(me.id).catch(() => null);
    me.syncing = false;
    if (!fresh || me !== page || (!force && me.editing.size)) return;
    applyFresh(me, fresh);
  }
  async function refresh() {
    if (!page) return;
    page.redraw?.();
    if (page.board && Date.now() - (page.boardAt || 0) > 1500) { page.boardAt = Date.now(); page.board.refresh(); } // [project templates]
    const shown = page.host.projects().find((p) => p.id === page.id);
    if (!shown) { if (page.listed) close(); return; } // [temp projects] gone from the list since it was shown (deleted, or swept): the page goes too
    page.listed = true;
    const mineNow = page.data.project;
    if (shown.updated === mineNow.updated && (shown.template || '') === (mineNow.template || '') && shown.name === mineNow.name && shown.folderMissing === mineNow.folderMissing && Boolean(shown.pinned) === Boolean(mineNow.pinned) && Boolean(shown.archived) === Boolean(mineNow.archived) && shown.expires === mineNow.expires) return;
    if (page.editing.size || page.syncing) return;
    page.syncing = true;
    const fresh = await page.api.project(page.id).catch(() => null);
    const me = page;
    if (!me || me !== page || !fresh) { if (me) me.syncing = false; return; }
    me.syncing = false;
    if (me.editing.size) return;
    applyFresh(me, fresh);
  }
  function applyFresh(me, fresh) {
    if ((fresh.project?.template || '') !== (me.data.project?.template || '')) { open({ api: me.api, id: me.id, host: me.host, view: me.view }); return; } // [project templates] its type changed: other views, other look
    me.data.project = fresh.project;
    me.data.files = fresh.files;
    me.data.totals = fresh.totals;
    me.data.memory = fresh.memory;
    me.data.stale = fresh.stale;
    me.data.places = fresh.places;
    me.root.setAttribute('aria-label', fresh.project.name);
    const title = me.root.querySelector('.pjp-title');
    const desc = me.root.querySelector('.pjp-desc');
    if (title && document.activeElement !== title) title.value = fresh.project.name;
    if (desc && document.activeElement !== desc) desc.value = fresh.project.description || '';
    me.composerText?.setAttribute('placeholder', tr('projectws.compose.placeholder', 'Start a chat in {name}…', { name: fresh.project.name }));
    const folderBtn = me.root.querySelector('.pjp-open-folder');
    if (folderBtn) folderBtn.hidden = !fresh.project.folder;
    const next = [applicationsCard(me.data), aboutCard(me.data), instructionsCard(me.data), sourcesCard(me.data), toolsCard(me.data), folderCard(me.data), defaultsCard(me.data), permissionsCard(me.data), memoryCard(me.data), placesCard(me.data)]; // (the same cards as the first draw, permissions included)
    me.side.replaceChildren(...next.filter(Boolean));
    me.syncModel?.();
    me.sub?.();
    me.extras?.(); // [temp projects] the notice, and the Memory or Settings view when one is open
  }
  // Coming back to Lumen after editing the project's files in another program: the page looks again (main reads the folder first).
  const onFocus = () => { if (page?.data.project.portable) reload(); };

  window.chatProjectPage = { open, close, isOpen: () => Boolean(page), refresh, id: () => page?.id || null };
})();
