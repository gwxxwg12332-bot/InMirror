// QA: Alt+O / Alt+Shift+O client shortcuts re-toggle the phone screen while mirroring.
const { execFileSync } = require('child_process');
const path = require('path');
const { connect } = require('./qa-lib');

const ADB = path.join(__dirname, '..', 'resources', 'scrcpy', 'adb.exe');
const SERIAL = '192.168.163.219:5555';
const adb = (args) => {
  try { return execFileSync(ADB, ['-s', SERIAL, ...args], { encoding: 'utf8', timeout: 8000 }).trim(); }
  catch (err) { return `${err.stdout || ''}${err.stderr || ''}`.trim(); }
};
const powerMode = () => (adb(['shell', 'dumpsys SurfaceFlinger']).match(/powerMode=(\w+)/) || [])[1];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const send = (action) => execFileSync('python', [path.join(__dirname, 'send-input.py'), '映屏 · REDMI', action], { encoding: 'utf8', timeout: 15000 });
const assert = (cond, msg) => { if (!cond) throw new Error('ASSERT: ' + msg); console.log('ok  ' + msg); };

(async () => {
  const { browser, page, shot } = await connect(9227);
  try {
    await page.waitForTimeout(800);
    await page.locator('[data-page="mirror"]').first().click().catch(() => {});
    await page.waitForTimeout(1000);
    const adv = page.locator('details.advanced');
    if (await adv.count() && !(await adv.first().evaluate((el) => el.open))) {
      await adv.locator('summary').first().click();
      await page.waitForTimeout(400);
    }
    const desc = await page.locator('[data-action="mirror-toggle"][data-key="turnScreenOff"]').innerText();
    assert(desc.includes('Alt+O'), 'turnScreenOff description mentions Alt+O');
    const turnOff = page.locator('[data-action="mirror-toggle"][data-key="turnScreenOff"]');
    const isOn = async () => (await turnOff.getAttribute('aria-checked')) === 'true';
    if (!(await isOn())) { await turnOff.click(); await page.waitForTimeout(300); }
    await shot('qa/87-screen-off-hint.jpg');

    await page.locator('[data-action="mirror-start"]').first().click();
    await page.waitForTimeout(5000);
    assert(powerMode() === 'Off', `screen off after start (got ${powerMode()})`);

    // Simulate the phone screen getting lit, then use the client shortcuts.
    send('screenon'); await sleep(1200);
    assert(powerMode() === 'On', `Alt+Shift+O turns screen on (got ${powerMode()})`);
    send('screenoff'); await sleep(1200);
    assert(powerMode() === 'Off', `Alt+O turns screen off again (got ${powerMode()})`);

    await page.locator('[data-action="mirror-stop"]').first().click();
    await page.waitForTimeout(3500);
    const t = adb(['shell', 'settings get system screen_off_timeout']);
    assert(t === '60000', `timeout restored (got ${t})`);
    if (await isOn()) { await turnOff.click(); await page.waitForTimeout(300); }
    console.log('ALT_O_QA_OK');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error('QA FAILED:', err.message); process.exit(1); });
