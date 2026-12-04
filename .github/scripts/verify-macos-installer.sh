#!/usr/bin/env bash
set -euo pipefail

if (( $# != 1 )) || [[ ! -f "$1" ]]; then
  echo '::error::Expected exactly one macOS disk image.'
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
