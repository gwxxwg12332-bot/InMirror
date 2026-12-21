import { createMockApi } from './mock.js';

const IS_DEMO = new URLSearchParams(location.search).has('demo');
const api = IS_DEMO ? createMockApi(window.inmirror) : window.inmirror;

const APP_VERSION = '1.0.0';

const DEFAULT_MIRROR = Object.freeze({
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
  autoMirror: true,
  wheelUp: 'scroll-up',
  wheelDown: 'scroll-down',
  side1: 'toggle-capture',
  side2: 'screen-toggle'
});

const PAGES = [
  { id: 'mirror', label: '投屏', icon: 'mirror', section: '工作台', crumb: '投屏' },
  { id: 'reverse', label: '反向投屏', icon: 'cast', section: '工作台', crumb: '反向投屏' },
  { id: 'wireless', label: '无线连接', icon: 'wifi', section: '工作台', crumb: '无线连接' },
  { id: 'tools', label: '文件与工具', icon: 'folder', section: '工作台', crumb: '文件与工具' },
  { id: 'logs', label: '活动日志', icon: 'activity', section: '系统', crumb: '活动日志' },
  { id: 'settings', label: '设置', icon: 'settings', section: '系统', crumb: '设置' }
];

const PRESETS = {
  smooth: { label: '流畅', hint: '720p · 4M · 30fps', patch: { maxSize: 720, bitrate: 4, maxFps: 30, codec: 'h264' } },
  balanced: { label: '均衡', hint: '1080p · 8M · 60fps', patch: { maxSize: 1080, bitrate: 8, maxFps: 60, codec: 'h264' } },
  ultra: { label: '超清', hint: '原生 · 16M · 60fps', patch: { maxSize: 0, bitrate: 16, maxFps: 60, codec: 'h264' } }
};

const LEVEL_LABELS = { info: '信息', success: '成功', warn: '警告', error: '错误', debug: '调试' };
const LOG_FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'info', label: '信息' },
  { id: 'success', label: '成功' },
  { id: 'warn', label: '警告' },
  { id: 'error', label: '错误' }
];

const STATE_LABELS = {
  device: '在线',
  unauthorized: '等待授权',
  offline: '离线',
  recovery: '恢复模式',
  sideload: '线刷模式',
  bootloader: 'Fastboot',
  'no permissions': '无权限'
};

const state = {
  ready: false,
  page: 'mirror',
  info: null,
  engine: null,
  engineInstalling: false,
  engineProgress: null,
  settings: null,
  effective: null,
  theme: 'light',
  devices: [],
  sessions: [],
  logs: [],
  unreadLogs: 0,
  transfers: [],
  selectedDeviceSerial: null,
  logFilter: 'all',
  busy: {},
  wireless: { pairResult: null, connectResult: null, enableResult: null, hotspot: null },
  forms: { pairEndpoint: '', pairCode: '', connectEndpoint: '', wirelessUsbSerial: '' },
  tools: { screenshot: null, pullRemotePath: '', pullLocalDir: '' },
  reverse: null,
  reverseBusy: false,
  advancedOpen: false,
  toolsDeviceSig: ''
};

/* ------------------------------------------------------------------ */
/* Utilities                                                           */
/* ------------------------------------------------------------------ */

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ESC_MAP[ch]);
}
function icon(name, cls = 'icon') {
  return `<svg class="${cls}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}
function pad2(n) { return String(n).padStart(2, '0'); }
function fmtDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`;
}
function fmtClock(ts) {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
function fmtDateTime(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
function isBusy(key) { return !!state.busy[key]; }
function onlineDevices() { return state.devices.filter((d) => d.online); }
function deviceBySerial(serial) { return state.devices.find((d) => d.serial === serial) || null; }
function sessionBySerial(serial) { return state.sessions.find((s) => s.serial === serial) || null; }
function currentMirrorSettings() {
  return { ...DEFAULT_MIRROR, ...((state.settings && state.settings.mirror) || {}) };
}
function stateLabel(st) { return STATE_LABELS[st] || st || '未知'; }
function extractHost(serial) {
  const m = String(serial || '').match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
  return m ? m[1] : '';
}

/* ------------------------------------------------------------------ */
/* Shell rendering                                                     */
/* ------------------------------------------------------------------ */

function applyTheme(theme) {
  const next = theme === 'dark' ? 'dark' : 'light';
  state.theme = next;
  document.documentElement.dataset.theme = next;
  const btn = document.getElementById('theme-toggle');
  if (btn) {
    btn.innerHTML = icon(next === 'dark' ? 'sun' : 'moon');
    btn.title = next === 'dark' ? '切换到浅色模式' : '切换到深色模式';
    btn.setAttribute('aria-label', btn.title);
  }
}

function ensureSelections() {
  const online = onlineDevices();
  if (!online.some((d) => d.serial === state.selectedDeviceSerial)) {
    state.selectedDeviceSerial = online.length ? online[0].serial : null;
  }
  const usbDevices = state.devices.filter((d) => d.online && d.connection === 'usb');
  if (!usbDevices.some((d) => d.serial === state.forms.wirelessUsbSerial)) {
    state.forms.wirelessUsbSerial = usbDevices.length ? usbDevices[0].serial : '';
  }
}

function renderNav() {
  const nav = document.getElementById('nav');
  let html = '';
  for (const section of ['工作台', '系统']) {
    html += `<div class="nav-label">${section}</div>`;
    for (const page of PAGES.filter((p) => p.section === section)) {
      let badge = '';
      if (page.id === 'mirror' && state.devices.length > 0) {
        badge = `<span class="nav-badge">${state.devices.length}</span>`;
      }
      if (page.id === 'logs' && state.unreadLogs > 0) {
        badge = `<span class="nav-badge">${state.unreadLogs > 99 ? '99+' : state.unreadLogs}</span>`;
      }
      const active = state.page === page.id;
      html += `<button type="button" class="nav-item${active ? ' active' : ''}" data-action="navigate" data-page="${page.id}"${active ? ' aria-current="page"' : ''}>${icon(page.icon, 'icon nav-icon')}<span>${page.label}</span>${badge}</button>`;
    }
  }
  nav.innerHTML = html;
}

function renderSidebarEngine() {
  const card = document.getElementById('engine-card');
  if (!card) return;
  const e = state.engine;
  if (!e) {
    card.className = 'engine-card';
    card.innerHTML = `<div class="engine-card-top"><span class="status-dot"></span>正在检测引擎…</div><div class="engine-card-sub">请稍候</div>`;
    return;
  }
  if (state.engineInstalling) {
    const p = state.engineProgress || {};
    const pct = Math.max(0, Math.min(100, Number(p.percent) || 0));
    card.className = 'engine-card is-installing';
    card.innerHTML = `<div class="engine-card-top"><span class="status-dot warn"></span>正在安装投屏引擎</div><div class="engine-card-sub">${esc(p.message || '请稍候…')}</div><div class="progress-track" style="margin-top:8px"><div class="progress-bar" style="width:${pct}%"></div></div>`;
    return;
  }
  if (e.ready) {
    const adbShort = e.adbVersion ? ` · ADB ${String(e.adbVersion).split('-')[0]}` : '';
    card.className = 'engine-card';
    card.innerHTML = `<div class="engine-card-top"><span class="status-dot ok"></span>投屏引擎就绪</div><div class="engine-card-sub">scrcpy ${esc(e.scrcpyVersion || e.engineVersion)}${esc(adbShort)}</div>`;
  } else {
    card.className = 'engine-card is-missing';
    card.innerHTML = `<div class="engine-card-top"><span class="status-dot warn"></span>投屏引擎未就绪</div><div class="engine-card-sub">点击前往设置安装或选择引擎目录</div>`;
  }
}

function renderTopChip() {
  const el = document.getElementById('top-chip');
  if (!el) return;
  const e = state.engine;
  if (!e) {
    el.className = 'top-chip';
    el.innerHTML = `<span class="status-dot"></span>检测引擎中`;
    return;
  }
  if (e.ready) {
    el.className = 'top-chip';
    el.innerHTML = `<span class="status-dot ok"></span>引擎就绪 · scrcpy ${esc(e.scrcpyVersion || e.engineVersion)}`;
  } else {
    el.className = 'top-chip is-missing';
    el.innerHTML = `<span class="status-dot warn"></span>引擎未就绪`;
  }
}

function renderEngineBanner() {
  const el = document.getElementById('engine-banner');
  if (!el) return;
  const e = state.engine;
  if (!state.ready || !e || e.ready) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  el.hidden = false;
  if (state.engineInstalling) {
    const p = state.engineProgress || {};
    const pct = Math.max(0, Math.min(100, Number(p.percent) || 0));
    el.innerHTML = `<div class="engine-banner-inner"><div class="engine-banner-copy"><strong>正在安装投屏引擎…</strong><div class="banner-progress"><div class="progress-track"><div class="progress-bar" style="width:${pct}%"></div></div><small>${esc(p.message || '请稍候')}</small></div></div><span class="tag warn">${pct}%</span></div>`;
    return;
  }
  el.innerHTML = `<div class="engine-banner-inner">${icon('alert')}<div class="engine-banner-copy"><strong>尚未找到投屏引擎</strong><span>映屏需要 scrcpy 与 adb 才能连接手机。可以一键下载安装，或手动选择已有目录。</span></div><div class="engine-banner-actions"><button type="button" class="btn btn-primary btn-sm" data-action="install-engine">一键安装</button><button type="button" class="btn btn-secondary btn-sm" data-action="engine-choose-dir">选择引擎目录</button></div></div>`;
}

function renderShell() {
  if (!state.ready) return;
  renderNav();
  const page = PAGES.find((p) => p.id === state.page) || PAGES[0];
  const crumbs = document.getElementById('crumbs');
  if (crumbs) crumbs.innerHTML = `<span>${page.section}</span><span class="crumb-sep">/</span><strong>${page.crumb}</strong>`;
  renderTopChip();
  renderSidebarEngine();
  renderEngineBanner();
  const versionEl = document.getElementById('version-line');
  if (versionEl) versionEl.textContent = `v${(state.info && state.info.version) || APP_VERSION}${IS_DEMO ? ' · 演示模式' : ''}`;
  const btn = document.getElementById('theme-toggle');
  if (btn) {
    const dark = state.theme === 'dark';
    btn.innerHTML = icon(dark ? 'sun' : 'moon');
    btn.title = dark ? '切换到浅色模式' : '切换到深色模式';
    btn.setAttribute('aria-label', btn.title);
  }
}

/* ------------------------------------------------------------------ */
/* Mirror page                                                         */
/* ------------------------------------------------------------------ */

function pageHead(eyebrow, title, desc, actions = '') {
  return `<div class="page-head"><div class="page-head-copy"><div class="eyebrow">${eyebrow}</div><h1>${title}</h1><p>${desc}</p></div>${actions ? `<div class="head-actions">${actions}</div>` : ''}</div>`;
}

function featureCard(ic, no, title, desc) {
  return `<article class="feature-card card"><div class="feature-top"><span class="feature-ic">${icon(ic)}</span><span class="feature-no">${no}</span></div><h3>${title}</h3><p>${desc}</p></article>`;
}

function renderHeroStage() {
  return `<div class="stage" aria-hidden="true">
    <div class="stage-grid"></div>
    <div class="stage-orbit"></div>
    <div class="mock-monitor">
      <div class="monitor-top"><span class="m-dot"></span><span class="m-dot"></span><span class="m-dot"></span><span class="monitor-title">映屏 · Xiaomi 14</span></div>
      <div class="monitor-screen">
        <div class="screen-left">
          <div class="screen-kicker">MIRRORED</div>
          <div class="screen-big">09:41</div>
          <div class="screen-sub">12 月 18 日 · 星期五</div>
          <div class="screen-widgets"><span></span><span></span><span></span></div>
        </div>
        <div class="mock-phone">
          <div class="phone-notch"></div>
          <div class="phone-status"><span>9:41</span><span class="phone-sig"><i></i><i></i><i></i></span></div>
          <div class="phone-time">09:41</div>
          <div class="phone-date">12月18日 星期五</div>
          <div class="phone-widget">
            <div class="pw-row"><span>22°</span><em>晴</em></div>
            <small>杭州市 · 空气优</small>
          </div>
          <div class="phone-apps"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>
          <div class="phone-dock"><i></i><i></i><i></i><i></i></div>
        </div>
        <div class="mirror-badge"><span class="live-dot"></span>正在镜像</div>
      </div>
      <div class="monitor-chin"></div>
      <div class="monitor-stand"></div>
      <div class="monitor-base"></div>
    </div>
    <div class="float-chip chip-a"><span class="chip-ic">${icon('bolt', 'icon icon-sm')}</span><div><strong>35–70 ms</strong><small>低延迟</small></div></div>
    <div class="float-chip chip-b"><span class="chip-ic">${icon('check', 'icon icon-sm')}</span><div><strong>1080p · 60 fps</strong><small>高清流畅</small></div></div>
    <div class="float-chip chip-c"><span class="chip-ic">${icon('wifi', 'icon icon-sm')}</span><div><strong>USB / Wi-Fi</strong><small>双模式连接</small></div></div>
  </div>`;
}

function renderMirrorEmpty() {
  const refreshIcon = isBusy('refresh') ? icon('loader', 'icon spin') : icon('scan');
  return `<section class="hero card">
    <div class="hero-copy">
      <span class="kicker"><span class="status-dot"></span>3 步连接 · 无需在手机安装 App</span>
      <h2>把手机画面<br><em>放进电脑里。</em></h2>
      <p class="hero-lead">映屏基于开源引擎 scrcpy，通过 USB 或 Wi-Fi 把 Android 手机的低延迟画面带到桌面，鼠标键盘直接操控。</p>
      <ol class="steps">
        <li><span class="step-num">01</span><div><strong>打开「开发者选项」</strong><p>设置 › 关于手机 › 连续点击「版本号」7 次</p></div></li>
        <li><span class="step-num">02</span><div><strong>开启「USB 调试」</strong><p>设置 › 系统 › 开发者选项 › 打开 USB 调试</p></div></li>
        <li><span class="step-num">03</span><div><strong>用数据线连接电脑并允许调试</strong><p>手机弹出「允许 USB 调试吗？」时点击允许，建议勾选「始终允许」</p></div></li>
      </ol>
      <div class="hero-actions">
        <button type="button" class="btn btn-primary" data-action="refresh-devices" ${isBusy('refresh') ? 'disabled' : ''}>${refreshIcon}我已完成，重新检测</button>
        <button type="button" class="btn btn-secondary" data-action="navigate" data-page="wireless">${icon('wifi')}查看无线连接</button>
      </div>
    </div>
    <div class="hero-visual">${renderHeroStage()}</div>
  </section>
  <div class="feature-grid">
    ${featureCard('package', '01', '零安装', '手机端不安装任何 App，也不留后台服务；插上数据线即可开始投屏。')}
    ${featureCard('shield', '02', '本地传输', '画面只在你自己的手机与电脑之间流转，无需注册账号，也不经过云端。')}
    ${featureCard('code', '03', '开源内核', '内置 scrcpy 5.1 投屏引擎，支持键盘鼠标控制、音频转发、息屏与录制。')}
  </div>`;
}

function batteryPill(battery) {
  if (!battery) return '';
  const level = Math.max(0, Math.min(100, Number(battery.level) || 0));
  return `<span class="battery-pill ${battery.charging ? 'charging' : ''} ${level <= 20 ? 'low' : ''}" title="电量 ${level}%${battery.charging ? ' · 充电中' : ''}"><span class="battery-shape"><i style="width:${Math.max(8, level)}%"></i></span>${battery.charging ? icon('bolt', 'icon icon-sm') : ''}${level}%</span>`;
}

function renderDeviceCard(d) {
  const session = sessionBySerial(d.serial);
  const connLabel = d.connection === 'wireless' ? '无线' : 'USB';
  const connIcon = d.connection === 'wireless' ? 'wifi' : 'usb';
  const startBusy = isBusy('start:' + d.serial);
  const stopBusy = isBusy('stop:' + d.serial);
  const shotBusy = isBusy('shot:' + d.serial);
  const wirelessBusy = isBusy('wireless:' + d.serial);

  let cardState = '';
  if (!d.online) cardState = d.state === 'unauthorized' ? ' state-unauthorized' : ' state-offline';
  else if (session) cardState = ' is-mirroring';

  const subParts = [];
  if (d.manufacturer) subParts.push(esc(d.manufacturer));
  if (d.androidVersion) subParts.push(`Android ${esc(d.androidVersion)}`);
  if (d.model && d.model !== d.name) subParts.push(esc(d.model));
  if (!subParts.length) subParts.push(esc(d.serial));

  const badges = [`<span class="tag info">${icon(connIcon, 'icon icon-sm')}${connLabel} 连接</span>`];
  if (d.battery) badges.push(batteryPill(d.battery));
  if (session) badges.push(`<span class="tag lime"><span class="live-dot"></span>投屏中</span>`);
  else if (d.online) badges.push(`<span class="tag success"><span class="status-dot ok"></span>在线</span>`);
  else if (d.state === 'unauthorized') badges.push(`<span class="tag warn"><span class="status-dot warn"></span>等待授权</span>`);
  else badges.push(`<span class="tag danger"><span class="status-dot err"></span>${esc(stateLabel(d.state))}</span>`);

  let body = '';
  if (d.state === 'unauthorized') {
    body = `<div class="device-notice">${icon('alert')}<div><strong>等待手机授权</strong>：请解锁手机，在「允许 USB 调试吗？」弹窗中点击「允许」，建议勾选「始终允许」。授权后设备会自动上线。</div></div>
      <div class="device-actions"><button type="button" class="btn btn-secondary btn-sm" data-action="refresh-devices">${icon('refresh', 'icon icon-sm')}重新检测</button><span class="device-serial">${esc(d.serial)}</span></div>`;
  } else if (!d.online) {
    body = `<div class="device-notice error">${icon('alert')}<div><strong>设备当前${esc(stateLabel(d.state))}</strong>：请重新插拔数据线，或检查无线连接后重试。</div></div>
      <div class="device-actions"><button type="button" class="btn btn-secondary btn-sm" data-action="refresh-devices">${icon('refresh', 'icon icon-sm')}重新检测</button><span class="device-serial">${esc(d.serial)}</span></div>`;
  } else {
    const resText = d.width && d.height ? `${d.width} × ${d.height}` : '—';
    const wifiText = d.wifiIp || (d.connection === 'wireless' ? extractHost(d.serial) : '') || '未连接 Wi-Fi';
    body = `<div class="device-meta">
        <div><span>分辨率</span><strong class="num">${esc(resText)}</strong></div>
        <div><span>系统版本</span><strong>${d.androidVersion ? `Android ${esc(d.androidVersion)}` : '—'}</strong></div>
        <div><span>无线 IP</span><strong class="${/^\d/.test(wifiText) ? 'num' : ''}">${esc(wifiText)}</strong></div>
        <div><span>当前状态</span><strong class="ok">${session ? '投屏中' : '在线'}</strong></div>
      </div>`;
    if (session) {
      body += `<div class="session-strip">
          <span class="session-live"><span class="live-dot"></span>投屏中</span>
          <span class="session-time" data-since="${Number(session.startedAt) || Date.now()}">${fmtDuration(Date.now() - (Number(session.startedAt) || Date.now()))}</span>
          ${session.recordPath ? `<span class="session-rec">${icon('record')}录制中</span>` : ''}
          <span class="session-note">${session.options && session.options.control === false ? '仅观看模式：不向手机发送鼠标键盘操作' : `${session.options && session.options.newDisplay ? '独立副屏 · ' : ''}${session.options && session.options.turnScreenOff ? '手机已息屏 · ' : ''}${session.options && session.options.inputMode === 'uhid' ? '虚拟键鼠（UHID）· 左 Alt 或鼠标侧键 1 释放鼠标回电脑 · 左边缘右拖返回 / 底部上拖主页' : '原生窗口已打开，可直接用鼠标键盘操作'}`}</span>
          <button type="button" class="btn btn-secondary btn-sm" data-action="mirror-stop" data-serial="${esc(d.serial)}" ${stopBusy ? 'disabled' : ''}>${icon(stopBusy ? 'loader' : 'stop', stopBusy ? 'icon spin' : 'icon icon-sm')}${stopBusy ? '正在停止…' : '停止投屏'}</button>
        </div>`;
    } else {
      body += `<div class="device-actions">
          <button type="button" class="btn btn-primary" data-action="mirror-start" data-serial="${esc(d.serial)}" ${startBusy ? 'disabled' : ''}>${icon(startBusy ? 'loader' : 'play', startBusy ? 'icon spin' : 'icon')}${startBusy ? '正在启动…' : '开始投屏'}</button>
          <button type="button" class="btn btn-secondary btn-icon" data-action="screenshot" data-serial="${esc(d.serial)}" title="截取手机屏幕" aria-label="截取手机屏幕" ${shotBusy ? 'disabled' : ''}>${icon(shotBusy ? 'loader' : 'camera', shotBusy ? 'icon spin' : 'icon')}</button>
          ${d.connection === 'usb' ? `<button type="button" class="btn btn-secondary btn-sm" data-action="quick-wireless" data-serial="${esc(d.serial)}" ${wirelessBusy ? 'disabled' : ''}>${icon(wirelessBusy ? 'loader' : 'wifi', wirelessBusy ? 'icon spin' : 'icon icon-sm')}${wirelessBusy ? '正在开启…' : '转无线'}</button>` : ''}
          <span class="device-serial">${esc(d.serial)}</span>
        </div>`;
    }
  }

  return `<article class="device-card${cardState}">
    <div class="device-top">
      <span class="device-avatar">${icon('phone', 'icon icon-lg')}<span class="conn-badge">${icon(connIcon)}</span></span>
      <div class="device-titles"><h3 title="${esc(d.name)}">${esc(d.name)}</h3><div class="device-sub">${subParts.map((p, i) => `${i ? '<span class="sep">·</span>' : ''}${p}`).join('')}</div></div>
      <div class="device-badges">${badges.join('')}</div>
    </div>
    ${body}
  </article>`;
}

function renderDeviceCards() {
  return state.devices.map(renderDeviceCard).join('');
}

function renderShortcutCard() {
  const m = currentMirrorSettings();
  if (m.control !== false && m.inputMode === 'uhid') {
    return `<div class="shortcut-card card">
    <span class="sc-ic">${icon('mouse')}</span>
    <div><strong>虚拟键鼠：鼠标会变成手机上的指针</strong><p>移动鼠标控制指针，左键点击、按住拖动、滚轮滑动，键盘可直接输入文字。鼠标被捕获后不会移出投屏窗口：按一下 <b>左 Alt</b> 或鼠标<b>侧键 1</b> 就能把鼠标还给电脑，再按一下重新控制手机；<b>侧键 2</b> 可让手机息屏 / 亮屏。手势：鼠标移到最左再向右拖 = 返回，移到最下再向上拖 = 主页，移到最上再向下拖 = 通知栏。</p></div>
    <div class="shortcut-keys"><span class="kbd">左 Alt / 侧键1 释放鼠标</span><span class="kbd">侧键2 息屏</span><span class="kbd">左边缘右拖 返回</span><span class="kbd">底部上拖 主页</span></div>
  </div>`;
  }
  if (m.control !== false && m.inputMode === 'auto') {
    return `<div class="shortcut-card card">
    <span class="sc-ic">${icon('mouse')}</span>
    <div><strong>投屏后，鼠标就是你的手指</strong><p>左键点击、滚轮滑动、键盘直接输入；右键返回、中键回主页。红米 / 小米会自动启用虚拟键鼠：鼠标变成手机上的指针，按一下 <b>左 Alt</b> 或鼠标<b>侧键 1</b> 可把鼠标还给电脑，再按一下重新控制手机；<b>侧键 2</b> 让手机息屏 / 亮屏。</p></div>
    <div class="shortcut-keys"><span class="kbd">左键 点击</span><span class="kbd">滚轮 滑动</span><span class="kbd">左 Alt / 侧键1 释放鼠标</span><span class="kbd">Alt + F 全屏</span></div>
  </div>`;
  }
  return `<div class="shortcut-card card">
    <span class="sc-ic">${icon('mouse')}</span>
    <div><strong>投屏后，鼠标就是你的手指</strong><p>左键点击、滚轮滑动、键盘直接输入；右键返回，中键回主页。</p></div>
    <div class="shortcut-keys"><span class="kbd">右键 返回</span><span class="kbd">中键 主页</span><span class="kbd">Alt + F 全屏</span></div>
  </div>`;
}

function activePresetKey(m) {
  return Object.keys(PRESETS).find((key) => {
    const p = PRESETS[key].patch;
    return m.maxSize === p.maxSize && m.bitrate === p.bitrate && m.maxFps === p.maxFps && m.codec === p.codec;
  }) || null;
}

function renderMirrorSettingsPanel(m) {
  const active = activePresetKey(m);
  const sizeLabels = { 0: '原生', 1080: '1080p', 900: '900p', 720: '720p' };
  const seg = (key, options) => `<div class="segmented" role="group">${options.map((o) => `<button type="button" class="seg-btn${m[key] === o.value ? ' active' : ''}" data-action="mirror-option" data-key="${key}" data-value="${o.value}">${o.label}</button>`).join('')}</div>`;
  const toggle = (key, ic, title, desc) => `<button type="button" class="toggle-row" role="switch" aria-checked="${m[key] ? 'true' : 'false'}" data-action="mirror-toggle" data-key="${key}"><span class="toggle-ic">${icon(ic)}</span><span class="toggle-copy"><strong>${title}</strong><small>${desc}</small></span><span class="switch"></span></button>`;
  const recDir = (state.effective && state.effective.recordDir) || '';
  const WHEEL_OPTS = [
    ['scroll-up', '滚轮向上'],
    ['scroll-down', '滚轮向下'],
    ['off', '不响应（禁用）'],
    ['space', '空格（下一句 / 前进）'],
    ['enter', '回车'],
    ['click', '鼠标左键（点击）'],
    ['right', '方向键 →'],
    ['down', '方向键 ↓'],
    ['left', '方向键 ←'],
    ['up', '方向键 ↑'],
    ['pagedown', 'PageDown'],
    ['pageup', 'PageUp'],
    ['esc', 'Esc'],
    ['tab', 'Tab'],
    ['f', 'F'],
    ['back', '返回键 BACK'],
    ['home', '主页 HOME'],
    ['appswitch', '多任务']
  ];
  const SIDE_OPTS = [
    ['toggle-capture', '切换鼠标归属（左 Alt）'],
    ['screen-toggle', '息屏 / 亮屏'],
    ['back', '返回键 BACK'],
    ['home', '主页 HOME'],
    ['appswitch', '多任务'],
    ['space', '空格'],
    ['enter', '回车'],
    ['esc', 'Esc'],
    ['tab', 'Tab'],
    ['f', 'F'],
    ['click', '鼠标左键（点击）'],
    ['wheel-up', '滚轮向上'],
    ['wheel-down', '滚轮向下'],
    ['none', '不响应']
  ];
  const mapSelect = (id, key, label, options) => `<div class="field-row"><label for="${id}">${label}</label><select id="${id}" class="select" data-change="mirror-map" data-key="${key}">${options.map(([v, t]) => `<option value="${v}"${(m[key] || '') === v ? ' selected' : ''}>${t}</option>`).join('')}</select></div>`;
  return `<div class="panel-head"><div><h2>投屏设置</h2><p>应用于下一次开始投屏</p></div><button type="button" class="icon-btn" data-action="mirror-settings-reset" title="恢复默认设置" aria-label="恢复默认设置">${icon('refresh', 'icon icon-sm')}</button></div>
    <div class="preset-row">${Object.entries(PRESETS).map(([key, p]) => `<button type="button" class="preset-btn${active === key ? ' active' : ''}" data-action="mirror-preset" data-preset="${key}"><strong>${p.label}</strong><small>${p.hint}</small></button>`).join('')}</div>
    <div class="setting-block"><div class="setting-label-row"><span>分辨率</span><span class="val">${sizeLabels[m.maxSize] || (m.maxSize ? m.maxSize + 'p' : '原生')}</span></div>${seg('maxSize', [0, 1080, 900, 720].map((v) => ({ value: v, label: sizeLabels[v] })))}</div>
    <div class="setting-block"><div class="setting-label-row"><span>帧率</span><span class="val">${m.maxFps} fps</span></div>${seg('maxFps', [30, 60, 90, 120].map((v) => ({ value: v, label: v + ' fps' })))}</div>
    <div class="setting-block"><div class="setting-label-row"><span>视频码率</span><span class="val">${m.bitrate} Mbps</span></div>${seg('bitrate', [2, 4, 8, 16].map((v) => ({ value: v, label: v + 'M' })))}</div>
    <details class="advanced"${state.advancedOpen ? ' open' : ''}>
      <summary>更多选项 <span>编码 · 窗口 · 息屏</span>${icon('chevron')}</summary>
      <div class="advanced-body">
        <div class="field-row"><label for="mirror-codec">视频编码</label><select id="mirror-codec" class="select" data-change="mirror-codec"><option value="h264"${m.codec === 'h264' ? ' selected' : ''}>H.264（兼容优先）</option><option value="h265"${m.codec === 'h265' ? ' selected' : ''}>H.265（更省带宽）</option><option value="av1"${m.codec === 'av1' ? ' selected' : ''}>AV1（需设备支持）</option></select></div>
        <div class="field-row"><label for="mirror-input">输入模式</label><select id="mirror-input" class="select" data-change="mirror-input"><option value="auto"${m.inputMode === 'auto' ? ' selected' : ''}>自动（红米 / 小米用虚拟键鼠）</option><option value="uhid"${m.inputMode === 'uhid' ? ' selected' : ''}>虚拟键鼠 UHID（免安全调试权限）</option><option value="sdk"${m.inputMode === 'sdk' ? ' selected' : ''}>系统注入 SDK（默认）</option></select></div>
        <div class="map-group">
          <div class="map-title">鼠标滚轮（投屏窗口内）</div>
          ${mapSelect('mirror-wheel-up', 'wheelUp', '滚轮向上时', WHEEL_OPTS)}
          ${mapSelect('mirror-wheel-down', 'wheelDown', '滚轮向下时', WHEEL_OPTS)}
          <div class="map-hint">滚轮会原样发给手机：阅读类 App（如「阅读」）里滚轮向上 = 上一页、向下 = 下一页，需要在 App 内开启「鼠标滚轮翻页」；若某个 App 不响应滚轮，可把对应方向改成「空格 / PageDown / PageUp」。两个方向对调即可反向滚动，设为「不响应」则屏蔽滚轮。鼠标侧键由映屏接管，不会再作为鼠标按键发给手机（避免红米把鼠标后退键当成系统返回）。映射为返回 / 主页 / 多任务在红米 UHID 下需要手机允许系统注入，若无效请改用空格 / 方向键 / 鼠标左键。</div>
        </div>
        <div class="map-group">
          <div class="map-title">鼠标侧键</div>
          ${mapSelect('mirror-side1', 'side1', '侧键 1（后退键）', SIDE_OPTS)}
          ${mapSelect('mirror-side2', 'side2', '侧键 2（前进键）', SIDE_OPTS)}
        </div>
        ${toggle('turnScreenOff', 'moon', '息屏投屏', '关闭手机屏幕，仅在电脑上显示画面；投屏中按 Alt+O 可重新息屏，Alt+Shift+O 亮屏')}
        ${toggle('fullscreen', 'maximize', '全屏启动', '投屏窗口以全屏模式打开')}
        ${toggle('borderless', 'mirror', '无边框窗口', '隐藏投屏窗口的标题栏与边框')}
      </div>
    </details>
    <div class="toggle-list">
      ${toggle('control', 'mouse', '鼠标键盘控制', '关闭后仅观看画面；开启后红米 / 小米自动改用虚拟键鼠')}
      ${toggle('autoMirror', 'sparkles', '新设备自动投屏', '手机一接入（或刚允许 USB 调试）就自动开窗，每台手机独立窗口、可分别操作；手动停止或关窗后不再反复弹出，重新插拔 / 重新连接后恢复')}
      ${toggle('audio', 'volume', '音频转发', '将手机声音同步到电脑（Android 11+）')}
      ${toggle('stayAwake', 'bolt', '保持唤醒', '投屏期间保持亮屏不锁屏（无线连接也生效，退出后恢复原超时）')}
      ${toggle('alwaysOnTop', 'pin', '窗口置顶', '投屏窗口始终显示在其他窗口之上')}
      ${toggle('record', 'record', '同时录制', '开始投屏时同步录制为 MP4 视频')}
    </div>
    ${m.record ? `<div class="record-hint">${icon('folder', 'icon icon-sm')}<span>录制保存至 ${esc(recDir)}</span><button type="button" class="link-btn" data-action="navigate" data-page="settings">修改</button></div>` : ''}
    <div class="panel-tip">${icon('keyboard', 'icon icon-sm')}<span>${m.control ? (m.inputMode === 'uhid' ? '虚拟键鼠：鼠标是手机上的指针，左键点击、滚轮滚动 · 左 Alt 或侧键 1 释放鼠标回电脑，侧键 2 息屏（均可在「更多选项」自定义）· 移到最左再右拖 = 返回 · 移到最下再上拖 = 主页' : (m.inputMode === 'auto' ? '快捷键：右键返回 · 中键主页 · Alt + F 全屏 · 红米 / 小米自动用虚拟键鼠，左 Alt 或侧键 1 释放鼠标；滚轮 / 侧键可在「更多选项」自定义' : '快捷键：右键返回 · 中键主页 · Alt + F 全屏；滚轮 / 侧键可在「更多选项」自定义')) : '仅观看模式：不发送鼠标键盘操作，保持唤醒与息屏投屏不生效'}</span></div>`;
}

function renderMirrorPage() {
  const head = pageHead('MIRROR', '投屏', '把 Android 手机画面放进电脑，低延迟、可控制。', `
    <button type="button" class="btn btn-secondary" data-action="refresh-devices" ${isBusy('refresh') ? 'disabled' : ''}>${icon(isBusy('refresh') ? 'loader' : 'refresh', isBusy('refresh') ? 'icon spin' : 'icon')}刷新设备</button>
    <button type="button" class="btn btn-primary" data-action="navigate" data-page="wireless">${icon('wifi')}无线连接</button>
  `);
  if (!state.devices.length) return head + renderMirrorEmpty();
  const m = currentMirrorSettings();
  return head + `<div class="mirror-layout">
    <section class="device-column">
      <div class="section-head"><h2>我的设备</h2><span class="count-badge" id="device-count">${state.devices.length} 台</span><span class="section-hint">每 2 秒自动检测 · ${onlineDevices().length} 台在线</span></div>
      <div class="device-list" id="devices-region">${renderDeviceCards()}</div>
      ${renderShortcutCard()}
    </section>
    <aside class="settings-panel card">${renderMirrorSettingsPanel(m)}</aside>
  </div>`;
}

function updateMirrorDevices() {
  const region = document.getElementById('devices-region');
  if (region) region.innerHTML = renderDeviceCards();
  const count = document.getElementById('device-count');
  if (count) count.textContent = `${state.devices.length} 台`;
  const hint = document.querySelector('.section-hint');
  if (hint) hint.textContent = `每 2 秒自动检测 · ${onlineDevices().length} 台在线`;
}

/* ------------------------------------------------------------------ */
/* Wireless page                                                       */
/* ------------------------------------------------------------------ */

function formResult(res) {
  if (!res) return '';
  const ic = res.type === 'ok' ? 'check' : res.type === 'info' ? 'info' : 'alert';
  return `<div class="form-result show ${res.type}">${icon(ic, 'icon icon-sm')}<span>${esc(res.text)}</span></div>`;
}

function renderUsbSelect(usbDevices) {
  if (!usbDevices.length) return `<select class="select" disabled><option>暂无 USB 设备</option></select>`;
  return `<select class="select" data-change="usb-device">${usbDevices.map((d) => `<option value="${esc(d.serial)}"${d.serial === state.forms.wirelessUsbSerial ? ' selected' : ''}>${esc(d.name)} · Android ${esc(d.androidVersion || '?')}${d.wifiIp ? ` · ${esc(d.wifiIp)}` : ''}</option>`).join('')}</select>`;
}

function usbSelectSig() {
  const usb = state.devices.filter((d) => d.online && d.connection === 'usb');
  return usb.map((d) => `${d.serial}|${d.name}|${d.androidVersion}|${d.wifiIp}`).join(';') + '#' + state.forms.wirelessUsbSerial + '#' + usb.length;
}

function renderWirelessDeviceList(list) {
  if (!list.length) {
    return `<div class="empty-inline">${icon('wifi')}<span>暂无无线设备。完成上方配对或通过 USB 开启无线后，设备会出现在这里。</span></div>`;
  }
  return list.map((d) => {
    const busyKey = 'disconnect:' + d.serial;
    return `<div class="wireless-device-row">
      <span class="device-avatar">${icon('wifi')}</span>
      <div class="wd-copy"><strong title="${esc(d.name)}">${esc(d.name)}</strong><span title="${esc(d.serial)}">${esc(d.serial)}${d.androidVersion ? ` · Android ${esc(d.androidVersion)}` : ''}</span></div>
      <div class="wd-meta">
        ${d.online ? `<span class="tag success"><span class="status-dot ok"></span>在线</span>` : `<span class="tag danger">${esc(stateLabel(d.state))}</span>`}
        ${batteryPill(d.battery)}
        ${d.online ? `<button type="button" class="btn btn-secondary btn-sm" data-action="navigate" data-page="mirror">去投屏</button>` : ''}
        <button type="button" class="btn btn-ghost btn-sm danger-text" data-action="wireless-disconnect" data-endpoint="${esc(d.serial)}" ${isBusy(busyKey) ? 'disabled' : ''}>${isBusy(busyKey) ? '断开中…' : '断开'}</button>
      </div>
    </div>`;
  }).join('');
}

function renderHotspotCard() {
  const h = state.wireless.hotspot;
  const usbDevices = state.devices.filter((d) => d.online && d.connection === 'usb');
  let body = '';
  if (h) {
    const ic = h.type === 'ok' ? 'check' : h.type === 'warn' ? 'alert' : h.type === 'error' ? 'alert' : 'info';
    const meta = [];
    if (h.pcIps && h.pcIps.length) meta.push(`<span>电脑 IP <b class="mono">${esc(h.pcIps.join(' / '))}</b></span>`);
    if (h.ip) meta.push(`<span>热点地址 <b class="mono">${esc(h.ip)}</b></span>`);
    if (h.phoneIface) meta.push(`<span>手机网卡 <b class="mono">${esc(h.phoneIface)}</b></span>`);
    const ip = h.ip || h.candidate || '';
    const actions = ip
      ? `<div class="hotspot-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-action="hotspot-fill" data-target="connect" data-ip="${esc(ip)}">${icon('wifi', 'icon icon-sm')}填入连接地址</button>
        </div>`
      : '';
    body = `<div class="hotspot-result ${esc(h.type || 'info')}">
      <div class="hotspot-result-main">${icon(ic, 'icon icon-sm')}<span>${esc(h.text)}</span></div>
      ${meta.length ? `<div class="hotspot-meta">${meta.join('')}</div>` : ''}
      ${actions}
    </div>`;
  }
  const hint = !usbDevices.length
    ? `<p class="hotspot-foot">${icon('info', 'icon icon-sm')}<span>手机开热点时，手机自身没有连 Wi-Fi，「无线调试」的配对码不可用。请先用数据线连一次手机并点右侧「开启无线连接」，之后直接填热点地址 + 连接端口（常见 5555）即可。</span></p>`
    : `<p class="hotspot-foot">${icon('usb', 'icon icon-sm')}<span>已检测到 USB 设备：也可以直接点右侧「开启无线连接」，映屏会优先尝试手机热点地址。</span></p>`;
  return `<section class="card pad-lg hotspot-card">
    <div class="card-title-row">
      <span class="title-icon hotspot-ic">${icon('hotspot')}</span>
      <div><h2>没有 Wi-Fi？用手机当热点</h2><p>手机开启个人热点，电脑连上热点后同样可以无线投屏，不依赖路由器</p></div>
      <button type="button" class="btn btn-secondary btn-sm hotspot-detect" data-action="detect-hotspot" ${isBusy('hotspot') ? 'disabled' : ''}>${isBusy('hotspot') ? `${icon('loader', 'icon icon-sm spin')}检测中…` : `${icon('scan', 'icon icon-sm')}检测热点`}</button>
    </div>
    <div class="hotspot-steps">
      <div><span>1</span><div><strong>手机开启热点</strong><small>下拉控制中心，打开「个人热点」并记下名称与密码</small></div></div>
      <div><span>2</span><div><strong>电脑连接热点</strong><small>在电脑 Wi-Fi 列表中选择手机热点并连接</small></div></div>
      <div><span>3</span><div><strong>检测并连接</strong><small>自动识别手机热点地址（常见 192.168.43.1），一键填入</small></div></div>
    </div>
    ${body}
    ${hint}
  </section>`;
}

function renderWirelessPage() {
  const w = state.wireless;
  const usbDevices = state.devices.filter((d) => d.online && d.connection === 'usb');
  const wirelessDevices = state.devices.filter((d) => d.connection === 'wireless');
  const head = pageHead('WIRELESS', '无线连接', '同一 Wi-Fi 或手机热点下摆脱数据线。Android 11+ 支持免数据线配对，旧设备可通过 USB 开启无线。', `<button type="button" class="btn btn-secondary" data-action="refresh-devices">${icon('refresh')}刷新设备</button>`);
  return head + `<div class="wireless-grid">
    <section class="card pad-lg">
      <div class="card-title-row"><span class="title-icon">${icon('wifi')}</span><div><h2>无线调试配对</h2><p>Android 11 及以上，无需数据线</p></div><span class="tag lime">推荐</span></div>
      <div class="mini-steps">
        <div><span>1</span>打开无线调试</div>
        <div><span>2</span>获取配对码</div>
        <div><span>3</span>填写地址并配对</div>
      </div>
      <form id="pair-form" class="wireless-form" autocomplete="off" novalidate>
        <div class="form-row two">
          <label class="field"><span>配对地址 <em>IP:端口</em></span><input class="input mono" data-bind="pairEndpoint" value="${esc(state.forms.pairEndpoint)}" placeholder="192.168.1.23:37123" inputmode="url" spellcheck="false"></label>
          <label class="field"><span>配对码 <em>6 位数字</em></span><input class="input mono" data-bind="pairCode" value="${esc(state.forms.pairCode)}" placeholder="123456" inputmode="numeric" maxlength="6" autocomplete="one-time-code"></label>
        </div>
        <button type="submit" class="btn btn-primary btn-block" ${isBusy('pair') ? 'disabled' : ''}>${isBusy('pair') ? `${icon('loader', 'icon spin')}正在配对…` : `${icon('link')}配对设备`}</button>
      </form>
      ${formResult(w.pairResult)}
      <div class="soft-divider"><span>配对成功后，连接设备</span></div>
      <form id="connect-form" class="wireless-form" autocomplete="off" novalidate>
        <div class="form-row connect-row">
          <label class="field"><span>连接地址 <em>IP:端口 · 见「无线调试」主页面</em></span><input class="input mono" data-bind="connectEndpoint" value="${esc(state.forms.connectEndpoint)}" placeholder="192.168.1.23:37099" inputmode="url" spellcheck="false"></label>
          <button type="submit" class="btn btn-secondary" ${isBusy('connect') ? 'disabled' : ''}>${isBusy('connect') ? `${icon('loader', 'icon spin')}连接中…` : '连接设备'}</button>
        </div>
      </form>
      ${formResult(w.connectResult)}
      <p class="hotspot-foot">${icon('info', 'icon icon-sm')}<span>手机开热点时手机自身不在 Wi-Fi 上，配对码无法使用；请用「通过 USB 开启无线」或直接连接 5555 端口。配对地址要填「使用配对码配对设备」弹窗里的随机端口，不是这里的连接端口。</span></p>
    </section>
    <section class="card pad-lg">
      <div class="card-title-row"><span class="title-icon">${icon('usb')}</span><div><h2>通过 USB 开启无线</h2><p>适合 Android 10 及以下，或不想翻配对码</p></div></div>
      <p class="body-text">先用数据线连接手机，映屏会读取手机的网络地址（Wi-Fi 或热点）并开启 5555 端口。连接成功后拔掉数据线，就能在投屏页看到无线设备。</p>
      <div class="field usb-device-field" data-sig="${esc(usbSelectSig())}"><span>选择 USB 设备</span>${renderUsbSelect(usbDevices)}</div>
      <button type="button" class="btn btn-primary btn-block" data-action="enable-wireless" ${(!usbDevices.length || isBusy('enableWireless')) ? 'disabled' : ''}>${isBusy('enableWireless') ? `${icon('loader', 'icon spin')}正在开启无线连接…` : `${icon('wifi')}开启无线连接`}</button>
      ${formResult(w.enableResult)}
      ${!usbDevices.length ? `<div class="form-result show info">${icon('info', 'icon icon-sm')}<span>当前没有通过 USB 连接的在线设备。请先用数据线连接手机，或在左侧通过配对码连接。</span></div>` : ''}
      <ol class="plain-steps"><li>手机与电脑连接同一个 Wi-Fi，或电脑连接手机热点</li><li>保持数据线连接，并解锁手机屏幕</li><li>看到成功提示后拔掉数据线即可</li></ol>
    </section>
  </div>
  ${renderHotspotCard()}
  <section class="card pad-lg wireless-devices-card">
    <div class="card-title-row" style="margin-bottom:12px"><span class="title-icon">${icon('wifi')}</span><div><h2>已连接的无线设备</h2><p>通过 Wi-Fi 连接到这台电脑的手机</p></div><span class="tag">${wirelessDevices.length} 台</span></div>
    <div class="wireless-device-list" id="wireless-device-list">${renderWirelessDeviceList(wirelessDevices)}</div>
  </section>
  <div class="tips-card">${icon('info')}<div><strong>连接不上？检查这几点</strong><ul><li>手机与电脑必须处于同一个局域网；部分路由器的「AP 隔离 / 访客网络」会阻止设备互访。</li><li>没有路由器时，可以让手机开启「个人热点」、电脑连接该热点，再用上方「检测热点」得到热点地址（常见 192.168.43.1）。</li><li>配对端口与连接端口不是同一个：配对弹窗里的是配对端口，连接时请填「无线调试」主页面显示的端口。</li><li>连接时请保持手机解锁亮屏；Android 11+ 首次连接可能需要在手机上再次确认调试授权。</li></ul></div></div>`;
}

function updateWirelessDeviceRegions() {
  if (state.page !== 'wireless') return;
  const usbDevices = state.devices.filter((d) => d.online && d.connection === 'usb');
  const wrap = document.querySelector('.usb-device-field');
  if (wrap) {
    const sig = usbSelectSig();
    if (wrap.dataset.sig !== sig) {
      wrap.dataset.sig = sig;
      wrap.innerHTML = `<span>选择 USB 设备</span>${renderUsbSelect(usbDevices)}`;
    }
  }
  const btn = document.querySelector('[data-action="enable-wireless"]');
  if (btn) btn.disabled = !usbDevices.length || isBusy('enableWireless');
  const wirelessDevices = state.devices.filter((d) => d.connection === 'wireless');
  const list = document.getElementById('wireless-device-list');
  if (list) list.innerHTML = renderWirelessDeviceList(wirelessDevices);
  const badge = document.querySelector('.wireless-devices-card .card-title-row .tag');
  if (badge) badge.textContent = `${wirelessDevices.length} 台`;
}

/* ------------------------------------------------------------------ */
/* Tools page                                                          */
/* ------------------------------------------------------------------ */

function transferItem(t, sub) {
  const stateIcon = t.status === 'running' ? icon('loader', 'icon spin') : t.status === 'done' ? icon('check') : icon('alert');
  const subText = t.status === 'error' ? (t.message || '失败') : t.status === 'running' ? (t.message || '处理中…') : (sub || t.message || '');
  return `<div class="transfer-item ${esc(t.status)}">
    <span class="transfer-state">${stateIcon}</span>
    <div class="transfer-copy"><strong title="${esc(t.name)}">${esc(t.name)}</strong><span title="${esc(subText)}">${esc(subText)}</span></div>
    ${t.size ? `<span class="transfer-size">${fmtBytes(t.size)}</span>` : ''}
  </div>`;
}

function renderPushList() {
  const pushes = state.transfers.filter((t) => t.type === 'push').slice(0, 8);
  if (!pushes.length) return `<div class="transfer-empty">还没有发送记录。把文件拖进上方区域，或点击选择文件。</div>`;
  return pushes.map((t) => transferItem(t, t.remotePath ? `→ 手机 ${t.remotePath}` : '')).join('');
}

function renderApkStatus() {
  const apk = state.transfers.find((t) => t.type === 'apk');
  if (!apk) return `<div class="transfer-empty">尚未选择安装包</div>`;
  return transferItem(apk, apk.status === 'done' ? '安装成功，已在手机上生效' : '');
}

function renderPullStatus() {
  const pull = state.transfers.find((t) => t.type === 'pull');
  if (!pull) return '';
  const sub = pull.status === 'done' ? `→ ${pull.localPath || pull.message || ''}` : pull.status === 'error' ? pull.message : `正在取回 ${pull.remotePath || ''}`;
  return transferItem(pull, sub);
}

function renderSendZone() {
  const busy = isBusy('push');
  return `<span class="dropzone-ic">${busy ? icon('loader', 'icon icon-lg spin') : icon('upload', 'icon icon-lg')}</span><strong>${busy ? '正在发送文件…' : '拖拽文件到这里，或点击选择'}</strong><small>支持一次选择多个文件 · 不限格式 · 单个文件建议不超过 4 GB</small>`;
}

function renderApkZone() {
  const busy = isBusy('apk');
  return `<span class="dropzone-ic">${busy ? icon('loader', 'icon spin') : icon('package')}</span><span><strong>${busy ? '正在安装…' : '拖入 APK 或点击选择'}</strong><small>仅支持 .apk 安装包</small></span>`;
}

function renderShotCardBody() {
  const serial = state.selectedDeviceSerial;
  const busy = serial ? isBusy('shot:' + serial) : false;
  const shot = state.tools.screenshot;
  let preview = '';
  if (busy) {
    preview = `<div class="shot-preview"><div class="shot-busy">${icon('loader', 'icon icon-lg spin')}<span>正在截取手机屏幕…</span></div></div>`;
  } else if (shot) {
    preview = `<div class="shot-preview has-image"><img src="${esc(shot.dataUrl)}" alt="手机截图预览"></div>`;
  } else {
    preview = `<div class="shot-preview"><div class="shot-placeholder">${icon('camera')}<span>截图会显示在这里</span></div></div>`;
  }
  return `<div class="tool-head"><span class="title-icon">${icon('camera')}</span><div><h2>截取手机屏幕</h2><p>无需开始投屏，直接保存 PNG 到电脑</p></div></div>
    <div class="shot-body">
      ${preview}
      ${shot ? `<div class="shot-meta"><strong title="${esc(shot.filename)}">${esc(shot.filename)}</strong><span>${fmtBytes(shot.size)} · ${esc(shot.dir || '')}</span></div>
      <div class="shot-actions"><button type="button" class="btn btn-secondary btn-sm" data-action="open-path" data-path="${esc(shot.path)}">${icon('external', 'icon icon-sm')}打开图片</button><button type="button" class="btn btn-ghost btn-sm" data-action="show-item" data-path="${esc(shot.path)}">${icon('folder-open', 'icon icon-sm')}所在文件夹</button></div>` : ''}
      <button type="button" class="btn ${shot ? 'btn-secondary' : 'btn-primary'} btn-block" data-action="tools-screenshot" ${(!serial || busy) ? 'disabled' : ''}>${busy ? `${icon('loader', 'icon spin')}正在截图…` : `${icon('camera')}${shot ? '再截一张' : '立即截图'}`}</button>
    </div>`;
}

function toolsDeviceSig() {
  return (state.selectedDeviceSerial || '') + '|' + onlineDevices().map((d) => `${d.serial}|${d.name}|${d.androidVersion}|${d.connection}`).join(';');
}

function renderToolsPage() {
  const head = pageHead('TOOLS', '文件与工具', '拖拽传文件、安装 APK、截图与取回文件，都走同一条 ADB 通道。', `<button type="button" class="btn btn-secondary" data-action="refresh-devices">${icon('refresh')}刷新设备</button>`);
  const online = onlineDevices();
  if (!online.length) {
    return head + `<div class="card empty-card"><span class="empty-ic">${icon('folder-open', 'icon icon-xl')}</span><h2>先连接一台在线设备</h2><p>文件传输、APK 安装、截图和取回文件都需要一台已授权并在线的 Android 手机。</p><div class="empty-actions"><button type="button" class="btn btn-primary" data-action="navigate" data-page="mirror">${icon('mirror')}去连接设备</button><button type="button" class="btn btn-secondary" data-action="navigate" data-page="wireless">${icon('wifi')}无线连接</button></div></div>`;
  }
  const current = online.find((d) => d.serial === state.selectedDeviceSerial) || online[0];
  const localDir = state.tools.pullLocalDir || (state.effective && state.effective.downloadDir) || '';
  const quickPaths = ['/sdcard/Download', '/sdcard/DCIM/Camera', '/sdcard/Pictures/Screenshots'];
  return head + `<div class="device-bar">
    <span class="device-bar-label">${icon('phone', 'icon icon-sm')}当前设备</span>
    <select class="select device-bar-select" data-change="tools-device" aria-label="选择当前设备">${online.map((d) => `<option value="${esc(d.serial)}"${d.serial === current.serial ? ' selected' : ''}>${esc(d.name)} · ${d.connection === 'wireless' ? '无线' : 'USB'}</option>`).join('')}</select>
    <div class="device-bar-meta"><span class="tag info">${icon(current.connection === 'wireless' ? 'wifi' : 'usb', 'icon icon-sm')}${current.connection === 'wireless' ? '无线' : 'USB'} 连接</span>${batteryPill(current.battery)}<span>Android ${esc(current.androidVersion || '?')}</span></div>
  </div>
  <div class="tools-grid">
    <section class="card tool-card tool-send">
      <div class="tool-head"><span class="title-icon">${icon('upload')}</span><div><h2>发送文件到手机</h2><p>文件会保存到手机的 Download/InMirror 文件夹</p></div><span class="tag lime">拖拽上传</span></div>
      <div class="dropzone dropzone-lg" data-action="pick-send" data-drop="send" role="button" tabindex="0">${renderSendZone()}</div>
      <div class="transfer-list" id="push-list">${renderPushList()}</div>
    </section>
    <section class="card tool-card tool-shot" id="shot-region">${renderShotCardBody()}</section>
    <section class="card tool-card tool-apk">
      <div class="tool-head"><span class="title-icon">${icon('package')}</span><div><h2>安装 APK</h2><p>覆盖安装并保留应用数据</p></div></div>
      <div class="dropzone dropzone-sm" data-action="pick-apk" data-drop="apk" role="button" tabindex="0">${renderApkZone()}</div>
      <div class="apk-status" id="apk-status">${renderApkStatus()}</div>
      <p class="apk-note">部分手机（如小米、OPPO）需要在开发者选项中开启「USB 安装」并登录账号，安装时请在手机弹窗中点击允许。</p>
    </section>
    <section class="card tool-card tool-pull">
      <div class="tool-head"><span class="title-icon">${icon('download')}</span><div><h2>从手机取回文件</h2><p>输入手机上的文件或文件夹路径，直接保存到电脑</p></div><span class="tag">ADB Pull</span></div>
      <form id="pull-form" class="pull-form" autocomplete="off" novalidate>
        <div class="pull-row">
          <label class="field"><span>手机文件路径 <em>文件或文件夹</em></span><input class="input mono" data-bind="pullRemotePath" value="${esc(state.tools.pullRemotePath)}" placeholder="/sdcard/DCIM/Camera/IMG_20260101_120000.jpg" spellcheck="false"></label>
          <div class="field pull-local"><span>保存到电脑 <em>点击更改</em></span><button type="button" class="local-dir-btn" data-action="pick-pull-dir" title="${esc(localDir)}">${icon('folder-open')}<span id="pull-local-dir">${esc(localDir || '选择文件夹')}</span></button></div>
        </div>
        <div class="pull-submit-row">
          <button type="submit" class="btn btn-primary" ${isBusy('pull') ? 'disabled' : ''}>${isBusy('pull') ? `${icon('loader', 'icon spin')}正在取回…` : `${icon('download')}取回到电脑`}</button>
          <div class="quick-paths"><span>常用目录</span>${quickPaths.map((p) => `<button type="button" class="chip-btn${state.tools.pullRemotePath === p ? ' active' : ''}" data-action="quick-path" data-path="${esc(p)}">${esc(p.replace('/sdcard/', ''))}</button>`).join('')}</div>
        </div>
      </form>
      <div class="transfer-list" id="pull-status">${renderPullStatus()}</div>
    </section>
  </div>`;
}

function updateShotRegion() {
  const el = document.getElementById('shot-region');
  if (el) el.innerHTML = renderShotCardBody();
}

function syncQuickPathChips() {
  document.querySelectorAll('.chip-btn[data-action="quick-path"]').forEach((el) => {
    el.classList.toggle('active', el.dataset.path === state.tools.pullRemotePath);
  });
}

function updateToolsDynamic() {
  if (state.page !== 'tools') return;
  const pushList = document.getElementById('push-list');
  if (pushList) pushList.innerHTML = renderPushList();
  const apkStatus = document.getElementById('apk-status');
  if (apkStatus) apkStatus.innerHTML = renderApkStatus();
  const pullStatus = document.getElementById('pull-status');
  if (pullStatus) pullStatus.innerHTML = renderPullStatus();
  updateShotRegion();
  const sendZone = document.querySelector('.dropzone[data-drop="send"]');
  if (sendZone) sendZone.innerHTML = renderSendZone();
  const apkZone = document.querySelector('.dropzone[data-drop="apk"]');
  if (apkZone) apkZone.innerHTML = renderApkZone();
  const pullBtn = document.querySelector('#pull-form button[type="submit"]');
  if (pullBtn) {
    const busy = isBusy('pull');
    pullBtn.disabled = busy;
    pullBtn.innerHTML = busy ? `${icon('loader', 'icon spin')}正在取回…` : `${icon('download')}取回到电脑`;
  }
  syncQuickPathChips();
}

function updateToolsDeviceRegion() {
  if (state.page !== 'tools') return;
  const online = onlineDevices();
  if (!online.length || toolsDeviceSig() !== state.toolsDeviceSig) {
    renderPage({ keepScroll: true });
  }
}

/* ------------------------------------------------------------------ */
/* Logs page                                                           */
/* ------------------------------------------------------------------ */

function filteredLogs() {
  return state.logFilter === 'all' ? state.logs : state.logs.filter((l) => l.level === state.logFilter);
}

function renderLogsRegion() {
  const counts = { all: state.logs.length };
  for (const l of state.logs) counts[l.level] = (counts[l.level] || 0) + 1;
  const chips = LOG_FILTERS.map((f) => `<button type="button" class="filter-chip${state.logFilter === f.id ? ' active' : ''}" data-action="log-filter" data-level="${f.id}">${f.label}<em>${counts[f.id] || 0}</em></button>`).join('');
  const logs = filteredLogs().slice().reverse();
  const listHtml = logs.length
    ? logs.map((l) => `<div class="log-row level-${esc(l.level)}"><span class="log-time" title="${esc(fmtDateTime(l.ts))}">${fmtClock(l.ts)}</span><span class="log-level ${esc(l.level)}">${esc(LEVEL_LABELS[l.level] || l.level)}</span><div class="log-body"><div class="log-msg">${esc(l.message)}</div>${l.detail ? `<pre class="log-detail">${esc(l.detail)}</pre>` : ''}</div></div>`).join('')
    : `<div class="log-empty">${icon('terminal', 'icon icon-lg')}<span>${state.logs.length ? '当前筛选条件下没有日志' : '暂无日志，连接设备或开始投屏后这里会记录每一步操作。'}</span></div>`;
  return `<div class="logs-toolbar"><div class="filter-chips">${chips}</div><div class="logs-actions"><button type="button" class="btn btn-secondary btn-sm" data-action="logs-copy">${icon('copy', 'icon icon-sm')}复制当前日志</button><button type="button" class="btn btn-ghost btn-sm danger-text" data-action="logs-clear">${icon('trash', 'icon icon-sm')}清空</button></div></div>
    <div class="card logs-card"><div class="log-list">${listHtml}</div></div>`;
}

function renderLogsPage() {
  return pageHead('ACTIVITY', '活动日志', '映屏执行的每一条 ADB 与投屏命令都会记录在这里，便于排查问题。') + `<div id="logs-region">${renderLogsRegion()}</div>`;
}

function updateLogsRegion() {
  const el = document.getElementById('logs-region');
  if (el) el.innerHTML = renderLogsRegion();
}

/* ------------------------------------------------------------------ */
/* Settings page                                                       */
/* ------------------------------------------------------------------ */

function themeCard(id, title, desc, swatch) {
  const active = ((state.settings && state.settings.theme) || 'light') === id;
  return `<button type="button" class="theme-card${active ? ' active' : ''}" data-action="set-theme" data-theme="${id}"><span class="theme-swatch ${swatch}"><span class="sw-side"></span><span class="sw-main"><i></i><i></i></span></span><span class="theme-copy"><strong>${title}</strong><small>${desc}</small></span></button>`;
}

function renderEngineBox() {
  const e = state.engine || { ready: false, error: '正在检测投屏引擎…' };
  const installing = state.engineInstalling;
  const p = state.engineProgress || {};
  const pct = Math.max(0, Math.min(100, Number(p.percent) || 0));
  const custom = !!(state.settings && state.settings.engineDir);
  const actions = [];
  if (!e.ready && !installing) actions.push(`<button type="button" class="btn btn-primary btn-sm" data-action="install-engine">${icon('download', 'icon icon-sm')}一键安装引擎</button>`);
  actions.push(`<button type="button" class="btn btn-secondary btn-sm" data-action="engine-recheck">${icon('refresh', 'icon icon-sm')}重新检测</button>`);
  if (e.ready && e.dir) actions.push(`<button type="button" class="btn btn-ghost btn-sm" data-action="open-path" data-path="${esc(e.dir)}">${icon('folder-open', 'icon icon-sm')}打开引擎目录</button>`);
  actions.push(`<button type="button" class="btn btn-ghost btn-sm" data-action="engine-choose-dir" ${installing ? 'disabled' : ''}>${icon('folder', 'icon icon-sm')}选择引擎目录</button>`);
  if (custom) actions.push(`<button type="button" class="btn btn-ghost btn-sm danger-text" data-action="engine-clear-dir" ${installing ? 'disabled' : ''}>清除自定义</button>`);
  const stateLine = installing
    ? esc(p.message || '请稍候…')
    : e.ready
      ? `scrcpy ${esc(e.scrcpyVersion || e.engineVersion)}${e.adbVersion ? ` · ADB ${esc(e.adbVersion)}` : ''} · ${esc(e.sourceLabel || '')}`
      : esc(e.error || '尚未找到可用的 scrcpy 与 adb');
  return `<div class="engine-box${e.ready ? '' : ' is-missing'}">
    <div class="engine-box-top">
      <span class="engine-state-ic">${e.ready && !installing ? icon('check', 'icon icon-lg') : icon(installing ? 'loader' : 'alert', installing ? 'icon icon-lg spin' : 'icon icon-lg')}</span>
      <div class="engine-state-copy"><strong>${installing ? '正在安装投屏引擎…' : e.ready ? '投屏引擎就绪' : '投屏引擎未就绪'}</strong><span>${stateLine}</span></div>
      ${e.ready && !installing ? `<span class="tag success"><span class="status-dot ok"></span>可用</span>` : ''}
    </div>
    ${e.ready && e.dir ? `<div class="engine-paths"><div class="engine-path-line"><b>scrcpy</b><code title="${esc(e.scrcpyPath || '')}">${esc(e.scrcpyPath || '')}</code></div><div class="engine-path-line"><b>ADB</b><code title="${esc(e.adbPath || '')}">${esc(e.adbPath || '')}</code></div></div>` : ''}
    ${installing ? `<div class="engine-progress-box"><div class="engine-progress-top"><span>${esc(p.message || '正在安装…')}</span><span>${pct}%</span></div><div class="progress-track"><div class="progress-bar" style="width:${pct}%"></div></div></div>` : ''}
    ${(!e.ready && custom && !installing) ? `<div class="engine-warning">${icon('alert', 'icon icon-sm')}<span>当前自定义目录无效，请选择同时包含 scrcpy.exe 与 adb.exe 的文件夹，或清除自定义后使用内置引擎。</span></div>` : ''}
    <div class="engine-box-actions">${actions.join('')}</div>
  </div>`;
}

function updateEngineRegion() {
  const el = document.getElementById('engine-box-region');
  if (el) el.innerHTML = renderEngineBox();
}

function renderAboutSection() {
  const version = (state.info && state.info.version) || APP_VERSION;
  const dataDir = (state.info && state.info.dataDir) || '';
  const oss = [
    { name: 'Genymobile/scrcpy', url: 'https://github.com/Genymobile/scrcpy', license: 'Apache-2.0', desc: '核心投屏引擎：视频与音频转发、键鼠控制、息屏与录制' },
    { name: 'barry-ran/QtScrcpy', url: 'https://github.com/barry-ran/QtScrcpy', license: 'Apache-2.0', desc: '桌面端设备管理与按键映射的交互参考' },
    { name: 'NetrisTV/ws-scrcpy', url: 'https://github.com/NetrisTV/ws-scrcpy', license: 'MIT', desc: 'Web 端投屏与浏览器预览的思路参考' }
  ];
  const logo = `<svg viewBox="0 0 40 40"><rect width="40" height="40" rx="12" fill="#C6F36B"/><rect x="8.5" y="8" width="17" height="12.5" rx="2.6" fill="none" stroke="#151815" stroke-width="2.4"/><path d="M13 25.5h6M16 22.5v6" stroke="#151815" stroke-width="2.2" stroke-linecap="round"/><rect x="20" y="14" width="12" height="19" rx="3.4" fill="#151815"/><rect x="23" y="17.5" width="6" height="9.5" rx="1.2" fill="#C6F36B"/><circle cx="26" cy="30" r="1" fill="#C6F36B"/></svg>`;
  return `<section class="card about-card">
    <div class="about-top"><span class="brand-mark">${logo}</span><div><h2>映屏 InMirror <span class="about-ver">v${esc(version)}</span></h2><p>Android 投屏与设备管理桌面端 · 为 Windows 打造</p></div></div>
    <p class="about-desc">映屏是一个本地优先的 Android 投屏工作台：把开源投屏引擎 scrcpy 封装成开箱即用的桌面体验，并补齐了无线配对、文件互传、APK 安装、截图与录制等日常工具。所有数据都留在你的电脑上。</p>
    <div class="oss-title">${icon('code', 'icon icon-sm')}参考与使用的开源项目</div>
    <div class="oss-list">${oss.map((o) => `<div class="oss-row"><span class="oss-ic">${icon('code', 'icon icon-sm')}</span><div class="oss-copy"><strong>${o.name}</strong><span>${o.desc}</span></div><span class="tag">${o.license}</span><button type="button" class="btn btn-ghost btn-xs" data-action="open-url" data-url="${o.url}">GitHub${icon('external', 'icon icon-sm')}</button></div>`).join('')}</div>
    <div class="about-foot"><div class="note"><strong>兼容性说明：</strong>支持 Android 5.0 及以上设备，Android 11+ 支持音频转发与无线调试配对。iPhone / iPad 受系统限制，暂不支持投屏到 Windows。应用数据目录：<span class="mono">${esc(dataDir)}</span></div><button type="button" class="btn btn-secondary btn-sm" data-action="open-path" data-path="${esc(dataDir)}">${icon('folder-open', 'icon icon-sm')}打开数据目录</button></div>
  </section>`;
}

/* ------------------------------------------------------------------ */
/* Reverse cast page                                                   */
/* ------------------------------------------------------------------ */

const REVERSE_PRESET_FALLBACK = [
  { id: 'sharp', label: '清晰优先', hint: '1600px · 高画质 · 15 fps' },
  { id: 'balanced', label: '均衡', hint: '1280px · 中画质 · 20 fps' },
  { id: 'smooth', label: '省流', hint: '960px · 低画质 · 25 fps' }
];

let lastReversePoll = 0;

function reverseLiveText(r) {
  if (!r || !r.running) return '';
  const live = r.live || {};
  const size = r.frame && r.frame.width ? ` · ${r.frame.width}×${r.frame.height}` : '';
  const rate = live.fps > 0 ? ` · ${live.fps} fps · 传输 ${live.kbps || 0} KB/s` : ' · 画面静止时自动省流';
  return `已连接 ${r.clients || 0} 台${size}${rate}`;
}

function renderReversePage() {
  const r = state.reverse || {};
  const running = !!r.running;
  const busy = state.reverseBusy;
  const presets = (r.presets && r.presets.length) ? r.presets : REVERSE_PRESET_FALLBACK;
  const currentPreset = r.preset || 'sharp';
  const head = pageHead('REVERSE CAST', '反向投屏', '把电脑画面投到手机浏览器，用手机触控玩电脑上的视觉小说。', running
    ? `<button type="button" class="btn btn-secondary" data-action="reverse-stop" ${busy ? 'disabled' : ''}>${icon('stop')}停止投屏</button>`
    : `<button type="button" class="btn btn-primary" data-action="reverse-start" ${busy ? 'disabled' : ''}>${icon('play')}开始反向投屏</button>`);

  const urls = r.urls || [];
  const hs = r.hotspot || {};
  const hotspotOn = running && !!hs.detected;
  const hotspotName = hs.ssid ? `「${esc(hs.ssid)}」` : '';
  const addressCard = running
    ? `<section class="card reverse-card">
        <div class="reverse-head"><span class="title-icon">${icon('cast')}</span><div class="reverse-head-copy"><h2>手机访问地址</h2><p>${hotspotOn ? `已检测到手机热点${hotspotName}，手机和电脑已经在同一个网络里，用手机浏览器打开下面的地址` : '手机和电脑连接同一个 Wi-Fi，或在手机上开热点让电脑连上，然后用手机浏览器打开下面的地址'}</p></div><span class="reverse-state live"><span class="live-dot"></span>运行中</span></div>
        ${urls.length
          ? `<div class="reverse-urls">${urls.map((u, i) => `<div class="reverse-url${i === 0 ? ' primary' : ''}"><div class="reverse-url-info"><code>${esc(u.url)}</code><small>${esc(u.name || '')}${u.virtual ? ' · 虚拟网卡' : ''}${i === 0 ? ' · 推荐' : ''}${u.hotspot ? ' · 手机热点' : ''}</small></div><button type="button" class="btn btn-secondary btn-sm" data-action="reverse-copy" data-url="${esc(u.url)}">${icon('copy', 'icon icon-sm')}复制</button></div>`).join('')}</div>`
          : `<div class="reverse-warn">${icon('alert', 'icon icon-sm')}<span>没有检测到局域网地址：请确认电脑已连接 Wi-Fi 或手机热点。</span></div>`}
        ${hotspotOn
          ? `<div class="reverse-hotspot">${icon('hotspot', 'icon icon-sm')}<div><strong>正在使用手机热点${hotspotName}</strong><span>手机和电脑在同一个热点网络里，直接打开上面的地址即可。热点下手机耗电较快，建议边充边玩；如果打不开，请确认手机没有开启「流量节省 / 热点黑名单」。</span></div></div>`
          : (running && hs.candidate && hs.source === 'gateway'
            ? `<div class="reverse-hint reverse-hotspot-tip">${icon('hotspot', 'icon icon-sm')}<span>当前网络网关是 ${esc(hs.gateway || hs.candidate)}。如果电脑连的是手机热点，请使用上面和网关同网段的地址（一般就是第一个）；手机开热点时请用电脑的局域网地址，不要用网关地址。</span></div>`
            : `<div class="reverse-hint reverse-hotspot-tip">${icon('hotspot', 'icon icon-sm')}<span>手机开热点给电脑连也可以：连上后电脑会自动出现热点网段的地址，排在列表最前面并标注「手机热点」。</span></div>`)}
        <div class="reverse-live" id="reverse-live">${esc(reverseLiveText(r))}</div>
        <div class="reverse-steps">
          <div class="reverse-step"><span>1</span>手机和电脑连同一个 Wi-Fi，或手机开热点让电脑连上</div>
          <div class="reverse-step"><span>2</span>手机浏览器打开上面的地址，画面就会出现在手机上</div>
          <div class="reverse-step"><span>3</span>把游戏窗口切到前台，轻点手机画面即可推进对话</div>
        </div>
        ${r.error ? `<div class="reverse-warn">${icon('alert', 'icon icon-sm')}<span>${esc(r.error)}</span></div>` : ''}
      </section>`
    : `<section class="card reverse-card">
        <div class="reverse-head"><span class="title-icon">${icon('cast')}</span><div class="reverse-head-copy"><h2>把电脑画面投到手机</h2><p>无需在手机安装 App：手机浏览器打开局域网地址就能看到电脑画面，并用触控操作鼠标键盘。</p></div><span class="reverse-state"><span class="live-dot off"></span>未启动</span></div>
        <div class="reverse-features">
          <div class="reverse-feature">${icon('mouse')}<strong>轻点即左键</strong><small>点哪里，鼠标就到哪里并点击，适合推进对话</small></div>
          <div class="reverse-feature">${icon('keyboard')}<strong>长按 / 双指右键</strong><small>隐藏对话框、打开游戏菜单</small></div>
          <div class="reverse-feature">${icon('bolt')}<strong>滚轮与快进</strong><small>双指上下滑 = 滚轮；工具栏里可按住 Ctrl 快进</small></div>
        </div>
        <div class="reverse-hint">${icon('info', 'icon icon-sm')}<span>画面只在局域网内传输，不经过外网；同一 Wi-Fi 下的设备都能打开，请勿在公共网络开启。</span></div>
      </section>`;

  const presetRow = `<div class="preset-row reverse-presets">${presets.map((p) => `<button type="button" class="preset-btn${currentPreset === p.id ? ' active' : ''}" data-action="reverse-preset" data-preset="${esc(p.id)}" ${busy ? 'disabled' : ''}><strong>${esc(p.label)}</strong><small>${esc(p.hint || '')}</small></button>`).join('')}</div>`;

  const displays = r.displays || [];
  const displayField = displays.length > 1
    ? `<div class="field-row reverse-display-row"><label for="reverse-display">投屏的显示器</label><select id="reverse-display" class="select" data-change="reverse-display">${displays.map((d) => `<option value="${esc(d.id)}"${String(r.displayId || '') === String(d.id) ? ' selected' : ''}>${esc(d.label)} · ${d.width}×${d.height}</option>`).join('')}</select></div>`
    : `<div class="field-row reverse-display-row"><label>投屏的显示器</label><div class="reverse-display-static">${esc((displays[0] && displays[0].label) || '主屏幕')}${displays[0] ? ` · ${displays[0].width}×${displays[0].height}` : ''}</div></div>`;

  const settingsCard = `<section class="card settings-section reverse-settings">
      <div class="settings-section-head"><span class="title-icon">${icon('settings')}</span><div><h2>画质与屏幕</h2><p>文字优先选「清晰优先」；运行中切换会立即生效</p></div></div>
      ${presetRow}
      ${displayField}
    </section>`;

  const guideCard = `<section class="card settings-section reverse-guide">
      <div class="settings-section-head"><span class="title-icon">${icon('mouse')}</span><div><h2>手机上的操作</h2><p>进入页面后默认「直接点击」模式，可随时在工具栏里切换为触控板模式</p></div></div>
      <div class="reverse-map">
        <div class="reverse-map-row"><span class="reverse-gesture">轻点画面</span><span>鼠标移到该位置并左键点击（推进对话 / 点选项）</span></div>
        <div class="reverse-map-row"><span class="reverse-gesture">长按画面</span><span>右键（隐藏对话框 / 打开菜单）</span></div>
        <div class="reverse-map-row"><span class="reverse-gesture">双指轻点</span><span>右键</span></div>
        <div class="reverse-map-row"><span class="reverse-gesture">双指上下滑</span><span>滚轮（回看历史 / 下一句）</span></div>
        <div class="reverse-map-row"><span class="reverse-gesture">右下角 ☰</span><span>工具栏：回车 / 空格 / Esc / Tab / Ctrl 快进 / 方向键 / 滚轮 / 文字输入</span></div>
      </div>
      <div class="reverse-hint">${icon('alert', 'icon icon-sm')}<span>玩的时候请让游戏窗口保持在电脑前台（点击会落到当前前台窗口）；电脑不要锁屏或睡眠；当前只传画面，不传声音。</span></div>
    </section>`;

  return head + `<div class="reverse-wrap">${addressCard}${settingsCard}${guideCard}</div>`;
}

function reverseOptions(extra = {}) {
  const r = state.reverse || {};
  return {
    preset: r.preset || 'sharp',
    displayId: r.displayId == null ? '' : r.displayId,
    ...extra
  };
}

async function startReverse() {
  if (state.reverseBusy) return;
  state.reverseBusy = true;
  renderPage({ keepScroll: true });
  try {
    const res = await api.reverse.start(reverseOptions());
    if (res && res.ok !== false) {
      state.reverse = res;
      if (res.running) toast('反向投屏已启动，用手机浏览器打开显示的地址', 'success');
      else toast(res.error || '启动反向投屏失败', 'error');
    } else {
      toast((res && res.error) || '启动反向投屏失败', 'error');
    }
  } catch (err) {
    toast(err.message || '启动反向投屏失败', 'error');
  }
  state.reverseBusy = false;
  renderPage({ keepScroll: true });
}

async function stopReverse() {
  if (state.reverseBusy) return;
  state.reverseBusy = true;
  renderPage({ keepScroll: true });
  try {
    const res = await api.reverse.stop();
    if (res && res.ok !== false) {
      state.reverse = res;
      toast('反向投屏已停止', 'info');
    }
  } catch (err) {
    toast(err.message || '停止反向投屏失败', 'error');
  }
  state.reverseBusy = false;
  renderPage({ keepScroll: true });
}

async function setReversePreset(preset) {
  if (state.reverseBusy) return;
  const running = !!(state.reverse && state.reverse.running);
  if (!running) {
    state.reverse = { ...(state.reverse || {}), preset };
    renderPage({ keepScroll: true });
    return;
  }
  state.reverseBusy = true;
  try {
    const res = await api.reverse.start(reverseOptions({ preset }));
    if (res && res.ok !== false) state.reverse = res;
  } catch (err) {
    toast(err.message || '切换画质失败', 'error');
  }
  state.reverseBusy = false;
  renderPage({ keepScroll: true });
}

async function setReverseDisplay(displayId) {
  if (state.reverseBusy) return;
  const running = !!(state.reverse && state.reverse.running);
  if (!running) {
    state.reverse = { ...(state.reverse || {}), displayId };
    renderPage({ keepScroll: true });
    return;
  }
  state.reverseBusy = true;
  try {
    const res = await api.reverse.start(reverseOptions({ displayId }));
    if (res && res.ok !== false) state.reverse = res;
  } catch (err) {
    toast(err.message || '切换显示器失败', 'error');
  }
  state.reverseBusy = false;
  renderPage({ keepScroll: true });
}

async function copyReverseUrl(url) {
  if (!url) return;
  try {
    await api.app.copy(url);
    toast('已复制访问地址', 'success');
  } catch (err) {
    toast('复制失败', 'error');
  }
}

/* ------------------------------------------------------------------ */
/* Settings page                                                       */
/* ------------------------------------------------------------------ */

function renderSettingsPage() {
  const s = state.settings || {};
  const eff = state.effective || {};
  const pathRow = (key, label, value, isDefault) => `<div class="path-row"><div class="path-info"><div class="path-label">${label}${isDefault ? `<span class="tag">默认</span>` : `<span class="tag lime">自定义</span>`}</div><div class="path-value" title="${esc(value || '')}">${esc(value || '—')}</div></div><div class="path-actions">${!isDefault ? `<button type="button" class="btn btn-ghost btn-xs" data-action="reset-dir" data-key="${key}">恢复默认</button>` : ''}<button type="button" class="btn btn-secondary btn-xs" data-action="pick-dir" data-key="${key}">更改</button><button type="button" class="btn btn-ghost btn-xs" data-action="open-path" data-path="${esc(value || '')}">${icon('folder-open', 'icon icon-sm')}打开</button></div></div>`;
  return pageHead('PREFERENCES', '设置', '调整外观、保存位置与投屏引擎，所有设置仅保存在本机。') + `<div class="settings-wrap">
    <section class="card settings-section">
      <div class="settings-section-head"><span class="title-icon">${icon('palette')}</span><div><h2>外观</h2><p>选择你喜欢的界面主题</p></div></div>
      <div class="theme-grid">${themeCard('light', '浅色', '明亮清爽的纸张质感', 'light')}${themeCard('dark', '深色', '低光环境下更舒适', 'dark')}${themeCard('system', '跟随系统', '随 Windows 主题自动切换', 'auto')}</div>
    </section>
    <section class="card settings-section">
      <div class="settings-section-head"><span class="title-icon">${icon('folder')}</span><div><h2>保存位置</h2><p>截图、录制视频与从手机取回的文件都会保存到这些目录</p></div></div>
      <div class="path-rows">
        ${pathRow('downloadDir', '文件与下载目录', eff.downloadDir, !s.downloadDir)}
        ${pathRow('screenshotDir', '截图目录', eff.screenshotDir, !s.screenshotDir)}
        ${pathRow('recordDir', '录制目录', eff.recordDir, !s.recordDir)}
      </div>
    </section>
    <section class="card settings-section">
      <div class="settings-section-head"><span class="title-icon">${icon('terminal')}</span><div><h2>投屏引擎</h2><p>映屏使用 scrcpy 与 ADB 完成投屏、控制和文件传输</p></div></div>
      <div id="engine-box-region">${renderEngineBox()}</div>
    </section>
    ${renderAboutSection()}
  </div>`;
}

/* ------------------------------------------------------------------ */
/* Page router                                                         */
/* ------------------------------------------------------------------ */

function renderPage({ keepScroll = false } = {}) {
  if (!state.ready) return;
  const v = document.getElementById('view');
  const y = v.scrollTop;
  let html = '';
  switch (state.page) {
    case 'reverse': html = renderReversePage(); break;
    case 'wireless': html = renderWirelessPage(); break;
    case 'tools': html = renderToolsPage(); break;
    case 'logs': html = renderLogsPage(); break;
    case 'settings': html = renderSettingsPage(); break;
    case 'mirror':
    default: html = renderMirrorPage(); break;
  }
  v.innerHTML = html;
  if (state.page === 'tools') state.toolsDeviceSig = toolsDeviceSig();
  if (keepScroll) v.scrollTop = y; else v.scrollTop = 0;
}

/* ------------------------------------------------------------------ */
/* Toasts                                                              */
/* ------------------------------------------------------------------ */

function toast(message, type = 'info') {
  const root = document.getElementById('toasts');
  if (!root) return;
  const ic = type === 'success' ? 'check' : type === 'error' ? 'alert' : type === 'warn' ? 'alert' : 'info';
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.innerHTML = `<span class="toast-icon">${icon(ic, 'icon icon-sm')}</span><div class="toast-msg">${esc(message)}</div><button type="button" class="toast-close" aria-label="关闭">${icon('x')}</button>`;
  root.appendChild(el);
  while (root.children.length > 4) root.firstElementChild.remove();
  requestAnimationFrame(() => el.classList.add('show'));
  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    el.classList.remove('show');
    setTimeout(() => el.remove(), 230);
  };
  el.querySelector('.toast-close').addEventListener('click', remove);
  setTimeout(remove, type === 'error' ? 6200 : 3800);
}

/* ------------------------------------------------------------------ */
/* Core actions                                                        */
/* ------------------------------------------------------------------ */

function navigate(page) {
  if (!PAGES.some((p) => p.id === page)) page = 'mirror';
  state.page = page;
  if (page === 'logs') state.unreadLogs = 0;
  renderShell();
  renderPage();
}

async function saveSettings(patch, { rerender = true } = {}) {
  try {
    const res = await api.settings.update(patch);
    if (!res || !res.ok) {
      toast((res && res.error) || '保存设置失败', 'error');
      return null;
    }
    state.settings = res.settings;
    state.effective = res.effective;
    if (res.theme) applyTheme(res.theme);
    if (res.engine) state.engine = res.engine;
    renderShell();
    if (rerender) renderPage({ keepScroll: true });
    return res;
  } catch (err) {
    toast(err.message || '保存设置失败', 'error');
    return null;
  }
}

async function toggleTheme() {
  const next = state.theme === 'dark' ? 'light' : 'dark';
  await saveSettings({ theme: next }, { rerender: state.page === 'settings' });
}

async function setTheme(theme) {
  if (!state.settings || state.settings.theme === theme) return;
  await saveSettings({ theme }, { rerender: true });
}

async function refreshDevices() {
  if (isBusy('refresh')) return;
  state.busy.refresh = true;
  if (state.page !== 'logs') renderPage({ keepScroll: true });
  try {
    const res = await api.devices.refresh();
    if (res && res.ok) {
      state.devices = res.devices || [];
      ensureSelections();
      const n = state.devices.length;
      toast(n ? `检测到 ${n} 台设备` : '暂未检测到设备，请检查数据线与 USB 调试', n ? 'success' : 'info');
    } else {
      toast((res && res.error) || '刷新设备失败', 'error');
    }
  } catch (err) {
    toast(err.message || '刷新设备失败', 'error');
  } finally {
    state.busy.refresh = false;
    renderShell();
    renderPage({ keepScroll: true });
  }
}

async function setMirrorOption(key, value) {
  if (!state.settings) return;
  if (['maxSize', 'maxFps', 'bitrate'].includes(key)) value = Number(value);
  await saveSettings({ mirror: { [key]: value } }, { rerender: true });
}

async function toggleMirrorOption(key) {
  const m = currentMirrorSettings();
  await saveSettings({ mirror: { [key]: !m[key] } }, { rerender: true });
}

async function applyPreset(name) {
  const p = PRESETS[name];
  if (!p) return;
  await saveSettings({ mirror: { ...p.patch } }, { rerender: true });
}

async function resetMirrorSettings() {
  const res = await saveSettings({ mirror: { ...DEFAULT_MIRROR } }, { rerender: true });
  if (res) toast('已恢复默认投屏设置', 'info');
}

async function startMirror(serial) {
  const key = 'start:' + serial;
  if (isBusy(key)) return;
  state.busy[key] = true;
  updateMirrorDevices();
  try {
    const res = await api.mirror.start({ serial, options: currentMirrorSettings() });
    if (!res || !res.ok) {
      toast((res && res.error) || '启动投屏失败', 'error');
      return;
    }
    if (res.session && !sessionBySerial(serial)) state.sessions.push(res.session);
    const dev = deviceBySerial(serial);
    toast(`正在投屏：${(dev && dev.name) || 'Android 设备'}`, 'success');
  } catch (err) {
    toast(err.message || '启动投屏失败', 'error');
  } finally {
    state.busy[key] = false;
    updateMirrorDevices();
  }
}

async function stopMirror(serial) {
  const key = 'stop:' + serial;
  if (isBusy(key)) return;
  state.busy[key] = true;
  updateMirrorDevices();
  try {
    const res = await api.mirror.stop({ serial });
    if (!res || !res.ok) toast((res && res.error) || '停止投屏失败', 'error');
    state.sessions = state.sessions.filter((s) => s.serial !== serial);
  } catch (err) {
    toast(err.message || '停止投屏失败', 'error');
  } finally {
    state.busy[key] = false;
    updateMirrorDevices();
  }
}

async function quickWireless(serial) {
  const key = 'wireless:' + serial;
  if (isBusy(key)) return;
  state.busy[key] = true;
  updateMirrorDevices();
  try {
    const res = await api.wireless.enable({ serial });
    if (res && res.ok) {
      if (res.devices) { state.devices = res.devices; ensureSelections(); }
      toast(res.message || '已开启无线连接，可以拔掉数据线了', 'success');
      renderShell();
      renderPage({ keepScroll: true });
    } else {
      toast((res && res.error) || '开启无线连接失败', 'error');
    }
  } catch (err) {
    toast(err.message || '开启无线连接失败', 'error');
  } finally {
    state.busy[key] = false;
    if (state.page === 'mirror') updateMirrorDevices();
  }
}

async function takeScreenshot(serial) {
  if (!serial) { toast('请先选择一台在线设备', 'warn'); return; }
  const key = 'shot:' + serial;
  if (isBusy(key)) return;
  state.busy[key] = true;
  if (state.page === 'mirror') updateMirrorDevices();
  if (state.page === 'tools') updateShotRegion();
  try {
    const res = await api.tools.screenshot({ serial });
    if (res && res.ok) {
      state.tools.screenshot = res;
      toast(`截图已保存：${res.filename}`, 'success');
    } else {
      toast((res && res.error) || '截图失败', 'error');
    }
  } catch (err) {
    toast(err.message || '截图失败', 'error');
  } finally {
    state.busy[key] = false;
    if (state.page === 'mirror') updateMirrorDevices();
    if (state.page === 'tools') updateShotRegion();
  }
}

/* ------------------------------------------------------------------ */
/* Wireless actions                                                    */
/* ------------------------------------------------------------------ */

async function detectHotspot() {
  if (isBusy('hotspot')) return;
  state.busy.hotspot = true;
  state.wireless.hotspot = { type: 'info', text: '正在检测电脑网络与手机热点，请稍候…' };
  renderPage({ keepScroll: true });
  try {
    const serial = state.forms.wirelessUsbSerial || undefined;
    const res = await api.wireless.hotspot({ serial });
    if (res && res.ok) {
      const h = (res && res.hotspot) || {};
      const pcIps = ((res.pc && res.pc.ips) || []).map((x) => x && x.address).filter(Boolean);
      const phoneIface = h.source === 'phone-interface'
        ? (h.iface || '')
        : ((h.phoneHotspot && h.phoneHotspot.iface) || '');
      if (h.detected && h.ip) {
        state.wireless.hotspot = { type: 'ok', text: `检测到手机热点：${h.ip}。${h.reason || ''}`, ip: h.ip, candidate: '', pcIps, phoneIface };
        toast('检测到手机热点', 'success');
      } else if (h.candidate) {
        state.wireless.hotspot = { type: 'warn', text: h.reason || `未确认是手机热点，电脑网关为 ${h.candidate}。`, ip: '', candidate: h.candidate, pcIps, phoneIface };
        toast('未确认手机热点，可手动使用网关地址', 'warn');
      } else {
        state.wireless.hotspot = { type: 'warn', text: h.reason || '未检测到手机热点，请确认电脑已连接手机热点后重试。', ip: '', candidate: '', pcIps, phoneIface };
        toast('未检测到手机热点', 'warn');
      }
    } else {
      state.wireless.hotspot = { type: 'error', text: (res && res.error) || '检测热点失败' };
      toast('检测热点失败', 'error');
    }
  } catch (err) {
    state.wireless.hotspot = { type: 'error', text: err.message || '检测热点失败' };
    toast('检测热点失败', 'error');
  } finally {
    state.busy.hotspot = false;
    renderPage({ keepScroll: true });
  }
}

function fillHotspotEndpoint(target, explicitIp) {
  const h = state.wireless.hotspot || {};
  const ip = explicitIp || h.ip || h.candidate || '';
  if (!ip) { toast('没有可用的热点地址，请先点击「检测热点」', 'warn'); return; }
  const value = `${ip}:`;
  if (target === 'pair') state.forms.pairEndpoint = value;
  else state.forms.connectEndpoint = value;
  renderPage({ keepScroll: true });
  const bind = target === 'pair' ? 'pairEndpoint' : 'connectEndpoint';
  const input = document.querySelector(`[data-bind="${bind}"]`);
  if (input) {
    input.focus();
    const len = input.value.length;
    input.setSelectionRange(len, len);
  }
  toast(`已填入 ${value}，请补全手机上显示的端口号`, 'info');
}

async function doPair() {
  if (isBusy('pair')) return;
  const endpoint = state.forms.pairEndpoint.trim();
  const code = state.forms.pairCode.trim();
  if (!endpoint) {
    state.wireless.pairResult = { type: 'error', text: '请输入手机上显示的配对地址（IP:端口）。' };
    renderPage({ keepScroll: true });
    return;
  }
  if (!/^\d{6}$/.test(code)) {
    state.wireless.pairResult = { type: 'error', text: '配对码应为 6 位数字，请查看手机「使用配对码配对设备」弹窗中的配对码。' };
    renderPage({ keepScroll: true });
    return;
  }
  state.busy.pair = true;
  state.wireless.pairResult = { type: 'info', text: '正在与手机配对，请保持手机停留在配对弹窗…' };
  renderPage({ keepScroll: true });
  let ok = false;
  try {
    const res = await api.wireless.pair({ endpoint, code });
    if (res && res.ok) {
      ok = true;
      const host = endpoint.replace(/^adb:\/\//i, '').split(':')[0];
      const existing = state.forms.connectEndpoint.trim();
      const existingHost = existing.split(':')[0];
      if (!existing || existingHost !== host) state.forms.connectEndpoint = `${host}:`;
      state.forms.pairCode = '';
      state.wireless.pairResult = { type: 'ok', text: '配对成功！请查看手机「无线调试」主页面显示的 IP 地址与端口，填入下方连接地址后点击「连接设备」。（连接端口与配对端口不同）' };
      toast('配对成功', 'success');
    } else {
      state.wireless.pairResult = { type: 'error', text: (res && res.error) || '配对失败，请检查地址、配对码与 Wi-Fi 后重试。' };
      toast('配对失败', 'error');
    }
  } catch (err) {
    state.wireless.pairResult = { type: 'error', text: err.message || '配对失败' };
    toast('配对失败', 'error');
  } finally {
    state.busy.pair = false;
    renderShell();
    renderPage({ keepScroll: true });
    if (ok) {
      const input = document.querySelector('[data-bind="connectEndpoint"]');
      if (input) {
        input.focus();
        const len = input.value.length;
        input.setSelectionRange(len, len);
      }
    }
  }
}

async function doConnect() {
  if (isBusy('connect')) return;
  const endpoint = state.forms.connectEndpoint.trim();
  if (!endpoint) {
    state.wireless.connectResult = { type: 'error', text: '请输入连接地址（IP:端口），端口在手机「无线调试」主页面查看。' };
    renderPage({ keepScroll: true });
    return;
  }
  state.busy.connect = true;
  state.wireless.connectResult = { type: 'info', text: '正在连接手机，请保持手机解锁亮屏…' };
  renderPage({ keepScroll: true });
  try {
    const res = await api.wireless.connect({ endpoint });
    if (res && res.ok) {
      if (res.devices) { state.devices = res.devices; ensureSelections(); }
      const online = onlineDevices();
      state.wireless.connectResult = { type: 'ok', text: `已连接 ${endpoint}。${online.length ? '设备已出现在「已连接的无线设备」列表中，可直接去投屏。' : '等待设备上线，请稍候刷新。'}` };
      toast('无线连接成功', 'success');
    } else {
      state.wireless.connectResult = { type: 'error', text: (res && res.error) || '连接失败，请检查地址与网络。' };
      toast('无线连接失败', 'error');
    }
  } catch (err) {
    state.wireless.connectResult = { type: 'error', text: err.message || '连接失败' };
    toast('无线连接失败', 'error');
  } finally {
    state.busy.connect = false;
    renderShell();
    renderPage({ keepScroll: true });
  }
}

async function enableWireless() {
  if (isBusy('enableWireless')) return;
  const serial = state.forms.wirelessUsbSerial;
  if (!serial) { toast('请先选择一台通过 USB 连接的设备', 'warn'); return; }
  state.busy.enableWireless = true;
  state.wireless.enableResult = { type: 'info', text: '正在读取手机 IP 并开启无线调试端口，请保持数据线连接…' };
  renderPage({ keepScroll: true });
  try {
    const res = await api.wireless.enable({ serial });
    if (res && res.ok) {
      if (res.devices) { state.devices = res.devices; ensureSelections(); }
      state.wireless.enableResult = { type: 'ok', text: res.message || `已开启无线连接：${res.endpoint}` };
      toast(res.viaHotspot ? '已通过手机热点开启无线连接，可以拔掉数据线了' : '无线连接已开启，可以拔掉数据线了', 'success');
    } else {
      state.wireless.enableResult = { type: 'error', text: (res && res.error) || '开启无线连接失败' };
      toast('开启无线连接失败', 'error');
    }
  } catch (err) {
    state.wireless.enableResult = { type: 'error', text: err.message || '开启无线连接失败' };
    toast('开启无线连接失败', 'error');
  } finally {
    state.busy.enableWireless = false;
    renderShell();
    renderPage({ keepScroll: true });
  }
}

async function disconnectWireless(endpoint) {
  const key = 'disconnect:' + endpoint;
  if (isBusy(key)) return;
  state.busy[key] = true;
  updateWirelessDeviceRegions();
  try {
    const res = await api.wireless.disconnect({ endpoint });
    if (res && res.ok) {
      if (res.devices) { state.devices = res.devices; ensureSelections(); }
      toast('已断开无线设备', 'success');
    } else {
      toast((res && res.error) || '断开失败', 'error');
    }
  } catch (err) {
    toast(err.message || '断开失败', 'error');
  } finally {
    state.busy[key] = false;
    renderShell();
    if (state.page === 'wireless') updateWirelessDeviceRegions();
  }
}

/* ------------------------------------------------------------------ */
/* Tools actions                                                       */
/* ------------------------------------------------------------------ */

async function pickAndSend() {
  if (isBusy('push')) return;
  if (!state.selectedDeviceSerial) { toast('请先选择一台在线设备', 'warn'); return; }
  const res = await api.dialog.pick({ kind: 'files', title: '选择要发送到手机的文件', defaultPath: (state.effective && state.effective.downloadDir) || undefined });
  if (res && res.ok && res.paths && res.paths.length) await handlePushPaths(res.paths);
}

async function handlePushPaths(paths) {
  const list = (paths || []).filter(Boolean);
  if (!list.length) return;
  if (isBusy('push')) { toast('文件正在发送中，请稍候', 'info'); return; }
  const serial = state.selectedDeviceSerial;
  if (!serial) { toast('请先选择一台在线设备', 'warn'); return; }
  state.busy.push = true;
  updateToolsDynamic();
  try {
    const res = await api.tools.push({ serial, paths: list });
    if (res && res.ok) {
      toast(`已发送 ${res.results.length} 个文件到手机`, 'success');
    } else if (res && res.partial) {
      toast('部分文件发送失败，请查看发送记录', 'warn');
    } else {
      const firstError = res && res.results && res.results.find((r) => !r.ok);
      toast((res && (res.error || (firstError && firstError.error))) || '发送文件失败', 'error');
    }
  } catch (err) {
    toast(err.message || '发送文件失败', 'error');
  } finally {
    state.busy.push = false;
    updateToolsDynamic();
  }
}

async function pickAndInstallApk() {
  if (isBusy('apk')) return;
  if (!state.selectedDeviceSerial) { toast('请先选择一台在线设备', 'warn'); return; }
  const res = await api.dialog.pick({ kind: 'apk', title: '选择 APK 安装包', defaultPath: (state.effective && state.effective.downloadDir) || undefined });
  if (res && res.ok && res.paths && res.paths[0]) await installApkPath(res.paths[0]);
}

async function installApkPath(apkPath) {
  if (isBusy('apk')) return;
  if (!/\.apk$/i.test(apkPath)) { toast('请选择 .apk 格式的安装包', 'warn'); return; }
  const serial = state.selectedDeviceSerial;
  if (!serial) { toast('请先选择一台在线设备', 'warn'); return; }
  state.busy.apk = true;
  updateToolsDynamic();
  try {
    const res = await api.tools.installApk({ serial, path: apkPath });
    if (res && res.ok) toast(`安装成功：${res.name || ''}`, 'success');
    else toast((res && res.error) || '安装失败', 'error');
  } catch (err) {
    toast(err.message || '安装失败', 'error');
  } finally {
    state.busy.apk = false;
    updateToolsDynamic();
  }
}

async function doPull() {
  if (isBusy('pull')) return;
  const remotePath = state.tools.pullRemotePath.trim();
  if (!remotePath) {
    toast('请输入手机上的文件或文件夹路径', 'warn');
    const input = document.querySelector('[data-bind="pullRemotePath"]');
    if (input) input.focus();
    return;
  }
  const serial = state.selectedDeviceSerial;
  if (!serial) { toast('请先选择一台在线设备', 'warn'); return; }
  state.busy.pull = true;
  updateToolsDynamic();
  try {
    const res = await api.tools.pull({ serial, remotePath, localDir: state.tools.pullLocalDir || '' });
    if (res && res.ok) toast(`已取回到：${res.localPath}`, 'success');
    else toast((res && res.error) || '取回文件失败', 'error');
  } catch (err) {
    toast(err.message || '取回文件失败', 'error');
  } finally {
    state.busy.pull = false;
    updateToolsDynamic();
  }
}

async function pickPullDir() {
  const res = await api.dialog.pick({ kind: 'folder', title: '选择保存到电脑的文件夹', defaultPath: state.tools.pullLocalDir || (state.effective && state.effective.downloadDir) || undefined });
  if (res && res.ok && res.paths && res.paths[0]) {
    state.tools.pullLocalDir = res.paths[0];
    const el = document.getElementById('pull-local-dir');
    if (el) el.textContent = res.paths[0];
    const btn = document.querySelector('.local-dir-btn');
    if (btn) btn.title = res.paths[0];
  }
}

function setQuickPath(path) {
  state.tools.pullRemotePath = path;
  const input = document.querySelector('[data-bind="pullRemotePath"]');
  if (input) input.value = path;
  syncQuickPathChips();
}

async function openPath(target) {
  if (!target) return;
  const res = await api.app.openPath(target);
  if (res && res.ok === false) toast(res.error || '无法打开路径', 'error');
}

async function showItem(target) {
  if (!target) return;
  const res = await api.app.showItemInFolder(target);
  if (res && res.ok === false) toast(res.error || '无法定位文件', 'error');
}

async function openUrl(url) {
  const res = await api.app.openExternal(url);
  if (res && res.ok === false) toast(res.error || '无法打开链接', 'error');
}

/* ------------------------------------------------------------------ */
/* Logs actions                                                        */
/* ------------------------------------------------------------------ */

async function copyLogs() {
  const logs = filteredLogs().slice().reverse();
  if (!logs.length) { toast('没有可复制的日志', 'info'); return; }
  const text = logs.map((l) => `[${fmtDateTime(l.ts)}] [${(LEVEL_LABELS[l.level] || l.level).toUpperCase()}] ${l.message}${l.detail ? '\n' + l.detail : ''}`).join('\n');
  const res = await api.app.copy(text);
  if (res && res.ok === false) toast(res.error || '复制失败', 'error');
  else toast(`已复制 ${logs.length} 条日志`, 'success');
}

async function clearLogs() {
  const res = await api.logs.clear();
  if (res && res.ok === false) { toast(res.error || '清空失败', 'error'); return; }
  state.logs = [];
  state.unreadLogs = 0;
  renderNav();
  updateLogsRegion();
  toast('日志已清空', 'info');
}

/* ------------------------------------------------------------------ */
/* Settings actions                                                    */
/* ------------------------------------------------------------------ */

async function pickSettingDir(key) {
  const titles = { downloadDir: '选择文件与下载目录', screenshotDir: '选择截图保存目录', recordDir: '选择录制保存目录' };
  const current = (state.effective && state.effective[key]) || undefined;
  const res = await api.dialog.pick({ kind: 'folder', title: titles[key] || '选择文件夹', defaultPath: current });
  if (res && res.ok && res.paths && res.paths[0]) {
    const saved = await saveSettings({ [key]: res.paths[0] }, { rerender: true });
    if (saved) toast('保存位置已更新', 'success');
  }
}

async function resetSettingDir(key) {
  const saved = await saveSettings({ [key]: '' }, { rerender: true });
  if (saved) toast('已恢复默认目录', 'info');
}

async function installEngine() {
  if (state.engineInstalling) return;
  state.engineInstalling = true;
  state.engineProgress = { phase: 'download', percent: 0, message: '准备下载投屏引擎…' };
  renderSidebarEngine();
  renderEngineBanner();
  if (state.page === 'settings') updateEngineRegion();
  try {
    const res = await api.engine.install();
    if (res && res.ok) {
      state.engine = res.engine;
      toast('投屏引擎安装完成', 'success');
    } else {
      toast((res && res.error) || '安装投屏引擎失败', 'error');
    }
  } catch (err) {
    toast(err.message || '安装投屏引擎失败', 'error');
  } finally {
    state.engineInstalling = false;
    state.engineProgress = null;
    renderShell();
    if (state.page === 'settings' || state.page === 'mirror') renderPage({ keepScroll: true });
  }
}

async function recheckEngine() {
  const res = await api.engine.info(true);
  if (res && res.ok) {
    state.engine = res.engine;
    state.engineInstalling = !!res.installing;
    state.engineProgress = res.progress || null;
    toast(state.engine.ready ? '投屏引擎状态正常' : (state.engine.error || '仍未找到投屏引擎'), state.engine.ready ? 'success' : 'warn');
  } else {
    toast((res && res.error) || '检测引擎失败', 'error');
  }
  renderShell();
  if (state.page === 'settings') renderPage({ keepScroll: true });
}

async function chooseEngineDir() {
  const res = await api.engine.chooseDir();
  if (!res || res.cancelled) return;
  if (res.ok) {
    state.settings = res.settings;
    state.engine = res.engine;
    state.effective = res.effective;
    toast('已切换投屏引擎目录', 'success');
  } else {
    toast(res.error || '选择引擎目录失败', 'error');
  }
  renderShell();
  if (state.page === 'settings' || state.page === 'mirror') renderPage({ keepScroll: true });
}

async function clearEngineDir() {
  const res = await saveSettings({ engineDir: '' }, { rerender: true });
  if (res) toast('已清除自定义引擎目录', 'info');
}

/* ------------------------------------------------------------------ */
/* Action table & events                                               */
/* ------------------------------------------------------------------ */

const ACTIONS = {
  navigate: (el) => navigate(el.dataset.page),
  'toggle-theme': () => toggleTheme(),
  'refresh-devices': () => refreshDevices(),
  'mirror-start': (el) => startMirror(el.dataset.serial),
  'mirror-stop': (el) => stopMirror(el.dataset.serial),
  screenshot: (el) => takeScreenshot(el.dataset.serial),
  'quick-wireless': (el) => quickWireless(el.dataset.serial),
  'mirror-option': (el) => setMirrorOption(el.dataset.key, el.dataset.key === 'codec' ? el.dataset.value : Number(el.dataset.value)),
  'mirror-toggle': (el) => toggleMirrorOption(el.dataset.key),
  'mirror-preset': (el) => applyPreset(el.dataset.preset),
  'mirror-settings-reset': () => resetMirrorSettings(),
  'enable-wireless': () => enableWireless(),
  'detect-hotspot': () => detectHotspot(),
  'hotspot-fill': (el) => fillHotspotEndpoint(el.dataset.target, el.dataset.ip || ''),
  'wireless-disconnect': (el) => disconnectWireless(el.dataset.endpoint),
  'pick-send': () => pickAndSend(),
  'pick-apk': () => pickAndInstallApk(),
  'tools-screenshot': () => takeScreenshot(state.selectedDeviceSerial),
  'open-path': (el) => openPath(el.dataset.path),
  'show-item': (el) => showItem(el.dataset.path),
  'pick-pull-dir': () => pickPullDir(),
  'quick-path': (el) => setQuickPath(el.dataset.path),
  'log-filter': (el) => { state.logFilter = el.dataset.level; updateLogsRegion(); },
  'logs-copy': () => copyLogs(),
  'logs-clear': () => clearLogs(),
  'set-theme': (el) => setTheme(el.dataset.theme),
  'pick-dir': (el) => pickSettingDir(el.dataset.key),
  'reset-dir': (el) => resetSettingDir(el.dataset.key),
  'install-engine': () => installEngine(),
  'engine-recheck': () => recheckEngine(),
  'engine-choose-dir': () => chooseEngineDir(),
  'engine-clear-dir': () => clearEngineDir(),
  'open-url': (el) => openUrl(el.dataset.url),
  'reverse-start': () => startReverse(),
  'reverse-stop': () => stopReverse(),
  'reverse-preset': (el) => setReversePreset(el.dataset.preset),
  'reverse-copy': (el) => copyReverseUrl(el.dataset.url)
};

function upsertTransfer(t) {
  const idx = state.transfers.findIndex((x) => x.id === t.id);
  if (idx >= 0) state.transfers[idx] = { ...state.transfers[idx], ...t };
  else state.transfers.unshift(t);
  if (state.transfers.length > 40) state.transfers.length = 40;
}

function onDevicesChanged() {
  ensureSelections();
  renderNav();
  if (state.page === 'mirror') {
    const hasRegion = !!document.getElementById('devices-region');
    const hasDevices = state.devices.length > 0;
    if (hasRegion !== hasDevices) renderPage({ keepScroll: true });
    else if (hasRegion) updateMirrorDevices();
  } else if (state.page === 'wireless') {
    const hadUsb = !!document.querySelector('.usb-device-field select:not([disabled])');
    const hasUsb = state.devices.some((d) => d.online && d.connection === 'usb');
    if (hadUsb !== hasUsb) renderPage({ keepScroll: true });
    else updateWirelessDeviceRegions();
  } else if (state.page === 'tools') {
    updateToolsDeviceRegion();
  }
}

function onSessionsChanged(payload) {
  state.sessions = (payload && payload.sessions) || [];
  if (state.page === 'mirror') updateMirrorDevices();
  const ended = payload && payload.ended;
  if (ended) {
    if (!ended.expected) {
      if (ended.error) toast(`投屏已结束：${ended.error}`, 'error');
      else if (ended.code === 0) toast(`投屏窗口已关闭${ended.name ? `：${ended.name}` : ''}`, 'info');
    } else if (ended.recordPath) {
      toast('录制已保存，可在录制目录中查看', 'success');
    }
  }
}

function onTransferChanged(t) {
  upsertTransfer(t);
  if (state.page === 'tools') updateToolsDynamic();
}

function onLogEntry(entry) {
  state.logs.push(entry);
  if (state.logs.length > 400) state.logs.splice(0, state.logs.length - 400);
  if (state.page === 'logs') updateLogsRegion();
  else {
    state.unreadLogs += 1;
    renderNav();
  }
}

function subscribeEvents() {
  api.devices.onUpdate((devices) => {
    state.devices = Array.isArray(devices) ? devices : [];
    onDevicesChanged();
  });
  api.mirror.onUpdate((payload) => onSessionsChanged(payload));
  api.logs.onEntry((entry) => { if (entry) onLogEntry(entry); });
  api.tools.onTransfer((t) => { if (t) onTransferChanged(t); });
  api.engine.onProgress((p) => {
    state.engineProgress = p || null;
    state.engineInstalling = !!(p && p.phase !== 'error');
    renderSidebarEngine();
    renderEngineBanner();
    if (state.page === 'settings') updateEngineRegion();
  });
  api.theme.onChange(({ theme } = {}) => {
    if (theme === 'dark' || theme === 'light') {
      applyTheme(theme);
      if (state.page === 'settings' && state.settings && state.settings.theme === 'system') renderPage({ keepScroll: true });
    }
  });
  if (api.reverse && api.reverse.onUpdate) {
    api.reverse.onUpdate((status) => {
      if (!status) return;
      state.reverse = status;
      if (state.page === 'reverse') renderPage({ keepScroll: true });
    });
  }
}

function updateTimers() {
  document.querySelectorAll('[data-since]').forEach((el) => {
    const since = Number(el.dataset.since);
    if (Number.isFinite(since)) el.textContent = fmtDuration(Date.now() - since);
  });
  // Live stats (clients / fps / throughput) while the reverse page is open.
  if (state.page === 'reverse' && state.reverse && state.reverse.running && api.reverse && api.reverse.status) {
    const now = Date.now();
    if (now - lastReversePoll > 1500) {
      lastReversePoll = now;
      api.reverse.status().then((res) => {
        if (!res || res.ok === false) return;
        if (state.page !== 'reverse' || !state.reverse || !state.reverse.running) return;
        state.reverse = { ...state.reverse, ...res };
        const el = document.getElementById('reverse-live');
        if (el) el.textContent = reverseLiveText(state.reverse);
      }).catch(() => {});
    }
  }
}

function bindEvents() {
  const viewEl = document.getElementById('view');

  document.addEventListener('click', (event) => {
    const el = event.target.closest('[data-action]');
    if (!el) return;
    const fn = ACTIONS[el.dataset.action];
    if (!fn) return;
    Promise.resolve(fn(el, event)).catch((err) => {
      console.error(err);
      toast((err && err.message) || '操作失败', 'error');
    });
  });

  viewEl.addEventListener('submit', (event) => {
    const form = event.target;
    if (!form || !form.id) return;
    if (form.id === 'pair-form') { event.preventDefault(); doPair(); }
    else if (form.id === 'connect-form') { event.preventDefault(); doConnect(); }
    else if (form.id === 'pull-form') { event.preventDefault(); doPull(); }
  });

  viewEl.addEventListener('input', (event) => {
    const el = event.target.closest('[data-bind]');
    if (!el) return;
    const bind = el.dataset.bind;
    if (bind === 'pairCode') {
      el.value = el.value.replace(/\D/g, '').slice(0, 6);
      state.forms.pairCode = el.value;
    } else if (bind in state.forms) {
      state.forms[bind] = el.value;
    } else if (bind === 'pullRemotePath') {
      state.tools.pullRemotePath = el.value;
      syncQuickPathChips();
    }
  });

  viewEl.addEventListener('change', (event) => {
    const el = event.target.closest('[data-change]');
    if (!el) return;
    const kind = el.dataset.change;
    if (kind === 'mirror-codec') {
      setMirrorOption('codec', el.value);
    } else if (kind === 'mirror-input') {
      setMirrorOption('inputMode', el.value);
    } else if (kind === 'mirror-map') {
      setMirrorOption(el.dataset.key, el.value);
    } else if (kind === 'tools-device') {
      state.selectedDeviceSerial = el.value;
      renderPage({ keepScroll: true });
    } else if (kind === 'usb-device') {
      state.forms.wirelessUsbSerial = el.value;
      const wrap = viewEl.querySelector('.usb-device-field');
      if (wrap) wrap.dataset.sig = usbSelectSig();
    } else if (kind === 'reverse-display') {
      setReverseDisplay(el.value);
    }
  });

  viewEl.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const el = event.target.closest('[data-action]');
    if (!el) return;
    if (['BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName)) return;
    event.preventDefault();
    el.click();
  });

  viewEl.addEventListener('toggle', (event) => {
    const target = event.target;
    if (target && target.matches && target.matches('details.advanced')) {
      state.advancedOpen = target.open;
    }
  }, true);

  viewEl.addEventListener('dragover', (event) => {
    const zone = event.target.closest('[data-drop]');
    if (!zone) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    zone.classList.add('dragover');
  });

  viewEl.addEventListener('dragleave', (event) => {
    const zone = event.target.closest('[data-drop]');
    if (zone && !zone.contains(event.relatedTarget)) zone.classList.remove('dragover');
  });

  viewEl.addEventListener('drop', (event) => {
    const zone = event.target.closest('[data-drop]');
    if (!zone) return;
    event.preventDefault();
    zone.classList.remove('dragover');
    const files = Array.from((event.dataTransfer && event.dataTransfer.files) || []);
    const paths = files.map((f) => api.getPathForFile(f)).filter(Boolean);
    const kind = zone.dataset.drop;
    if (kind === 'send') {
      handlePushPaths(paths);
    } else if (kind === 'apk') {
      const apk = paths.find((p) => p.toLowerCase().endsWith('.apk'));
      if (!apk) { toast('请拖入 .apk 格式的安装包', 'warn'); return; }
      installApkPath(apk);
    }
  });
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

async function init() {
  bindEvents();
  let infoRes = null;
  let settingsRes = null;
  let engineRes = null;
  try {
    [infoRes, settingsRes, engineRes] = await Promise.all([
      api.app.info(),
      api.settings.get(),
      api.engine.info()
    ]);
  } catch (err) {
    console.error('init failed', err);
  }

  if (infoRes && infoRes.ok !== false) {
    state.info = infoRes;
    if (infoRes.theme) applyTheme(infoRes.theme);
  }
  if (settingsRes && settingsRes.ok !== false) {
    state.settings = settingsRes.settings;
    state.effective = settingsRes.effective;
    if (settingsRes.theme) applyTheme(settingsRes.theme);
  }
  if (engineRes && engineRes.ok !== false) {
    state.engine = engineRes.engine;
    state.engineInstalling = !!engineRes.installing;
    state.engineProgress = engineRes.progress || null;
  }
  if (!state.settings) {
    state.settings = { theme: 'light', engineDir: '', downloadDir: '', screenshotDir: '', recordDir: '', mirror: { ...DEFAULT_MIRROR } };
  }
  if (!state.effective) {
    state.effective = (infoRes && infoRes.defaults) || { downloadDir: '', screenshotDir: '', recordDir: '' };
  }
  if (!state.engine) {
    state.engine = { ready: false, error: '尚未检测投屏引擎，请前往设置查看' };
  }

  try {
    const [devRes, sesRes, logRes] = await Promise.all([api.devices.list(), api.mirror.list(), api.logs.list()]);
    if (devRes && devRes.ok) state.devices = devRes.devices || [];
    if (sesRes && sesRes.ok) state.sessions = sesRes.sessions || [];
    if (logRes && logRes.ok) state.logs = logRes.logs || [];
  } catch (err) {
    console.error('initial data failed', err);
  }

  if (api.reverse && api.reverse.status) {
    try {
      const revRes = await api.reverse.status();
      if (revRes && revRes.ok !== false) state.reverse = revRes;
    } catch (err) { /* ignore */ }
  }

  ensureSelections();
  state.ready = true;
  applyTheme(state.theme);
  subscribeEvents();
  renderShell();
  renderPage();
  updateTimers();
  setInterval(updateTimers, 1000);
}

init();
