#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob

debs=("$1"/deb/*.deb)
appimages=("$1"/appimage/*.AppImage)
visual_dir="${2:-}"
deb_only="${3:-}"
if (( ${#debs[@]} != 1 )) || { [[ "$deb_only" != "--deb-only" ]] && (( ${#appimages[@]} != 1 )); }; then
  echo "::error::Expected one DEB package and, unless testing DEB only, one AppImage."
  exit 1
fi

deb="$(realpath "${debs[0]}")"
package="$(dpkg-deb -f "$deb" Package)"
test "$(dpkg-deb -f "$deb" Architecture)" = amd64
if dpkg-query -W -f='${Status}' "$package" 2>/dev/null | grep -qx 'install ok installed'; then
  echo "::error::Use a clean Linux test environment without $package installed."
  exit 1
fi

test_dir="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/waftmail-linux.XXXXXX")"
installed=false
cleanup() {
  local status=$?
  if [[ "$installed" == true ]]; then
    sudo dpkg --remove "$package" || status=1
  fi
  rm -rf -- "$test_dir"
  exit "$status"
}
trap cleanup EXIT

check_startup() {
  local executable="$1"
  local profile="$2"
  mkdir -p "$profile/config" "$profile/data" "$profile/cache"
  XDG_CONFIG_HOME="$profile/config" XDG_DATA_HOME="$profile/data" XDG_CACHE_HOME="$profile/cache" \
    GDK_BACKEND=x11 WEBKIT_DISABLE_DMABUF_RENDERER=1 \
    dbus-run-session -- xvfb-run -a bash -s -- "$executable" "$profile/launch.log" <<'BASH'
set -euo pipefail
"$1" > "$2" 2>&1 &
app=$!
trap 'kill "$app" 2>/dev/null || true; wait "$app" 2>/dev/null || true' EXIT

for ((second=0; second<45; second++)); do
  if ! kill -0 "$app" 2>/dev/null; then
    break
  fi
  if [[ -s "$XDG_DATA_HOME/app.waftmail.desktop/waftmail.sqlite" ]] &&
    xdotool search --onlyvisible --name '^Waft$' >/dev/null 2>&1; then
    echo "Waft opened its main window and initialized its database."
    exit 0
  fi
  sleep 1
done

cat "$2"
echo "::error::Waft did not open its main window and initialize its database."
exit 1
BASH
}

sudo apt-get install -y --install-recommends "$deb"
installed=true
binary="$(dpkg-query -L "$package" | grep -E '^/usr/bin/[^/]+$')"
test -x "$binary"
check_startup "$binary" "$test_dir/deb"
if [[ -n "$visual_dir" ]]; then
  mkdir -p "$visual_dir"
  XDG_CONFIG_HOME="$test_dir/deb/config" XDG_DATA_HOME="$test_dir/deb/data" XDG_CACHE_HOME="$test_dir/deb/cache" \
    GDK_BACKEND=x11 WEBKIT_DISABLE_DMABUF_RENDERER=1 \
    xvfb-run -a -s "-screen 0 1440x1000x24" dbus-run-session -- \
    node "$(dirname "$0")/check-linux-window.mjs" "$binary" "$(realpath "$visual_dir")"
fi
sudo dpkg --remove "$package"
installed=false
test ! -e "$binary"

if [[ "$deb_only" == "--deb-only" ]]; then exit 0; fi
appimage="$(realpath "${appimages[0]}")"
(
  cd "$test_dir"
  "$appimage" --appimage-extract >/dev/null
)
check_startup "$test_dir/squashfs-root/AppRun" "$test_dir/appimage"
