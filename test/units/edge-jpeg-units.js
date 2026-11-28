// Plain Node: captureJpeg's maxEdge mode (features/tab-capture.js), the "look at this" screenshot (ai/screen-context.js). The browser draws, scales
// and encodes the picture; the main process gets the finished JPEG. Its size: the view's device pixels, the longer side at most maxEdge, never enlarged.
const { captureJpeg } = require('../../src/features/tab-capture');

let failures = 0;
const check = (label, ok, detail) => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  -> ${detail}`}`); };
const J = JSON.stringify;

// A JPEG with only its frame header (what jpegSize reads), as base64.
const fakeJpeg = (width, height) => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]).toString('base64');

// css: the viewport in CSS px; dev: device px per CSS px; drawn: the screencast sends a frame (scaled to what was asked, as the compositor does)
function fakeTab({ css, dev, drawn }) {
  const calls = [];
  const listeners = new Set();
  const dbg = {
    isAttached: () => true,
    detach() {},
    on: (_e, fn) => listeners.add(fn),
    removeListener: (_e, fn) => listeners.delete(fn),
    sendCommand: async (method, params = {}) => {
      calls.push([method, params]);
      if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { clientWidth: css[0], clientHeight: css[1], pageX: 0, pageY: 0 }, visualViewport: { clientWidth: css[0] * dev, clientHeight: css[1] * dev } };
      if (method === 'Page.startScreencast' && drawn) {
        const k = Math.min(1, params.maxWidth / (css[0] * dev), params.maxHeight / (css[1] * dev));
        setTimeout(() => { for (const fn of [...listeners]) fn({}, 'Page.screencastFrame', { sessionId: 1, data: fakeJpeg(Math.round(css[0] * dev * k), Math.round(css[1] * dev * k)) }); }, 5);
      }
      if (method === 'Page.captureScreenshot') { const s = params.clip.scale * dev; return { data: fakeJpeg(Math.round(params.clip.width * s), Math.round(params.clip.height * s)) }; } // (Chromium: the clip's scale times the device pixels)
      return {};
    },
  };
  return { wc: { debugger: dbg, isDestroyed: () => false, getOwnerBrowserWindow: () => null }, calls };
}
const asked = (calls, method) => calls.filter(([m]) => m === method).map(([, p]) => p);

(async () => {
  { // a wide view on a 150% screen, on screen: one screencast frame at 1568 px wide
    const { wc, calls } = fakeTab({ css: [1440, 840], dev: 1.5, drawn: true });
    const got = await captureJpeg(wc, { maxEdge: 1568, quality: 70 });
    const sc = asked(calls, 'Page.startScreencast')[0];
    check('a drawn view: one screencast frame, asked at the device size shrunk to a 1568 px long edge (2160x1260 -> 1568x915), quality 70', sc && sc.maxWidth === 1568 && sc.maxHeight === 915 && sc.quality === 70 && sc.format === 'jpeg', J(sc));
    check('...and that frame is the answer (its size read from the JPEG), no captureScreenshot', got && got.width === 1568 && got.height === 915 && asked(calls, 'Page.captureScreenshot').length === 0, J([got && { w: got.width, h: got.height }, asked(calls, 'Page.captureScreenshot').length]));
  }
  { // the same view not drawn (a window behind others, a test window): no frame comes, the clip is scaled to the same size
    const { wc, calls } = fakeTab({ css: [1440, 840], dev: 1.5, drawn: false });
    const t = Date.now();
    const got = await captureJpeg(wc, { maxEdge: 1568, quality: 70 });
    const shot = asked(calls, 'Page.captureScreenshot')[0];
    check('a view not drawn: after the screencast gives nothing (about 250 ms), one JPEG clip of the viewport scaled to 1568 px', shot && shot.format === 'jpeg' && shot.quality === 70 && shot.clip.width === 1440 && Math.abs(shot.clip.scale - 1568 / 2160) < 1e-9 && Date.now() - t >= 240, J(shot));
    check('...its answer is 1568x915', got && got.width === 1568 && got.height === 915, J(got && { w: got.width, h: got.height }));
  }
  { // a clip that comes back bigger than asked is not used (the caller resizes its own capture instead)
    const { wc, calls } = fakeTab({ css: [1440, 840], dev: 1.5, drawn: false });
    const send = wc.debugger.sendCommand;
    wc.debugger.sendCommand = async (method, params) => (method === 'Page.captureScreenshot' ? { data: fakeJpeg(2352, 1372) } : send(method, params));
    const got = await captureJpeg(wc, { maxEdge: 1568, quality: 70 });
    check('a clip bigger than the 1568 px edge answers null', got === null && calls.length >= 1, J(got));
  }
  { // a small view is never enlarged: its own device pixels
    const { wc, calls } = fakeTab({ css: [800, 500], dev: 1.5, drawn: true });
    const got = await captureJpeg(wc, { maxEdge: 1568, quality: 70 });
    const sc = asked(calls, 'Page.startScreencast')[0];
    check('a small view: its own device pixels (1200x750), not enlarged', sc && sc.maxWidth === 1200 && sc.maxHeight === 750 && got && got.width === 1200 && got.height === 750, J([sc, got && { w: got.width, h: got.height }]));
  }
  { // a tall view is shrunk by its height
    const { wc, calls } = fakeTab({ css: [500, 1400], dev: 2, drawn: true });
    const got = await captureJpeg(wc, { maxEdge: 1568, quality: 70 });
    const sc = asked(calls, 'Page.startScreencast')[0];
    check('a tall view on a 200% screen: shrunk by its height (1000x2800 -> 560x1568)', sc && sc.maxWidth === 560 && sc.maxHeight === 1568 && got && got.height === 1568, J([sc, got && { w: got.width, h: got.height }]));
  }
  { // the screenshot tool's mode (maxWidth) is unchanged: a view that fits is not screencast
    const { wc, calls } = fakeTab({ css: [600, 400], dev: 1, drawn: true });
    const got = await captureJpeg(wc, { maxWidth: 720, quality: 60 });
    check('maxWidth mode as before: a view narrower than maxWidth is one clip (scale 1.2), no screencast', asked(calls, 'Page.startScreencast').length === 0 && asked(calls, 'Page.captureScreenshot')[0]?.clip.scale === 1.2 && got && got.width === 720, J(calls.map(([m]) => m)));
  }
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
