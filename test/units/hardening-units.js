// Files, imports and stores: one shared list of code-running types, held downloads swept, bookmark import bounded,
// OpenRouter sign-in callback checked, user-data stores written atomically. Plain Node, no window.
const fs = require('fs');
const os = require('os');
const path = require('path');
const DL = require('../../src/features/downloads');
const FILES = require('../../src/features/files');
const AIF = require('../../src/features/ai-files');
const BH = require('../../src/features/bookmark-html');
const SI = require('../../src/features/ai-sign-ins');
const SF = require('../../src/settings/settings-file');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };

// ---- one list of code-running types
const mustBlock = ['exe', 'msi', 'msix', 'msixbundle', 'scf', 'diagcab', 'msc', 'jnlp', 'wsc', 'appinstaller', 'settingcontent-ms', 'appx', 'sct', 'ocx', 'ps1xml', 'mst', 'vb', 'sh', 'dmg', 'app', 'chm'];
check('files.js and ai-files.js share the download guard\'s list', FILES.RUNS_CODE === DL.RUNS_CODE);
check('every risky download type is a code-running type', [...DL.RUNS_CODE].filter((e) => DL.RISKY_TYPES.test(`.${e}`)).length >= 30 && mustBlock.every((e) => DL.RUNS_CODE.has(e)));
check('no file card offers Open for any of them', mustBlock.every((e) => !AIF.canOpenInSystem(e) && !AIF.canOpenInSystem(e.toUpperCase())), mustBlock.filter((e) => AIF.canOpenInSystem(e)));
check('a document still opens in the system', AIF.canOpenInSystem('docx') && AIF.canOpenInSystem('xlsx'));
{
  const risky = fs.readFileSync(path.join(__dirname, '../../src/features/downloads.js'), 'utf8').match(/RISKY_EXTS = '([^']+)'/)[1].split('|');
  check('every RISKY_TYPES extension is in RUNS_CODE', risky.every((e) => DL.RUNS_CODE.has(e) && DL.RISKY_TYPES.test(`.${e}`)));
}

// ---- bookmark import: bounded work on unclosed tags, capped count
{
  const n = 20000;
  const html = `<DL>${'<DT><A HREF="http://e.com/x">x'.repeat(n)}</DL>`;
  const t0 = Date.now();
  BH.parseNetscapeTree(html);
  const ms = Date.now() - t0;
  check(`${n} unclosed anchors parse in under 1.5 s`, ms < 1500, `${ms} ms`);
  const h3 = `<DL>${'<DT><H3>f'.repeat(n)}</DL>`;
  const t1 = Date.now();
  BH.parseNetscapeTree(h3);
  check(`${n} unclosed folder headings parse in under 1.5 s`, Date.now() - t1 < 1500, `${Date.now() - t1} ms`);
  let big = '<DL>';
  for (let i = 0; i < BH.MAX_IMPORT + 500; i++) big += `<DT><A HREF="http://e.com/${i}">t${i}</A>\n`;
  const r = BH.parseNetscapeTree(`${big}</DL>`);
  check('a file with more links than the cap keeps only the cap', r.list.length === BH.MAX_IMPORT, r.list.length);
  const ok = BH.parseNetscapeTree('<DL><DT><H3>Food</H3><DL><DT><A HREF="http://a.com/">A <b>b</b></A></DL></DL>');
  check('a normal file still parses', ok.list.length === 1 && ok.list[0].folder === 'Food' && ok.list[0].title === 'A b', JSON.stringify(ok));
}

// ---- held downloads left in the temp folder are swept at load
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-sweep-'));
  const old = path.join(tmp, 'lumen-download-OLD1');
  const other = path.join(tmp, 'keep-me');
  fs.mkdirSync(old); fs.mkdirSync(other);
  fs.writeFileSync(path.join(old, 'setup.exe'), 'MZ');
  const past = new Date(Date.now() - (process.uptime() + 3600) * 1000);
  fs.utimesSync(old, past, past);
  const fresh = path.join(tmp, 'lumen-download-NEW1'); // made after this process started: not swept
  fs.mkdirSync(fresh);
  const app = { getPath: (k) => (k === 'temp' ? tmp : path.join(tmp, 'ud')) };
  DL.createDownloads({ app, session: {}, dialog: {}, shell: {}, win: () => null, ui: () => null, downloadDir: () => tmp, askWhereToSave: () => false }).load();
  check('an old lumen-download folder is removed at load', !fs.existsSync(old));
  check('a folder made by this run and unrelated folders stay', fs.existsSync(fresh) && fs.existsSync(other));
  fs.rmSync(tmp, { recursive: true, force: true });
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

// ---- atomic text writes, and the stores use them
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-atomic-'));
  const f = path.join(dir, 'store.json');
  SF.writeTextAtomic(f, '{"a":1}');
  SF.writeTextAtomic(f, '{"a":2}');
  check('sync write lands and keeps the last good file as .bak', fs.readFileSync(f, 'utf8') === '{"a":2}' && fs.readFileSync(`${f}.bak`, 'utf8') === '{"a":1}');
  await SF.writeTextAtomicAsync(f, '{"a":3}');
  check('async write lands and keeps .bak', fs.readFileSync(f, 'utf8') === '{"a":3}' && fs.readFileSync(`${f}.bak`, 'utf8') === '{"a":2}');
  fs.writeFileSync(f, 'garbage');
  SF.writeTextAtomic(f, '{"a":4}');
  check('a corrupt file never replaces a good .bak', fs.readFileSync(`${f}.bak`, 'utf8') === '{"a":2}');
  const blocked = path.join(dir, 'blocked');
  fs.writeFileSync(blocked, 'x'); // a file where a folder is needed: the write must fail and leave nothing behind
  let threw = false;
  try { SF.writeTextAtomic(path.join(blocked, 'sub', 's.json'), '{}'); } catch { threw = true; }
  check('a failed write throws', threw);
  let threwAsync = false;
  try { await SF.writeTextAtomicAsync(path.join(blocked, 'sub', 's.json'), '{}'); } catch { threwAsync = true; }
  check('a failed async write throws', threwAsync);
  const left = fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'));
  check('no temp file is left behind', left.length === 0, left);
  for (const n of ['automations', 'macros', 'background-agents', 'mcp-client', 'files-store']) {
    const text = fs.readFileSync(path.join(__dirname, '../../src/features', `${n}.js`), 'utf8');
    check(`${n}.js writes through the atomic helper`, /writeTextAtomic(Async)?\(/.test(text) && !/renameSync\(tmp|rename\(tmp/.test(text));
  }
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
})();
