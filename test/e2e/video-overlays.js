// [video overlays] On Windows, DirectComposition is ON by default: it is the smooth present path (video, full screen, an integrated GPU), and Chromium
// then reports overlay planes. Overlay planes sit above everything and ignore the page's clipping, which on some hybrid-GPU laptops drew Muse's avatar
// video as a gray rectangle, so `disableDirectComposition: true` in settings.json (or --lumen-no-dcomp) turns it off. In the app, hidden (LUMEN_TEST_BACKGROUND=1):
//   - default: drawing is on the GPU, a page with a playing video renders, and on Windows DirectComposition is on
//   - opted out (--lumen-no-dcomp): Chromium's own overlay info says no overlays (supportsOverlays false, every format NONE): the switch reached the GPU process
// Elsewhere it only reports: the switch is Windows-only.
require('../helpers/_app-reaper'); // first, before playwright: this run's Lumen is stopped when the run ends, however it ends
const { _electron: electron } = require('playwright-core');
const path = require('path'); const fs = require('fs'); const os = require('os'); const http = require('http');
require('../helpers/_tmp-cleanup');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 8000, step = 60) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await Promise.resolve(fn()).catch(() => null); if (v) return v; await sleep(step); } return v; };

(async () => {
  let failures = 0;
  const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${String(detail).slice(0, 400)}`}`); };
  // A page with a playing video: a canvas stream, so no media file is needed.
  const page = '<!doctype html><title>Video</title><body style="margin:0;background:#fff"><h1>A video page</h1><video id="v" muted autoplay playsinline width="480" height="270" style="position:absolute;right:0;top:0"></video><script>'
    + 'const c=document.createElement("canvas");c.width=480;c.height=270;const g=c.getContext("2d");let n=0;setInterval(()=>{g.fillStyle=`hsl(${n++%360} 80% 50%)`;g.fillRect(0,0,480,270)},33);'
    + 'const v=document.getElementById("v");v.srcObject=c.captureStream(30);v.play();</script>';
  const server = http.createServer((req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(page); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const pageUrl = `http://127.0.0.1:${server.address().port}/`;
  for (const optOut of [false, true]) {
  console.log(optOut ? '--- opted out (--lumen-no-dcomp)' : '--- default');
  const app = await electron.launch({ args: [path.join(__dirname, '..', '..'), ...(optOut ? ['--lumen-no-dcomp'] : [])], env: { ...process.env, CLAUDE_BROWSER_TEST: '1', LUMEN_TEST_BACKGROUND: '1', CLAUDE_BROWSER_PROFILE: fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-overlays-')), ANTHROPIC_API_KEY: 'sk-ant-test' } });
  try {
    const ui = await app.firstWindow(); await ui.waitForSelector('.tab');
    const tab = await app.evaluate(async (_e, u) => { const t = global.__agent.browser.openTab(u); await new Promise((r) => t.webContents.once('did-finish-load', r)); return t.id; }, pageUrl);
    await app.evaluate((_e, i) => global.__agent.browser.switchTab(i), tab);
    const playing = await waitFor(() => app.evaluate(() => global.__agent.browser.activeTab().webContents.executeJavaScript('(() => { const v = document.getElementById("v"); return v && !v.paused && v.currentTime > 0.3; })()')), 8000);
    const gpu = await app.evaluate(async ({ app: a }) => ({ on: a.isHardwareAccelerationEnabled(), status: a.getGPUFeatureStatus(), overlay: (await a.getGPUInfo('complete')).auxAttributes?.overlayInfo || null }));
    console.log(`INFO  overlayInfo ${JSON.stringify(gpu.overlay)}; gpu_compositing=${gpu.status.gpu_compositing}, rasterization=${gpu.status.rasterization}`);
    check(`${optOut ? 'opted out: ' : ''}a page with a playing video renders`, playing === true, playing);
    check(`${optOut ? 'opted out: ' : ''}drawing is on the GPU (compositing and rasterization hardware)`, gpu.on && /^enabled/.test(gpu.status.gpu_compositing) && /^enabled/.test(gpu.status.rasterization), JSON.stringify(gpu.status));
    if (process.platform === 'win32') {
      const o = gpu.overlay || {};
      const formats = Object.entries(o).filter(([k]) => /OverlaySupport$/.test(k));
      if (optOut) {
        check('Windows, opted out: Chromium reports no overlay planes (supportsOverlays false, no DirectComposition)', o.supportsOverlays === false && o.directComposition === false, JSON.stringify(o));
        check('...and no video format may go to one', formats.length > 0 && formats.every(([, v]) => v === 'NONE'), JSON.stringify(formats));
      } else check('Windows, default: DirectComposition is on (the smooth present path)', o.directComposition === true, JSON.stringify(o));
    } else console.log(`SKIP  overlay planes: Windows only (${process.platform})`);
  } finally {
    await app.close().catch(() => {});
  }
  }
  server.close();
  console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
