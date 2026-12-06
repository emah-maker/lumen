// The interactive example: a working miniature of Lumen (two datasheet tabs, the AI sidebar, the model picker) that
// replays a handoff from Claude to Codex. Every control is a real button; sources open the exact row they cite.
'use strict';

(function demo(g) {
  const { useState, useEffect, useLayoutEffect, useRef } = React;
  const { createRoot } = ReactDOM;
  const html = htm.bind(React.createElement);
  const L = g.Lumen;
  const { sheets, thread, models, followUp, Mark } = L;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const WHO = { claude: { name: 'Claude', via: 'Claude Code, your sign-in' }, codex: { name: 'Codex', via: 'Your sign-in' } };

  function useMedia(query) {
    const mq = matchMedia(query);
    const [on, setOn] = useState(mq.matches);
    useEffect(() => {
      const f = () => setOn(mq.matches);
      mq.addEventListener('change', f);
      return () => mq.removeEventListener('change', f);
    }, []);
    return on;
  }

  const I = {
    doc: html`<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 1.75h5.5L13 5.25v9H4z M9.25 1.75v3.75H13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>`,
    chev: html`<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    side: html`<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><rect x="2.5" y="3.5" width="15" height="13" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M12.5 3.5v13" stroke="currentColor" stroke-width="1.5"/></svg>`,
    lock: html`<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.5 7V5.5a2.5 2.5 0 015 0V7" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>`,
    back: html`<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M7 3L2.5 7.5 7 12M3 7.5h8.5a3 3 0 013 3V13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    replay: html`<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M13 8a5 5 0 11-1.6-3.7M13 2.5v3h-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    check: html`<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    nav: html`<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M9.5 3.5L5 8l4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  };

  // Scroll `box` so `el` is visible. mode "top" puts it near the top; "nearest" moves only if it is off screen.
  function reveal(box, el, mode) {
    if (!box || !el) return;
    const b = box.getBoundingClientRect();
    const e = el.getBoundingClientRect();
    const behavior = calm.matches ? 'auto' : 'smooth';
    if (mode === 'top') box.scrollTo({ top: box.scrollTop + (e.top - b.top) - 12, behavior });
    else if (e.top < b.top + 8) box.scrollTo({ top: box.scrollTop + (e.top - b.top) - 12, behavior });
    else if (e.bottom > b.bottom - 8) box.scrollTo({ top: box.scrollTop + (e.bottom - b.bottom) + 12, behavior });
  }

  // ---------------------------------------------------------------- the datasheet page
  function SpecRow({ r, sheet, on }) {
    return html`<tr data-row=${r.id} class=${on ? 'hit' : ''}>
      <th scope="row" class="lab">${r.label}</th>
      <td class="ref">${r.sym || r.no || ''}</td>
      ${r.vals
        ? r.vals.map((v, i) => html`<td key=${i} class=${'v' + (i === sheet.focus ? ' focus' : '') + (on && i === sheet.focus ? ' cell' : '')}>${v}${on && i === sheet.focus ? html`<span class="visually-hidden"> (cited)</span>` : null}</td>`)
        : html`<td class=${'v span' + (on ? ' cell' : '')} colSpan=${sheet.cols.length}>${r.span}${on ? html`<span class="visually-hidden"> (cited)</span>` : null}</td>`}
      <td class="unit">${r.unit}</td>
    </tr>`;
  }

  function Sheet({ sheet, hl }) {
    const scroller = useRef(null);
    const target = hl && hl.tab === sheet.id ? hl.id : null;
    useEffect(() => {
      const sc = scroller.current;
      if (!sc || !target) return;
      const row = sc.querySelector('[data-row="' + target + '"]');
      if (!row) return;
      const cell = row.querySelector('.cell') || row;
      const sb = sc.getBoundingClientRect();
      const rb = row.getBoundingClientRect();
      const cb = cell.getBoundingClientRect();
      sc.scrollTo({
        top: Math.max(0, sc.scrollTop + (rb.top - sb.top) - (sb.height - rb.height) / 2),
        left: Math.max(0, sc.scrollLeft + (cb.left - sb.left) - (sb.width - cb.width) / 2),
        behavior: calm.matches ? 'auto' : 'smooth',
      });
    }, [hl && hl.n, sheet.id]);
    const span = sheet.cols.length + 3;
    return html`<div class="sheet-scroll" ref=${scroller} tabIndex="0" role="region" aria-label=${sheet.maker + ' datasheet excerpt'}>
      <article class=${'sheet tone-' + sheet.id}>
        <header class="sheet-bar"><b>${sheet.maker}</b><span>${sheet.title}</span></header>
        <p class="sheet-meta">${sheet.edition}. An excerpt: selected rows, in the order printed. ${sheet.focusNote}${' '}<a href=${sheet.url} target="_blank" rel="noopener">Open the original PDF<span class="visually-hidden"> (opens in a new tab)</span></a></p>
        <table class="spec">
          <thead><tr><th scope="col" class="lab">Parameter</th><th scope="col" class="ref">Ref</th>${sheet.cols.map((c, i) => html`<th key=${c} scope="col" class=${'v' + (i === sheet.focus ? ' focus' : '')}>${c}</th>`)}<th scope="col" class="unit">Unit</th></tr></thead>
          ${sheet.groups.map((gr) => html`<tbody key=${gr.title}>
            <tr class=${'grp' + (gr.id && target === gr.id ? ' hit' : '')} data-row=${gr.id || undefined}><th colSpan=${span} scope="colgroup">${gr.title}${gr.id && target === gr.id ? html`<span class="visually-hidden"> (cited)</span>` : null}</th></tr>
            ${gr.rows.map((r) => html`<${SpecRow} key=${r.id} r=${r} sheet=${sheet} on=${target === r.id} />`)}
          </tbody>`)}
        </table>
        ${sheet.notes.map((n) => html`<p key=${n.id} class=${'sheet-note' + (target === n.id ? ' hit' : '')} data-row=${n.id}>${n.text}${target === n.id ? html`<span class="visually-hidden"> (cited)</span>` : null}</p>`)}
      </article>
    </div>`;
  }

  // ---------------------------------------------------------------- the conversation
  function Cite({ c, msg, on, open }) {
    const s = sheets[c.tab];
    return html`<button type="button" class=${'cite tone-' + c.tab + (on ? ' on' : '')} data-cite=${msg + ':' + c.c} aria-pressed=${on} onClick=${() => open(c, msg)}>${I.doc}<span>${c.label}</span><span class="visually-hidden">${' (shows this in the ' + s.maker + ' datasheet)'}</span></button>`;
  }

  function Parts({ parts, msg, key0, active, open }) {
    return parts.map((p, i) => (typeof p === 'string' ? html`<${React.Fragment} key=${key0 + i}>${p}<//>` : html`<${Cite} key=${key0 + i} c=${p} msg=${msg} on=${active === msg + ':' + p.c} open=${open} />`));
  }

  function Reply({ m, active, open }) {
    const w = WHO[m.who];
    return html`<article class=${'msg reply ' + m.who} data-msg=${m.id} aria-label=${'Reply from ' + w.name}>
      <div class="who"><span class=${'badge ' + m.who}>${w.name}</span><span class="via">${w.via}</span></div>
      ${m.blocks.map((b, i) => (b.t === 'p'
        ? html`<p key=${i}><${Parts} parts=${b.parts} msg=${m.id} key0=${'p' + i} active=${active} open=${open} /></p>`
        : html`<ul key=${i}>${b.items.map((it, j) => html`<li key=${j}><${Parts} parts=${it} msg=${m.id} key0=${'l' + i + j} active=${active} open=${open} /></li>`)}</ul>`))}
    </article>`;
  }

  function Handoff({ to }) {
    const other = to === 'codex' ? 'Claude' : 'Codex';
    return html`<div class="handoff" role="note"><${Mark} size=${22} sweep=${1} /><span>Replies now come from <b>${WHO[to].name}</b>. ${other}'s answer above stays as it was.</span></div>`;
  }

  // ---------------------------------------------------------------- the model picker
  function Picker({ model, open, setOpen, pick, btnRef, nudge }) {
    const list = useRef(null);
    useEffect(() => {
      if (!open) return undefined;
      const sel = list.current && list.current.querySelector('[aria-checked="true"]');
      if (sel) sel.focus();
      const away = (e) => { if (!e.target.closest('.picker')) setOpen(false); };
      document.addEventListener('pointerdown', away);
      return () => document.removeEventListener('pointerdown', away);
    }, [open]);
    const key = (e) => {
      const items = [...list.current.querySelectorAll('button')];
      const at = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); items[(at + 1) % items.length].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); items[(at - 1 + items.length) % items.length].focus(); }
      else if (e.key === 'Home') { e.preventDefault(); items[0].focus(); }
      else if (e.key === 'End') { e.preventDefault(); items[items.length - 1].focus(); }
      else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); btnRef.current.focus(); }
      else if (e.key === 'Tab') setOpen(false);
    };
    const cur = models.find((m) => m.id === model);
    return html`<div class="picker">
      <button type="button" class=${'model-btn' + (open ? ' open' : '') + (nudge && !open ? ' nudge' : '')} ref=${btnRef} id="model-btn" aria-haspopup="menu" aria-expanded=${open} onClick=${() => setOpen(!open)}>
        <${Mark} size=${16} /><span>${cur.name}</span>${I.chev}
      </button>
      ${open ? html`<ul class="menu" role="menu" aria-label="Choose a model" ref=${list} onKeyDown=${key}>
        ${models.map((m) => html`<li key=${m.id} role="none"><button type="button" role="menuitemradio" aria-checked=${m.id === model} aria-disabled=${m.live ? undefined : 'true'} class=${m.live ? '' : 'off'} onClick=${() => { if (m.live) pick(m.id); }}>
          <span class="tick">${m.id === model ? I.check : null}</span><span class="txt"><b>${m.name}</b><small>${m.live ? m.sub : 'Not part of this example'}</small></span>
        </button></li>`)}
      </ul>` : null}
    </div>`;
  }

  // ---------------------------------------------------------------- one run of the example
  function Session({ onReplay }) {
    const narrow = useMedia('(max-width: 60rem)');
    const [tab, setTab] = useState('f');
    const [model, setModel] = useState('claude');
    const [timeline, setTimeline] = useState([{ k: 'u1' }, { k: 'a1' }]);
    const [typing, setTyping] = useState(false);
    const [hl, setHl] = useState(null);
    const [sideOpen, setSideOpen] = useState(true);
    const [view, setView] = useState('chat');
    const [pickerOpen, setPickerOpen] = useState(false);
    const [seam, setSeam] = useState(0);
    const [announce, setAnnounce] = useState('');
    const threadRef = useRef(null);
    const btnRef = useRef(null);
    const scrollMemo = useRef(0);
    const timer = useRef(0);
    const first = useRef(true);

    const asked = timeline.some((x) => x.k === 'u2');
    const answered = timeline.some((x) => x.k === 'a2');
    const everSwitched = timeline.some((x) => x.k === 'sw');
    const chatShown = narrow ? view === 'chat' : sideOpen;
    const sheet = sheets[tab];

    useEffect(() => () => clearTimeout(timer.current), []);

    // The thread keeps its place when the sidebar or the Chat view is hidden and shown again.
    useLayoutEffect(() => {
      if (chatShown && threadRef.current) threadRef.current.scrollTop = scrollMemo.current;
    }, [chatShown]);

    // New content: a follow-up goes to the bottom, a reply shows from its first line, a switch only if hidden.
    useEffect(() => {
      if (first.current) { first.current = false; return; }
      const box = threadRef.current;
      if (!box || !chatShown) return;
      const last = timeline[timeline.length - 1];
      const el = box.querySelector(typing ? '.msg.typing' : last.k === 'a2' ? '[data-msg="a2"]' : last.k === 'u2' ? '[data-msg="u2"]' : '.handoff:last-of-type');
      if (!el) return;
      reveal(box, el, last.k === 'a2' && !typing ? 'top' : 'nearest');
    }, [timeline.length, typing]);

    const pick = (id) => {
      setPickerOpen(false);
      if (btnRef.current) btnRef.current.focus();
      if (id === model) return;
      setModel(id);
      setSeam((n) => n + 1);
      setTimeline((t) => {
        const lastReply = [...t].reverse().find((x) => x.k === 'a1' || x.k === 'a2');
        const lastWho = lastReply ? thread[lastReply.k].who : 'claude';
        const base = t[t.length - 1] && t[t.length - 1].k === 'sw' ? t.slice(0, -1) : t;
        return id === lastWho ? base : [...base, { k: 'sw', to: id }];
      });
      setAnnounce('Switched to ' + WHO[id].name + '. The earlier replies stay in the thread.');
    };

    const ask = () => {
      if (model !== 'codex' || asked) return;
      setTimeline((t) => [...t, { k: 'u2' }]);
      setTyping(true);
      setAnnounce('Codex is reading both datasheets.');
      timer.current = setTimeout(() => {
        setTyping(false);
        setTimeline((t) => [...t, { k: 'a2' }]);
        const n = thread.a2.blocks.reduce((sum, b) => sum + (b.t === 'p' ? b.parts : b.items.flat()).filter((p) => typeof p !== 'string').length, 0);
        setAnnounce('Codex replied and cites ' + n + ' places in the datasheets. Select one to see it.');
      }, calm.matches ? 200 : 1500);
    };

    const open = (c, msg) => {
      scrollMemo.current = threadRef.current ? threadRef.current.scrollTop : scrollMemo.current;
      const who = thread[msg].who;
      setTab(c.tab);
      setHl({ tab: c.tab, id: c.c, msg, who, label: c.label, key: msg + ':' + c.c, n: performance.now() });
      if (narrow) setView('page');
      setAnnounce('Showing ' + c.label + ' in the ' + sheets[c.tab].maker + ' datasheet.');
    };

    const back = () => {
      if (!hl) return;
      setSideOpen(true);
      setView('chat');
      const key = hl.key;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const box = threadRef.current;
        const chip = box && box.querySelector('[data-cite="' + key + '"]');
        if (!chip) return;
        reveal(box, chip, 'nearest');
        chip.focus({ preventScroll: true });
      }));
    };

    const toggleSide = () => {
      if (threadRef.current && chatShown) scrollMemo.current = threadRef.current.scrollTop; // hidden, it would read 0
      setSideOpen(!sideOpen);
    };
    const showView = (v) => {
      if (threadRef.current && chatShown) scrollMemo.current = threadRef.current.scrollTop;
      setView(v);
    };

    const tabKey = (e) => {
      const ids = Object.keys(sheets);
      const i = ids.indexOf(tab);
      let n = i;
      if (e.key === 'ArrowRight') n = (i + 1) % ids.length;
      else if (e.key === 'ArrowLeft') n = (i - 1 + ids.length) % ids.length;
      else if (e.key === 'Home') n = 0;
      else if (e.key === 'End') n = ids.length - 1;
      else return;
      e.preventDefault();
      setTab(ids[n]);
      const el = document.getElementById('wtab-' + ids[n]);
      if (el) el.focus();
    };

    let coach;
    if (typing) coach = 'Codex is reading both datasheets.';
    else if (answered) coach = 'Step 3 of 3. Select any source to see the exact cell. Claude’s answer is still above.';
    else if (model === 'codex' && !asked) coach = 'Step 2 of 3. Ask Codex to check Claude’s answer.';
    else if (everSwitched && !asked) coach = 'Switch back to Codex to run the check.';
    else coach = 'Step 1 of 3. Open the model picker and choose Codex.';

    const who = hl ? (hl.who === 'codex' ? 'Codex’s' : 'Claude’s') : '';
    const suggest = model === 'codex' && !asked && !typing;

    return html`<div class="demo2" id="demo-window">
      <div class="demo-head">
        <span class="tag">Interactive example</span>
        <p>An illustrative exchange. Every number in it comes from the two datasheets, and you can open both.</p>
        <button type="button" class="replay" onClick=${onReplay}>${I.replay}<span>Replay</span></button>
      </div>
      <div class="win" data-side=${sideOpen ? 'open' : 'closed'} data-view=${view}>
        <div class="win-top">
          <div class="tabstrip" role="tablist" aria-label="Open pages" onKeyDown=${tabKey}>
            ${Object.values(sheets).map((s) => html`<button key=${s.id} type="button" role="tab" id=${'wtab-' + s.id} class=${'wtab tone-' + s.id + (tab === s.id ? ' on' : '')} aria-selected=${tab === s.id} aria-controls="page-pane" tabIndex=${tab === s.id ? 0 : -1} onClick=${() => setTab(s.id)}>
              <i class="fav" aria-hidden="true">${s.maker.charAt(0)}</i><span class="t">${s.tab}</span>${hl && hl.tab === s.id ? html`<i class="dot" title="A cited source is highlighted here"><span class="visually-hidden">A cited source is highlighted in this tab</span></i>` : null}
            </button>`)}
          </div>
          <button type="button" class="side-toggle" aria-pressed=${sideOpen} aria-label=${sideOpen ? 'Hide the sidebar' : 'Show the sidebar'} title=${sideOpen ? 'Hide the sidebar' : 'Show the sidebar'} onClick=${toggleSide}>${I.side}</button>
        </div>
        <div class="win-bar" aria-hidden="true"><span class="nav">${I.nav}</span><span class="addr">${I.lock}<span>${sheet.host}</span></span></div>
        <div class="viewseg" role="group" aria-label="Show">
          <button type="button" aria-pressed=${view === 'page'} onClick=${() => showView('page')}>Page</button>
          <button type="button" aria-pressed=${view === 'chat'} onClick=${() => showView('chat')}>Chat</button>
        </div>
        <div class="win-body">
          <section class="pane page" id="page-pane" role="tabpanel" aria-labelledby=${'wtab-' + tab}>
            ${hl ? html`<div class="source-bar"><span>Showing a source from ${who} reply</span><span class="grow"></span><button type="button" class="link back" onClick=${back}>${I.back}<span>Back to the reply</span></button><button type="button" class="link" onClick=${() => setHl(null)}>Clear</button></div>` : null}
            <${Sheet} key=${sheet.id} sheet=${sheet} hl=${hl} />
          </section>
          <aside class="pane side" aria-label="Lumen sidebar">
            <div class="side-head"><${Mark} size=${22} sweep=${seam} /><b>Lumen</b></div>
            <div class="thread" ref=${threadRef} tabIndex="0" role="log" aria-label="Conversation" onScroll=${(e) => { if (e.currentTarget.clientHeight > 0) scrollMemo.current = e.currentTarget.scrollTop; }}>
              ${timeline.map((x, i) => {
                if (x.k === 'u1' || x.k === 'u2') return html`<div key=${x.k} class="msg you" data-msg=${x.k}><span class="who">You</span><p>${thread[x.k].text}</p></div>`;
                if (x.k === 'sw') return html`<${Handoff} key=${'sw' + i} to=${x.to} />`;
                return html`<${Reply} key=${x.k} m=${thread[x.k]} active=${hl && hl.key} open=${open} />`;
              })}
              ${typing ? html`<div class="msg reply codex typing" aria-hidden="true"><div class="who"><span class="badge codex">Codex</span></div><p>Reading both datasheets<span class="dots"><i></i><i></i><i></i></span></p></div>` : null}
            </div>
            <div class="composer">
              <p class="coach" aria-live="polite">${coach}</p>
              ${suggest ? html`<button type="button" class="suggest" onClick=${ask}><small>Suggested follow-up</small><span>${followUp}</span></button>` : null}
              <div class="using"><span>Using:</span><b>${sheet.tab}</b></div>
              <div class="box">
                <div class="field" aria-hidden="true">Ask anything...</div>
                <div class="comp-row"><span class="plus" aria-hidden="true">+</span><${Picker} model=${model} open=${pickerOpen} setOpen=${setPickerOpen} pick=${pick} btnRef=${btnRef} nudge=${!everSwitched} /></div>
              </div>
            </div>
          </aside>
        </div>
        ${hl && narrow && view === 'page' ? html`<button type="button" class="return-bar" onClick=${back}>${I.back}<span>Back to ${who} reply</span></button>` : null}
      </div>
      <p class="visually-hidden" role="status" aria-live="polite">${announce}</p>
    </div>`;
  }

  function Demo() {
    const [run, setRun] = useState(0);
    useEffect(() => {
      const go = () => {
        const el = document.getElementById('model-btn');
        const win = document.getElementById('demo');
        if (win) win.scrollIntoView({ behavior: calm.matches ? 'auto' : 'smooth', block: 'start' });
        if (el) setTimeout(() => el.focus({ preventScroll: true }), calm.matches ? 0 : 450);
      };
      window.addEventListener('lumen:try', go);
      return () => window.removeEventListener('lumen:try', go);
    }, []);
    return html`<${Session} key=${run} onReplay=${() => setRun(run + 1)} />`;
  }

  L.mountDemo = (el) => createRoot(el).render(html`<${Demo} />`);
}(window));
