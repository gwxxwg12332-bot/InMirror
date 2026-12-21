'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, execFile, spawnSync } = require('child_process');
const { EventEmitter } = require('events');
const { MIRROR_TITLE_PREFIX } = require('./sidebuttons');

const ALLOWED = {
  maxSize: [0, 720, 900, 1080, 1440, 1920],
  bitrate: [2, 4, 8, 12, 16],
  maxFps: [30, 45, 60, 90, 120],
  codec: ['h264', 'h265', 'av1'],
  inputMode: ['auto', 'sdk', 'uhid']
};
const BOOL_KEYS = ['control', 'audio', 'stayAwake', 'turnScreenOff', 'alwaysOnTop', 'fullscreen', 'borderless', 'record', 'newDisplay'];
const DEFAULTS = {
  maxSize: 1080, bitrate: 8, maxFps: 60, codec: 'h264', inputMode: 'auto',
  control: true, audio: true, stayAwake: true, turnScreenOff: false,
  alwaysOnTop: false, fullscreen: false, borderless: false, record: false, newDisplay: false
};
// Screen-off timeout applied while mirroring (seconds), restored by scrcpy on exit.
// MIUI/HyperOS otherwise locks the phone 60 s after --turn-screen-off and UHID input
// cannot wake it up again.
const SCREEN_OFF_TIMEOUT_SEC = 1800;

/**
 * Decide how mouse/keyboard events are injected:
 *  - 'sdk'  : scrcpy default (Android InputManager), needs INJECT_EVENTS on MIUI/HyperOS
 *  - 'uhid' : virtual HID keyboard/mouse through /dev/uhid, no INJECT_EVENTS needed
 *  - 'auto' : pick 'uhid' for Xiaomi/Redmi/POCO on Android 9+, 'sdk' otherwise
 */
function resolveInputMode(requested, hints = {}) {
  if (requested === 'uhid' || requested === 'sdk') return requested;
  const vendor = `${hints.manufacturer || ''} ${hints.brand || ''}`;
  const isXiaomi = /xiaomi|redmi|poco|\bmi\b/i.test(vendor);
  const sdk = Number(hints.sdk) || 0;
  if (isXiaomi && (!sdk || sdk >= 28)) return 'uhid';
  return 'sdk';
}

function normalizeOptions(input) {
  const out = { ...DEFAULTS };
  const src = input && typeof input === 'object' ? input : {};
  for (const key of Object.keys(ALLOWED)) {
    if (ALLOWED[key].includes(src[key])) out[key] = src[key];
  }
  for (const key of BOOL_KEYS) {
    if (typeof src[key] === 'boolean') out[key] = src[key];
  }
  return out;
}

function sanitizeName(name) {
  return String(name || 'device')
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60) || 'Android 设备';
}

function sanitizeFilePart(name) {
  return String(name || 'device')
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'device';
}

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * Give every concurrent mirror window a unique title ("映屏 · 名称", then
 * "映屏 · 名称 (2)" ...) so the mouse helper can map the foreground window back
 * to the right phone when two identical models are mirrored at the same time.
 */
function uniqueDisplayName(baseName, usedTitles) {
  const used = usedTitles instanceof Set ? usedTitles : new Set(usedTitles || []);
  const base = sanitizeName(baseName);
  let name = base;
  let n = 2;
  while (used.has(`${MIRROR_TITLE_PREFIX}${name}`)) {
    name = `${base} (${n})`;
    n += 1;
  }
  return name;
}

/**
 * Pick the mirror session that belongs to the foreground window (by window
 * title). Falls back to the first session when the foreground title is unknown
 * (for example older sessions created without a stored title).
 */
function pickForegroundSession(sessions, foregroundTitle) {
  const list = Array.isArray(sessions) ? sessions : [];
  if (!list.length) return null;
  const fg = String(foregroundTitle || '');
  if (fg) {
    const exact = list.find((s) => s.title === fg);
    if (exact) return exact;
    const legacy = list.find((s) => `${MIRROR_TITLE_PREFIX}${sanitizeName(s.name)}` === fg);
    if (legacy) return legacy;
  }
  return list[0];
}

/**
 * Devices that should be mirrored automatically ("无感投屏"):
 *  - online, not mirrored yet, not suppressed (user stopped / closed the window)
 *  - one entry per phone: when the same phone is reachable both over USB and
 *    wireless (转无线), only the first active session is kept, not a second window.
 */
function pickAutoMirrorDevices(devices, activeSessions = [], suppressed = new Set(), enabled = true) {
  if (!enabled) return [];
  const list = Array.isArray(devices) ? devices : [];
  const active = Array.isArray(activeSessions) ? activeSessions : [];
  const activeSerials = new Set(active.map((s) => s.serial));
  const activeWirelessHosts = new Set(
    active
      .filter((s) => s.connection === 'wireless')
      .map((s) => String(s.serial || '').replace(/:\d+$/, ''))
  );
  const activeUsbWifiIps = new Set();
  for (const s of active) {
    if (s.connection !== 'usb') continue;
    const dev = list.find((d) => d.serial === s.serial);
    if (dev && dev.wifiIp) activeUsbWifiIps.add(dev.wifiIp);
  }
  const picked = [];
  for (const device of list) {
    if (!device || !device.online) continue;
    if (activeSerials.has(device.serial)) continue;
    if (suppressed && suppressed.has(device.serial)) continue;
    if (device.connection === 'wireless') {
      const host = String(device.serial || '').replace(/:\d+$/, '');
      // The same phone is already mirrored over USB: do not open a second window.
      if (activeUsbWifiIps.has(host)) continue;
    } else if (device.wifiIp && activeWirelessHosts.has(device.wifiIp)) {
      // The same phone is already mirrored wirelessly: skip its USB entry.
      continue;
    }
    picked.push(device);
  }
  return picked;
}

function buildScrcpyArgs({ serial, name, options, recordPath }) {
  const o = normalizeOptions(options);
  const args = ['-s', serial, `--window-title=${MIRROR_TITLE_PREFIX}${sanitizeName(name)}`];
  if (o.maxSize > 0) args.push(`--max-size=${o.maxSize}`);
  if (o.bitrate) args.push(`--video-bit-rate=${o.bitrate}M`);
  if (o.maxFps) args.push(`--max-fps=${o.maxFps}`);
  if (o.codec !== 'h264') args.push(`--video-codec=${o.codec}`);
  if (!o.control) args.push('--no-control');
  // Explicit input mode: 'uhid' bypasses the MIUI/HyperOS INJECT_EVENTS restriction.
  if (o.control && (o.inputMode === 'uhid' || o.inputMode === 'sdk')) {
    args.push(`--keyboard=${o.inputMode}`, `--mouse=${o.inputMode}`);
  }
  // Never forward the mouse side buttons (4th/5th click, XBUTTON1/XBUTTON2) to the
  // phone. HyperOS treats a held mouse "back" button (button 4) as a held KEYCODE_BACK
  // and repeats it ~20 times/s, so one missed button-up (for example while the
  // low-level helper was busy) latches scrcpy's button state and floods the phone with
  // BACK - in the Legado reader this looks like the wheel triggering "return". The
  // helper handles the side buttons itself, so scrcpy should ignore them entirely:
  // UHID keeps right/middle clicks forwarded (++--), SDK keeps right=BACK/middle=HOME.
  if (o.control) {
    if (o.inputMode === 'uhid') args.push('--mouse-bind=++--:++--');
    else if (o.inputMode === 'sdk') args.push('--mouse-bind=bh--:++--');
  }
  if (!o.audio) args.push('--no-audio');
  // scrcpy refuses --stay-awake / --turn-screen-off when control is disabled.
  // --keep-active refreshes user activity via PowerManager, which still works on
  // MIUI/HyperOS where writing stay_on_while_plugged_in is blocked for shell.
  if (o.stayAwake && o.control) args.push('--stay-awake', '--keep-active');
  if (o.turnScreenOff && o.control) args.push('--turn-screen-off');
  // Extend the screen-off timeout while mirroring so the phone does not lock itself
  // 60 s after the screen is turned off (scrcpy restores the original value on exit).
  if (o.control && (o.stayAwake || o.turnScreenOff)) args.push(`--screen-off-timeout=${SCREEN_OFF_TIMEOUT_SEC}`);
  // Virtual display: mirror an independent secondary screen, leaving the main screen free.
  if (o.newDisplay) args.push('--new-display');
  if (o.alwaysOnTop) args.push('--always-on-top');
  if (o.fullscreen) args.push('--fullscreen');
  if (o.borderless) args.push('--window-borderless');
  if (recordPath) args.push(`--record=${recordPath}`);
  return args;
}

function diagnoseScrcpy(output, code, stopping) {
  const text = String(output || '');
  if (stopping) return '';
  if (/Could not find any ADB device|device ['"]?[^'"\s]+['"]? not found|no devices\/emulators found/i.test(text)) {
    return '找不到设备：请确认数据线连接正常，或无线连接没有断开。';
  }
  if (/unauthorized/i.test(text)) {
    return '设备尚未授权：请解锁手机，在「允许 USB 调试吗？」弹窗中点击允许。';
  }
  if (/device offline|offline/i.test(text) && /error|failed|could not/i.test(text)) {
    return '设备处于离线状态，请重新插拔数据线或重新连接无线调试。';
  }
  if (/INJECT_EVENTS|INJECT_EVENTS permission|SecurityException/i.test(text)) {
    return '手机拒绝了系统注入的控制权限：请在投屏设置的「更多选项 → 输入模式」选择「虚拟键鼠（UHID）」后重试；也可以开启「USB 调试（安全设置）」并重启手机（小米/红米常见）。';
  }
  if (/Could not push server|Failed to install server|Could not find server|scrcpy-server/i.test(text) && /error|fail|could not/i.test(text)) {
    return '投屏服务端启动失败，请重新插拔设备或重新连接无线调试后再试。';
  }
  if (/Encoding error|Could not open video stream|MediaCodec|codec.*fail|Failed to start video/i.test(text)) {
    return '视频编码启动失败：请尝试切换为 H.264，或降低分辨率与帧率后重试。';
  }
  if (/Could not listen|Address already in use|Failed to forward/i.test(text)) {
    return '端口转发失败：请关闭其他占用中的投屏窗口后重试。';
  }
  if (/audio/i.test(text) && /fail|error/i.test(text)) {
    return '音频转发失败：Android 11 以下或部分机型不支持音频转发，可关闭「音频转发」后重试。';
  }
  const lines = text.replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
  const errLine = [...lines].reverse().find((l) => /^ERROR:/i.test(l)) || lines[lines.length - 1] || '';
  if (errLine) return `投屏启动失败：${errLine.replace(/^ERROR:\s*/i, '').slice(0, 220)}`;
  return `投屏异常退出（退出码 ${code}）`;
}

function taskkill(args) {
  return new Promise((resolve) => {
    execFile('taskkill', args, { windowsHide: true, timeout: 8000 }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: `${stdout || ''}${stderr || ''}`.trim() });
    });
  });
}

class MirrorManager extends EventEmitter {
  constructor({ engineManager, adbService, store, logger }) {
    super();
    this.engineManager = engineManager;
    this.adb = adbService;
    this.store = store;
    this.logger = logger;
    this.sessions = new Map();
  }

  list() {
    return [...this.sessions.values()].map((s) => this.publicSession(s));
  }

  publicSession(s) {
    return {
      serial: s.serial,
      name: s.name,
      title: s.title || `${MIRROR_TITLE_PREFIX}${s.name}`,
      pid: s.pid,
      startedAt: s.startedAt,
      connection: s.connection,
      options: s.options,
      recordPath: s.recordPath
    };
  }

  emitUpdate(ended = null) {
    this.emit('update', { sessions: this.list(), ended });
  }

  async start({ serial, name, connection, options }) {
    if (!serial) return { ok: false, error: '缺少设备标识' };
    if (this.sessions.has(serial)) return { ok: false, error: '这台设备已经在投屏中了' };

    const engine = this.engineManager.resolve();
    if (!engine) return { ok: false, error: '投屏引擎未就绪，请先在设置中安装或选择引擎目录' };

    let state = '';
    try {
      state = await this.adb.getState(serial);
    } catch (err) {
      const info = `code=${err && err.code} killed=${err && err.killed} signal=${err && err.signal} stdout=${JSON.stringify(err && err.stdout)} stderr=${JSON.stringify(err && err.stderr)}`;
      this.logger.warn(`检查设备状态失败：${name || serial}`, `${err && err.message ? err.message : String(err)}\n${info}`);
      return { ok: false, error: '设备未连接或已离线，请重新连接后再试' };
    }
    if (state !== 'device') {
      if (state === 'unauthorized') return { ok: false, error: '设备尚未授权，请先在手机上允许 USB 调试' };
      return { ok: false, error: `设备当前状态为「${state || '未知'}」，无法开始投屏` };
    }

    const opts = normalizeOptions(options);
    const displayName = uniqueDisplayName(
      name || serial,
      new Set([...this.sessions.values()].map((s) => s.title))
    );
    const windowTitle = `${MIRROR_TITLE_PREFIX}${displayName}`;
    if (opts.control && opts.inputMode === 'auto') {
      const hints = await this.detectInputHints(serial);
      opts.inputMode = resolveInputMode('auto', hints);
      if (opts.inputMode === 'uhid') {
        this.logger.info(
          `已为 ${displayName} 启用虚拟键鼠（UHID）`,
          '无需开启「USB 调试（安全设置）」，鼠标与键盘即可直接操作手机。'
        );
      }
    }
    let recordPath = '';
    if (opts.record) {
      try {
        const dir = this.store.effectivePaths().recordDir;
        fs.mkdirSync(dir, { recursive: true });
        recordPath = path.join(dir, `InMirror_${sanitizeFilePart(displayName)}_${stamp()}.mp4`);
      } catch (err) {
        return { ok: false, error: '无法创建录制目录：' + err.message };
      }
    }

    const keepScreen = opts.control && (opts.stayAwake || opts.turnScreenOff);
    let originalTimeout = '';
    if (keepScreen) {
      // HyperOS/MIUI rejects `settings put` from shell unless WRITE_SETTINGS is granted
      // through appops; scrcpy needs that to apply --screen-off-timeout.
      try {
        await this.adb.shell(serial, 'appops set com.android.shell android:write_settings allow', 5000);
      } catch (err) { /* best effort: older devices may not support appops */ }
      try {
        const out = await this.adb.shell(serial, 'settings get system screen_off_timeout', 4000);
        const val = String(out || '').trim();
        if (/^\d+$/.test(val)) originalTimeout = val;
      } catch (err) { /* ignore */ }
    }

    const args = buildScrcpyArgs({ serial, name: displayName, options: opts, recordPath });
    let child;
    try {
      child = spawn(engine.scrcpyPath, args, {
        cwd: engine.dir,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      await new Promise((resolve, reject) => {
        const onSpawn = () => { child.removeListener('error', onError); resolve(); };
        const onError = (err) => { child.removeListener('spawn', onSpawn); reject(err); };
        child.once('spawn', onSpawn);
        child.once('error', onError);
      });
    } catch (err) {
      this.logger.error(`启动投屏失败：${displayName}`, err.message);
      return { ok: false, error: '无法启动投屏引擎：' + (err.message || '未知错误') };
    }

    let output = '';
    const collect = (chunk) => {
      output += chunk.toString('utf8');
      if (output.length > 16000) output = output.slice(-16000);
    };
    if (child.stdout) child.stdout.on('data', collect);
    if (child.stderr) child.stderr.on('data', collect);

    let resolveExit;
    const exitPromise = new Promise((resolve) => { resolveExit = resolve; });
    const session = {
      serial,
      name: displayName,
      title: windowTitle,
      pid: child.pid,
      startedAt: Date.now(),
      connection: connection || 'usb',
      options: opts,
      recordPath,
      originalTimeout,
      child,
      stopping: false,
      exited: false,
      exitPromise,
      resolveExit
    };
    this.sessions.set(serial, session);

    child.on('error', (err) => {
      this.logger.warn(`投屏进程提示：${displayName}`, err.message);
    });

    child.on('exit', (code, signal) => {
      const current = this.sessions.get(serial);
      if (current === session) this.sessions.delete(serial);
      session.exited = true;
      if (session.resolveExit) session.resolveExit();
      const stopping = session.stopping;
      const failed = !stopping && code !== 0;
      const error = failed ? diagnoseScrcpy(output, code, stopping) : '';

      if (stopping) {
        this.logger.info(`已停止投屏：${displayName}`);
      } else if (failed) {
        this.logger.error(`投屏异常结束：${displayName}`, `${error}\n${output.slice(-1200)}`.trim());
      } else {
        this.logger.info(`投屏窗口已关闭：${displayName}`);
      }

      if (recordPath) {
        try {
          if (fs.existsSync(recordPath) && fs.statSync(recordPath).size > 0) {
            this.logger.success(`录制文件已保存：${path.basename(recordPath)}`, recordPath);
          } else if (failed) {
            this.logger.warn('录制文件可能未完整写入', recordPath);
          }
        } catch (err) { /* ignore */ }
      }

      this.emitUpdate({
        serial,
        name: displayName,
        code: typeof code === 'number' ? code : -1,
        signal: signal || '',
        expected: stopping,
        error,
        recordPath
      });
    });

    const connLabel = session.connection === 'wireless' ? '无线' : 'USB';
    this.logger.success(`开始投屏：${displayName}（${connLabel}）`, `scrcpy ${args.join(' ')}`);
    if (recordPath) this.logger.info(`正在录制到：${recordPath}`);
    this.emitUpdate(null);
    return { ok: true, session: this.publicSession(session) };
  }

  async detectInputHints(serial) {
    try {
      const out = await this.adb.shell(
        serial,
        'getprop ro.build.version.sdk; getprop ro.product.manufacturer; getprop ro.product.brand',
        4000
      );
      const lines = String(out || '').replace(/\r/g, '').split('\n').map((s) => s.trim());
      return {
        sdk: parseInt(lines[0], 10) || 0,
        manufacturer: lines[1] || '',
        brand: lines[2] || ''
      };
    } catch (err) {
      return { sdk: 0, manufacturer: '', brand: '' };
    }
  }

  async stop(serial) {
    const session = this.sessions.get(serial);
    if (!session) return { ok: true };
    if (session.stopping) return { ok: true };
    session.stopping = true;
    const { pid, name } = session;

    if (process.platform === 'win32') {
      // taskkill without /F sends WM_CLOSE so scrcpy can finalize recordings gracefully.
      await taskkill(['/PID', String(pid)]);
      const exited = await Promise.race([
        session.exitPromise.then(() => true),
        new Promise((resolve) => setTimeout(() => resolve(false), 2200))
      ]);
      if (!exited && !session.exited) {
        await taskkill(['/PID', String(pid), '/T', '/F']);
        await Promise.race([
          session.exitPromise,
          new Promise((resolve) => setTimeout(resolve, 1500))
        ]);
      }
    } else {
      try { session.child.kill('SIGTERM'); } catch (err) { /* ignore */ }
      const exited = await Promise.race([
        session.exitPromise.then(() => true),
        new Promise((resolve) => setTimeout(() => resolve(false), 2000))
      ]);
      if (!exited && !session.exited) {
        try { session.child.kill('SIGKILL'); } catch (err) { /* ignore */ }
      }
    }
    await this.restoreScreenTimeout(session);
    if (!this.logger) return { ok: true };
    return { ok: true, name };
  }

  async restoreScreenTimeout(session) {
    if (!session || !session.originalTimeout) return;
    try {
      await this.adb.shell(
        session.serial,
        `settings put system screen_off_timeout ${session.originalTimeout}`,
        4000
      );
    } catch (err) { /* scrcpy normally restores it in its cleanup step */ }
  }

  stopAllSync() {
    const engine = this.engineManager.resolve();
    for (const session of this.sessions.values()) {
      session.stopping = true;
      try {
        if (process.platform === 'win32') {
          spawnSync('taskkill', ['/PID', String(session.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 });
        } else {
          session.child.kill('SIGKILL');
        }
      } catch (err) { /* ignore */ }
      if (engine && session.originalTimeout && /^\d+$/.test(session.originalTimeout)) {
        try {
          spawnSync(
            engine.adbPath,
            ['-s', session.serial, 'shell', 'settings put system screen_off_timeout', session.originalTimeout],
            { windowsHide: true, timeout: 4000 }
          );
        } catch (err) { /* ignore */ }
      }
    }
    this.sessions.clear();
  }
}

module.exports = {
  MirrorManager,
  buildScrcpyArgs,
  normalizeOptions,
  resolveInputMode,
  diagnoseScrcpy,
  sanitizeName,
  sanitizeFilePart,
  stamp,
  uniqueDisplayName,
  pickForegroundSession,
  pickAutoMirrorDevices
};
