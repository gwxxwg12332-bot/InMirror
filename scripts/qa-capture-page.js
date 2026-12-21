'use strict';

/**
 * Validates renderer/capture.js in headless Edge with a fake display stream:
 * config -> getDisplayMedia -> canvas JPEG frames -> sendFrame calls.
 */

const path = require('path');
const { pathToFileURL } = require('url');
const { chromium } = require('playwright-core');

(async () => {
  const browser = await chromium.launch({
    channel: 'msedge',
    headless: true,
    args: ['--use-fake-ui-for-media-stream', '--auto-select-desktop-capture-source=Entire screen', '--enable-usermedia-screen-capturing']
  });
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.addInitScript(() => {
    window.__frames = [];
    window.__errors = [];
    window.captureApi = {
      ready() { window.__ready = true; },
      error(m) { window.__errors.push(String(m)); },
      sendFrame(bytes, w, h) { window.__frames.push({ len: bytes.length, w, h, t: Date.now() }); },
      onConfig(cb) { window.__cfgCb = cb; }
    };
  });
  const url = pathToFileURL(path.join(__dirname, '..', 'renderer', 'capture.html')).href;
  await page.goto(url);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 5000 });
  await page.evaluate(() => window.__cfgCb({ displayId: '1', maxWidth: 1280, quality: 72, fps: 15 }));
  await page.waitForTimeout(2500);
  const first = await page.evaluate(() => {
    const f = window.__frames;
    const span = f.length > 1 ? (f[f.length - 1].t - f[0].t) / 1000 : 0;
    return {
      frames: f.length,
      fps: span ? Math.round((f.length / span) * 10) / 10 : 0,
      w: f.length ? f[f.length - 1].w : 0,
      h: f.length ? f[f.length - 1].h : 0,
      avgKb: f.length ? Math.round(f.reduce((s, x) => s + x.len, 0) / f.length / 1024) : 0,
      errors: window.__errors
    };
  });
  console.log('CAPTURE_PAGE', JSON.stringify(first));

  // switch to smooth / 25 fps while running
  await page.evaluate(() => { window.__frames = []; window.__cfgCb({ displayId: '1', maxWidth: 960, quality: 60, fps: 25 }); });
  await page.waitForTimeout(2500);
  const second = await page.evaluate(() => {
    const f = window.__frames;
    const span = f.length > 1 ? (f[f.length - 1].t - f[0].t) / 1000 : 0;
    return {
      frames: f.length,
      fps: span ? Math.round((f.length / span) * 10) / 10 : 0,
      w: f.length ? f[f.length - 1].w : 0,
      h: f.length ? f[f.length - 1].h : 0,
      avgKb: f.length ? Math.round(f.reduce((s, x) => s + x.len, 0) / f.length / 1024) : 0,
      errors: window.__errors
    };
  });
  console.log('CAPTURE_PAGE_2', JSON.stringify(second));
  console.log('PAGE_ERRORS', JSON.stringify(pageErrors));
  await browser.close();
})().catch((err) => { console.error('QA_ERR', err && err.stack ? err.stack : err); process.exit(1); });
