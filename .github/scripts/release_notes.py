"""Validate the authored notes and render the GitHub Release body."""

from pathlib import Path
import re
import sys


BULLETS = r"- \S[^\n]*(?:\n- \S[^\n]*)*"
UPDATE_SECTIONS = re.compile(rf"## 更新内容\n\n({BULLETS})\n\n## What's new\n\n{BULLETS}")


def read_notes(path: Path) -> tuple[str, str]:
    notes = path.read_text(encoding="utf-8").strip()
    sections = UPDATE_SECTIONS.fullmatch(notes)
    if not sections:
        raise ValueError(f"{path} must have an update list under '## 更新内容' and '## What's new'.")
    return notes, sections[1]


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: release_notes.py docs/releases/v<version>.md")
    path = Path(sys.argv[1])
    try:
        notes, _ = read_notes(path)
        downloads = path.with_name("downloads.md").read_text(encoding="utf-8").strip()
    except (OSError, ValueError) as error:
        sys.exit(f"Release notes: {error}")
    print(f"<!-- waftmail-release-workflow -->\n\n{notes}\n\n{downloads}")
