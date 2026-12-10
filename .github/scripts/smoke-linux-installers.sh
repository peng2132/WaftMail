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

# Started in the background Waft builds no window, and hidden for a while it lets go of the
# one it has. Both times it keeps running, and launching it again brings a window. Needs a
# profile whose first-run welcome is over (the window check ends it).
check_background() {
  local executable="$1"
  local profile="$2"
  XDG_CONFIG_HOME="$profile/config" XDG_DATA_HOME="$profile/data" XDG_CACHE_HOME="$profile/cache" \
    GDK_BACKEND=x11 WEBKIT_DISABLE_DMABUF_RENDERER=1 WAFT_RELEASE_HIDDEN_WINDOW_AFTER_SECS=3 \
    RUST_LOG=waftmail=info,waftmail_lib::main_window=debug \
    dbus-run-session -- xvfb-run -a bash -s -- "$executable" "$profile" <<'BASH'
set -euo pipefail
executable="$1"
log="$2/background.log"
database="$XDG_DATA_HOME/app.waftmail.desktop/waftmail.sqlite"
app=""
trap 'if [[ -n "$app" ]]; then kill "$app" 2>/dev/null || true; wait "$app" 2>/dev/null || true; fi' EXIT

fail() {
  if [[ -f "$log" ]]; then tail -40 "$log"; fi
  echo "::error::$1"
  exit 1
}
shown() { xdotool search --onlyvisible --name '^Waft$' >/dev/null 2>&1; }
pages() { { pgrep -f WebKitWebProcess || true; } | wc -l; }
logged() { grep -q "$1" "$log"; }
until_true() {
  local seconds="$1"
  shift
  for ((tick=0; tick<seconds*4; tick++)); do
    if "$@"; then return 0; fi
    sleep 0.25
  done
  return 1
}
launch() {
  "$executable" "$@" > "$log" 2>&1 &
  app=$!
}
stop() {
  kill "$app" 2>/dev/null || true
  wait "$app" 2>/dev/null || true
  app=""
}
launch_again() {
  timeout 30 "$executable" >/dev/null 2>&1 || fail "A second launch did not hand over to the running Waft."
  until_true 30 shown || fail "$1"
  logged 'main window rebuilt' || fail "The window came back without being rebuilt."
}
start_minimized() {
  python3 -c '
import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1])
row = db.execute("SELECT value_json FROM kv_settings WHERE key=?", ("app_settings",)).fetchone()
settings = json.loads(row[0])
settings["startMinimized"] = sys.argv[2] == "true"
db.execute("UPDATE kv_settings SET value_json=? WHERE key=?", (json.dumps(settings), "app_settings"))
db.commit()
' "$database" "$1"
}

idle=$(pages)
launch --minimized
sleep 6
kill -0 "$app" 2>/dev/null || fail "Waft exited during --minimized startup."
if shown; then
  echo "::warning::No tray icon on this desktop: a background start shows a minimized window, so the release check was skipped."
  exit 0
fi
(( $(pages) == idle )) || fail "A background start loaded the page before anyone asked for the window."
launch_again "Launching Waft again did not build the window of the background instance."
echo "Started in the background, Waft built its window only when it was launched again."
stop

start_minimized true
launch
until_true 60 logged 'main window released in the background' || {
  start_minimized false
  fail "The hidden Waft window was not released within 60 seconds."
}
start_minimized false
sleep 2
kill -0 "$app" 2>/dev/null || fail "Waft quit after releasing its hidden window."
if shown; then fail "A Waft window is on screen after its page was released."; fi
left=$(pages)
(( left == idle )) || fail "$((left - idle)) page process(es) stayed after the window was released."
launch_again "Launching Waft again did not rebuild the released window."
echo "Hidden for a while, Waft released its window and page, kept running, and rebuilt the window when launched again."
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
  check_background "$binary" "$test_dir/deb"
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
