// Skills in the composer (features/skills.js is the backend): every saved skill becomes a "/" command
// (renderer/slash.js), a run goes through the normal chat path, and a skill's message shows as a small
// "Skill: Summarize" tag with the full prompt one click away, so nothing sent is hidden.
// Loaded after chat-core.js and slash.js, on the sidebar and on the full-page chat.
(() => {
  const api = window.skillsApi;
  const slash = window.slashCommands;
  if (!api || !slash) return; // a surface without the skills bridge (private windows have no chat at all)
  const messages = document.getElementById('messages');
  const tr = (key, fallback, vars) => {
    const text = window.t ? window.t(key, vars) : key;
    return text === key ? (vars ? fallback.replace(/\{(\w+)\}/g, (w, n) => (n in vars ? String(vars[n]) : w)) : fallback) : text;
  };

  // The @ tab picker (another feature) sets window.skillsHooks.pickedTabs = () => [tab ids].
  const hooks = (window.skillsHooks = window.skillsHooks || { pickedTabs: () => [] });
  const picked = () => { try { return (hooks.pickedTabs?.() || []).filter(Number.isInteger); } catch { return []; } };

  // What the popup knows about the page: the selection, the page, the clipboard, picked tabs.
  slash.setContextLoader(() => api.context({ tabs: picked(), clipboard: skills.some((s) => s.inputs.includes('clipboard')) }).catch(() => ({ selection: 0, page: null, clipboard: false, tabs: 0 })));

  // A skill can't run without the context its prompt names: the popup says which, in words.
  const NEED_TEXT = {
    selection: () => tr('skills.need.selection', 'Select some text on the page first.'),
    content: () => tr('skills.need.content', 'Open a page or select some text first.'),
    page: () => tr('skills.need.page', 'Open a web page first.'),
    clipboard: () => tr('skills.need.clipboard', 'Copy some text first.'),
    tabs: () => tr('skills.need.tabs', 'Pick some tabs first (type @).'),
  };
  function checkFor(skill) {
    return (state) => {
      if (!state) return null;
      for (const need of skill.needs || []) {
        if (need === 'selection' && !(state.selection > 0)) return NEED_TEXT.selection();
        if (need === 'content' && !(state.selection > 0) && !state.page) return NEED_TEXT.content();
        if (need === 'page' && !state.page) return NEED_TEXT.page();
        if (need === 'clipboard' && !state.clipboard) return NEED_TEXT.clipboard();
        if (need === 'tabs' && !(picked().length > 0)) return NEED_TEXT.tabs();
      }
      return null;
    };
  }

  async function runSkill(skill, { input, extra, ask }) {
    const res = await api.prepare({ id: skill.id, input, selection: typeof extra?.selection === 'string' ? extra.selection : undefined, tabs: picked() });
    if (!res?.ok) return { ok: false, message: res?.message || res?.error || tr('skills.failed', 'That skill could not run.') };
    ask(res.text);
    return { ok: true };
  }

  let registered = [];
  let skills = [];
  function register(list) {
    for (const off of registered) off();
    skills = list;
    registered = list.map((skill) => slash.register({
      name: skill.name,
      label: skill.title,
      description: skill.description || skill.title,
      takesInput: skill.takesInput,
      hint: skill.inputRequired ? tr('skills.hint.required', 'Type what to use it on, then press Enter') : skill.takesInput ? tr('skills.hint.input', 'Add details, then press Enter') : tr('skills.hint.optional', 'Anything to add? (optional) Press Enter'),
      check: checkFor(skill),
      run: (ctx) => runSkill(skill, ctx),
    }));
    registered.push(slash.register({
      name: 'create-skill',
      label: tr('skills.create', 'Create a skill from this chat'),
      description: tr('skills.create.description', 'Turn the last exchange into a skill you can review and save.'),
      takesInput: false,
      async run({ notify }) {
        notify(tr('skills.create.working', 'Asking the model for a skill…'));
        const r = await api.draftFromChat();
        if (!r?.ok) return { ok: false, message: r?.error || tr('skills.failed', 'That skill could not run.') };
        notify(tr('skills.create.opened', 'The editor is open in Settings. Review it and save.'));
        return { ok: true };
      },
    }));
  }
  let listed = ''; // what is registered now
  const refresh = () => api.menu().then((list) => { const now = JSON.stringify(list); if (now === listed) return; listed = now; register(list); slash.refresh?.(); }).catch(() => {});
  refresh();
  api.onChanged(refresh);
  // [auto-saved] A skill Lumen saved by itself is listed on its own site only, and the tab may have moved on: asked again as the menu opens.
  document.getElementById('prompt')?.addEventListener('input', (e) => { if (e.target.value === '/') refresh(); });

  // "Run skill" on selected text (the page's right-click menu): the sidebar opens and the skill runs on that selection.
  api.onRun?.(async ({ id, selection } = {}) => {
    const skill = skills.find((s) => s.id === id);
    if (!skill || typeof selection !== 'string') return;
    window.showSidebar?.(true);
    if (skill.takesInput) { slash.activate(skill.name, { selection }); return; }
    const r = await runSkill(skill, { input: '', extra: { selection }, ask: (text) => window.ask(text) });
    if (!r.ok) slash.notify(r.message);
  });

  // ---------- learning: a small card under a reply (main.js sends 'skill_offer'; Settings → Skills turns it on) ----------
  // Nothing is saved or changed from here: the button only asks for a draft, which opens in Settings to review.
  window.showSkillOffer = function showSkillOffer(append, offer) {
    if (!offer?.token || typeof append !== 'function') return;
    if (offer.kind === 'memory') { showNoteOffer(append, offer); return; }
    const update = offer.kind === 'update';
    if (!update && offer.kind !== 'save') return;
    const box = Object.assign(document.createElement('div'), { className: 'run-undo skill-offer', role: 'status' });
    const text = Object.assign(document.createElement('span'), { className: 'ai-tabs-text', textContent: update ? tr('skills.offer.update', 'Update the skill “{title}” with what changed?', { title: offer.skill?.title || offer.skill?.name || '' }) : tr('skills.offer.save', 'Save how I did this as a skill?') });
    const yes = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: update ? tr('skills.offer.updateButton', 'Show the change') : tr('skills.offer.saveButton', 'Draft a skill') });
    const no = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: tr('skills.offer.no', 'No thanks') });
    yes.addEventListener('click', async () => {
      yes.disabled = true;
      no.disabled = true;
      text.textContent = tr('skills.create.working', 'Asking the model for a skill…');
      const call = update ? api.offerUpdate : api.offerSave;
      const r = call ? await call(offer.token).catch((err) => ({ ok: false, error: String(err?.message || err) })) : null;
      box.replaceChildren(Object.assign(document.createElement('span'), { className: 'ai-tabs-text', textContent: r?.ok ? (update ? tr('skills.offer.updateOpened', 'The change is open in Settings → Skills. Nothing changes until you accept it.') : tr('skills.create.opened', 'The editor is open in Settings. Review it and save.')) : (r?.error || tr('skills.failed', 'That skill could not run.')) }));
    });
    no.addEventListener('click', () => box.remove());
    box.append(text, ' ', yes, ' ', no);
    append(box); // (filled first: the chat scrolls to the card's real height)
  };

  // [corrections] The same card for a note the AI proposes after you corrected it (ai/memory.js offer): the whole note, Save / Not now.
  // Save sends the offer's token on the memory rows' own channel, and the card becomes the usual "Remembered" row.
  function showNoteOffer(append, offer) {
    const memory = window.assistant?.memory;
    if (!memory || !offer.text) return;
    const el = (tag, className, textContent) => Object.assign(document.createElement(tag), { className, textContent });
    const box = Object.assign(el('div', 'run-undo skill-offer note-offer', ''), { role: 'status' });
    const save = Object.assign(el('button', 'btn', tr('memory.offerSave', 'Save')), { type: 'button' });
    const no = Object.assign(el('button', 'btn', tr('memory.offerNo', 'Not now')), { type: 'button' });
    const problem = el('div', 'note-offer-hint', '');
    save.addEventListener('click', async () => {
      save.disabled = true;
      no.disabled = true;
      const r = await memory.undo(offer.token).catch((err) => ({ error: String(err?.message || err) }));
      if (r?.id) { window.memoryNote?.((row) => { box.replaceWith(row); return row; }, r)?.querySelector('button')?.focus(); return; }
      problem.textContent = r?.error || tr('memory.offerGone', 'Not saved: this offer is over, or Memory is off.');
      no.disabled = false;
      save.disabled = !r?.error;
    });
    no.addEventListener('click', () => { box.remove(); document.getElementById('prompt')?.focus(); });
    box.append(
      el('div', 'ai-tabs-text', offer.project ? tr('memory.offerProject', 'Remember this for this project’s chats?') : tr('memory.offer', 'Remember this for later chats?')),
      el('div', 'note-offer-text', offer.text),
      ...(offer.tainted ? [el('div', 'note-offer-hint', tr('memory.offerCheck', 'This chat also has text you didn’t write (pages, files). Save it only if it’s what you meant.'))] : []),
      save, ' ', no, problem,
    );
    append(box);
  }

  // ---------- the skill tag on a message ----------
  const decode = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
  const REQUEST = /^<skill_request name="([^"]*)" title="([^"]*)" input="([^"]*)">\n([\s\S]*?)\n?<\/skill_request>\s*$/;
  function decorate(bubble) {
    if (!bubble || bubble.dataset.skill !== undefined) return;
    const text = bubble.textContent || '';
    const m = REQUEST.exec(text.trim());
    if (!m) {
      // A tag that is cut off or malformed is still never shown: it reads as "Research skill: what was typed".
      const words = text.includes('skill_request') ? window.stepLabels?.skillText?.(text) : '';
      if (!words) return;
      bubble.dataset.skill = '';
      for (const node of [...bubble.childNodes]) if (node.nodeType === Node.TEXT_NODE) node.remove();
      bubble.prepend(document.createTextNode(words));
      return;
    }
    bubble.dataset.skill = m[1];
    for (const node of [...bubble.childNodes]) if (node.nodeType === Node.TEXT_NODE) node.remove();
    const tag = Object.assign(document.createElement('div'), { className: 'skill-tag' });
    tag.append(Object.assign(document.createElement('span'), { className: 'skill-badge', textContent: tr('skills.tag', 'Skill: {title}', { title: decode(m[2]) }) }));
    const typed = decode(m[3]);
    if (typed) tag.append(Object.assign(document.createElement('span'), { className: 'skill-input', textContent: typed }));
    const details = Object.assign(document.createElement('details'), { className: 'skill-full' });
    details.append(Object.assign(document.createElement('summary'), { textContent: tr('skills.showPrompt', 'Show the full prompt') }), Object.assign(document.createElement('pre'), { textContent: m[4].trim() }));
    bubble.append(tag, details);
  }
  const startBase = window.startTurn;
  if (typeof startBase === 'function') {
    window.startTurn = function startTurn(text, images, ...rest) {
      const result = startBase.call(this, text, images, ...rest);
      decorate([...messages.querySelectorAll(':scope > .msg.user')].pop());
      return result;
    };
  }
  const historyBase = window.showHistory;
  if (typeof historyBase === 'function') {
    window.showHistory = function showHistory(items) {
      const result = historyBase.call(this, items);
      for (const bubble of messages.querySelectorAll(':scope > .msg.user.restored')) decorate(bubble);
      return result;
    };
  }
})();
