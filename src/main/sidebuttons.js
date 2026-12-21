'use strict';

/**
 * Mouse side-button helper for UHID mirroring on Windows.
 *
 * scrcpy's UHID mouse mode captures the computer mouse (relative mouse mode) so
 * the cursor stays inside the mirror window. scrcpy itself releases / re-captures
 * the mouse on a tap of Left Alt (or LSuper), but the toggle is driven by SDL key
 * events and occasionally misses a tap (especially when the key is injected with
 * no scan code), and once released a stray click inside the mirror window makes
 * scrcpy capture the mouse again.
 *
 * This module installs a low-level mouse hook (WH_MOUSE_LL) in the Electron main
 * process and, only while a mirror window ("映屏 · ...") is in the foreground:
 *   - side button 1 (XBUTTON1 / "Back")    -> switch the mouse between phone and computer
 *   - side button 2 (XBUTTON2 / "Forward") -> toggle the phone screen:
 *         screen on  -> Alt+O        (scrcpy shortcut: turn screen off)
 *         screen off -> Alt+Shift+O  (scrcpy shortcut: turn screen on)
 * Both clicks are swallowed so they are not forwarded to the phone.
 *
 * The side-button switch is state-aware instead of blind: while scrcpy captures
 * the mouse it hides the cursor (GetCursorInfo), so the helper knows which side
 * currently owns the mouse, sends a Left-Alt tap with a real scan code, verifies
 * that the state actually flipped, retries with different key profiles when the
 * tap was missed, and finally falls back to a deterministic method (click inside
 * the mirror window to capture, or focus the InMirror main window to release).
 */

const MIRROR_TITLE_PREFIX = '映屏 · ';
const WH_MOUSE_LL = 14;
const WM_XBUTTONDOWN = 0x020b;
const WM_XBUTTONUP = 0x020c;
const WM_MOUSEWHEEL = 0x020a;
const LLMHF_INJECTED = 0x0001;
const VK_SHIFT = 0x10;
const VK_MENU = 0x12;
const VK_LMENU = 0xa4;
const VK_O = 0x4f;
const KEYEVENTF_KEYUP = 0x0002;
const KEYEVENTF_EXTENDEDKEY = 0x0001;
const CURSOR_SHOWING = 0x0001;
const MOUSEEVENTF_LEFTDOWN = 0x0002;
const MOUSEEVENTF_LEFTUP = 0x0004;
const MOUSEEVENTF_WHEEL = 0x0800;
const SCAN_ALT = 0x38;
const SCAN_SHIFT = 0x2a;
const SCAN_O = 0x18;
const TAP_DELAY_MS = 40;
const DEBOUNCE_MS = 280;
const SCREEN_QUERY_TIMEOUT_MS = 900;
// After the wanted state is reached, watch for a moment: a duplicated Alt key-up
// (or a racing SDL event) can silently flip the capture back a few hundred ms later.
const GUARD_MS = 450;
const MAX_ATTEMPTS = 6;

// Key taps that can be mapped to the mouse wheel / side buttons.
const ACTION_KEYS = {
  space: { vk: 0x20, scan: 0x39 },
  enter: { vk: 0x0d, scan: 0x1c },
  esc: { vk: 0x1b, scan: 0x01 },
  tab: { vk: 0x09, scan: 0x0f },
  f: { vk: 0x46, scan: 0x21 },
  left: { vk: 0x25, scan: 0x4b, ext: true },
  up: { vk: 0x26, scan: 0x48, ext: true },
  right: { vk: 0x27, scan: 0x4d, ext: true },
  down: { vk: 0x28, scan: 0x50, ext: true },
  pageup: { vk: 0x21, scan: 0x49, ext: true },
  pagedown: { vk: 0x22, scan: 0x51, ext: true }
};
// scrcpy shortcuts (MOD = Left Alt): MOD+b BACK, MOD+h HOME, MOD+s APP_SWITCH.
const ACTION_SHORTCUTS = {
  back: { vk: 0x42, scan: 0x30 },
  home: { vk: 0x48, scan: 0x23 },
  appswitch: { vk: 0x53, scan: 0x1f }
};
const DEFAULT_ACTION_CONFIG = {
  wheelUp: 'scroll-up',
  wheelDown: 'scroll-down',
  side1: 'toggle-capture',
  side2: 'screen-toggle',
  uhid: true
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isMirrorTitle(title) {
  return typeof title === 'string' && title.startsWith(MIRROR_TITLE_PREFIX);
}

class SideButtons {
  constructor({ logger, isScreenOn, focusOtherWindow, getConfig } = {}) {
    this.logger = logger || null;
    // Async () => boolean | null: whether the mirrored phone screen is currently on.
    this.isScreenOn = typeof isScreenOn === 'function' ? isScreenOn : null;
    // Optional () => void: bring another window (the InMirror main window) to the
    // foreground so scrcpy receives FOCUS_LOST and releases the captured mouse.
    this.focusOtherWindow = typeof focusOtherWindow === 'function' ? focusOtherWindow : null;
    // Optional () => { wheelUp, wheelDown, side1, side2, uhid }: live mirror settings.
    this.getConfig = typeof getConfig === 'function' ? getConfig : null;
    this.screenAssumedOn = true;
    this.active = false;
    this.unavailable = false;
    this.busy = false;
    this.api = null;
    this.hook = null;
    this.proc = null;
    this.lastTriggerAt = 0;
    this.timers = new Set();
  }

  loadApi() {
    if (this.api) return this.api;
    if (process.platform !== 'win32') throw new Error('仅支持 Windows');
    // Loaded lazily so the app still starts on machines where the native module
    // cannot be loaded (the Left Alt shortcut keeps working without it).
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    const POINT = koffi.struct('POINT', { x: 'int32_t', y: 'int32_t' });
    const MSLLHOOKSTRUCT = koffi.struct('MSLLHOOKSTRUCT', {
      pt: POINT,
      mouseData: 'uint32_t',
      flags: 'uint32_t',
      time: 'uint32_t',
      dwExtraInfo: 'uintptr_t'
    });
    const LowLevelMouseProc = koffi.proto(
      'intptr_t __stdcall LowLevelMouseProc(int nCode, uintptr_t wParam, intptr_t lParam)'
    );
    this.api = {
      koffi,
      MSLLHOOKSTRUCT,
      LowLevelMouseProc,
      SetWindowsHookExW: user32.func(
        'void * __stdcall SetWindowsHookExW(int idHook, LowLevelMouseProc *lpfn, void *hmod, uint32_t dwThreadId)'
      ),
      UnhookWindowsHookEx: user32.func('int __stdcall UnhookWindowsHookEx(void *hhk)'),
      CallNextHookEx: user32.func(
        'intptr_t __stdcall CallNextHookEx(void *hhk, int nCode, uintptr_t wParam, intptr_t lParam)'
      ),
      GetForegroundWindow: user32.func('void * __stdcall GetForegroundWindow()'),
      GetWindowTextW: user32.func(
        'int __stdcall GetWindowTextW(void *hWnd, _Out_ uint16_t *lpString, int nMaxCount)'
      ),
      GetWindowRect: user32.func('int __stdcall GetWindowRect(void *hWnd, void *lpRect)'),
      GetCursorInfo: user32.func('int __stdcall GetCursorInfo(void *pci)'),
      SetCursorPos: user32.func('int __stdcall SetCursorPos(int X, int Y)'),
      mouse_event: user32.func(
        'void __stdcall mouse_event(uint32_t dwFlags, uint32_t dx, uint32_t dy, uint32_t dwData, uintptr_t dwExtraInfo)'
      ),
      keybd_event: user32.func(
        'void __stdcall keybd_event(uint8_t bVk, uint8_t bScan, uint32_t dwFlags, uintptr_t dwExtraInfo)'
      )
    };
    return this.api;
  }

  foregroundTitle() {
    try {
      const api = this.api;
      const hwnd = api.GetForegroundWindow();
      if (!hwnd) return '';
      const buf = Buffer.alloc(512);
      const len = api.GetWindowTextW(hwnd, buf, 256);
      if (!len || len < 0) return '';
      return buf.toString('utf16le', 0, len * 2);
    } catch (err) {
      return '';
    }
  }

  /**
   * scrcpy hides the cursor while it captures the mouse (relative mouse mode),
   * so CURSORINFO.flags tells us which side currently owns the mouse:
   *   true  -> scrcpy captured (mouse controls the phone)
   *   false -> released       (mouse controls the computer)
   *   null  -> unknown / API failure
   */
  isCaptured() {
    try {
      const api = this.api;
      if (!api) return null;
      const buf = Buffer.alloc(24); // CURSORINFO: cbSize, flags, hCursor, pt (x64)
      buf.writeUInt32LE(24, 0);
      if (!api.GetCursorInfo(buf)) return null;
      const flags = buf.readUInt32LE(4);
      return (flags & CURSOR_SHOWING) === 0;
    } catch (err) {
      return null;
    }
  }

  addTimer(fn, delay) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      fn();
    }, delay);
    this.timers.add(timer);
    return timer;
  }

  /** Live mirror settings: which actions the wheel and side buttons should trigger. */
  config() {
    let cfg = {};
    try {
      cfg = (this.getConfig && this.getConfig()) || {};
    } catch (err) {
      cfg = {};
    }
    const pick = (key) => (typeof cfg[key] === 'string' && cfg[key] ? cfg[key] : DEFAULT_ACTION_CONFIG[key]);
    return {
      wheelUp: pick('wheelUp'),
      wheelDown: pick('wheelDown'),
      side1: pick('side1'),
      side2: pick('side2'),
      uhid: cfg.uhid !== false
    };
  }

  /** Send a key tap (with optional held modifiers) using real scan codes. */
  scheduleTap(vk, scan, mods = [], baseDelay = TAP_DELAY_MS, ext = false) {
    const api = this.api;
    const extFlag = ext ? KEYEVENTF_EXTENDEDKEY : 0;
    const steps = [];
    let t = baseDelay;
    for (const mod of mods) {
      steps.push([t, mod.vk, mod.scan, 0]);
      t += 20;
    }
    steps.push([t, vk, scan, extFlag]);
    t += 35;
    steps.push([t, vk, scan, KEYEVENTF_KEYUP | extFlag]);
    t += 20;
    for (const mod of mods.slice().reverse()) {
      steps.push([t, mod.vk, mod.scan, KEYEVENTF_KEYUP]);
      t += 20;
    }
    for (const [delay, key, sc, flags] of steps) {
      this.addTimer(() => {
        try {
          api.keybd_event(key, sc, flags, 0);
        } catch (err) { /* ignore */ }
      }, delay);
    }
  }

  injectWheel(delta) {
    try {
      this.api.mouse_event(MOUSEEVENTF_WHEEL, 0, 0, delta >>> 0, 0);
    } catch (err) { /* ignore */ }
  }

  clickAtCursor() {
    try {
      this.api.mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0);
    } catch (err) { /* ignore */ }
    this.addTimer(() => {
      try { this.api.mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0); } catch (err) { /* ignore */ }
    }, 35);
  }

  /** Execute a mapped action (wheel notch / side button). */
  runAction(action, cfg) {
    if (!action || action === 'none' || action === 'off') return;
    if (action === 'toggle-capture') {
      if (!cfg || cfg.uhid !== false) this.triggerCapture();
      return;
    }
    if (action === 'screen-toggle') { this.triggerScreenToggle(); return; }
    if (action === 'click') { this.clickAtCursor(); return; }
    if (action === 'wheel-up') { this.injectWheel(120); return; }
    if (action === 'wheel-down') { this.injectWheel(-120); return; }
    if (ACTION_SHORTCUTS[action]) {
      const k = ACTION_SHORTCUTS[action];
      this.scheduleTap(k.vk, k.scan, [{ vk: VK_MENU, scan: SCAN_ALT }]);
      return;
    }
    if (ACTION_KEYS[action]) {
      const k = ACTION_KEYS[action];
      this.scheduleTap(k.vk, k.scan, [], TAP_DELAY_MS, !!k.ext);
    }
  }

  /**
   * Tap Left Alt to ask scrcpy to toggle mouse capture. Different key profiles
   * are tried on successive attempts: a proper scan code (0x38) is the reliable
   * one, the generic VK_MENU / no scan code matches what scrcpy's own shortcut
   * handling expects, and a longer hold covers slow key delivery.
   */
  tapAlt(attempt = 0) {
    const profiles = [
      { vk: VK_LMENU, scan: SCAN_ALT, hold: 35 },
      { vk: VK_MENU, scan: 0, hold: 45 },
      { vk: VK_LMENU, scan: SCAN_ALT, hold: 65 }
    ];
    const p = profiles[attempt % profiles.length];
    try {
      this.api.keybd_event(p.vk, p.scan, 0, 0);
    } catch (err) {
      return;
    }
    this.addTimer(() => {
      try {
        this.api.keybd_event(p.vk, p.scan, KEYEVENTF_KEYUP, 0);
      } catch (err) { /* ignore */ }
    }, p.hold);
  }

  async waitForState(want, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (this.isCaptured() === want) return true;
      if (Date.now() >= deadline) return false;
      await sleep(25);
    }
  }

  async watchFlip(want, ms) {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      await sleep(40);
      if (this.isCaptured() !== want) return true;
    }
    return false;
  }

  /**
   * Fallback for "capture": scrcpy re-captures the mouse on a mouse-button-up
   * inside its window while not captured (the click itself is swallowed, it is
   * not sent to the phone). Click the center of the foreground mirror window.
   */
  clickMirrorCenter() {
    try {
      const api = this.api;
      const hwnd = api.GetForegroundWindow();
      if (!hwnd) return;
      const rect = Buffer.alloc(16); // RECT: left, top, right, bottom (int32)
      if (!api.GetWindowRect(hwnd, rect)) return;
      const left = rect.readInt32LE(0);
      const top = rect.readInt32LE(4);
      const right = rect.readInt32LE(8);
      const bottom = rect.readInt32LE(12);
      if (right <= left || bottom <= top) return;
      const x = Math.round((left + right) / 2);
      const y = Math.round((top + bottom) / 2);
      api.SetCursorPos(x, y);
      this.addTimer(() => {
        try { api.mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0); } catch (err) { /* ignore */ }
        this.addTimer(() => {
          try { api.mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0); } catch (err) { /* ignore */ }
        }, 40);
      }, 60);
    } catch (err) { /* ignore */ }
  }

  /** Fallback for "release": focus another window so scrcpy gets FOCUS_LOST. */
  focusAway() {
    if (!this.focusOtherWindow) return;
    try {
      this.focusOtherWindow();
    } catch (err) { /* ignore */ }
  }

  announce(captured) {
    if (!this.logger) return;
    try {
      this.logger.info(captured ? '鼠标已切回手机控制' : '鼠标已释放回电脑');
    } catch (err) { /* ignore */ }
  }

  /**
   * Switch the mouse between phone and computer. State-aware, verified and
   * self-correcting: retries the Alt tap when scrcpy missed it, guards against
   * a late flip-back, then falls back to click-to-capture / focus-to-release.
   */
  async toggleCapture() {
    if (this.busy) return;
    this.busy = true;
    try {
      const cur = this.isCaptured();
      if (cur === null) {
        // Cannot read the cursor state: fall back to a plain toggle tap.
        this.tapAlt(0);
        return;
      }
      const want = !cur;
      let corrections = 0;
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        if (this.isCaptured() === want) {
          if (!(await this.watchFlip(want, GUARD_MS))) {
            this.announce(want);
            return;
          }
          corrections += 1;
          if (corrections > 2) return;
        }
        if (attempt <= 3) {
          this.tapAlt(attempt - 1);
          await this.waitForState(want, 240 + attempt * 80);
        } else if (want) {
          this.clickMirrorCenter();
          await this.waitForState(want, 380);
        } else {
          this.focusAway();
          await this.waitForState(want, 380);
        }
      }
      if (this.isCaptured() === want) this.announce(want);
    } finally {
      this.busy = false;
    }
  }

  acceptTrigger() {
    const now = Date.now();
    if (now - this.lastTriggerAt < DEBOUNCE_MS) return false;
    this.lastTriggerAt = now;
    return true;
  }

  // Side button 1 switches the mouse between phone (captured) and computer.
  triggerCapture() {
    if (!this.acceptTrigger()) return;
    this.toggleCapture().catch(() => {});
  }

  // Toggle the phone screen: Alt+O turns it off, Alt+Shift+O turns it on.
  triggerScreenToggle() {
    if (!this.acceptTrigger()) return;
    const send = (wantOff) => {
      if (wantOff) {
        this.scheduleTap(VK_O, SCAN_O, [{ vk: VK_MENU, scan: SCAN_ALT }]);
      } else {
        this.scheduleTap(VK_O, SCAN_O, [{ vk: VK_MENU, scan: SCAN_ALT }, { vk: VK_SHIFT, scan: SCAN_SHIFT }]);
      }
    };
    // Without a reliable state source, alternate between off and on.
    const fallback = () => {
      const wantOff = this.screenAssumedOn;
      this.screenAssumedOn = !this.screenAssumedOn;
      send(wantOff);
    };
    if (!this.isScreenOn) {
      fallback();
      return;
    }
    let settled = false;
    const timeout = this.addTimer(() => {
      if (settled) return;
      settled = true;
      fallback();
    }, SCREEN_QUERY_TIMEOUT_MS);
    Promise.resolve()
      .then(() => this.isScreenOn())
      .then((on) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        this.timers.delete(timeout);
        if (typeof on !== 'boolean') {
          fallback();
          return;
        }
        this.screenAssumedOn = !on;
        send(on);
      })
      .catch(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        this.timers.delete(timeout);
        fallback();
      });
  }

  onMouse(nCode, wParam, lParam) {
    const api = this.api;
    try {
      const msg = Number(wParam);
      if (nCode >= 0 && (msg === WM_XBUTTONDOWN || msg === WM_XBUTTONUP || msg === WM_MOUSEWHEEL) && isMirrorTitle(this.foregroundTitle())) {
        if (msg === WM_MOUSEWHEEL) {
          const info = api.koffi.decode(lParam, api.MSLLHOOKSTRUCT);
          // Ignore wheel events we injected ourselves, otherwise we would loop forever.
          if ((Number(info.flags) & LLMHF_INJECTED) !== 0) {
            return api.CallNextHookEx(null, nCode, wParam, lParam);
          }
          const delta = Number(info.mouseData) >> 16; // signed high word
          if (!delta) return api.CallNextHookEx(null, nCode, wParam, lParam);
          const cfg = this.config();
          const action = delta > 0 ? cfg.wheelUp : cfg.wheelDown;
          if (action === 'scroll-up' || action === 'scroll-down') {
            const sameDirection = (delta > 0 && action === 'scroll-up') || (delta < 0 && action === 'scroll-down');
            if (sameDirection) return api.CallNextHookEx(null, nCode, wParam, lParam);
            // Opposite direction: swallow and re-inject the inverted wheel.
            const notches = Math.max(1, Math.min(6, Math.round(Math.abs(delta) / 120)));
            const step = action === 'scroll-up' ? 120 : -120;
            for (let i = 0; i < notches; i += 1) this.injectWheel(step);
            return 1;
          }
          if (action === 'off' || action === 'none') return 1;
          this.runAction(action, cfg);
          return 1;
        }
        if (msg === WM_XBUTTONDOWN) {
          const info = api.koffi.decode(lParam, api.MSLLHOOKSTRUCT);
          const button = (Number(info.mouseData) >>> 16) & 0xffff;
          const cfg = this.config();
          const action = button === 1 ? cfg.side1 : (button === 2 ? cfg.side2 : 'none');
          this.runAction(action, cfg);
        }
        // Swallow both press and release so scrcpy does not forward the click to the phone.
        return 1;
      }
    } catch (err) {
      // Never let a hook error break the message loop.
    }
    try {
      return api.CallNextHookEx(null, nCode, wParam, lParam);
    } catch (err) {
      return 0;
    }
  }

  start() {
    if (this.active) return true;
    if (this.unavailable) return false;
    if (process.platform !== 'win32') {
      this.unavailable = true;
      return false;
    }
    try {
      const api = this.loadApi();
      if (!this.proc) {
        this.proc = api.koffi.register(
          (nCode, wParam, lParam) => this.onMouse(nCode, wParam, lParam),
          api.koffi.pointer(api.LowLevelMouseProc)
        );
      }
      const hook = api.SetWindowsHookExW(WH_MOUSE_LL, this.proc, null, 0);
      if (!hook) throw new Error('SetWindowsHookExW 失败');
      this.hook = hook;
      this.active = true;
      return true;
    } catch (err) {
      this.unavailable = true;
      this.releaseProc();
      if (this.logger) {
        this.logger.warn('鼠标侧键辅助不可用，可继续用左 Alt 释放鼠标', err && err.message ? err.message : String(err));
      }
      return false;
    }
  }

  releaseProc() {
    if (this.proc && this.api && this.api.koffi) {
      try { this.api.koffi.unregister(this.proc); } catch (err) { /* ignore */ }
    }
    this.proc = null;
  }

  stop() {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    if (this.hook && this.api) {
      try { this.api.UnhookWindowsHookEx(this.hook); } catch (err) { /* ignore */ }
    }
    this.hook = null;
    this.active = false;
  }
}

module.exports = { SideButtons, isMirrorTitle, MIRROR_TITLE_PREFIX, ACTION_KEYS, ACTION_SHORTCUTS, DEFAULT_ACTION_CONFIG };
