'use strict';

const os = require('os');
const { execFile } = require('child_process');

// Default gateway addresses commonly used by phone personal hotspots.
const KNOWN_HOTSPOT_GATEWAYS = [
  { ip: '192.168.43.1', label: 'Android 热点默认网关' },
  { ip: '192.168.49.1', label: 'Android 热点默认网关' },
  { ip: '192.168.42.1', label: 'Android 热点默认网关' },
  { ip: '192.168.137.1', label: 'Windows 移动热点默认网关' },
  { ip: '192.168.8.1', label: '部分华为机型热点默认网关' },
  { ip: '172.20.10.1', label: 'iPhone 热点默认网关' }
];

// Interfaces Android uses for SoftAP (tethering) instead of the station wlan0.
const HOTSPOT_IFACE_RE = /^(swlan|softap|uap|ap\d|wlan[1-9]|p2p-)/i;

// Phone brands / default Android hotspot names. Used when the PC is already attached to the
// hotspot and no USB phone is available: the Wi-Fi SSID is a strong hint that the gateway is a phone.
const PHONE_SSID_RE = /(redmi|xiaomi|poco|mi\s*\d|mi\s*phone|oppo|vivo|iqoo|honor|huawei|oneplus|realme|meizu|nubia|zte|lenovo|motorola|moto\s|samsung|galaxy|pixel|iphone|ipad|android)/i;

function classifyHotspotSsid(ssid) {
  const text = String(ssid || '').trim();
  if (!text) return { known: false, label: '' };
  if (PHONE_SSID_RE.test(text)) return { known: true, label: `Wi-Fi 名称「${text}」` };
  return { known: false, label: '' };
}

/** Extract the current SSID from Windows `netsh wlan show interfaces` output. */
function parseWifiSsid(text) {
  const src = String(text || '').replace(/\r/g, '');
  const m = src.match(/^\s*SSID\s*:\s*(.+?)\s*$/im);
  return m ? m[1] : '';
}

function isPrivateIp(ip) {
  const m = String(ip || '').match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n > 255)) return false;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return a === 192 && b === 168;
}

function subnet24(ip) {
  const parts = String(ip || '').split('.');
  return parts.length === 4 ? parts.slice(0, 3).join('.') : '';
}

/**
 * Parse `ip -f inet addr` (multi-line) or `ip -o -f inet addr` (single line) output
 * into a list of `{ iface, ip, prefix }`. Only the first IPv4 address per interface is kept.
 */
function parseInetInterfaces(text) {
  const src = String(text || '').replace(/\r/g, '');
  const list = [];
  let current = null;
  for (const raw of src.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    const inline = line.match(/^\d+:\s+([^:@\s]+)\s+inet\s+(\d{1,3}(?:\.\d{1,3}){3})\/(\d+)/);
    if (inline) {
      list.push({ iface: inline[1], ip: inline[2], prefix: Number(inline[3]) });
      current = null;
      continue;
    }
    const head = line.match(/^\d+:\s+([^:@\s]+)(?:@\S+)?:\s+<([^>]*)>/);
    if (head) {
      current = { iface: head[1], flags: head[2], ip: '', prefix: 0 };
      continue;
    }
    const inet = line.match(/^\s+inet\s+(\d{1,3}(?:\.\d{1,3}){3})\/(\d+)/);
    if (inet && current && !current.ip) {
      current.ip = inet[1];
      current.prefix = Number(inet[2]);
      list.push({ iface: current.iface, ip: current.ip, prefix: current.prefix });
      current = null;
    }
  }
  return list.filter((item) => item.ip);
}

/**
 * Pick the phone's own hotspot address from its interface list.
 * Dedicated SoftAP interfaces win; a wlan0 gateway-style address (x.x.x.1) is the fallback
 * for phones that run the hotspot on the station interface.
 */
function pickHotspotIp(interfaces) {
  const list = (Array.isArray(interfaces) ? interfaces : []).filter((x) => x && isPrivateIp(x.ip));
  const dedicated = list.find((x) => HOTSPOT_IFACE_RE.test(String(x.iface || '')));
  if (dedicated) return { ip: dedicated.ip, iface: dedicated.iface };
  const gatewayish = list.find((x) => /^wlan/i.test(String(x.iface || '')) && /\.1$/.test(x.ip));
  if (gatewayish) return { ip: gatewayish.ip, iface: gatewayish.iface };
  return { ip: '', iface: '' };
}

/**
 * Parse default gateways from Windows `route print -4`, Linux `ip route` or
 * macOS `netstat -rn -f inet` output. Returns `[{ gateway, iface, metric }]`.
 */
function parseGatewayRoutes(text, platform = process.platform) {
  const src = String(text || '').replace(/\r/g, '');
  const out = [];
  const seen = new Set();
  const push = (gateway, iface, metric) => {
    if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(String(gateway || ''))) return;
    if (/^0\.0\.0\.0$/.test(gateway) || /^255\./.test(gateway)) return;
    const key = `${gateway}|${iface || ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ gateway, iface: iface || '', metric: Number(metric) || 0 });
  };

  if (platform === 'win32' || /Network Destination\s+Netmask\s+Gateway/i.test(src)) {
    for (const line of src.split('\n')) {
      const m = line.match(/^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d{1,3}(?:\.\d{1,3}){3})\s+(\d{1,3}(?:\.\d{1,3}){3})\s+(\d+)\s*$/);
      if (m) push(m[1], m[2], m[3]);
    }
  }
  for (const line of src.split('\n')) {
    const linux = line.match(/^default\s+via\s+(\d{1,3}(?:\.\d{1,3}){3})\s+dev\s+(\S+)(?:.*\bmetric\s+(\d+))?/);
    if (linux) { push(linux[1], linux[2], linux[3]); continue; }
    const bsd = line.match(/^default\s+(\d{1,3}(?:\.\d{1,3}){3})\s+\S+\s+(\S+)/);
    if (bsd) push(bsd[1], bsd[2], 0);
  }
  out.sort((a, b) => a.metric - b.metric);
  return out;
}

function classifyHotspotGateway(ip) {
  const hit = KNOWN_HOTSPOT_GATEWAYS.find((g) => g.ip === ip);
  return hit ? { known: true, label: hit.label } : { known: false, label: '' };
}

/**
 * Decide whether the PC is attached to a phone hotspot.
 *
 * Signals, strongest first:
 *  1. PC default gateway equals one of the phone's own interface addresses (phone on USB).
 *  2. Phone exposes a dedicated SoftAP interface (swlan0 / ap0 / wlan1 ...) and the PC is on that subnet.
 *  3. Phone exposes a SoftAP interface but the PC is not on that subnet (hotspot on, PC elsewhere).
 *  4. No phone info (pairing without USB): trust the PC gateway when it is a well-known hotspot address.
 */
function resolveHotspot({ phoneIfaces = [], pcIps = [], gateways = [], wifiSsid = '' } = {}) {
  const pcList = (pcIps || []).filter(Boolean);
  const gwList = (gateways || [])
    .map((g) => (typeof g === 'string' ? { gateway: g, iface: '', metric: 0 } : g))
    .filter((g) => g && g.gateway);
  const ifaces = (phoneIfaces || []).filter((x) => x && x.ip);
  const phoneIps = ifaces.map((x) => x.ip);
  const pcSubnets = new Set(pcList.map(subnet24).filter(Boolean));
  const ssid = String(wifiSsid || '').trim();

  const matched = gwList.find((g) => phoneIps.includes(g.gateway));
  if (matched) {
    return {
      detected: true,
      confident: true,
      ip: matched.gateway,
      source: 'phone-gateway',
      iface: matched.iface || '',
      reason: '电脑的默认网关就是这台手机，已确认手机正在作为热点。'
    };
  }

  const picked = pickHotspotIp(ifaces);
  if (picked.ip) {
    const onSubnet = pcSubnets.size === 0 || pcSubnets.has(subnet24(picked.ip));
    if (onSubnet) {
      return {
        detected: true,
        confident: true,
        ip: picked.ip,
        source: 'phone-interface',
        iface: picked.iface,
        reason: `已从手机的热点网卡 ${picked.iface} 读取到地址 ${picked.ip}。`
      };
    }
    return {
      detected: false,
      confident: false,
      ip: '',
      candidate: '',
      phoneHotspot: { ip: picked.ip, iface: picked.iface },
      source: 'phone-interface',
      iface: picked.iface,
      reason: `手机已开启热点（${picked.ip}），但电脑当前不在该热点网络中，请先让电脑连接手机热点。`
    };
  }

  const gw = gwList[0];
  if (!gw) {
    return {
      detected: false,
      confident: false,
      ip: '',
      candidate: '',
      source: 'none',
      iface: '',
      ssid,
      reason: '电脑当前没有可用的网络连接，请先连接手机热点。'
    };
  }
  const ssidCls = classifyHotspotSsid(ssid);
  if (ssidCls.known) {
    return {
      detected: true,
      confident: true,
      ip: gw.gateway,
      source: 'wifi-ssid',
      iface: gw.iface,
      ssid,
      reason: `电脑当前连接的 Wi-Fi「${ssid}」看起来是手机热点，默认网关 ${gw.gateway} 就是手机地址。`
    };
  }
  const cls = classifyHotspotGateway(gw.gateway);
  if (cls.known) {
    return {
      detected: true,
      confident: true,
      ip: gw.gateway,
      source: 'gateway',
      iface: gw.iface,
      ssid,
      reason: `电脑的默认网关 ${gw.gateway} 是常见的手机热点地址（${cls.label}）。`
    };
  }
  return {
    detected: false,
    confident: false,
    ip: '',
    candidate: gw.gateway,
    source: 'gateway',
    iface: gw.iface,
    ssid,
    reason: `电脑的默认网关是 ${gw.gateway}，不像常见手机热点地址；如果这是手机热点，也可以直接使用该地址。`
  };
}

function listPcIps() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const addr of addrs || []) {
      const isV4 = addr.family === 'IPv4' || addr.family === 4;
      if (!isV4 || addr.internal) continue;
      out.push({ name, address: addr.address, netmask: addr.netmask || '' });
    }
  }
  return out;
}

function execText(file, args, timeout = 4000) {
  return new Promise((resolve) => {
    try {
      execFile(file, args, { windowsHide: true, timeout }, (err, stdout) => resolve(err ? '' : String(stdout || '')));
    } catch (err) {
      resolve('');
    }
  });
}

async function getPcGateways(platform = process.platform) {
  let text = '';
  if (platform === 'win32') text = await execText('route', ['print', '-4']);
  else if (platform === 'darwin') text = await execText('netstat', ['-rn', '-f', 'inet']);
  else text = await execText('ip', ['route']);
  return parseGatewayRoutes(text, platform);
}

async function getWifiSsid(platform = process.platform) {
  if (platform !== 'win32') return '';
  const text = await execText('netsh', ['wlan', 'show', 'interfaces']);
  return parseWifiSsid(text);
}

async function getPcNetwork() {
  const ips = listPcIps();
  const [gateways, wifiSsid] = await Promise.all([
    getPcGateways().catch(() => []),
    getWifiSsid().catch(() => '')
  ]);
  return { ips, gateways, wifiSsid };
}

module.exports = {
  KNOWN_HOTSPOT_GATEWAYS,
  HOTSPOT_IFACE_RE,
  PHONE_SSID_RE,
  isPrivateIp,
  subnet24,
  parseInetInterfaces,
  pickHotspotIp,
  parseGatewayRoutes,
  classifyHotspotGateway,
  classifyHotspotSsid,
  parseWifiSsid,
  resolveHotspot,
  listPcIps,
  getPcGateways,
  getWifiSsid,
  getPcNetwork
};
