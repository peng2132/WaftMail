#!/usr/bin/env bash
set -euo pipefail

if (( $# < 2 || $# > 3 )) || [[ ! -f "$1" || ! "$2" =~ ^(arm64|x86_64)$ ]]; then
  echo '::error::Expected one macOS disk image and its architecture (arm64 or x86_64).'
  exit 1
fi
if (( $# == 3 )) && [[ "$3" != --ci-install || ${GITHUB_ACTIONS:-} != true || ! -d ${RUNNER_TEMP:-} || $(uname -m) != "$2" ]]; then
  echo '::error::The installation smoke test requires a GitHub-hosted test environment.'
  exit 1
fi

repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
artwork=waftmail-dmg.tiff
mount_dir=$(hdiutil attach "$1" -readonly -nobrowse -noautoopen -plist | python3 -c '
import plistlib
import sys

entities = plistlib.loads(sys.stdin.buffer.read())["system-entities"]
mounts = [entity["mount-point"] for entity in entities if "mount-point" in entity]
if len(mounts) != 1:
    sys.exit("Expected one mounted installer volume.")
print(mounts[0])
')
trap 'hdiutil detach "$mount_dir" >/dev/null' EXIT

app="$mount_dir/Waft.app"
if [[ ! -x "$app/Contents/MacOS/Waft" || ! -L "$mount_dir/Applications" ]] ||
    [[ $(readlink "$mount_dir/Applications") != /Applications ]]; then
  echo '::error::The disk image must contain Waft.app and the Applications link.'
  exit 1
fi
if [[ $(lipo -archs "$app/Contents/MacOS/Waft") != "$2" ]]; then
  echo "::error::Waft.app must contain the $2 binary."
  exit 1
fi

if [[ ! -s "$app/Contents/Resources/Assets.car" || ! -s "$app/Contents/Resources/icon.icns" ]] ||
    [[ $(/usr/libexec/PlistBuddy -c 'Print CFBundleIconName' "$app/Contents/Info.plist") != Icon ]] ||
    [[ $(/usr/libexec/PlistBuddy -c 'Print CFBundleIconFile' "$app/Contents/Info.plist") != icon.icns ]]; then
  echo '::error::Waft.app must include the system app icon and the legacy ICNS fallback.'
  exit 1
fi

if [[ ! -s "$mount_dir/.DS_Store" ]] ||
    ! LC_ALL=C grep -aFq 'backgroundImageAlias' "$mount_dir/.DS_Store" ||
    ! cmp -s "$repo/src-tauri/installer/macos/$artwork" "$mount_dir/.background/$artwork"; then
  echo '::error::The branded disk image is missing its Finder layout or background.'
  exit 1
fi

echo 'Verified Waft.app, the Applications link, and the branded Finder layout and artwork.'

cli_help=$("$app/Contents/MacOS/Waft" agent --help)
if [[ $cli_help != *'Usage: Waft agent'* || $cli_help != *'draft reply'* ]]; then
  echo '::error::The Waft app in the disk image must include the Agent CLI.'
  exit 1
fi
echo 'Verified the Agent CLI in the Waft app executable.'

if (( $# == 3 )); then
  database="$HOME/Library/Application Support/app.waftmail.desktop/waftmail.sqlite"
  if [[ -e "$database" ]]; then
    echo '::error::The macOS installation smoke test requires a fresh application profile.'
    exit 1
  fi

  install_dir=$(mktemp -d "$RUNNER_TEMP/waft-installed.XXXXXX")
  ditto "$app" "$install_dir/Waft.app"
  "$install_dir/Waft.app/Contents/MacOS/Waft" > "$install_dir/launch.log" 2>&1 &
  app_pid=$!
  trap 'kill "$app_pid" 2>/dev/null || true; wait "$app_pid" 2>/dev/null || true; hdiutil detach "$mount_dir" >/dev/null' EXIT

  for ((attempt=0; attempt<60; attempt++)); do
    if ! kill -0 "$app_pid" 2>/dev/null; then break; fi
    if [[ -f "$database" ]]; then
      seeded=$(/usr/bin/sqlite3 -readonly "$database" "SELECT COUNT(*) FROM messages WHERE account_id='demo-waftmail'" 2>/dev/null || true)
      if [[ "$seeded" =~ ^[0-9]+$ ]] && (( seeded >= 6 )); then
        sleep 3
        if ! kill -0 "$app_pid" 2>/dev/null; then break; fi
        echo 'Installed Waft.app from the disk image and launched it with the synthetic mailbox.'
        swift "$repo/.github/scripts/check-macos-context-menu.swift" "$app_pid" "$RUNNER_TEMP/waft-macos-appearance"
        saved_language=$(/usr/bin/sqlite3 -readonly "$database" "SELECT json_extract(value_json, '$.language') FROM kv_settings WHERE key='app_settings'")
        if [[ "$saved_language" != zh-CN ]]; then
          echo "::error::The language selected in Settings was not saved ($saved_language)."
          exit 1
        fi
        kill "$app_pid"
        wait "$app_pid" 2>/dev/null || true
        "$install_dir/Waft.app/Contents/MacOS/Waft" >> "$install_dir/launch.log" 2>&1 &
        app_pid=$!
        sleep 2
        swift "$repo/.github/scripts/check-macos-context-menu.swift" "$app_pid" "$RUNNER_TEMP/waft-macos-appearance" --after-language-change
        kill "$app_pid"
        wait "$app_pid" 2>/dev/null || true

        "$install_dir/Waft.app/Contents/MacOS/Waft" --minimized >> "$install_dir/launch.log" 2>&1 &
        app_pid=$!
        sleep 4
        if ! kill -0 "$app_pid" 2>/dev/null; then
          tail -60 "$install_dir/launch.log"
          echo '::error::Waft.app exited during --minimized startup.'
          exit 1
        fi
        swift -e '
          import CoreGraphics
          import Foundation
          let pid = Int32(CommandLine.arguments[1])!
          let info = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
          let visible = info.filter {
            ($0[kCGWindowOwnerPID as String] as? Int32) == pid &&
            ($0[kCGWindowLayer as String] as? Int ?? -1) == 0
          }
          if !visible.isEmpty {
            fputs("Unexpected visible window on --minimized launch: \(visible)\n", stderr)
            exit(1)
          }
        ' "$app_pid"
        echo 'Verified cold --minimized launch on macOS stayed hidden without opening a window.'
        exit 0
      fi
    fi
    sleep 1
  done

  tail -60 "$install_dir/launch.log"
  echo '::error::The installed Waft.app did not start with its synthetic mailbox.'
  exit 1
fi
