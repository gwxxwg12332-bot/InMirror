'use strict';

const fs = require('fs');
const path = require('path');

const MIRROR_DEFAULTS = {
  maxSize: 1080,
  bitrate: 8,
  maxFps: 60,
  codec: 'h264',
  inputMode: 'auto',
  control: true,
  audio: true,
  stayAwake: true,
  turnScreenOff: false,
  alwaysOnTop: false,
  fullscreen: false,
  borderless: false,
  record: false,
  // Auto-start mirroring for newly connected / freshly authorised phones
  // (one attempt per connection; closing the window does not re-open it).
  autoMirror: true,
  wheelUp: 'scroll-up',
  wheelDown: 'scroll-down',
  side1: 'toggle-capture',
  side2: 'screen-toggle'
};

// Mouse-wheel mapping in the mirror window. 'scroll-up' / 'scroll-down' forward
// the wheel to the phone; the others remap each notch to a key / click / shortcut.
const WHEEL_ACTIONS = [
  'scroll-up', 'scroll-down', 'off',
  'space', 'enter', 'esc', 'tab', 'f', 'click',
  'right', 'left', 'up', 'down', 'pageup', 'pagedown',
  'back', 'home', 'appswitch'
];
// Side-button (XBUTTON1 / XBUTTON2) mapping in the mirror window.
const SIDE_ACTIONS = [
  'toggle-capture', 'screen-toggle', 'none',
  'back', 'home', 'appswitch', 'space', 'enter', 'esc', 'tab', 'f', 'click',
  'wheel-up', 'wheel-down'
];

const ALLOWED = {
  maxSize: [0, 720, 900, 1080, 1440, 1920],
  bitrate: [2, 4, 8, 12, 16],
  maxFps: [30, 45, 60, 90, 120],
  codec: ['h264', 'h265', 'av1'],
  inputMode: ['auto', 'sdk', 'uhid'],
  wheelUp: WHEEL_ACTIONS,
  wheelDown: WHEEL_ACTIONS,
  side1: SIDE_ACTIONS,
  side2: SIDE_ACTIONS
};

const BOOL_KEYS = ['control', 'audio', 'stayAwake', 'turnScreenOff', 'alwaysOnTop', 'fullscreen', 'borderless', 'record', 'autoMirror'];

function createDefaults(downloadsDir) {
  return {
    theme: 'light',
    engineDir: '',
    downloadDir: '',
    screenshotDir: '',
    recordDir: '',
    mirror: { ...MIRROR_DEFAULTS }
  };
}

class SettingsStore {
  constructor(userDataDir, downloadsDir) {
    this.userDataDir = userDataDir;
    this.downloadsDir = downloadsDir;
    this.file = path.join(userDataDir, 'settings.json');
    this.defaults = createDefaults(downloadsDir);
    this.data = this.load();
  }

  load() {
    let parsed = {};
    try {
      if (fs.existsSync(this.file)) {
        parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      }
    } catch (err) {
      parsed = {};
    }
    return this.sanitize(parsed, this.defaults);
  }

  sanitize(input, base) {
    const out = {
      theme: ['light', 'dark', 'system'].includes(input.theme) ? input.theme : base.theme,
      engineDir: typeof input.engineDir === 'string' ? input.engineDir.trim() : base.engineDir,
      downloadDir: typeof input.downloadDir === 'string' ? input.downloadDir.trim() : base.downloadDir,
      screenshotDir: typeof input.screenshotDir === 'string' ? input.screenshotDir.trim() : base.screenshotDir,
      recordDir: typeof input.recordDir === 'string' ? input.recordDir.trim() : base.recordDir,
      mirror: { ...base.mirror }
    };
    const m = input.mirror && typeof input.mirror === 'object' ? input.mirror : {};
    for (const key of Object.keys(ALLOWED)) {
      if (ALLOWED[key].includes(m[key])) out.mirror[key] = m[key];
    }
    for (const key of BOOL_KEYS) {
      if (typeof m[key] === 'boolean') out.mirror[key] = m[key];
    }
    return out;
  }

  get() {
    return JSON.parse(JSON.stringify(this.data));
  }

  update(patch) {
    if (!patch || typeof patch !== 'object') return this.get();
    const merged = JSON.parse(JSON.stringify(this.data));
    if (patch.mirror && typeof patch.mirror === 'object') {
      merged.mirror = { ...merged.mirror, ...patch.mirror };
    }
    for (const key of ['theme', 'engineDir', 'downloadDir', 'screenshotDir', 'recordDir']) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) merged[key] = patch[key];
    }
    this.data = this.sanitize(merged, this.data);
    this.save();
    return this.get();
  }

  resetMirror() {
    this.data.mirror = { ...MIRROR_DEFAULTS };
    this.save();
    return this.get();
  }

  save() {
    try {
      fs.mkdirSync(this.userDataDir, { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), 'utf8');
    } catch (err) {
      // Settings persistence should never crash the app.
      console.error('[settings] save failed:', err.message);
    }
  }

  effectivePaths() {
    const base = this.data.downloadDir || path.join(this.downloadsDir, 'InMirror');
    return {
      downloadDir: base,
      screenshotDir: this.data.screenshotDir || path.join(base, 'Screenshots'),
      recordDir: this.data.recordDir || path.join(base, 'Recordings')
    };
  }
}

module.exports = { SettingsStore, MIRROR_DEFAULTS, WHEEL_ACTIONS, SIDE_ACTIONS };
