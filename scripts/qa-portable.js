const { connect } = require('./qa-lib');
const assert = (cond, msg) => { if (!cond) throw new Error('ASSERT FAILED: ' + msg); console.log('PASS:', msg); };
(async () => {
  const { browser, page, shot } = await connect(9225);
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('[console] ' + m.text()); });
  page.on('pageerror', (e) => errors.push('[pageerror] ' + e.message));
  await page.waitForTimeout(1600);
  console.log('url:', page.url());
  const engine = await page.locator('#engine-card').innerText();
  console.log('engine card:', engine.replace(/\n/g, ' | '));
  assert(engine.includes('投屏引擎就绪') && engine.includes('scrcpy 5.1'), 'packaged engine resolved from resources');
  await shot('qa/60-packaged-empty.jpg');

  await page.locator('.nav-item[data-page="wireless"]').click();
  await page.waitForTimeout(600);
  assert(await page.locator('.hotspot-card').count() === 1, 'hotspot card in packaged build');
  await page.locator('[data-action="detect-hotspot"]').click();
  await page.waitForTimeout(1600);
  const res = await page.locator('.hotspot-result').innerText();
  console.log('hotspot:', res.replace(/\n+/g, ' | '));
  assert((await page.locator('.hotspot-result.warn, .hotspot-result.ok, .hotspot-result.error').count()) === 1, 'hotspot detection works in packaged build');

  await page.locator('.nav-item[data-page="settings"]').click();
  await page.waitForTimeout(600);
  const box = await page.locator('.engine-box').innerText();
  console.log('engine box:', box.replace(/\n/g, ' | ').slice(0, 240));
  assert(box.includes('app.asar') || box.includes('resources\\scrcpy') || box.includes('resources/scrcpy') || box.includes('应用内置'), 'engine path inside packaged resources');
  console.log('ERRORS:', errors.length ? errors.join('\n') : '(none)');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
