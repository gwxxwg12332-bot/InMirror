const { connect } = require('./qa-lib');
(async () => {
  const { browser, page, shot } = await connect(9226);
  const errors = [];
  page.on('pageerror', (e) => errors.push('[pageerror] ' + e.message));
  await page.locator('.nav-item[data-page="wireless"]').click();
  await page.waitForTimeout(500);
  // refresh so the USB device is picked up
  await page.evaluate(() => { const b = document.querySelector('[data-action="refresh-devices"]'); if (b) b.click(); });
  await page.waitForTimeout(2500);
  const selectHtml = await page.locator('.usb-device-field select').evaluate((el) => ({ disabled: el.disabled, options: [...el.options].map((o) => o.textContent), value: el.value })).catch(() => null);
  console.log('USB select:', JSON.stringify(selectHtml));
  const btn = await page.locator('[data-action="enable-wireless"]').evaluate((el) => ({ disabled: el.disabled, text: el.innerText.trim() }));
  console.log('enable button:', JSON.stringify(btn));
  if (!selectHtml || selectHtml.disabled) { console.log('NO USB DEVICE VISIBLE'); await browser.close(); return; }

  await page.evaluate(() => document.querySelector('[data-action="enable-wireless"]').click());
  // wait for the result block to appear next to the button
  let result = '';
  for (let i = 0; i < 30; i += 1) {
    await page.waitForTimeout(1000);
    result = await page.locator('[data-action="enable-wireless"] + .form-result').innerText().catch(() => '');
    const busy = await page.locator('[data-action="enable-wireless"]').isDisabled().catch(() => false);
    console.log(`t=${i + 1}s busy=${busy} result=${result.replace(/\n+/g, ' | ').slice(0, 140)}`);
    if (result && !busy) break;
  }
  await page.waitForTimeout(1500);
  const toast = await page.locator('#toasts').innerText().catch(() => '');
  console.log('toast:', toast.replace(/\n+/g, ' | '));
  await page.evaluate(() => { document.getElementById('view').scrollTop = 9999; });
  await page.waitForTimeout(400);
  await shot('qa/71-live-enable-wireless.jpg');
  console.log('errors:', errors.join('\n') || '(none)');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
