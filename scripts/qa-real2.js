const { connect } = require('./qa-lib');
const assert = (cond, msg) => { if (!cond) throw new Error('ASSERT FAILED: ' + msg); console.log('PASS:', msg); };
(async () => {
  const { browser, page, shot } = await connect(9223);
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('[console] ' + m.text()); });
  page.on('pageerror', (e) => errors.push('[pageerror] ' + e.message));
  await page.waitForTimeout(1400);
  console.log('url:', page.url());
  console.log('crumbs:', (await page.locator('#crumbs').innerText()).replace(/\n/g, ' '));
  console.log('top chip:', await page.locator('#top-chip').innerText());
  console.log('engine card:', (await page.locator('#engine-card').innerText()).replace(/\n/g, ' | '));
  const engine = await page.locator('#engine-card').innerText();
  assert(engine.includes('scrcpy 5.1') && engine.includes('37.0.4'), 'real engine detected: ' + engine.replace(/\n/g, ' | '));
  await shot('qa/50-real-empty.jpg');

  // settings page engine box
  await page.locator('.nav-item[data-page="settings"]').click();
  await page.waitForTimeout(600);
  const engineBox = await page.locator('.engine-box').innerText();
  console.log('engine box:', engineBox.replace(/\n/g, ' | ').slice(0, 220));
  assert(engineBox.includes('5.1'), 'settings engine box shows version');
  await shot('qa/51-real-settings.jpg');

  // wireless page: real hotspot detection (no USB phone on this machine)
  await page.locator('.nav-item[data-page="wireless"]').click();
  await page.waitForTimeout(600);
  assert(await page.locator('.hotspot-card').count() === 1, 'hotspot card present in real app');
  await page.locator('[data-action="detect-hotspot"]').click();
  await page.waitForTimeout(1600);
  const res = await page.locator('.hotspot-result').innerText();
  console.log('hotspot result:', res.replace(/\n+/g, ' | '));
  const hasResult = (await page.locator('.hotspot-result.warn, .hotspot-result.ok, .hotspot-result.error').count()) === 1;
  assert(hasResult, 'real hotspot detection returned a result');
  await page.evaluate(() => { document.getElementById('view').scrollTop = 9999; });
  await page.waitForTimeout(400);
  await shot('qa/52-real-hotspot.jpg');

  // logs page
  await page.locator('.nav-item[data-page="logs"]').click();
  await page.waitForTimeout(500);
  const logs = await page.locator('.log-row').evaluateAll((els) => els.slice(0, 8).map((e) => e.innerText.replace(/\n+/g, ' | ')));
  console.log('recent logs:/n' + logs.join('\n'));
  console.log('ERRORS:', errors.length ? errors.join('\n') : '(none)');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
