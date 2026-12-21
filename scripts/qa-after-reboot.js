const { connect } = require('./qa-lib');
const assert = (cond, msg) => { if (!cond) throw new Error('ASSERT FAILED: ' + msg); console.log('PASS:', msg); };
(async () => {
  const { browser, page, shot } = await connect(9226);
  const errors = [];
  page.on('pageerror', (e) => errors.push('[pageerror] ' + e.message));
  await page.waitForTimeout(1200);

  // 1) refresh + enable wireless over USB
  await page.locator('.nav-item[data-page="wireless"]').click();
  await page.waitForTimeout(500);
  await page.evaluate(() => { const b = document.querySelector('[data-action="refresh-devices"]'); if (b) b.click(); });
  await page.waitForTimeout(2600);
  const sel = await page.locator('.usb-device-field select').evaluate((el) => ({ disabled: el.disabled, options: [...el.options].map((o) => o.textContent) })).catch(() => null);
  console.log('USB select:', JSON.stringify(sel));
  assert(sel && !sel.disabled, 'USB device visible after reboot');

  await page.evaluate(() => document.querySelector('[data-action="enable-wireless"]').click());
  let result = '';
  for (let i = 0; i < 30; i += 1) {
    await page.waitForTimeout(1000);
    result = await page.locator('[data-action="enable-wireless"] + .form-result').innerText().catch(() => '');
    const busy = await page.locator('[data-action="enable-wireless"]').isDisabled().catch(() => false);
    if (result && !busy) break;
  }
  console.log('enable result:', result.replace(/\n+/g, ' | '));
  assert(result.includes('已通过手机热点开启无线连接'), 'wireless enabled via new hotspot address');

  // 2) mirror page: turn control back on
  await page.locator('.nav-item[data-page="mirror"]').click();
  await page.waitForTimeout(700);
  const toggle = page.locator('[data-action="mirror-toggle"][data-key="control"]');
  if (await toggle.getAttribute('aria-checked') === 'false') {
    await toggle.click();
    await page.waitForTimeout(600);
  }
  assert(await toggle.getAttribute('aria-checked') === 'true', 'mouse/keyboard control turned back on');

  // 3) start mirror on the wireless device
  const serials = await page.locator('[data-action="mirror-start"]').evaluateAll((els) => els.map((e) => e.dataset.serial));
  console.log('start buttons:', JSON.stringify(serials));
  const wirelessSerial = serials.find((s) => s && s.includes(':'));
  assert(!!wirelessSerial, 'wireless device has start button: ' + wirelessSerial);
  await page.locator(`[data-action="mirror-start"][data-serial="${wirelessSerial}"]`).click();
  await page.waitForTimeout(7000);

  const strips = await page.locator('.session-strip').evaluateAll((els) => els.map((e) => e.innerText.replace(/\n+/g, ' | ')));
  console.log('session strips:', JSON.stringify(strips));
  await page.locator('.nav-item[data-page="logs"]').click();
  await page.waitForTimeout(600);
  const logs = await page.locator('.log-row').evaluateAll((els) => els.slice(0, 8).map((e) => e.innerText.replace(/\n+/g, ' | ')));
  console.log('recent logs:/n' + logs.join('\n'));
  const bad = logs.slice(0, 4).some((l) => /投屏异常|INJECT_EVENTS|拒绝控制/.test(l));
  console.log('mirror error after reboot:', bad);
  await page.locator('.nav-item[data-page="mirror"]').click();
  await page.waitForTimeout(700);
  await shot('qa/80-after-reboot-mirror.jpg');
  console.log('errors:', errors.join('\n') || '(none)');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
