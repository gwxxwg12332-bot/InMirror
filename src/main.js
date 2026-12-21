'use strict';

const { app, BrowserWindow, ipcMain, shell, dialog, clipboard, nativeTheme, Menu } = require('electron');
const path = require('path');
const fs = require('fs');

const { Logger } = require('./main/logger');
const { SettingsStore } = require('./main/store');
const { EngineManager, isEngineDir } = require('./main/engine');
const {
  AdbService,
  isWirelessSerial,
  friendlyAdbError,
  cleanOutput,
  bufToText,
  parseWifiFromSerial
} = require('./main/adb');
const {
  MirrorManager,
  sanitizeFilePart,
  stamp,
  pickForegroundSession,
  pickAutoMirrorDevices
} = require('./main/mirror');
const { SideButtons } = require('./main/sidebuttons');
const { ReverseCast } = require('./main/reverse');
const { getPcNetwork, resolveHotspot, isPrivateIp } = require('./main/network');

const APP_NAME = '映屏 InMirror';
const DEMO = process.env.INMIRROR_DEMO === '1' || process.argv.includes('--demo');
const PACKAGE_VERSION = require('../package.json').version;

app.setName('InMirror');
// The UI is a lightweight 2D dashboard; software rendering avoids GPU-driver
// crashes on VMs, remote desktop sessions and machines with outdated drivers.
app.disableHardwareAcceleration();
if (DEMO) {
  app.setPath('userData', path.join(app.getPath('appData'), 'InMirrorDemo'));
}

let mainWindow = null;
let logger = null;
let store = null;
let engineManager = null;
let adbService = null;
let mirrorManager = null;
let sideButtons = null;
let reverseCast = null;

let currentDevices = [];
let deviceDetailsCache = new Map();
let prevDeviceMap = new Map();
let pollInFlight = null;
let pollTimer = null;
let lastPollError = '';
let lastSentDevicesJson = '';
let rendererCrashCount = 0;
let rendererCrashAt = 0;
let installingEngine = false;
let engineProgress = null;
// Serials that must not be auto-mirrored again until the phone disconnects:
// the user stopped the mirror, closed the window, or an auto-start failed once.
const autoMirrorSuppressed = new Set();

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      mainWindow.focus();
      try {
        mainWindow.setAlwaysOnTop(true);
        mainWindow.setAlwaysOnTop(false);
      } catch (err) { /* ignore */ }
      mainWindow.moveTop();
    }
  });
  app.whenReady().then(init);
}

function send(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const wc = mainWindow.webContents;
    if (!wc || wc.isDestroyed() || wc.isCrashed()) return;
    wc.send(channel, payload);
  } catch (err) { /* window is closing or renderer is restarting */ }
}

function fail(message) {
  return { ok: false, error: message instanceof Error ? message.message : String(message || '操作失败') };
}

function register(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await fn(event, ...args);
    } catch (err) {
      const message = err && err.message ? err.message : '操作失败';
      if (logger) logger.error(`操作失败：${channel}`, message);
      return fail(message);
    }
  });
}

function effectiveTheme() {
  if (!store) return 'light';
  const t = store.get().theme;
  if (t === 'system') return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  return t;
}

function overlayForTheme(theme) {
  const dark = theme === 'dark';
  return {
    color: dark ? '#111310' : '#F4F2EC',
    symbolColor: dark ? '#F2F0E8' : '#1C1D1A',
    height: 44
  };
}

function applyTheme() {
  const theme = effectiveTheme();
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      if (process.platform === 'win32') {
        mainWindow.setTitleBarOverlay(overlayForTheme(theme));
      }
      mainWindow.setBackgroundColor(theme === 'dark' ? '#111310' : '#F4F2EC');
    } catch (err) { /* ignore */ }
  }
  return theme;
}

function createWindow() {
  const theme = effectiveTheme();
  const iconPath = path.join(app.getAppPath(), 'assets', 'icon.png');
  const options = {
    width: 1320,
    height: 860,
    minWidth: 1080,
    minHeight: 720,
    show: false,
    title: APP_NAME,
    backgroundColor: theme === 'dark' ? '#111310' : '#F4F2EC',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  };
  if (process.platform === 'win32') {
    options.titleBarStyle = 'hidden';
    options.titleBarOverlay = overlayForTheme(theme);
  }
  mainWindow = new BrowserWindow(options);

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
  });
  // Safety net: if the renderer is slow to paint (or ready-to-show never fires),
  // still show the window instead of leaving the user with a silent launch.
  const showTimer = setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) mainWindow.show();
  }, 3000);
  mainWindow.on('closed', () => {
    clearTimeout(showTimer);
    mainWindow = null;
    // The hidden capture window would otherwise keep the app alive invisibly.
    if (reverseCast) reverseCast.stop();
    if (BrowserWindow.getAllWindows().length === 0) app.quit();
  });

  const wc = mainWindow.webContents;
  let loadRetries = 0;
  wc.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return; // -3 = aborted (normal during navigation)
    if (loadRetries < 1) {
      loadRetries += 1;
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          const query = {};
          if (DEMO) query.demo = '1';
          mainWindow.loadFile(path.join(app.getAppPath(), 'renderer', 'index.html'), { query }).catch(() => {});
        }
      }, 400);
    } else if (logger) {
      logger.error('界面加载失败', `${errorDescription || errorCode}`);
    }
  });
  wc.on('render-process-gone', (event, details) => {
    const reason = (details && details.reason) || 'unknown';
    if (logger) logger.error('界面进程异常退出', reason);
    if (!mainWindow || mainWindow.isDestroyed() || reason === 'clean-exit') return;
    // Auto-recover from a one-off renderer crash, but do not loop forever if it keeps crashing.
    const now = Date.now();
    if (now - rendererCrashAt > 60000) rendererCrashCount = 0;
    rendererCrashAt = now;
    rendererCrashCount += 1;
    if (rendererCrashCount <= 3) {
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          try {
            mainWindow.reload();
            mainWindow.show();
          } catch (err) { /* ignore */ }
        }
      }, 600);
    }
  });
  wc.on('unresponsive', () => {
    if (logger) logger.warn('界面暂时无响应', '正在等待界面恢复');
  });
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault();
      if (/^https:\/\//i.test(url)) shell.openExternal(url);
    }
  });

  const query = {};
  if (DEMO) query.demo = '1';
  mainWindow.loadFile(path.join(app.getAppPath(), 'renderer', 'index.html'), { query });
}

/* ------------------------------------------------------------------ */
/* Device discovery                                                    */
/* ------------------------------------------------------------------ */

function buildDevice(raw, details) {
  const d = details || {};
  const fallbackName = raw.rawModel || 'Android 设备';
  return {
    serial: raw.serial,
    state: raw.state || 'unknown',
    online: raw.state === 'device',
    connection: isWirelessSerial(raw.serial) ? 'wireless' : 'usb',
    name: d.name || fallbackName,
    model: d.model || raw.rawModel || '',
    manufacturer: d.manufacturer || '',
    androidVersion: d.androidVersion || '',
    sdk: d.sdk || '',
    width: d.width || 0,
    height: d.height || 0,
    density: d.density || 0,
    battery: d.battery || null,
    wifiIp: d.wifiIp || parseWifiFromSerial(raw.serial) || '',
    transportId: raw.transportId || ''
  };
}

function connectionLabel(device) {
  return device.connection === 'wireless' ? '无线' : 'USB';
}

function logDeviceTransitions(devices) {
  const next = new Map(devices.map((d) => [d.serial, d]));
  for (const [serial, d] of next) {
    const prev = prevDeviceMap.get(serial);
    if (!prev) {
      if (d.online) {
        logger.success(`发现设备：${d.name}（${connectionLabel(d)}）`, serial);
      } else if (d.state === 'unauthorized') {
        logger.warn(`发现设备，等待授权：${d.name}`, '请解锁手机，在「允许 USB 调试吗？」弹窗中点击允许');
      } else {
        logger.warn(`发现设备（${d.state}）：${d.name}`, serial);
      }
    } else if (prev.state !== d.state) {
      if (d.online) {
        logger.success(`设备已上线：${d.name}（${connectionLabel(d)}）`, serial);
      } else if (d.state === 'unauthorized') {
        logger.warn(`设备等待授权：${d.name}`, '请解锁手机，在「允许 USB 调试吗？」弹窗中点击允许');
      } else {
        logger.warn(`设备状态变化：${d.name} → ${d.state}`, serial);
      }
    }
  }
  for (const [serial, prev] of prevDeviceMap) {
    if (!next.has(serial)) {
      logger.warn(`设备已断开：${prev.name || serial}`, serial);
    }
  }
  prevDeviceMap = next;
}

async function refreshDevices({ force = false } = {}) {
  if (pollInFlight) return pollInFlight;
  pollInFlight = (async () => {
    const engine = engineManager.resolve();
    if (!engine) {
      if (currentDevices.length) {
        currentDevices = [];
        lastSentDevicesJson = '[]';
        prevDeviceMap = new Map();
        send('devices:update', []);
      }
      return currentDevices;
    }

    let rawDevices;
    try {
      rawDevices = await adbService.listDevices();
      lastPollError = '';
    } catch (err) {
      const msg = friendlyAdbError(err);
      if (msg !== lastPollError) {
        lastPollError = msg;
        logger.warn('读取设备列表失败', msg);
      }
      return currentDevices;
    }

    const now = Date.now();
    const alive = new Set(rawDevices.map((d) => d.serial));
    for (const key of [...deviceDetailsCache.keys()]) {
      if (!alive.has(key)) deviceDetailsCache.delete(key);
    }

    const devices = await Promise.all(rawDevices.map(async (raw) => {
      if (raw.state !== 'device') return buildDevice(raw, null);
      const cached = deviceDetailsCache.get(raw.serial);
      if (cached && !force && now - cached.at < 10000) {
        return buildDevice(raw, cached.details);
      }
      try {
        const details = await adbService.collectDetails(raw.serial);
        deviceDetailsCache.set(raw.serial, { at: Date.now(), details });
        return buildDevice(raw, details);
      } catch (err) {
        if (cached) return buildDevice(raw, cached.details);
        return buildDevice(raw, null);
      }
    }));

    logDeviceTransitions(devices);
    currentDevices = devices;
    const json = JSON.stringify(devices);
    if (json !== lastSentDevicesJson) {
      lastSentDevicesJson = json;
      send('devices:update', devices);
    }
    maybeAutoMirror(devices);
    return devices;
  })();
  try {
    return await pollInFlight;
  } finally {
    pollInFlight = null;
  }
}

/**
 * 无感投屏：每轮设备检测后，为「在线、还没在投屏、也不在抑制名单里」的手机
 * 自动开始投屏（使用当前投屏设置）。每台设备每次连接只自动尝试一次；用户手动
 * 停止或关闭投屏窗口后不会反复弹出，重新插拔 / 重新连接后恢复自动投屏。
 */
function maybeAutoMirror(devices) {
  if (DEMO || !mirrorManager || !store || !logger) return;
  try {
    const online = new Set(devices.filter((d) => d.online).map((d) => d.serial));
    for (const serial of [...autoMirrorSuppressed]) {
      if (!online.has(serial)) autoMirrorSuppressed.delete(serial);
    }
    const mirror = store.get().mirror || {};
    const enabled = mirror.autoMirror !== false;
    if (!enabled || !engineManager || !engineManager.resolve()) return;
    const picked = pickAutoMirrorDevices(devices, mirrorManager.list(), autoMirrorSuppressed, enabled);
    for (const device of picked) {
      autoMirrorSuppressed.add(device.serial);
      const connLabel = device.connection === 'wireless' ? '无线' : 'USB';
      logger.info(
        `检测到新设备，自动开始投屏：${device.name}（${connLabel}）`,
        '可在投屏设置中关闭「新设备自动投屏」'
      );
      mirrorManager.start({
        serial: device.serial,
        name: device.name,
        connection: device.connection,
        options: mirror
      }).then((res) => {
        if (!res || !res.ok) {
          logger.warn(`自动投屏未启动：${device.name}`, (res && res.error) || '未知原因');
        }
      }).catch((err) => {
        logger.warn(`自动投屏失败：${device.name}`, err && err.message ? err.message : String(err));
      });
    }
  } catch (err) {
    logger.warn('自动投屏检查失败', err && err.message ? err.message : String(err));
  }
}

function startPolling() {
  if (DEMO || pollTimer) return;
  const tick = async () => {
    try {
      await refreshDevices();
    } catch (err) {
      // refreshDevices handles its own errors; this is a safety net.
    }
  };
  tick();
  pollTimer = setInterval(tick, 2000);
}

function requireOnlineDevice(serial) {
  const device = currentDevices.find((d) => d.serial === serial);
  if (!device) return { error: '找不到该设备，请重新连接后再试' };
  if (!device.online) {
    if (device.state === 'unauthorized') return { error: '设备尚未授权，请先在手机上允许 USB 调试' };
    return { error: `设备当前不可用（${device.state}），请重新连接后再试` };
  }
  return { device };
}

function normalizeEndpoint(raw) {
  let s = String(raw || '').trim().replace(/^adb:\/\//i, '').replace(/\/+$/g, '');
  if (!s) return { ok: false, error: '请输入地址，例如 192.168.1.23:37099' };
  const m = s.match(/^([A-Za-z0-9][A-Za-z0-9.\-]*):(\d{1,5})$/);
  if (!m) return { ok: false, error: '地址格式应为 IP:端口，例如 192.168.1.23:37099' };
  const port = Number(m[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: '端口号需在 1–65535 之间' };
  }
  return { ok: true, endpoint: `${m[1]}:${port}`, host: m[1] };
}

/* ------------------------------------------------------------------ */
/* IPC handlers                                                        */
/* ------------------------------------------------------------------ */

// Enable the low-level mouse helper while any controllable mirror session exists:
// in UHID mode scrcpy captures the mouse (side button 1 releases / re-captures it
// with Left Alt, side button 2 toggles the phone screen); in every mode the helper
// also applies the user's mouse-wheel / side-button mappings.
function syncSideButtons() {
  if (!sideButtons || !mirrorManager) return;
  const need = mirrorManager
    .list()
    .some((s) => s.options && s.options.control);
  if (need) {
    const wasActive = sideButtons.active;
    if (sideButtons.start() && !wasActive) {
      logger.info('鼠标辅助已启用', '侧键与滚轮映射可在投屏设置中自定义');
    }
  } else if (sideButtons.active) {
    sideButtons.stop();
  }
}

function registerIpc() {
  register('app:info', async () => {
    const downloads = app.getPath('downloads');
    const base = path.join(downloads, 'InMirror');
    return {
      ok: true,
      name: APP_NAME,
      version: PACKAGE_VERSION,
      electron: process.versions.electron,
      isPackaged: app.isPackaged,
      dataDir: app.getPath('userData'),
      theme: effectiveTheme(),
      demo: DEMO,
      defaults: {
        downloadDir: base,
        screenshotDir: path.join(base, 'Screenshots'),
        recordDir: path.join(base, 'Recordings')
      }
    };
  });

  register('app:openExternal', async (_e, url) => {
    if (typeof url !== 'string' || !/^https:\/\//i.test(url)) return fail('只允许打开 HTTPS 链接');
    await shell.openExternal(url);
    return { ok: true };
  });

  register('app:openPath', async (_e, target) => {
    if (typeof target !== 'string' || !target) return fail('路径无效');
    const error = await shell.openPath(target);
    return error ? fail(error) : { ok: true };
  });

  register('app:showItemInFolder', async (_e, target) => {
    if (typeof target !== 'string' || !target) return fail('路径无效');
    if (fs.existsSync(target)) shell.showItemInFolder(target);
    return { ok: true };
  });

  register('app:copy', async (_e, text) => {
    clipboard.writeText(String(text == null ? '' : text).slice(0, 300000));
    return { ok: true };
  });

  register('settings:get', async () => {
    return { ok: true, settings: store.get(), effective: store.effectivePaths(), theme: effectiveTheme() };
  });

  register('settings:update', async (_e, patch) => {
    const before = store.get();
    const settings = store.update(patch);
    let engine = null;
    if (before.theme !== settings.theme) {
      const theme = applyTheme();
      send('theme:changed', { theme });
    }
    if (before.engineDir !== settings.engineDir) {
      engine = await engineManager.getInfo(true);
      deviceDetailsCache.clear();
      await refreshDevices({ force: true });
    }
    return { ok: true, settings, effective: store.effectivePaths(), theme: effectiveTheme(), engine };
  });

  register('dialog:pick', async (_e, payload) => {
    const kind = payload && payload.kind;
    const opts = { title: (payload && payload.title) || '选择', defaultPath: (payload && payload.defaultPath) || undefined };
    if (kind === 'apk') {
      opts.properties = ['openFile'];
      opts.filters = [{ name: 'Android 应用安装包', extensions: ['apk'] }];
    } else if (kind === 'folder') {
      opts.properties = ['openDirectory', 'createDirectory'];
    } else {
      opts.properties = ['openFile', 'multiSelections'];
    }
    const result = await dialog.showOpenDialog(mainWindow, opts);
    if (result.canceled) return { ok: true, paths: [] };
    return { ok: true, paths: result.filePaths || [] };
  });

  register('engine:info', async (_e, force) => {
    const engine = await engineManager.getInfo(Boolean(force));
    return { ok: true, engine, installing: installingEngine, progress: engineProgress };
  });

  register('engine:install', async () => {
    if (installingEngine) return fail('投屏引擎正在安装中，请稍候');
    installingEngine = true;
    engineProgress = { phase: 'download', percent: 0, message: '准备下载投屏引擎…' };
    send('engine:progress', engineProgress);
    try {
      const engine = await engineManager.install((progress) => {
        engineProgress = progress;
        send('engine:progress', progress);
      });
      installingEngine = false;
      engineProgress = null;
      deviceDetailsCache.clear();
      await refreshDevices({ force: true });
      return { ok: true, engine };
    } catch (err) {
      installingEngine = false;
      engineProgress = null;
      return fail(err.message || '安装投屏引擎失败');
    }
  });

  register('engine:chooseDir', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择包含 scrcpy.exe 与 adb.exe 的文件夹',
      properties: ['openDirectory']
    });
    if (result.canceled || !result.filePaths.length) return { ok: true, cancelled: true };
    const dir = result.filePaths[0];
    if (!isEngineDir(dir)) {
      return fail('所选文件夹需要同时包含 scrcpy.exe 和 adb.exe');
    }
    const settings = store.update({ engineDir: dir });
    engineManager.cache.clear();
    const engine = await engineManager.getInfo(true);
    deviceDetailsCache.clear();
    await refreshDevices({ force: true });
    logger.success('已切换投屏引擎目录', dir);
    return { ok: true, settings, engine, effective: store.effectivePaths() };
  });

  register('devices:list', async () => {
    if (DEMO) return { ok: true, devices: currentDevices };
    const devices = await refreshDevices();
    return { ok: true, devices };
  });

  register('devices:refresh', async () => {
    if (DEMO) return { ok: true, devices: currentDevices };
    deviceDetailsCache.clear();
    const devices = await refreshDevices({ force: true });
    return { ok: true, devices };
  });

  register('wireless:pair', async (_e, payload) => {
    const endpointCheck = normalizeEndpoint(payload && payload.endpoint);
    if (!endpointCheck.ok) return fail(endpointCheck.error);
    const code = String((payload && payload.code) || '').trim();
    if (!/^\d{6}$/.test(code)) return fail('配对码应为 6 位数字，请查看手机上的配对码');
    const { endpoint } = endpointCheck;
    logger.info(`正在配对无线调试设备：${endpoint}`);
    const result = await adbService.pair(endpoint, code);
    if (result.ok) {
      logger.success(`无线调试配对成功：${endpoint}`, result.detail || '');
      return { ok: true, message: result.message, endpoint };
    }
    logger.warn(`无线调试配对失败：${endpoint}`, result.message);
    return { ok: false, error: result.message };
  });

  register('wireless:connect', async (_e, payload) => {
    const endpointCheck = normalizeEndpoint(payload && payload.endpoint);
    if (!endpointCheck.ok) return fail(endpointCheck.error);
    const { endpoint } = endpointCheck;
    logger.info(`正在连接无线设备：${endpoint}`);
    const result = await adbService.connect(endpoint);
    if (result.ok) {
      logger.success(`无线连接成功：${endpoint}`, result.message);
      await refreshDevices({ force: true });
      return { ok: true, message: result.message, endpoint, devices: currentDevices };
    }
    logger.warn(`无线连接失败：${endpoint}`, result.message);
    return { ok: false, error: result.message };
  });

  register('wireless:disconnect', async (_e, payload) => {
    const endpoint = String((payload && payload.endpoint) || '').trim();
    if (!endpoint || /\s/.test(endpoint)) return fail('无效的设备地址');
    logger.info(`正在断开无线设备：${endpoint}`);
    const result = await adbService.disconnect(endpoint);
    if (result.ok) {
      logger.success(`已断开无线设备：${endpoint}`);
      await refreshDevices({ force: true });
      return { ok: true, message: result.message, devices: currentDevices };
    }
    logger.warn(`断开无线设备失败：${endpoint}`, result.message);
    return fail(result.message);
  });

  register('wireless:hotspot', async (_e, payload) => {
    const serial = payload && payload.serial;
    let phoneIfaces = [];
    let phoneName = '';
    if (serial) {
      const check = requireOnlineDevice(serial);
      if (!check.error && check.device.connection === 'usb') {
        phoneName = check.device.name;
        phoneIfaces = await adbService.getInterfaces(serial);
      }
    }
    const pc = await getPcNetwork();
    const hotspot = resolveHotspot({
      phoneIfaces,
      pcIps: pc.ips.map((x) => x.address),
      gateways: pc.gateways,
      wifiSsid: pc.wifiSsid
    });
    return {
      ok: true,
      pc: { ips: pc.ips, gateways: pc.gateways, wifiSsid: pc.wifiSsid || '' },
      phone: { name: phoneName, ifaces: phoneIfaces },
      hotspot
    };
  });

  register('wireless:enable', async (_e, payload) => {
    const serial = payload && payload.serial;
    if (!serial) return fail('请选择一台通过 USB 连接的设备');
    const check = requireOnlineDevice(serial);
    if (check.error) return fail(check.error);
    const device = check.device;
    if (device.connection === 'wireless') return fail('这台设备已经通过无线方式连接');

    const [phoneIfaces, pc] = await Promise.all([
      adbService.getInterfaces(serial),
      getPcNetwork().catch(() => ({ ips: [], gateways: [], wifiSsid: '' }))
    ]);
    const hotspot = resolveHotspot({
      phoneIfaces,
      pcIps: pc.ips.map((x) => x.address),
      gateways: pc.gateways,
      wifiSsid: pc.wifiSsid
    });
    const wifiIface = phoneIfaces.find((x) => /^wlan0$/i.test(x.iface) && isPrivateIp(x.ip));
    const wifiIp = device.wifiIp || (wifiIface ? wifiIface.ip : '') || (await adbService.getWifiIp(serial));

    // Candidate addresses to try, most likely first: the phone's hotspot address when the
    // PC is attached to that hotspot, then the normal Wi-Fi LAN address.
    const candidates = [];
    const addCandidate = (ip) => {
      const value = String(ip || '').trim();
      if (!value || !isPrivateIp(value) || candidates.includes(value)) return;
      candidates.push(value);
    };
    if (hotspot.detected && hotspot.ip) addCandidate(hotspot.ip);
    if (wifiIp) addCandidate(wifiIp);
    for (const item of phoneIfaces) if (/^wlan/i.test(item.iface)) addCandidate(item.ip);
    if (hotspot.phoneHotspot && hotspot.phoneHotspot.ip) addCandidate(hotspot.phoneHotspot.ip);

    if (!candidates.length) {
      const message = '无法获取手机 IP：请确认手机已连接 Wi-Fi，或已开启个人热点并让电脑连接该热点，同时保持 USB 连接。';
      logger.warn(`开启无线调试失败：${device.name}`, message);
      return fail(message);
    }

    logger.info(`正在为 ${device.name} 开启无线调试（tcpip 5555）`);
    try {
      const res = await adbService.run(['tcpip', '5555'], { serial, timeout: 10000 });
      const out = cleanOutput(`${bufToText(res.stdout)}\n${bufToText(res.stderr)}`);
      logger.info('已切换 ADB 到 TCP 模式', out);
    } catch (err) {
      const message = '开启 TCP 模式失败：' + friendlyAdbError(err);
      logger.error(`开启无线调试失败：${device.name}`, message);
      return fail(message);
    }

    let endpoint = '';
    let lastError = '';
    for (const ip of candidates) {
      const target = `${ip}:5555`;
      let result = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 1200 : 700));
        result = await adbService.connect(target);
        if (result.ok) break;
      }
      if (result && result.ok) {
        endpoint = target;
        break;
      }
      lastError = result ? result.message : '未知错误';
      logger.warn(`自动连接无线设备失败：${target}`, lastError);
    }

    if (endpoint) {
      const viaHotspot = !!(hotspot.detected && hotspot.ip && endpoint.startsWith(`${hotspot.ip}:`));
      const note = viaHotspot ? '已通过手机热点开启无线连接' : '已开启无线连接';
      logger.success(`${note}：${endpoint}`, '现在可以拔掉数据线，在投屏页选择无线设备');
      await refreshDevices({ force: true });
      return {
        ok: true,
        endpoint,
        viaHotspot,
        message: `${note}：${endpoint}，现在可以拔掉数据线。`,
        devices: currentDevices
      };
    }
    const tried = candidates.map((ip) => `${ip}:5555`).join('、');
    const message = `已开启 5555 端口，但自动连接失败（已尝试 ${tried}）：${lastError}。请确认电脑与手机处于同一 Wi-Fi 或已连接手机热点后，在上方手动连接。`;
    logger.warn('自动连接无线设备失败', message);
    return fail(message);
  });

  register('mirror:start', async (_e, payload) => {
    const serial = payload && payload.serial;
    const check = requireOnlineDevice(serial);
    if (check.error) return fail(check.error);
    const device = check.device;
    autoMirrorSuppressed.delete(serial);
    const result = await mirrorManager.start({
      serial,
      name: device.name,
      connection: device.connection,
      options: payload && payload.options
    });
    if (!result || !result.ok) autoMirrorSuppressed.add(serial);
    return result;
  });

  register('mirror:stop', async (_e, payload) => {
    const serial = payload && payload.serial;
    if (!serial) return fail('缺少设备标识');
    autoMirrorSuppressed.add(serial);
    return await mirrorManager.stop(serial);
  });

  register('mirror:list', async () => {
    return { ok: true, sessions: mirrorManager.list() };
  });

  register('tools:screenshot', async (_e, payload) => {
    const serial = payload && payload.serial;
    const check = requireOnlineDevice(serial);
    if (check.error) return fail(check.error);
    const device = check.device;
    const dir = store.effectivePaths().screenshotDir;
    fs.mkdirSync(dir, { recursive: true });
    const filename = `InMirror_${sanitizeFilePart(device.name)}_${stamp()}.png`;
    const target = path.join(dir, filename);
    logger.info(`正在截图：${device.name}`);
    try {
      const buffer = await adbService.screenshot(serial);
      fs.writeFileSync(target, buffer);
      logger.success(`截图已保存：${filename}`, target);
      return {
        ok: true,
        path: target,
        dir,
        filename,
        size: buffer.length,
        dataUrl: `data:image/png;base64,${buffer.toString('base64')}`
      };
    } catch (err) {
      const message = err && err.message ? err.message : '截图失败';
      logger.error(`截图失败：${device.name}`, message);
      return fail(message);
    }
  });

  register('tools:push', async (_e, payload) => {
    const serial = payload && payload.serial;
    const paths = Array.isArray(payload && payload.paths) ? payload.paths.filter((p) => typeof p === 'string' && p) : [];
    if (!paths.length) return fail('请选择要发送的文件');
    if (paths.length > 100) return fail('一次最多发送 100 个文件');
    const check = requireOnlineDevice(serial);
    if (check.error) return fail(check.error);
    const device = check.device;
    const remoteDir = '/sdcard/Download/InMirror';
    try {
      await adbService.ensureRemoteDir(serial, remoteDir);
    } catch (err) {
      logger.warn('创建手机目标目录失败，将继续尝试推送', friendlyAdbError(err));
    }

    const results = [];
    for (let i = 0; i < paths.length; i += 1) {
      const filePath = paths[i];
      const name = path.basename(filePath);
      const id = `push-${Date.now()}-${i}`;
      let stat = null;
      try {
        stat = fs.statSync(filePath);
      } catch (err) {
        stat = null;
      }
      if (!stat || !stat.isFile()) {
        const error = stat ? '仅支持发送文件，不支持直接发送文件夹' : '文件不存在或无法读取';
        send('transfer:update', { id, type: 'push', status: 'error', name, path: filePath, size: 0, message: error, serial, at: Date.now() });
        logger.warn(`发送文件失败：${name}`, error);
        results.push({ ok: false, name, error });
        continue;
      }
      const remotePath = `${remoteDir}/${name}`;
      send('transfer:update', {
        id, type: 'push', status: 'running', name, path: filePath, size: stat.size,
        remoteDir, remotePath, serial, at: Date.now()
      });
      const res = await adbService.push(serial, filePath, remoteDir + '/');
      if (res.ok) {
        send('transfer:update', {
          id, type: 'push', status: 'done', name, path: filePath, size: stat.size,
          remoteDir, remotePath, serial, message: `已保存到 ${remoteDir}`, at: Date.now()
        });
        logger.success(`已发送文件：${name}`, `→ 手机 ${remotePath}`);
        results.push({ ok: true, name, size: stat.size });
      } else {
        send('transfer:update', {
          id, type: 'push', status: 'error', name, path: filePath, size: stat.size,
          remoteDir, remotePath, serial, message: res.error, at: Date.now()
        });
        logger.error(`发送文件失败：${name}`, res.error);
        results.push({ ok: false, name, error: res.error });
      }
    }
    return { ok: results.every((r) => r.ok), results, partial: results.some((r) => r.ok) && results.some((r) => !r.ok) };
  });

  register('tools:installApk', async (_e, payload) => {
    const serial = payload && payload.serial;
    const apkPath = payload && payload.path;
    if (!apkPath || typeof apkPath !== 'string') return fail('请选择 APK 文件');
    if (path.extname(apkPath).toLowerCase() !== '.apk') return fail('请选择 .apk 格式的安装包');
    let stat = null;
    try { stat = fs.statSync(apkPath); } catch (err) { stat = null; }
    if (!stat || !stat.isFile()) return fail('APK 文件不存在或无法读取');
    const check = requireOnlineDevice(serial);
    if (check.error) return fail(check.error);
    const device = check.device;
    const name = path.basename(apkPath);
    const id = `apk-${Date.now()}`;
    const base = { id, type: 'apk', name, path: apkPath, size: stat.size, serial, at: Date.now() };
    send('transfer:update', { ...base, status: 'running', message: '正在安装…' });
    logger.info(`正在安装 APK：${name}`, device.name);
    const result = await adbService.installApk(serial, apkPath);
    if (result.ok) {
      send('transfer:update', { ...base, status: 'done', message: result.message });
      logger.success(`APK 安装成功：${name}`, device.name);
      return { ok: true, message: result.message, name };
    }
    send('transfer:update', { ...base, status: 'error', message: result.message });
    logger.error(`APK 安装失败：${name}`, result.message);
    return { ok: false, error: result.message, name };
  });

  register('tools:pull', async (_e, payload) => {
    const serial = payload && payload.serial;
    let remotePath = String((payload && payload.remotePath) || '').trim();
    if (!remotePath) return fail('请输入手机上的文件或文件夹路径');
    if (!remotePath.startsWith('/')) remotePath = '/' + remotePath;
    let localDir = String((payload && payload.localDir) || '').trim() || store.effectivePaths().downloadDir;
    const check = requireOnlineDevice(serial);
    if (check.error) return fail(check.error);
    const device = check.device;
    try {
      fs.mkdirSync(localDir, { recursive: true });
    } catch (err) {
      return fail('无法创建保存目录：' + err.message);
    }
    const cleanRemote = remotePath.replace(/\/+$/g, '') || '/';
    const baseName = path.basename(cleanRemote) || 'sdcard';
    const localPath = path.join(localDir, baseName);
    const id = `pull-${Date.now()}`;
    const base = { id, type: 'pull', name: baseName, remotePath: cleanRemote, localDir, localPath, serial, at: Date.now() };
    send('transfer:update', { ...base, status: 'running', message: '正在取回…' });
    logger.info(`正在从手机取回：${cleanRemote}`, device.name);
    const result = await adbService.pull(serial, cleanRemote, localDir);
    if (result.ok) {
      send('transfer:update', { ...base, status: 'done', message: `已保存到 ${localPath}` });
      logger.success(`已取回文件：${baseName}`, `→ ${localPath}`);
      return { ok: true, localPath, message: `已保存到 ${localPath}` };
    }
    send('transfer:update', { ...base, status: 'error', message: result.error });
    logger.error(`取回文件失败：${baseName}`, result.error);
    return fail(result.error);
  });

  register('logs:list', async () => ({ ok: true, logs: logger.list() }));

  register('logs:clear', async () => {
    logger.clear();
    return { ok: true };
  });

  register('reverse:status', async () => reverseCast.status());

  register('reverse:start', async (_e, payload) => {
    const opts = payload && typeof payload === 'object' ? payload : {};
    return await reverseCast.start({
      preset: opts.preset,
      displayId: opts.displayId,
      port: opts.port
    });
  });

  register('reverse:stop', async () => await reverseCast.stop());
}

/* ------------------------------------------------------------------ */
/* App lifecycle                                                       */
/* ------------------------------------------------------------------ */

async function init() {
  Menu.setApplicationMenu(null);
  logger = new Logger(400);
  store = new SettingsStore(app.getPath('userData'), app.getPath('downloads'));
  engineManager = new EngineManager(app, store, logger);
  adbService = new AdbService(engineManager, logger);
  mirrorManager = new MirrorManager({ engineManager, adbService, store, logger });
  reverseCast = new ReverseCast({
    logger,
    clientHtmlPath: path.join(app.getAppPath(), 'renderer', 'reverse.html'),
    onStatus: (status) => send('reverse:update', status)
  });
  sideButtons = new SideButtons({
    logger,
    // Live mirror settings: wheel / side-button action mappings.
    getConfig: () => {
      const m = store ? store.get().mirror : {};
      const sessions = mirrorManager ? mirrorManager.list() : [];
      const active = sessions.find((s) => s.options && s.options.control);
      return {
        wheelUp: m.wheelUp || 'scroll-up',
        wheelDown: m.wheelDown || 'scroll-down',
        side1: m.side1 || 'toggle-capture',
        side2: m.side2 || 'screen-toggle',
        uhid: !!(active && active.options.inputMode === 'uhid')
      };
    },
    // Fallback for releasing the mouse when the Alt tap is ignored: focus the
    // main window so scrcpy receives FOCUS_LOST and drops the mouse capture.
    focusOtherWindow: () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
    },
    // Side button 2 toggles the phone screen: ask the device which scrcpy
    // shortcut to send (Alt+O turns it off, Alt+Shift+O turns it on).
    // With several phones mirrored at once, query the phone whose mirror window
    // is in the foreground so each window toggles its own phone.
    isScreenOn: async () => {
      const sessions = mirrorManager.list();
      if (!sessions.length) return null;
      let fgTitle = '';
      try {
        fgTitle = sideButtons ? sideButtons.foregroundTitle() : '';
      } catch (err) {
        fgTitle = '';
      }
      const target = pickForegroundSession(sessions, fgTitle);
      const serial = target ? target.serial : '';
      if (!serial) return null;
      try {
        const out = await adbService.shell(serial, 'dumpsys SurfaceFlinger | grep powerMode', 1500);
        const m = /powerMode=(\w+)/.exec(String(out || ''));
        if (!m) return null;
        return m[1] !== 'Off';
      } catch (err) {
        return null;
      }
    }
  });

  logger.on('entry', (entry) => send('log:entry', entry));
  mirrorManager.on('update', (payload) => {
    // A mirror window was closed / stopped: do not auto-open it again until the
    // phone is reconnected (the user can still press「开始投屏」at any time).
    if (payload && payload.ended && payload.ended.serial) {
      autoMirrorSuppressed.add(payload.ended.serial);
    }
    send('mirror:update', payload);
    syncSideButtons();
  });
  nativeTheme.on('updated', () => {
    if (store && store.get().theme === 'system') {
      const theme = applyTheme();
      send('theme:changed', { theme });
    }
  });

  registerIpc();
  createWindow();

  mainWindow.webContents.once('did-finish-load', () => {
    if (!DEMO) {
      logger.info(`${APP_NAME} v${PACKAGE_VERSION} 已启动`, `Electron ${process.versions.electron}`);
      startPolling();
    }
  });
}

app.on('before-quit', () => {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (sideButtons) sideButtons.stop();
  if (reverseCast) reverseCast.stop();
  if (mirrorManager) mirrorManager.stopAllSync();
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0 && store) {
    createWindow();
  }
});
