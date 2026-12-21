// QA: verify pair-failure guidance and hotspot card wording on the packaged build.
const { connect } = require('./qa-lib');

(async () => {
  const { browser, page, shot } = await connect(9227);
  try {
    await page.waitForTimeout(600);
    await page.locator('[data-page="wireless"]').first().click().catch(() => {});
    await page.waitForTimeout(900);
    await shot('qa/83-wireless-pair-tips.jpg');

    // Trigger a real pair attempt against the adb connection port (5555) to check the new message.
    const addr = page.locator('[data-bind="pairEndpoint"]');
    const code = page.locator('[data-bind="pairCode"]');
    await addr.fill('192.168.163.219:5555');
    await code.fill('123456');
    await page.locator('#pair-form button[type="submit"]').click();
    await page.waitForTimeout(9000);
    const result = await page.locator('.form-result').first().innerText().catch(() => '');
    console.log('pair-result:', result.replace(/\s+/g, ' ').slice(0, 200));
    await shot('qa/84-wireless-pair-failed.jpg');

    // Clear the form fields so the user starts clean.
    await addr.fill('');
    await code.fill('');
    await page.waitForTimeout(300);
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
