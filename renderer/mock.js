/* Demo-mode API: mirrors the preload API shape so the full UI can be exercised
   without a physical Android device. Only loaded when the URL contains ?demo=1. */

const DEFAULT_DOWNLOADS = 'C:\\Users\\Demo\\Downloads\\InMirror';

const DEFAULT_MIRROR = {
  maxSize: 1080, bitrate: 8, maxFps: 60, codec: 'h264', inputMode: 'auto',
  control: true, audio: true, stayAwake: true, turnScreenOff: false,
  alwaysOnTop: false, fullscreen: false, borderless: false, record: false,
  wheelUp: 'scroll-up', wheelDown: 'scroll-down', side1: 'toggle-capture', side2: 'screen-toggle'
};

const clone = (value) => JSON.parse(JSON.stringify(value));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pad2 = (n) => String(n).padStart(2, '0');

function stamp(d = new Date()) {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
}
function baseName(p) {
  const parts = String(p || '').split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : 'file';
}
function safeFile(name) {
  return String(name || 'device').replace(/[^A-Za-z0-9\u4e00-\u9fa5]+/g, '_').replace(/^_+|_+$/g, '') || 'device';
}

function fakeScreenshotSvg(deviceName) {
  const d = new Date();
  const hh = pad2(d.getHours());
  const mm = pad2(d.getMinutes());
  const colors = ['#1D211A', '#F7B84B', '#FFFFFF', '#5B8DEF', '#EF6A5A', '#FFFFFF', '#2E5D4A', '#F2C94C', '#8B6CEF', '#FFFFFF', '#3DBE8B', '#F2994A'];
  let icons = '';
  for (let r = 0; r < 3; r += 1) {
    for (let c = 0; c < 4; c += 1) {
      const color = colors[r * 4 + c];
      icons += `<rect x="${44 + c * 72}" y="${392 + r * 76}" width="52" height="52" rx="16" fill="${color}" opacity="${color === '#FFFFFF' ? '0.75' : '1'}"/>`;
    }
  }
  const dockColors = ['#1D211A', '#F7B84B', '#FFFFFF', '#2E5D4A'];
  let dock = '';
  for (let i = 0; i < 4; i += 1) {
    dock += `<rect x="${60 + i * 66}" y="${692 + 0}" width="44" height="44" rx="14" fill="${dockColors[i]}" opacity="${dockColors[i] === '#FFFFFF' ? '0.85' : '1'}"/>`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="780" viewBox="0 0 360 780">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#E4F9AE"/><stop offset="0.42" stop-color="#C6F36B"/><stop offset="1" stop-color="#2C5A47"/>
    </linearGradient>
  </defs>
  <rect width="360" height="780" fill="url(#bg)"/>
  <circle cx="318" cy="118" r="140" fill="#ffffff" opacity="0.15"/>
  <circle cx="34" cy="650" r="180" fill="#0f1a12" opacity="0.13"/>
  <text x="180" y="56" text-anchor="middle" font-family="Segoe UI, sans-serif" font-size="13" font-weight="600" fill="#17200F">9:41</text>
  <text x="180" y="190" text-anchor="middle" font-family="Bahnschrift, Segoe UI, sans-serif" font-size="88" font-weight="700" fill="#17200F">${hh}:${mm}</text>
  <text x="180" y="224" text-anchor="middle" font-family="Segoe UI, sans-serif" font-size="14" font-weight="600" fill="#17200F" opacity="0.72">12月18日 星期五 · ${deviceName.replace(/[<>&]/g, '')}</text>
  <rect x="28" y="256" width="304" height="104" rx="24" fill="#ffffff" opacity="0.48"/>
  <text x="52" y="294" font-family="Segoe UI, sans-serif" font-size="13" font-weight="600" fill="#17200F" opacity="0.65">杭州市 · 空气优</text>
  <text x="52" y="336" font-family="Bahnschrift, Segoe UI, sans-serif" font-size="34" font-weight="700" fill="#17200F">22° 晴</text>
  <text x="308" y="334" text-anchor="end" font-family="Segoe UI, sans-serif" font-size="12" fill="#17200F" opacity="0.6">映屏截图预览</text>
  ${icons}
  <rect x="36" y="676" width="288" height="72" rx="28" fill="#ffffff" opacity="0.32"/>
  ${dock}
  <rect x="128" y="760" width="104" height="5" rx="2.5" fill="#17200F" opacity="0.5"/>
  </svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

export function createMockApi(realApi) {
  const listeners = {
    devices: new Set(), mirror: new Set(), log: new Set(),
    transfer: new Set(), engine: new Set(), theme: new Set(), reverse: new Set()
  };
  const on = (set) => (cb) => {
    if (typeof cb !== 'function') return () => {};
    set.add(cb);
    return () => set.delete(cb);
  };

  let settings = {
    theme: 'light', engineDir: '', downloadDir: '', screenshotDir: '', recordDir: '',
    mirror: { ...DEFAULT_MIRROR }
  };
  let seq = 100;
  let logs = [];
  let sessions = [];
  let transfersSeq = 0;

  const xiaomi = {
    serial: 'XM14DEMO001', state: 'device', online: true, connection: 'usb',
    name: 'Xiaomi 14', model: '23127PN0CC', manufacturer: 'Xiaomi',
    androidVersion: '14', sdk: '34', width: 1200, height: 2670, density: 460,
    battery: { level: 86, charging: true, status: 2, plugged: 'usb' },
    wifiIp: '192.168.1.23', transportId: '1'
  };
  const oppo = {
    serial: '192.168.1.36:37125', state: 'device', online: true, connection: 'wireless',
    name: 'OPPO Find X7', model: 'PHZ110', manufacturer: 'OPPO',
    androidVersion: '14', sdk: '34', width: 1264, height: 2780, density: 510,
    battery: { level: 64, charging: false, status: 3, plugged: 'none' },
    wifiIp: '192.168.1.36', transportId: '2'
  };
  let devices = [xiaomi, oppo];

  const engineInfo = {
    ready: true,
    dir: 'D:\\InMirror\\resources\\scrcpy',
    source: 'bundled',
    sourceLabel: '应用内置',
    adbPath: 'D:\\InMirror\\resources\\scrcpy\\adb.exe',
    scrcpyPath: 'D:\\InMirror\\resources\\scrcpy\\scrcpy.exe',
    scrcpyVersion: '5.1',
    adbVersion: '37.0.4-17106620',
    engineVersion: '5.1',
    error: ''
  };

  function effectivePaths() {
    const base = settings.downloadDir || DEFAULT_DOWNLOADS;
    return {
      downloadDir: base,
      screenshotDir: settings.screenshotDir || `${base}\\Screenshots`,
      recordDir: settings.recordDir || `${base}\\Recordings`
    };
  }
  function currentTheme() {
    if (settings.theme === 'system') {
      try { return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; } catch (err) { return 'light'; }
    }
    return settings.theme === 'dark' ? 'dark' : 'light';
  }
  function pushLog(level, message, detail = '') {
    const entry = { id: ++seq, ts: Date.now(), level, message, detail };
    logs.push(entry);
    if (logs.length > 400) logs.splice(0, logs.length - 400);
    listeners.log.forEach((cb) => { try { cb(clone(entry)); } catch (err) { /* ignore */ } });
    return entry;
  }
  function seedLog(level, message, detail, ts) {
    logs.push({ id: ++seq, ts, level, message, detail: detail || '' });
  }
  function emitDevices() {
    const copy = clone(devices);
    listeners.devices.forEach((cb) => { try { cb(copy); } catch (err) { /* ignore */ } });
  }
  function emitMirror(ended = null) {
    const payload = { sessions: clone(sessions), ended };
    listeners.mirror.forEach((cb) => { try { cb(payload); } catch (err) { /* ignore */ } });
  }
  function emitTransfer(t) {
    listeners.transfer.forEach((cb) => { try { cb(clone(t)); } catch (err) { /* ignore */ } });
  }
  const reversePresets = [
    { id: 'sharp', label: '清晰优先', hint: '1600px · 高画质 · 15 fps' },
    { id: 'balanced', label: '均衡', hint: '1280px · 中画质 · 20 fps' },
    { id: 'smooth', label: '省流', hint: '960px · 低画质 · 25 fps' }
  ];
  const reverseState = {
    running: false, port: 0, urls: [], clients: 0, preset: 'sharp', presets: reversePresets,
    displayId: '1', displays: [{ id: '1', label: '屏幕 1（主屏）', width: 1920, height: 1080, primary: true }],
    hotspot: { detected: false, confident: false, ip: '', candidate: '', gateway: '', iface: '', ssid: '', source: 'none', subnet: '', reason: '' },
    live: { fps: 0, kbps: 0 }, frame: { width: 0, height: 0 }, error: ''
  };
  function reverseSnapshot() {
    if (reverseState.running) {
      reverseState.urls = [{ ip: '192.168.1.23', name: 'WLAN', hotspot: false, url: `http://192.168.1.23:${reverseState.port}/` }];
      reverseState.clients = 1;
      reverseState.live = { fps: 15, kbps: 420 };
      reverseState.frame = { width: 1600, height: 900 };
    } else {
      reverseState.urls = [];
      reverseState.clients = 0;
      reverseState.live = { fps: 0, kbps: 0 };
      reverseState.frame = { width: 0, height: 0 };
    }
    return clone(reverseState);
  }
  function emitReverse() {
    const snap = reverseSnapshot();
    listeners.reverse.forEach((cb) => { try { cb(snap); } catch (err) { /* ignore */ } });
  }
  function findOnline(serial) {
    const dev = devices.find((d) => d.serial === serial);
    if (!dev) return { error: '找不到该设备，请重新连接后再试' };
    if (!dev.online) return { error: '设备当前不可用，请重新连接后再试' };
    return { device: dev };
  }
  function fakeScrcpyArgs(serial, name, o) {
    const args = ['-s', serial, `--window-title=映屏 · ${name}`];
    if (o.maxSize > 0) args.push(`--max-size=${o.maxSize}`);
    args.push(`--video-bit-rate=${o.bitrate}M`, `--max-fps=${o.maxFps}`);
    if (o.codec !== 'h264') args.push(`--video-codec=${o.codec}`);
    if (o.control === false) args.push('--no-control');
    if (o.control !== false && (o.inputMode === 'uhid' || o.inputMode === 'sdk')) {
      args.push(`--keyboard=${o.inputMode}`, `--mouse=${o.inputMode}`);
    }
    if (!o.audio) args.push('--no-audio');
    if (o.stayAwake && o.control !== false) args.push('--stay-awake', '--keep-active');
    if (o.turnScreenOff) args.push('--turn-screen-off');
    if (o.control !== false && (o.stayAwake || o.turnScreenOff)) args.push('--screen-off-timeout=1800');
    if (o.newDisplay) args.push('--new-display');
    if (o.alwaysOnTop) args.push('--always-on-top');
    if (o.fullscreen) args.push('--fullscreen');
    if (o.borderless) args.push('--window-borderless');
    return 'scrcpy ' + args.join(' ');
  }

  const bootNow = Date.now();
  seedLog('info', '映屏 InMirror v1.0.0 已启动', '演示模式：当前为模拟设备与模拟会话，不会连接真实手机。', bootNow - 260000);
  seedLog('success', '发现设备：Xiaomi 14（USB）', 'XM14DEMO001', bootNow - 250000);
  seedLog('success', '发现设备：OPPO Find X7（无线）', '192.168.1.36:37125', bootNow - 244000);
  seedLog('info', '已开启无线连接：192.168.1.36:37125', '现在可以拔掉数据线，在投屏页选择无线设备', bootNow - 190000);
  seedLog('success', '开始投屏：Xiaomi 14（USB）', fakeScrcpyArgs('XM14DEMO001', 'Xiaomi 14', { ...DEFAULT_MIRROR }), bootNow - 92000);
  sessions.push({
    serial: xiaomi.serial, name: xiaomi.name, pid: 48212, startedAt: bootNow - 92000,
    connection: 'usb', options: { ...DEFAULT_MIRROR }, recordPath: ''
  });

  const api = {
    app: {
      async info() {
        let base = {};
        try {
          const r = await realApi.app.info();
          if (r && r.ok !== false) base = r;
        } catch (err) { /* ignore */ }
        return {
          ...base,
          ok: true,
          name: '映屏 InMirror',
          version: base.version || '1.0.0',
          demo: true,
          theme: currentTheme(),
          dataDir: base.dataDir || 'C:\\Users\\Demo\\AppData\\Roaming\\InMirror',
          defaults: {
            downloadDir: DEFAULT_DOWNLOADS,
            screenshotDir: `${DEFAULT_DOWNLOADS}\\Screenshots`,
            recordDir: `${DEFAULT_DOWNLOADS}\\Recordings`
          }
        };
      },
      async openExternal(url) {
        try { return await realApi.app.openExternal(url); } catch (err) { return { ok: true }; }
      },
      async openPath() { return { ok: true }; },
      async showItemInFolder() { return { ok: true }; },
      async copy(text) {
        try { return await realApi.app.copy(text); } catch (err) { return { ok: true }; }
      }
    },
    settings: {
      async get() {
        return { ok: true, settings: clone(settings), effective: effectivePaths(), theme: currentTheme() };
      },
      async update(patch) {
        const p = patch && typeof patch === 'object' ? patch : {};
        const engineDirChanged = Object.prototype.hasOwnProperty.call(p, 'engineDir');
        if (p.mirror && typeof p.mirror === 'object') settings.mirror = { ...settings.mirror, ...p.mirror };
        for (const key of ['theme', 'engineDir', 'downloadDir', 'screenshotDir', 'recordDir']) {
          if (Object.prototype.hasOwnProperty.call(p, key)) settings[key] = p[key];
        }
        const theme = currentTheme();
        if (p.theme && realApi && realApi.settings) {
          try { await realApi.settings.update({ theme: p.theme }); } catch (err) { /* ignore */ }
        }
        if (p.theme) listeners.theme.forEach((cb) => { try { cb({ theme }); } catch (err) { /* ignore */ } });
        return {
          ok: true, settings: clone(settings), effective: effectivePaths(), theme,
          engine: engineDirChanged ? clone(engineInfo) : null
        };
      }
    },
    dialog: {
      async pick(payload) {
        await wait(160);
        const kind = payload && payload.kind;
        if (kind === 'apk') {
          return { ok: true, paths: ['C:\\Users\\Demo\\Downloads\\InMirror\\DemoApp-2.4.1.apk'] };
        }
        if (kind === 'files') {
          return {
            ok: true,
            paths: [
              'C:\\Users\\Demo\\Documents\\季度产品规划.pdf',
              'C:\\Users\\Demo\\Pictures\\cover-shot.png',
              'C:\\Users\\Demo\\Downloads\\demo-clip.mp4'
            ]
          };
        }
        if (kind === 'folder') {
          const title = String((payload && payload.title) || '');
          let dir = 'C:\\Users\\Demo\\Desktop';
          if (title.includes('截图')) dir = 'C:\\Users\\Demo\\Pictures\\InMirror\\Screenshots';
          else if (title.includes('录制')) dir = 'C:\\Users\\Demo\\Videos\\InMirror\\Recordings';
          else if (title.includes('下载') || title.includes('文件')) dir = 'C:\\Users\\Demo\\Documents\\InMirror';
          return { ok: true, paths: [dir] };
        }
        return { ok: true, paths: [] };
      }
    },
    engine: {
      async info() { return { ok: true, engine: clone(engineInfo), installing: false, progress: null }; },
      async install() { return { ok: true, engine: clone(engineInfo) }; },
      async chooseDir() { return { ok: true, cancelled: true }; },
      onProgress: on(listeners.engine)
    },
    devices: {
      async list() { return { ok: true, devices: clone(devices) }; },
      async refresh() { await wait(220); return { ok: true, devices: clone(devices) }; },
      onUpdate: on(listeners.devices)
    },
    wireless: {
      async pair(payload) {
        const endpoint = String((payload && payload.endpoint) || '').trim();
        const code = String((payload && payload.code) || '').trim();
        pushLog('info', `正在配对无线调试设备：${endpoint}`);
        await wait(850);
        if (!/^[A-Za-z0-9.\-]+:\d{1,5}$/.test(endpoint)) {
          const msg = '无法连接到该配对地址，请确认手机与电脑在同一 Wi-Fi，且地址和端口填写正确。';
          pushLog('warn', `无线调试配对失败：${endpoint}`, msg);
          return { ok: false, error: msg };
        }
        if (code === '000000') {
          const msg = '配对码不正确或已过期，请在手机上重新生成配对码。';
          pushLog('warn', `无线调试配对失败：${endpoint}`, msg);
          return { ok: false, error: msg };
        }
        pushLog('success', `无线调试配对成功：${endpoint}`, endpoint);
        return { ok: true, message: '配对成功', endpoint };
      },
      async connect(payload) {
        const endpoint = String((payload && payload.endpoint) || '').trim();
        pushLog('info', `正在连接无线设备：${endpoint}`);
        await wait(760);
        if (!/^[A-Za-z0-9.\-]+:\d{1,5}$/.test(endpoint)) {
          const msg = '地址格式应为 IP:端口，例如 192.168.1.23:37099';
          pushLog('warn', `无线连接失败：${endpoint}`, msg);
          return { ok: false, error: msg };
        }
        const existing = devices.find((d) => d.serial === endpoint);
        if (existing) {
          pushLog('success', `无线连接成功：${endpoint}`, '设备已经连接');
          return { ok: true, message: '设备已经连接', endpoint, devices: clone(devices) };
        }
        const host = endpoint.split(':')[0];
        devices.push({
          serial: endpoint, state: 'device', online: true, connection: 'wireless',
          name: 'Pixel 9 Pro', model: 'GZC4K', manufacturer: 'Google',
          androidVersion: '15', sdk: '35', width: 1280, height: 2856, density: 480,
          battery: { level: 78, charging: false, status: 3, plugged: 'none' },
          wifiIp: host, transportId: String(devices.length + 1)
        });
        pushLog('success', `无线连接成功：${endpoint}`, '连接成功');
        emitDevices();
        return { ok: true, message: '连接成功', endpoint, devices: clone(devices) };
      },
      async disconnect(payload) {
        const endpoint = String((payload && payload.endpoint) || '').trim();
        pushLog('info', `正在断开无线设备：${endpoint}`);
        await wait(320);
        devices = devices.filter((d) => d.serial !== endpoint);
        pushLog('success', `已断开无线设备：${endpoint}`);
        emitDevices();
        return { ok: true, message: '已断开连接', devices: clone(devices) };
      },
      async hotspot(payload) {
        pushLog('info', '正在检测电脑网络与手机热点…');
        await wait(520);
        const serial = payload && payload.serial;
        const usb = devices.find((d) => d.serial === serial && d.online && d.connection === 'usb');
        const result = {
          ok: true,
          pc: {
            ips: [{ name: 'WLAN', address: '192.168.43.27', netmask: '255.255.255.0' }],
            gateways: [{ gateway: '192.168.43.1', iface: '192.168.43.27', metric: 50 }],
            wifiSsid: 'REDMI K80 Ultra'
          },
          phone: {
            name: usb ? usb.name : '',
            ifaces: usb ? [{ iface: 'swlan0', ip: '192.168.43.1', prefix: 24 }] : []
          },
          hotspot: {
            detected: true,
            confident: true,
            ip: '192.168.43.1',
            source: 'gateway',
            iface: '',
            reason: '电脑的默认网关 192.168.43.1 是常见的手机热点地址（Android 热点默认网关）。'
          }
        };
        pushLog('success', '检测到手机热点：192.168.43.1', '电脑 IP 192.168.43.27');
        return result;
      },
      async enable(payload) {
        const serial = payload && payload.serial;
        const check = findOnline(serial);
        if (check.error) return { ok: false, error: check.error };
        const dev = check.device;
        if (dev.connection === 'wireless') return { ok: false, error: '这台设备已经通过无线方式连接' };
        const hotspotIp = dev.wifiIp ? '' : '192.168.43.1';
        if (!dev.wifiIp && !hotspotIp) return { ok: false, error: '无法获取手机 IP：请确认手机已连接 Wi-Fi 或已开启个人热点。' };
        const ip = hotspotIp || dev.wifiIp;
        pushLog('info', `正在为 ${dev.name} 开启无线调试（tcpip 5555）`);
        await wait(1100);
        pushLog('info', '已切换 ADB 到 TCP 模式', 'restarting in TCP mode port: 5555');
        const endpoint = `${ip}:5555`;
        if (!devices.some((d) => d.serial === endpoint)) {
          devices.push({ ...clone(dev), serial: endpoint, connection: 'wireless', transportId: String(devices.length + 1) });
        }
        const note = hotspotIp ? '已通过手机热点开启无线连接' : '已开启无线连接';
        pushLog('success', `${note}：${endpoint}`, '现在可以拔掉数据线，在投屏页选择无线设备');
        emitDevices();
        return { ok: true, endpoint, viaHotspot: !!hotspotIp, message: `${note}：${endpoint}，现在可以拔掉数据线。`, devices: clone(devices) };
      }
    },
    mirror: {
      async start(payload) {
        const serial = payload && payload.serial;
        const check = findOnline(serial);
        if (check.error) return { ok: false, error: check.error };
        if (sessions.some((s) => s.serial === serial)) return { ok: false, error: '这台设备已经在投屏中了' };
        const dev = check.device;
        const opts = { ...DEFAULT_MIRROR, ...((payload && payload.options) || {}) };
        if (opts.control !== false && opts.inputMode === 'auto') {
          opts.inputMode = /xiaomi|redmi|poco/i.test(`${dev.manufacturer || ''} ${dev.name || ''}`) ? 'uhid' : 'sdk';
        }
        let recordPath = '';
        if (opts.record) recordPath = `${effectivePaths().recordDir}\\InMirror_${safeFile(dev.name)}_${stamp()}.mp4`;
        const session = {
          serial, name: dev.name, pid: 40000 + Math.floor(Math.random() * 9000),
          startedAt: Date.now(), connection: dev.connection, options: opts, recordPath
        };
        sessions.push(session);
        const conn = dev.connection === 'wireless' ? '无线' : 'USB';
        pushLog('success', `开始投屏：${dev.name}（${conn}）`, fakeScrcpyArgs(serial, dev.name, opts));
        if (recordPath) pushLog('info', `正在录制到：${recordPath}`);
        emitMirror(null);
        return { ok: true, session: clone(session) };
      },
      async stop(payload) {
        const serial = payload && payload.serial;
        const idx = sessions.findIndex((s) => s.serial === serial);
        if (idx < 0) return { ok: true };
        const [removed] = sessions.splice(idx, 1);
        await wait(420);
        pushLog('info', `已停止投屏：${removed.name}`);
        emitMirror({ serial, name: removed.name, code: 0, signal: '', expected: true, error: '', recordPath: removed.recordPath || '' });
        return { ok: true };
      },
      async list() { return { ok: true, sessions: clone(sessions) }; },
      onUpdate: on(listeners.mirror)
    },
    tools: {
      async screenshot(payload) {
        const serial = payload && payload.serial;
        const check = findOnline(serial);
        if (check.error) return { ok: false, error: check.error };
        const dev = check.device;
        pushLog('info', `正在截图：${dev.name}`);
        await wait(560);
        const dir = effectivePaths().screenshotDir;
        const filename = `InMirror_${safeFile(dev.name)}_${stamp()}.png`;
        const target = `${dir}\\${filename}`;
        const dataUrl = fakeScreenshotSvg(dev.name);
        pushLog('success', `截图已保存：${filename}`, target);
        return { ok: true, path: target, dir, filename, size: Math.round(dataUrl.length * 0.72), dataUrl };
      },
      async push(payload) {
        const serial = payload && payload.serial;
        const paths = Array.isArray(payload && payload.paths) ? payload.paths.filter(Boolean) : [];
        const check = findOnline(serial);
        if (check.error) return { ok: false, error: check.error };
        if (!paths.length) return { ok: false, error: '请选择要发送的文件' };
        const results = [];
        for (let i = 0; i < paths.length; i += 1) {
          const p = paths[i];
          const name = baseName(p);
          const id = `push-${Date.now()}-${++transfersSeq}-${i}`;
          const size = Math.round((1.4 + i * 0.8) * 1024 * 1024);
          const remotePath = `/sdcard/Download/InMirror/${name}`;
          emitTransfer({ id, type: 'push', status: 'running', name, path: p, size, remoteDir: '/sdcard/Download/InMirror', remotePath, serial, at: Date.now() });
          await wait(680);
          emitTransfer({ id, type: 'push', status: 'done', name, path: p, size, remoteDir: '/sdcard/Download/InMirror', remotePath, serial, message: '已保存到 /sdcard/Download/InMirror', at: Date.now() });
          pushLog('success', `已发送文件：${name}`, `→ 手机 ${remotePath}`);
          results.push({ ok: true, name, size });
        }
        return { ok: true, results };
      },
      async installApk(payload) {
        const serial = payload && payload.serial;
        const apkPath = payload && payload.path;
        const check = findOnline(serial);
        if (check.error) return { ok: false, error: check.error };
        const name = baseName(apkPath);
        const id = `apk-${Date.now()}-${++transfersSeq}`;
        const base = { id, type: 'apk', name, path: apkPath, size: Math.round(18.6 * 1024 * 1024), serial, at: Date.now() };
        emitTransfer({ ...base, status: 'running', message: '正在安装…' });
        pushLog('info', `正在安装 APK：${name}`, check.device.name);
        await wait(1000);
        if (/fail/i.test(name)) {
          const msg = '安装被手机拦截：请在开发者选项开启「USB 安装」，并在手机弹窗中允许安装。';
          emitTransfer({ ...base, status: 'error', message: msg });
          pushLog('error', `APK 安装失败：${name}`, msg);
          return { ok: false, error: msg, name };
        }
        emitTransfer({ ...base, status: 'done', message: '安装成功' });
        pushLog('success', `APK 安装成功：${name}`, check.device.name);
        return { ok: true, message: '安装成功', name };
      },
      async pull(payload) {
        const serial = payload && payload.serial;
        let remotePath = String((payload && payload.remotePath) || '').trim();
        const localDir = String((payload && payload.localDir) || '').trim() || effectivePaths().downloadDir;
        const check = findOnline(serial);
        if (check.error) return { ok: false, error: check.error };
        if (!remotePath) return { ok: false, error: '请输入手机上的文件或文件夹路径' };
        if (!remotePath.startsWith('/')) remotePath = '/' + remotePath;
        const clean = remotePath.replace(/\/+$/g, '') || '/';
        const name = baseName(clean) || 'sdcard';
        const localPath = `${localDir}\\${name}`;
        const id = `pull-${Date.now()}-${++transfersSeq}`;
        const base = { id, type: 'pull', name, remotePath: clean, localDir, localPath, serial, at: Date.now() };
        emitTransfer({ ...base, status: 'running', message: '正在取回…' });
        pushLog('info', `正在从手机取回：${clean}`, check.device.name);
        await wait(850);
        emitTransfer({ ...base, status: 'done', message: `已保存到 ${localPath}` });
        pushLog('success', `已取回文件：${name}`, `→ ${localPath}`);
        return { ok: true, localPath, message: `已保存到 ${localPath}` };
      },
      onTransfer: on(listeners.transfer)
    },
    reverse: {
      async status() { return { ok: true, ...reverseSnapshot() }; },
      async start(payload) {
        const p = payload || {};
        if (p.preset && reversePresets.some((x) => x.id === p.preset)) reverseState.preset = p.preset;
        if (p.displayId !== undefined) reverseState.displayId = String(p.displayId);
        if (!reverseState.running) {
          reverseState.running = true;
          reverseState.port = 8765;
          pushLog('success', '反向投屏已启动', '手机浏览器打开 http://192.168.1.23:8765/');
        }
        emitReverse();
        return { ok: true, ...reverseSnapshot() };
      },
      async stop() {
        if (reverseState.running) {
          reverseState.running = false;
          pushLog('info', '反向投屏已停止');
        }
        emitReverse();
        return { ok: true, ...reverseSnapshot() };
      },
      onUpdate: on(listeners.reverse)
    },
    logs: {
      async list() { return { ok: true, logs: clone(logs) }; },
      async clear() { logs = []; return { ok: true }; },
      onEntry: on(listeners.log)
    },
    theme: { onChange: on(listeners.theme) },
    getPathForFile: (file) => {
      try { return realApi.getPathForFile(file); } catch (err) { return ''; }
    }
  };

  return api;
}
