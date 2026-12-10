#!/bin/bash
# Reproduces what the Dock shows after Waft replaces itself and starts again, with the app
# pinned to the Dock. Variants replace the bundle and relaunch in different ways.
set -euo pipefail
variant="${WAFT_DOCK_VARIANT:?Set the variant}"
arch="${WAFT_DMG_ARCH:?Set the architecture of the hosted runner}"
qa_dir="$RUNNER_TEMP/waft-dock"
shots="$RUNNER_TEMP/waft-dock-shots"
mkdir -p "$qa_dir/mount" "$qa_dir/new" "$shots"
app=/Applications/Waft.app
db="$HOME/Library/Application Support/app.waftmail.desktop/waftmail.sqlite"

sw_vers
xcrun swiftc .github/scripts/qa-dock-items.swift -o "$qa_dir/dock-items"
xcrun swiftc .github/scripts/qa-mac-restart.swift -o "$qa_dir/press-update"

fetch() { # version, destination .app
    local dmg="$qa_dir/Waft-$1.dmg"
    curl -fsSL --retry 3 "https://github.com/peng2132/WaftMail/releases/download/v$1/Waft_$1_${arch}.dmg" -o "$dmg"
    hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$qa_dir/mount" "$dmg" > /dev/null
    ditto "$qa_dir/mount/Waft.app" "$2"
    hdiutil detach "$qa_dir/mount" > /dev/null
    codesign --verify --deep --strict "$2"
}
installed() { /usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$app/Contents/Info.plist" 2>/dev/null || true; }
look() { # label
    echo "--- $1: installed $(installed), bundle inode $(stat -f %i "$app"), processes: $(pgrep -x Waft | tr '\n' ' ')"
    "$qa_dir/dock-items" Waft || true
    screencapture -x "$shots/$variant-$1.png" 2>/dev/null || true
}

old="${WAFT_OLD_VERSION:-0.4.4}"
new="${WAFT_NEW_VERSION:-0.4.5}"
fetch "$old" "$app"
fetch "$new" "$qa_dir/new/Waft.app"

# Pin the app as a user does by dragging it to the Dock, then let the Dock load it.
defaults write com.apple.dock persistent-apps -array-add \
    "<dict><key>tile-data</key><dict><key>file-data</key><dict><key>_CFURLString</key><string>$app</string><key>_CFURLStringType</key><integer>0</integer></dict></dict></dict>"
defaults write com.apple.dock autohide -bool false
killall Dock
sleep 6
look pinned

open "$app"
ready=0
for ((n=0; n<60; n++)); do
    if test -f "$db" && [[ $(/usr/bin/sqlite3 -readonly "$db" "SELECT (SELECT count(*) FROM messages) > 5" 2>/dev/null) == 1 ]]; then ready=1; break; fi
    sleep 1
done
test "$ready" = 1
sleep 4
old_pid=$(pgrep -nx Waft)
look running-old
echo "tiles while the old version runs: $("$qa_dir/dock-items" Waft | grep -c '^DOCK_TILE ' || true)"

swap() { python3 -c '
import ctypes, sys
libc = ctypes.CDLL(None, use_errno=True)
if libc.renamex_np(sys.argv[1].encode(), sys.argv[2].encode(), 2) != 0:
    raise OSError(ctypes.get_errno(), "renamex_np")
' "$1" "$2"; }
wait_gone() { for ((n=0; n<100; n++)); do kill -0 "$1" 2>/dev/null || return 0; sleep 0.1; done; return 1; }

case "$variant" in
    public)
        # The published app updates itself: its own install and its own restart.
        "$qa_dir/press-update" "$old_pid"
        for ((n=0; n<60; n++)); do
            fresh=$(pgrep -nx Waft || true)
            if [[ $(installed) == "$new" && -n $fresh && $fresh != "$old_pid" ]]; then break; fi
            sleep 1
        done
        ;;
    swap-open-n)        # what the updater and the restart do today
        swap "$app" "$qa_dir/new/Waft.app"; touch "$app"
        open -n "$app"; kill "$old_pid" ;;
    swap-quit-open)     # same install, but the old copy quits before the new one starts
        swap "$app" "$qa_dir/new/Waft.app"; touch "$app"
        kill "$old_pid"; wait_gone "$old_pid"; open "$app" ;;
    contents-open-n)    # keep the bundle folder, exchange what is inside it
        swap "$app/Contents" "$qa_dir/new/Waft.app/Contents"; touch "$app"
        open -n "$app"; kill "$old_pid" ;;
    contents-quit-open)
        swap "$app/Contents" "$qa_dir/new/Waft.app/Contents"; touch "$app"
        kill "$old_pid"; wait_gone "$old_pid"; open "$app" ;;
    swap-register-open-n) # as today, then tell Launch Services about the bundle first
        swap "$app" "$qa_dir/new/Waft.app"; touch "$app"
        /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$app"
        open -n "$app"; kill "$old_pid" ;;
    *) echo "Unknown variant $variant" >&2; exit 2 ;;
esac

sleep 2
look just-after
sleep 10
look settled
test "$(installed)" = "$new"
fresh=$(pgrep -nx Waft)
test "$fresh" != "$old_pid"
count=$("$qa_dir/dock-items" Waft | grep -c '^DOCK_TILE ' || true)
echo "DOCK_RESULT variant=$variant macos=$(sw_vers -productVersion) arch=$arch tiles=$count"
kill "$fresh" || true
