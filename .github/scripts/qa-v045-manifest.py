"""Writes the test update manifest: the real v0.4.5 notes plus a synthetic v0.4.6 on top."""
import json
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from release_notes import read_history, read_notes  # noqa: E402

served = Path(sys.argv[1])
notes_folder = served / "notes"
shutil.copytree(Path(__file__).parents[2] / "docs" / "releases", notes_folder)
(notes_folder / "v0.4.6.md").write_text(
    """## 更新内容

### 改进

- 合成的改进条目，用来核对跨版本的更新说明。

### 修复

- 合成的修复条目。

## What's new

### Improved

- A synthetic improvement used to check notes across versions.

### Fixed

- A synthetic fix.
""",
    encoding="utf-8",
)
installer = "Waft_0.4.6_x64-setup.exe"
_, notes = read_notes(notes_folder / "v0.4.6.md")
manifest = {
    "version": "0.4.6",
    "notes": notes,
    "history": read_history(notes_folder, (0, 4, 6)),
    "platforms": {
        "windows-x86_64": {
            "signature": (served / "new" / (installer + ".sig")).read_text(encoding="utf-8").strip(),
            "url": "http://127.0.0.1:38945/" + installer,
        }
    },
}
assert [entry["version"] for entry in manifest["history"]] == ["0.4.6", "0.4.5"], manifest["history"]
(served / "new" / "latest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
print("Test manifest lists", [entry["version"] for entry in manifest["history"]])
