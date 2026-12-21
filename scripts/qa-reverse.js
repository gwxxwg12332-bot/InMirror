'use strict';

/**
 * QA for the reverse cast feature.
 * Run with:  env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe scripts/qa-reverse.js
 * Starts ReverseCast inside Electron, opens the phone page in headless Edge via
 * playwright-core, checks frames arrive and touches move the real cursor.
 */

const path = require('path');
const { app, screen } = require('electron');
const { ReverseCast } = require('../src/main/reverse');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

app.disableHardwareAcceleration();

function cursorPos() {
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const GetCursorPos = user32.func('int __stdcall GetCursorPos(void *lpPoint)');
  const buf = Buffer.alloc(8);
  if (!GetCursorPos(buf)) return null;
  return { x: buf.readInt32LE(0), y: buf.readInt32LE(4) };
}

app.whenReady().then(async () => {
  const logs = [];
  const logger = {
    info: (m, d) => logs.push(`INFO ${m}${d ? ' | ' + d : ''}`),
    success: (m, d) => logs.push(`OK   ${m}${d ? ' | ' + d : ''}`),
    warn: (m, d) => logs.push(`WARN ${m}${d ? ' | ' + d : ''}`),
    error: (m, d) => logs.push(`ERR  ${m}${d ? ' | ' + d : ''}`)
  };
  const rc = new ReverseCast({
    logger,
    clientHtmlPath: path.join(__dirname, '..', 'renderer', 'reverse.html'),
    onStatus: () => {}
  });

  let browser = null;
  try {
    const st = await rc.start({ preset: 'balanced' });
    console.log('START', JSON.stringify({ running: st.running, port: st.port, urls: st.urls, displays: st.displays, preset: st.preset }));

    const display = rc.pickDisplay();
    const bounds = display.bounds;
    const scale = display.scaleFactor || 1;
    console.log('DISPLAY', JSON.stringify({ bounds, scale, size: display.size }));

    const { chromium } = require('playwright-core');
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({
      viewport: { width: 820, height: 380 },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 1
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

    const url = `http://127.0.0.1:${st.port}/`;
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded' });
    console.log('HTTP', resp.status(), 'title', await page.title());

    // 1) wait for the first frame
    await page.waitForFunction(() => {
      const c = document.getElementById('screen');
      return c && c.width > 16 && c.height > 9;
    }, null, { timeout: 15000 });
    const frame = await page.evaluate(() => {
      const c = document.getElementById('screen');
      const r = c.getBoundingClientRect();
      return { w: c.width, h: c.height, rect: { x: r.x, y: r.y, w: r.width, h: r.height } };
    });
    console.log('FRAME', JSON.stringify(frame));
    // capture cost + JPEG size (bypasses the change-detection dedupe)
    const timings = [];
    for (let i = 0; i < 3; i += 1) {
      const t0 = Date.now();
      const f = await rc.grabFrame();
      timings.push({ ms: Date.now() - t0, bytes: f ? f.jpeg.length : 0, w: f ? f.width : 0, h: f ? f.height : 0 });
      await sleep(60);
    }
    console.log('GRAB', JSON.stringify(timings));
    const status1 = await rc.status();
    console.log('LIVE', JSON.stringify(status1.live), 'clients', status1.clients);

    // 2) tap at 30% / 40% of the picture -> cursor must land on the same screen fraction
    const box = frame.rect;
    const nx = 0.3;
    const ny = 0.4;
    const tapX = box.x + box.w * nx;
    const tapY = box.y + box.h * ny;
    const before = cursorPos();
    await page.touchscreen.tap(tapX, tapY);
    await sleep(450);
    const after = cursorPos();
    const expectDip = { x: Math.round(bounds.x + bounds.width * nx), y: Math.round(bounds.y + bounds.height * ny) };
    let expectPhys = expectDip;
    try { expectPhys = screen.dipToScreenPoint(expectDip); } catch (err) { /* ignore */ }
    console.log('TAP', JSON.stringify({ tapX: Math.round(tapX), tapY: Math.round(tapY), before, after, expectPhys: { x: Math.round(expectPhys.x), y: Math.round(expectPhys.y) } }));
    const dx = Math.abs(after.x - expectPhys.x);
    const dy = Math.abs(after.y - expectPhys.y);
    console.log('TAP_MATCH', dx <= 6 && dy <= 6 ? 'PASS' : 'FAIL', `dx=${dx} dy=${dy}`);

    // 3) toolbar: open panel, press Enter + toggle Ctrl, type text
    await page.locator('#menu-btn').tap();
    await page.waitForTimeout(260);
    const panelOpen = await page.evaluate(() => !document.getElementById('panel').hidden);
    await page.locator('[data-tap="enter"]').tap();
    await page.locator('[data-hold="ctrl"]').tap();
    await sleep(250);
    const ctrlHeld = await rc.heldKeys.has('ctrl');
    await page.locator('[data-hold="ctrl"]').tap();
    await sleep(150);
    const ctrlReleased = !rc.heldKeys.has('ctrl');
    await page.locator('#text-input').fill('测试abc');
    await page.locator('#text-form button[type="submit"]').tap();
    await sleep(400);
    console.log('PANEL', JSON.stringify({ panelOpen, ctrlHeld, ctrlReleased }));

    // 4) mode switch to touchpad and swipe
    await page.locator('#mode-btn').tap();
    const modeText = await page.locator('#mode-btn').textContent();
    await page.locator('#backdrop').tap({ position: { x: 10, y: 10 } });
    await sleep(260);
    const panelClosed = await page.evaluate(() => document.getElementById('panel').hidden);
    const c0 = cursorPos();
    await page.touchscreen.tap(box.x + box.w * 0.5, box.y + box.h * 0.5); // pad click: click in place
    await sleep(350);
    const c1 = cursorPos();
    console.log('PAD', JSON.stringify({ modeText, panelClosed, c0, c1 }));

    // 5) stats after a few seconds
    await sleep(1200);
    const st2 = await rc.status();
    console.log('AFTER', JSON.stringify({ clients: st2.clients, live: st2.live, frame: st2.frame, error: st2.error }));
    console.log('PAGE_ERRORS', JSON.stringify(errors));

    // 6) stop (do this before closing the browser: the harness GPU process may die on exit)
    const stopped = await rc.stop();
    console.log('STOPPED', JSON.stringify({ running: stopped.running, port: stopped.port }));
    let refused = false;
    try {
      await fetch(`http://127.0.0.1:${st.port}/ping`);
    } catch (err) {
      refused = true;
    }
    console.log('PORT_CLOSED', refused ? 'PASS' : 'FAIL');
    console.log('LOGS', JSON.stringify(logs));
    try { await browser.close(); } catch (e) { /* ignore */ }
    browser = null;
  } catch (err) {
    console.error('QA_ERROR', err && err.stack ? err.stack : err);
    console.log('LOGS', JSON.stringify(logs));
    if (browser) { try { await browser.close(); } catch (e) { /* ignore */ } }
    try { await rc.stop(); } catch (e) { /* ignore */ }
  }
  app.exit(0);
});
