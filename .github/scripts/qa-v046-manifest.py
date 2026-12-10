"""Writes the test update manifest for the Mac build: the real notes plus a synthetic v0.4.7 on top."""
import json
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from release_notes import read_history, read_notes  # noqa: E402

served = Path(sys.argv[1])
target = sys.argv[2]
notes_folder = served / "notes"
shutil.copytree(Path(__file__).parents[2] / "docs" / "releases", notes_folder)
(notes_folder / "v0.4.7.md").write_text(
    """## 更新内容

### 修复

- 合成的修复条目，用来核对更新后的重启。

## What's new

### Fixed

- A synthetic fix used to check the restart after an update.
""",
    encoding="utf-8",
)
archive = "Waft.app.tar.gz"
_, notes = read_notes(notes_folder / "v0.4.7.md")
manifest = {
    "version": "0.4.7",
    "notes": notes,
    "history": read_history(notes_folder, (0, 4, 7)),
    "platforms": {
        target: {
            "signature": (served / "new" / (archive + ".sig")).read_text(encoding="utf-8").strip(),
            "url": "http://127.0.0.1:38946/" + archive,
        }
    },
}
assert [entry["version"] for entry in manifest["history"]][:2] == ["0.4.7", "0.4.6"], manifest["history"]
(served / "new" / "latest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
print("Test manifest lists", [entry["version"] for entry in manifest["history"]])
