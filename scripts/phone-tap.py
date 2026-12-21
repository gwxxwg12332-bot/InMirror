# -*- coding: utf-8 -*-
"""Drive the running scrcpy (UHID) mirror window like a phone touchscreen.

Usage:
  python scripts/phone-tap.py probe
  python scripts/phone-tap.py tap <x> <y>          # device px (1280x2772)
  python scripts/phone-tap.py tap <x> <y> long     # long press
  python scripts/phone-tap.py move <x> <y>
  python scripts/phone-tap.py swipe <x1> <y1> <x2> <y2> [ms]
  python scripts/phone-tap.py key <vk-hex>        # e.g. 0xA4 (LAlt toggles capture)
  python scripts/phone-tap.py scroll <steps>      # wheel: negative = up/forward
"""
import ctypes, sys, time
from ctypes import wintypes

user32 = ctypes.windll.user32
KW = '映屏 · '
DEV_W, DEV_H = 1280, 2772


class RECT(ctypes.Structure):
    _fields_ = [('l', wintypes.LONG), ('t', wintypes.LONG), ('r', wintypes.LONG), ('b', wintypes.LONG)]


class POINT(ctypes.Structure):
    _fields_ = [('x', wintypes.LONG), ('y', wintypes.LONG)]


def find_window(keyword):
    found = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def cb(hwnd, lparam):
        if user32.IsWindowVisible(hwnd):
            buf = ctypes.create_unicode_buffer(256)
            user32.GetWindowTextW(hwnd, buf, 256)
            if keyword in buf.value:
                found.append((hwnd, buf.value))
        return True

    user32.EnumWindows(cb, 0)
    return found


def activate(hwnd):
    if user32.GetForegroundWindow() == hwnd:
        time.sleep(0.15)
        return True
    user32.ShowWindow(hwnd, 6)
    time.sleep(0.18)
    user32.ShowWindow(hwnd, 9)
    time.sleep(0.25)
    if user32.GetForegroundWindow() == hwnd:
        return True
    key(0x12, True); time.sleep(0.04); key(0x12, False); time.sleep(0.08)
    user32.SetForegroundWindow(hwnd)
    time.sleep(0.25)
    return user32.GetForegroundWindow() == hwnd


def key(vk, down):
    user32.keybd_event(vk, 0, 0 if down else 2, 0)


def client_rect(hwnd):
    r = RECT()
    user32.GetClientRect(hwnd, ctypes.byref(r))
    pt = POINT(0, 0)
    user32.ClientToScreen(hwnd, ctypes.byref(pt))
    return pt.x, pt.y, r.r - r.l, r.b - r.t


def cursor():
    p = POINT()
    user32.GetCursorPos(ctypes.byref(p))
    return p.x, p.y


def rel(dx, dy):
    user32.mouse_event(0x0001, int(dx), int(dy), 0, 0)


def probe():
    a = cursor()
    for _ in range(3):
        rel(60, 0)
        time.sleep(0.03)
    time.sleep(0.2)
    b = cursor()
    captured = abs(b[0] - a[0]) < 12
    print('cursor', a, '->', b, 'captured=' + str(captured))
    return captured


def ensure_captured(hwnd):
    if probe():
        return
    # Not captured: tap LAlt once to hand the mouse back to scrcpy.
    key(0xA4, True); time.sleep(0.05); key(0xA4, False)
    time.sleep(0.6)
    probe()


def dpi_scale(hwnd):
    """Windows display scaling (e.g. 1.25). mouse_event deltas are physical px while
    GetClientRect returns logical px, so relative moves must be multiplied by this."""
    try:
        dpi = user32.GetDpiForWindow(hwnd)
        if dpi:
            return dpi / 96.0
    except Exception:
        pass
    return 1.25


def goto(hwnd, x, y):
    """Push the device pointer into the top-left corner, then move to device (x, y)."""
    ox, oy, cw, ch = client_rect(hwnd)
    cal = dpi_scale(hwnd)
    # 1) slam to top-left corner
    for _ in range(14):
        rel(-600, -600)
        time.sleep(0.008)
    time.sleep(0.15)
    # 2) move to target in small steps
    tx, ty = x * cw * cal / float(DEV_W), y * ch * cal / float(DEV_H)
    steps = max(1, int(max(abs(tx), abs(ty)) / 30) + 1)
    for _ in range(steps):
        rel(tx / steps, ty / steps)
        time.sleep(0.008)
    time.sleep(0.2)
    return cal


def click(hwnd, x, y, hold=0.07):
    goto(hwnd, x, y)
    user32.mouse_event(0x0002, 0, 0, 0, 0)
    time.sleep(hold)
    user32.mouse_event(0x0004, 0, 0, 0, 0)
    time.sleep(0.25)


def swipe(hwnd, x1, y1, x2, y2, ms=400):
    goto(hwnd, x1, y1)
    user32.mouse_event(0x0002, 0, 0, 0, 0)
    time.sleep(0.08)
    steps = max(6, int(ms / 25))
    cal = dpi_scale(hwnd)
    for i in range(steps):
        ox, oy, cw, ch = client_rect(hwnd)
        dx = (x2 - x1) * cw * cal / float(DEV_W) / steps
        dy = (y2 - y1) * ch * cal / float(DEV_H) / steps
        rel(dx, dy)
        time.sleep(ms / 1000.0 / steps)
    time.sleep(0.08)
    user32.mouse_event(0x0004, 0, 0, 0, 0)
    time.sleep(0.3)


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 1
    action = sys.argv[1]
    if action == 'probe':
        probe()
        return 0
    wins = find_window(KW)
    if not wins:
        print('mirror window not found')
        return 1
    hwnd, title = wins[0]
    ok = activate(hwnd)
    print('window:', hex(hwnd), title, 'foreground=', ok)
    if not ok:
        return 2
    if action == 'key':
        vk = int(sys.argv[2], 0)
        key(vk, True); time.sleep(0.05); key(vk, False)
        time.sleep(0.3)
        print('key', hex(vk))
        return 0
    ensure_captured(hwnd)
    ox, oy, cw, ch = client_rect(hwnd)
    print('client:', ox, oy, cw, ch)
    if action == 'tap':
        x, y = int(sys.argv[2]), int(sys.argv[3])
        hold = 0.9 if (len(sys.argv) > 4 and sys.argv[4] == 'long') else 0.07
        click(hwnd, x, y, hold)
        print('tap', x, y, 'hold', hold)
    elif action == 'move':
        x, y = int(sys.argv[2]), int(sys.argv[3])
        goto(hwnd, x, y)
        print('move', x, y)
    elif action == 'swipe':
        x1, y1, x2, y2 = [int(v) for v in sys.argv[2:6]]
        ms = int(sys.argv[6]) if len(sys.argv) > 6 else 400
        swipe(hwnd, x1, y1, x2, y2, ms)
        print('swipe', x1, y1, x2, y2, ms)
    elif action == 'scroll':
        n = int(sys.argv[2]) if len(sys.argv) > 2 else 5
        for _ in range(abs(n)):
            user32.mouse_event(0x0800, 0, 0, ctypes.c_uint(-120 if n > 0 else 120).value, 0)
            time.sleep(0.06)
        print('scroll', n)
    else:
        print('unknown action', action)
        return 1
    time.sleep(0.3)
    return 0


sys.exit(main())
