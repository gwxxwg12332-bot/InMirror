'use strict';

/** Verifies the mirror-window wheel / side-button mapping logic in SideButtons. */

const { SideButtons } = require('../src/main/sidebuttons');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const events = [];
  const sb = new SideButtons({
    getConfig: () => ({ wheelUp: 'scroll-up', wheelDown: 'scroll-down', side1: 'toggle-capture', side2: 'screen-toggle', uhid: true })
  });
  sb.api = {
    koffi: { decode: () => sb.__info },
    CallNextHookEx: () => 'NEXT',
    keybd_event: (vk, scan, flags) => events.push(['key', vk, scan, flags]),
    mouse_event: (flags, dx, dy, data) => events.push(['mouse', flags, data | 0]),
    MSLLHOOKSTRUCT: {}
  };
  sb.foregroundTitle = () => '映屏 · REDMI K80 Ultra';
  const WM_MOUSEWHEEL = 0x020a;
  const WM_XBUTTONDOWN = 0x020b;
  const WM_XBUTTONUP = 0x020c;
  const wheel = (delta, injected) => {
    sb.__info = { mouseData: (delta << 16) >>> 0, flags: injected ? 1 : 0 };
    return sb.onMouse(0, WM_MOUSEWHEEL, 1);
  };
  const side = (btn) => {
    sb.__info = { mouseData: (btn << 16) >>> 0, flags: 0 };
    return sb.onMouse(0, WM_XBUTTONDOWN, 1);
  };

  console.log('PASS_THROUGH_UP', wheel(120, false));
  console.log('PASS_THROUGH_DOWN', wheel(-120, false));
  console.log('INJECTED_PASS', wheel(120, true));
  sb.foregroundTitle = () => '其他窗口';
  console.log('OTHER_WINDOW_PASS', wheel(120, false));
  sb.foregroundTitle = () => '映屏 · REDMI K80 Ultra';

  // invert: wheelUp -> scroll-down
  let cfg = { wheelUp: 'scroll-down', wheelDown: 'scroll-up', side1: 'toggle-capture', side2: 'screen-toggle', uhid: true };
  sb.getConfig = () => cfg;
  events.length = 0;
  const r1 = wheel(120, false);
  await sleep(20);
  console.log('INVERT_UP', JSON.stringify({ ret: r1, events: events.slice() }));

  // wheel up -> space key tap
  cfg = { wheelUp: 'space', wheelDown: 'off', side1: 'toggle-capture', side2: 'screen-toggle', uhid: true };
  events.length = 0;
  const r2 = wheel(120, false);
  const r3 = wheel(-120, false);
  await sleep(160);
  console.log('MAP_SPACE_OFF', JSON.stringify({ upRet: r2, downRet: r3, events: events.slice() }));

  // wheel down -> mouse left click
  cfg = { wheelUp: 'off', wheelDown: 'click', side1: 'toggle-capture', side2: 'screen-toggle', uhid: true };
  events.length = 0;
  wheel(-120, false);
  await sleep(90);
  console.log('MAP_CLICK', JSON.stringify(events.slice()));

  // side button: default toggle-capture / screen-toggle
  let captured = 0;
  let screenToggles = 0;
  sb.triggerCapture = () => { captured += 1; };
  sb.triggerScreenToggle = () => { screenToggles += 1; };
  cfg = { wheelUp: 'scroll-up', wheelDown: 'scroll-down', side1: 'toggle-capture', side2: 'screen-toggle', uhid: true };
  side(1); side(2);
  console.log('SIDE_DEFAULT', JSON.stringify({ captured, screenToggles }));

  // side button remapped: side1 -> back (Alt+B), side2 -> wheel-down
  cfg = { wheelUp: 'scroll-up', wheelDown: 'scroll-down', side1: 'back', side2: 'wheel-down', uhid: true };
  events.length = 0;
  side(1);
  side(2);
  console.log('SIDE_UP_RET', side(1));
  await sleep(160);
  console.log('SIDE_REMAP', JSON.stringify(events.slice()));

  sb.stop();
})().catch((err) => { console.error('QA_ERR', err && err.stack ? err.stack : err); process.exit(1); });
