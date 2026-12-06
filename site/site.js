// Lumen's website, the parts that need no framework: the download buttons (the file for this computer, the
// latest version) and the scroll reveals. The interactive example is in app/*.js.
'use strict';

// The download buttons: the hero button is the file for this computer; the three cards below list every file.
// On a Mac the chip matters (an Apple silicon build won't run on Intel and the other way round), so the hero says
// which build it picked and links the other. Before any network call the buttons still point at the releases page.
(async function download() {
  const hero = document.querySelector('[data-dl-hero]');
  const note = document.querySelector('[data-dl-note]');
  if (!hero) return;
  const REL = 'https://github.com/emah-maker/lumen/releases';
  const tagOk = (t) => typeof t === 'string' && /^v?\d+\.\d+\.\d+$/.test(t);
  const plat = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
  const os = /Mac/i.test(plat) && !(navigator.maxTouchPoints > 1) ? 'mac' : /Win/i.test(plat) ? 'win' : ''; // not an iPad in desktop mode

  // The GPU name, a hint for the chip: Apple silicon says "Apple M1" (Chrome) or just "Apple GPU" (Safari, Intel Macs too).
  function gpuName() {
    try {
      const gl = document.createElement('canvas').getContext('webgl');
      const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
      return ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
    } catch (err) {
      return '';
    }
  }
  // { arch: 'arm64' | 'x64', sure }. Client hints where the browser has them (Chromium), then the GPU
  // name; else Apple silicon as the likely answer (every Mac since late 2020), marked as a guess.
  async function macChip() {
    try {
      const hi = navigator.userAgentData && await navigator.userAgentData.getHighEntropyValues(['architecture']);
      if (hi && hi.architecture === 'arm') return { arch: 'arm64', sure: true };
      if (hi && hi.architecture === 'x86') return { arch: 'x64', sure: true };
    } catch (err) {
      console.warn('arch: client hints unavailable', err);
    }
    const gpu = gpuName();
    if (/Apple M\d/i.test(gpu)) return { arch: 'arm64', sure: true };
    if (/Intel|AMD|Radeon/i.test(gpu)) return { arch: 'x64', sure: true }; // Apple silicon never reports these
    return { arch: 'arm64', sure: false }; // "Apple GPU" (Safari hides the chip) or nothing: a guess
  }

  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const fileOf = (url) => { try { return decodeURIComponent(new URL(url).pathname.split('/').pop()); } catch { return ''; } };
  const chip = os === 'mac' ? await macChip() : null;

  // The release files: from the API when it answers; else the last version this browser saw, with the files
  // named the way package.json names them; else the releases page stays as the link.
  const byName = (v) => ({
    win: `${REL}/download/v${v}/Lumen-Setup-${v}.exe`,
    winzip: `${REL}/download/v${v}/Lumen-${v}-win-x64.zip`,
    arm64: `${REL}/download/v${v}/Lumen-${v}-mac-arm64.dmg`,
    x64: `${REL}/download/v${v}/Lumen-${v}-mac-x64.dmg`,
  });
  let tag = '';
  let links = null;
  const dest = (k) => (links && links[k]) || `${REL}/latest`;

  // One paint for everything that depends on the computer and the links; it runs before and after the network.
  function paint() {
    if (os === 'win') hero.href = dest('win');
    else if (os === 'mac') hero.href = dest(chip.arch);
    else hero.href = '#download';
    if (note) {
      const other = chip && chip.arch === 'arm64' ? 'x64' : 'arm64';
      if (os === 'win') note.innerHTML = `The Windows installer, no admin prompt. If Smart App Control blocks it, <a href="${esc(dest('winzip'))}">use the zip</a>.`;
      else if (os === 'mac' && chip.sure) note.innerHTML = `The build for ${chip.arch === 'arm64' ? 'Apple silicon' : 'Intel'} Macs. On ${chip.arch === 'arm64' ? 'an Intel' : 'an Apple silicon'} Mac? <a href="${esc(dest(other))}">Get that build</a>.`;
      else if (os === 'mac') note.innerHTML = `The Apple silicon build, for Macs from late 2020. On an Intel Mac? <a href="${esc(dest('x64'))}">Get the Intel build</a>.`;
      else note.innerHTML = 'Free and open source, for Windows and macOS. <a href="#download">Every download is below</a>.';
    }
    for (const a of document.querySelectorAll('[data-dl]')) a.href = dest(a.dataset.dl);
    for (const el of document.querySelectorAll('[data-file-of]')) {
      const name = links && fileOf(links[el.dataset.fileOf]);
      if (name) el.textContent = name;
    }
    const mine = os === 'win' ? 'win' : os === 'mac' ? chip.arch : '';
    for (const card of document.querySelectorAll('.dl-card')) {
      const on = card.dataset.card === mine;
      card.classList.toggle('rec', on);
      const tag = card.querySelector('.rec-tag');
      if (on && !tag) card.insertAdjacentHTML('afterbegin', `<span class="rec-tag">${os === 'mac' && !chip.sure ? 'Likely for this Mac' : 'For this computer'}</span>`);
      if (!on && tag) tag.remove();
    }
  }
  paint();

  try {
    const res = await fetch('https://api.github.com/repos/emah-maker/lumen/releases/latest', { headers: { Accept: 'application/vnd.github+json' } });
    if (res.ok) {
      const rel = await res.json();
      if (tagOk(rel.tag_name)) {
        tag = rel.tag_name;
        const find = (re) => (rel.assets || []).find((x) => re.test(x.name) && /^https:\/\/github\.com\//.test(x.browser_download_url || ''));
        const fallback = byName(tag.replace(/^v/, ''));
        const url = (re, key) => { const a = find(re); return a ? a.browser_download_url : fallback[key]; };
        links = { win: url(/-Setup-.*\.exe$/, 'win'), winzip: url(/-win-x64\.zip$/, 'winzip'), arm64: url(/-mac-arm64\.dmg$/, 'arm64'), x64: url(/-mac-x64\.dmg$/, 'x64') };
        try { localStorage.setItem('lumen-site-latest', tag); } catch (err) { console.warn('latest release: not remembered', err); }
      }
    } // rate-limited or offline: handled below
  } catch (err) {
    console.warn('latest release: API unreachable', err);
  }
  if (!links) {
    try {
      const saved = localStorage.getItem('lumen-site-latest');
      if (tagOk(saved)) { tag = saved; links = byName(saved.replace(/^v/, '')); }
    } catch (err) {
      console.warn('latest release: nothing remembered', err);
    }
  }
  if (tag) {
    for (const el of document.querySelectorAll('[data-latest]')) el.textContent = ' ' + tag;
    for (const el of document.querySelectorAll('[data-latest-in]')) el.textContent = ' (' + tag + ')';
  }
  if (links) paint(); // the buttons keep linking to the latest release page when nothing could be found
})();

// Reveals: what sits below the first screen rises in once as it arrives. Nothing is hidden unless script runs,
// motion is allowed and the thing really is off screen.
(function reveals() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) return;
  const groups = ['.q-head', '.acct > div', '.approve > *', '.rows a', '.docs-line', '.dl-card', '.dl-notes'];
  document.documentElement.classList.add('js');
  const seen = new Set();
  const io = new IntersectionObserver((entries) => {
    for (const en of entries) if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); }
  }, { rootMargin: '0px 0px -8% 0px' });
  for (const sel of groups) {
    document.querySelectorAll(sel).forEach((el, n) => {
      if (seen.has(el) || el.closest('.hero, .demo-sec, .top')) return;
      seen.add(el);
      if (el.getBoundingClientRect().top < innerHeight) return; // already on the first screen
      el.style.setProperty('--d', (n % 3) * 70 + 'ms');
      el.classList.add('reveal');
      io.observe(el);
    });
  }
})();
