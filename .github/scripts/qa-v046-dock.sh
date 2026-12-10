#!/bin/bash
# Installs the build under test in /Applications, pins it to the Dock, lets it update itself
# to a newer build of the same code from a loopback address, and counts its Dock tiles.
# The update is repeated several times, each from a fresh copy of the old build.
set -euo pipefail
served="${WAFT_QA_SERVED:?Set the folder with the old app and the new update}"
rounds="${WAFT_QA_ROUNDS:-8}"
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
diagnose() { # label
    echo "=== diagnosis $1: installed $(installed)"
    echo "processes:"; pgrep -fl 'Waft|waft-reopen|/usr/bin/open' || true
    echo "launch services:"; lsappinfo list | grep -i -A6 '"Waft"' || true
    echo "update server:"; tail -12 "$qa_dir/server.log" || true
    echo "system log:"
    log show --last 2m --style compact --predicate 'process == "Waft" OR process == "open" OR (process == "launchservicesd" AND eventMessage CONTAINS[c] "waft") OR (process == "loginwindow" AND eventMessage CONTAINS[c] "waft")' 2>/dev/null \
        | grep -v -i 'webkit\|CoreAnalytics\|RBSAssertion\|runningboard' | tail -70 || true
    screencapture -x "$shots/failed-$1.png" 2>/dev/null || true
}

test ! -e "$app"
test ! -e "$db"

python3 -m http.server 38946 --bind 127.0.0.1 --directory "$served/new" > "$qa_dir/server.log" 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
for ((n=0; n<30; n++)); do
    if curl -fsS http://127.0.0.1:38946/latest.json | python3 -c 'import json,sys; assert json.load(sys.stdin)["version"] == "0.4.7"' 2>/dev/null; then break; fi
    sleep 0.5
done
curl -fsS http://127.0.0.1:38946/latest.json > /dev/null

ditto "$served/old/Waft.app" "$app"
test "$(installed)" = "$old"
# Pin the app as a user does by dragging it to the Dock, then let the Dock load it.
defaults write com.apple.dock persistent-apps -array-add \
    "<dict><key>tile-data</key><dict><key>file-data</key><dict><key>_CFURLString</key><string>$app</string><key>_CFURLStringType</key><integer>0</integer></dict></dict></dict>"
defaults write com.apple.dock autohide -bool false
killall Dock
sleep 6
look 0-pinned
test "$(tiles)" = 1

failed=0
for ((round=1; round<=rounds; round++)); do
    if [[ $round -gt 1 ]]; then
        # Put the old build back for another update.
        pkill -x Waft || true
        for ((n=0; n<50; n++)); do pgrep -x Waft > /dev/null || break; sleep 0.1; done
        rm -rf "$app"
        ditto "$served/old/Waft.app" "$app"
        sleep 1
    fi
    test "$(installed)" = "$old"
    open "$app"
    ready=0
    for ((n=0; n<90; n++)); do
        if pgrep -x Waft > /dev/null && test -f "$db" && [[ $(/usr/bin/sqlite3 -readonly "$db" "SELECT (SELECT count(*) FROM messages) > 5" 2>/dev/null) == 1 ]]; then ready=1; break; fi
        sleep 1
    done
    test "$ready" = 1
    sleep 4
    old_pid=$(pgrep -nx Waft)
    if [[ $round == 1 ]]; then look 1-running-old; fi
    before=$(tiles)

    # The app under test installs the update and restarts itself.
    "$qa_dir/press-update" "$old_pid"
    fresh=
    for ((n=0; n<60; n++)); do
        fresh=$(pgrep -nx Waft || true)
        if [[ $(installed) == "$new" && -n $fresh && $fresh != "$old_pid" ]]; then break; fi
        fresh=
        sleep 0.5
    done
    sleep 2
    if [[ $round == 1 ]]; then look 2-just-after; fi
    sleep 6
    if [[ $round == 1 ]]; then look 3-settled; fi

    count=$(tiles)
    copies=$(pgrep -x Waft | wc -l | tr -d ' ' || true)
    frontmost=$(front)
    running=$("$qa_dir/dock-items" Waft | grep -c '^DOCK_TILE .*running=true' || true)
    helpers=$(pgrep -f waft-reopen | wc -l | tr -d ' ' || true)
    result="DOCK_RESULT round=$round macos=$(sw_vers -productVersion) installed=$(installed) new_copy=${fresh:-none} tiles_before=$before tiles=$count running_tiles=$running copies=$copies front=$frontmost helpers_left=$helpers"
    if [[ $(installed) == "$new" && -n $fresh && $count == 1 && $running == 1 && $copies == 1 && $helpers == 0 && $frontmost == app.waftmail.desktop ]]; then
        echo "$result ok"
    else
        echo "$result FAILED"
        failed=$((failed + 1))
        diagnose "round-$round"
    fi
done

pkill -x Waft || true
echo "DOCK_ROUNDS total=$rounds failed=$failed"
test "$failed" = 0
echo "MACOS_DOCK_ONE_TILE: in $rounds in-app updates from $old to $new the pinned Dock tile stayed the only one, showed the running app, and Waft came to the front."
