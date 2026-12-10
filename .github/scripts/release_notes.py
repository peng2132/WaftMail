"""Validate the authored notes, render the GitHub Release body and build the update history."""

from pathlib import Path
import re
import sys


BULLETS = r"- \S[^\n]*(?:\n- \S[^\n]*)*"
# Up to v0.4.4 a version was one plain list per language.
PLAIN = re.compile(rf"## 更新内容\n\n({BULLETS})\n\n## What's new\n\n({BULLETS})")
LANGUAGES = re.compile(r"## 更新内容\n\n(.+?)\n\n## What's new\n\n(.+)", re.S)
GROUP = re.compile(rf"### ([^\n]+)\n\n({BULLETS})")
# The kinds of change, in the order they are listed, under their Chinese and English headings.
KINDS = (("new", "新增", "New"), ("improved", "改进", "Improved"), ("fixed", "修复", "Fixed"))
# From this version on the app lists every missed version by kind before it updates.
FIRST_GROUPED = (0, 4, 5)
# The update dialog shows the newest versions; older ones are counted but not listed.
HISTORY_LIMIT = 40
VERSION_FILE = re.compile(r"v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.md")


def file_version(path: Path) -> tuple[int, int, int] | None:
    name = VERSION_FILE.fullmatch(path.name)
    return tuple(int(part) for part in name.groups()) if name else None


def read_groups(text: str, column: int) -> dict[str, list[str]] | None:
    """The lists under '### 新增', '### 改进' and '### 修复' (or their English names)."""
    groups: dict[str, list[str]] = {}
    expected = [kind[column] for kind in KINDS]
    position = 0
    for block in text.split("\n\n### "):
        section = GROUP.fullmatch(block if block.startswith("### ") else f"### {block}")
        if not section or section[1] not in expected[position:]:
            return None
        position = expected.index(section[1]) + 1
        groups[KINDS[position - 1][0]] = [line[2:].strip() for line in section[2].split("\n")]
    return groups


def read_grouped(notes: str) -> dict[str, dict[str, list[str]]] | None:
    languages = LANGUAGES.fullmatch(notes)
    if not languages:
        return None
    chinese = read_groups(languages[1], 1)
    english = read_groups(languages[2], 2)
    if not chinese or not english:
        return None
    if [(kind, len(lines)) for kind, lines in chinese.items()] != [
        (kind, len(lines)) for kind, lines in english.items()
    ]:
        return None
    return {"zh": chinese, "en": english}


def read_notes(path: Path) -> tuple[str, str]:
    """The whole file for the Release body, and its Chinese changes as one plain list.

    Versions of the app before 0.4.5 show that list as it is, so it carries no headings.
    """
    notes = path.read_text(encoding="utf-8").strip()
    version = file_version(path)
    if version is None or version >= FIRST_GROUPED:
        grouped = read_grouped(notes)
        if not grouped:
            raise ValueError(
                f"{path} must list its changes under '### 新增', '### 改进' and '### 修复' in "
                "'## 更新内容', and the same changes under '### New', '### Improved' and "
                "'### Fixed' in '## What's new'."
            )
        return notes, "\n".join(f"- {line}" for lines in grouped["zh"].values() for line in lines)
    plain = PLAIN.fullmatch(notes)
    if not plain:
        raise ValueError(f"{path} must have an update list under '## 更新内容' and '## What's new'.")
    return notes, plain[1]


def read_history(folder: Path, newest: tuple[int, int, int]) -> list[dict]:
    """Every grouped version up to the one being released, newest first."""
    versions = sorted(
        (version, path)
        for path in folder.glob("v*.md")
        if (version := file_version(path)) and FIRST_GROUPED <= version <= newest
    )
    history = []
    for version, path in reversed(versions[-HISTORY_LIMIT:]):
        read_notes(path)
        grouped = read_grouped(path.read_text(encoding="utf-8").strip())
        history.append({"version": ".".join(map(str, version)), "notes": grouped})
    return history


def check_all(folder: Path) -> int:
    paths = sorted(path for path in folder.glob("v*.md"))
    for path in paths:
        if file_version(path) is None:
            raise ValueError(f"{path} is not named v<major>.<minor>.<patch>.md")
        read_notes(path)
    return len(paths)


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--check-all":
        try:
            print(f"Release notes: {check_all(Path(sys.argv[2]))} versions are well formed.")
        except (OSError, ValueError) as error:
            sys.exit(f"Release notes: {error}")
        sys.exit(0)
    if len(sys.argv) != 2:
        sys.exit("Usage: release_notes.py docs/releases/v<version>.md | --check-all docs/releases")
    path = Path(sys.argv[1])
    try:
        notes, _ = read_notes(path)
        downloads = path.with_name("downloads.md").read_text(encoding="utf-8").strip()
    except (OSError, ValueError) as error:
        sys.exit(f"Release notes: {error}")
    print(f"<!-- waftmail-release-workflow -->\n\n{notes}\n\n{downloads}")
