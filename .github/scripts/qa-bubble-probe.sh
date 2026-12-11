#!/bin/bash
# Draws Waft's menu bar bubble and variants of it (qa-bubble-probe.m) and keeps screenshots of the
# screen and of each panel alone, right away and a few seconds later.
set -euo pipefail
out="$RUNNER_TEMP/bubble-probe"
mkdir -p "$out"
clang -fobjc-arc -fblocks -framework AppKit -framework QuartzCore \
    src-tauri/src/menu_bar/item.m .github/scripts/qa-bubble-probe.m -o "$RUNNER_TEMP/bubble-probe-bin"
"$RUNNER_TEMP/bubble-probe-bin" > "$out/windows.txt" 2>&1 &
probe=$!
trap 'kill "$probe" 2>/dev/null || true' EXIT
sleep 2.5
cat "$out/windows.txt"
screencapture -x "$out/screen-early.png"
while read -r name window; do
    screencapture -x -o -l"${window#window=}" "$out/$name-early.png" || echo "could not capture $name"
done < <(grep 'window=' "$out/windows.txt")
sleep 4
screencapture -x "$out/screen-late.png"
