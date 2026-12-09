// Files, imports and stores: one shared list of code-running types (checked on real file names), held downloads swept per profile,
// bookmark import bounded, OpenRouter sign-in callback checked, user-data stores written atomically and read back from .bak.
// Plain Node, no window.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const DL = require('../../src/features/downloads');
const FILES = require('../../src/features/files');
const AIF = require('../../src/features/ai-files');
const BH = require('../../src/features/bookmark-html');
const SI = require('../../src/features/ai-sign-ins');
const SF = require('../../src/settings/settings-file');
const FS_STORE = require('../../src/features/files-store');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };

(async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-hardening-')));

  // ---- one list of code-running types, checked through real file names and the cards built from them
  check('files.js and ai-files.js share the download guard\'s list', FILES.RUNS_CODE === DL.RUNS_CODE);
  {
    const names = ['x.exe', 'x.msix', 'x.msixbundle', 'x.appxbundle', 'x.appinstaller', 'x.application', 'x.settingcontent-ms', 'x.scf', 'x.diagcab', 'x.msc', 'x.jnlp', 'x.wsc',
      'x.appref-ms', 'x.library-ms', 'x.search-ms', 'x.searchconnector-ms', 'x.iqy', 'x.slk', 'x.xll', 'x.xbap', 'x.website', 'x.ws', 'x.mmc', 'x.shb', 'x.shs', 'x.xnk', 'x.mof', 'x.job',
      'x.ps2', 'x.psc1', 'x.psc2', 'x.msh', 'x.msh1', 'x.msh2', 'x.mshxml', 'x.msh1xml', 'x.msh2xml', 'x.pyw', 'x.pyz', 'x.pyzw', 'x.pl', 'x.rb', 'x.mdb', 'x.mde', 'x.accdb', 'x.accde',
      'x.mad', 'x.maf', 'x.mag', 'x.mam', 'x.maq', 'x.mar', 'x.mas', 'x.mat', 'x.maw', 'x.pkg', 'x.mpkg', 'x.terminal', 'x.workflow', 'x.scpt', 'x.applescript', 'x.osax',
      'x.mobileconfig', 'x.fileloc', 'x.desktop', 'x.run', 'x.sh', 'x.dmg', 'X.EXE', 'X.SettingContent-MS'];
    const made = [];
    for (const n of names) { const p = path.join(root, n); fs.writeFileSync(p, 'x'); made.push(p); }
    const cards = made.map((p) => { const [file] = AIF.resolveFiles([p]); return file ? AIF.cardOf(file, true) : null; });
    const bad = cards.map((c, i) => (c && !c.canSystem ? null : names[i]));
    check('a card built from each real file name offers no Open', bad.every((x) => x === null), bad.filter(Boolean));
    check('a trailing dot or space does not hide the type', ['x.exe.', 'x.exe ', 'x.msixbundle..', 'x.scf. .'].every((n) => !AIF.canOpenInSystem(AIF.extOf(n))) && AIF.extOf('x.exe.') === 'exe');
    check('long and hyphenated types are read whole', AIF.extOf('a.settingcontent-ms') === 'settingcontent-ms' && AIF.extOf('a.appinstaller') === 'appinstaller' && AIF.extOf('a.tar.gz') === 'gz');
    check('a download named with a trailing dot is still risky', DL.RISKY_TYPES.test(DL.typeOf('setup.exe.')) && DL.RISKY_TYPES.test(DL.typeOf('setup.exe . ')) && DL.RISKY_TYPES.test(DL.typeOf('a.settingcontent-ms')));
    const docs = ['x.docx', 'x.xlsx', 'x.pdf', 'x.png'].map((n) => { const p = path.join(root, n); fs.writeFileSync(p, 'x'); const [f] = AIF.resolveFiles([p]); return AIF.cardOf(f, true); });
    check('a document card still offers Open', docs.every((c) => c.canSystem));
    const js = AIF.cardOf({ path: path.join(root, 'a.js'), name: 'a.js', dir: root, ext: 'js', kind: 'file', size: 1 }, true);
    const py = AIF.cardOf({ path: path.join(root, 'a.py'), name: 'a.py', dir: root, ext: 'py', kind: 'file', size: 1 }, true);
    check('.js and .py open in a tab but never in the system', js.canTab && py.canTab && !js.canSystem && !py.canSystem && FILES.TAB_EXTS.has('js') && FILES.TAB_EXTS.has('py'));
    const risky = fs.readFileSync(path.join(__dirname, '../../src/features/downloads.js'), 'utf8').match(/RISKY_EXTS = '([^']+)'/)[1].split('|');
    check('every RISKY_TYPES extension is in RUNS_CODE', risky.every((e) => DL.RUNS_CODE.has(e) && DL.RISKY_TYPES.test(`.${e}`)));
    const launchers = ['appref-ms', 'library-ms', 'search-ms', 'searchconnector-ms', 'website', 'xbap', 'iqy', 'slk', 'xll', 'mmc', 'shb', 'shs', 'xnk', 'ws', 'mof', 'job', 'ps2', 'psc1', 'psc2', 'msh', 'msh1', 'msh2', 'mshxml', 'msh1xml', 'msh2xml'];
    check('Windows launchers and scripts are held for approval like .exe', launchers.every((e) => DL.RISKY_TYPES.test(DL.typeOf(`a.${e}`)) && DL.RUNS_CODE.has(e)));
    check('Python, Perl, Ruby, Access, Mac and Linux types are block-on-Open only', ['py', 'pl', 'rb', 'mdb', 'accdb', 'pkg', 'desktop', 'run'].every((e) => DL.RUNS_CODE.has(e) && !DL.RISKY_TYPES.test(`.${e}`)));
    check('a document is not in the list', !['docx', 'xlsx', 'pptx', 'pdf', 'txt', 'png', 'zip'].some((e) => DL.RUNS_CODE.has(e)));
  }

  // ---- bookmark import: linear time on unclosed tags, icons cut out, capped count
  {
    const MB = 20 * 1024 * 1024;
    const unclosed = `<DL>${'<DT><A HREF="http://e.com/x">x'.repeat(Math.ceil(MB / 30))}`.slice(0, MB);
    const t0 = Date.now();
    BH.parseNetscapeTree(unclosed);
    const ms = Date.now() - t0;
    check('20 MB of unclosed <A> tags parse in under 500 ms', ms < 500, `${ms} ms`);
    const noGt = `<DL>${'<A HREF="http://e.com/x"'.repeat(Math.ceil(MB / 25))}`.slice(0, MB);
    const t1 = Date.now();
    BH.parseNetscapeTree(noGt);
    check('20 MB of <A> tags that never end parse in under 500 ms', Date.now() - t1 < 500, `${Date.now() - t1} ms`);
    const h3 = `<DL>${'<DT><H3>f'.repeat(Math.ceil(MB / 18))}`.slice(0, MB / 2);
    const t2 = Date.now();
    BH.parseNetscapeTree(h3);
    check('10 MB of unclosed <H3> tags parse in under 500 ms', Date.now() - t2 < 500, `${Date.now() - t2} ms`);
    let big = '<DL>';
    for (let i = 0; i < BH.MAX_IMPORT + 500; i++) big += `<DT><A HREF="http://e.com/${i}">t${i}</A>\n`;
    const r = BH.parseNetscapeTree(`${big}</DL>`);
    check('a file with more links than the cap keeps only the cap and says so', r.list.length === BH.MAX_IMPORT && r.trimmed === true, `${r.list.length} ${r.trimmed}`);
    check('a file under the cap is not marked trimmed', BH.parseNetscapeTree('<DL><DT><A HREF="http://a.com/">a</A></DL>').trimmed === false);
    const ok = BH.parseNetscapeTree('<DL><DT><H3>Food</H3><DL><DT><A HREF="http://a.com/">A <b>b</b></A></DL></DL>');
    check('a normal file still parses', ok.list.length === 1 && ok.list[0].folder === 'Food' && ok.list[0].title === 'A b', JSON.stringify(ok));
    // A Chrome export: 3000 bookmarks, each with a 1.5 KB icon, is over 4.5 MB. The icons are cut out before the size check.
    const icon = `data:image/png;base64,${'A'.repeat(1500)}`;
    let chrome = '<DL>';
    for (let i = 0; i < 3000; i++) chrome += `<DT><A HREF="http://e.com/${i}" ADD_DATE="1" ICON="${icon}" ICON_URI="http://e.com/${i}/f.ico">t${i}</A>\n`;
    chrome += '</DL>';
    const stripped = BH.stripIcons(chrome);
    check('the icons are most of a Chrome export, and are cut out', chrome.length > 4.5 * 1024 * 1024 && stripped.length < 600 * 1024 && !/ICON/i.test(stripped), `${chrome.length} -> ${stripped.length}`);
    const parsed = BH.parseNetscapeTree(stripped);
    check('every link survives the cut', parsed.list.length === 3000 && parsed.list[2999].title === 't2999');
    check('a raw file of tens of MB is still read, the stripped text is capped at 5 MB', BH.MAX_RAW >= 50 * 1024 * 1024 && BH.MAX_TEXT === 5 * 1024 * 1024);
    const t3 = Date.now();
    BH.stripIcons(' ICON="'.repeat(Math.ceil(MB / 7)).slice(0, MB));
    check('cutting icons out of a hostile 20 MB file is fast', Date.now() - t3 < 500, `${Date.now() - t3} ms`);
  }

  // ---- held downloads left in the temp folder: only this profile's, and only older than this run
  {
    const tmp = path.join(root, 'tmp');
    const ud = path.join(root, 'ud');
    const other = path.join(root, 'ud-other');
    const tag = (u) => crypto.createHash('sha1').update(u).digest('hex').slice(0, 8);
    fs.mkdirSync(tmp);
    const make = (name, ageMs) => {
      const d = path.join(tmp, name);
      fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'setup.exe'), 'MZ');
      const past = new Date(Date.now() - ageMs);
      fs.utimesSync(d, past, past);
      return d;
    };
    const runAge = process.uptime() * 1000 + 3600 * 1000;
    const ownOld = make(`lumen-download-${tag(ud)}-AAAAAA`, runAge);
    const ownNew = make(`lumen-download-${tag(ud)}-BBBBBB`, 0);
    const otherOld = make(`lumen-download-${tag(other)}-CCCCCC`, 3 * 24 * 3600 * 1000);
    const legacyRecent = make('lumen-download-DDDDDD', runAge);
    const legacyDay = make('lumen-download-EEEEEE', 2 * 24 * 3600 * 1000);
    const unrelated = make('keep-me', 3 * 24 * 3600 * 1000);
    const app = { getPath: (k) => (k === 'temp' ? tmp : ud) };
    const dl = DL.createDownloads({ app, session: {}, dialog: {}, shell: {}, win: () => null, ui: () => null, downloadDir: () => tmp, askWhereToSave: () => false });
    await dl.sweepHeld();
    check('this profile\'s old held folder is removed', !fs.existsSync(ownOld));
    check('a folder made by this run stays', fs.existsSync(ownNew));
    check('another profile\'s folder stays, however old', fs.existsSync(otherOld));
    check('an untagged folder under a day old stays', fs.existsSync(legacyRecent));
    check('an untagged folder over a day old is removed', !fs.existsSync(legacyDay));
    check('an unrelated folder stays', fs.existsSync(unrelated));
    const src = fs.readFileSync(path.join(__dirname, '../../src/features/downloads.js'), 'utf8');
    check('the sweep is deferred and asynchronous', /setTimeout\(\(\) => \{ sweepHeld\(\); \}/.test(src) && /await fsp\.readdir\(tmp\)/.test(src) && !/readdirSync\(tmp\)/.test(src));
    check('held folders are created with the profile tag', /mkdtempSync\(path\.join\(deps\.app\.getPath\('temp'\), `\$\{HELD_PREFIX\}\$\{profileTag\(\)\}-`\)\)/.test(src));
  }

  // ---- OpenRouter callback
  {
    const req = (url, host = '127.0.0.1:5555', method = 'GET') => ({ url, method, headers: { host } });
    check('the right path, state and host give the code', SI.openRouterCode(req('/callback/abc?code=c1'), 'abc', 5555) === 'c1');
    check('a wrong state is ignored', SI.openRouterCode(req('/callback/zzz?code=c1'), 'abc', 5555) === null);
    check('a bare /x?code= is ignored', SI.openRouterCode(req('/x?code=junk'), 'abc', 5555) === null && SI.openRouterCode(req('/callback?code=junk'), 'abc', 5555) === null);
    check('a foreign Host header is ignored', SI.openRouterCode(req('/callback/abc?code=c1', 'evil.example:5555'), 'abc', 5555) === null);
    check('no code is ignored', SI.openRouterCode(req('/callback/abc'), 'abc', 5555) === null);
    check('a POST is ignored', SI.openRouterCode(req('/callback/abc?code=c1', '127.0.0.1:5555', 'POST'), 'abc', 5555) === null);
  }

  // ---- atomic text writes
  const dir = path.join(root, 'atomic');
  fs.mkdirSync(dir);
  const f = path.join(dir, 'store.json');
  SF.writeTextAtomic(f, '{"a":1}');
  SF.writeTextAtomic(f, '{"a":2}');
  check('sync write lands and keeps the last good file as .bak', fs.readFileSync(f, 'utf8') === '{"a":2}' && fs.readFileSync(`${f}.bak`, 'utf8') === '{"a":1}');
  await SF.writeTextAtomicAsync(f, '{"a":3}');
  check('async write lands and keeps .bak', fs.readFileSync(f, 'utf8') === '{"a":3}' && fs.readFileSync(`${f}.bak`, 'utf8') === '{"a":2}');
  fs.writeFileSync(f, 'garbage');
  SF.writeTextAtomic(f, '{"a":4}');
  check('a corrupt file never replaces a good .bak', fs.readFileSync(`${f}.bak`, 'utf8') === '{"a":2}');
  {
    // The rename is refused (a scanner has the file open): the data is written straight over it, and no temp file is left.
    const realRename = fs.renameSync;
    const realRenameAsync = fs.promises.rename;
    let refused = 0;
    fs.renameSync = () => { refused++; throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); };
    fs.promises.rename = async () => { refused++; throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); };
    try {
      SF.writeTextAtomic(f, '{"a":5}');
      const syncOk = fs.readFileSync(f, 'utf8') === '{"a":5}';
      await SF.writeTextAtomicAsync(f, '{"a":6}');
      check('when the rename is refused the data is still written', syncOk && fs.readFileSync(f, 'utf8') === '{"a":6}' && refused === 2, refused);
    } finally { fs.renameSync = realRename; fs.promises.rename = realRenameAsync; }
    check('no temp file is left after the fallback', fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')).length === 0, fs.readdirSync(dir));
  }
  const blocked = path.join(dir, 'blocked');
  fs.writeFileSync(blocked, 'x'); // a file where a folder is needed: the write must fail and leave nothing behind
  let threw = false;
  try { SF.writeTextAtomic(path.join(blocked, 'sub', 's.json'), '{}'); } catch { threw = true; }
  let threwAsync = false;
  try { await SF.writeTextAtomicAsync(path.join(blocked, 'sub', 's.json'), '{}'); } catch { threwAsync = true; }
  check('a failed write throws, sync and async', threw && threwAsync);
  check('no temp file is left after a failure', fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')).length === 0);
  for (const n of ['automations', 'macros', 'background-agents', 'mcp-client', 'files-store']) {
    const text = fs.readFileSync(path.join(__dirname, '../../src/features', `${n}.js`), 'utf8');
    check(`${n}.js writes through the atomic helper`, /writeTextAtomic(Async)?\(/.test(text) && !/renameSync\(tmp|rename\(tmp/.test(text));
  }

  // ---- the .bak is read back when the main file is broken
  {
    const g = path.join(root, 'recover.json');
    fs.writeFileSync(g, '{"servers":[1]}');
    fs.writeFileSync(`${g}.bak`, '{"servers":[2]}');
    fs.writeFileSync(g, '{"servers":[3'); // cut off mid-write
    const r = SF.readStoreFile(g);
    check('a store file that will not parse is read from its .bak', r.data && r.data.servers[0] === 2 && r.restored === true, JSON.stringify(r));
    check('a copy of the broken file is kept', fs.readdirSync(root).some((n) => n.startsWith('recover.json.corrupt-')));
    const h = path.join(root, 'nobak.json');
    fs.writeFileSync(h, '{"x"');
    const r2 = SF.readStoreFile(h);
    check('with no .bak the old behaviour stays (failed, nothing returned)', r2.failed === true && !r2.data);
    const r3 = SF.readStoreFile(path.join(root, 'absent.json'));
    check('a missing file is still just missing', r3.missing === true);
    const k = path.join(root, 'decrypt.json');
    fs.writeFileSync(`${k}.bak`, JSON.stringify({ enc: 'ok:{"v":1}' }));
    fs.writeFileSync(k, 'not json');
    check('a store can opt out of the backup (the send log fails closed)', SF.readStoreFile(g, undefined, { backup: false }).failed === true);
    const r4 = SF.readStoreFile(k, (text) => { const o = JSON.parse(text); if (!String(o.enc).startsWith('ok:')) throw new Error('bad'); return JSON.parse(o.enc.slice(3)); });
    check('the same parse function reads the .bak', r4.data && r4.data.v === 1);

    // files-store: the encrypted list
    const fp = path.join(root, 'files-store.json');
    const enc = (t) => `E:${t}`;
    const dec = (t) => { if (!t.startsWith('E:')) throw new Error('bad'); return t.slice(2); };
    const target = path.join(root, 'some-file.txt');
    const a = FS_STORE.create({ file: fp, encrypt: enc, decrypt: dec });
    a.pin(target);
    await a.flush();
    const b = FS_STORE.create({ file: fp, encrypt: enc, decrypt: dec });
    b.pin(path.join(root, 'other-file.txt'));
    await b.flush(); // the second write keeps the first as .bak
    fs.writeFileSync(fp, '{"enc": "cut off');
    const c = FS_STORE.create({ file: fp, encrypt: enc, decrypt: dec });
    await c.load();
    check('the files list loads from its .bak when the main file is broken', fs.existsSync(`${fp}.bak`) && c.all().some((e) => e.path === target) && !c.all().some((e) => e.path.endsWith('other-file.txt')), JSON.stringify(c.all()).slice(0, 200));
  }

  fs.rmSync(root, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
})();
