// [reply] Replying to one message of the chat, as in a messaging app. Loaded on first use by chat-core.js (withReply), in the sidebar and the
// full-page chat alike; it uses chat-core's globals (messages, prompt, t, askOf, autosize, updateSend).
//   start(bubble, { selection })   a quote of the message (or of the selected part of it) waits above the box: who wrote it, its first line, ×
//   take()                         the reply for the message being sent ({ who, text, id?, part? }), and the quote above the box goes
//   cancel() / pending()           Esc and × let go of it
//   quote(bubble, reply)           the quote at the top of a message that replied: a click scrolls to the original and flashes it
//   menu(bubble, { x, y, selection })  the message's right-click menu: Reply, Copy
// What the model is told, and how the quote is kept with the chat: ai/reply-quote.js.
(() => {
  const MAX_CHARS = 300; // (ai/reply-quote.js MAX_CHARS: main cuts to it again)
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  const ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.5 4 2.5 8l4 4M2.5 8h6.5a4.5 4.5 0 0 1 4.5 4.5v.5"/></svg>';
  const snip = (text, max = MAX_CHARS) => {
    const s = String(text ?? '').replace(/\s+/g, ' ').trim();
    return s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`;
  };
  const whoOf = (bubble) => (bubble.classList.contains('assistant') ? 'ai' : 'you');
  const whoLabel = (who) => t(who === 'ai' ? 'chat.reply.whoAi' : 'chat.reply.whoYou');

  // A message's own words: what you typed, or the reply as it reads (without its buttons, the row under it, a quote it carries, or code headers).
  function wordsOf(bubble) {
    if (bubble.classList.contains('user')) return askOf(bubble)?.text || '';
    const copy = bubble.cloneNode(true);
    for (const n of copy.querySelectorAll('.reply-meta, .reply-model, button, .msg-status, .reply-quote, .code-head, .code-lang, svg, style, script')) n.remove();
    for (const n of copy.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, pre, tr, blockquote, div, br')) n.after(' ');
    return copy.textContent || '';
  }

  // ---- the quote waiting above the box
  let pendingReply = null; // { who, text, id?, part? }
  let chip = null;
  function drawChip() {
    chip?.remove();
    chip = null;
    if (!pendingReply) return;
    const close = el('button', { type: 'button', className: 'reply-chip-close', title: t('chat.reply.cancel'), innerHTML: '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="m3 3 6 6M9 3 3 9"/></svg>' });
    close.setAttribute('aria-label', t('chat.reply.cancel'));
    close.onclick = () => { cancel(); prompt.focus(); };
    const label = el('span', { className: 'reply-chip-who', textContent: t(pendingReply.who === 'ai' ? 'chat.reply.toAi' : 'chat.reply.toYou') });
    const text = el('span', { className: 'reply-chip-text', textContent: pendingReply.text });
    const body = el('span', { className: 'reply-chip-body' }, label, text);
    chip = el('div', { className: 'reply-chip', id: 'reply-chip' });
    chip.setAttribute('role', 'status');
    chip.innerHTML = ICON;
    chip.append(body, close);
    const composer = prompt.closest('form') || prompt.parentElement;
    const before = composer.querySelector('#attachments') || prompt;
    before.before(chip);
  }
  function start(bubble, { selection = '' } = {}) {
    if (!bubble?.isConnected) return;
    const part = snip(selection);
    const text = part || snip(wordsOf(bubble));
    if (!text) return;
    pendingReply = { who: whoOf(bubble), text, ...(bubble.dataset.mid ? { id: bubble.dataset.mid } : {}), ...(part ? { part: true } : {}) };
    drawChip();
    prompt.focus();
    window.getSelection?.()?.removeAllRanges?.();
  }
  function cancel() {
    pendingReply = null;
    drawChip();
  }
  const pending = () => Boolean(pendingReply);
  function take() {
    const r = pendingReply;
    cancel();
    return r;
  }

  // ---- the quote on a message that replied
  function find(reply) {
    if (reply.id) { const hit = messages.querySelector(`[data-mid="${CSS.escape(reply.id)}"]`); if (hit) return hit; }
    const probe = reply.text.replace(/…$/, '').slice(0, 80).trim();
    if (!probe) return null;
    const side = reply.who === 'ai' ? '.msg.assistant:not(.streaming)' : '.msg.user:not(.queued)';
    const list = [...messages.querySelectorAll(side)].reverse();
    return list.find((b) => wordsOf(b).replace(/\s+/g, ' ').includes(probe)) || null;
  }
  function flash(target) {
    target.classList.remove('reply-flash');
    void target.offsetWidth; // (again, when clicked twice)
    target.classList.add('reply-flash');
    setTimeout(() => target.classList.remove('reply-flash'), 1600);
  }
  // Older messages of a long chat are drawn as the view nears the top (chat-core drawEarlier): the search goes up until it finds it or reaches the top.
  async function jump(reply, block) {
    let target = find(reply);
    for (let i = 0; !target && i < 40 && messages.scrollTop > 0; i++) {
      messages.scrollTop = 0;
      await new Promise((r) => setTimeout(r, 60));
      target = find(reply);
    }
    if (!target) {
      block.classList.add('gone');
      block.title = t('chat.reply.gone');
      block.setAttribute('aria-label', `${t('chat.reply.gone')}: ${reply.text}`);
      const note = block.querySelector('.reply-quote-gone') || block.appendChild(el('span', { className: 'reply-quote-gone', textContent: t('chat.reply.gone') }));
      note.hidden = false;
      setTimeout(() => { note.hidden = true; }, 2600);
      return;
    }
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
    flash(target);
  }
  function quote(bubble, reply) {
    if (!bubble || !reply?.text || bubble.querySelector(':scope > .reply-quote')) return;
    const block = el('button', { type: 'button', className: 'reply-quote', title: t('chat.reply.jump') });
    block.dataset.who = reply.who === 'ai' ? 'ai' : 'you';
    block.setAttribute('aria-label', `${t('chat.reply.jump')}: ${whoLabel(reply.who)}, ${reply.text}`);
    block.append(el('span', { className: 'reply-quote-who', textContent: whoLabel(reply.who) }), el('span', { className: 'reply-quote-text', textContent: reply.text }));
    block.onclick = (e) => { e.stopPropagation(); jump(reply, block); };
    bubble.prepend(block);
  }

  // ---- the message's right-click menu (the menu key too)
  function menu(bubble, { x = 0, y = 0, selection = '' } = {}) {
    document.querySelector('.reply-menu')?.remove();
    const m = el('div', { className: 'reply-menu' });
    m.setAttribute('role', 'menu');
    m.setAttribute('aria-label', t('chat.reply.menu'));
    const done = () => { m.remove(); document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', key, true); };
    const item = (label, fn) => {
      const b = el('button', { type: 'button', className: 'reply-menu-item', textContent: label });
      b.setAttribute('role', 'menuitem');
      b.onclick = () => { done(); fn(); };
      return b;
    };
    const away = (e) => { if (!m.contains(e.target)) done(); };
    const key = (e) => {
      const items = [...m.querySelectorAll('button')];
      const at = items.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus(); }
      else if (e.key === 'Tab') done();
    };
    const copyText = selection || (bubble.classList.contains('user') ? askOf(bubble)?.text || '' : wordsOf(bubble).replace(/[ \t]+/g, ' ').trim());
    m.append(item(t(selection ? 'chat.reply.selection' : 'chat.reply'), () => start(bubble, { selection })));
    if (copyText) m.append(item(t('chat.copyCode'), () => navigator.clipboard.writeText(copyText).catch(() => {})));
    const root = document.querySelector('[data-chat-root]') || document.body;
    root.append(m);
    const box = root.getBoundingClientRect();
    m.style.left = `${Math.max(4, Math.min(x - box.left, box.width - m.offsetWidth - 4))}px`;
    m.style.top = `${Math.max(4, Math.min(y - box.top, box.height - m.offsetHeight - 4))}px`;
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', key, true);
    m.querySelector('button').focus();
  }

  window.chatReply = { start, take, cancel, pending, quote, menu, jump, wordsOf };
})();
