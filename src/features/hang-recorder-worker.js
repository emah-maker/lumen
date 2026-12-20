// [hang recorder] The watchdog thread (features/hang-recorder.js): looks at main's heartbeat five times a second (not while main says it is quiet) and, when it stops,
// writes what the breadcrumbs say to <userData>/diagnostics/hangs.jsonl with fs, from here, so it works while main is stuck.
const { workerData, parentPort } = require('worker_threads');
const fs = require('fs');
const path = require('path');
const hr = require('./hang-recorder');

const { sab, file } = workerData;
const write = (entry) => {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { /* first line */ }
    fs.writeFileSync(file, hr.nextFile(text, entry, hr.MAX_LINES));
  } catch { /* a full disk or a locked file loses a line, nothing else */ }
};
const dog = hr.createWatchdog({ sab, sink: write, version: workerData.version });
const poll = hr.createPoll({ dog, mono: () => performance.now(), wall: Date.now });
if (!workerData.paused) poll.start(); // (quiet from the start: main resumes it)
parentPort.on('message', (m) => { if (m && m.pause === true) poll.pause(); else if (m && m.pause === false) poll.resume(); }); // (main: quiet, and awake again)
