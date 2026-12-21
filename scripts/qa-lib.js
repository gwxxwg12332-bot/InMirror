const fs = require('fs');
const { chromium } = require('playwright-core');

async function connect(port) {
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const pages = browser.contexts().flatMap((c) => c.pages());
  const page = pages[0];
  let cdp = null;

  // Reliable screenshot for software-rendered Electron windows: grab a frame from
  // CDP screencast instead of Page.captureScreenshot (which can stall when occluded).
  const shot = async (file) => {
    if (!cdp) cdp = await page.context().newCDPSession(page);
    await page.waitForTimeout(220);
    let latest = null;
    const onFrame = async (ev) => {
      latest = ev;
      try { await cdp.send('Page.screencastFrameAck', { sessionId: ev.sessionId }); } catch (err) { /* ignore */ }
    };
    cdp.on('Page.screencastFrame', onFrame);
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: 1400, maxHeight: 900, everyNthFrame: 1 });
    const started = Date.now();
    while (Date.now() - started < 6000) {
      await new Promise((r) => setTimeout(r, 100));
      if (latest && Date.now() - started > 500) break;
    }
    await cdp.send('Page.stopScreencast').catch(() => {});
    cdp.off('Page.screencastFrame', onFrame);
    if (!latest) throw new Error('screencast: no frame received');
    fs.writeFileSync(file, Buffer.from(latest.data, 'base64'));
  };

  return { browser, page, shot };
}

module.exports = { connect };
