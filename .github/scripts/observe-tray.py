"""Watch Waft's notification-area icons on the Windows runner's real desktop.

Counts the icons the running app owns, promotes them out of the overflow menu so they sit
on the taskbar, and saves what the taskbar shows with no unread mail, with unread mail and
after it was read.

    observe-tray.py <expected icons with unread mail>
"""
import ctypes
import json
import os
import subprocess
import sys
import time
import winreg
from ctypes import wintypes
from pathlib import Path

from PIL import Image, ImageGrab

expected_unread_icons = int(sys.argv[1])
root = Path(os.environ["WAFT_TRAY_SMOKE_DIR"])
user32 = ctypes.windll.user32
shell32 = ctypes.windll.shell32
user32.SetProcessDPIAware()


def wait_file(name, timeout=90):
    deadline = time.time() + timeout
    while time.time() < deadline:
        path = root / f"{name}.json"
        if path.exists():
            return json.loads(path.read_text())
        if (root / "finished.json").exists() and name != "finished":
            raise SystemExit(f"Waft stopped before {name}: {(root / 'finished.json').read_text()}")
        time.sleep(0.25)
    raise SystemExit(f"Waft did not report {name} within {timeout} s")


class NOTIFYICONIDENTIFIER(ctypes.Structure):
    _fields_ = [("cbSize", wintypes.DWORD), ("hWnd", wintypes.HWND), ("uID", wintypes.UINT),
                ("guidItem", ctypes.c_byte * 16)]


def tray_windows(pid):
    """The hidden windows behind the app's tray icons: the tray library makes one per icon."""
    found = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def visit(hwnd, _):
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value == pid:
            name = ctypes.create_unicode_buffer(64)
            user32.GetClassNameW(hwnd, name, 64)
            if name.value == "tray_icon_app":
                found.append(hwnd)
        return True

    user32.EnumWindows(visit, 0)
    return found


def icon_rects(windows):
    """Where the shell draws each of the app's icons, for those it currently shows."""
    rects = []
    for hwnd in windows:
        for uid in range(0, 16):
            ident = NOTIFYICONIDENTIFIER(ctypes.sizeof(NOTIFYICONIDENTIFIER), hwnd, uid)
            rect = wintypes.RECT()
            if shell32.Shell_NotifyIconGetRect(ctypes.byref(ident), ctypes.byref(rect)) == 0:
                rects.append((rect.left, rect.top, rect.right, rect.bottom))
    return rects


def promote():
    """Asks the shell to keep the app's icons on the taskbar instead of the overflow menu."""
    promoted = 0
    try:
        settings = winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Control Panel\NotifyIconSettings")
    except OSError:
        return promoted
    index = 0
    while True:
        try:
            name = winreg.EnumKey(settings, index)
        except OSError:
            break
        index += 1
        with winreg.OpenKey(settings, name, 0, winreg.KEY_READ | winreg.KEY_SET_VALUE) as entry:
            try:
                executable = winreg.QueryValueEx(entry, "ExecutablePath")[0]
            except OSError:
                continue
            if executable.lower().endswith("waft.exe"):
                winreg.SetValueEx(entry, "IsPromoted", 0, winreg.REG_DWORD, 1)
                promoted += 1
    return promoted


def is_dot(pixel):
    r, g, b = pixel
    return r > 200 and g < 110 and b < 120 and r - g > 110


def is_envelope(pixel):
    r, g, b = pixel
    return r > 215 and 140 < g < 250 and b < 150 and r - b > 90


def observe(label, pid):
    time.sleep(4)
    promoted = promote()
    time.sleep(3)
    windows = tray_windows(pid)
    rects = icon_rects(windows)
    screen = ImageGrab.grab().convert("RGB")
    screen.save(root / f"{label}-screen.png")
    width, height = screen.size
    taskbar = screen.crop((width - 700, height - 64, width, height))
    taskbar.resize((taskbar.width * 3, taskbar.height * 3), Image.NEAREST).save(root / f"{label}-taskbar.png")
    icons = []
    for number, rect in enumerate(sorted(set(rects))):
        left, top, right, bottom = rect
        if right <= left or bottom <= top or right > width or bottom > height or left < 0 or top < 0:
            icons.append({"rect": rect, "onScreen": False})
            continue
        crop = screen.crop(rect)
        crop.resize((crop.width * 8, crop.height * 8), Image.NEAREST).save(root / f"{label}-icon-{number}.png")
        pixels = [crop.getpixel((x, y)) for y in range(crop.height) for x in range(crop.width)]
        icons.append({"rect": rect, "onScreen": True, "dot": sum(map(is_dot, pixels)),
                      "envelope": sum(map(is_envelope, pixels)), "pixels": len(pixels)})
    result = {"label": label, "trayIcons": len(windows), "promotedEntries": promoted, "icons": icons}
    (root / f"{label}-observation.json").write_text(json.dumps(result))
    print(json.dumps(result))
    return result


started = wait_file("started", 120)
pid = started["pid"]
assert started["unread"] is False, "the fresh profile already has unread mail"
time.sleep(6)
plain = observe("1-no-unread", pid)

(root / "add-unread").touch()
assert wait_file("unread")["unread"] is True
unread = observe("2-unread", pid)

(root / "mark-read").touch()
assert wait_file("read")["unread"] is False
read = observe("3-read", pid)

(root / "add-unread-again").touch()
assert wait_file("unread-again")["unread"] is True
again = observe("4-unread-again", pid)

(root / "quit").touch()
assert wait_file("finished", 30)["ok"] is True

summary = {"noUnread": plain["trayIcons"], "unread": unread["trayIcons"], "read": read["trayIcons"],
           "unreadAgain": again["trayIcons"]}
print("TRAY_ICON_COUNTS", json.dumps(summary))
assert plain["trayIcons"] == 1, summary
assert unread["trayIcons"] == expected_unread_icons, summary
assert again["trayIcons"] == expected_unread_icons, summary
if expected_unread_icons == 1:
    assert read["trayIcons"] == 1, summary
    # The mark is on the one icon: red appears with unread mail and goes when it is read.
    def dots(result):
        shown = [icon for icon in result["icons"] if icon["onScreen"]]
        assert len(shown) == 1, f"expected one icon on the taskbar: {result}"
        assert shown[0]["envelope"] < shown[0]["pixels"] * 0.2, f"the icon became an envelope: {result}"
        return shown[0]["dot"], shown[0]["pixels"]
    for result in (plain, read):
        dot, total = dots(result)
        assert dot == 0, f"a red mark without unread mail: {result}"
    for result in (unread, again):
        dot, total = dots(result)
        # The shell reports the icon's whole cell; the icon inside is 16 px at 100% scaling,
        # where a dot three eighths of its width is some twenty-eight pixels with soft edges.
        assert dot >= 14, f"no clear red mark with unread mail: {result}"
    print("TRAY_SINGLE_ICON_WITH_UNREAD_MARK verified")
else:
    print("TRAY_SECOND_ICON reproduced with the v0.4.3 tray code")
