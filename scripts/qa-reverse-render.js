'use strict';

/**
 * Static render check for the reverse cast page: loads renderer/app.js as a
 * module with a minimal DOM stub (init() removed) and calls renderReversePage()
 * in idle / running / error states.
 */

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');

(async () => {
  globalThis.window = {
    location: { search: '', href: 'file:///renderer/index.html' },
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
    innerWidth: 1320,
    innerHeight: 860
  };
  globalThis.location = globalThis.window.location;
  globalThis.document = {
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    documentElement: { dataset: { theme: 'light' } }
  };
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);

  const src = fs.readFileSync(path.join(ROOT, 'renderer', 'app.js'), 'utf8')
    .replace("from './mock.js'", `from '${pathToFileURL(path.join(ROOT, 'renderer', 'mock.js')).href}'`)
    .replace(/\ninit\(\);\s*$/, '\nexport { renderReversePage, state, reverseLiveText, REVERSE_PRESET_FALLBACK };\n');
  const tmp = path.join(ROOT, 'renderer', '__qa_app.mjs');
  fs.writeFileSync(tmp, src);

  try {
    const mod = await import(pathToFileURL(tmp).href);
    const presets = mod.REVERSE_PRESET_FALLBACK;
    const displays = [{ id: '1', label: '屏幕 1（主屏）', width: 1920, height: 1080, primary: true }];

    mod.state.reverse = { running: false, preset: 'sharp', displayId: '1', displays, presets };
    let html = mod.renderReversePage();
    console.log('IDLE', JSON.stringify({
      len: html.length,
      startBtn: html.includes('data-action="reverse-start"'),
      features: (html.match(/class="reverse-feature"/g) || []).length,
      presets: (html.match(/data-action="reverse-preset"/g) || []).length,
      hasHead: html.includes('反向投屏'),
      unclosed: (html.match(/<div/g) || []).length - (html.match(/<\/div>/g) || []).length
    }));

    mod.state.reverse = {
      running: true, port: 8765,
      urls: [
        { ip: '192.168.1.5', name: 'WLAN', url: 'http://192.168.1.5:8765/' },
        { ip: '172.17.0.1', name: 'vEthernet (WSL)', virtual: true, url: 'http://172.17.0.1:8765/' }
      ],
      clients: 2, preset: 'balanced', presets, displayId: '1', displays,
      live: { fps: 8, kbps: 268 }, frame: { width: 1280, height: 720 }, error: ''
    };
    html = mod.renderReversePage();
    console.log('RUNNING', JSON.stringify({
      len: html.length,
      stopBtn: html.includes('data-action="reverse-stop"'),
      urls: (html.match(/data-action="reverse-copy"/g) || []).length,
      primaryUrl: html.includes('http://192.168.1.5:8765/'),
      live: mod.reverseLiveText(mod.state.reverse),
      steps: (html.match(/class="reverse-step"/g) || []).length,
      unclosed: (html.match(/<div/g) || []).length - (html.match(/<\/div>/g) || []).length
    }));

    mod.state.reverse = { ...mod.state.reverse, clients: 1, live: { fps: 0, kbps: 0 }, error: '端口被占用', urls: [] };
    html = mod.renderReversePage();
    console.log('EDGE', JSON.stringify({
      liveIdle: mod.reverseLiveText(mod.state.reverse),
      warn: (html.match(/class="reverse-warn"/g) || []).length,
      errorShown: html.includes('端口被占用'),
      unclosed: (html.match(/<div/g) || []).length - (html.match(/<\/div>/g) || []).length
    }));

    // phone hotspot detected: first url flagged, hotspot notice rendered
    mod.state.reverse = {
      ...mod.state.reverse, running: true, error: '',
      urls: [
        { ip: '192.168.43.128', name: 'WLAN', hotspot: true, url: 'http://192.168.43.128:8765/' },
        { ip: '172.17.0.1', name: 'vEthernet (WSL)', virtual: true, url: 'http://172.17.0.1:8765/' }
      ],
      hotspot: { detected: true, confident: true, ip: '192.168.43.1', candidate: '', gateway: '192.168.43.1', ssid: 'REDMI K80 Ultra', source: 'wifi-ssid', subnet: '192.168.43', reason: 'ok' }
    };
    html = mod.renderReversePage();
    console.log('HOTSPOT', JSON.stringify({
      notice: html.includes('reverse-hotspot'),
      ssidShown: html.includes('REDMI K80 Ultra'),
      urlTag: html.includes('· 手机热点'),
      unclosed: (html.match(/<div/g) || []).length - (html.match(/<\/div>/g) || []).length
    }));

    // multi-display select
    mod.state.reverse = { ...mod.state.reverse, running: false, error: '', urls: [], hotspot: { detected: false }, displays: [...displays, { id: '2', label: '屏幕 2', width: 2560, height: 1440, primary: false }] };
    html = mod.renderReversePage();
    console.log('MULTI', JSON.stringify({
      select: html.includes('data-change="reverse-display"'),
      options: (html.match(/<option /g) || []).length
    }));
  } finally {
    try { fs.unlinkSync(tmp); } catch (err) { /* ignore */ }
  }
})().catch((err) => { console.error('RENDER_QA_ERROR', err && err.stack ? err.stack : err); process.exit(1); });
