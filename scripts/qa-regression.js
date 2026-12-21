const { connect } = require('./qa-lib');
const assert = (cond, msg) => { if (!cond) throw new Error('ASSERT FAILED: ' + msg); console.log('PASS:', msg); };

(async () => {
  const { browser, page, shot } = await connect(9222);
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('[console] ' + m.text()); });
  page.on('pageerror', (e) => errors.push('[pageerror] ' + e.message));
  await page.reload();
  await page.waitForTimeout(1000);

  // --- mirror page ---
  assert((await page.locator('#crumbs').innerText()).includes('投屏'), 'default page is mirror');
  assert(await page.locator('.device-card').count() === 2, 'two demo devices rendered');
  assert(await page.locator('.session-strip').count() === 1, 'one running demo session');
  await page.locator('[data-action="mirror-preset"][data-preset="ultra"]').click();
  await page.waitForTimeout(250);
  assert(await page.locator('[data-preset="ultra"]').evaluate((el) => el.classList.contains('active')), 'preset ultra active');
  await page.locator('details.advanced summary').click();
  await page.waitForTimeout(200);
  await page.locator('[data-action="mirror-toggle"][data-key="record"]').click();
  await page.waitForTimeout(250);
  assert(await page.locator('.record-hint').count() === 1, 'record hint appears');
  await page.locator('[data-action="mirror-stop"]').click();
  await page.waitForTimeout(800);
  assert(await page.locator('.session-strip').count() === 0, 'session stopped');
  await page.locator('[data-action="mirror-start"][data-serial="XM14DEMO001"]').click();
  await page.waitForTimeout(700);
  assert(await page.locator('.session-strip').count() === 1, 'session restarted');
  assert(await page.locator('.session-rec').count() === 1, 'recording badge visible');
  await page.locator('[data-action="screenshot"][data-serial="192.168.1.36:37125"]').click();
  await page.waitForTimeout(900);
  assert((await page.locator('#toasts').innerText()).includes('截图已保存'), 'screenshot toast shown');
  await page.waitForTimeout(3600);
  await shot('qa/40-mirror.jpg');

  // --- tools page ---
  await page.locator('.nav-item[data-page="tools"]').click();
  await page.waitForTimeout(500);
  assert(await page.locator('#shot-region img').count() === 1, 'screenshot preview present');
  await page.locator('.dropzone[data-drop="send"]').click();
  await page.waitForTimeout(2800);
  assert(await page.locator('#push-list .transfer-item.done').count() === 3, 'three files pushed');
  await page.locator('.dropzone[data-drop="apk"]').click();
  await page.waitForTimeout(1600);
  assert((await page.locator('#apk-status').innerText()).includes('安装成功'), 'apk install done');
  await page.locator('.chip-btn[data-path="/sdcard/DCIM/Camera"]').click();
  await page.locator('#pull-form button[type="submit"]').click();
  await page.waitForTimeout(1300);
  assert((await page.locator('#pull-status').innerText()).includes('Camera'), 'pull result shown');
  await page.locator('[data-action="tools-screenshot"]').click();
  await page.waitForTimeout(1000);
  assert((await page.locator('#shot-region .shot-meta').innerText()).includes('.png'), 'new screenshot shown');
  await shot('qa/41-tools.jpg');

  // --- wireless page ---
  await page.locator('.nav-item[data-page="wireless"]').click();
  await page.waitForTimeout(500);
  const stepHeights = await page.locator('.mini-steps > div').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
  assert(stepHeights.every((h) => h < 40), 'mini steps single-line: ' + stepHeights.join(','));
  await page.locator('#pair-form button[type="submit"]').click();
  await page.waitForTimeout(200);
  assert((await page.locator('#pair-form + .form-result').innerText()).includes('配对地址'), 'empty pair address validation');
  await page.locator('[data-bind="pairEndpoint"]').fill('192.168.1.23:37123');
  await page.locator('[data-bind="pairCode"]').fill('123');
  await page.locator('#pair-form button[type="submit"]').click();
  await page.waitForTimeout(200);
  assert((await page.locator('#pair-form + .form-result').innerText()).includes('6 位数字'), '6-digit code validation');
  await page.locator('[data-bind="pairCode"]').fill('000000');
  await page.locator('#pair-form button[type="submit"]').click();
  await page.waitForTimeout(1200);
  assert((await page.locator('#pair-form + .form-result').innerText()).includes('不正确'), 'wrong pairing code error');
  await page.locator('[data-bind="pairCode"]').fill('654321');
  await page.locator('#pair-form button[type="submit"]').click();
  await page.waitForTimeout(1200);
  assert((await page.locator('#pair-form + .form-result').innerText()).includes('配对成功'), 'pairing success');
  assert(await page.locator('[data-bind="connectEndpoint"]').inputValue() === '192.168.1.23:', 'connect endpoint prefilled');
  await page.locator('[data-bind="connectEndpoint"]').fill('192.168.1.23:37099');
  await page.locator('#connect-form button[type="submit"]').click();
  await page.waitForTimeout(1100);
  assert((await page.locator('#connect-form + .form-result').innerText()).includes('已连接'), 'connect success');
  assert(await page.locator('.wireless-device-row').count() === 2, 'two wireless devices listed');

  // enable wireless via USB
  await page.evaluate(() => document.querySelector('[data-action="enable-wireless"]').click());
  await page.waitForTimeout(1800);
  assert((await page.locator('[data-action="enable-wireless"] + .form-result').innerText()).includes('已开启无线连接'), 'usb wireless enable success');
  assert(await page.locator('.wireless-device-row').count() === 3, 'three wireless devices after enable');

  // hotspot detection
  await page.evaluate(() => document.querySelector('[data-action="detect-hotspot"]').click());
  await page.waitForTimeout(1000);
  assert(await page.locator('.hotspot-result.ok').count() === 1, 'hotspot detection ok');
  assert((await page.locator('.hotspot-result').innerText()).includes('192.168.43.1'), 'hotspot ip shown');
  assert((await page.locator('.hotspot-result').innerText()).includes('热点地址'), 'hotspot meta shows address');
  assert(!(await page.locator('.hotspot-result').innerText()).includes('手机网卡'), 'no bogus phone nic label for gateway detection');
  await page.locator('.hotspot-actions [data-target="pair"]').click();
  await page.waitForTimeout(300);
  assert(await page.locator('[data-bind="pairEndpoint"]').inputValue() === '192.168.43.1:', 'hotspot fills pair endpoint');

  // disconnect first wireless device
  await page.evaluate(() => { const b = document.querySelector('.wireless-device-row [data-action="wireless-disconnect"]'); if (b) b.click(); });
  await page.waitForTimeout(700);
  assert(await page.locator('.wireless-device-row').count() === 2, 'wireless device disconnected');

  // --- logs ---
  await page.locator('.nav-item[data-page="logs"]').click();
  await page.waitForTimeout(400);
  const allCount = await page.locator('.log-row').count();
  assert(allCount >= 8, 'logs recorded: ' + allCount);
  await page.locator('[data-action="log-filter"][data-level="warn"]').click();
  await page.waitForTimeout(200);
  assert(await page.locator('.log-row').count() >= 1, 'warn filter works');
  assert(await page.locator('.log-row.level-error').count() === 0, 'warn filter shows no error rows');
  await page.locator('[data-action="log-filter"][data-level="all"]').click();
  await page.locator('[data-action="logs-copy"]').click();
  await page.waitForTimeout(350);
  assert((await page.locator('#toasts').innerText()).includes('已复制'), 'copy logs toast');
  await page.locator('[data-action="logs-clear"]').click();
  await page.waitForTimeout(350);
  assert(await page.locator('.log-row').count() === 0, 'logs cleared');

  // --- settings + dark theme ---
  await page.locator('.nav-item[data-page="settings"]').click();
  await page.waitForTimeout(500);
  await page.evaluate(() => { document.getElementById('view').scrollTop = 9999; });
  await page.waitForTimeout(300);
  assert(await page.locator('.oss-row').count() === 3, 'three OSS projects credited');
  assert((await page.locator('.engine-box').innerText()).includes('scrcpy 5.1'), 'engine box shows scrcpy version');
  await page.evaluate(() => { document.getElementById('view').scrollTop = 0; });
  await page.waitForTimeout(250);
  await page.evaluate(() => document.querySelector('[data-action="set-theme"][data-theme="dark"]').click());
  await page.waitForTimeout(500);
  assert(await page.evaluate(() => document.documentElement.dataset.theme) === 'dark', 'dark theme applied');
  await page.locator('.nav-item[data-page="wireless"]').click();
  await page.waitForTimeout(500);
  await page.evaluate(() => { const el = document.querySelector('.hotspot-card'); if (el) el.scrollIntoView({ block: 'center' }); });
  await page.waitForTimeout(400);
  await shot('qa/42-wireless-hotspot-dark.jpg');
  await page.locator('#theme-toggle').click();
  await page.waitForTimeout(400);
  assert(await page.evaluate(() => document.documentElement.dataset.theme) === 'light', 'light theme restored');

  console.log('ERRORS:', errors.length ? errors.join('\n') : '(none)');
  await browser.close();
})().catch((err) => { console.error(err); process.exit(1); });
