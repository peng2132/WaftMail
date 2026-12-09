#!/bin/bash
set -euo pipefail
qa_dir="$RUNNER_TEMP/waft-public-v0314-to-v0315"
mkdir -p "$qa_dir/mount"
db="$HOME/Library/Application Support/app.waftmail.desktop/waftmail.sqlite"
app="$qa_dir/Waft.app"
dmg_arch="${WAFT_DMG_ARCH:?Set the architecture of the hosted runner}"
test ! -e "$db"
xcrun swiftc .github/scripts/qa-mac-restart.swift -o "$qa_dir/press-update"
for version in 0.3.14 0.3.15; do
    dmg="$qa_dir/Waft-$version.dmg"
    curl -fsSL --retry 3 "https://github.com/peng2132/WaftMail/releases/download/v$version/Waft_${version}_${dmg_arch}.dmg" -o "$dmg"
    codesign --verify --strict "$dmg"
    hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$qa_dir/mount" "$dmg"
    ditto "$qa_dir/mount/Waft.app" "$app"
    hdiutil detach "$qa_dir/mount"
    codesign --verify --deep --strict "$app"
    test "$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$app/Contents/Info.plist")" = "$version"
    "$app/Contents/MacOS/Waft" > "$qa_dir/run-$version.log" 2>&1 &
    app_pid=$!
    ready=0
    for ((n=0; n<60; n++)); do
        kill -0 "$app_pid"
        if test -f "$db" && [[ $(/usr/bin/sqlite3 -readonly "$db" "
            SELECT (SELECT count(*) FROM messages) > 5
               AND EXISTS (SELECT 1 FROM kv_settings WHERE key = 'app_settings'
                           AND json_extract(value_json, '$.language') <> '')
        " 2>/dev/null) == 1 ]]; then
            ready=1
            break
        fi
        sleep 1
    done
    if [[ "$ready" != 1 ]]; then
        echo "Waft $version did not load its sample messages and save its initial language." >&2
        tail -30 "$qa_dir/run-$version.log"
        exit 1
    fi
    sleep 3
    kill -0 "$app_pid"
    if [[ $version == 0.3.14 ]]; then mode=before; else mode=after; fi
    python3 .github/scripts/qa-storage.py "$mode" "$db"
    if [[ $mode == before ]]; then
        if "$qa_dir/press-update" "$app_pid"; then
            for ((n=0; n<55; n++)); do
                fresh_pid=$(pgrep -nx Waft || true)
                observed=$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$app/Contents/Info.plist" 2>/dev/null || true)
                if [[ $observed == 0.3.15 && -n $fresh_pid && $fresh_pid != "$app_pid" ]]; then
                    sleep 3
                    kill -0 "$fresh_pid"
                    codesign --verify --deep --strict "$app"
                    python3 .github/scripts/qa-storage.py after "$db"
                    echo 'MACOS_PUBLIC_IN_APP_UPDATE verified from 0.3.14 to 0.3.15 with automatic relaunch and retained mailbox, draft and body cache.'
                    kill "$fresh_pid"
                    exit 0
                fi
                sleep 1
            done
            echo 'The native updater accepted the accessibility press but the new running version was not confirmed.' >&2
            exit 1
        else
            result=$?
            if [[ $result != 77 ]]; then exit "$result"; fi
            echo 'MACOS_IN_PLACE_ONLY; verifying installation of the new official DMG over the previous copy.'
        fi
    fi
    kill "$app_pid"
    wait "$app_pid" || true
done
echo 'Public macOS 0.3.14 and 0.3.15 both launched, with the signed new app installed over the old copy and the prior synthetic mailbox, draft and body cache preserved.'
echo 'The in-app update still requires verification on this runner.' >&2
exit 1
