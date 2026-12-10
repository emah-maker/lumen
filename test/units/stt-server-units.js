// The resident speech server's manager (src/ai/stt-server.js), pure Node against a stand-in server (a real process on a real
// loopback port: test/helpers/fake-whisper-server.js, no whisper.cpp, no download): it starts on first use and waits until the
// model is loaded, parallel callers share one process, a crash is retried once and then reported, a program that cannot start
// is reported with its own words and quickly, it stops after the last recording and not during one, a leftover process from a
// crash is ended only when its id still names whisper-server.exe, everything it sends is on 127.0.0.1, and the first start of a new
// download gets the longer time a Mac needs to set the engine up (then the usual limit, once a start got through).
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const S = require('../../src/ai/stt-server');

let failures = 0;
const check = (label, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 500)}`}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FAKE = path.join(__dirname, '..', 'helpers', 'fake-whisper-server.js');
const pcm = (ms) => Buffer.alloc(Math.round(16 * ms) * 2);

// A stand-in for tasklist.exe: prints `output` and exits.
const tasklist = (output) => () => {
  const { EventEmitter } = require('events');
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.kill = () => {};
  setImmediate(() => { child.stdout.emit('data', Buffer.from(output)); child.emit('close', 0); });
  return child;
};

// The stand-in's folder (the warm-start marker is written next to the program): already warm unless a test says otherwise.
const EXE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-stt-server-exe-'));
fs.writeFileSync(path.join(EXE_DIR, S.WARM_FILE), '');

// A manager whose "whisper-server.exe" is the stand-in; `env` sets its behaviour, `spawns` records every start.
function make(over = {}) {
  const spawns = [];
  const children = [];
  const files = { exe: path.join(over.exeDir || EXE_DIR, 'whisper-server.exe'), model: 'ggml-base.en-q5_1.bin', lang: 'en', threads: 4 };
  const mgr = S.createSttServer({
    prepare: over.prepare || (async () => files),
    spawnImpl: (exe, args, opts) => {
      if (/tasklist/i.test(exe)) return tasklist(over.tasklist || '')(exe, args, opts);
      spawns.push({ exe, args, opts });
      const child = cp.spawn(process.execPath, [FAKE, ...args], { stdio: opts.stdio, windowsHide: true, env: { ...process.env, ...(over.env || {}) } });
      children.push(child);
      return child;
    },
    idleMs: over.idleMs ?? 60000, startTimeoutMs: over.startTimeoutMs ?? 10000, firstStartTimeoutMs: over.firstStartTimeoutMs, requestTimeoutMs: over.requestTimeoutMs ?? 5000,
    pidFile: over.pidFile || null, platform: over.platform, kill: over.kill,
  });
  return { mgr, spawns, children };
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-stt-server-units-'));
  const all = [];
  const track = (m) => { all.push(m); return m; };
  try {
    // ---- start, health wait, one request
    {
      const m = track(make());
      const t0 = Date.now();
      const res = await m.mgr.transcribe(pcm(1200), { locale: 'en-US', prompt: 'Hello there' });
      check('the first request starts the server, waits for the model to load, and returns the words (tags dropped, one line)', res.text && /^heard \d+ bytes in en\/en prompt=Hello there /.test(res.text) && !/BLANK/.test(res.text), JSON.stringify(res));
      check('the request is the audio as a WAV (44-byte header + PCM)', new RegExp(`heard ${44 + pcm(1200).length} bytes`).test(res.text), res.text);
      check('it waited for the model: not answered before the load time', Date.now() - t0 >= 100, `${Date.now() - t0} ms`);
      const a = m.spawns[0].args;
      check('the program gets the model, language, threads, loopback address and a free port', a.join(' ').startsWith('-m ggml-base.en-q5_1.bin -l en -t 4 --host 127.0.0.1 --port ') && Number(a[a.indexOf('--port') + 1]) > 1023, a.join(' '));
      check('only on 127.0.0.1, with speech suppression on and no temperature fallback', a.includes('-sns') && a.includes('-nf') && a[a.indexOf('--host') + 1] === '127.0.0.1');
      check('the request fields: JSON, no timestamps, greedy, language, prompt', ['language', 'no_timestamps', 'prompt', 'response_format', 'suppress_nst', 'temperature', 'temperature_inc'].every((k) => new RegExp(`fields=[^ ]*${k}`).test(res.text)), res.text);
      check('the child has no console window and its output is drained', m.spawns[0].opts.windowsHide === true && m.spawns[0].opts.stdio[1] === 'ignore' && m.spawns[0].opts.stdio[2] === 'pipe', JSON.stringify(m.spawns[0].opts));
      const two = await m.mgr.transcribe(pcm(500), { locale: 'en-US' });
      check('the second request reuses the running server', m.spawns.length === 1 && /pid=\d+/.exec(two.text)[0] === /pid=\d+/.exec(res.text)[0], JSON.stringify(m.spawns.length));
      m.mgr.stop();
      await sleep(100);
      check('stop() ends the process', m.children[0].exitCode !== null || m.children[0].killed, 'still running');
    }

    // ---- parallel callers share one start
    {
      const m = track(make());
      const results = await Promise.all([1, 2, 3].map(() => m.mgr.transcribe(pcm(300), { locale: 'en' })));
      check('three requests at once start one server', m.spawns.length === 1 && results.every((r) => r.text), JSON.stringify({ spawns: m.spawns.length, results }));
      m.mgr.stop();
    }

    // ---- the language changes: a new server for it
    {
      const files = { en: { exe: path.join(EXE_DIR, 'x'), model: 'ggml-base.en-q5_1.bin', lang: 'en', threads: 2 }, fr: { exe: path.join(EXE_DIR, 'x'), model: 'ggml-base-q5_1.bin', lang: 'fr', threads: 2 } };
      const m = track(make({ prepare: async (locale) => files[String(locale).slice(0, 2)] }));
      const a = await m.mgr.transcribe(pcm(300), { locale: 'en-US' });
      const b = await m.mgr.transcribe(pcm(300), { locale: 'fr-FR' });
      check('a different language restarts the server with that language', m.spawns.length === 2 && /en\/en/.test(a.text) && /fr\/fr/.test(b.text), JSON.stringify({ a, b }));
      m.mgr.stop();
    }

    // ---- failures
    {
      const m = track(make({ prepare: async () => { throw Object.assign(new Error('HTTP 503'), { key: 'dictation.error.localDownload' }); } }));
      const res = await m.mgr.transcribe(pcm(300), { locale: 'en' });
      check('a download that failed is reported as that, and nothing is started', res.error?.key === 'dictation.error.localDownload' && res.error.params.detail === 'HTTP 503' && !m.spawns.length, JSON.stringify(res));
    }
    {
      const m = track(make({ env: { FAKE_EXIT_UNLESS_NO_GPU: '1' } }));
      const res = await m.mgr.transcribe(pcm(300), { locale: 'en' });
      check('a program that stops while starting is tried once more on the processor only (-ng), and then works', Boolean(res.text) && m.spawns.length === 2 && !m.spawns[0].args.includes('-ng') && m.spawns[1].args.includes('-ng'), JSON.stringify({ res, spawns: m.spawns.map((x) => x.args.includes('-ng')) }));
      m.mgr.stop();
    }
    {
      const m = track(make({ env: { FAKE_EXIT_AT_START: '1' } }));
      const t0 = Date.now();
      const res = await m.mgr.transcribe(pcm(300), { locale: 'en' });
      check('a program that cannot start (a bad model) is reported with its own last line, at once', res.error?.key === 'dictation.error.localRun' && /failed to initialize whisper context/.test(res.error.params.detail) && Date.now() - t0 < 4000, JSON.stringify({ res, ms: Date.now() - t0 }));
    }
    {
      const m = track(make({ env: { FAKE_NEVER_READY: '1' }, startTimeoutMs: 500 }));
      const res = await m.mgr.transcribe(pcm(300), { locale: 'en' });
      await sleep(150);
      check('a program that never gets ready is given up on and ended', res.error?.key === 'dictation.error.localRun' && /took too long/.test(res.error.params.detail) && (m.children[0].exitCode !== null || m.children[0].killed), JSON.stringify(res));
    }
    // ---- the first start of a new download (a Mac sets the engine up then: minutes, once)
    {
      const cold = fs.mkdtempSync(path.join(tmp, 'cold-'));
      const m = track(make({ exeDir: cold, env: { FAKE_LOAD_MS: '900' }, startTimeoutMs: 300, firstStartTimeoutMs: 5000 }));
      const res = await m.mgr.transcribe(pcm(300), { locale: 'en' });
      check('the first start may take longer than the usual limit, and is not stopped part way', Boolean(res.text) && m.spawns.length === 1, JSON.stringify({ res, spawns: m.spawns.length }));
      check('…and the program\'s folder records that it got through once', fs.existsSync(path.join(cold, S.WARM_FILE)));
      m.mgr.stop();
      const again = track(make({ exeDir: cold, env: { FAKE_LOAD_MS: '900' }, startTimeoutMs: 300, firstStartTimeoutMs: 5000 }));
      const res2 = await again.mgr.transcribe(pcm(300), { locale: 'en' });
      check('later starts have the usual limit again', res2.error?.key === 'dictation.error.localRun' && /took too long/.test(res2.error.params.detail), JSON.stringify(res2));
    }
    {
      const cold = fs.mkdtempSync(path.join(tmp, 'cold-'));
      const m = track(make({ exeDir: cold, env: { FAKE_NEVER_READY: '1' }, startTimeoutMs: 100, firstStartTimeoutMs: 600 }));
      const t0 = Date.now();
      const res = await m.mgr.transcribe(pcm(300), { locale: 'en' });
      const ms = Date.now() - t0;
      check('a first start that never gets ready is still given up on, at the longer limit', /took too long/.test(res.error?.params?.detail || '') && ms >= 550 && !fs.existsSync(path.join(cold, S.WARM_FILE)), JSON.stringify({ res, ms }));
      check('the default first-start limit allows minutes (a busy Mac took about two)', S.FIRST_START_TIMEOUT_MS >= 180000);
    }
    {
      const marker = path.join(tmp, 'crashed-once');
      const m = track(make({ env: { FAKE_CRASH_ONCE: marker } }));
      const res = await m.mgr.transcribe(pcm(300), { locale: 'en' });
      check('a server that dies on a request is started again and the request answered (once)', Boolean(res.text) && m.spawns.length === 2, JSON.stringify({ res, spawns: m.spawns.length }));
      m.mgr.stop();
    }

    // ---- idle: stopped after the last recording, never during one
    {
      const m = track(make({ idleMs: 250 }));
      m.mgr.hold();
      await m.mgr.transcribe(pcm(300), { locale: 'en' });
      await sleep(500);
      check('while a recording holds it, the server is not stopped', m.mgr.running() === true);
      m.mgr.release();
      await sleep(600);
      check('a little after the last recording ends, it is stopped (no process, no memory left)', m.mgr.running() === false && (m.children[0].exitCode !== null || m.children[0].killed), `running ${m.mgr.running()}`);
      const again = await m.mgr.transcribe(pcm(300), { locale: 'en' });
      check('the next recording starts a fresh one', Boolean(again.text) && m.spawns.length === 2, JSON.stringify({ again, spawns: m.spawns.length }));
      m.mgr.stop();
    }

    // ---- the pid file and leftover processes
    {
      const pidFile = path.join(tmp, 'sub', 'whisper-server.pid');
      const m = track(make({ pidFile }));
      await m.mgr.transcribe(pcm(300), { locale: 'en' });
      check('the process id is written while it runs', Number(fs.readFileSync(pidFile, 'utf8')) === m.children[0].pid, fs.existsSync(pidFile) ? fs.readFileSync(pidFile, 'utf8') : 'no file');
      m.mgr.stop();
      check('and removed when it stops', !fs.existsSync(pidFile));
    }
    {
      const pidFile = path.join(tmp, 'orphan.pid');
      for (const [label, output, expected] of [
        ['a leftover whisper-server.exe is ended', '"whisper-server.exe","4321","Console","1","210,000 K"\r\n', [4321]],
        ['an id that now belongs to another program is left alone', '"chrome.exe","4321","Console","1","210,000 K"\r\n', []],
        ['an id with no process at all is left alone', 'INFO: No tasks are running which match the specified criteria.\r\n', []],
      ]) {
        fs.writeFileSync(pidFile, '4321');
        const killed = [];
        await S.endOrphan(pidFile, { spawnImpl: tasklist(output), platform: 'win32', kill: (pid) => killed.push(pid) });
        check(`orphan sweep: ${label}`, JSON.stringify(killed) === JSON.stringify(expected) && !fs.existsSync(pidFile), JSON.stringify({ killed }));
      }
      // macOS and Linux ask ps, not tasklist: the process's program path must still name whisper-server.
      for (const [label, output, expected] of [
        ['macOS: a leftover whisper-server is ended', '/Users/me/Library/Application Support/Lumen/speech-to-text/whisper-b5454/whisper-server\n', [4321]],
        ['macOS: an id that now belongs to another program is left alone', '/Applications/Safari.app/Contents/MacOS/Safari\n', []],
        ['macOS: an id with no process (ps prints nothing) is left alone', '', []],
      ]) {
        fs.writeFileSync(pidFile, '4321');
        const killed = [];
        const asked = [];
        await S.endOrphan(pidFile, { spawnImpl: (exe, args) => { asked.push([exe, ...args].join(' ')); return tasklist(output)(); }, platform: 'darwin', kill: (pid) => killed.push(pid) });
        check(`orphan sweep: ${label}`, JSON.stringify(killed) === JSON.stringify(expected) && asked[0] === '/bin/ps -p 4321 -o comm=' && !fs.existsSync(pidFile), JSON.stringify({ killed, asked }));
      }
      check('orphan sweep: no pid file, nothing to do', (await S.endOrphan(path.join(tmp, 'none.pid'), { spawnImpl: () => { throw new Error('x'); }, platform: 'win32' })) === undefined);
      const pidFile2 = path.join(tmp, 'first-use.pid');
      fs.writeFileSync(pidFile2, '999999');
      const killed2 = [];
      const m = track(make({ pidFile: pidFile2, platform: 'win32', kill: (pid) => killed2.push(pid), tasklist: '"whisper-server.exe","999999","Console","1","9 K"\r\n' }));
      await m.mgr.transcribe(pcm(300), { locale: 'en' });
      check('the first start ends a leftover server named by the pid file, then writes its own id', JSON.stringify(killed2) === '[999999]' && Number(fs.readFileSync(pidFile2, 'utf8')) === m.children[0].pid, JSON.stringify({ killed2, file: fs.readFileSync(pidFile2, 'utf8') }));
      m.mgr.stop();
    }

    // ---- the helpers
    {
      const w = S.wavFromPcm(Buffer.alloc(3200));
      check('WAV: RIFF/WAVE header, 16 kHz mono 16-bit, the data size', w.toString('ascii', 0, 4) === 'RIFF' && w.toString('ascii', 8, 12) === 'WAVE' && w.readUInt32LE(24) === 16000 && w.readUInt16LE(22) === 1 && w.readUInt16LE(34) === 16 && w.readUInt32LE(40) === 3200 && w.length === 3244);
      check('transcript clean-up: tags dropped, whitespace squeezed', S.cleanText(' [BLANK_AUDIO]\n Hello   there (music) *laughs* friend.\n') === 'Hello there friend.' && S.cleanText(null) === '');
      const body = S.multipartBody({ a: '1' }, { name: 'speech.wav', type: 'audio/wav', data: Buffer.from('DATA') }, 'B');
      check('multipart body: fields, then the file, closed', body.toString().includes('name="a"\r\n\r\n1\r\n') && body.toString().includes('filename="speech.wav"') && body.toString().endsWith('--B--\r\n'));
      check('the server address is loopback only', S.HOST === '127.0.0.1');
      const port = await S.freePort();
      check('a free port is found', Number.isInteger(port) && port > 1023);
    }
  } catch (err) {
    failures++;
    console.log(`FAIL  stt-server suite threw  -> ${err?.stack || err}`);
  } finally {
    for (const m of all) { try { m.mgr.stop(); } catch { /* gone */ } for (const c of m.children) { try { c.kill(); } catch { /* gone */ } } }
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(EXE_DIR, { recursive: true, force: true });
  }
  console.log(`\nstt-server-units: ${failures ? `${failures} failed` : 'all passed'}`);
  process.exit(failures ? 1 : 0);
})();
