const { connect } = require('./qa-lib');
const assert = (cond, msg) => { if (!cond) throw new Error('ASSERT FAILED: ' + msg); console.log('PASS:', msg); };

(async () => {
  const { browser, page, shot } = await connect(9222);
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('[console] ' + m.text()); });
  page.on('pageerror', (e) => errors.push('[pageerror] ' + e.message));
  await page.reload();
  await page.waitForTimeout(1000);

  await page.locator('.nav-item[data-page="wireless"]').click();
  await page.waitForTimeout(500);
  assert(await page.locator('.hotspot-card').count() === 1, 'hotspot card rendered');
  assert(await page.locator('.hotspot-steps > div').count() === 3, 'three hotspot steps');
  assert(await page.locator('[data-action="detect-hotspot"]').count() === 1, 'detect button present');
  await page.evaluate(() => { document.getElementById('view').scrollTop = 9999; });
  await page.waitForTimeout(400);
  await shot('qa/30-hotspot-idle.jpg');

  // detect
  await page.locator('[data-action="detect-hotspot"]').click();
  await page.waitForTimeout(1100);
  assert(await page.locator('.hotspot-result.ok').count() === 1, 'hotspot result ok shown');
  const resText = await page.locator('.hotspot-result').innerText();
  assert(resText.includes('192.168.43.1'), 'result shows hotspot ip');
  assert(await page.locator('.hotspot-actions [data-target="pair"]').count() === 1, 'fill pair button present');
  assert(await page.locator('.hotspot-actions [data-target="connect"]').count() === 1, 'fill connect button present');
  await page.evaluate(() => { document.getElementById('view').scrollTop = 9999; });
  await page.waitForTimeout(300);
  await shot('qa/31-hotspot-detected.jpg');

  // fill pair
  await page.locator('.hotspot-actions [data-target="pair"]').click();
  await page.waitForTimeout(400);
  assert(await page.locator('[data-bind="pairEndpoint"]').inputValue() === '192.168.43.1:', 'pair endpoint filled');
  // fill connect
  await page.locator('.hotspot-actions [data-target="connect"]').click();
  await page.waitForTimeout(400);
  assert(await page.locator('[data-bind="connectEndpoint"]').inputValue() === '192.168.43.1:', 'connect endpoint filled');
  const focused = await page.evaluate(() => document.activeElement && document.activeElement.dataset.bind);
  assert(focused === 'connectEndpoint', 'focus moved to connect input');

  // pair with hotspot endpoint + code, then connect
  await page.locator('[data-bind="pairEndpoint"]').fill('192.168.43.1:37123');
  await page.locator('[data-bind="pairCode"]').fill('246810');
  await page.locator('#pair-form button[type="submit"]').click();
  await page.waitForTimeout(1200);
  assert((await page.locator('#pair-form + .form-result').innerText()).includes('配对成功'), 'pair success over hotspot address');
  const connectVal = await page.locator('[data-bind="connectEndpoint"]').inputValue();
  assert(connectVal.startsWith('192.168.43.1:'), 'connect endpoint kept hotspot host: ' + connectVal);
  await page.locator('[data-bind="connectEndpoint"]').fill('192.168.43.1:37099');
  await page.locator('#connect-form button[type="submit"]').click();
  await page.waitForTimeout(1100);
  assert((await page.locator('#connect-form + .form-result').innerText()).includes('已连接'), 'connect success over hotspot address');
  await page.waitForTimeout(600);
  await page.evaluate(() => { document.getElementById('view').scrollTop = 0; });
  await page.waitForTimeout(400);
  await shot('qa/32-hotspot-connected.jpg');

  console.log('ERRORS:', errors.length ? errors.join('\n') : '(none)');
  await browser.close();
})().catch((err) => { console.error(err); process.exit(1); });
