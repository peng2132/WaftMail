"""After publication, on a disposable Mac runner: the unmodified 0.4.8, installed from its
published archive, checks the public Latest on its own, downloads and installs the update and
restarts into it. The result must be the published, notarized bundle, byte for byte."""
import hashlib
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tarfile
import time

HERE = Path(__file__).resolve().parent
ROOT = Path(os.environ["RUNNER_TEMP"]).resolve(strict=True)
APP = ROOT / "Waft Install" / "Waft.app"
OUT = ROOT / "post-release"
EXPECTED, MODE, ARCHIVE = os.environ["EXPECTED"], os.environ["MODE"], os.environ["ARCHIVE"]


def require(value, code):
    if not value:
        print(f"proof post_release={code}", flush=True)
        shot(code)
        sys.exit(1)
    return value


def shot(name):
    subprocess.run(["screencapture", "-x", str(OUT / f"{name}.png")], timeout=30, check=False)


def info(app):
    return plistlib.loads((app / "Contents" / "Info.plist").read_bytes())


def executable(app):
    return app / "Contents" / "MacOS" / info(app)["CFBundleExecutable"]


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def processes(binary):
    rows = subprocess.run(["ps", "-axo", "pid=,args="], capture_output=True, text=True, check=True).stdout
    found = []
    for row in rows.splitlines():
        pid, _, args = row.strip().partition(" ")
        if args.strip() == str(binary) or args.strip().startswith(str(binary) + " "):
            found.append(int(pid))
    return found


def until(check, code, seconds):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        value = check()
        if value:
            return value
        time.sleep(1)
    require(False, code)


def stop_all(binary):
    for pid in processes(binary):
        subprocess.run(["kill", str(pid)], check=False)


def main():
    OUT.mkdir()
    require(info(APP)["CFBundleShortVersionString"] == "0.4.8", "not_048")
    old_binary = executable(APP)
    old = digest(old_binary)
    subprocess.run(["open", str(APP)], check=True, timeout=60)
    pid = until(lambda: (processes(old_binary) or [None])[0], "not_started", 60)
    print(f"proof post_release=started version=0.4.8 pid={pid}", flush=True)
    ui = subprocess.run(["swift", str(HERE / "post_release_mac.swift"), str(pid), MODE, EXPECTED], timeout=900)
    shot("after-ui")
    require(ui.returncode == 0, "ui")
    if MODE == "negative":
        require(info(APP)["CFBundleShortVersionString"] == "0.4.8" and digest(old_binary) == old, "changed")
        stop_all(old_binary)
        print("proof post_release=negative_complete", flush=True)
        return

    def updated():
        try:
            if info(APP)["CFBundleShortVersionString"] != EXPECTED:
                return None
            binary = executable(APP)
            return [p for p in processes(binary) if p != pid] and binary
        except (OSError, KeyError, plistlib.InvalidFileException):
            return None

    binary = until(updated, "not_restarted_into_update", 300)
    time.sleep(8)
    shot("restarted")
    running = processes(binary)
    require(running and pid not in running, "restarted_process_gone")
    require(digest(binary) != old, "binary_unchanged")
    subprocess.run(["codesign", "--verify", "--strict", "--deep", str(APP)], check=True, timeout=300)
    subprocess.run(["spctl", "--assess", "--type", "execute", str(APP)], check=True, timeout=300)
    # The installed bundle is the published one.
    published = ROOT / "published"
    published.mkdir()
    subprocess.run(["gh", "release", "download", f"v{EXPECTED}", "--repo", "peng2132/WaftMail",
                    "-p", ARCHIVE], cwd=published, check=True, timeout=600)
    with tarfile.open(published / ARCHIVE) as archive:
        archive.extractall(published / "x", filter="tar")
    reference = published / "x" / "Waft.app"
    require(info(reference)["CFBundleShortVersionString"] == EXPECTED, "published_version")
    require(digest(executable(reference)) == digest(binary), "binary_differs_from_published")
    require((reference / "Contents" / "Info.plist").read_bytes() == (APP / "Contents" / "Info.plist").read_bytes(),
            "plist_differs_from_published")
    print(f"proof post_release=updated from=0.4.8 to={EXPECTED} restarted=1 published_binary=1 "
          f"notarized=1 pid={running[0]}", flush=True)
    stop_all(binary)
    shutil.rmtree(published, ignore_errors=True)


if __name__ == "__main__":
    main()
