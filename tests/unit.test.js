'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { parseDevices, isWirelessSerial, mapInstallFailure, mapPairFailure, cleanOutput, parseWifiFromSerial, AdbService, shellQuote, shouldRetryPushWithAsciiName } = require('../src/main/adb');
const {
  isPrivateIp,
  parseInetInterfaces,
  pickHotspotIp,
  parseGatewayRoutes,
  classifyHotspotGateway,
  classifyHotspotSsid,
  parseWifiSsid,
  resolveHotspot
} = require('../src/main/network');
const {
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
} = require('../src/main/mirror');
const { SideButtons, isMirrorTitle, ACTION_KEYS, ACTION_SHORTCUTS, DEFAULT_ACTION_CONFIG } = require('../src/main/sidebuttons');
const { SettingsStore, WHEEL_ACTIONS, SIDE_ACTIONS } = require('../src/main/store');
const { Logger } = require('../src/main/logger');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ok  ' + name);
  } catch (err) {
    console.error('FAIL  ' + name);
    throw err;
  }
}

test('parseDevices handles usb, wireless, unauthorized, offline and permissions states', () => {
  const out = [
    '* daemon not running; starting now at tcp:5037',
    '* daemon started successfully',
    'List of devices attached',
    'R58M12345AB            device product:beyond1q model:SM_G973F device:beyond1q transport_id:1',
    '192.168.1.36:37125     device product:PHZ110 model:PHZ110 transport_id:2',
    'ABC123                 unauthorized usb:1-1 transport_id:3',
    'XYZ999                 offline transport_id:4',
    'emulator-5554          device product:sdk_gphone model:Pixel_9 transport_id:5',
    'noaccess               no permissions (user in plugdev group); see [http://developer.android.com/tools/device.html] usb:1-2',
    '',
    ''
  ].join('\r\n');
  const devices = parseDevices(out);
  assert.strictEqual(devices.length, 6);
  assert.strictEqual(devices[0].serial, 'R58M12345AB');
  assert.strictEqual(devices[0].state, 'device');
  assert.strictEqual(devices[0].rawModel, 'SM G973F');
  assert.strictEqual(devices[1].serial, '192.168.1.36:37125');
  assert.strictEqual(devices[2].state, 'unauthorized');
  assert.strictEqual(devices[3].state, 'offline');
  assert.strictEqual(devices[4].rawModel, 'Pixel 9');
  assert.strictEqual(devices[5].state, 'no permissions');
});

test('isWirelessSerial detects tcp endpoints and mdns names', () => {
  assert.strictEqual(isWirelessSerial('192.168.1.36:37125'), true);
  assert.strictEqual(isWirelessSerial('adb-R58M123-abc._adb-tls-connect._tcp'), true);
  assert.strictEqual(isWirelessSerial('R58M12345AB'), false);
  assert.strictEqual(isWirelessSerial('emulator-5554'), false);
});

test('parseWifiFromSerial extracts host only from ip:port', () => {
  assert.strictEqual(parseWifiFromSerial('192.168.1.36:37125'), '192.168.1.36');
  assert.strictEqual(parseWifiFromSerial('XM14DEMO001'), '');
});

test('cleanOutput removes adb daemon noise', () => {
  const text = '* daemon not running; starting now at tcp:5037\n* daemon started successfully\nList of devices attached\nabc device\n';
  assert.strictEqual(cleanOutput(text), 'List of devices attached\nabc device');
});

test('buildScrcpyArgs maps all options to verified scrcpy 5.1 flags', () => {
  const args = buildScrcpyArgs({
    serial: 'XM14',
    name: 'Xiaomi 14',
    options: {
      maxSize: 1080, bitrate: 8, maxFps: 60, codec: 'h265',
      audio: false, stayAwake: true, turnScreenOff: true,
      alwaysOnTop: true, fullscreen: true, borderless: true, record: true, newDisplay: true
    },
    recordPath: 'C:\\tmp\\rec.mp4'
  });
  assert.ok(args.includes('-s') && args.includes('XM14'));
  assert.ok(args.includes('--window-title=映屏 · Xiaomi 14'));
  assert.ok(args.includes('--max-size=1080'));
  assert.ok(args.includes('--video-bit-rate=8M'));
  assert.ok(args.includes('--max-fps=60'));
  assert.ok(args.includes('--video-codec=h265'));
  assert.ok(args.includes('--no-audio'));
  assert.ok(args.includes('--stay-awake'));
  assert.ok(args.includes('--keep-active'));
  assert.ok(args.includes('--turn-screen-off'));
  // Keeps MIUI/HyperOS from locking the phone 60 s after the screen is turned off.
  assert.ok(args.includes('--screen-off-timeout=1800'));
  assert.ok(args.includes('--new-display'));
  assert.ok(args.includes('--always-on-top'));
  assert.ok(args.includes('--fullscreen'));
  assert.ok(args.includes('--window-borderless'));
  assert.ok(args.includes('--record=C:\\tmp\\rec.mp4'));
});

test('buildScrcpyArgs omits defaults and native size', () => {
  const args = buildScrcpyArgs({
    serial: 'S', name: 'Phone',
    options: { maxSize: 0, bitrate: 8, maxFps: 60, codec: 'h264', audio: true, stayAwake: true, turnScreenOff: false, alwaysOnTop: false, fullscreen: false, borderless: false, record: false }
  });
  assert.ok(!args.some((a) => a.startsWith('--max-size')));
  assert.ok(!args.includes('--no-audio'));
  assert.ok(!args.includes('--video-codec=h264'));
  assert.ok(!args.includes('--turn-screen-off'));
  assert.ok(!args.some((a) => a.startsWith('--record')));
  assert.ok(args.includes('--stay-awake'));
});

test('buildScrcpyArgs supports view-only mode with --no-control', () => {
  const controlled = buildScrcpyArgs({ serial: 'S', name: 'Phone', options: {} });
  assert.ok(!controlled.includes('--no-control'));
  assert.ok(controlled.includes('--stay-awake'));
  const viewOnly = buildScrcpyArgs({ serial: 'S', name: 'Phone', options: { control: false, stayAwake: true, turnScreenOff: true } });
  assert.ok(viewOnly.includes('--no-control'));
  // scrcpy rejects --stay-awake / --turn-screen-off when control is disabled
  assert.ok(!viewOnly.includes('--stay-awake'));
  assert.ok(!viewOnly.includes('--keep-active'));
  assert.ok(!viewOnly.includes('--turn-screen-off'));
  assert.ok(!viewOnly.some((a) => a.startsWith('--screen-off-timeout')));
  assert.strictEqual(normalizeOptions({ control: false }).control, false);
  assert.strictEqual(normalizeOptions({ control: 'no' }).control, true);
  assert.strictEqual(normalizeOptions({}).control, true);
});

test('input mode: UHID flags bypass the MIUI/HyperOS INJECT_EVENTS restriction', () => {
  const uhid = buildScrcpyArgs({ serial: 'S', name: 'Phone', options: { inputMode: 'uhid' } });
  assert.ok(uhid.includes('--keyboard=uhid'));
  assert.ok(uhid.includes('--mouse=uhid'));
  // Side buttons (4th/5th click) must never reach the phone: HyperOS turns a held
  // mouse BACK button into a KEYCODE_BACK repeat storm, which made the wheel look
  // like "return" in the Legado reader. The helper maps them itself.
  assert.ok(uhid.includes('--mouse-bind=++--:++--'));
  const sdk = buildScrcpyArgs({ serial: 'S', name: 'Phone', options: { inputMode: 'sdk' } });
  assert.ok(sdk.includes('--keyboard=sdk'));
  assert.ok(sdk.includes('--mouse=sdk'));
  assert.ok(sdk.includes('--mouse-bind=bh--:++--'));
  // 'auto' is resolved per-device in MirrorManager.start; raw args keep scrcpy defaults.
  const auto = buildScrcpyArgs({ serial: 'S', name: 'Phone', options: {} });
  assert.ok(!auto.some((a) => a.startsWith('--keyboard')));
  assert.ok(!auto.some((a) => a.startsWith('--mouse')));
  const viewOnly = buildScrcpyArgs({ serial: 'S', name: 'Phone', options: { control: false, inputMode: 'uhid' } });
  assert.ok(viewOnly.includes('--no-control'));
  assert.ok(!viewOnly.some((a) => a.startsWith('--keyboard')));
  assert.ok(!viewOnly.some((a) => a.startsWith('--mouse')));
  assert.ok(!viewOnly.some((a) => a.startsWith('--mouse-bind')));

  assert.strictEqual(resolveInputMode('auto', { sdk: 35, manufacturer: 'Xiaomi', brand: 'Redmi' }), 'uhid');
  assert.strictEqual(resolveInputMode('auto', { sdk: 34, manufacturer: 'Xiaomi', brand: 'Xiaomi' }), 'uhid');
  assert.strictEqual(resolveInputMode('auto', { sdk: 34, manufacturer: 'POCO', brand: 'POCO' }), 'uhid');
  assert.strictEqual(resolveInputMode('auto', { sdk: 34, manufacturer: 'OPPO', brand: 'OPPO' }), 'sdk');
  assert.strictEqual(resolveInputMode('auto', { sdk: 27, manufacturer: 'Xiaomi', brand: 'Xiaomi' }), 'sdk');
  assert.strictEqual(resolveInputMode('auto', {}), 'sdk');
  assert.strictEqual(resolveInputMode('sdk', { sdk: 35, manufacturer: 'Xiaomi', brand: 'Redmi' }), 'sdk');
  assert.strictEqual(resolveInputMode('uhid', { sdk: 34, manufacturer: 'OPPO', brand: 'OPPO' }), 'uhid');
  assert.strictEqual(normalizeOptions({ inputMode: 'uhid' }).inputMode, 'uhid');
  assert.strictEqual(normalizeOptions({ inputMode: 'evil' }).inputMode, 'auto');
});

test('normalizeOptions rejects unknown values and non-boolean flags', () => {
  const opts = normalizeOptions({ maxSize: 9999, bitrate: 8, maxFps: 60, codec: 'evil', audio: 'yes', record: true, alwaysOnTop: 1, fullscreen: true });
  assert.strictEqual(opts.maxSize, 1080);
  assert.strictEqual(opts.codec, 'h264');
  assert.strictEqual(opts.audio, true);
  assert.strictEqual(opts.record, true);
  assert.strictEqual(opts.alwaysOnTop, false);
  assert.strictEqual(opts.fullscreen, true);
});

test('sanitize helpers keep filenames and titles safe', () => {
  assert.strictEqual(sanitizeFilePart('Xiaomi 14 / Pro?'), 'Xiaomi_14_Pro');
  assert.ok(sanitizeName('  a\u0000b\n c  ').length > 0);
  assert.ok(!sanitizeName('a/b\\c:d').includes('/'));
  assert.match(stamp(new Date(2026, 11, 18, 9, 5, 7)), /^20261218_090507$/);
});

test('diagnoseScrcpy maps common failures to helpful Chinese guidance', () => {
  assert.ok(diagnoseScrcpy('ERROR: Could not find any ADB device', 1, false).includes('找不到设备'));
  assert.ok(diagnoseScrcpy('ERROR: Device unauthorized', 1, false).includes('授权'));
  assert.ok(diagnoseScrcpy('java.lang.SecurityException: Injecting input events requires INJECT_EVENTS permission', 1, false).includes('USB 调试（安全设置）'));
  assert.ok(diagnoseScrcpy('java.lang.SecurityException: Injecting input events requires INJECT_EVENTS permission', 1, false).includes('虚拟键鼠'));
  assert.ok(diagnoseScrcpy('ERROR: Encoding error', 1, false).includes('H.264'));
  assert.strictEqual(diagnoseScrcpy('anything', 1, true), '');
  assert.ok(diagnoseScrcpy('ERROR: something odd happened', 1, false).includes('something odd happened'));
});

test('side buttons only react to mirror window titles', () => {
  assert.strictEqual(isMirrorTitle('映屏 · 红米 K80 Ultra'), true);
  assert.strictEqual(isMirrorTitle('映屏 InMirror'), false);
  assert.strictEqual(isMirrorTitle('映屏 · '), true);
  assert.strictEqual(isMirrorTitle('Notepad'), false);
  assert.strictEqual(isMirrorTitle(''), false);
  assert.strictEqual(isMirrorTitle(null), false);
});

test('mapInstallFailure explains vendor install restrictions', () => {
  assert.ok(mapInstallFailure('Failure [INSTALL_FAILED_USER_RESTRICTED]').includes('USB 安装'));
  assert.ok(mapInstallFailure('Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE]').includes('卸载'));
  assert.ok(mapInstallFailure('Failure [INSTALL_FAILED_VERSION_DOWNGRADE]').includes('版本降级'));
  assert.strictEqual(mapInstallFailure('Success'), '');
});

test('mapPairFailure distinguishes bad code, wrong port and unreachable pairing address', () => {
  assert.ok(mapPairFailure('Failed: Wrong password or connection was dropped.').includes('配对码不正确'));
  const fault = mapPairFailure("error: protocol fault (couldn't read status message): No error");
  assert.ok(fault.includes('配对端口无效'));
  assert.ok(fault.includes('使用配对码配对设备'));
  assert.ok(fault.includes('5555'));
  const unreachable = mapPairFailure('Failed: Unable to start pairing client.');
  assert.ok(unreachable.includes('无法连接到该配对地址'));
  assert.ok(unreachable.includes('手机开热点'));
  assert.strictEqual(mapPairFailure('something else'), '');
});

test('SettingsStore sanitizes, merges, persists and computes effective paths', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inmirror-test-'));
  try {
    const store = new SettingsStore(tmp, 'C:\\Users\\Test\\Downloads');
    assert.strictEqual(store.get().theme, 'light');
    assert.strictEqual(store.get().mirror.control, true);
    assert.strictEqual(store.get().mirror.inputMode, 'auto');
    assert.ok(!('newDisplay' in store.get().mirror));
    assert.strictEqual(store.effectivePaths().downloadDir, 'C:\\Users\\Test\\Downloads\\InMirror');
    assert.ok(store.effectivePaths().screenshotDir.endsWith('Screenshots'));
    const updated = store.update({ theme: 'neon', mirror: { maxSize: 720, bitrate: 4, maxFps: 30, audio: false, codec: 'h265', alwaysOnTop: true, control: false, inputMode: 'uhid' } });
    assert.strictEqual(updated.mirror.inputMode, 'uhid');
    assert.strictEqual(updated.theme, 'light');
    assert.strictEqual(updated.mirror.maxSize, 720);
    assert.strictEqual(updated.mirror.bitrate, 4);
    assert.strictEqual(updated.mirror.audio, false);
    assert.strictEqual(updated.mirror.codec, 'h265');
    assert.strictEqual(updated.mirror.alwaysOnTop, true);
    assert.strictEqual(updated.mirror.control, false);
    store.update({ downloadDir: 'D:\\Files', mirror: { maxSize: 12345, inputMode: 'evil' } });
    assert.strictEqual(store.get().mirror.maxSize, 720);
    assert.strictEqual(store.get().mirror.inputMode, 'uhid');
    assert.strictEqual(store.effectivePaths().downloadDir, 'D:\\Files');
    const reloaded = new SettingsStore(tmp, 'C:\\Users\\Test\\Downloads');
    assert.strictEqual(reloaded.get().mirror.audio, false);
    assert.strictEqual(reloaded.get().downloadDir, 'D:\\Files');
    // A stale `newDisplay: true` left by an earlier build must be dropped: the
    // experimental virtual display shows a blank launcher on MIUI/HyperOS.
    fs.writeFileSync(path.join(tmp, 'settings.json'), JSON.stringify({ mirror: { newDisplay: true, audio: true } }));
    const legacy = new SettingsStore(tmp, 'C:\\Users\\Test\\Downloads');
    assert.ok(!('newDisplay' in legacy.get().mirror));
    assert.strictEqual(legacy.get().mirror.audio, true);
    legacy.update({ mirror: { newDisplay: true, stayAwake: false } });
    assert.ok(!('newDisplay' in legacy.get().mirror));
    assert.strictEqual(legacy.get().mirror.stayAwake, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('mirror mouse mappings: store sanitizes wheel/side actions and rejects unknown values', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inmirror-map-'));
  try {
    const store = new SettingsStore(tmp, 'C:////Users////Test////Downloads');
    const def = store.get().mirror;
    assert.strictEqual(def.wheelUp, 'scroll-up');
    assert.strictEqual(def.wheelDown, 'scroll-down');
    assert.strictEqual(def.side1, 'toggle-capture');
    assert.strictEqual(def.side2, 'screen-toggle');
    const updated = store.update({ mirror: { wheelUp: 'space', wheelDown: 'off', side1: 'back', side2: 'wheel-down' } });
    assert.strictEqual(updated.mirror.wheelUp, 'space');
    assert.strictEqual(updated.mirror.wheelDown, 'off');
    assert.strictEqual(updated.mirror.side1, 'back');
    assert.strictEqual(updated.mirror.side2, 'wheel-down');
    const bad = store.update({ mirror: { wheelUp: 'hack', side2: 123 } });
    assert.strictEqual(bad.mirror.wheelUp, 'space');
    assert.strictEqual(bad.mirror.side2, 'wheel-down');
    store.resetMirror();
    assert.strictEqual(store.get().mirror.wheelUp, 'scroll-up');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('mirror mouse mappings: every wheel/side action has an implementation and config merges defaults', () => {
  const special = new Set(['scroll-up', 'scroll-down', 'off', 'toggle-capture', 'screen-toggle', 'none', 'click', 'wheel-up', 'wheel-down']);
  for (const a of [...WHEEL_ACTIONS, ...SIDE_ACTIONS]) {
    assert.ok(special.has(a) || ACTION_KEYS[a] || ACTION_SHORTCUTS[a], 'missing action: ' + a);
  }
  assert.strictEqual(DEFAULT_ACTION_CONFIG.side1, 'toggle-capture');
  const sb = new SideButtons({ getConfig: () => ({ wheelUp: 'space', side1: 'none' }) });
  const cfg = sb.config();
  assert.strictEqual(cfg.wheelUp, 'space');
  assert.strictEqual(cfg.wheelDown, 'scroll-down');
  assert.strictEqual(cfg.side1, 'none');
  assert.strictEqual(cfg.side2, 'screen-toggle');
  assert.strictEqual(cfg.uhid, true);
});

test('auto mirror: unique window titles let each phone be addressed separately', () => {
  const used = new Set();
  const first = uniqueDisplayName('REDMI K80 Ultra', used);
  assert.strictEqual(first, 'REDMI K80 Ultra');
  used.add('映屏 · ' + first);
  const second = uniqueDisplayName('REDMI K80 Ultra', used);
  assert.strictEqual(second, 'REDMI K80 Ultra (2)');
  used.add('映屏 · ' + second);
  const third = uniqueDisplayName('REDMI K80 Ultra', used);
  assert.strictEqual(third, 'REDMI K80 Ultra (3)');
  assert.strictEqual(uniqueDisplayName('Pixel 9', used), 'Pixel 9');
  // sanitised like the real window title
  assert.strictEqual(uniqueDisplayName('  A/B  ', new Set()), 'A B');
  const args = buildScrcpyArgs({ serial: 'S1', name: second, options: {} });
  assert.strictEqual(args[2], '--window-title=映屏 · REDMI K80 Ultra (2)');
});

test('auto mirror: side-button screen toggle follows the foreground mirror window', () => {
  const sessions = [
    { serial: 'AAA', name: 'REDMI K80 Ultra', title: '映屏 · REDMI K80 Ultra' },
    { serial: 'BBB', name: 'REDMI K80 Ultra', title: '映屏 · REDMI K80 Ultra (2)' }
  ];
  assert.strictEqual(pickForegroundSession(sessions, '映屏 · REDMI K80 Ultra').serial, 'AAA');
  assert.strictEqual(pickForegroundSession(sessions, '映屏 · REDMI K80 Ultra (2)').serial, 'BBB');
  // legacy session without a stored title still matches by name
  const legacy = [{ serial: 'OLD', name: 'Pixel 9' }];
  assert.strictEqual(pickForegroundSession(legacy, '映屏 · Pixel 9').serial, 'OLD');
  // unknown foreground window falls back to the first session
  assert.strictEqual(pickForegroundSession(sessions, 'WorkBuddy AI').serial, 'AAA');
  assert.strictEqual(pickForegroundSession(sessions, '').serial, 'AAA');
  assert.strictEqual(pickForegroundSession([], '映屏 · X'), null);
});

test('auto mirror: picks newly connected phones once and keeps one window per phone', () => {
  const devices = [
    { serial: 'USB1', name: 'Phone A', connection: 'usb', online: true, wifiIp: '192.168.1.10' },
    { serial: '192.168.1.10:5555', name: 'Phone A', connection: 'wireless', online: true },
    { serial: 'USB2', name: 'Phone B', connection: 'usb', online: true, wifiIp: '192.168.1.11' },
    { serial: 'OFF1', name: 'Phone C', connection: 'usb', online: false, state: 'unauthorized' }
  ];
  // nothing mirrored yet: both online phones are picked, the unauthorised one waits
  let picked = pickAutoMirrorDevices(devices, [], new Set(), true);
  assert.deepStrictEqual(picked.map((d) => d.serial), ['USB1', '192.168.1.10:5555', 'USB2']);
  // Phone A already mirrored over USB -> its wireless endpoint must not open a 2nd window
  picked = pickAutoMirrorDevices(devices, [{ serial: 'USB1', connection: 'usb' }], new Set(), true);
  assert.deepStrictEqual(picked.map((d) => d.serial), ['USB2']);
  // Phone B already mirrored wirelessly -> its USB entry must not open a 2nd window
  picked = pickAutoMirrorDevices(devices, [{ serial: '192.168.1.11:5555', connection: 'wireless' }], new Set(), true);
  assert.deepStrictEqual(picked.map((d) => d.serial), ['USB1', '192.168.1.10:5555']);
  // suppressed serials (user stopped / closed the window) are skipped
  picked = pickAutoMirrorDevices(devices, [], new Set(['USB1', '192.168.1.10:5555']), true);
  assert.deepStrictEqual(picked.map((d) => d.serial), ['USB2']);
  // feature switched off
  assert.deepStrictEqual(pickAutoMirrorDevices(devices, [], new Set(), false), []);
  // two identical models are both picked (different serials)
  picked = pickAutoMirrorDevices([
    { serial: 'X1', name: 'REDMI K80 Ultra', connection: 'usb', online: true },
    { serial: 'X2', name: 'REDMI K80 Ultra', connection: 'usb', online: true }
  ], [{ serial: 'X1', connection: 'usb' }], new Set(), true);
  assert.deepStrictEqual(picked.map((d) => d.serial), ['X2']);
});

test('auto mirror: setting defaults on, persists false and resets to on', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inmirror-auto-'));
  try {
    const store = new SettingsStore(tmp, 'C:\\Users\\Test\\Downloads');
    assert.strictEqual(store.get().mirror.autoMirror, true);
    const off = store.update({ mirror: { autoMirror: false } });
    assert.strictEqual(off.mirror.autoMirror, false);
    const reloaded = new SettingsStore(tmp, 'C:\\Users\\Test\\Downloads');
    assert.strictEqual(reloaded.get().mirror.autoMirror, false);
    assert.strictEqual(reloaded.update({ mirror: { autoMirror: 'yes' } }).mirror.autoMirror, false);
    assert.strictEqual(reloaded.resetMirror().mirror.autoMirror, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('parseInetInterfaces reads multi-line and one-line ip addr output', () => {
  const multi = [
    '1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 qdisc noqueue state UNKNOWN group default qlen 1000',
    '    inet 127.0.0.1/8 scope host lo',
    '       valid_lft forever preferred_lft forever',
    '6: wlan0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP group default qlen 3000',
    '    inet 192.168.1.36/24 brd 192.168.1.255 scope global wlan0',
    '24: swlan0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP group default qlen 3000',
    '    inet 192.168.43.1/24 brd 192.168.43.255 scope global swlan0',
    '27: rmnet_data0: <UP,LOWER_UP> mtu 1500 qdisc noqueue state UNKNOWN group default qlen 1000',
    '    inet 10.42.18.7/30 scope global rmnet_data0'
  ].join('\n');
  const list = parseInetInterfaces(multi);
  assert.deepStrictEqual(list.map((x) => [x.iface, x.ip]), [
    ['lo', '127.0.0.1'],
    ['wlan0', '192.168.1.36'],
    ['swlan0', '192.168.43.1'],
    ['rmnet_data0', '10.42.18.7']
  ]);
  const single = '6: wlan0    inet 192.168.43.1/24 brd 192.168.43.255 scope global wlan0\\       valid_lft forever';
  assert.deepStrictEqual(parseInetInterfaces(single), [{ iface: 'wlan0', ip: '192.168.43.1', prefix: 24 }]);
  assert.deepStrictEqual(parseInetInterfaces(''), []);
});

test('pickHotspotIp prefers dedicated SoftAP interfaces and falls back to a wlan0 gateway address', () => {
  const both = [
    { iface: 'lo', ip: '127.0.0.1' },
    { iface: 'wlan0', ip: '192.168.1.36' },
    { iface: 'swlan0', ip: '192.168.43.1' }
  ];
  assert.deepStrictEqual(pickHotspotIp(both), { ip: '192.168.43.1', iface: 'swlan0' });
  const shared = [{ iface: 'wlan0', ip: '192.168.43.1' }];
  assert.deepStrictEqual(pickHotspotIp(shared), { ip: '192.168.43.1', iface: 'wlan0' });
  const stationOnly = [{ iface: 'wlan0', ip: '192.168.1.36' }, { iface: 'rmnet_data0', ip: '10.0.0.5' }];
  assert.deepStrictEqual(pickHotspotIp(stationOnly), { ip: '', iface: '' });
});

test('parseGatewayRoutes understands Windows, Linux and macOS default routes', () => {
  const win = [
    '===========================================================================',
    'IPv4 Route Table',
    '===========================================================================',
    'Active Routes:',
    'Network Destination        Netmask          Gateway       Interface  Metric',
    '          0.0.0.0          0.0.0.0     192.168.43.1     192.168.43.27     50',
    '          0.0.0.0          0.0.0.0       10.0.0.1         10.0.0.8        25',
    '        127.0.0.0        255.0.0.0         On-link         127.0.0.1    331'
  ].join('\r\n');
  assert.deepStrictEqual(parseGatewayRoutes(win, 'win32'), [
    { gateway: '10.0.0.1', iface: '10.0.0.8', metric: 25 },
    { gateway: '192.168.43.1', iface: '192.168.43.27', metric: 50 }
  ]);
  const linux = 'default via 192.168.43.1 dev wlan0 proto dhcp src 192.168.43.27 metric 600\n192.168.43.0/24 dev wlan0 proto kernel scope link src 192.168.43.27';
  assert.deepStrictEqual(parseGatewayRoutes(linux, 'linux'), [{ gateway: '192.168.43.1', iface: 'wlan0', metric: 600 }]);
  const mac = 'default            192.168.43.1        UGScg            en0\ndefault            10.0.0.1            UGScIg           utun3';
  assert.deepStrictEqual(parseGatewayRoutes(mac, 'darwin'), [
    { gateway: '192.168.43.1', iface: 'en0', metric: 0 },
    { gateway: '10.0.0.1', iface: 'utun3', metric: 0 }
  ]);
  assert.deepStrictEqual(parseGatewayRoutes('', 'win32'), []);
});

test('isPrivateIp and classifyHotspotGateway cover RFC1918 and known hotspot gateways', () => {
  assert.strictEqual(isPrivateIp('192.168.43.1'), true);
  assert.strictEqual(isPrivateIp('10.1.2.3'), true);
  assert.strictEqual(isPrivateIp('172.20.10.1'), true);
  assert.strictEqual(isPrivateIp('172.32.0.1'), false);
  assert.strictEqual(isPrivateIp('8.8.8.8'), false);
  assert.strictEqual(classifyHotspotGateway('192.168.43.1').known, true);
  assert.strictEqual(classifyHotspotGateway('192.168.1.1').known, false);
});

test('resolveHotspot detects phone hotspots from gateway, SoftAP interface and gateway fallback', () => {
  const phoneOnHotspot = [
    { iface: 'wlan0', ip: '192.168.1.36' },
    { iface: 'swlan0', ip: '192.168.43.1' }
  ];
  const matched = resolveHotspot({
    phoneIfaces: phoneOnHotspot,
    pcIps: ['192.168.43.27'],
    gateways: [{ gateway: '192.168.43.1', iface: '192.168.43.27', metric: 50 }]
  });
  assert.strictEqual(matched.detected, true);
  assert.strictEqual(matched.ip, '192.168.43.1');
  assert.strictEqual(matched.source, 'phone-gateway');

  const ifaceOnly = resolveHotspot({ phoneIfaces: [{ iface: 'swlan0', ip: '192.168.43.1' }], pcIps: ['192.168.43.27'], gateways: [] });
  assert.strictEqual(ifaceOnly.detected, true);
  assert.strictEqual(ifaceOnly.source, 'phone-interface');

  const pcElsewhere = resolveHotspot({ phoneIfaces: [{ iface: 'swlan0', ip: '192.168.43.1' }], pcIps: ['192.168.1.50'], gateways: [{ gateway: '192.168.1.1', iface: '192.168.1.50', metric: 25 }] });
  assert.strictEqual(pcElsewhere.detected, false);
  assert.strictEqual(pcElsewhere.phoneHotspot.ip, '192.168.43.1');
  assert.ok(pcElsewhere.reason.includes('不在该热点网络'));

  const noUsbKnown = resolveHotspot({ phoneIfaces: [], pcIps: ['192.168.43.27'], gateways: [{ gateway: '192.168.43.1', iface: '192.168.43.27', metric: 50 }] });
  assert.strictEqual(noUsbKnown.detected, true);
  assert.strictEqual(noUsbKnown.source, 'gateway');

  const noUsbRouter = resolveHotspot({ phoneIfaces: [], pcIps: ['192.168.1.50'], gateways: [{ gateway: '192.168.1.1', iface: '192.168.1.50', metric: 25 }] });
  assert.strictEqual(noUsbRouter.detected, false);
  assert.strictEqual(noUsbRouter.candidate, '192.168.1.1');

  const offline = resolveHotspot({ phoneIfaces: [], pcIps: [], gateways: [] });
  assert.strictEqual(offline.detected, false);
  assert.strictEqual(offline.source, 'none');
});

test('wifi SSID hints identify phone hotspots whose gateway is not a well-known address', () => {
  const netsh = [
    '',
    '系统上有 1 个接口:',
    '',
    '    名称                   : WLAN',
    '    描述                   : Intel(R) Wi-Fi 6 AX201 160MHz',
    '    物理地址               : 00:11:22:33:44:55',
    '    状态                   : 已连接',
    '    SSID                   : REDMI K80 Ultra',
    '    BSSID                  : 56:55:eb:a8:60:d3',
    '    网络类型               : 基础结构'
  ].join('\r\n');
  assert.strictEqual(parseWifiSsid(netsh), 'REDMI K80 Ultra');
  assert.strictEqual(parseWifiSsid('    状态                   : 已断开连接'), '');
  assert.strictEqual(classifyHotspotSsid('REDMI K80 Ultra').known, true);
  assert.strictEqual(classifyHotspotSsid('AndroidAP_1234').known, true);
  assert.strictEqual(classifyHotspotSsid('TP-LINK_5G').known, false);
  assert.strictEqual(classifyHotspotSsid('').known, false);

  const redmi = resolveHotspot({
    phoneIfaces: [],
    pcIps: ['192.168.206.150'],
    gateways: [{ gateway: '192.168.206.211', iface: '192.168.206.150', metric: 35 }],
    wifiSsid: 'REDMI K80 Ultra'
  });
  assert.strictEqual(redmi.detected, true);
  assert.strictEqual(redmi.ip, '192.168.206.211');
  assert.strictEqual(redmi.source, 'wifi-ssid');
  assert.ok(redmi.reason.includes('REDMI K80 Ultra'));

  const router = resolveHotspot({
    phoneIfaces: [],
    pcIps: ['192.168.1.50'],
    gateways: [{ gateway: '192.168.1.1', iface: '192.168.1.50', metric: 25 }],
    wifiSsid: 'TP-LINK_5G'
  });
  assert.strictEqual(router.detected, false);
  assert.strictEqual(router.candidate, '192.168.1.1');
});

test('Logger keeps a bounded ring buffer and emits entries', () => {
  const logger = new Logger(3);
  const seen = [];
  logger.on('entry', (e) => seen.push(e));
  logger.info('one');
  logger.success('two');
  logger.warn('three');
  logger.error('four', 'detail');
  assert.strictEqual(logger.list().length, 3);
  assert.strictEqual(logger.list()[0].message, 'two');
  assert.strictEqual(seen.length, 4);
  assert.strictEqual(seen[3].detail, 'detail');
  logger.clear();
  assert.strictEqual(logger.list().length, 0);
});

test('push fallback triggers for non-ASCII names or "couldn\'t create file" errors', () => {
  assert.strictEqual(shouldRetryPushWithAsciiName('番茄小说-映屏自建.json', ''), true);
  assert.strictEqual(shouldRetryPushWithAsciiName('report.txt', ''), false);
  assert.strictEqual(
    shouldRetryPushWithAsciiName('report.txt', "adb: error: failed to copy 'x' to '/sdcard/a': remote couldn't create file: Operation not permitted"),
    true
  );
  assert.strictEqual(shouldRetryPushWithAsciiName('report.txt', 'adb: error: device offline'), false);
});

test('shellQuote wraps paths and escapes single quotes for adb shell mv', () => {
  assert.strictEqual(shellQuote('/sdcard/Download/InMirror/番茄小说.json'), "'/sdcard/Download/InMirror/番茄小说.json'");
  assert.strictEqual(shellQuote("a'b"), "'a'\\''b'");
  assert.strictEqual(shellQuote('/sdcard/x y.tmp'), "'/sdcard/x y.tmp'");
});

(async () => {
  const calls = [];
  const svc = new AdbService({ resolve: () => ({ adbPath: 'adb' }) }, null);
  svc.run = async (args) => {
    calls.push(args);
    const target = /\/$/.test(args[2]) ? args[2] + path.basename(args[1]) : args[2];
    if (args[0] === 'push' && /[^\x20-\x7e]/.test(target)) {
      const err = new Error('Command failed');
      err.stderr = "adb: error: failed to copy 'x' to '/sdcard/Download/InMirror/番茄': remote couldn't create file: Operation not permitted";
      throw err;
    }
    return { stdout: '', stderr: '' };
  };
  svc.shell = async (serial, command) => {
    calls.push(['shell', command]);
    return '';
  };
  try {
    const res = await svc.push('S1', 'D:/x/番茄小说-映屏自建.json', '/sdcard/Download/InMirror/');
    assert.strictEqual(res.ok, true);
    const pushTmp = calls.find((c) => c[0] === 'push' && /\.tmp$/.test(c[2]));
    assert.ok(pushTmp, 'expected fallback push to an ASCII .tmp name');
    assert.ok(/^\/sdcard\/Download\/InMirror\/\.inmirror_[a-z0-9_]+\.tmp$/.test(pushTmp[2]));
    const mv = calls.find((c) => c[0] === 'shell' && /^mv -f /.test(c[1]));
    assert.ok(mv, 'expected shell mv to the original name');
    assert.ok(mv[1].includes("'/sdcard/Download/InMirror/番茄小说-映屏自建.json'"));
    passed += 1;
    console.log('  ok  AdbService.push retries with an ASCII temp name then mv for Chinese filenames');
    console.log(`\n${passed} tests passed.`);
  } catch (err) {
    console.error('FAIL  AdbService.push retries with an ASCII temp name then mv for Chinese filenames');
    console.error(err);
    process.exit(1);
  }
})();
