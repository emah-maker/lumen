// A resident whisper.cpp server for live voice input (ai/live-stt.js): whisper-server.exe, from the same pinned download as the
// one-shot program (ai/local-stt.js), started on a free loopback port the first time the mic is pressed. The model is loaded
// once and stays in memory while the user dictates, so each phrase costs only the recognition itself (a one-shot program
// loads the model again every time). It is stopped a little after the last recording ends and when Lumen quits, so nothing
// stays running or holds memory between uses. Audio goes to 127.0.0.1 and nowhere else.
//
// A crash can leave the program running (neither Windows nor macOS ends a child with its parent), so its process id is written to a
// file and the next start ends a leftover one first, after checking the id still belongs to whisper-server.
//
// Plain Node: spawn, the port, the HTTP call and the folders are injected, so test/units/stt-server-units.js runs it against a
// small stand-in server (a real process on a real port) without whisper.cpp.
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');

const HEALTH_POLL_MS = 80;
const START_TIMEOUT_MS = 40000; // the model loads in about a second; the rest is a slow disk or a busy machine
// The first start of a newly downloaded program is far slower on a Mac: the speech engine's first set-up there took about two minutes on a busy
// 8 GB Apple-silicon Mac (two seconds on every later start, GPU or not). Stopping it part way means the next try starts from nothing again, so
// voice input would never work: the first start may take this long, and WARM_FILE next to the program records that it got through once.
const FIRST_START_TIMEOUT_MS = 240000;
const WARM_FILE = 'lumen-server-warm';
const REQUEST_TIMEOUT_MS = 30000;
const IDLE_MS = 90000; // stopped this long after the last recording ended
const HOST = '127.0.0.1';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const short = (err) => String(err?.message || err || '').slice(0, 120);
const fail = (key, params = {}) => ({ error: { key, params } });

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, HOST, () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

// One HTTP call to the server: { port, path, method?, headers?, body?, timeoutMs } -> { status, text }.
function httpCall({ port, path: urlPath, method = 'GET', headers = {}, body = null, timeoutMs = REQUEST_TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: HOST, port, path: urlPath, method, headers: body ? { ...headers, 'content-length': body.length } : headers, agent: false }, (res) => {
      const parts = [];
      res.on('data', (d) => parts.push(d));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(parts).toString('utf8') }));
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('the speech server did not answer in time')));
    req.on('error', reject);
    req.end(body || undefined);
  });
}

// A multipart/form-data body (the server reads every field as a part): fields, then the audio file.
function multipartBody(fields, file, boundary) {
  const parts = [];
  for (const [name, value] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`));
  parts.push(file.data);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return Buffer.concat(parts);
}

// 16 kHz mono 16-bit PCM -> a WAV file's bytes.
function wavFromPcm(pcm, rate = 16000) {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

// The server's JSON answer -> the words: one line, without the [BLANK_AUDIO] / (music) / [Applause] tags it adds.
function cleanText(out) {
  return String(out || '')
    .replace(/\[[^\]\n]{0,40}\]|\((?:[^)\n]{0,40})\)|\*[^*\n]{0,40}\*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// A leftover whisper-server from a run that never stopped it (a crash, a kill): ended if the id still names that program
// (asked of tasklist on Windows, ps on macOS and Linux).
async function endOrphan(pidFile, { spawnImpl, platform = process.platform, kill = (pid) => process.kill(pid) }) {
  let pid;
  try { pid = parseInt(fs.readFileSync(pidFile, 'utf8'), 10); } catch { return; }
  try { fs.rmSync(pidFile, { force: true }); } catch { /* gone */ }
  if (!(pid > 0)) return;
  const [tool, toolArgs] = platform === 'win32'
    ? [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tasklist.exe'), ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']]
    : ['/bin/ps', ['-p', String(pid), '-o', 'comm=']];
  const out = await new Promise((resolve) => {
    let text = '';
    let child;
    try { child = spawnImpl(tool, toolArgs, { stdio: ['ignore', 'pipe', 'ignore'] }); } catch { resolve(''); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } resolve(text); }, 5000);
    child.stdout?.on('data', (d) => { text += d; });
    child.on('error', () => { clearTimeout(timer); resolve(''); });
    child.on('close', () => { clearTimeout(timer); resolve(text); });
  });
  if (/whisper-server(\.exe)?\b/i.test(out)) { try { kill(pid); } catch { /* already gone */ } }
}

// deps: { prepare(locale) -> Promise<{ exe, model, lang, threads }> (downloads what is missing; rejects with err.key set for a message),
//         spawnImpl, port?() -> Promise<number>, request?, idleMs?, startTimeoutMs?, firstStartTimeoutMs?, requestTimeoutMs?, pidFile?, platform?, kill? }
function createSttServer({
  prepare, spawnImpl = (...a) => require('./cli-utils').spawn(...a), port = freePort, request = httpCall,
  idleMs = IDLE_MS, startTimeoutMs = START_TIMEOUT_MS, firstStartTimeoutMs = FIRST_START_TIMEOUT_MS, requestTimeoutMs = REQUEST_TIMEOUT_MS, pidFile = null, platform = process.platform, kill,
}) {
  let proc = null; // { child, port, locale, lang, exited } while running
  let starting = null; // { locale, promise } while starting
  let holds = 0; // recordings using it
  let idleTimer = null;
  let swept = false;

  const writePid = (child) => { if (pidFile && child.pid) { try { fs.mkdirSync(path.dirname(pidFile), { recursive: true }); fs.writeFileSync(pidFile, String(child.pid)); } catch { /* the sweep is best effort */ } } };
  const clearPid = () => { if (pidFile) { try { fs.rmSync(pidFile, { force: true }); } catch { /* gone */ } } };

  function stop() {
    clearTimeout(idleTimer);
    const p = proc;
    proc = null;
    if (!p) return;
    p.exited = true;
    try { p.child.kill(); } catch { /* already gone */ }
    clearPid();
  }

  // noGpu: the second try after a program that stopped while starting (a graphics driver it could not use): on the processor only.
  async function boot(locale, noGpu = false) {
    if (!swept && pidFile) { swept = true; await endOrphan(pidFile, { spawnImpl, platform, kill }); }
    const files = await prepare(locale);
    const where = await port();
    const child = spawnImpl(files.exe, ['-m', files.model, '-l', files.lang, '-t', String(files.threads), '--host', HOST, '--port', String(where), '-sns', '-nf', '-bo', '1', ...(noGpu ? ['-ng'] : [])],
      { cwd: path.dirname(files.exe), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    const p = { child, port: where, locale, lang: files.lang, exited: false };
    try { if (child.pid) require('os').setPriority(child.pid, require('os').constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* the program runs at normal priority */ } // (recognition uses several cores: the window stays smooth while it works)
    let errTail = '';
    child.stderr?.on('data', (d) => { errTail = (errTail + d).slice(-1500); }); // (always drained: a full pipe would stall the program)
    child.on('error', (err) => { errTail = short(err); p.exited = true; });
    child.on('close', (code) => { p.exited = true; p.code = code; if (proc === p) { proc = null; clearPid(); } });
    writePid(child);
    const warmFile = path.join(path.dirname(files.exe), WARM_FILE);
    const end = Date.now() + (fs.existsSync(warmFile) ? startTimeoutMs : Math.max(startTimeoutMs, firstStartTimeoutMs)); // (the first start of this download may take minutes)
    for (;;) {
      if (p.exited) { clearPid(); throw Object.assign(new Error(short(errTail.trim().split(/\r?\n/).pop() || `the speech server stopped (${p.code ?? 'no code'})`)), { retryNoGpu: !noGpu }); }
      try { const res = await request({ port: where, path: '/health', timeoutMs: 2000 }); if (res.status === 200) break; } catch { /* not listening yet */ }
      if (Date.now() > end) { p.exited = true; try { child.kill(); } catch { /* gone */ } clearPid(); throw new Error('the speech server took too long to start'); }
      await sleep(HEALTH_POLL_MS);
    }
    try { fs.writeFileSync(warmFile, ''); } catch { /* the next start waits the longer time again */ }
    proc = p;
    return p;
  }

  // The running server for this locale (starting it, and downloading what it needs, when it isn't): parallel callers share one start.
  function ensure(locale) {
    clearTimeout(idleTimer);
    if (proc && !proc.exited && proc.locale === locale) return Promise.resolve(proc);
    if (proc && proc.locale !== locale) stop(); // (the language changed)
    if (starting && starting.locale === locale) return starting.promise;
    const promise = boot(locale).catch((err) => (err?.retryNoGpu ? boot(locale, true) : Promise.reject(err))).finally(() => { if (starting?.promise === promise) starting = null; });
    starting = { locale, promise };
    return promise;
  }

  const armIdle = () => { clearTimeout(idleTimer); idleTimer = setTimeout(() => { if (!holds) stop(); }, idleMs); idleTimer.unref?.(); };

  // PCM (16 kHz mono 16-bit) -> { text } or { error: { key, params } }. Never throws.
  async function transcribe(pcm, { locale, prompt = '' } = {}) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let p;
      try { p = await ensure(locale); } catch (err) { return fail(err?.key || 'dictation.error.localRun', { detail: short(err) }); }
      const boundary = `----lumen${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`;
      const fields = { response_format: 'json', temperature: '0.0', temperature_inc: '0.0', no_timestamps: 'true', suppress_nst: 'true', language: p.lang };
      if (prompt) fields.prompt = prompt;
      const body = multipartBody(fields, { name: 'speech.wav', type: 'audio/wav', data: wavFromPcm(pcm) }, boundary);
      let res;
      try {
        res = await request({ port: p.port, path: '/inference', method: 'POST', headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, body, timeoutMs: requestTimeoutMs });
      } catch (err) {
        const died = p.exited || /ECONNRESET|ECONNREFUSED|EPIPE|socket hang up/i.test(String(err?.code || err?.message));
        if (proc === p) stop(); // (it died or hung: the next call starts a fresh one)
        if (attempt === 0 && died) continue; // (once: a program that keeps dying is reported, not restarted forever)
        return fail('dictation.error.localRun', { detail: short(err) });
      }
      let json;
      try { json = JSON.parse(res.text); } catch { json = null; }
      if (res.status !== 200 || typeof json?.text !== 'string') return fail('dictation.error.localRun', { detail: short(json?.error || `HTTP ${res.status}`) });
      return { text: cleanText(json.text) };
    }
    return fail('dictation.error.localRun', { detail: 'the speech server stopped' });
  }

  // The first start runs in the background (the mic was pressed): it is ready by the time the first phrase is.
  const warm = (locale) => ensure(locale);
  const hold = () => { holds++; clearTimeout(idleTimer); };
  const release = () => { holds = Math.max(0, holds - 1); if (!holds) armIdle(); };
  return { transcribe, warm, hold, release, stop, running: () => Boolean(proc && !proc.exited) };
}

module.exports = { createSttServer, wavFromPcm, multipartBody, cleanText, freePort, httpCall, endOrphan, HOST, IDLE_MS, WARM_FILE, FIRST_START_TIMEOUT_MS };
