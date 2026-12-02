// [load events] plain Node (no Electron): the per-run watch that tells the AI when something loads (src/ai/load-events.js), and the MCP
// session's notifications/message push and logging/setLevel (src/automation/mcp.js createSession).
require('../helpers/_tmp-cleanup');
const { LoadWatch, lineOf, kindOf, isRoute, realFailure, isJsonText, MAX_LINES, WATCH_MS } = require('../../src/ai/load-events');
const { createSession } = require('../../src/automation/mcp');

let failures = 0;
const check = (label, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${detail}`}`); };

(async () => {
  let clock = 1000;
  const now = () => clock;

  // ---- lines
  check('a JSON result (list_tabs) is told apart from text, so no load line is added to it', isJsonText('[{"id":1,"url":"https://a.test"}]') && isJsonText('  {"ok":true}') && !isJsonText('Clicked the button.') && !isJsonText('[1,2] and more') && !isJsonText('{not json') && !isJsonText(''));
  check('a load names the tab, title and address', lineOf({ tabId: 4, kind: 'load', title: 'Results', url: 'https://a.test/r' }) === 'Loaded: tab 4 “Results” https://a.test/r.', lineOf({ tabId: 4, kind: 'load', title: 'Results', url: 'https://a.test/r' }));
  check('a reload, a route change and a new tab say which', /\(reloaded\)/.test(lineOf({ tabId: 1, kind: 'reload', url: 'u' })) && /app changed page/.test(lineOf({ tabId: 1, kind: 'route', url: 'u' })) && /new tab is ready/.test(lineOf({ tabId: 1, kind: 'tab', url: 'u' })));
  check('a failure says so, with the reason', lineOf({ tabId: 2, kind: 'failed', url: 'https://x.test', error: 'ERR_NAME_NOT_RESOLVED' }) === 'Load failed: tab 2 https://x.test (ERR_NAME_NOT_RESOLVED).');
  check('a long title is clipped', lineOf({ tabId: 1, kind: 'load', title: 'x'.repeat(300), url: 'u' }).length < 120);

  // ---- kinds
  check('kindOf: the same address again is a reload, another is a load, an opened tab is a tab', kindOf({ prevUrl: 'a', url: 'a' }) === 'reload' && kindOf({ prevUrl: 'a', url: 'b' }) === 'load' && kindOf({ prevUrl: '', url: 'b', opened: true }) === 'tab');
  check('isRoute: a pushState path change is a route; a #fragment jump or the same address is not', isRoute('https://a.test/x', 'https://a.test/settings') && !isRoute('https://a.test/x', 'https://a.test/x#top') && !isRoute('https://a.test/x', 'https://a.test/x'));
  check('realFailure: ERR_ABORTED (-3) is not a failure, other negative codes are', !realFailure(-3) && realFailure(-105) && !realFailure(0));

  // ---- only watched tabs
  const w = new LoadWatch({ now });
  check('a load in a tab the run never acted on is ignored', w.record({ tabId: 9, kind: 'load', url: 'u' }) === false && !w.has());
  w.watch(1);
  check('a load in a watched tab is kept', w.record({ tabId: 1, kind: 'load', url: 'https://a.test/1', title: 'One' }) === true && w.has(1));
  check('take returns it once, then nothing', w.lines().length === 1 && w.lines().length === 0);

  // ---- dedupe: a tab keeps only its latest event; a new tab that redirects is still "the new tab is ready"
  w.record({ tabId: 1, kind: 'load', url: 'https://a.test/r1' });
  w.record({ tabId: 1, kind: 'load', url: 'https://a.test/r2' });
  w.record({ tabId: 1, kind: 'reload', url: 'https://a.test/r2' });
  const deduped = w.lines();
  check('three loads in one tab are one line, the last', deduped.length === 1 && /reloaded/.test(deduped[0]), deduped.join(' | '));
  w.watch(2);
  w.record({ tabId: 2, kind: 'tab', url: 'https://a.test/p' });
  w.record({ tabId: 2, kind: 'load', url: 'https://a.test/p2' });
  check('a new tab whose first page redirects is told as the new tab, at its last address', /tab 2 .*p2 \(the new tab is ready\)/.test(w.lines()[0] || ''));
  for (let id = 10; id < 10 + MAX_LINES + 3; id++) { w.watch(id); w.record({ tabId: id, kind: 'load', url: `u${id}` }); }
  check(`at most ${MAX_LINES} lines go out at once`, w.lines().length === MAX_LINES);

  // ---- a load during the run's own acting call is that call's to report
  const a = new LoadWatch({ now });
  const end = a.begin([3]);
  check('begin watches the tab it acts on', a.watching(3));
  check('a load that finishes while the call acts there is dropped', a.record({ tabId: 3, kind: 'load', url: 'u' }) === false && !a.has(3));
  end();
  check('after the call ends, a load there is kept', a.record({ tabId: 3, kind: 'load', url: 'u2' }) === true);
  a.take();
  const e1 = a.begin([3]);
  const e2 = a.begin([3]); // (two calls of one run on one tab: batch inside a call, parallel MCP calls)
  e1();
  check('acting is counted: one of two calls ending does not open the tab yet', a.record({ tabId: 3, kind: 'load', url: 'u' }) === false);
  e2(); e2(); // (end twice is harmless)
  check('...the second ending does', a.record({ tabId: 3, kind: 'load', url: 'u' }) === true);

  // ---- the watch lapses WATCH_MS after the last action there
  const lapse = new LoadWatch({ now });
  lapse.watch(5);
  clock += WATCH_MS + 1;
  check('a tab not acted on for WATCH_MS is no longer watched', lapse.record({ tabId: 5, kind: 'load', url: 'u' }) === false && !lapse.watching(5));
  lapse.watch(6);
  lapse.record({ tabId: 6, kind: 'load', url: 'u' });
  lapse.unwatch(6);
  check('a closed tab (unwatch) drops what was waiting for it', !lapse.has(6));

  // ---- next(): at once when one is waiting, else the moment one arrives, else null
  const n = new LoadWatch();
  n.watch(1);
  n.record({ tabId: 1, kind: 'load', url: 'ready' });
  check('next returns a waiting event at once', (await n.next({ timeoutMs: 1000 }))?.url === 'ready');
  const t0 = Date.now();
  const pending = n.next({ timeoutMs: 5000 });
  setTimeout(() => n.record({ tabId: 1, kind: 'load', url: 'later' }), 60);
  const got = await pending;
  check('next wakes the moment the load is recorded (no polling)', got?.url === 'later' && Date.now() - t0 < 400, `${got?.url} after ${Date.now() - t0} ms`);
  check('...and that event is not told again', !n.has());
  check('next resolves null after its timeout', (await n.next({ timeoutMs: 30 })) === null);
  const ac = new AbortController();
  const stopped = n.next({ timeoutMs: 5000, signal: ac.signal });
  ac.abort();
  check('next resolves null on abort, and leaves no waiter behind', (await stopped) === null && n.waiters.size === 0);
  n.record({ tabId: 1, kind: 'load', url: 'after-abort' });
  check('...so the next load is kept for the next tool result', n.has(1));
  n.take();
  const busy = n.begin([1]);
  const during = n.next({ tabId: 1, timeoutMs: 2000 });
  n.record({ tabId: 1, kind: 'load', url: 'mid-call' });
  busy();
  check('a waiting wait_for gets a load even while a call acts there', (await during)?.url === 'mid-call');
  const other = n.next({ tabId: 1, timeoutMs: 100 });
  n.watch(2);
  n.record({ tabId: 2, kind: 'load', url: 'tab2' });
  check('next for one tab does not take another tab\'s load', (await other) === null && n.has(2));

  // ---- MCP: logging capability, setLevel, notify
  const sent = [];
  const tools = [{ name: 'list_tabs', description: 'x', input_schema: { type: 'object', properties: {} } }];
  const { session, handle } = createSession({ tools, callTool: async () => ({ content: [] }), enabled: () => true, onEvent: () => {}, send: (m) => sent.push(m) });
  await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'test' } } });
  check('initialize declares the logging capability', Boolean(sent[0]?.result?.capabilities?.logging), JSON.stringify(sent[0]));
  session.notify('notifications/message', { level: 'info', logger: 'lumen.load', data: 'Loaded: tab 1' });
  check('nothing is pushed before the client says initialized', sent.length === 1);
  await handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
  session.notify('notifications/message', { level: 'info', logger: 'lumen.load', data: 'Loaded: tab 1 “A” u.' });
  check('after initialized, a load is pushed as notifications/message', sent[1]?.method === 'notifications/message' && sent[1].params.data === 'Loaded: tab 1 “A” u.' && sent[1].id === undefined, JSON.stringify(sent[1]));
  await handle({ jsonrpc: '2.0', id: 2, method: 'logging/setLevel', params: { level: 'warning' } });
  check('logging/setLevel is answered', sent[2]?.id === 2 && sent[2].result && !sent[2].error);
  session.notify('notifications/message', { level: 'info', data: 'quiet' });
  check('below the level the client set, nothing is pushed', sent.length === 3);
  await handle({ jsonrpc: '2.0', id: 3, method: 'logging/setLevel', params: { level: 'loud' } });
  check('an unknown level is refused', sent[3]?.error?.code === -32602);

  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
