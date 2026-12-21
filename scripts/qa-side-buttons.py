# -*- coding: utf-8 -*-
"""QA helper for InMirror mouse side-button switching (Windows).

Usage:
  python scripts/qa-side-buttons.py capture [keyword]   # side-1 capture / release sequence
  python scripts/qa-side-buttons.py focus <keyword>     # bring a window to the foreground
  python scripts/qa-side-buttons.py side <1|2>          # send one side-button click
  python scripts/qa-side-buttons.py fg                  # print the foreground window title
"""
import ctypes
import sys
import time
from ctypes import wintypes

u = ctypes.windll.user32


class POINT(ctypes.Structure):
    _fields_ = [('x', wintypes.LONG), ('y', wintypes.LONG)]


def find(kw):
    found = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def cb(h, l):
        if u.IsWindowVisible(h):
            b = ctypes.create_unicode_buffer(256)
            u.GetWindowTextW(h, b, 256)
            if kw in b.value:
                found.append((h, b.value))
        return True

    u.EnumWindows(cb, 0)
    return found


def fg_title():
    h = u.GetForegroundWindow()
    if not h:
        return ''
    b = ctypes.create_unicode_buffer(256)
    u.GetWindowTextW(h, b, 256)
    return b.value


def focus(h):
    u.ShowWindow(h, 6)
    time.sleep(0.15)
    u.ShowWindow(h, 9)
    time.sleep(0.3)
    u.SetForegroundWindow(h)
    time.sleep(0.5)


def cursor():
    p = POINT()
    u.GetCursorPos(ctypes.byref(p))
    return (p.x, p.y)


def side(n):
    # MOUSEEVENTF_XDOWN / MOUSEEVENTF_XUP, mouseData: 1 = XBUTTON1, 2 = XBUTTON2
    u.mouse_event(0x0080, 0, 0, n, 0)
    time.sleep(0.05)
    u.mouse_event(0x0100, 0, 0, n, 0)


def probe(label):
    """Non-invasive capture check: relative moves are consumed by scrcpy while captured."""
    a = cursor()
    u.mouse_event(0x0001, 80, 0, 0, 0)
    time.sleep(0.1)
    mid = cursor()
    u.mouse_event(0x0001, -80, 0, 0, 0)
    time.sleep(0.1)
    time.sleep(0.25)
    captured = abs(mid[0] - a[0]) < 8
    print('%s: cursor=%s mid=%s moved=%s captured=%s fg=%s' % (label, a, mid, not captured, captured, fg_title()))
    return captured


def window(kw):
    wins = find(kw)
    if not wins:
        print('WINDOW_NOT_FOUND ' + kw)
        return None
    return wins[0][0]


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ''
    if mode == 'fg':
        print('FG ' + fg_title())
        return 0
    if mode == 'focus':
        h = window(sys.argv[2])
        if not h:
            return 1
        focus(h)
        print('FOCUSED ' + sys.argv[2] + ' fg=' + fg_title())
        return 0
    if mode == 'side':
        side(int(sys.argv[2]))
        print('SIDE ' + sys.argv[2])
        return 0
    if mode == 'capture':
        kw = sys.argv[2] if len(sys.argv) > 2 else '映屏 · '
        h = window(kw)
        if not h:
            return 1
        if kw not in fg_title():
            focus(h)
        probe('initial')
        side(1)
        time.sleep(0.9)
        probe('after side1')
        side(1)
        time.sleep(0.9)
        probe('after side1 again')
        side(1)
        time.sleep(0.9)
        probe('final')
        return 0
    print('unknown mode')
    return 1


sys.exit(main())
