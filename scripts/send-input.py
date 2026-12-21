# -*- coding: utf-8 -*-
"""Tiny QA helper: send a key combo / mouse click to a scrcpy window by title (Windows only)."""
import ctypes, sys, time
from ctypes import wintypes

user32 = ctypes.windll.user32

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
        time.sleep(0.2)
        return True
    # Minimize + restore is the most reliable way to raise a window above the foreground lock.
    user32.ShowWindow(hwnd, 6)  # SW_MINIMIZE
    time.sleep(0.18)
    user32.ShowWindow(hwnd, 9)  # SW_RESTORE
    time.sleep(0.25)
    if user32.GetForegroundWindow() == hwnd:
        return True
    fg = user32.GetForegroundWindow()
    tid_cur = ctypes.windll.kernel32.GetCurrentThreadId()
    tid_fg = user32.GetWindowThreadProcessId(fg, None)
    user32.AttachThreadInput(tid_cur, tid_fg, True)
    user32.BringWindowToTop(hwnd)
    user32.SetForegroundWindow(hwnd)
    user32.AttachThreadInput(tid_cur, tid_fg, False)
    time.sleep(0.2)
    if user32.GetForegroundWindow() == hwnd:
        return True
    # Foreground lock workaround: a synthetic ALT tap unlocks SetForegroundWindow.
    key(0x12, True); time.sleep(0.04); key(0x12, False); time.sleep(0.08)
    user32.SwitchToThisWindow(hwnd, True)
    time.sleep(0.3)
    return user32.GetForegroundWindow() == hwnd

def key(vk, down):
    user32.keybd_event(vk, 0, 0 if down else 2, 0)

def main():
    keyword = sys.argv[1]
    action = sys.argv[2]
    wins = find_window(keyword)
    if not wins:
        print('window not found:', keyword)
        return 1
    hwnd, title = wins[0]
    ok = activate(hwnd)
    print('window:', hex(hwnd), title, 'foreground=', ok)
    if not ok:
        return 2
    if action == 'back':          # scrcpy MOD+b -> BACK
        key(0x12, True); time.sleep(0.05)
        key(0x42, True); time.sleep(0.05); key(0x42, False); time.sleep(0.05)
        key(0x12, False)
    elif action == 'homekey':     # scrcpy MOD+h -> HOME
        key(0x12, True); time.sleep(0.05)
        key(0x48, True); time.sleep(0.05); key(0x48, False); time.sleep(0.05)
        key(0x12, False)
    elif action == 'home':        # middle click -> HOME
        class RECT(ctypes.Structure):
            _fields_ = [('l', wintypes.LONG), ('t', wintypes.LONG), ('r', wintypes.LONG), ('b', wintypes.LONG)]
        r = RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(r))
        cx, cy = (r.l + r.r) // 2, (r.t + r.b) // 2
        user32.SetCursorPos(cx, cy)
        time.sleep(0.15)
        user32.mouse_event(0x0020, 0, 0, 0, 0)
        time.sleep(0.06)
        user32.mouse_event(0x0040, 0, 0, 0, 0)
        print('middle click at', cx, cy)
    elif action == 'rightclick':   # right click -> BACK
        class RECT(ctypes.Structure):
            _fields_ = [('l', wintypes.LONG), ('t', wintypes.LONG), ('r', wintypes.LONG), ('b', wintypes.LONG)]
        r = RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(r))
        cx, cy = (r.l + r.r) // 2, (r.t + r.b) // 2
        user32.SetCursorPos(cx, cy)
        time.sleep(0.15)
        user32.mouse_event(0x0008, 0, 0, 0, 0)
        time.sleep(0.06)
        user32.mouse_event(0x0010, 0, 0, 0, 0)
        print('right click at', cx, cy)
    elif action == 'scroll':      # scroll wheel down (or scroll:up / scroll:down)
        class RECT(ctypes.Structure):
            _fields_ = [('l', wintypes.LONG), ('t', wintypes.LONG), ('r', wintypes.LONG), ('b', wintypes.LONG)]
        r = RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(r))
        cx, cy = (r.l + r.r) // 2, (r.t + r.b) // 2
        user32.SetCursorPos(cx, cy)
        time.sleep(0.15)
        for _ in range(6):
            user32.mouse_event(0x0800, 0, 0, ctypes.c_uint(-360).value, 0)
            time.sleep(0.08)
        print('scrolled at', cx, cy)
    elif action == 'move':        # move cursor inside the window by dx,dy
        class RECT(ctypes.Structure):
            _fields_ = [('l', wintypes.LONG), ('t', wintypes.LONG), ('r', wintypes.LONG), ('b', wintypes.LONG)]
        r = RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(r))
        cx, cy = (r.l + r.r) // 2, (r.t + r.b) // 2
        user32.SetCursorPos(cx, cy)
        time.sleep(0.15)
        dx = int(sys.argv[3]) if len(sys.argv) > 3 else 120
        dy = int(sys.argv[4]) if len(sys.argv) > 4 else 0
        for _ in range(10):
            user32.mouse_event(0x0001, dx, dy, 0, 0)
            time.sleep(0.03)
        print('moved by', dx, dy)
    elif action == 'click':       # left click center
        class RECT(ctypes.Structure):
            _fields_ = [('l', wintypes.LONG), ('t', wintypes.LONG), ('r', wintypes.LONG), ('b', wintypes.LONG)]
        r = RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(r))
        cx, cy = (r.l + r.r) // 2, (r.t + r.b) // 2
        user32.SetCursorPos(cx, cy)
        time.sleep(0.15)
        user32.mouse_event(0x0002, 0, 0, 0, 0)
        time.sleep(0.06)
        user32.mouse_event(0x0004, 0, 0, 0, 0)
        print('left click at', cx, cy)
    elif action in ('edgeback', 'swipeup', 'swipehold', 'shadedown'):
        class RECT(ctypes.Structure):
            _fields_ = [('l', wintypes.LONG), ('t', wintypes.LONG), ('r', wintypes.LONG), ('b', wintypes.LONG)]
        r = RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(r))
        cx, cy = (r.l + r.r) // 2, (r.t + r.b) // 2
        user32.SetCursorPos(cx, cy)
        time.sleep(0.15)
        def rel(dx, dy):
            user32.mouse_event(0x0001, int(dx), int(dy), 0, 0)
            time.sleep(0.02)
        if action == 'edgeback':
            # push the device pointer to the left edge, then drag right ~35% of screen width
            for _ in range(12): rel(-400, 0)
            time.sleep(0.2)
            user32.mouse_event(0x0002, 0, 0, 0, 0)
            time.sleep(0.12)
            for _ in range(14): rel(18, 0)
            time.sleep(0.1)
            user32.mouse_event(0x0004, 0, 0, 0, 0)
            print('edgeback gesture sent')
        elif action == 'shadedown':
            for _ in range(12): rel(0, -400)
            time.sleep(0.2)
            user32.mouse_event(0x0002, 0, 0, 0, 0)
            time.sleep(0.12)
            for _ in range(14): rel(0, 16)
            time.sleep(0.1)
            user32.mouse_event(0x0004, 0, 0, 0, 0)
            print('shadedown gesture sent')
        else:
            # push the device pointer to the bottom edge, then drag up
            for _ in range(12): rel(0, 400)
            time.sleep(0.2)
            user32.mouse_event(0x0002, 0, 0, 0, 0)
            time.sleep(0.12)
            for _ in range(14): rel(0, -18)
            if action == 'swipehold':
                time.sleep(0.7)
            time.sleep(0.1)
            user32.mouse_event(0x0004, 0, 0, 0, 0)
            print(action, 'gesture sent')
    elif action in ('screenoff', 'screenon'):
        # scrcpy client shortcuts: MOD+o = screen off, MOD+Shift+o = screen on
        key(0x12, True); time.sleep(0.05)
        if action == 'screenon':
            key(0x10, True); time.sleep(0.05)
        key(0x4F, True); time.sleep(0.05); key(0x4F, False); time.sleep(0.05)
        if action == 'screenon':
            key(0x10, False); time.sleep(0.05)
        key(0x12, False)
        print(action, 'shortcut sent')
    elif action.startswith('vk:'):
        vk = int(action[3:], 0)
        key(vk, True); time.sleep(0.05); key(vk, False)
        print('vk', hex(vk))
    elif action.startswith('type:'):
        for ch in action[5:]:
            vk = ord(ch.upper())
            key(vk, True); time.sleep(0.03); key(vk, False); time.sleep(0.03)
    time.sleep(0.6)
    return 0

sys.exit(main())
