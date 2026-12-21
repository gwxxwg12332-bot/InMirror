'use strict';

/**
 * UI QA for the phone page's customizable toolbar + two-finger swipe mode.
 * Serves renderer/reverse.html on 127.0.0.1 and drives it in headless Edge
 * with a fake WebSocket that records every control message.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

(async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'reverse.html'));
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const url = `http://127.0.0.1:${port}/`;

  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const context = await browser.newContext({ viewport: { width: 420, height: 860 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    window.__sent = [];
    function FakeWS(u) {
      this.url = u;
      this.readyState = 0;
      window.__ws = this;
      var self = this;
      setTimeout(function () { self.readyState = 1; if (self.onopen) self.onopen(); }, 10);
    }
    FakeWS.prototype.send = function (d) { try { window.__sent.push(JSON.parse(d)); } catch (e) { /* ignore */ } };
    FakeWS.prototype.close = function () { this.readyState = 3; };
    window.WebSocket = FakeWS;
  });

  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(300);

  const labels = () => page.$$eval('#key-grid .key', (els) => els.map((e) => e.textContent));
  console.log('DEFAULT_KEYS', JSON.stringify(await labels()));

  // open panel, tap right-click and enter
  await page.locator('#menu-btn').tap();
  await page.waitForTimeout(250);
  await page.evaluate(() => { window.__sent = []; });
  await page.locator('#key-grid .key').first().tap();
  await page.locator('#key-grid .key', { hasText: '回车' }).tap();
  await page.waitForTimeout(150);
  console.log('TAPS', JSON.stringify(await page.evaluate(() => window.__sent)));

  // edit mode: add K, ensure no duplicate, delete first key, reset
  await page.locator('#custom-btn').tap();
  await page.waitForTimeout(120);
  const editState = await page.evaluate(() => ({
    btnText: document.getElementById('custom-btn').textContent,
    gridEdit: document.getElementById('key-grid').classList.contains('edit'),
    catalogShown: document.getElementById('catalog').classList.contains('show'),
    chips: document.querySelectorAll('#catalog .chip').length
  }));
  console.log('EDIT_ON', JSON.stringify(editState));
  await page.locator('#catalog .chip[data-cat="tap:k"]').tap();
  await page.locator('#catalog .chip[data-cat="tap:k"]').tap();
  await page.waitForTimeout(100);
  let keys = await labels();
  console.log('ADD_K', JSON.stringify({ count: keys.length, kCount: keys.filter((x) => x === 'K').length }));

  await page.locator('#key-grid .key').first().tap(); // delete 右键 in edit mode
  await page.waitForTimeout(100);
  keys = await labels();
  console.log('DEL_FIRST', JSON.stringify({ count: keys.length, first: keys[0] }));

  await page.locator('#reset-keys-btn').tap();
  await page.waitForTimeout(100);
  keys = await labels();
  console.log('RESET', JSON.stringify({ count: keys.length, hasRclick: keys.includes('右键'), hasK: keys.includes('K') }));

  // add K again, then reload to check persistence
  await page.locator('#catalog .chip[data-cat="tap:k"]').tap();
  await page.waitForTimeout(100);
  await page.locator('#custom-btn').tap(); // finish editing
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(300);
  keys = await labels();
  console.log('PERSIST', JSON.stringify({ count: keys.length, hasK: keys.includes('K') }));

  // two-finger swipe tests (CDP touch)
  await page.locator('#menu-btn').tap();
  await page.waitForTimeout(250);
  const cdp = await context.newCDPSession(page);
  async function twoFingerSwipe(dy) {
    await page.evaluate(() => { window.__sent = []; });
    const y0 = 420;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 160, y: y0, id: 1 }, { x: 240, y: y0, id: 2 }] });
    for (let i = 1; i <= 6; i += 1) {
      const y = y0 + (dy * i) / 6;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 160, y, id: 1 }, { x: 240, y, id: 2 }] });
      await page.waitForTimeout(16);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(120);
    const sent = await page.evaluate(() => window.__sent);
    return sent.filter((m) => m.t === 'wheel').reduce((sum, m) => sum + m.delta, 0);
  }
  // panel is open; close it so swipes hit the stage
  await page.locator('#backdrop').tap({ position: { x: 10, y: 10 } });
  await page.waitForTimeout(300);

  const invDown = await twoFingerSwipe(120);
  const invUp = await twoFingerSwipe(-120);
  console.log('SWIPE_INVERT', JSON.stringify({ down: invDown, up: invUp }));

  await page.locator('#menu-btn').tap();
  await page.waitForTimeout(250);
  await page.locator('#swipe-seg button[data-swipe="normal"]').tap();
  await page.locator('#backdrop').tap({ position: { x: 10, y: 10 } });
  await page.waitForTimeout(300);
  const normDown = await twoFingerSwipe(120);
  console.log('SWIPE_NORMAL', JSON.stringify({ down: normDown }));

  await page.locator('#menu-btn').tap();
  await page.waitForTimeout(250);
  await page.locator('#swipe-seg button[data-swipe="off"]').tap();
  await page.locator('#backdrop').tap({ position: { x: 10, y: 10 } });
  await page.waitForTimeout(300);
  const offDown = await twoFingerSwipe(120);
  console.log('SWIPE_OFF', JSON.stringify({ down: offDown }));

  console.log('PAGE_ERRORS', JSON.stringify(errors));
  await browser.close();
  server.close();
})().catch((err) => { console.error('QA_ERR', err && err.stack ? err.stack : err); process.exit(1); });
