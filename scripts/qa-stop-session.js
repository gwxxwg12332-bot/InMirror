const { connect } = require('./qa-lib');
(async () => {
  const { browser, page } = await connect(9226);
  const btn = page.locator('[data-action="mirror-stop"]').first();
  if (await btn.count()) { await btn.click(); await page.waitForTimeout(1500); console.log('stopped via app'); }
  else console.log('no running session');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
