'use strict';
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const ROOT = path.join(__dirname, '..');
(async () => {
  globalThis.window = { location: { search: '', href: 'file:///renderer/index.html' }, matchMedia: () => ({ matches: false }), addEventListener() {}, innerWidth: 1320, innerHeight: 860 };
  globalThis.location = globalThis.window.location;
  globalThis.document = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, documentElement: { dataset: { theme: 'light' } } };
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  const src = fs.readFileSync(path.join(ROOT, 'renderer', 'app.js'), 'utf8')
    .replace("from './mock.js'", `from '${pathToFileURL(path.join(ROOT, 'renderer', 'mock.js')).href}'`)
    .replace(/\ninit\(\);\s*$/, '\nexport { renderMirrorSettingsPanel, renderMirrorPage, state, DEFAULT_MIRROR };\n');
  const tmp = path.join(ROOT, 'renderer', '__qa_mirror.mjs');
  fs.writeFileSync(tmp, src);
  try {
    const mod = await import(pathToFileURL(tmp).href);
    const mirror = { ...mod.DEFAULT_MIRROR, wheelUp: 'space', wheelDown: 'off', side1: 'back', side2: 'wheel-down' };
    mod.state.settings = { theme: 'light', mirror };
    mod.state.effective = { recordDir: 'C://tmp' };
    mod.state.devices = [];
    mod.state.mirror = { sessions: [] };
    mod.state.advancedOpen = true;
    const html = mod.renderMirrorSettingsPanel(mirror);
    const pick = (id) => { const m = html.match(new RegExp('id="' + id + '"[^>]*>([\\s\\S]*?)</select>')); if (!m) return null; const sel = m[1].match(/<option value="([^"]+)" selected>/); return sel ? sel[1] : ''; };
    console.log('MAP_UI', JSON.stringify({
      wheelUp: pick('mirror-wheel-up'),
      wheelDown: pick('mirror-wheel-down'),
      side1: pick('mirror-side1'),
      side2: pick('mirror-side2'),
      options: (html.match(/<option /g) || []).length,
      hint: html.includes('回退 / 返回'),
      tip: html.includes('自定义')
    }));
    const page = mod.renderMirrorPage();
    console.log('MIRROR_PAGE', JSON.stringify({ len: page.length, hasPanel: page.includes('投屏设置'), unclosed: (page.match(/<div/g) || []).length - (page.match(/<\/div>/g) || []).length }));
  } finally { try { fs.unlinkSync(tmp); } catch (e) {} }
})().catch((e) => { console.error('QA_ERR', e && e.stack ? e.stack : e); process.exit(1); });
