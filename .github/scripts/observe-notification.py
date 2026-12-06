"""Observe an installed Waft window, the OS banner pixels and the system audio output."""
import array
import csv
import datetime
import threading
import json
import io
import struct
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import wave

from PIL import ImageGrab

root = Path(os.environ["WAFT_NOTIFICATION_SMOKE_DIR"])
mac = sys.platform == "darwin"
assert os.environ["RUNNER_ENVIRONMENT"] == "github-hosted"


def wait_file(name, timeout=45):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        file = root / (name + ".json")
        if file.exists():
            return json.loads(file.read_text(encoding="utf-8"))
        time.sleep(.15)
    raise RuntimeError(f"Timed out waiting for {name}")


def start_mac_notification_ui():
    # The GitHub image unloads NotificationCenter. Start it after setting Waft's permission
    # so the image's unrelated Login Items reminder cannot cover the permission controls.
    import plistlib
    plist = "/System/Library/LaunchAgents/com.apple.notificationcenterui.plist"
    with open(plist, "rb") as file:
        label = plistlib.load(file)["Label"]
    domain = f"gui/{os.getuid()}"
    target = f"{domain}/{label}"
    before = subprocess.check_output(["launchctl", "print-disabled", domain], text=True)
    (root / "mac-agent-before.txt").write_text("\n".join(l for l in before.splitlines() if "notification" in l))
    subprocess.run(["launchctl", "enable", target], check=True)
    if subprocess.run(["launchctl", "print", target], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode:
        subprocess.run(["launchctl", "bootstrap", domain, plist], check=True)
    subprocess.run(["launchctl", "kickstart", target], check=True)
    (root / "mac-agent-after.txt").write_bytes(subprocess.check_output(["launchctl", "print", target]))
    time.sleep(5)


def click_mac_permission_switch(attempt, enable=True):
    # Some hosted desktops expose the Settings pixels but no AX windows to Python.
    # Target the actual Waft permission row inside the visible Settings window.
    import Quartz as cg
    windows = cg.CGWindowListCopyWindowInfo(cg.kCGWindowListOptionOnScreenOnly, cg.kCGNullWindowID)
    panel = next((w["kCGWindowBounds"] for w in windows if w.get("kCGWindowOwnerName") == "System Settings"
                  and w["kCGWindowBounds"]["Width"] > 500), None)
    if not panel:
        return
    screen = ImageGrab.grab()
    scale = screen.width / cg.CGDisplayBounds(cg.CGMainDisplayID()).size.width
    image = root / "waft-permission-settings.png"
    screen.save(image)
    output = subprocess.check_output(["tesseract", str(image), "stdout", "--psm", "11", "tsv"],
                                     stderr=subprocess.DEVNULL, text=True)
    words = [w for w in csv.DictReader(output.splitlines(), delimiter="\t") if w["text"].strip()]
    if not any(w["text"].lower() == "waft" for w in words):
        return
    for i, word in enumerate(words[:-1]):
        if word["text"].lower() != "allow" or words[i + 1]["text"].lower() != "notifications":
            continue
        x = int(panel["X"] + panel["Width"] - 52)
        y = int((int(word["top"]) + int(word["height"]) / 2) / scale)
        # Enabled switches are blue on this clean runner. Only request the intended transition.
        row = screen.crop((int((x-17)*scale), int((y-5)*scale), int((x+17)*scale), int((y+5)*scale))).convert("RGB")
        if any(b > r + 40 and b > g + 15 for r, g, b in row.getdata()) == enable:
            return
        if attempt % 2:
            for kind in (cg.kCGEventLeftMouseDown, cg.kCGEventLeftMouseUp):
                cg.CGEventPost(cg.kCGHIDEventTap, cg.CGEventCreateMouseEvent(None, kind, (x, y), cg.kCGMouseButtonLeft))
        else:
            subprocess.run(["osascript", "-e", f'tell application "System Events" to click at {{{x}, {y}}}'], timeout=8, check=False)
        with (root / "permission-actions.txt").open("a") as out:
            print("Clicked Waft's Allow notifications switch at", x, y, file=out)
        return


def prepare_windows_volume():
    from pycaw.pycaw import AudioUtilities
    from pycaw.constants import DEVICE_STATE, EDataFlow
    try:
        devices = AudioUtilities.GetAllDevices(data_flow=EDataFlow.eRender.value, device_state=DEVICE_STATE.ACTIVE.value)
        default = AudioUtilities.GetSpeakers()
        cable = next((d for d in devices if "vb-audio virtual cable" in d.FriendlyName.lower()), None)
        if cable:
            AudioUtilities.SetDefaultDevice(cable.id)
        endpoint = AudioUtilities.GetSpeakers().EndpointVolume
        with (root / "windows-volume.txt").open("w") as status:
            print("Render endpoints:", [d.FriendlyName for d in devices], "initial:", default.FriendlyName, "selected:", AudioUtilities.GetSpeakers().FriendlyName, file=status)
            print("Initial device mute/volume:", endpoint.GetMute(), endpoint.GetMasterVolumeLevelScalar(), file=status)
            endpoint.SetMute(0, None)
            endpoint.SetMasterVolumeLevelScalar(.72, None)
            for session in AudioUtilities.GetAllSessions():
                if session.ProcessId == 0:
                    volume = session.SimpleAudioVolume
                    print("System sound mute/volume:", volume.GetMute(), volume.GetMasterVolume(), file=status)
                    volume.SetMute(0, None)
                    volume.SetMasterVolume(.8, None)
    except Exception as error:
        (root / "windows-volume-error.txt").write_text(str(error))


def prepare_windows_desktop():
    # A fresh Windows 11 runner can still be displaying its full-screen privacy wizard.
    # Only finish that specific screen in the disposable VM; leave any unrelated prompt alone.
    import ctypes
    ui = ctypes.windll.user32
    ui.SetProcessDPIAware()
    ocr = shutil.which("tesseract") or str(Path(os.environ["ProgramFiles"]) / "Tesseract-OCR" / "tesseract.exe")
    for step in range(8):
        image = root / f"windows-desktop-setup-{step}.png"
        ImageGrab.grab().save(image)
        output = subprocess.check_output([ocr, str(image), "stdout", "--psm", "11", "tsv"], stderr=subprocess.DEVNULL, text=True)
        words = [w for w in csv.DictReader(output.splitlines(), delimiter="\t") if w["text"].strip()]
        labels = " ".join(w["text"].lower() for w in words)
        privacy = ("privacy settings" in labels or all(s in labels for s in ("location", "find my device", "inking"))
                   or all(s in labels for s in ("diagnostic data", "advertising")))
        paging = "system properties" in labels and "temporary paging file" in labels
        if not privacy and not paging:
            break
        if privacy:
            # Windows also says "select Accept" in the instructions. Select the actual blue action at the foot of the verified wizard.
            import numpy as np
            from PIL import Image
            pixels = np.asarray(Image.open(image).convert("RGB"), dtype=int)
            h, w = pixels.shape[:2]
            x0, y0 = int(w * .75), int(h * .7)
            r, g, b = pixels[y0:int(h*.94), x0:, :].transpose(2, 0, 1)
            yy, xx = np.nonzero((b > 130) & (b > r + 85) & (b > g + 35) & (g > 55))
            if len(xx) < 600:
                break
            x, y = x0 + int(np.median(xx)), y0 + int(np.median(yy))
            action = "primary button"
        else:
            button = next((w for w in reversed(words) if w["text"].lower() == "ok"), None)
            if not button:
                break
            x = int(button["left"]) + int(button["width"]) // 2
            y = int(button["top"]) + int(button["height"]) // 2
            action = "OK"
        ui.SetCursorPos(x, y)
        ui.mouse_event(2, 0, 0, 0, 0)
        time.sleep(.08)
        ui.mouse_event(4, 0, 0, 0, 0)
        with (root / "windows-desktop-setup.txt").open("a") as status:
            print("Windows VM setup:", "privacy preferences" if privacy else "paging information", action, x, y, file=status)
        time.sleep(1.3)


def windows_audio(cable=False):
    import pyaudiowpatch as pa
    import numpy as np
    prefix = "cable-" if cable else ""
    try:
        with pa.PyAudio() as audio:
            if cable:
                host = audio.get_host_api_info_by_type(pa.paWASAPI)["index"]
                device = next(d for d in audio.get_device_info_generator() if d["hostApi"] == host
                              and d["maxInputChannels"] and not d["isLoopbackDevice"] and "cable output" in d["name"].lower())
            else:
                device = audio.get_default_wasapi_loopback()
            (root / (prefix + "audio-device.txt")).write_text(device["name"], encoding="utf-8")
            channels = int(device["maxInputChannels"])
            (root / (prefix + "audio-rate.txt")).write_text(str(int(device["defaultSampleRate"])))
            with audio.open(format=pa.paInt16, channels=channels,
                            rate=int(device["defaultSampleRate"]), input=True, frames_per_buffer=1024,
                            input_device_index=device["index"]) as stream, (root / (prefix + "levels.csv")).open("w", buffering=1) as out, (root / (prefix + "desktop.pcm")).open("wb", buffering=0) as pcm:
                while True:
                    raw = np.frombuffer(stream.read(1024, exception_on_overflow=False), dtype="<i2")
                    mono = raw.reshape(-1, channels).mean(axis=1).astype("<i2")
                    pcm.write(mono.tobytes())
                    values = mono.astype(float) / 32768
                    print(time.time(), math.sqrt(np.mean(values ** 2)), len(values), sep=",", file=out)
    except Exception as error:
        (root / (prefix + "audio-error.txt")).write_text(str(error), encoding="utf-8")


def windows_meters():
    import comtypes
    from pycaw.api.endpointvolume import IAudioMeterInformation
    from pycaw.pycaw import AudioUtilities
    try:
        speakers = AudioUtilities.GetSpeakers()
        endpoint = speakers._dev.Activate(IAudioMeterInformation._iid_, comtypes.CLSCTX_ALL, None).QueryInterface(IAudioMeterInformation)
        sessions, refresh_at = [], 0
        with (root / "windows-meters.csv").open("w", buffering=1) as out:
            while True:
                if time.monotonic() > refresh_at:
                    sessions = [s._ctl.QueryInterface(IAudioMeterInformation) for s in AudioUtilities.GetAllSessions() if s.ProcessId == 0]
                    refresh_at = time.monotonic() + .45
                print(time.time(), endpoint.GetPeakValue(), max((s.GetPeakValue() for s in sessions), default=0), sep=",", file=out)
                time.sleep(.015)
    except Exception as error:
        (root / "windows-meters-error.txt").write_text(str(error))


def dshow_audio():
    errors = (root / "dshow-device.log").open("wb")
    recorder = subprocess.Popen(["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "warning", "-f", "dshow",
                                 "-audio_buffer_size", "30", "-i", "audio=CABLE Output (VB-Audio Virtual Cable)",
                                 "-ac", "1", "-ar", "48000", "-f", "s16le", "pipe:1"], stdout=subprocess.PIPE, stderr=errors)
    (root / "dshow-audio-rate.txt").write_text("48000")
    collect_pcm(recorder, "dshow-", errors)


def collect_pcm(recorder, prefix, errors):
    with (root / (prefix + "levels.csv")).open("w", buffering=1) as levels, (root / (prefix + "desktop.pcm")).open("wb", buffering=0) as pcm:
        while data := recorder.stdout.read(1920):
            samples = array.array("h", data)
            pcm.write(data)
            rms = math.sqrt(sum(s*s for s in samples) / len(samples)) / 32768
            print(time.time(), rms, len(samples), sep=",", file=levels)
    errors.close()


def mac_audio():
    # Capture the virtual output that macOS uses for both system sounds and normal audio.
    # Recording only audio leaves the display available for notification banners.
    errors = (root / "audio-device.log").open("wb")
    recorder = subprocess.Popen(["sox", "-q", "--buffer", "1024", "-t", "coreaudio", "BlackHole 2ch",
                                 "-c", "1", "-r", "48000", "-b", "16", "-e", "signed-integer", "-t", "raw", "-"],
                                stdout=subprocess.PIPE, stderr=errors)
    reader = threading.Thread(target=collect_pcm, args=(recorder, "", errors), daemon=True)
    reader.start()
    return recorder, reader


def mac_banner_windows(label, seen):
    import Quartz as cg
    info = cg.CGWindowListCopyWindowInfo(cg.kCGWindowListOptionOnScreenOnly, cg.kCGNullWindowID)
    for w in info:
        owner = w.get("kCGWindowOwnerName", "")
        bounds = w["kCGWindowBounds"]
        if "notification" not in owner.lower() or bounds["Width"] < 140 or bounds["Height"] < 30:
            continue
        number = int(w["kCGWindowNumber"])
        if number in seen:
            continue
        seen.add(number)
        with (root / f"{label}-system-windows.txt").open("a") as out:
            print(time.time(), owner, number, bounds, file=out)
        path = root / f"{label}-native-window-{number}.png"
        subprocess.run(["screencapture", "-x", "-o", "-l", str(number), str(path)], check=False,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def frames(label, seconds):
    samples = []
    until = time.monotonic() + seconds
    previous = None
    seen = set()
    while time.monotonic() < until:
        image = ImageGrab.grab().convert("RGB")
        width, height = image.size
        # Native banners are at the top right on macOS and bottom right on Windows.
        box = (max(0, width - 850), 0 if mac else max(0, height - 520), width, min(height, 520) if mac else height)
        crop = image.crop(box)
        pixels = crop.tobytes()
        if pixels != previous:
            name = root / f"{label}-{len(samples)}.png"
            crop.save(name)
            samples.append(name)
            previous = pixels
        if mac:
            mac_banner_windows(label, seen)
        time.sleep(.22)
    return samples + list(root.glob(f"{label}-native-window-*.png"))


def contains_banner(files):
    for path in files:
        cmd = [tesseract, str(path), "stdout", "--psm", "11"]
        text = subprocess.check_output(cmd, stderr=subprocess.DEVNULL, text=True)
        if not mac and "you have new mail" not in " ".join(text.lower().split()):
            # Wallpaper and unrelated windows can interleave OCR lines with the native toast.
            # Read the banner area again at a larger scale while retaining the untouched screenshot.
            from PIL import Image
            with Image.open(path) as frame:
                w, h = frame.size
                toast = frame.crop((max(0, w - 395), max(0, h - 180), w, h - 42)).convert("L")
                tmp = io.BytesIO()
                toast.resize((toast.width * 3, toast.height * 3)).save(tmp, format="PNG")
            text += "\n" + subprocess.check_output([tesseract, "stdin", "stdout", "--psm", "6"], input=tmp.getvalue(),
                                                    stderr=subprocess.DEVNULL).decode("utf-8")
        path.with_suffix(".txt").write_text(text, encoding="utf-8")
        if "you have new mail" in " ".join(text.lower().split()):
            return path.name
    return None


if sys.argv[1:2] == ["--prepare-windows-desktop"]:
    prepare_windows_desktop()
    sys.exit(0)

# Separate PortAudio processes prevent two streams from reinitializing the same native library.
if sys.argv[1:2] == ["--record-windows"]:
    if sys.argv[2] == "meters":
        windows_meters()
    elif sys.argv[2] == "dshow":
        dshow_audio()
    else:
        windows_audio(cable=sys.argv[2] == "cable")
    sys.exit(0)
if sys.argv[1:2] == ["--volume-windows"]:
    prepare_windows_volume()
    sys.exit(0)

initial = wait_file("permission-before")
if mac and initial["state"] != "allowed":
    (root / "request-permission").touch()
    for attempt in range(16):
        if (root / "permission-after.json").exists():
            break
        if attempt % 3 == 0:
            subprocess.run(["open", "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=app.waftmail.desktop"], check=True)
        time.sleep(1)
        click_mac_permission_switch(attempt)
    subprocess.run(["osascript", "-e", 'tell application "System Settings" to quit'], check=False)
permission = wait_file("permission-after", 50)
if mac:
    start_mac_notification_ui()
assert wait_file("ready-import")["minimized"]
tesseract = shutil.which("tesseract") or str(Path(os.environ.get("ProgramFiles", "")) / "Tesseract-OCR" / "tesseract.exe")
if mac:
    recorder, audio_reader = mac_audio()
else:
    subprocess.run([sys.executable, __file__, "--volume-windows"], check=False)
    recorders = [subprocess.Popen([sys.executable, __file__, "--record-windows", device])
                 for device in ("system", "cable", "dshow", "meters")]
time.sleep(2)
(root / "import").touch()
history = wait_file("import")
silent_frames = frames("history", 4)
assert wait_file("ready-deliver")["minimized"]
(root / "deliver").touch()
mail = wait_file("deliver")
delivery_frames = frames("new-mail", 7)
# Calibrate the measuring path after the observation window with an independent known sound.
calibration = time.time()
if mac:
    subprocess.run(["afplay", "/System/Library/Sounds/Glass.aiff"], check=False)
else:
    import winsound
    # Calibrate independently of the VM's Windows sound scheme.
    tone = io.BytesIO()
    with wave.open(tone, "wb") as clip:
        clip.setparams((1, 2, 48000, 0, "NONE", "not compressed"))
        clip.writeframes(b"".join(struct.pack("<h", int(6500 * math.sin(2 * math.pi * 660 * i / 48000))) for i in range(24000)))
    # SND_SYSTEM routes the control through the Windows system-notification audio session.
    winsound.PlaySound("SystemNotification", winsound.SND_ALIAS | 0x00200000)
    winsound.PlaySound(tone.getvalue(), winsound.SND_MEMORY)
    # Verify the selected native render endpoint too; both tones are outside the mail window.
    import pyaudiowpatch as pa
    import numpy as np
    try:
        with pa.PyAudio() as output:
            host = output.get_host_api_info_by_type(pa.paWASAPI)
            device = output.get_device_info_by_index(host["defaultOutputDevice"])
            rate = int(device["defaultSampleRate"])
            channels = min(2, int(device["maxOutputChannels"]))
            pcm = (np.sin(np.arange(rate // 2) * (2 * np.pi * 660 / rate)) * 6500).astype("<i2")
            with output.open(format=pa.paInt16, channels=channels, rate=rate, output=True, output_device_index=device["index"]) as stream:
                stream.write(np.repeat(pcm, channels).tobytes())
    except Exception as error:
        (root / "render-control-error.txt").write_text(str(error))
time.sleep(1)
if mac:
    recorder.terminate()
    audio_reader.join(timeout=3)
else:
    for process in recorders:
        process.terminate()
def level(rows, start, duration):
    samples = [r for t, r, _ in rows if start <= t <= start + duration]
    return {"buffers": len(samples), "peakRms": max(samples, default=0)}

# Choose the measuring endpoint by the independent calibration tone, before scoring the mail.
sources = {}
for prefix in (("",) if mac else ("", "cable-", "dshow-")):
    levels = root / (prefix + "levels.csv")
    if levels.exists():
        with levels.open() as file:
            sources[prefix] = [(float(t), float(rms), int(n)) for t, rms, n in csv.reader(file) if n and rms]
prefix = max(sources, key=lambda p: level(sources[p], calibration, 3)["peakRms"], default="")
rows = sources.get(prefix, [])
baseline = level(rows, history["timeMs"] / 1000, 3.6)
sound = level(rows, mail["timeMs"] / 1000, 5)
control = level(rows, calibration, 3)
pcm_path = root / (prefix + "desktop.pcm")
if rows and pcm_path.exists():
    rate = 48000 if mac else int((root / (prefix + "audio-rate.txt")).read_text())
    start = mail["timeMs"] / 1000
    with pcm_path.open("rb") as pcm, wave.open(str(root / "new-mail.wav"), "wb") as clip:
        clip.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        for timestamp, _, count in rows:
            data = pcm.read(count * 2)
            if start - .25 <= timestamp < start + 4.5:
                clip.writeframesraw(data)
banner = contains_banner(delivery_frames)
historical_banner = contains_banner(silent_frames)
banner_source = "desktop pixels" if banner else None
if mac:
    # WindowServer can omit notification layers from screenshots. usernoted separately records
    # the actual banner presentation, after scheduling and permission checks.
    predicate = 'process == "usernoted" AND eventMessage BEGINSWITH "Presenting" AND eventMessage CONTAINS "as banner"'
    presentation = subprocess.check_output(["/usr/bin/log", "show", "--last", "3m", "--info", "--style", "compact",
                                            "--timezone", "UTC", "--predicate", predicate], text=True)
    lines = [line for line in presentation.splitlines() if 'NotificationRecord app:"app.waftmail.desktop"' in line]
    (root / "new-mail-system-presentation.txt").write_text("\n".join(lines), encoding="utf-8")
    def presented(start_ms, end_ms):
        for line in lines:
            stamp = datetime.datetime.strptime(line[:23], "%Y-%m-%d %H:%M:%S.%f").replace(tzinfo=datetime.timezone.utc)
            if start_ms <= stamp.timestamp() * 1000 < end_ms:
                return True
        return False
    # The unified log clock can differ slightly from the app wall clock. The two fixture events are over four seconds apart.
    arrival_window = mail["timeMs"] - 500
    if not banner and presented(arrival_window, mail["timeMs"] + 7000):
        banner, banner_source = "new-mail-system-presentation.txt", "macOS notification service"
    if not historical_banner and presented(history["timeMs"] - 500, arrival_window):
        historical_banner = "macOS notification service"
report = dict(permission=permission, history=history, mail=mail, banner=banner, bannerSource=banner_source, historicalBanner=historical_banner,
              historyAudio=baseline, notificationAudio=sound, calibrationAudio=control, measuringEndpoint=prefix or "system",
              soundObserved=control["peakRms"] > .0005 and sound["peakRms"] > max(.0005, baseline["peakRms"] * 4))
report["pcmSoundObserved"] = report["soundObserved"]
meter_path = root / "windows-meters.csv"
if meter_path.exists():
    with meter_path.open() as file:
        meters = [(float(t), float(endpoint), float(system)) for t, endpoint, system in csv.reader(file)]
    def peaks(start, duration):
        values = [(e, s) for t, e, s in meters if start <= t < start + duration]
        return {"endpointPeak": max((e for e, _ in values), default=0), "systemSoundPeak": max((s for _, s in values), default=0)}
    quiet, arrival, reference = peaks(history["timeMs"] / 1000, 3.6), peaks(mail["timeMs"] / 1000, 5), peaks(calibration, 4)
    report["windowsAudioMixer"] = {"history": quiet, "mail": arrival, "calibration": reference}
    # A native system-sounds session peak AND physical render endpoint peak must each clear their controls.
    report["mixerSoundObserved"] = all(reference[k] > .001 and arrival[k] > max(.001, quiet[k] * 4) for k in quiet)
    report["soundObserved"] |= report["mixerSoundObserved"]
assert wait_file("finished")["ok"]
if mac:
    # Restore the runner's original notification agent state after the sound and banner measurements;
    # its queued setup reminders can otherwise cover the actual permission switch.
    import plistlib
    with open("/System/Library/LaunchAgents/com.apple.notificationcenterui.plist", "rb") as file:
        label = plistlib.load(file)["Label"]
    if f'"{label}" => disabled' in (root / "mac-agent-before.txt").read_text():
        target = f"gui/{os.getuid()}/{label}"
        subprocess.run(["launchctl", "disable", target], check=True)
        subprocess.run(["launchctl", "bootout", target], check=False)
    time.sleep(1)
    subprocess.run(["open", "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=app.waftmail.desktop"], check=True)
    for attempt in range(5):
        time.sleep(.8)
        click_mac_permission_switch(attempt, enable=False)
    (root / "check-system-off").touch()
    subprocess.run(["open", "-n", "/Applications/Waft.app"], check=True)
else:
    script = Path(__file__).with_name("notification-windows-session.ps1")
    subprocess.run(["powershell.exe", "-NoProfile", "-File", str(script), "-CheckDenied"], check=True, timeout=65)
report["systemPermissionDisabled"] = wait_file("system-off", 20)
(root / "observation.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
print(json.dumps(report, indent=2), flush=True)
assert report["systemPermissionDisabled"]["state"] == "denied", "Waft did not report the actual disabled system setting"
assert history["requested"] is False and mail["requested"] and not mail["duplicate"]
assert permission["state"] == "allowed", "Waft could not confirm that the system allowed notifications"
assert historical_banner is None and baseline["peakRms"] < .0005, "Historical import produced a banner or sound"
assert banner, "No visible new-mail banner matched the isolated desktop screenshots"
assert report["soundObserved"], "No new-mail sound measured against calibrated system audio"
