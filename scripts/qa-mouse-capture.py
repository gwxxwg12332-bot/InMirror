# -*- coding: utf-8 -*-
"""QA: check scrcpy UHID mouse capture toggle via LAlt / LSuper."""
import ctypes, sys, time
from ctypes import wintypes

u = ctypes.windll.user32

class POINT(ctypes.Structure):
    _fields_ = [('x', wintypes.LONG), ('y', wintypes.LONG)]

def find(keyword):
    found = []
    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def cb(h, l):
        if u.IsWindowVisible(h):
            b = ctypes.create_unicode_buffer(256); u.GetWindowTextW(h, b, 256)
            if keyword in b.value: found.append((h, b.value))
        return True
    u.EnumWindows(cb, 0)
    return found

def cursor():
    p = POINT(); u.GetCursorPos(ctypes.byref(p)); return (p.x, p.y)

def move(dx, dy):
    u.mouse_event(0x0001, dx, dy, 0, 0)

def tap(vk):
    u.keybd_event(vk, 0, 0, 0); time.sleep(0.05)
    u.keybd_event(vk, 0, 2, 0)

def main():
    wins = find('CAP TEST')
    if not wins: print('window not found'); return 1
    h, title = wins[0]
    u.ShowWindow(h, 6); time.sleep(0.15); u.ShowWindow(h, 9); time.sleep(0.3)
    u.SetForegroundWindow(h); time.sleep(0.4)
    r = wintypes.RECT(); u.GetWindowRect(h, ctypes.byref(r))
    cx, cy = (r.left + r.right) // 2, (r.top + r.bottom) // 2
    u.SetCursorPos(cx, cy); time.sleep(0.6)
    print('moved into window, cursor:', cursor(), 'center:', (cx, cy))
    for i in range(3):
        move(120, 0); time.sleep(0.08)
    time.sleep(0.3)
    print('after relative move (captured?):', cursor())
    tap(0xA4)  # LAlt -> release capture
    time.sleep(0.6)
    print('after LAlt, cursor:', cursor())
    for i in range(3):
        move(120, 0); time.sleep(0.08)
    time.sleep(0.3)
    p1 = cursor()
    print('after move (released?):', p1)
    tap(0xA4)  # LAlt -> capture again
    time.sleep(0.6)
    for i in range(3):
        move(120, 0); time.sleep(0.08)
    time.sleep(0.3)
    print('after LAlt again + move (captured?):', cursor())
    # leave the mouse freed for the user
    tap(0xA4); time.sleep(0.4)
    print('final cursor:', cursor())
    return 0

sys.exit(main())
