'use strict';

/**
 * Standalone check for the hidden capture window pipeline.
 * Run: env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe scripts/qa-capture.js
 */

const path = require('path');
const { app, BrowserWindow, ipcMain } = require('electron');
const { ReverseCast } = require('../src/main/reverse');

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const logs = [];
  const logger = {
    info: (m, d) => logs.push(`INFO ${m}${d ? ' | ' + d : ''}`),
    success: (m, d) => logs.push(`OK   ${m}${d ? ' | ' + d : ''}`),
    warn: (m, d) => logs.push(`WARN ${m}${d ? ' | ' + d : ''}`),
    error: (m, d) => logs.push(`ERR  ${m}${d ? ' | ' + d : ''}`)
  };
  // Keep-alive window so the app does not quit if the capture window crashes in the harness.
  const keeper = new BrowserWindow({ show: false, width: 200, height: 120 });
  keeper.loadURL('data:text/html,<html><body>keep</body></html>');

  const rc = new ReverseCast({
    logger,
    clientHtmlPath: path.join(__dirname, '..', 'renderer', 'reverse.html'),
    onStatus: () => {}
  });

  let frames = 0;
  let bytes = 0;
  let firstFrameAt = 0;
  const started = Date.now();
  const origEnsure = rc.ensureCaptureWindow.bind(rc);
  rc.ensureCaptureWindow = () => {
    const win = origEnsure();
    if (win && !win.__qaHooked) {
      win.__qaHooked = true;
      win.webContents.on('console-message', (e, level, message) => console.log('CAP_CONSOLE', level, message));
      win.webContents.on('render-process-gone', (e, d) => console.log('CAP_GONE', JSON.stringify(d)));
      win.webContents.on('did-fail-load', (e, c, desc) => console.log('CAP_FAIL', c, desc));
      win.webContents.on('did-finish-load', () => console.log('CAP_LOADED'));
    }
    return win;
  };
  const origOnFrame = rc.onWindowFrame.bind(rc);
  rc.onWindowFrame = (sender, jpeg, w, h) => {
    if (!firstFrameAt) firstFrameAt = Date.now();
    frames += 1;
    bytes += jpeg.length;
    origOnFrame(sender, jpeg, w, h);
  };

  try {
    const st = await rc.start({ preset: 'sharp' });
    console.log('START', JSON.stringify({ running: st.running, port: st.port }));
    await new Promise((resolve) => setTimeout(resolve, 6000));
    const elapsed = (Date.now() - started) / 1000;
    console.log('CAPTURE', JSON.stringify({
      mode: rc.captureUsingFallback ? 'fallback' : 'window',
      windowReady: rc.captureWindowReady,
      gotFrame: rc.captureGotFrame,
      frames,
      avgKb: frames ? Math.round(bytes / frames / 1024) : 0,
      firstFrameMs: firstFrameAt ? firstFrameAt - started : -1,
      elapsed: Math.round(elapsed * 1000) / 1000,
      fps: frames ? Math.round((frames / Math.max(0.001, (Date.now() - firstFrameAt) / 1000)) * 10) / 10 : 0,
      live: rc.liveStats(),
      error: rc.lastError
    }));
    // switch preset while running
    frames = 0; bytes = 0; firstFrameAt = 0;
    const st2 = await rc.start({ preset: 'smooth' });
    await new Promise((resolve) => setTimeout(resolve, 4000));
    console.log('SMOOTH', JSON.stringify({ preset: st2.preset, frames, avgKb: frames ? Math.round(bytes / frames / 1024) : 0, live: rc.liveStats(), mode: rc.captureUsingFallback ? 'fallback' : 'window' }));
    await rc.stop();
    console.log('STOPPED', JSON.stringify({ running: rc.running, win: !!rc.captureWin }));
    console.log('LOGS', JSON.stringify(logs));
  } catch (err) {
    console.log('QA_ERROR', err && err.stack ? err.stack : err);
    console.log('LOGS', JSON.stringify(logs));
    try { await rc.stop(); } catch (e) { /* ignore */ }
  }
  app.exit(0);
});
