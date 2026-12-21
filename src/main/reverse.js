'use strict';

/**
 * Reverse casting: stream this computer's screen to a phone browser on the
 * same LAN and inject the phone's touches back as mouse / keyboard input.
 *
 * Design notes
 *  - Everything lives in the Electron main process: a tiny HTTP server serves
 *    the phone page (renderer/reverse.html), a minimal RFC 6455 WebSocket
 *    server pushes JPEG frames (binary) and receives JSON control messages.
 *  - Frames are grabbed with desktopCapturer.getSources() thumbnails and
 *    encoded with nativeImage.toJPEG(). Visual novels are mostly static, so a
 *    low frame rate is plenty; frames identical to the previous one are not
 *    re-sent at all, which keeps Wi-Fi quiet and the phone cool.
 *  - Input is injected with user32 (koffi): SetCursorPos + mouse_event for
 *    pointer / wheel, keybd_event for keys, SendInput(KEYEVENTF_UNICODE) for
 *    typed text. Phone coordinates are normalised (0..1) and mapped onto the
 *    chosen display, so any capture resolution works.
 */

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { app, BrowserWindow, desktopCapturer, screen, ipcMain } = require('electron');
const { getPcNetwork, resolveHotspot, subnet24 } = require('./network');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const DEFAULT_PORT = 8765;
const MAX_PORT_ATTEMPTS = 20;
const MAX_FRAME_SKIP_BYTES = 4 * 1024 * 1024;
const MAX_TEXT_LENGTH = 200;
const MAX_CLIENTS = 8;

const QUALITY_PRESETS = {
  sharp: { label: '清晰优先', hint: '1600px · 高画质 · 15 fps', maxWidth: 1600, quality: 82, fps: 15 },
  balanced: { label: '均衡', hint: '1280px · 中画质 · 20 fps', maxWidth: 1280, quality: 72, fps: 20 },
  smooth: { label: '省流', hint: '960px · 低画质 · 25 fps', maxWidth: 960, quality: 60, fps: 25 }
};

// Virtual keys + scan codes (scancodes are what DirectInput-style games read).
const KEYS = {
  enter: { vk: 0x0d, scan: 0x1c },
  esc: { vk: 0x1b, scan: 0x01 },
  space: { vk: 0x20, scan: 0x39 },
  tab: { vk: 0x09, scan: 0x0f },
  backspace: { vk: 0x08, scan: 0x0e },
  ctrl: { vk: 0xa2, scan: 0x1d },
  shift: { vk: 0xa0, scan: 0x2a },
  alt: { vk: 0xa4, scan: 0x38 },
  up: { vk: 0x26, scan: 0x48, ext: true },
  down: { vk: 0x28, scan: 0x50, ext: true },
  left: { vk: 0x25, scan: 0x4b, ext: true },
  right: { vk: 0x27, scan: 0x4d, ext: true },
  pageup: { vk: 0x21, scan: 0x49, ext: true },
  pagedown: { vk: 0x22, scan: 0x51, ext: true },
  home: { vk: 0x24, scan: 0x47, ext: true },
  end: { vk: 0x23, scan: 0x4f, ext: true },
  insert: { vk: 0x2d, scan: 0x52, ext: true },
  delete: { vk: 0x2e, scan: 0x53, ext: true },
  f: { vk: 0x46, scan: 0x21 },
  minus: { vk: 0xbd, scan: 0x0c },
  equal: { vk: 0xbb, scan: 0x0d },
  comma: { vk: 0xbc, scan: 0x33 },
  period: { vk: 0xbe, scan: 0x34 },
  slash: { vk: 0xbf, scan: 0x35 },
  semicolon: { vk: 0xba, scan: 0x27 },
  quote: { vk: 0xde, scan: 0x28 },
  bracketleft: { vk: 0xdb, scan: 0x1a },
  bracketright: { vk: 0xdd, scan: 0x1b },
  backslash: { vk: 0xdc, scan: 0x2b },
  grave: { vk: 0xc0, scan: 0x29 }
};

// Letters A-Z (scan codes are set 1).
const LETTER_SCANS = {
  a: 0x1e, b: 0x30, c: 0x2e, d: 0x20, e: 0x12, f: 0x21, g: 0x22, h: 0x23, i: 0x17,
  j: 0x24, k: 0x25, l: 0x26, m: 0x32, n: 0x31, o: 0x18, p: 0x19, q: 0x10, r: 0x13,
  s: 0x1f, t: 0x14, u: 0x16, v: 0x2f, w: 0x11, x: 0x2d, y: 0x15, z: 0x2c
};
for (const [ch, scan] of Object.entries(LETTER_SCANS)) {
  KEYS[ch] = { vk: 0x41 + (ch.charCodeAt(0) - 97), scan };
}
// Digits 0-9.
const DIGIT_SCANS = { '1': 0x02, '2': 0x03, '3': 0x04, '4': 0x05, '5': 0x06, '6': 0x07, '7': 0x08, '8': 0x09, '9': 0x0a, '0': 0x0b };
for (const [ch, scan] of Object.entries(DIGIT_SCANS)) {
  KEYS[ch] = { vk: 0x30 + Number(ch), scan };
}
// Function keys F1-F12.
const FKEY_SCANS = [0x3b, 0x3c, 0x3d, 0x3e, 0x3f, 0x40, 0x41, 0x42, 0x43, 0x44, 0x57, 0x58];
FKEY_SCANS.forEach((scan, i) => {
  KEYS['f' + (i + 1)] = { vk: 0x70 + i, scan };
});

const MOUSE = {
  leftDown: 0x0002,
  leftUp: 0x0004,
  rightDown: 0x0008,
  rightUp: 0x0010,
  wheel: 0x0800
};

const KEYEVENTF_EXTENDEDKEY = 0x0001;
const KEYEVENTF_KEYUP = 0x0002;
const KEYEVENTF_UNICODE = 0x0004;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------------------------------------------------ */
/* Minimal WebSocket framing (RFC 6455)                                */
/* ------------------------------------------------------------------ */

function encodeFrame(opcode, payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || '');
  const len = body.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeUInt32BE(Math.floor(len / 0x100000000), 2);
    header.writeUInt32BE(len >>> 0, 6);
  }
  header[0] = 0x80 | opcode;
  return Buffer.concat([header, body]);
}

function encodeText(obj) {
  return encodeFrame(0x1, Buffer.from(JSON.stringify(obj), 'utf8'));
}

/* ------------------------------------------------------------------ */
/* Capture window IPC routing (module level, bound once)               */
/* ------------------------------------------------------------------ */

const captureSinks = new Set();
let captureIpcBound = false;

function toBuffer(payload) {
  if (!payload) return null;
  if (Buffer.isBuffer(payload)) return payload;
  if (payload instanceof ArrayBuffer) return Buffer.from(payload);
  if (ArrayBuffer.isView(payload)) return Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
  return null;
}

function bindCaptureIpc() {
  if (captureIpcBound) return;
  captureIpcBound = true;
  ipcMain.on('reverse:frame', (event, payload, width, height) => {
    const jpeg = toBuffer(payload);
    if (!jpeg || !jpeg.length) return;
    for (const sink of captureSinks) {
      try { sink.onWindowFrame(event.sender, jpeg, width, height); } catch (err) { /* ignore */ }
    }
  });
  ipcMain.on('reverse:capture-ready', (event) => {
    for (const sink of captureSinks) {
      try { sink.onWindowReady(event.sender); } catch (err) { /* ignore */ }
    }
  });
  ipcMain.on('reverse:capture-error', (event, message) => {
    for (const sink of captureSinks) {
      try { sink.onWindowError(event.sender, message); } catch (err) { /* ignore */ }
    }
  });
}

/* ------------------------------------------------------------------ */
/* ReverseCast                                                         */
/* ------------------------------------------------------------------ */

class ReverseCast {
  constructor({ logger, clientHtmlPath, onStatus, captureHtmlPath, capturePreloadPath } = {}) {
    this.logger = logger || null;
    this.clientHtmlPath = clientHtmlPath || '';
    const appHtml = path.join(app.getAppPath(), 'renderer', 'capture.html');
    const localHtml = path.join(__dirname, '..', '..', 'renderer', 'capture.html');
    this.captureHtmlPath = captureHtmlPath || (fs.existsSync(appHtml) ? appHtml : localHtml);
    this.capturePreloadPath = capturePreloadPath || path.join(__dirname, '..', 'capture-preload.js');
    this.onStatus = typeof onStatus === 'function' ? onStatus : null;

    this.running = false;
    this.starting = false;
    this.server = null;
    this.port = 0;
    this.preferredPort = DEFAULT_PORT;

    this.preset = 'sharp';
    this.maxWidth = QUALITY_PRESETS.sharp.maxWidth;
    this.quality = QUALITY_PRESETS.sharp.quality;
    this.fps = QUALITY_PRESETS.sharp.fps;
    this.displayId = null;

    this.clients = new Set();
    this.captureTimer = null;
    this.lastJpeg = null;
    this.inputApi = null;
    this.queue = Promise.resolve();
    this.heldKeys = new Set();
    this.lastError = '';
    this.frameTimes = [];
    this.byteTimes = [];
    this.lastClientLogAt = 0;
    this.lastFrameSize = { width: 0, height: 0 };
    this.hotspot = null;
    this.networkAt = 0;
    this.networkRefreshing = false;

    this.captureWin = null;
    this.captureDisplayId = null;
    this.captureGotFrame = false;
    this.captureUsingFallback = false;
    this.fallbackWatch = null;
    this.captureWindowReady = false;

    captureSinks.add(this);
    bindCaptureIpc();
  }

  /* ----------------------------- lifecycle ---------------------------- */

  async start(opts = {}) {
    if (this.running) {
      this.applyOptions(opts);
      this.lastJpeg = null;
      this.sendCaptureConfig();
      this.emitStatus();
      return this.status();
    }
    if (this.starting) return this.status();
    this.starting = true;
    this.lastError = '';
    try {
      this.applyOptions(opts);
      const server = http.createServer((req, res) => this.handleRequest(req, res));
      server.on('upgrade', (req, socket) => this.handleUpgrade(req, socket));
      server.on('error', (err) => {
        this.lastError = err && err.message ? err.message : String(err);
      });
      const port = await this.listen(server, this.preferredPort);
      this.server = server;
      this.port = port;
      this.lastError = '';
      this.running = true;
      this.lastJpeg = null;
      this.frameTimes = [];
      this.byteTimes = [];
      this.networkAt = 0;
      this.refreshNetwork();
      this.startCapture();
      if (this.logger) {
        const url = this.urls()[0];
        this.logger.success('反向投屏已启动', url ? `手机浏览器打开 ${url.url}` : `端口 ${port}`);
      }
      this.emitStatus();
      return this.status();
    } catch (err) {
      this.running = false;
      this.server = null;
      this.lastError = err && err.message ? err.message : String(err);
      if (this.logger) this.logger.error('反向投屏启动失败', this.lastError);
      throw err;
    } finally {
      this.starting = false;
    }
  }

  async stop() {
    const wasRunning = this.running || !!this.server;
    this.running = false;
    this.stopCapture();
    for (const client of this.clients) {
      try { client.socket.destroy(); } catch (err) { /* ignore */ }
    }
    this.clients.clear();
    this.releaseHeldKeys();
    const server = this.server;
    this.server = null;
    if (server) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 400);
        try {
          server.close(() => { clearTimeout(timer); resolve(); });
        } catch (err) {
          clearTimeout(timer);
          resolve();
        }
      });
    }
    this.port = 0;
    this.lastJpeg = null;
    this.frameTimes = [];
    this.byteTimes = [];
    if (wasRunning && this.logger) this.logger.info('反向投屏已停止');
    this.emitStatus();
    return this.status();
  }

  applyOptions(opts = {}) {
    const presetId = QUALITY_PRESETS[opts.preset] ? opts.preset : this.preset;
    const preset = QUALITY_PRESETS[presetId] || QUALITY_PRESETS.sharp;
    this.preset = presetId;
    this.maxWidth = preset.maxWidth;
    this.quality = preset.quality;
    this.fps = preset.fps;
    if (opts.displayId !== undefined) {
      this.displayId = opts.displayId === '' || opts.displayId == null ? null : String(opts.displayId);
    }
    const port = Number(opts.port);
    if (Number.isInteger(port) && port >= 1024 && port <= 65535) this.preferredPort = port;
  }

  listen(server, basePort) {
    return new Promise((resolve, reject) => {
      let port = basePort;
      let attempts = 0;
      const tryListen = () => {
        const onError = (err) => {
          server.removeListener('listening', onListening);
          if (err && err.code === 'EADDRINUSE' && attempts < MAX_PORT_ATTEMPTS) {
            attempts += 1;
            port += 1;
            tryListen();
          } else {
            reject(err);
          }
        };
        const onListening = () => {
          server.removeListener('error', onError);
          resolve(port);
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, '0.0.0.0');
      };
      tryListen();
    });
  }

  /* ------------------------------ status ------------------------------ */

  /**
   * Detect whether this PC is attached to a phone hotspot (PC connects to the
   * phone's hotspot, so the phone can reach the PC's LAN IP directly). Reuses
   * the gateway / SSID heuristics from network.js. Cached for a few seconds.
   */
  async refreshNetwork() {
    if (this.networkRefreshing) return;
    this.networkRefreshing = true;
    try {
      const net = await getPcNetwork();
      const pcIps = (net.ips || []).map((x) => x.address);
      const gateways = net.gateways || [];
      const result = resolveHotspot({
        pcIps,
        gateways,
        wifiSsid: net.wifiSsid || ''
      });
      const gw = gateways[0] || null;
      let subnet = '';
      if (result.detected && result.ip) subnet = subnet24(result.ip);
      else if (result.candidate) subnet = subnet24(result.candidate);
      if (!subnet && gw && gw.gateway) subnet = subnet24(gw.gateway);
      const next = {
        detected: !!result.detected,
        confident: !!result.confident,
        ip: result.ip || '',
        candidate: result.candidate || '',
        gateway: gw ? gw.gateway : '',
        iface: result.iface || (gw ? gw.iface : ''),
        ssid: result.ssid || net.wifiSsid || '',
        source: result.source || 'none',
        subnet,
        reason: result.reason || ''
      };
      const changed = JSON.stringify(next) !== JSON.stringify(this.hotspot);
      this.hotspot = next;
      this.networkAt = Date.now();
      if (changed) this.emitStatus();
    } catch (err) {
      this.networkAt = Date.now();
    } finally {
      this.networkRefreshing = false;
    }
  }

  maybeRefreshNetwork() {
    if (this.networkRefreshing) return;
    if (Date.now() - this.networkAt < 5000) return;
    this.networkAt = Date.now();
    this.refreshNetwork();
  }

  hotspotInfo() {
    return this.hotspot || {
      detected: false,
      confident: false,
      ip: '',
      candidate: '',
      gateway: '',
      iface: '',
      ssid: '',
      source: 'none',
      subnet: '',
      reason: ''
    };
  }

  urls() {
    if (!this.running || !this.port) return [];
    const list = [];
    const ifaces = os.networkInterfaces();
    const virtualRe = /vEthernet|VMware|VirtualBox|Hyper-V|WSL|Loopback|Bluetooth|TAP-Windows|OpenVPN|ZeroTier|Tailscale/i;
    const hotspot = this.hotspotInfo();
    const hotspotSubnet = hotspot.detected ? hotspot.subnet : '';
    for (const name of Object.keys(ifaces)) {
      for (const info of ifaces[name] || []) {
        if (!info || info.family !== 'IPv4' || info.internal) continue;
        if (info.address.startsWith('169.254.')) continue;
        const isHotspot = !!hotspotSubnet && subnet24(info.address) === hotspotSubnet;
        list.push({
          ip: info.address,
          name,
          virtual: virtualRe.test(name),
          hotspot: isHotspot,
          url: `http://${info.address}:${this.port}/`
        });
      }
    }
    const score = (item) => {
      const ip = item.ip;
      const lan = ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3;
      return (item.hotspot ? -10 : 0) + (item.virtual ? 10 : 0) + lan;
    };
    list.sort((a, b) => score(a) - score(b) || a.ip.localeCompare(b.ip));
    return list;
  }

  displayList() {
    try {
      const primary = screen.getPrimaryDisplay();
      return screen.getAllDisplays().map((d, index) => {
        const scale = d.scaleFactor || 1;
        return {
          id: String(d.id),
          label: `${d.label || `屏幕 ${index + 1}`}${d.id === primary.id ? '（主屏）' : ''}`,
          width: Math.round(d.size.width * scale),
          height: Math.round(d.size.height * scale),
          primary: d.id === primary.id
        };
      });
    } catch (err) {
      return [];
    }
  }

  pickDisplay() {
    const displays = screen.getAllDisplays();
    if (!displays.length) return null;
    if (this.displayId != null) {
      const found = displays.find((d) => String(d.id) === String(this.displayId));
      if (found) return found;
    }
    return screen.getPrimaryDisplay() || displays[0];
  }

  currentDisplayId() {
    const display = this.pickDisplay();
    return display ? String(display.id) : '';
  }

  liveStats() {
    const now = Date.now();
    const win = 3000;
    this.frameTimes = this.frameTimes.filter((t) => now - t <= win);
    this.byteTimes = this.byteTimes.filter((b) => now - b.at <= win);
    const bytes = this.byteTimes.reduce((sum, b) => sum + b.bytes, 0);
    return {
      fps: Math.round((this.frameTimes.length / (win / 1000)) * 10) / 10,
      kbps: Math.round(bytes / (win / 1000) / 1024)
    };
  }

  status() {
    if (this.running) this.maybeRefreshNetwork();
    const display = this.pickDisplay();
    return {
      ok: true,
      running: this.running,
      port: this.port,
      urls: this.urls(),
      hotspot: this.hotspotInfo(),
      clients: this.clients.size,
      preset: this.preset,
      presets: Object.entries(QUALITY_PRESETS).map(([id, p]) => ({ id, label: p.label, hint: p.hint })),
      displayId: this.currentDisplayId(),
      displayLabel: display ? (this.displayList().find((d) => d.id === String(display.id)) || {}).label || '' : '',
      displays: this.displayList(),
      live: this.liveStats(),
      frame: { ...this.lastFrameSize },
      error: this.lastError || ''
    };
  }

  emitStatus() {
    if (!this.onStatus) return;
    try {
      this.onStatus(this.status());
    } catch (err) { /* ignore */ }
  }

  /* ------------------------------ HTTP -------------------------------- */

  handleRequest(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }
    let pathname = '/';
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch (err) {
      pathname = '/';
    }
    if (pathname === '/' || pathname === '/index.html') {
      try {
        const html = fs.readFileSync(this.clientHtmlPath, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          'X-Content-Type-Options': 'nosniff'
        });
        res.end(req.method === 'HEAD' ? undefined : html);
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('反向投屏页面加载失败');
      }
      return;
    }
    if (pathname === '/ping') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('ok');
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  }

  /* ---------------------------- WebSocket ----------------------------- */

  handleUpgrade(req, socket) {
    const key = req.headers && req.headers['sec-websocket-key'];
    const upgrade = String((req.headers && req.headers.upgrade) || '').toLowerCase();
    if (!key || upgrade !== 'websocket' || !/^\/ws(\?|$)/.test(req.url || '')) {
      socket.destroy();
      return;
    }
    if (this.clients.size >= MAX_CLIENTS) {
      try { socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n'); } catch (err) { /* ignore */ }
      socket.destroy();
      return;
    }
    const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '',
      ''
    ].join('\r\n'));
    socket.setNoDelay(true);

    const client = { socket, remote: (socket.remoteAddress || '').replace(/^::ffff:/, ''), at: Date.now() };
    this.clients.add(client);
    this.attachClient(client);

    // Give the newcomer the latest frame right away (the capture loop skips
    // unchanged frames, so it would otherwise wait for the screen to change).
    if (this.lastJpeg) {
      try { socket.write(encodeFrame(0x2, this.lastJpeg)); } catch (err) { /* ignore */ }
    }
    const now = Date.now();
    if (this.logger && now - this.lastClientLogAt > 3000) {
      this.lastClientLogAt = now;
      this.logger.success('手机已连接反向投屏', client.remote || '');
    }
    this.emitStatus();
  }

  attachClient(client) {
    const socket = client.socket;
    let buf = Buffer.alloc(0);
    let fragOpcode = 0;
    let frags = [];
    let closed = false;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      this.clients.delete(client);
      if (this.clients.size === 0) {
        this.releaseHeldKeys();
        if (this.logger) this.logger.info('手机已断开反向投屏');
      }
      this.emitStatus();
    };

    socket.on('data', (chunk) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length >= 2) {
        const b0 = buf[0];
        const b1 = buf[1];
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buf.length < 4) break;
          len = buf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (buf.length < 10) break;
          const high = buf.readUInt32BE(2);
          const low = buf.readUInt32BE(6);
          len = high * 0x100000000 + low;
          offset = 10;
        }
        if (len > 1024 * 1024) {
          socket.destroy();
          return;
        }
        let mask = null;
        if (masked) {
          if (buf.length < offset + 4) break;
          mask = buf.subarray(offset, offset + 4);
          offset += 4;
        }
        if (buf.length < offset + len) break;
        const payload = Buffer.from(buf.subarray(offset, offset + len));
        if (mask) {
          for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i & 3];
        }
        buf = buf.subarray(offset + len);

        if (opcode === 0x8) { // close
          try { socket.write(encodeFrame(0x8, Buffer.alloc(0))); } catch (err) { /* ignore */ }
          socket.end();
          return;
        }
        if (opcode === 0x9) { // ping
          try { socket.write(encodeFrame(0xa, payload)); } catch (err) { /* ignore */ }
          continue;
        }
        if (opcode === 0xa) continue; // pong
        if (opcode === 0x1 || opcode === 0x2) {
          if (fin) {
            if (opcode === 0x1) this.handleClientText(payload.toString('utf8'));
          } else {
            fragOpcode = opcode;
            frags = [payload];
          }
        } else if (opcode === 0x0) {
          frags.push(payload);
          if (fin) {
            if (fragOpcode === 0x1) this.handleClientText(Buffer.concat(frags).toString('utf8'));
            frags = [];
            fragOpcode = 0;
          }
        }
      }
    });
    socket.on('close', cleanup);
    socket.on('error', cleanup);
  }

  handleClientText(text) {
    if (!this.running) return;
    let msg = null;
    try {
      msg = JSON.parse(text);
    } catch (err) {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    const x = Number(msg.x);
    const y = Number(msg.y);
    const hasPoint = Number.isFinite(x) && Number.isFinite(y);
    switch (msg.t) {
      case 'click':
        this.enqueue(() => this.click(hasPoint ? x : null, hasPoint ? y : null, msg.b === 'right' ? 'right' : 'left'));
        break;
      case 'move':
        if (hasPoint) this.enqueue(() => this.moveTo(x, y));
        break;
      case 'rmove': {
        const dx = Number(msg.dx);
        const dy = Number(msg.dy);
        if (Number.isFinite(dx) && Number.isFinite(dy)) this.enqueue(() => this.moveBy(dx, dy));
        break;
      }
      case 'wheel': {
        const delta = Number(msg.delta);
        if (Number.isFinite(delta) && delta !== 0) this.enqueue(() => this.wheel(delta));
        break;
      }
      case 'key':
        if (KEYS[msg.name]) this.enqueue(() => this.tapKey(msg.name));
        break;
      case 'keydown':
        if (KEYS[msg.name]) this.enqueue(() => this.keyEvent(msg.name, true));
        break;
      case 'keyup':
        if (KEYS[msg.name]) this.enqueue(() => this.keyEvent(msg.name, false));
        break;
      case 'text':
        if (typeof msg.text === 'string' && msg.text) {
          this.enqueue(() => this.typeText(msg.text.slice(0, MAX_TEXT_LENGTH)));
        }
        break;
      default:
        break;
    }
  }

  /* ---------------------------- capture ------------------------------- */

  /**
   * Preferred path: a hidden BrowserWindow captures the screen through
   * getDisplayMedia (Chromium's capture pipeline) and pushes JPEG frames over
   * IPC. It runs at the preset fps (15-25) instead of the ~7 fps ceiling of
   * desktopCapturer.getSources() thumbnails. If it does not deliver a frame
   * within a few seconds we silently fall back to the old thumbnail loop.
   */
  startCapture() {
    this.captureGotFrame = false;
    this.captureUsingFallback = false;
    this.captureWindowReady = false;
    this.startCaptureWindow();
    this.armFallbackWatchdog();
  }

  startCaptureWindow() {
    try {
      const win = this.ensureCaptureWindow();
      if (!win) {
        this.startCaptureFallback();
        return;
      }
      const display = this.pickDisplay();
      this.captureDisplayId = display ? String(display.id) : null;
      if (this.captureWindowReady) this.sendCaptureConfig();
    } catch (err) {
      this.lastError = err && err.message ? err.message : String(err);
      this.startCaptureFallback();
    }
  }

  ensureCaptureWindow() {
    if (this.captureWin && !this.captureWin.isDestroyed()) return this.captureWin;
    const { session } = require('electron');
    try {
      session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
        try {
          const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } });
          let source = null;
          if (this.captureDisplayId != null) {
            source = sources.find((s) => String(s.display_id) === String(this.captureDisplayId)) || null;
          }
          if (!source) {
            try {
              const primary = screen.getPrimaryDisplay();
              source = sources.find((s) => String(s.display_id) === String(primary.id)) || null;
            } catch (err) { /* ignore */ }
          }
          if (!source) source = sources[0] || null;
          if (source) callback({ video: source });
          else callback({});
        } catch (err) {
          callback({});
        }
      }, { useSystemPicker: false });
    } catch (err) { /* handler unsupported: capture page will report an error and we fall back */ }
    const win = new BrowserWindow({
      show: false,
      width: 320,
      height: 180,
      skipTaskbar: true,
      focusable: false,
      title: 'InMirror Capture',
      webPreferences: {
        preload: this.capturePreloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        backgroundThrottling: false
      }
    });
    win.on('closed', () => {
      if (this.captureWin === win) {
        this.captureWin = null;
        this.captureWindowReady = false;
      }
    });
    win.webContents.on('render-process-gone', () => {
      if (this.captureWin === win) this.handleCaptureWindowFailure('capture renderer gone');
    });
    win.webContents.on('did-fail-load', () => {
      if (this.captureWin === win) this.handleCaptureWindowFailure('capture page failed to load');
    });
    this.captureWin = win;
    this.captureWindowReady = false;
    const html = this.captureHtmlPath;
    if (html && fs.existsSync(html)) {
      win.loadFile(html).catch(() => this.handleCaptureWindowFailure('capture page load error'));
    } else {
      this.handleCaptureWindowFailure('capture page missing');
    }
    return win;
  }

  handleCaptureWindowFailure(reason) {
    if (!this.running || this.captureUsingFallback || this.captureGotFrame) return;
    if (this.logger) this.logger.warn('反向投屏', `高速抓屏不可用（${reason}），已切换兼容模式`);
    this.destroyCaptureWindow();
    this.startCaptureFallback();
  }

  destroyCaptureWindow() {
    const win = this.captureWin;
    this.captureWin = null;
    this.captureWindowReady = false;
    if (win && !win.isDestroyed()) {
      try { win.destroy(); } catch (err) { /* ignore */ }
    }
  }

  armFallbackWatchdog() {
    if (this.fallbackWatch) clearTimeout(this.fallbackWatch);
    this.fallbackWatch = setTimeout(() => {
      this.fallbackWatch = null;
      if (!this.running || this.captureGotFrame || this.captureUsingFallback) return;
      if (this.logger) this.logger.warn('反向投屏', '高速抓屏 3.5 秒内没有画面，已切换兼容模式');
      this.destroyCaptureWindow();
      this.startCaptureFallback();
    }, 3500);
  }

  sendCaptureConfig() {
    const win = this.captureWin;
    if (!win || win.isDestroyed() || !this.captureWindowReady) return;
    const display = this.pickDisplay();
    this.captureDisplayId = display ? String(display.id) : null;
    try {
      win.webContents.send('reverse:capture-config', {
        displayId: this.captureDisplayId,
        maxWidth: this.maxWidth,
        quality: this.quality,
        fps: this.fps
      });
    } catch (err) { /* ignore */ }
  }

  onWindowReady(sender) {
    if (!this.captureWin || sender !== this.captureWin.webContents) return;
    this.captureWindowReady = true;
    this.sendCaptureConfig();
  }

  onWindowError(sender, message) {
    if (!this.captureWin || sender !== this.captureWin.webContents) return;
    if (this.captureGotFrame) return;
    if (this.logger) this.logger.warn('反向投屏', `高速抓屏失败：${message || '未知错误'}`);
    this.handleCaptureWindowFailure('capture error');
  }

  onWindowFrame(sender, jpeg, width, height) {
    if (!this.captureWin || sender !== this.captureWin.webContents) return;
    if (!this.running) return;
    if (!this.captureGotFrame) {
      this.captureGotFrame = true;
      if (this.fallbackWatch) { clearTimeout(this.fallbackWatch); this.fallbackWatch = null; }
      if (this.logger) this.logger.info('反向投屏', '高速抓屏已就绪');
    }
    this.broadcast({ jpeg, width: Number(width) || 0, height: Number(height) || 0 });
  }

  startCaptureFallback() {
    if (this.captureUsingFallback) return;
    this.captureUsingFallback = true;
    this.destroyCaptureWindow();
    if (this.fallbackWatch) { clearTimeout(this.fallbackWatch); this.fallbackWatch = null; }
    if (this.captureTimer) return;
    const loop = async () => {
      this.captureTimer = null;
      if (!this.running) return;
      if (this.clients.size === 0) {
        this.captureTimer = setTimeout(loop, 250);
        return;
      }
      const started = Date.now();
      try {
        const frame = await this.grabFrame();
        if (frame && this.running) this.broadcast(frame);
      } catch (err) {
        this.lastError = err && err.message ? err.message : String(err);
      }
      const interval = Math.max(0, Math.round(1000 / this.fps) - (Date.now() - started));
      this.captureTimer = setTimeout(loop, interval);
    };
    loop();
  }

  stopCapture() {
    if (this.fallbackWatch) {
      clearTimeout(this.fallbackWatch);
      this.fallbackWatch = null;
    }
    if (this.captureTimer) {
      clearTimeout(this.captureTimer);
      this.captureTimer = null;
    }
    this.destroyCaptureWindow();
    this.captureUsingFallback = false;
    this.captureGotFrame = false;
    this.captureWindowReady = false;
  }

  captureSize(display) {
    const width = display.size.width || 16;
    const height = display.size.height || 9;
    const ratio = Math.min(1, this.maxWidth / width);
    return {
      width: Math.max(2, Math.round(width * ratio)),
      height: Math.max(2, Math.round(height * ratio))
    };
  }

  async grabFrame() {
    const display = this.pickDisplay();
    if (!display) return null;
    const size = this.captureSize(display);
    const displays = screen.getAllDisplays();
    const displayIndex = Math.max(0, displays.findIndex((d) => d.id === display.id));
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: size,
      fetchWindowIcons: false
    });
    if (!sources.length) return null;
    let source = sources.find((s) => String(s.display_id) === String(display.id));
    if (!source) source = sources[displayIndex] || sources[0];
    if (!source || !source.thumbnail || source.thumbnail.isEmpty()) return null;
    const imageSize = source.thumbnail.getSize();
    const jpeg = source.thumbnail.toJPEG(this.quality);
    if (!jpeg || !jpeg.length) return null;
    return { jpeg, width: imageSize.width, height: imageSize.height };
  }

  broadcast(frame) {
    const jpeg = frame.jpeg;
    if (this.lastJpeg && this.lastJpeg.length === jpeg.length && this.lastJpeg.equals(jpeg)) {
      return; // identical picture: nothing to send
    }
    this.lastJpeg = jpeg;
    this.lastFrameSize = { width: frame.width, height: frame.height };
    const payload = encodeFrame(0x2, jpeg);
    const now = Date.now();
    let sent = 0;
    for (const client of this.clients) {
      const socket = client.socket;
      if (!socket.writable) continue;
      if (socket.writableLength > MAX_FRAME_SKIP_BYTES) continue;
      try {
        socket.write(payload);
        sent += 1;
      } catch (err) { /* ignore */ }
    }
    if (sent > 0) {
      this.frameTimes.push(now);
      this.byteTimes.push({ at: now, bytes: jpeg.length * sent });
    }
  }

  /* ----------------------------- input -------------------------------- */

  loadInput() {
    if (this.inputApi) return this.inputApi;
    if (process.platform !== 'win32') {
      this.lastError = '反向投屏的输入注入目前仅支持 Windows';
      return null;
    }
    try {
      const koffi = require('koffi');
      const user32 = koffi.load('user32.dll');
      this.inputApi = {
        SetCursorPos: user32.func('int __stdcall SetCursorPos(int X, int Y)'),
        GetCursorPos: user32.func('int __stdcall GetCursorPos(void *lpPoint)'),
        mouse_event: user32.func(
          'void __stdcall mouse_event(uint32_t dwFlags, uint32_t dx, uint32_t dy, uint32_t dwData, uintptr_t dwExtraInfo)'
        ),
        keybd_event: user32.func(
          'void __stdcall keybd_event(uint8_t bVk, uint8_t bScan, uint32_t dwFlags, uintptr_t dwExtraInfo)'
        ),
        SendInput: user32.func('uint32_t __stdcall SendInput(uint32_t cInputs, void *pInputs, int cbSize)')
      };
    } catch (err) {
      this.inputApi = null;
      this.lastError = '输入注入不可用：' + (err && err.message ? err.message : String(err));
    }
    return this.inputApi;
  }

  enqueue(task) {
    this.queue = this.queue
      .then(task)
      .catch((err) => {
        this.lastError = err && err.message ? err.message : String(err);
      });
    return this.queue;
  }

  /** Normalised phone point (0..1) -> physical screen pixel of the chosen display. */
  toScreenPoint(nx, ny) {
    const display = this.pickDisplay();
    if (!display) return null;
    const bounds = display.bounds;
    const cx = Math.min(1, Math.max(0, Number(nx)));
    const cy = Math.min(1, Math.max(0, Number(ny)));
    const dip = {
      x: Math.round(bounds.x + cx * bounds.width),
      y: Math.round(bounds.y + cy * bounds.height)
    };
    try {
      const pt = screen.dipToScreenPoint(dip);
      return { x: Math.round(pt.x), y: Math.round(pt.y) };
    } catch (err) {
      return dip;
    }
  }

  async click(nx, ny, button = 'left') {
    const api = this.loadInput();
    if (!api) return;
    if (nx != null && ny != null) {
      const pt = this.toScreenPoint(nx, ny);
      if (!pt) return;
      api.SetCursorPos(pt.x, pt.y);
      await sleep(16);
    }
    const down = button === 'right' ? MOUSE.rightDown : MOUSE.leftDown;
    const up = button === 'right' ? MOUSE.rightUp : MOUSE.leftUp;
    api.mouse_event(down, 0, 0, 0, 0);
    await sleep(30);
    api.mouse_event(up, 0, 0, 0, 0);
  }

  moveTo(nx, ny) {
    const api = this.loadInput();
    if (!api) return;
    const pt = this.toScreenPoint(nx, ny);
    if (pt) api.SetCursorPos(pt.x, pt.y);
  }

  /**
   * Relative pointer move. dx / dy are normalised fractions of the captured
   * picture (the phone sends CSS-pixel deltas divided by the picture size), so
   * the cursor travels the same fraction of the screen as the finger does.
   */
  moveBy(ndx, ndy) {
    const api = this.loadInput();
    const display = this.pickDisplay();
    if (!api || !display) return;
    const bounds = display.bounds;
    const scale = display.scaleFactor || 1;
    const buf = Buffer.alloc(8);
    if (!api.GetCursorPos(buf)) return;
    const x = buf.readInt32LE(0) + Math.round(Number(ndx) * bounds.width * scale);
    const y = buf.readInt32LE(4) + Math.round(Number(ndy) * bounds.height * scale);
    api.SetCursorPos(x, y);
  }

  wheel(delta) {
    const api = this.loadInput();
    if (!api) return;
    let d = Math.round(Number(delta) || 0);
    if (d === 0) return;
    d = Math.max(-1200, Math.min(1200, d));
    // Several notches in one go confuse some games: send them one by one.
    const notches = Math.max(1, Math.min(10, Math.round(Math.abs(d) / 120)));
    const step = d > 0 ? 120 : -120;
    for (let i = 0; i < notches; i += 1) {
      api.mouse_event(MOUSE.wheel, 0, 0, step >>> 0, 0);
    }
  }

  keyEvent(name, down) {
    const api = this.loadInput();
    const key = KEYS[name];
    if (!api || !key) return;
    const ext = key.ext ? KEYEVENTF_EXTENDEDKEY : 0;
    const flags = down ? ext : (KEYEVENTF_KEYUP | ext);
    api.keybd_event(key.vk, key.scan, flags, 0);
    if (down) this.heldKeys.add(name);
    else this.heldKeys.delete(name);
  }

  async tapKey(name) {
    this.keyEvent(name, true);
    await sleep(32);
    this.keyEvent(name, false);
  }

  releaseHeldKeys() {
    for (const name of [...this.heldKeys]) {
      try { this.keyEvent(name, false); } catch (err) { /* ignore */ }
    }
    this.heldKeys.clear();
  }

  typeText(text) {
    const api = this.loadInput();
    if (!api) return;
    const units = Buffer.from(String(text), 'utf16le');
    const send = (scan, flags) => {
      const buf = Buffer.alloc(40); // sizeof(INPUT) on x64
      buf.writeUInt32LE(1, 0); // INPUT_KEYBOARD
      buf.writeUInt16LE(0, 8); // wVk
      buf.writeUInt16LE(scan, 10); // wScan
      buf.writeUInt32LE(flags, 12); // dwFlags
      api.SendInput(1, buf, 40);
    };
    for (let i = 0; i + 1 < units.length; i += 2) {
      const codeUnit = units.readUInt16LE(i);
      send(codeUnit, KEYEVENTF_UNICODE);
      send(codeUnit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP);
    }
  }
}

module.exports = { ReverseCast, QUALITY_PRESETS, encodeFrame };
