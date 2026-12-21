// QA: mouse side buttons switch the mouse between phone and computer (side 1)
// and toggle the phone screen (side 2). Runs against the packaged app (CDP port 9228).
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
const helper = (...args) => {
  try {
    return execFileSync('python', [path.join(__dirname, 'qa-side-buttons.py'), ...args], { encoding: 'utf8', timeout: 30000 }).trim();
  } catch (err) {
    return `${err.stdout || ''}${err.stderr || ''}`.trim();
  }
};
const assert = (cond, msg) => { if (!cond) throw new Error('ASSERT: ' + msg); console.log('ok  ' + msg); };

(async () => {
  const { browser, page, shot } = await connect(Number(process.env.QA_PORT) || 9228);
  try {
    await page.waitForTimeout(800);
    await page.locator('[data-page="mirror"]').first().click().catch(() => {});
    await page.waitForTimeout(1000);

    // Make sure the session starts with UHID input, control on and screen left on.
    const before = await page.evaluate(() => window.inmirror.settings.get());
    const m = (before.settings && before.settings.mirror) || {};
    const patch = {};
    if (m.inputMode !== 'auto' && m.inputMode !== 'uhid') patch.inputMode = 'auto';
    if (m.control === false) patch.control = true;
    if (m.turnScreenOff === true) patch.turnScreenOff = false;
    if (Object.keys(patch).length) {
      await page.evaluate((p) => window.inmirror.settings.update({ mirror: p }), patch);
      await page.waitForTimeout(600);
      await page.reload();
      await page.waitForTimeout(1200);
      await page.locator('[data-page="mirror"]').first().click().catch(() => {});
      await page.waitForTimeout(800);
    }
    await page.evaluate(() => window.inmirror.logs.clear());

    const shortcut = await page.locator('.shortcut-card').first().innerText();
    assert(shortcut.includes('侧键 1') || shortcut.includes('侧键1'), 'shortcut card mentions the side buttons');

    // The button is replaced by the session strip as soon as the session starts,
    // so click through the DOM to avoid Playwright waiting on a detached element.
    await page.evaluate(() => document.querySelector('[data-action="mirror-start"]').click());
    await page.waitForTimeout(6000);
    const note = await page.locator('.session-note').first().innerText().catch(() => '');
    assert(note.includes('侧键 1'), `session note mentions side button (got: ${note.slice(0, 80)})`);
    await shot('qa/88-side-buttons-hint.jpg');

    const logs = await page.evaluate(() => window.inmirror.logs.list());
    const entries = (logs.logs || []).map((e) => `${e.message || ''} ${e.detail || ''}`).join('\n');
    assert(entries.includes('鼠标侧键已启用'), 'log reports side-button helper enabled');

    // 1) Side button 1 toggles scrcpy mouse capture: captured -> released -> captured -> released.
    const cap = helper('capture', '映屏 · ');
    console.log(cap);
    const lines = cap.split('\n');
    assert(/initial:.*captured=True/.test(lines[0] || ''), 'mouse starts captured in UHID mode');
    assert(/after side1:.*captured=False/.test(lines[1] || ''), 'side button 1 releases the mouse to the computer');
    assert(/after side1 again:.*captured=True/.test(lines[2] || ''), 'side button 1 captures the mouse again');
    assert(/final:.*captured=False/.test(lines[3] || ''), 'side button 1 leaves the mouse released');

    // 2) Side buttons must not react while another window is in the foreground.
    const other = helper('focus', '映屏 InMirror');
    assert(other.includes('FOCUSED'), `main window focused (${other})`);
    const powerBefore = powerMode();
    helper('side', '2');
    await sleep(1800);
    assert(powerMode() === powerBefore, `side button ignored when the mirror window is not focused (powerMode=${powerMode()})`);

    // 3) Side button 2 toggles the phone screen off and on again.
    assert(powerBefore === 'On', `phone screen is on before side button 2 (got ${powerBefore})`);
    helper('focus', '映屏 · ');
    helper('side', '2');
    await sleep(1800);
    assert(powerMode() === 'Off', `side button 2 turns the phone screen off (got ${powerMode()})`);
    helper('focus', '映屏 · ');
    helper('side', '2');
    await sleep(1800);
    assert(powerMode() === 'On', `side button 2 turns the phone screen back on (got ${powerMode()})`);

    // 4) Stopping the session restores the screen-off timeout and unhooks.
    await page.evaluate(() => document.querySelector('[data-action="mirror-stop"]').click());
    await page.waitForTimeout(4000);
    const t = adb(['shell', 'settings get system screen_off_timeout']);
    assert(t === '60000', `timeout restored (got ${t})`);
    const logsAfter = await page.evaluate(() => window.inmirror.logs.list());
    const textAfter = (logsAfter.logs || []).map((e) => `${e.message || ''} ${e.detail || ''}`).join('\n');
    assert(textAfter.includes('已停止投屏'), 'session stopped cleanly');
    console.log('SIDE_BUTTONS_QA_OK');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error('QA FAILED:', err.message); process.exit(1); });
