// [email codes] The IMAP reader (features/imap-mail.js) against a fake IMAP server on 127.0.0.1: LOGIN escaping, auth failure, EXAMINE (never SELECT)
// and BODY.PEEK (never BODY[), the SINCE date and FROM / OR clause, the INTERNALDATE filter, newest first, MIME decoding (base64, quoted-printable,
// RFC 2047 subject and sender name), refused logins and hosts, a silent server hitting the timeout, and the password never showing in a message.
const net = require('net');
const M = require('../../src/features/imap-mail');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 300)}`}`); };

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const idate = (ms) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, '0'); return `${p(d.getUTCDate())}-${MON[d.getUTCMonth()]}-${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`; };

const USER = 'me@example.com';
const PASS = 'p"a\\ss w0rd';
const now = Date.now();
const since = now - 2 * 3600 * 1000;

const html = '<html><body><p>Your code is <b>482913</b></p></body></html>';
const qp = 'Your verification code is 482913. Please enter it within 10 minutes, or the code=\r\n will expire. Total =3D 1 line, caf=C3=A9.\r\n';
const msg2 = [
  'From: =?UTF-8?Q?Jos=C3=A9_Garc=C3=ADa?= <Noreply@ADP.com>',
  `Subject: =?UTF-8?B?${Buffer.from('Your code is 482913 — verify', 'utf8').toString('base64')}?=`,
  'MIME-Version: 1.0',
  'Content-Type: multipart/alternative;',
  '\tboundary="BOUND_1"',
  '', 'preamble ignored',
  '--BOUND_1',
  'Content-Type: text/plain; charset=utf-8',
  'Content-Transfer-Encoding: quoted-printable',
  '', qp.replace(/\r\n$/, ''),
  '--BOUND_1',
  'Content-Type: text/html; charset="utf-8"',
  'Content-Transfer-Encoding: base64',
  '', Buffer.from(html).toString('base64').replace(/(.{40})/g, '$1\r\n'),
  '--BOUND_1--', '',
].join('\r\n');
const msg3 = ['From: Alerts <alerts@other.com>', 'Subject: Plain one', 'Content-Type: text/plain', '', 'Just text, 654321.', ''].join('\r\n');
const msg1 = ['From: old@adp.com', 'Subject: Old', '', 'old body', ''].join('\r\n');

const MESSAGES = [
  { uid: 1, at: now - 5 * 86400000, raw: msg1 },
  { uid: 2, at: now - 3600 * 1000, raw: msg2 },
  { uid: 3, at: now - 600 * 1000, raw: msg3 },
];

function fakeServer({ silent = false } = {}) {
  const log = [];
  const server = net.createServer((sock) => {
    if (silent) return;
    sock.write('* OK fake IMAP ready\r\n');
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString('latin1');
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        log.push(line);
        const m = /^(\S+) (\S+)(?: (.*))?$/.exec(line);
        if (!m) continue;
        const [, tag, cmd, rest] = m;
        const up = cmd.toUpperCase();
        if (up === 'LOGIN') {
          const q = /^"((?:[^"\\]|\\.)*)" "((?:[^"\\]|\\.)*)"$/.exec(rest || '');
          const u = q && q[1].replace(/\\(.)/g, '$1');
          const p = q && q[2].replace(/\\(.)/g, '$1');
          if (u === USER && p === PASS) sock.write(`${tag} OK LOGIN done\r\n`);
          else sock.write(`${tag} NO [AUTHENTICATIONFAILED] bad login, you sent ${p}\r\n`);
        } else if (up === 'EXAMINE') sock.write(`* 3 EXISTS\r\n${tag} OK [READ-ONLY] EXAMINE done\r\n`);
        else if (up === 'UID' && /^SEARCH/i.test(rest)) sock.write(`* SEARCH ${MESSAGES.map((x) => x.uid).join(' ')}\r\n${tag} OK SEARCH done\r\n`);
        else if (up === 'UID' && /^FETCH/i.test(rest)) {
          const set = /^FETCH (\S+)/i.exec(rest)[1].split(',').map(Number);
          let out = '';
          let seq = 0;
          for (const x of MESSAGES) {
            seq++;
            if (!set.includes(x.uid)) continue;
            const body = Buffer.from(x.raw, 'utf8');
            out += `* ${seq} FETCH (UID ${x.uid} INTERNALDATE "${idate(x.at)}" BODY[]<0> {${body.length}}\r\n${x.raw})\r\n`;
          }
          sock.write(Buffer.from(`${out}${tag} OK FETCH done\r\n`, 'utf8'));
        } else if (up === 'LOGOUT') { sock.write(`* BYE\r\n${tag} OK LOGOUT done\r\n`); sock.end(); }
        else sock.write(`${tag} BAD unknown\r\n`);
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, log, port: server.address().port })));
}

const cfgFor = (port, extra = {}) => ({ host: 'localhost', port: 993, user: USER, pass: PASS, connect: () => net.connect(port, '127.0.0.1'), ...extra });
const seen = [];
const note = (e) => { seen.push(String(e && e.message)); return e; };

(async () => {
  const { server, log, port } = await fakeServer();

  // verify
  const v = await M.verify(cfgFor(port));
  check('verify ok returns the address', v.ok === true && v.address === USER, JSON.stringify(v));
  check('verify sends LOGIN with " and \\ escaped', log.some((l) => / LOGIN "me@example.com" "p\\"a\\\\ss w0rd"$/.test(l)), log.join(' | '));
  check('verify uses EXAMINE and LOGOUT', log.some((l) => /^a\d+ EXAMINE INBOX$/.test(l)) && log.some((l) => /LOGOUT$/.test(l)));
  const bad = await M.verify(cfgFor(port, { pass: 'wrong' }));
  seen.push(bad.message);
  check('wrong password -> code auth', bad.ok === false && bad.code === 'auth', JSON.stringify(bad));
  const bad2 = await M.verify(cfgFor(port, { pass: 'wrong' }));
  check('server echo of a wrong password is not a leak of the real one', !bad2.message.includes(PASS));

  // fetchSince
  log.length = 0;
  const msgs = await M.fetchSince(cfgFor(port), { since, from: ['adp.com', 'other.com'] });
  check('fetchSince: no SELECT, EXAMINE only', !log.some((l) => /^a\d+ SELECT/i.test(l)) && log.some((l) => /EXAMINE INBOX/.test(l)), log.join(' | '));
  const fetchLine = log.find((l) => / UID FETCH /.test(l)) || '';
  check('FETCH uses BODY.PEEK and never BODY[', /BODY\.PEEK\[\]<0\.262144>/.test(fetchLine) && !/BODY\[/.test(fetchLine), fetchLine);
  const searchLine = log.find((l) => / UID SEARCH /.test(l)) || '';
  const d = new Date(since - 86400000);
  const wantDate = `${String(d.getUTCDate()).padStart(2, '0')}-${MON[d.getUTCMonth()]}-${d.getUTCFullYear()}`;
  check('SINCE date is dd-Mon-yyyy, one day back', searchLine.includes(`SINCE ${wantDate} `), searchLine);
  check('two terms -> OR FROM a FROM b', /OR FROM "adp\.com" FROM "other\.com"$/.test(searchLine), searchLine);
  check('old message dropped by INTERNALDATE', !msgs.some((m) => m.id === '1') && msgs.length === 2, JSON.stringify(msgs.map((m) => m.id)));
  check('newest first', msgs[0] && msgs[0].id === '3' && msgs[1].id === '2', JSON.stringify(msgs.map((m) => m.id)));
  check('at is the INTERNALDATE in ms', msgs[0] && Math.abs(msgs[0].at - (now - 600000)) < 1500, msgs[0] && msgs[0].at);

  const m2 = msgs.find((m) => m.id === '2') || {};
  check('From address lowercased, Q-encoded name decoded', m2.from === 'noreply@adp.com' && m2.fromName === 'José García', `${m2.from} / ${m2.fromName}`);
  check('B-encoded subject decoded', m2.subject === 'Your code is 482913 — verify', m2.subject);
  check('quoted-printable text: soft breaks, =3D, utf-8', m2.text === qp.replace(/\r\n$/, '').replace(/=\r\n/g, '').replace(/=3D/g, '=').replace(/=C3=A9/g, 'é'), JSON.stringify(m2.text));
  check('base64 html decoded', m2.html === html, m2.html);
  const m3 = msgs.find((m) => m.id === '3') || {};
  check('plain message text', m3.text.trim() === 'Just text, 654321.' && m3.html === '' && m3.from === 'alerts@other.com' && m3.fromName === 'Alerts', JSON.stringify(m3));

  // max
  const one = await M.fetchSince(cfgFor(port), { since, from: ['adp'], max: 1 });
  check('max slices to the newest', one.length === 1 && one[0].id === '3', JSON.stringify(one.map((m) => m.id)));
  log.length = 0;
  await M.fetchSince(cfgFor(port), { since, from: ['a.com', 'b.com', 'c.com'] });
  const s3 = log.find((l) => / UID SEARCH /.test(l)) || '';
  check('three terms nest OR FROM a OR FROM b FROM c', /OR FROM "a\.com" OR FROM "b\.com" FROM "c\.com"$/.test(s3), s3);
  log.length = 0;
  await M.fetchSince(cfgFor(port), { since, from: ['adp'] });
  check('one term -> plain FROM', /SINCE \S+ FROM "adp"$/.test(log.find((l) => / UID SEARCH /.test(l)) || ''));

  // wrong password via fetchSince throws code auth
  let err = null;
  try { await M.fetchSince(cfgFor(port, { pass: 'nope' }), { since, from: ['adp'] }); } catch (e) { err = note(e); }
  check('fetchSince wrong password throws code auth', err && err.code === 'auth', err && err.message);

  // refusals before connecting
  let connected = 0;
  const spy = () => { connected++; return net.connect(port, '127.0.0.1'); };
  err = null;
  try { await M.fetchSince({ host: 'mail.example.com', user: 'a\r\nb', pass: 'x', connect: spy }, { since, from: ['adp'] }); } catch (e) { err = note(e); }
  check('CR/LF in user is refused before connecting', err && connected === 0, err && err.message);
  err = null;
  try { await M.fetchSince({ host: 'bad host;rm', user: USER, pass: PASS, connect: spy }, { since, from: ['adp'] }); } catch (e) { err = note(e); }
  check('bad host refused (protocol) before connecting', err && err.code === 'protocol' && connected === 0, err && `${err.code} ${err.message}`);
  const badPort = await M.verify({ host: 'mail.example.com', port: 70000, user: USER, pass: PASS, connect: spy });
  check('bad port refused (protocol)', badPort.ok === false && badPort.code === 'protocol' && connected === 0, JSON.stringify(badPort));

  // connect failure
  const dead = net.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => dead.once('listening', r));
  const deadPort = dead.address().port;
  await new Promise((r) => dead.close(r));
  const cf = await M.verify(cfgFor(deadPort));
  check('unreachable server -> code connect', cf.ok === false && cf.code === 'connect', JSON.stringify(cf));

  // timeout
  const quiet = await fakeServer({ silent: true });
  const t0 = Date.now();
  const to = await M.verify(cfgFor(quiet.port, { timeoutMs: 300 }));
  check('silent server -> code timeout, promptly', to.ok === false && to.code === 'timeout' && Date.now() - t0 < 3000, JSON.stringify(to));
  err = null;
  try { await M.fetchSince(cfgFor(quiet.port, { timeoutMs: 300 }), { since, from: ['adp'] }); } catch (e) { err = note(e); }
  check('fetchSince timeout throws code timeout', err && err.code === 'timeout', err && err.message);

  // parseMessage directly
  const pm = M.parseMessage(Buffer.from('From: "Smith, Bob" <Bob@X.io>\r\nSubject: =?ISO-8859-1?Q?caf=E9?= =?ISO-8859-1?Q?_menu?=\r\nContent-Type: multipart/mixed; boundary=o\r\n\r\n--o\r\nContent-Type: multipart/alternative; boundary=i\r\n\r\n--i\r\nContent-Type: text/plain\r\n\r\nhello\r\n--i--\r\n--o\r\nContent-Type: text/plain\r\nContent-Disposition: attachment\r\n\r\nnope\r\n--o--\r\n'));
  check('parseMessage: nested multipart, folded/quoted From, iso-8859-1 words joined', pm.from === 'bob@x.io' && pm.fromName === 'Smith, Bob' && pm.subject === 'café menu' && pm.text === 'hello', JSON.stringify(pm));

  // no password anywhere
  check('the password never appears in any message', ![...seen, JSON.stringify(bad), JSON.stringify(bad2), JSON.stringify(cf), JSON.stringify(to)].some((s) => s.includes(PASS)), seen.join(' | '));

  server.close();
  quiet.server.close();
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
