// QA: verify "turn screen off" keeps the Redmi awake past the 60s auto-lock, and that
// the screen-off timeout is restored after stopping. Run against the packaged app on CDP 9227.
const { execFileSync } = require('child_process');
const path = require('path');
const { connect } = require('./qa-lib');

const ADB = path.join(__dirname, '..', 'resources', 'scrcpy', 'adb.exe');
const SERIAL = '192.168.163.219:5555';

function adb(args) {
  try {
    return execFileSync(ADB, ['-s', SERIAL, ...args], { encoding: 'utf8', timeout: 8000 }).trim();
  } catch (err) {
    return `${(err.stdout || '')}${(err.stderr || '')}${err.message}`.trim();
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => { if (!cond) throw new Error('ASSERT: ' + msg); console.log('ok  ' + msg); };

(async () => {
  const { browser, page, shot } = await connect(9227);
  try {
    await page.waitForTimeout(800);
    await page.locator('[data-page="mirror"]').first().click().catch(() => {});
    await page.waitForTimeout(1200);

    // Open advanced options and make sure the new toggles are present.
    const adv = page.locator('details.advanced');
    if (await adv.count()) {
      const open = await adv.first().evaluate((el) => el.open);
      if (!open) await adv.locator('summary').first().click();
      await page.waitForTimeout(500);
    }
    const turnOff = page.locator('[data-action="mirror-toggle"][data-key="turnScreenOff"]');
    assert(await turnOff.count() === 1, 'turnScreenOff toggle exists');
    // The experimental virtual display (blank launcher on MIUI/HyperOS) is hidden from the UI.
    assert(await page.locator('[data-action="mirror-toggle"][data-key="newDisplay"]').count() === 0, 'newDisplay toggle removed from UI');
    const isOn = async (loc) => (await loc.getAttribute('aria-checked')) === 'true';
    if (!(await isOn(turnOff))) { await turnOff.click(); await page.waitForTimeout(400); }
    assert(await isOn(turnOff), 'turnScreenOff enabled');
    await shot('qa/85-screen-off-settings.jpg');

    // Stop any previous session.
    const stopBtn = page.locator('[data-action="mirror-stop"]');
    if (await stopBtn.count()) { await stopBtn.first().click(); await page.waitForTimeout(3000); }

    // Start mirroring.
    const startBtn = page.locator('[data-action="mirror-start"]').first();
    await startBtn.click();
    await page.waitForTimeout(5000);
    const note = await page.locator('.session-note').first().innerText().catch(() => '');
    console.log('session-note:', note.replace(/\s+/g, ' ').slice(0, 140));
    await shot('qa/86-screen-off-running.jpg');

    const t0 = await adb(['shell', 'settings get system screen_off_timeout']);
    assert(t0 === '1800000', `screen_off_timeout extended to 1800000 (got ${t0})`);
    const sf0 = adb(['shell', 'dumpsys SurfaceFlinger']).split('\n').filter((l) => /powerMode=/.test(l)).slice(0, 4).join(' ');
    assert(/powerMode=Off/.test(sf0), 'main display powerMode=Off');

    // Idle past the stock 60s timeout.
    await sleep(65000);
    const wake = await adb(['shell', 'dumpsys power']);
    assert(/mWakefulness=Awake/.test(wake), 'still Awake after 65s idle');
    const win = await adb(['shell', 'dumpsys window']);
    assert(/isKeyguardShowing=false/.test(win), 'keyguard not showing after 65s idle');
    const sf1 = adb(['shell', 'dumpsys SurfaceFlinger']).split('\n').filter((l) => /powerMode=/.test(l)).slice(0, 4).join(' ');
    assert(/powerMode=Off/.test(sf1), 'main display still Off after 65s idle');

    // Stop mirroring and verify the original timeout is restored.
    await page.locator('[data-action="mirror-stop"]').first().click();
    await page.waitForTimeout(3500);
    const t1 = await adb(['shell', 'settings get system screen_off_timeout']);
    assert(t1 === '60000', `screen_off_timeout restored to 60000 (got ${t1})`);
    const sf2 = adb(['shell', 'dumpsys SurfaceFlinger']).split('\n').filter((l) => /powerMode=/.test(l)).slice(0, 4).join(' ');
    assert(/powerMode=On/.test(sf2), 'main display powerMode=On after stop');

    // Restore the toggle to its default (off).
    if (await isOn(turnOff)) { await turnOff.click(); await page.waitForTimeout(400); }
    console.log('SCREEN_OFF_QA_OK');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error('QA FAILED:', err.message); process.exit(1); });
