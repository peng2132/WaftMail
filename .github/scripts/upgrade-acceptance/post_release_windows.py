"""After publication, on a disposable Windows runner: the unmodified 0.4.8, installed by its
published installer, checks the public Latest on its own, downloads the update and installs it
through its own "Restart to update" buttons. The installer must leave the new version running."""
import base64
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import winreg

import psutil

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from released_ui import StageError, require, until  # noqa: E402
from windows_view import attached, control_port  # noqa: E402

ROOT = Path(os.environ["RUNNER_TEMP"]).resolve(strict=True)
SETUP = ROOT / "previous" / "Waft_0.4.8_x64-setup.exe"
FOLDER = ROOT / "Waft Install"
BINARY = FOLDER / "Waft.exe"
OUT = ROOT / "post-release"
EXPECTED, MODE = os.environ["EXPECTED"], os.environ["MODE"]

RESTART = ["Restart to update", "重启更新", "重新啟動以更新", "再起動して更新",
           "Reiniciar para actualizar", "Redémarrer et mettre à jour"]
OFFERED = [f"Waft {EXPECTED} is available", f"发现新版 Waft {EXPECTED}", f"發現新版 Waft {EXPECTED}"]
DOWNLOADING = ["Downloading update…", "正在下载更新…", "正在下載更新…"]
FAILED = ["Try download again", "重新下载", "重新下載"]
TEXT = "(b => b.textContent.replace(/\\s+/g, ' ').trim())"
SKIP_TOUR = ["Skip tour", "跳过引导", "跳過引導", "Passer la visite", "Omitir la visita", "ガイドをスキップ"]
CLOSE_SETUP = ["Close account setup", "关闭添加邮箱"]


def buttons(where, labels, attribute=False):
    name = "b.getAttribute('aria-label')" if attribute else TEXT + "(b)"
    return (f"[...document.querySelectorAll({json.dumps(where)})].filter(b => !b.disabled && "
            f"{json.dumps(labels)}.includes({name}))")


def display_version():
    for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        try:
            with winreg.OpenKey(hive, r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Waft") as key:
                return winreg.QueryValueEx(key, "DisplayVersion")[0]
        except FileNotFoundError:
            continue
    return None


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def running():
    return [p for p in psutil.process_iter(["exe"]) if p.info["exe"] and Path(p.info["exe"]) == BINARY]


def save_shot(browser, name):
    try:
        data = browser.call("Page.captureScreenshot", format="png")["data"]
        (OUT / f"{name}.png").write_bytes(base64.b64decode(data))
    except Exception:  # Evidence only.
        pass


def first_run(browser):
    """A fresh profile starts with the welcome, offers to add a mailbox, then tours the sample
    mail. Pass them as a newcomer does, so the sidebar, where the update card is, is in front."""
    steps = (("intro", "document.querySelector('.waftmail-intro-enter[data-state=shown]')"),
             ("setup", buttons("[role=dialog] button", CLOSE_SETUP, attribute=True) + "[0]"),
             ("tour", buttons("[data-tour-card] button", SKIP_TOUR) + "[0]"))
    clear = ("!!document.querySelector('[data-tour=add-account]') && !document.querySelector('.waftmail-intro-enter')"
             " && !document.querySelector('[data-tour-card]') && !document.querySelector('[role=dialog]')")
    done, calm = [], None
    end = time.monotonic() + 180
    while time.monotonic() < end:
        for name, expression in steps:
            node = browser.inspect(expression)
            if node:
                time.sleep(0.35)
                browser.control = "first_run_" + name
                browser.perform(node, "click", {})
                done.append(name)
                print(f"proof post_release=first_run_{name}", flush=True)
                calm = None
                break
        else:
            if browser.inspect(clear):
                calm = calm or time.monotonic()
                # The tour starts once the sample mail is in front; give it time to appear.
                if "tour" in done or time.monotonic() - calm > 20:
                    print("proof post_release=mailbox_in_front first_run=" + ",".join(done), flush=True)
                    return
            else:
                calm = None
        time.sleep(0.5)
    raise StageError("first_run_" + "_".join(done))


def offer(browser):
    """Waits for the automatic check to have downloaded the update, then opens its notes."""
    seen_download = False
    end = time.monotonic() + 600
    while time.monotonic() < end:
        require(not browser.inspect(f"{buttons('button', FAILED)}.length > 0"), "download_failed")
        if not seen_download and browser.inspect(
                f"[...document.querySelectorAll('button')].some(b => {json.dumps(DOWNLOADING)}"
                f".includes({TEXT}(b)))"):
            seen_download = True
            print("proof post_release=downloading", flush=True)
        card = buttons("button", RESTART) + ".filter(b => !b.closest('[role=dialog]'))"
        require(browser.inspect(f"{card}.length < 2"), "ambiguous_offer")
        node = browser.inspect(f"{card}[0]")
        via = "card"
        if not node:
            node = browser.inspect(f"{buttons('button', OFFERED, attribute=True)}[0]")
            via = "icon"
        if node:
            print(f"proof post_release=offered version={EXPECTED} via={via}", flush=True)
            return node
        time.sleep(1)
    raise StageError("download_not_ready" if seen_download else "no_offer")


def main():
    OUT.mkdir()
    subprocess.run(f'"{SETUP}" /S /D={FOLDER}', check=True, timeout=150, capture_output=True)
    require(BINARY.is_file() and display_version() == "0.4.8", "install_048")
    old = digest(BINARY)
    with control_port() as port:
        proc = psutil.Popen([str(BINARY)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL)
        print(f"proof post_release=started version=0.4.8 pid={proc.pid}", flush=True)
        pressed = False
        try:
            with attached(port, proc) as browser:
                until(lambda: browser.inspect("document.querySelectorAll('button').length >= 3"), "no_window", 60)
                first_run(browser)
                if MODE == "negative":
                    end = time.monotonic() + 75
                    while time.monotonic() < end:
                        any_offer = (f"[...document.querySelectorAll('button')].some(b => "
                                     f"{json.dumps(RESTART + DOWNLOADING + FAILED)}.includes({TEXT}(b)))"
                                     " || !!document.querySelector('[data-desktop-update]')")
                        require(not browser.inspect(any_offer), "unexpected_offer")
                        time.sleep(1)
                    save_shot(browser, "no-offer")
                    print("proof post_release=no_offer seconds=75", flush=True)
                else:
                    browser.control = "offer"
                    browser.perform(offer(browser), "click", {})
                    save_shot(browser, "offered")
                    dialog = buttons("[role=dialog] button", RESTART)
                    node = until(lambda: browser.inspect(f"{dialog}.length === 1 && {dialog}[0]"), "no_dialog", 30)
                    browser.control = "restart"
                    try:
                        browser.perform(node, "click", {})
                    except Exception:
                        # The app exits for the installer as soon as the click lands.
                        pass
                    pressed = True
                    print("proof post_release=restart_pressed", flush=True)
        except StageError:
            raise
        except Exception:
            # Closing the view's channel after the app has left for its installer.
            if not pressed:
                raise
        if MODE == "negative":
            require(display_version() == "0.4.8" and digest(BINARY) == old, "changed")
            proc.terminate()
            proc.wait(timeout=30)
            print("proof post_release=negative_complete", flush=True)
            return
        try:
            proc.wait(timeout=120)
        except psutil.TimeoutExpired:
            raise StageError("old_app_did_not_exit")

    def updated():
        if display_version() != EXPECTED:
            return None
        try:
            if digest(BINARY) == old:
                return None
        except OSError:
            return None
        return [p for p in running() if p.pid != proc.pid]

    restarted = until(updated, "not_restarted_into_update", 300)
    time.sleep(8)
    require(all(p.is_running() for p in restarted), "restarted_process_gone")
    print(f"proof post_release=updated from=0.4.8 to={EXPECTED} restarted=1 pid={restarted[0].pid}",
          flush=True)
    for p in running():
        p.terminate()


if __name__ == "__main__":
    try:
        main()
    except StageError as error:
        print(f"proof post_release={error}", flush=True)
        sys.exit(1)
