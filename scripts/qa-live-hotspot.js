const { connect } = require('./qa-lib');
const assert = (cond, msg) => { if (!cond) throw new Error('ASSERT FAILED: ' + msg); console.log('PASS:', msg); };
(async () => {
  const { browser, page, shot } = await connect(9226);
  await page.waitForTimeout(1500);
  await page.locator('.nav-item[data-page="wireless"]').click();
  await page.waitForTimeout(600);
  await page.locator('[data-action="detect-hotspot"]').click();
  await page.waitForTimeout(1800);
  const res = (await page.locator('.hotspot-result').innerText()).replace(/\n+/g, ' | ');
  console.log('hotspot result:', res);
  assert(await page.locator('.hotspot-result.ok').count() === 1, 'hotspot detected (ok state)');
  assert(res.includes('192.168.206.211'), 'detected Redmi hotspot address 192.168.206.211');
  assert(res.includes('REDMI K80 Ultra'), 'reason mentions the Redmi SSID');
  await page.evaluate(() => { document.getElementById('view').scrollTop = 9999; });
  await page.waitForTimeout(500);
  await shot('qa/70-live-redmi-hotspot.jpg');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
