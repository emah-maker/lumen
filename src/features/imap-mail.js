// [email codes] A minimal IMAP reader that fetches a one-time sign-in code email from the user's own mailbox. It reads as little as it can:
// only INBOX, only messages whose sender matches the given terms and that arrived since the given time, at most a handful, each capped at
// 256 KB. It is read-only: INBOX is opened with EXAMINE (never SELECT) and bodies are fetched with BODY.PEEK, so nothing is ever marked read
// and nothing in the mailbox is changed. Nothing is kept: no files are written, nothing is logged, and the password is never put in an error.
// It has no dependencies: Node's built-in tls (certificate checks on, TLS 1.2 or newer) and a small MIME parser written here.
const tls = require('tls');

const MAX_BODY = 262144;       // bytes fetched per message
const MAX_TEXT = 200000;       // chars kept per text/html part
const MAX_BUFFER = 8 * 1024 * 1024;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function fail(code, message) { const e = new Error(message); e.code = code; return e; }

// ---------- config checks ----------
function checkConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') throw fail('protocol', 'Missing mail settings');
  const host = cfg.host;
  if (typeof host !== 'string' || !/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(host) || host.length > 253) throw fail('protocol', 'Invalid mail server name');
  const port = cfg.port == null ? 993 : Number(cfg.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw fail('protocol', 'Invalid mail server port');
  if (typeof cfg.user !== 'string' || typeof cfg.pass !== 'string' || !cfg.user || !cfg.pass) throw fail('auth', 'Missing mail login');
  if (/[\r\n\0]/.test(cfg.user) || /[\r\n\0]/.test(cfg.pass)) throw fail('auth', 'Mail login has an invalid character');
  return { host, port, user: cfg.user, pass: cfg.pass, timeoutMs: cfg.timeoutMs > 0 ? cfg.timeoutMs : 20000, connect: cfg.connect };
}

const quote = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

// ---------- response scanning ----------
// Finds the end of a tagged command's reply inside buf, stepping over {n} literals by byte count. Returns { end, tagged, raw } or null.
function scanReply(buf, tag) {
  let pos = 0, lineStart = 0, cont = false;
  for (;;) {
    const idx = buf.indexOf('\r\n', pos);
    if (idx < 0) return null;
    const line = buf.toString('latin1', pos, idx);
    const m = /\{(\d+)\+?\}$/.exec(line);
    if (m) {
      const end = idx + 2 + Number(m[1]);
      if (end > buf.length) return null;
      pos = end;
      cont = true;
      continue;
    }
    if (!cont) lineStart = pos;
    // lineStart is the start of the logical line this segment ends
    const logical = buf.toString('latin1', lineStart, Math.min(lineStart + tag.length + 8, idx));
    if (logical.startsWith(tag + ' ')) {
      const text = buf.toString('latin1', lineStart + tag.length + 1, idx);
      return { end: idx + 2, tagged: text, raw: buf.subarray(0, lineStart) };
    }
    pos = idx + 2;
    cont = false;
    lineStart = pos;
  }
}

function parseInternalDate(s) {
  const m = /^\s*(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})/.exec(s || '');
  if (!m) return NaN;
  const mon = MONTHS.findIndex((x) => x.toLowerCase() === m[2].toLowerCase());
  if (mon < 0) return NaN;
  const utc = Date.UTC(+m[3], mon, +m[1], +m[4], +m[5], +m[6]);
  const off = (+m[8] * 60 + +m[9]) * 60000 * (m[7] === '-' ? -1 : 1);
  return utc - off;
}

// Untagged FETCH items out of a reply: [{ uid, at, body: Buffer|null }]
function parseFetch(raw) {
  const items = [];
  let pos = 0, cur = null, cont = false;
  for (;;) {
    const idx = raw.indexOf('\r\n', pos);
    if (idx < 0) break;
    const line = raw.toString('latin1', pos, idx);
    const startsItem = !cont && /^\* \d+ FETCH/i.test(line);
    if (startsItem) { cur = { text: '', body: null }; items.push(cur); }
    else if (!cont) cur = null;
    const m = /\{(\d+)\+?\}$/.exec(line);
    if (cur) cur.text += line;
    if (m) {
      const start = idx + 2, n = Number(m[1]);
      if (cur && !cur.body) cur.body = raw.subarray(start, Math.min(start + n, raw.length));
      pos = start + n;
      cont = true;
      continue;
    }
    pos = idx + 2;
    cont = false;
  }
  return items.map((it) => {
    const u = /\bUID (\d+)/i.exec(it.text);
    const d = /INTERNALDATE "([^"]+)"/i.exec(it.text);
    return { uid: u ? Number(u[1]) : NaN, at: d ? parseInternalDate(d[1]) : NaN, body: it.body };
  }).filter((it) => Number.isFinite(it.uid) && it.body);
}

function parseSearch(raw) {
  const out = [];
  for (const line of raw.toString('latin1').split('\r\n')) {
    const m = /^\* SEARCH ?(.*)$/i.exec(line);
    if (m) for (const n of m[1].split(/\s+/)) if (/^\d+$/.test(n)) out.push(Number(n));
  }
  return out;
}

// ---------- connection ----------
class Session {
  constructor(sock, pass) {
    this.sock = sock;
    this.pass = pass;
    this.buf = Buffer.alloc(0);
    this.waiter = null;
    this.err = null;
    this.greeted = false;
    this.n = 0;
    sock.on('data', (d) => {
      this.buf = Buffer.concat([this.buf, d]);
      if (this.buf.length > MAX_BUFFER) return this.die(fail('protocol', 'Mail server sent too much data'));
      this.pump();
    });
    sock.on('error', (e) => this.die(fail(this.greeted ? 'protocol' : 'connect', `Could not reach the mail server (${this.scrub(e && (e.code || e.message) || 'error')})`)));
    sock.on('close', () => this.die(fail(this.greeted ? 'protocol' : 'connect', 'The mail server closed the connection')));
  }

  scrub(s) {
    let t = String(s);
    if (this.pass) for (const p of [this.pass, quote(this.pass).slice(1, -1)]) t = t.split(p).join('***');
    return t.replace(/[\r\n]+/g, ' ').slice(0, 160);
  }

  die(err) {
    if (!this.err) this.err = err;
    const w = this.waiter;
    this.waiter = null;
    if (w) w.reject(this.err);
  }

  pump() {
    const w = this.waiter;
    if (!w) return;
    const r = w.match(this.buf);
    if (!r) return;
    this.waiter = null;
    this.buf = this.buf.subarray(r.end);
    w.resolve(r.value);
  }

  wait(match) {
    if (this.err) return Promise.reject(this.err);
    return new Promise((resolve, reject) => {
      this.waiter = { match, resolve, reject };
      this.pump();
    });
  }

  async greeting() {
    const line = await this.wait((buf) => {
      const i = buf.indexOf('\r\n');
      return i < 0 ? null : { end: i + 2, value: buf.toString('latin1', 0, i) };
    });
    if (!/^\* OK\b/i.test(line)) throw fail('protocol', 'The mail server did not accept the connection');
    this.greeted = true;
  }

  // Sends one tagged command; resolves { raw } on OK, throws on NO/BAD. `label` is what the error calls it (never the arguments).
  async cmd(text, label, failCode = 'protocol', secret = false) {
    if (this.err) throw this.err;
    const tag = `a${++this.n}`;
    const reply = this.wait((buf) => {
      const r = scanReply(buf, tag);
      return r ? { end: r.end, value: r } : null;
    });
    reply.catch(() => {});
    this.sock.write(Buffer.concat([Buffer.from(`${tag} `, 'latin1'), Buffer.from(text, 'utf8'), Buffer.from('\r\n', 'latin1')]));
    const r = await reply;
    const m = /^(OK|NO|BAD)\b\s*(.*)$/i.exec(r.tagged);
    if (!m) throw fail('protocol', `Unexpected reply to ${label}`);
    if (m[1].toUpperCase() !== 'OK') {
      const why = secret ? '' : ` (${this.scrub(m[2])})`;
      throw fail(failCode, `${label} was refused${why}`);
    }
    return { raw: r.raw };
  }
}

function openSession(c) {
  const opts = { host: c.host, port: c.port, servername: c.host, minVersion: 'TLSv1.2' };
  const sock = typeof c.connect === 'function' ? c.connect(opts) : tls.connect(opts);
  return new Session(sock, c.pass);
}

// Runs fn(session) on a logged-in, INBOX-examined session under one overall timeout; always destroys the socket.
async function withInbox(cfg, fn) {
  const c = checkConfig(cfg);
  let session = null;
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const e = fail('timeout', 'The mail server took too long to answer');
      if (session) session.die(e);
      if (session && session.sock) session.sock.destroy();
      reject(e);
    }, c.timeoutMs);
  });
  timeout.catch(() => {});
  const work = (async () => {
    session = openSession(c);
    await session.greeting();
    await session.cmd(`LOGIN ${quote(c.user)} ${quote(c.pass)}`, 'Sign-in', 'auth', true);
    await session.cmd('EXAMINE INBOX', 'Opening the inbox');
    const out = await fn(session, c);
    try { await session.cmd('LOGOUT', 'Sign-out'); } catch { /* best effort */ }
    return out;
  })();
  work.catch(() => {});
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
    if (session && session.sock) { try { session.sock.destroy(); } catch { /* already gone */ } }
  }
}

async function verify(cfg) {
  try {
    await withInbox(cfg, async () => null);
    return { ok: true, address: String(cfg.user) };
  } catch (e) {
    const code = ['auth', 'connect', 'timeout', 'protocol'].includes(e && e.code) ? e.code : 'protocol';
    return { ok: false, code, message: String((e && e.message) || 'Mail check failed').replace(cfg && cfg.pass ? cfg.pass : '\0', '***').slice(0, 200) };
  }
}

function searchDate(ms) {
  const d = new Date(ms - 86400000);
  return `${String(d.getUTCDate()).padStart(2, '0')}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()}`;
}

function fromClause(terms) {
  const t = (Array.isArray(terms) ? terms : [terms]).map((x) => String(x == null ? '' : x).replace(/[^A-Za-z0-9.@_-]/g, '').slice(0, 64)).filter(Boolean).slice(0, 6);
  if (!t.length) throw fail('protocol', 'No sender to look for');
  const build = (i) => (i === t.length - 1 ? `FROM ${quote(t[i])}` : `OR FROM ${quote(t[i])} ${build(i + 1)}`);
  return build(0);
}

async function fetchSince(cfg, opts = {}) {
  const since = Number(opts.since);
  if (!Number.isFinite(since)) throw fail('protocol', 'Missing start time');
  const max = Math.max(1, Math.min(20, Number(opts.max) || 5));
  const clause = fromClause(opts.from);
  return withInbox(cfg, async (s) => {
    const found = parseSearch((await s.cmd(`UID SEARCH SINCE ${searchDate(since)} ${clause}`, 'Searching the inbox')).raw);
    const uids = [...new Set(found)].sort((a, b) => b - a).slice(0, max * 2);
    if (!uids.length) return [];
    const got = parseFetch((await s.cmd(`UID FETCH ${uids.join(',')} (UID INTERNALDATE BODY.PEEK[]<0.${MAX_BODY}>)`, 'Reading messages')).raw);
    const out = [];
    for (const it of got) {
      if (!Number.isFinite(it.at) || it.at < since) continue;
      let p;
      try { p = parseMessage(it.body); } catch { continue; }
      out.push({ id: String(it.uid), at: it.at, from: p.from, fromName: p.fromName, subject: p.subject, text: p.text, html: p.html });
    }
    out.sort((a, b) => b.at - a.at || Number(b.id) - Number(a.id));
    return out.slice(0, max);
  });
}

// ---------- MIME ----------
function decodeBytes(bytes, charset) {
  const cs = String(charset || 'utf-8').trim().toLowerCase().replace(/^"|"$/g, '');
  try { return new TextDecoder(cs).decode(bytes); } catch { /* unknown charset */ }
  return new TextDecoder('utf-8').decode(bytes);
}

function qpBytes(s, header) {
  const src = header ? s.replace(/_/g, ' ') : s.replace(/=\r?\n/g, '');
  const out = [];
  for (let i = 0; i < src.length; i++) {
    const ch = src.charCodeAt(i);
    if (ch === 0x3d && /^[0-9A-Fa-f]{2}$/.test(src.substr(i + 1, 2))) { out.push(parseInt(src.substr(i + 1, 2), 16)); i += 2; }
    else out.push(ch & 0xff);
  }
  return Buffer.from(out);
}

function decodeWords(v) {
  const s = String(v).replace(/(\?=)\s+(?==\?)/g, '$1');
  return s.replace(/=\?([^?\s]+)\?([bBqQ])\?([^?]*)\?=/g, (all, cs, enc, data) => {
    try {
      const bytes = enc.toLowerCase() === 'b' ? Buffer.from(data, 'base64') : qpBytes(data, true);
      return decodeBytes(bytes, cs.split('*')[0]);
    } catch { return all; }
  });
}

// header values arrive as latin1 text of the raw bytes; unencoded 8-bit headers are almost always utf-8
function headerText(v) {
  let s = v;
  if (/[\x80-\xff]/.test(s)) {
    const u = Buffer.from(s, 'latin1').toString('utf8');
    if (!u.includes('�')) s = u;
  }
  return decodeWords(s).trim();
}

function splitMessage(str) {
  const m = /\r?\n\r?\n/.exec(str);
  const head = m ? str.slice(0, m.index) : str;
  const body = m ? str.slice(m.index + m[0].length) : '';
  const headers = {};
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const k = line.slice(0, i).trim().toLowerCase();
    if (!(k in headers)) headers[k] = line.slice(i + 1).trim();
  }
  return { headers, body };
}

function params(v) {
  const out = {};
  const re = /;\s*([\w*-]+)\s*=\s*(?:"([^"]*)"|([^;\s]*))/g;
  let m;
  while ((m = re.exec(v || ''))) out[m[1].toLowerCase()] = m[2] != null ? m[2] : m[3];
  return out;
}

function partText(headers, body) {
  const enc = String(headers['content-transfer-encoding'] || '7bit').trim().toLowerCase();
  const charset = params(headers['content-type']).charset;
  let bytes;
  if (enc === 'base64') bytes = Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  else if (enc === 'quoted-printable') bytes = qpBytes(body, false);
  else bytes = Buffer.from(body, 'latin1');
  return decodeBytes(bytes, charset).slice(0, MAX_TEXT);
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function walk(headers, body, depth, acc) {
  const ct = String(headers['content-type'] || 'text/plain').split(';')[0].trim().toLowerCase();
  if (ct.startsWith('multipart/')) {
    const b = params(headers['content-type']).boundary;
    if (!b || depth >= 8) return;
    const re = new RegExp(`(^|\\r?\\n)--${esc(b)}(--)?[ \\t]*(?=\\r?\\n|$)`, 'g');
    const marks = [];
    let m;
    while ((m = re.exec(body))) { marks.push({ start: m.index, end: m.index + m[0].length, close: !!m[2] }); if (m[2]) break; }
    for (let i = 0; i < marks.length - 1; i++) {
      if (marks[i].close) break;
      const seg = body.slice(marks[i].end, marks[i + 1].start).replace(/^\r?\n/, '');
      const sub = splitMessage(seg);
      walk(sub.headers, sub.body, depth + 1, acc);
      if (acc.text != null && acc.html != null) return;
    }
    return;
  }
  if (/^attachment/i.test(headers['content-disposition'] || '')) return;
  if (ct === 'text/plain' && acc.text == null) acc.text = partText(headers, body);
  else if (ct === 'text/html' && acc.html == null) acc.html = partText(headers, body);
}

function parseMessage(raw) {
  const str = Buffer.isBuffer(raw) ? raw.toString('latin1') : Buffer.from(String(raw), 'utf8').toString('latin1');
  const { headers, body } = splitMessage(str);
  let from, fromName = '';
  const f = headers.from || '';
  const lt = f.lastIndexOf('<');
  const gt = f.indexOf('>', lt + 1);
  if (lt >= 0 && gt > lt) {
    from = f.slice(lt + 1, gt).trim().toLowerCase();
    fromName = headerText(f.slice(0, lt).trim().replace(/^"(.*)"$/, '$1').replace(/\\(.)/g, '$1'));
  } else {
    const m = /[^\s<>"(),;]+@[^\s<>"(),;]+/.exec(f);
    from = m ? m[0].toLowerCase() : '';
  }
  const acc = { text: null, html: null };
  walk(headers, body, 0, acc);
  return { from, fromName, subject: headerText(headers.subject || ''), text: acc.text || '', html: acc.html || '' };
}

// ---------- which server ----------
// The IMAP server for an address: the one typed, else a known provider's, else the one its domain's mail (MX) points to, else imap.<domain>.
// resolveMx: dns.promises.resolveMx (a test passes its own). -> { host, port } or null for an address that isn't one.
const KNOWN = {
  'gmail.com': 'imap.gmail.com', 'googlemail.com': 'imap.gmail.com', 'yahoo.com': 'imap.mail.yahoo.com', 'ymail.com': 'imap.mail.yahoo.com',
  'icloud.com': 'imap.mail.me.com', 'me.com': 'imap.mail.me.com', 'mac.com': 'imap.mail.me.com', 'fastmail.com': 'imap.fastmail.com', 'fastmail.fm': 'imap.fastmail.com',
  'zoho.com': 'imap.zoho.com', 'aol.com': 'imap.aol.com', 'gmx.com': 'imap.gmx.com', 'gmx.net': 'imap.gmx.net', 'yandex.com': 'imap.yandex.com',
  'outlook.com': 'outlook.office365.com', 'hotmail.com': 'outlook.office365.com', 'live.com': 'outlook.office365.com',
};
const BY_MX = [[/(^|\.)(google\.com|googlemail\.com)$/, 'imap.gmail.com'], [/(^|\.)outlook\.com$/, 'outlook.office365.com'], [/(^|\.)zoho\.eu$/, 'imap.zoho.eu'], [/(^|\.)zoho\.com$/, 'imap.zoho.com'],
  [/(^|\.)messagingengine\.com$/, 'imap.fastmail.com'], [/(^|\.)icloud\.com$/, 'imap.mail.me.com'], [/(^|\.)yahoodns\.net$/, 'imap.mail.yahoo.com']];
async function serverFor(address, typed = '', { resolveMx = null } = {}) {
  const m = /^[^\s@]{1,64}@([a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})+)$/i.exec(String(address || '').trim());
  if (!m) return null;
  const given = String(typed || '').trim().toLowerCase().replace(/^imaps?:\/\//, '').replace(/\/.*$/, '');
  if (given) {
    const g = /^([a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?)(?::(\d{1,5}))?$/.exec(given);
    return g ? { host: g[1], port: g[2] ? Number(g[2]) : 993 } : null;
  }
  const domain = m[1].toLowerCase();
  if (KNOWN[domain]) return { host: KNOWN[domain], port: 993 };
  try {
    const mx = await (resolveMx || require('dns').promises.resolveMx)(domain);
    const top = [...(mx || [])].sort((a, b) => a.priority - b.priority).map((r) => String(r.exchange || '').toLowerCase().replace(/\.$/, ''));
    for (const ex of top) for (const [re, host] of BY_MX) if (re.test(ex)) return { host, port: 993 };
  } catch { /* no answer: the usual name */ }
  return { host: `imap.${domain}`, port: 993 };
}

module.exports = { verify, fetchSince, parseMessage, serverFor };
