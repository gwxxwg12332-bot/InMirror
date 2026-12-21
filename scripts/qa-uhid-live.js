const { connect } = require('./qa-lib');
const assert = (cond, msg) => { if (!cond) throw new Error('ASSERT FAILED: ' + msg); console.log('PASS:', msg); };
(async () => {
  const { browser, page, shot } = await connect(9227);
  const errors = [];
  page.on('pageerror', (e) => errors.push('[pageerror] ' + e.message));
  await page.waitForTimeout(2200);

  const cards = await page.locator('.device-card').evaluateAll((els) => els.map((e) => e.innerText.replace(/\n+/g, ' | ').slice(0, 120)));
  console.log('devices:\n' + cards.join('\n'));
  assert(cards.some((c) => c.includes('REDMI K80 Ultra')), 'Redmi device visible in mirror page');

  // 1. ensure control is ON
  const toggle = page.locator('[data-action="mirror-toggle"][data-key="control"]');
  assert(await toggle.count() === 1, 'control toggle exists');
  if ((await toggle.getAttribute('aria-checked')) !== 'true') {
    await toggle.click();
    await page.waitForTimeout(500);
  }
  assert(await toggle.getAttribute('aria-checked') === 'true', 'control toggle is on');

  // 2. ensure input mode is auto (default) via the advanced select
  await page.locator('details.advanced summary').click();
  await page.waitForTimeout(300);
  const inputSel = page.locator('#mirror-input');
  assert(await inputSel.count() === 1, 'input mode select exists');
  await inputSel.selectOption('auto');
  await page.waitForTimeout(500);
  assert(await page.locator('#mirror-input').inputValue() === 'auto', 'input mode saved as auto');
  await shot('qa/80-uhid-settings.jpg');

  // 3. start mirroring the wireless Redmi device
  const startBtn = page.locator('[data-action="mirror-start"]').first();
  const serial = await startBtn.getAttribute('data-serial');
  console.log('starting serial:', serial);
  await startBtn.click();
  await page.waitForTimeout(7000);

  const strips = await page.locator('.session-strip').evaluateAll((els) => els.map((e) => e.innerText.replace(/\n+/g, ' | ')));
  console.log('session strips:', JSON.stringify(strips));
  assert(strips.length === 1, 'one mirror session running');
  assert(strips[0].includes('虚拟键鼠（UHID）'), 'session strip shows UHID input mode');
  await shot('qa/81-uhid-running.jpg');

  // 4. check logs
  await page.locator('.nav-item[data-page="logs"]').click();
  await page.waitForTimeout(700);
  const logs = await page.locator('.log-row').evaluateAll((els) => els.slice(0, 12).map((e) => e.innerText.replace(/\n+/g, ' | ')));
  console.log('recent logs:\n' + logs.join('\n'));
  assert(logs.some((l) => l.includes('启用虚拟键鼠（UHID）')), 'log notes UHID auto-selected');
  assert(logs.some((l) => l.includes('--keyboard=uhid') && l.includes('--mouse=uhid')), 'scrcpy args include uhid keyboard/mouse');
  assert(logs.some((l) => l.includes('--keep-active')), 'scrcpy args include --keep-active for HyperOS');
  const bad = logs.slice(0, 6).some((l) => /投屏异常|INJECT_EVENTS|拒绝/.test(l));
  assert(!bad, 'no INJECT_EVENTS / mirror errors in recent logs');

  await page.locator('.nav-item[data-page="mirror"]').click();
  await page.waitForTimeout(500);
  console.log('errors:', errors.join('\n') || '(none)');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
