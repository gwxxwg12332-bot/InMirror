'use strict';

const { execFile } = require('child_process');
const path = require('path');
const { parseInetInterfaces } = require('./network');

const MAX_BUFFER = 64 * 1024 * 1024;

function shellQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

// adb push 的远端文件名带中文等非 ASCII 字符时，部分机型/版本的 adbd 会拒绝创建文件
// （adb: error: failed to copy ... remote couldn't create file: Operation not permitted），
// 此时改用「先推 ASCII 临时名，再用 shell mv 改成原名」的方式。
function shouldRetryPushWithAsciiName(name, raw) {
  if (/[^\x20-\x7e]/.test(String(name || ''))) return true;
  return /couldn't create file|Operation not permitted/i.test(String(raw || ''));
}

function execAdb(adbPath, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const encoding = opts.encoding || 'utf8';
    execFile(adbPath, args, {
      windowsHide: true,
      timeout: opts.timeout || 15000,
      maxBuffer: opts.maxBuffer || MAX_BUFFER,
      encoding
    }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
        return;
      }
      resolve({ stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

function bufToText(value) {
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  return value == null ? '' : String(value);
}

function cleanOutput(text) {
  return bufToText(text)
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line && !/^adb server (version|is out of date)/i.test(line) && !/^daemon (not running|started successfully)/i.test(line) && !/^\* daemon/i.test(line))
    .join('\n')
    .trim();
}

function lastMeaningfulLine(text) {
  const lines = cleanOutput(text).split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.length ? lines[lines.length - 1] : '';
}

function friendlyAdbError(err) {
  if (!err) return '未知错误';
  if (err.code === 'ENOENT') return '找不到 adb 程序，请检查投屏引擎是否完整';
  const out = cleanOutput(`${bufToText(err.stdout)}\n${bufToText(err.stderr)}`);
  if (err.killed || err.signal === 'SIGTERM') return 'ADB 命令执行超时，请检查手机连接后重试';
  if (out) return lastMeaningfulLine(out);
  return err.message || 'ADB 命令执行失败';
}

function isWirelessSerial(serial) {
  if (!serial) return false;
  return /:\d+$/.test(serial) || /_adb-tls-connect\._tcp/i.test(serial) || /^adb-[^.]*\._adb-tls-connect/i.test(serial);
}

function parseDevices(output) {
  const lines = String(output || '').replace(/\r/g, '').split('\n');
  const devices = [];
  const seen = new Set();
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || /^List of devices/i.test(line) || /^\*/.test(line) || /^adb server/i.test(line)) continue;
    const match = line.match(/^(\S+)\s+(.+)$/);
    if (!match) continue;
    const serial = match[1];
    if (seen.has(serial)) continue;
    const rest = match[2].trim();
    let state = '';
    const props = {};
    if (/^no permissions/i.test(rest)) {
      state = 'no permissions';
    } else {
      const tokens = rest.split(/\s+/);
      state = tokens[0];
      for (const token of tokens.slice(1)) {
        const idx = token.indexOf(':');
        if (idx > 0) props[token.slice(0, idx)] = token.slice(idx + 1);
      }
    }
    seen.add(serial);
    const rawModel = props.model ? props.model.replace(/_/g, ' ') : '';
    devices.push({
      serial,
      state,
      properties: props,
      rawModel,
      transportId: props.transport_id || ''
    });
  }
  return devices;
}

function parseWifiFromSerial(serial) {
  const m = String(serial || '').match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
  return m ? m[1] : '';
}

function parseIp(text) {
  const out = String(text || '');
  const m = out.match(/inet\s+(\d{1,3}(?:\.\d{1,3}){3})\//);
  if (m) return m[1];
  const m2 = out.match(/\bsrc\s+(\d{1,3}(?:\.\d{1,3}){3})\b/);
  return m2 ? m2[1] : '';
}

function mapPairFailure(raw) {
  if (/wrong password|bad password|invalid.*code/i.test(raw)) {
    return '配对码不正确或已过期：请关闭手机上的配对弹窗，重新点「使用配对码配对设备」生成新的 6 位配对码，并保持弹窗打开再重试。';
  }
  // adb reports "protocol fault (couldn't read status message)" both for a closed
  // pairing port and when the connection port (5555) is used by mistake.
  if (/protocol fault/i.test(raw)) {
    return '配对端口无效：请填写手机「使用配对码配对设备」弹窗里的 IP:端口，而不是「无线调试」主页面或 5555 这类连接端口；配对弹窗关闭后端口会立即失效，需要重新打开。';
  }
  if (/unable to start pairing client|failed to resolve|no route|refused|timed out|timeout|connect/i.test(raw)) {
    return '无法连接到该配对地址：请确认手机与电脑在同一 Wi-Fi 或热点下、IP 与配对端口填写正确，并保持配对弹窗打开。手机开热点时手机自身没有连 Wi-Fi，配对码不可用，请改用 USB 开启无线后直接连接。';
  }
  return '';
}

function mapConnectFailure(raw) {
  if (/refused/i.test(raw)) {
    return '连接被拒绝：请确认填写的是「无线调试」主页面的连接端口，并保持手机解锁亮屏。';
  }
  if (/timed out|timeout/i.test(raw)) {
    return '连接超时：请确认手机与电脑在同一个 Wi-Fi，且 IP 地址正确。';
  }
  if (/no route|unreachable|failed to resolve/i.test(raw)) {
    return '无法访问该地址：请检查 IP、端口与局域网连接。';
  }
  return '';
}

function mapInstallFailure(raw) {
  const text = String(raw || '');
  if (/INSTALL_FAILED_USER_RESTRICTED/i.test(text)) {
    return '安装被手机拦截：请在开发者选项开启「USB 安装」，并在手机弹窗中允许安装。';
  }
  if (/INSTALL_FAILED_UPDATE_INCOMPATIBLE|signatures do not match/i.test(text)) {
    return '手机上已安装同名应用且签名不同，请先卸载旧版本再安装。';
  }
  if (/INSTALL_FAILED_VERSION_DOWNGRADE/i.test(text)) {
    return '版本降级被拒绝：请先卸载手机上更高版本的应用。';
  }
  if (/INSTALL_FAILED_INSUFFICIENT_STORAGE/i.test(text)) {
    return '手机存储空间不足，无法安装。';
  }
  if (/INSTALL_PARSE_FAILED|Invalid APK|failed to parse/i.test(text)) {
    return '安装包无效或已损坏，请确认这是一个完整的 APK 文件。';
  }
  if (/INSTALL_FAILED_OLDER_SDK/i.test(text)) {
    return '应用要求更高的 Android 版本，当前手机系统过旧。';
  }
  if (/INSTALL_FAILED_ABORTED/i.test(text)) {
    return '安装被取消：请在手机屏幕上确认安装。';
  }
  if (/INSTALL_FAILED_INVALID_APK/i.test(text)) {
    return '安装包无效，无法安装。';
  }
  if (/INSTALL_FAILED/i.test(text)) {
    const m = text.match(/INSTALL_FAILED_[A-Z_]+/);
    return '安装失败：' + (m ? m[0] : '未知原因');
  }
  return '';
}

class AdbService {
  constructor(engineManager, logger) {
    this.engineManager = engineManager;
    this.logger = logger;
  }

  requireEngine() {
    const engine = this.engineManager.resolve();
    if (!engine) {
      const err = new Error('投屏引擎未就绪，请先安装或选择引擎目录');
      err.code = 'ENGINE_MISSING';
      throw err;
    }
    return engine;
  }

  run(args, opts = {}) {
    const engine = this.requireEngine();
    const full = opts.serial ? ['-s', opts.serial, ...args] : args;
    return execAdb(engine.adbPath, full, opts);
  }

  async listDevices() {
    const { stdout } = await this.run(['devices', '-l'], { timeout: 8000 });
    return parseDevices(stdout);
  }

  async getState(serial) {
    const { stdout } = await this.run(['get-state'], { serial, timeout: 6000 });
    return String(stdout).trim();
  }

  async pair(endpoint, code) {
    let out = '';
    try {
      const res = await this.run(['pair', endpoint, code], { timeout: 25000 });
      out = cleanOutput(`${bufToText(res.stdout)}\n${bufToText(res.stderr)}`);
    } catch (err) {
      out = cleanOutput(`${bufToText(err.stdout)}\n${bufToText(err.stderr)}`);
      if (!out) return { ok: false, message: friendlyAdbError(err), detail: '' };
    }
    if (/successfully paired/i.test(out)) {
      const m = out.match(/Successfully paired to\s+([^\s]+)/i);
      return { ok: true, message: '配对成功', detail: m ? m[1] : '', raw: out };
    }
    const mapped = mapPairFailure(out);
    return {
      ok: false,
      message: mapped || ('配对失败：' + (lastMeaningfulLine(out) || '未知错误')),
      raw: out
    };
  }

  async connect(endpoint) {
    let out = '';
    let failedHard = false;
    let hardError = '';
    try {
      const res = await this.run(['connect', endpoint], { timeout: 15000 });
      out = cleanOutput(`${bufToText(res.stdout)}\n${bufToText(res.stderr)}`);
    } catch (err) {
      failedHard = true;
      hardError = friendlyAdbError(err);
      out = cleanOutput(`${bufToText(err.stdout)}\n${bufToText(err.stderr)}`);
    }
    if (/already connected to/i.test(out)) {
      return { ok: true, message: '设备已经连接', raw: out };
    }
    if (/^connected to/im.test(out) && !/failed|cannot|unable/i.test(out)) {
      return { ok: true, message: '连接成功', raw: out };
    }
    if (/failed to connect|cannot connect|unable to connect|failed to authenticate|refused|timed out|no route/i.test(out)) {
      const mapped = mapConnectFailure(out);
      return { ok: false, message: mapped || ('连接失败：' + lastMeaningfulLine(out)), raw: out };
    }
    if (failedHard) return { ok: false, message: hardError, raw: out };
    return { ok: false, message: '连接失败：' + (lastMeaningfulLine(out) || '手机没有响应'), raw: out };
  }

  async disconnect(endpoint) {
    try {
      const res = await this.run(['disconnect', endpoint], { timeout: 10000 });
      const out = cleanOutput(`${bufToText(res.stdout)}\n${bufToText(res.stderr)}`);
      return { ok: true, message: /disconnected/i.test(out) ? '已断开连接' : (out || '已发送断开指令'), raw: out };
    } catch (err) {
      return { ok: false, message: friendlyAdbError(err) };
    }
  }

  async shell(serial, command, timeout = 5000) {
    const res = await this.run(['shell', command], { serial, timeout, maxBuffer: 8 * 1024 * 1024 });
    return bufToText(res.stdout);
  }

  async getWifiIp(serial) {
    try {
      const out = await this.shell(serial, 'ip -f inet addr show wlan0', 5000);
      const ip = parseIp(out);
      if (ip) return ip;
    } catch (err) { /* fall through */ }
    try {
      const out = await this.shell(serial, 'ip route', 5000);
      const ip = parseIp(out);
      if (ip) return ip;
    } catch (err) { /* ignore */ }
    return '';
  }

  /**
   * List all IPv4 interfaces of the phone (`ip -f inet addr`).
   * Used to tell a Wi-Fi LAN address from a SoftAP (personal hotspot) address.
   */
  async getInterfaces(serial) {
    try {
      const out = await this.shell(serial, 'ip -f inet addr', 5000);
      return parseInetInterfaces(out);
    } catch (err) {
      return [];
    }
  }

  async collectDetails(serial) {
    const propsCmd = 'getprop ro.product.marketname; getprop ro.product.model; getprop ro.product.manufacturer; getprop ro.build.version.release; getprop ro.build.version.sdk';
    const tasks = [
      this.shell(serial, propsCmd, 5000),
      this.shell(serial, 'wm size', 5000),
      this.shell(serial, 'wm density', 5000),
      this.shell(serial, 'dumpsys battery', 5000),
      this.shell(serial, 'ip -f inet addr show wlan0', 5000)
    ];
    const results = await Promise.allSettled(tasks);
    const val = (i) => (results[i].status === 'fulfilled' ? results[i].value : '');
    const propLines = val(0).replace(/\r/g, '').split('\n').map((s) => s.trim());
    const marketName = (propLines[0] || '').trim();
    const modelRaw = (propLines[1] || '').trim();
    const mfrRaw = (propLines[2] || '').trim();
    const androidVersion = (propLines[3] || '').trim();
    const sdk = (propLines[4] || '').trim();

    const sizeText = val(1);
    const sizeMatch = sizeText.match(/Override size:\s*(\d+)x(\d+)/) || sizeText.match(/Physical size:\s*(\d+)x(\d+)/);
    const width = sizeMatch ? parseInt(sizeMatch[1], 10) : 0;
    const height = sizeMatch ? parseInt(sizeMatch[2], 10) : 0;

    const densityText = val(2);
    const densityMatch = densityText.match(/Override density:\s*(\d+)/) || densityText.match(/Physical density:\s*(\d+)/);
    const density = densityMatch ? parseInt(densityMatch[1], 10) : 0;

    const batteryText = val(3);
    const levelMatch = batteryText.match(/level:\s*(\d+)/);
    const statusMatch = batteryText.match(/status:\s*(\d+)/);
    const status = statusMatch ? parseInt(statusMatch[1], 10) : 0;
    const powered = /AC powered:\s*true|USB powered:\s*true|Wireless powered:\s*true/i.test(batteryText);
    let plugged = 'none';
    if (/AC powered:\s*true/i.test(batteryText)) plugged = 'ac';
    else if (/USB powered:\s*true/i.test(batteryText)) plugged = 'usb';
    else if (/Wireless powered:\s*true/i.test(batteryText)) plugged = 'wireless';
    const battery = levelMatch
      ? {
          level: Math.max(0, Math.min(100, parseInt(levelMatch[1], 10))),
          charging: status === 2 || status === 5 || powered,
          status,
          plugged
        }
      : null;

    const wifiIp = parseIp(val(4)) || parseWifiFromSerial(serial);

    let manufacturer = mfrRaw;
    if (manufacturer && manufacturer === manufacturer.toLowerCase()) {
      manufacturer = manufacturer.charAt(0).toUpperCase() + manufacturer.slice(1);
    }
    const model = (modelRaw || '').replace(/_/g, ' ');
    let name = marketName || model || 'Android 设备';
    if (marketName && model && marketName.toLowerCase() === model.toLowerCase()) name = model;

    return {
      name,
      marketName,
      model,
      manufacturer,
      androidVersion,
      sdk,
      width,
      height,
      density,
      battery,
      wifiIp
    };
  }

  async screenshot(serial) {
    const res = await this.run(['exec-out', 'screencap -p'], {
      serial,
      encoding: 'buffer',
      timeout: 25000,
      maxBuffer: 96 * 1024 * 1024
    });
    const buf = Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(res.stdout || '');
    if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return buf;
    }
    // Fallback for devices/ADB versions that corrupt binary exec-out streams.
    const remote = `/sdcard/Download/.inmirror_shot_${Date.now()}.png`;
    try {
      await this.shell(serial, `screencap -p ${remote}`, 20000);
      const cat = await this.run(['exec-out', 'cat', remote], {
        serial,
        encoding: 'buffer',
        timeout: 25000,
        maxBuffer: 96 * 1024 * 1024
      });
      const buf2 = Buffer.isBuffer(cat.stdout) ? cat.stdout : Buffer.from(cat.stdout || '');
      if (buf2.length > 8 && buf2[0] === 0x89 && buf2[1] === 0x50 && buf2[2] === 0x4e && buf2[3] === 0x47) {
        return buf2;
      }
    } finally {
      try { await this.shell(serial, `rm -f ${remote}`, 5000); } catch (err) { /* ignore */ }
    }
    throw new Error('截图失败：设备返回了无法识别的图像数据');
  }

  async ensureRemoteDir(serial, remoteDir) {
    await this.shell(serial, `mkdir -p ${remoteDir}`, 6000);
  }

  async push(serial, localPath, remoteDir) {
    const base = path.basename(String(localPath || ''));
    const dir = String(remoteDir || '').replace(/\/+$/, '');
    try {
      const res = await this.run(['push', localPath, remoteDir], { serial, timeout: 600000 });
      return { ok: true, raw: cleanOutput(`${bufToText(res.stdout)}\n${bufToText(res.stderr)}`) };
    } catch (err) {
      const raw = cleanOutput(`${bufToText(err.stdout)}\n${bufToText(err.stderr)}`);
      const first = { ok: false, error: friendlyAdbError(err), raw };
      if (!dir || !base || !shouldRetryPushWithAsciiName(base, raw)) return first;
      const tmpRemote = `${dir}/.inmirror_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.tmp`;
      const finalRemote = `${dir}/${base}`;
      let raw2 = '';
      try {
        const res2 = await this.run(['push', localPath, tmpRemote], { serial, timeout: 600000 });
        raw2 = cleanOutput(`${bufToText(res2.stdout)}\n${bufToText(res2.stderr)}`);
      } catch (err2) {
        return first;
      }
      try {
        await this.shell(serial, `mv -f ${shellQuote(tmpRemote)} ${shellQuote(finalRemote)}`, 15000);
      } catch (mvErr) {
        try { await this.shell(serial, `rm -f ${shellQuote(tmpRemote)}`, 5000); } catch (e) { /* ignore */ }
        return { ok: false, error: `文件已传到手机，但重命名为「${base}」失败：${friendlyAdbError(mvErr)}`, raw: raw2 };
      }
      return { ok: true, raw: raw2 };
    }
  }

  async installApk(serial, apkPath) {
    try {
      const res = await this.run(['install', '-r', apkPath], { serial, timeout: 300000, maxBuffer: 16 * 1024 * 1024 });
      const out = cleanOutput(`${bufToText(res.stdout)}\n${bufToText(res.stderr)}`);
      if (/Success/i.test(out)) return { ok: true, message: '安装成功', raw: out };
      const mapped = mapInstallFailure(out);
      return { ok: false, message: mapped || ('安装失败：' + (lastMeaningfulLine(out) || '未知错误')), raw: out };
    } catch (err) {
      const out = cleanOutput(`${bufToText(err.stdout)}\n${bufToText(err.stderr)}`);
      const mapped = mapInstallFailure(out);
      return { ok: false, message: mapped || ('安装失败：' + (out ? lastMeaningfulLine(out) : friendlyAdbError(err))), raw: out };
    }
  }

  async pull(serial, remotePath, localDir) {
    try {
      const res = await this.run(['pull', remotePath, localDir], { serial, timeout: 600000 });
      return { ok: true, raw: cleanOutput(`${bufToText(res.stdout)}\n${bufToText(res.stderr)}`) };
    } catch (err) {
      return { ok: false, error: friendlyAdbError(err), raw: cleanOutput(`${bufToText(err.stdout)}\n${bufToText(err.stderr)}`) };
    }
  }
}

module.exports = {
  AdbService,
  execAdb,
  parseDevices,
  isWirelessSerial,
  friendlyAdbError,
  cleanOutput,
  bufToText,
  lastMeaningfulLine,
  parseWifiFromSerial,
  mapPairFailure,
  mapInstallFailure,
  shellQuote,
  shouldRetryPushWithAsciiName
};
