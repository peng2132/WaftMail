"""Install the tray acceptance fixture in the disposable runner checkout only."""
import os
import sys
from pathlib import Path

assert os.environ.get("GITHUB_ACTIONS") == "true"
assert os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted"

# `two-icons` rebuilds the v0.4.0-v0.4.3 tray code, to show the observer does tell them apart.
if len(sys.argv) > 1 and sys.argv[1] == "two-icons":
    import subprocess
    subprocess.check_call(["git", "fetch", "--depth=1", "origin", "refs/tags/v0.4.3:refs/tags/v0.4.3"])
    subprocess.check_call(["git", "checkout", "v0.4.3", "--", "src-tauri/src/tray.rs"])

# A debug console can cover the Windows desktop. Use the GUI subsystem of the shipped app.
main = Path("src-tauri/src/main.rs")
source = main.read_text(encoding="utf-8")
guard = 'cfg_attr(not(debug_assertions), windows_subsystem = "windows")'
assert guard in source
main.write_text(source.replace(guard, 'windows_subsystem = "windows"'), encoding="utf-8")

lib = Path("src-tauri/src/lib.rs")
text = lib.read_text(encoding="utf-8")
anchor = "            tray::track_unread(app.handle(), &db);"
assert text.count(anchor) == 1
text = text.replace(anchor, anchor + "\n            tray_acceptance::start(app.handle().clone(), db.clone());")
text += '\n#[path = "../../tests/native/tray_acceptance.rs"]\nmod tray_acceptance;\n'
lib.write_text(text, encoding="utf-8")
