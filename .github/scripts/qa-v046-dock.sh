#!/bin/bash
# Installs the build under test in /Applications, pins it to the Dock, lets it update itself
# to a newer build of the same code from a loopback address, and counts its Dock tiles.
set -euo pipefail
served="${WAFT_QA_SERVED:?Set the folder with the old app and the new update}"
qa_dir="$RUNNER_TEMP/waft-v046-dock"
shots="$RUNNER_TEMP/waft-v046-dock-shots"
mkdir -p "$qa_dir" "$shots"
app=/Applications/Waft.app
db="$HOME/Library/Application Support/app.waftmail.desktop/waftmail.sqlite"
old=0.4.6
new=0.4.7

sw_vers
xcrun swiftc .github/scripts/qa-dock-items.swift -o "$qa_dir/dock-items"
xcrun swiftc .github/scripts/qa-mac-restart.swift -o "$qa_dir/press-update"

installed() { /usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$app/Contents/Info.plist" 2>/dev/null || true; }
tiles() { "$qa_dir/dock-items" Waft | grep -c '^DOCK_TILE ' || true; }
front() { lsappinfo info -only bundleid "$(lsappinfo front)" 2>/dev/null | sed -E 's/.*="?([^"]*)"?/\1/'; }
look() { # label
    echo "--- $1: installed $(installed), bundle inode $(stat -f %i "$app"), processes: $(pgrep -x Waft | tr '\n' ' '), front: $(front)"
    "$qa_dir/dock-items" Waft || true
    screencapture -x "$shots/$1.png" 2>/dev/null || true
}

test ! -e "$app"
test ! -e "$db"
ditto "$served/old/Waft.app" "$app"
test "$(installed)" = "$old"

python3 -m http.server 38946 --bind 127.0.0.1 --directory "$served/new" > "$qa_dir/server.log" 2>&1 &
server=$!
diagnose() {
    echo "=== diagnosis: installed $(installed)"
    echo "processes:"; pgrep -fl 'Waft|waft-reopen|/usr/bin/open' || true
    echo "launch services:"; lsappinfo list | grep -i -A4 waft || true
    echo "update server:"; cat "$qa_dir/server.log" || true
    echo "system log:"
    log show --last 3m --style compact --predicate 'process == "Waft" OR process == "open" OR (process == "launchservicesd" AND eventMessage CONTAINS[c] "waft") OR (process == "runningboardd" AND eventMessage CONTAINS[c] "waftmail")' 2>/dev/null | tail -80 || true
    screencapture -x "$shots/failed.png" 2>/dev/null || true
}
trap 'status=$?; if [ "$status" != 0 ]; then diagnose; fi; kill "$server" 2>/dev/null || true' EXIT
for ((n=0; n<30; n++)); do
    if curl -fsS http://127.0.0.1:38946/latest.json | python3 -c 'import json,sys; assert json.load(sys.stdin)["version"] == "0.4.7"' 2>/dev/null; then break; fi
    sleep 0.5
done
curl -fsS http://127.0.0.1:38946/latest.json > /dev/null

# Pin the app as a user does by dragging it to the Dock, then let the Dock load it.
defaults write com.apple.dock persistent-apps -array-add \
    "<dict><key>tile-data</key><dict><key>file-data</key><dict><key>_CFURLString</key><string>$app</string><key>_CFURLStringType</key><integer>0</integer></dict></dict></dict>"
defaults write com.apple.dock autohide -bool false
killall Dock
sleep 6
look 1-pinned
test "$(tiles)" = 1

open "$app"
ready=0
for ((n=0; n<90; n++)); do
    if test -f "$db" && [[ $(/usr/bin/sqlite3 -readonly "$db" "SELECT (SELECT count(*) FROM messages) > 5" 2>/dev/null) == 1 ]]; then ready=1; break; fi
    sleep 1
done
test "$ready" = 1
sleep 4
old_pid=$(pgrep -nx Waft)
look 2-running-old
test "$(tiles)" = 1

# How often does opening the app fail right after its last copy has quit? Not a check: it
# only reports what the system answers.
for ((i=1; i<=20; i++)); do
    pid=$(pgrep -nx Waft)
    kill "$pid"
    while kill -0 "$pid" 2>/dev/null; do sleep 0.02; done
    code=0
    out=$(open "$app" 2>&1) || code=$?
    sleep 2.5
    now=$(pgrep -nx Waft || true)
    echo "SIM $i open_exit=$code stderr=[$out] running=${now:-none} tiles=$(tiles)"
    if [ -z "$now" ]; then
        code=0; out=$(open "$app" 2>&1) || code=$?
        sleep 3
        echo "SIM $i second open_exit=$code stderr=[$out] running=$(pgrep -nx Waft || echo none)"
    fi
done
sleep 6
old_pid=$(pgrep -nx Waft)

# The app under test installs the update and restarts itself.
"$qa_dir/press-update" "$old_pid"
gone_at=$(date +%s)
fresh=
for ((n=0; n<60; n++)); do
    fresh=$(pgrep -nx Waft || true)
    if [[ $(installed) == "$new" && -n $fresh && $fresh != "$old_pid" ]]; then break; fi
    sleep 0.5
done
echo "The new copy appeared $(( $(date +%s) - gone_at )) s after the old one quit."
test "$(installed)" = "$new"
test -n "$fresh"
test "$fresh" != "$old_pid"
sleep 2
look 3-just-after
sleep 10
look 4-settled

count=$(tiles)
copies=$(pgrep -x Waft | wc -l | tr -d ' ')
frontmost=$(front)
running=$("$qa_dir/dock-items" Waft | grep -c '^DOCK_TILE .*running=true' || true)
helpers=$(pgrep -f waft-reopen | wc -l | tr -d ' ' || true)
echo "DOCK_RESULT build=fixed macos=$(sw_vers -productVersion) tiles=$count running_tiles=$running copies=$copies front=$frontmost helpers_left=$helpers"
test "$count" = 1
test "$running" = 1
test "$copies" = 1
test "$helpers" = 0
test "$frontmost" = app.waftmail.desktop
kill -0 "$fresh"
echo "MACOS_DOCK_ONE_TILE: after the in-app update from $old to $new the pinned Dock tile is the only one, it shows the running app, and Waft is in front."
kill "$fresh" || true
