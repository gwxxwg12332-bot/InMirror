# -*- coding: utf-8 -*-
"""QA helper: capture a visible top-level window by title to a BMP file (Windows GDI, no deps)."""
import ctypes, sys, time, struct
from ctypes import wintypes

user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32

class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ('biSize', wintypes.DWORD), ('biWidth', wintypes.LONG), ('biHeight', wintypes.LONG),
        ('biPlanes', wintypes.WORD), ('biBitCount', wintypes.WORD), ('biCompression', wintypes.DWORD),
        ('biSizeImage', wintypes.DWORD), ('biXPelsPerMeter', wintypes.LONG), ('biYPelsPerMeter', wintypes.LONG),
        ('biClrUsed', wintypes.DWORD), ('biClrImportant', wintypes.DWORD),
    ]

class BITMAPINFO(ctypes.Structure):
    _fields_ = [('bmiHeader', BITMAPINFOHEADER), ('bmiColors', wintypes.DWORD * 3)]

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

def main():
    keyword, out_path = sys.argv[1], sys.argv[2]
    wins = find_window(keyword)
    if not wins:
        print('window not found:', keyword); return 1
    hwnd, title = wins[0]
    user32.ShowWindow(hwnd, 6); time.sleep(0.15)
    user32.ShowWindow(hwnd, 9); time.sleep(0.35)
    user32.SetForegroundWindow(hwnd); time.sleep(0.3)
    r = wintypes.RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(r))
    w, h = r.right - r.left, r.bottom - r.top
    hdc = user32.GetWindowDC(hwnd)
    mdc = gdi32.CreateCompatibleDC(hdc)
    bmp = gdi32.CreateCompatibleBitmap(hdc, w, h)
    gdi32.SelectObject(mdc, bmp)
    # Try PrintWindow with PW_RENDERFULLCONTENT first (captures D3D/SDL surfaces).
    ok = user32.PrintWindow(hwnd, mdc, 2)
    if not ok:
        gdi32.BitBlt(mdc, 0, 0, w, h, hdc, 0, 0, 0x00CC0020 | 0x40000000)
    bi = BITMAPINFO()
    bi.bmiHeader.biSize = ctypes.sizeof(BITMAPINFOHEADER)
    bi.bmiHeader.biWidth = w
    bi.bmiHeader.biHeight = -h
    bi.bmiHeader.biPlanes = 1
    bi.bmiHeader.biBitCount = 32
    bi.bmiHeader.biCompression = 0
    buf = ctypes.create_string_buffer(w * h * 4)
    gdi32.GetDIBits(mdc, bmp, 0, h, buf, ctypes.byref(bi), 0)
    raw = buf.raw
    # BGRA -> RGB PNG rows (filter 0)
    rows = bytearray()
    for y in range(h):
        rows.append(0)
        row = raw[y * w * 4:(y + 1) * w * 4]
        for x in range(0, w * 4, 4):
            rows.append(row[x + 2]); rows.append(row[x + 1]); rows.append(row[x])
    import zlib
    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)
    png = b'\x89PNG\r\n\x1a\n'
    png += chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
    png += chunk(b'IDAT', zlib.compress(bytes(rows), 6))
    png += chunk(b'IEND', b'')
    with open(out_path, 'wb') as f:
        f.write(png)
    gdi32.DeleteObject(bmp); gdi32.DeleteDC(mdc); user32.ReleaseDC(hwnd, hdc)
    print('saved', out_path, w, h)
    return 0

sys.exit(main())
