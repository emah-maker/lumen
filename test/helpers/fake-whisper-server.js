// A stand-in for whisper-server.exe, for test/units/stt-server-units.js: the same command line (-m, -l, -t, --host, --port) and the
// same two routes (GET /health, POST /inference as multipart/form-data), but it "recognises" nothing: it answers with what it was
// sent, so a test can see the fields. Behaviour by environment variable:
//   FAKE_LOAD_MS       health says 503 "loading model" for this long (default 120)
//   FAKE_NEVER_READY   health stays 503 for ever
//   FAKE_EXIT_AT_START print an error to stderr and exit 2 before listening (a bad model file)
//   FAKE_EXIT_UNLESS_NO_GPU  exit 3 before listening unless started with -ng (a graphics driver the program cannot use)
//   FAKE_CRASH_ONCE    a file path: the first server to get an /inference request while that file is missing creates it and dies without answering
//   FAKE_SAY           the text to answer with (default: a description of the request)
const http = require('http');

const args = process.argv.slice(2);
const arg = (name) => { const at = args.indexOf(name); return at === -1 ? '' : args[at + 1]; };
const port = Number(arg('--port'));
const host = arg('--host') || '127.0.0.1';

if (process.env.FAKE_EXIT_UNLESS_NO_GPU && !args.includes('-ng')) { process.stderr.write('ggml_metal_init: error: failed to use the GPU\n'); process.exit(3); }
if (process.env.FAKE_EXIT_AT_START) { process.stderr.write('whisper_init_from_file_with_params_no_state: failed to open model\nerror: failed to initialize whisper context\n'); process.exit(2); }

const startedAt = Date.now();
const loadMs = Number(process.env.FAKE_LOAD_MS ?? 120);
const ready = () => !process.env.FAKE_NEVER_READY && Date.now() - startedAt >= loadMs;

// The text fields of a multipart body, and the byte length of its file part.
function parts(body, contentType) {
  const boundary = /boundary=(.+)$/.exec(contentType || '')?.[1] || '';
  const text = body.toString('latin1');
  const fields = {};
  let fileBytes = 0;
  for (const chunk of text.split(`--${boundary}`)) {
    const head = /name="([^"]+)"(?:; filename="[^"]*")?\r\n(?:Content-Type: [^\r\n]+\r\n)?\r\n/.exec(chunk);
    if (!head) continue;
    const value = chunk.slice(head.index + head[0].length).replace(/\r\n$/, '');
    if (head[1] === 'file') fileBytes = value.length; else fields[head[1]] = value;
  }
  return { fields, fileBytes };
}

http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(ready() ? 200 : 503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: ready() ? 'ok' : 'loading model' }));
    return;
  }
  if (req.method === 'POST' && req.url === '/inference') {
    const chunks = [];
    req.on('data', (d) => chunks.push(d));
    req.on('end', () => {
      const marker = process.env.FAKE_CRASH_ONCE;
      if (marker && !require('fs').existsSync(marker)) { require('fs').writeFileSync(marker, 'x'); process.exit(1); }
      const { fields, fileBytes } = parts(Buffer.concat(chunks), req.headers['content-type']);
      const say = process.env.FAKE_SAY ?? `[BLANK_AUDIO] heard ${fileBytes} bytes in ${fields.language}/${arg('-l')} prompt=${fields.prompt || ''} fields=${Object.keys(fields).sort().join(',')} pid=${process.pid}`;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ text: ` ${say}\n`, fields, fileBytes, model: arg('-m'), threads: arg('-t'), pid: process.pid }));
    });
    return;
  }
  res.writeHead(404);
  res.end();
}).listen(port, host);
