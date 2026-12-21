const { connect } = require('./qa-lib');
(async () => {
  const { browser, page } = await connect(9226);
  console.log('toasts:', (await page.locator('#toasts').innerText().catch(() => '')).replace(/\n+/g, ' | '));
  await page.locator('.nav-item[data-page="logs"]').click();
  await page.waitForTimeout(500);
  const logs = await page.locator('.log-row').evaluateAll((els) => els.slice(0, 8).map((e) => e.innerText.replace(/\n+/g, ' | ')));
  console.log(logs.join('\n'));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
