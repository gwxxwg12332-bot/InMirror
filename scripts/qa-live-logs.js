const { connect } = require('./qa-lib');
(async () => {
  const { browser, page } = await connect(9226);
  await page.locator('.nav-item[data-page="logs"]').click();
  await page.waitForTimeout(500);
  const rows = await page.locator('.log-row').evaluateAll((els) => els.slice(0, 16).map((e) => e.innerText.replace(/\n+/g, ' | ')));
  console.log(rows.join('\n'));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
