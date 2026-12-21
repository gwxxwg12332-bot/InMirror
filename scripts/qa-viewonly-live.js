const { connect } = require('./qa-lib');
const assert = (cond, msg) => { if (!cond) throw new Error('ASSERT FAILED: ' + msg); console.log('PASS:', msg); };
(async () => {
  const { browser, page, shot } = await connect(9226);
  const errors = [];
  page.on('pageerror', (e) => errors.push('[pageerror] ' + e.message));
  await page.waitForTimeout(1800);
  const cards = await page.locator('.device-card').evaluateAll((els) => els.map((e) => e.innerText.replace(/\n+/g, ' | ').slice(0, 110)));
  console.log('devices:/n' + cards.join('\n'));
  assert(cards.some((c) => c.includes('REDMI K80 Ultra')), 'Redmi device visible in mirror page');

  // turn off mouse/keyboard control
  const toggle = page.locator('[data-action="mirror-toggle"][data-key="control"]');
  assert(await toggle.count() === 1, 'control toggle exists in mirror settings');
  const before = await toggle.getAttribute('aria-checked');
  if (before === 'true') { await toggle.click(); await page.waitForTimeout(500); }
  assert(await toggle.getAttribute('aria-checked') === 'false', 'control toggle turned off');
  await shot('qa/72-viewonly-toggle-off.jpg');

  // start mirror on the wireless device
  const wirelessSerial = '192.168.206.211:5555';
  const startBtn = page.locator(`[data-action="mirror-start"][data-serial="${wirelessSerial}"]`);
  assert(await startBtn.count() === 1, 'wireless device has start button');
  await startBtn.click();
  await page.waitForTimeout(6500);
  const strips = await page.locator('.session-strip').evaluateAll((els) => els.map((e) => e.innerText.replace(/\n+/g, ' | ')));
  console.log('session strips:', JSON.stringify(strips));
  assert(strips.length === 1, 'one mirror session running');
  assert(strips[0].includes('仅观看模式'), 'session strip shows view-only note');

  // check logs for errors
  await page.locator('.nav-item[data-page="logs"]').click();
  await page.waitForTimeout(600);
  const logs = await page.locator('.log-row').evaluateAll((els) => els.slice(0, 10).map((e) => e.innerText.replace(/\n+/g, ' | ')));
  console.log('recent logs:/n' + logs.join('\n'));
  const recentBad = logs.slice(0, 5).some((l) => /投屏异常|INJECT_EVENTS|拒绝/.test(l));
  console.log('recent mirror error:', recentBad);
  await page.locator('.nav-item[data-page="mirror"]').click();
  await page.waitForTimeout(600);
  await shot('qa/73-viewonly-running.jpg');
  console.log('errors:', errors.join('\n') || '(none)');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
