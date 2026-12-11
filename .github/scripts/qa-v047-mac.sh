#!/bin/bash
# The real app on a hosted Mac:
#  - menu bar mode (#83): closing the window leaves the Dock and keeps the menu bar icon, whose
#    menu opens Waft again;
#  - a home NAS (#85): a self-made certificate is shown and trusted, sync runs, and a changed
#    certificate pauses it; a device on the local network makes macOS ask first, and Waft waits
#    for the answer (WAFT_QA_ANSWER=allow) or explains the refusal (WAFT_QA_ANSWER=deny);
#  - a new sign-in code drops out of the top of the screen and its Copy button copies it; a
#    sign-in link shows only when its sender checks out;
#  - adding an account at a provider with its own domains (#84) fixes the part after the @.
set -euo pipefail
source_app="${WAFT_QA_APP:?Set the built Waft.app}"
answer="${WAFT_QA_ANSWER:-allow}"
shots="$RUNNER_TEMP/waft-v047-mac"
tools="$RUNNER_TEMP/waft-v047-tools"
letters="$tools/letters"
mkdir -p "$shots" "$tools" "$letters"
app=/Applications/Waft.app
db="$HOME/Library/Application Support/app.waftmail.desktop/waftmail.sqlite"
sw_vers
test ! -e "$db"

ditto "$source_app" "$app"
# macOS remembers local network answers by code identity; give the copy a sealed signature.
codesign --force --deep --sign - "$app"
plutil -extract NSLocalNetworkUsageDescription raw "$app/Contents/Info.plist"
xcrun swiftc -O .github/scripts/qa-mac-ax.swift -o "$tools/ax"
xcrun swiftc -O .github/scripts/qa-mac-ui.swift -o "$tools/ui"
ax="$tools/ax"
ui="$tools/ui"
"$ax" trusted || { echo '::error::This runner does not allow accessibility.'; exit 1; }

pid=
running() { pgrep -x Waft | head -1 || true; }
start() {
    # Through Launch Services, so macOS treats Waft as the app asking for local network access.
    # Debug lines from Waft go to the artifact; a plain launch if this macOS cannot redirect them.
    # This debug build takes letters dropped into $letters as if they had just arrived.
    open -n --env RUST_LOG=waftmail=info,waftmail_lib=debug --env WAFT_QA_SIGN_IN_DIR="$letters" \
        --stdout "$shots/waft.log" --stderr "$shots/waft.log" "$app" \
        || open -n --env WAFT_QA_SIGN_IN_DIR="$letters" "$app"
    pid=
    for ((n=0; n<120; n++)); do pid=$(running); [[ -n $pid ]] && break; sleep 0.5; done
    [[ -n $pid ]] || { echo '::error::Waft did not start.'; exit 1; }
}
stop() {
    local current
    current=$(running)
    [[ -n $current ]] || return 0
    kill "$current"
    for ((n=0; n<50; n++)); do kill -0 "$current" 2>/dev/null || return 0; sleep 0.2; done
    kill -9 "$current" 2>/dev/null || true
}
fail() {
    echo "::error::$1"
    "$ui" desktop "${pid:-0}" "$shots" "failed" || true
    exit 1
}
settings() { # JSON path and value pairs
    /usr/bin/sqlite3 "$db" "UPDATE kv_settings SET value_json = json_set(value_json, $1) WHERE key='app_settings'"
}
step() { echo; echo "=== $1"; }
# A helper step that must work: on failure, say which and keep a picture of the screen.
must() { "$ui" "$@" || fail "This step did not work: $*"; }

step "First launch with the sample mailbox"
start
for ((n=0; n<90; n++)); do
    seeded=$(/usr/bin/sqlite3 -readonly "$db" "SELECT COUNT(*) FROM messages WHERE account_id='demo-waftmail'" 2>/dev/null || true)
    [[ "$seeded" =~ ^[0-9]+$ ]] && (( seeded >= 6 )) && break
    sleep 1
done
sleep 3
"$ui" onboard "$pid" "$shots" || fail 'Could not reach the sample inbox.'
stop
settings "'\$.menuBarMode', json('true'), '\$.closeToTray', json('true'), '\$.newMailNotifications', json('false')"
start
for ((n=0; n<60; n++)); do [[ $("$ax" windows "$pid") == main=1* ]] && break; sleep 0.5; done
sleep 3

step "#83 Menu bar mode"
"$ax" menubar "$pid" | tee "$shots/83-menu-bar-item.txt" || fail 'Waft has no menu bar icon in menu bar mode.'
[[ $("$ax" policy "$pid") == regular ]] || fail 'Waft is not in the Dock while its window is open.'
[[ $("$ax" dock Waft) == 1 ]] || fail 'Waft has no Dock icon while its window is open.'
"$ui" desktop "$pid" "$shots" 83-1-window-open
"$ax" close "$pid"
for ((n=0; n<20; n++)); do [[ $("$ax" policy "$pid") == accessory ]] && break; sleep 0.5; done
sleep 0.6
"$ax" allwindows "$pid" | tee "$shots/83-windows-after-close.txt"
# The first time Waft leaves the Dock, a bubble under the icon says where it went; it must be
# readable on screen, not only present as a window.
bubble=$("$ui" desktop-text "$pid" "$shots" 83-2-window-closed "getting your mail" "Click this icon" "继续帮你收信") ||
    fail 'The one-time bubble under the menu bar icon was not readable on screen.'
echo "MAC_MENU_BAR_BUBBLE: shown and readable: $bubble"
[[ $("$ax" windows "$pid") == main=0* ]] || fail 'The window is still on screen after Close.'
[[ $("$ax" policy "$pid") == accessory ]] || fail 'Waft stayed in the Dock after its window closed in menu bar mode.'
[[ $("$ax" dock Waft) == 0 ]] || fail 'The Dock still shows Waft after its window closed in menu bar mode.'
"$ax" menubar "$pid" || fail 'The menu bar icon went away with the window.'
kill -0 "$pid" || fail 'Waft quit when its window closed.'
WAFT_QA_MENU_SHOT="$shots/83-3-menu.png" "$ax" menubar-choose "$pid" "Open Waft" "打开 Waft" || fail 'Could not choose Open Waft in the menu bar menu.'
for ((n=0; n<20; n++)); do [[ $("$ax" windows "$pid") == main=1* ]] && break; sleep 0.5; done
sleep 1
"$ui" desktop "$pid" "$shots" 83-4-reopened
[[ $("$ax" windows "$pid") == main=1* ]] || fail 'Open Waft in the menu bar menu did not bring the window back.'
[[ $("$ax" policy "$pid") == regular ]] || fail 'Waft did not come back to the Dock with its window.'
[[ $("$ax" dock Waft) == 1 ]] || fail 'The Dock icon did not come back with the window.'
echo "MAC_MENU_BAR_MODE: closing the window took Waft out of the Dock, the menu bar icon stayed, and its menu opened Waft again."

step "A new sign-in code drops out of the top of the screen"
drop() { # name, then the letter on stdin; written aside first so Waft never reads half a file
    cat > "$tools/$1"
    mv "$tools/$1" "$letters/$1"
}
printf 'nothing copied yet' | pbcopy
# As when the letter comes while one is busy elsewhere: Waft's window is closed, so the code on
# screen can only be the panel's.
"$ax" close "$pid"
for ((n=0; n<20; n++)); do [[ $("$ax" windows "$pid") == main=0* ]] && break; sleep 0.5; done
sleep 1
drop code.eml <<'LETTER'
From: Northwind <no-reply@northwind.example>
To: Alex Chen <alex@waft.example>
Subject: Northwind 登录验证码
Date: Fri, 11 Dec 2026 10:00:00 +0800
Message-ID: <code-ci@northwind.example>
MIME-Version: 1.0
Content-Type: text/plain; charset=UTF-8
Content-Transfer-Encoding: 8bit

你好，

你的登录验证码是 482913，10 分钟内有效。

如果这不是你本人的操作，请忽略这封邮件。
LETTER
"$ui" desktop-text "$pid" "$shots" sign-in-1-code "482913" >/dev/null ||
    { sleep 1; "$ui" desktop-text "$pid" "$shots" sign-in-1-code "482913"; } ||
    fail 'The sign-in code did not show at the top of the screen.'
"$ui" desktop-click "$pid" "$shots" sign-in-1-code 10 "Copy" "复制" || fail 'The panel has no Copy button.'
for ((n=0; n<20; n++)); do [[ $(pbpaste) == 482913 ]] && break; sleep 0.2; done
[[ $(pbpaste) == 482913 ]] || fail "Copy put \"$(pbpaste)\" on the clipboard instead of the code."
"$ui" desktop-text "$pid" "$shots" sign-in-2-copied "Copied" "已复制" || fail 'The button did not say the code was copied.'
sleep 3
if "$ui" desktop-text "$pid" "$shots" sign-in-3-folded "482913" >/dev/null 2>&1; then
    fail 'The panel stayed on screen after the code was copied.'
fi
[[ $(/usr/bin/sqlite3 -readonly "$db" "SELECT COUNT(*) FROM messages WHERE subject = 'Northwind 登录验证码' AND in_inbox = 1") == 1 ]] ||
    fail 'The sign-in letter did not arrive in the inbox.'
echo "MAC_SIGN_IN_CODE: the code showed at the top of the screen, Copy put it on the clipboard, and the panel folded away."

# A sign-in link from a sender that checks out shows with Open Link; one that does not stays quiet.
drop link-untrusted.eml <<'LETTER'
From: Northwind <hello@northwind.example>
To: Alex Chen <alex@waft.example>
Subject: Sign in to Northwind
Date: Fri, 11 Dec 2026 10:02:00 +0800
Message-ID: <link-untrusted-ci@northwind.example>
MIME-Version: 1.0
Content-Type: text/html; charset=UTF-8
Content-Transfer-Encoding: 8bit

<html><body><p><a href="https://northwind.example/sign-in?token=untrusted0123456789">Sign in to Northwind</a></p></body></html>
LETTER
sleep 4
if "$ui" desktop-text "$pid" "$shots" sign-in-4-untrusted "Open Link" "打开链接" >/dev/null 2>&1; then
    fail 'A sign-in link from a sender that did not check out was offered.'
fi
drop link.trusted.eml <<'LETTER'
From: Northwind <hello@northwind.example>
To: Alex Chen <alex@waft.example>
Subject: Sign in to Northwind
Date: Fri, 11 Dec 2026 10:03:00 +0800
Message-ID: <link-trusted-ci@northwind.example>
MIME-Version: 1.0
Content-Type: text/html; charset=UTF-8
Content-Transfer-Encoding: 8bit

<html><body><p>Hi Alex,</p><p>Click the button below to sign in. The link works once and expires in 15 minutes.</p><p><a href="https://northwind.example/sign-in?token=trusted0123456789abcdef">Sign in to Northwind</a></p></body></html>
LETTER
"$ui" desktop-text "$pid" "$shots" sign-in-5-link "Open Link" "打开链接" >/dev/null ||
    { sleep 1; "$ui" desktop-text "$pid" "$shots" sign-in-5-link "Open Link" "打开链接"; } ||
    fail 'A sign-in link from a sender that checks out was not offered.'
echo "MAC_SIGN_IN_LINK: a link from a checked sender showed with Open Link; an unchecked one did not show."
# Let it fold, then bring the window back for the next steps.
sleep 17
"$ax" menubar-choose "$pid" "Open Waft" "打开 Waft" || fail 'Could not choose Open Waft in the menu bar menu.'
for ((n=0; n<20; n++)); do [[ $("$ax" windows "$pid") == main=1* ]] && break; sleep 0.5; done
sleep 1

step "#84 A provider with its own domains fixes the part after the @"
must click "$pid" "$shots" "Add account"
must click "$pid" "$shots" "iCloud"
"$ui" see "$pid" "$shots" 84-1-icloud 20 "@icloud.com" || fail 'Choosing iCloud did not fix the address to @icloud.com.'
must key "$pid" 53 # Escape leaves without adding
must key "$pid" 53
echo "MAC_PROVIDER_DOMAIN: choosing iCloud fixed the address to @icloud.com."

step "#85 A home NAS with a certificate it made itself"
node .github/scripts/qa-nas-serve.mjs "$tools/nas.json" > "$tools/nas.log" 2>&1 &
nas=$!
trap 'kill "$nas" 2>/dev/null || true' EXIT
for ((n=0; n<50; n++)); do [[ -s "$tools/nas.json" ]] && break; sleep 0.2; done
nas_read() { python3 -c 'import json,sys; s=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {}, s))' "$tools/nas.json" "$1"; }
url=$(nas_read url)
echo "pretend NAS at $url"
must key "$pid" 43 command # Command-comma opens Settings
must click "$pid" "$shots" "Accounts"
must scroll "$pid" "$shots" "WebDAV sync"
must click "$pid" "$shots" "Connect" --row "WebDAV sync"
must see "$pid" "$shots" 85-1-form 20 "WebDAV folder URL"
fill_form() { # url
    must field "$pid" "$shots" "WebDAV folder URL" "$1"
    must field "$pid" "$shots" "WebDAV username" nas
    must field "$pid" "$shots" "WebDAV app password" nas-ci-password
    must field "$pid" "$shots" "Sync passphrase" waft-ci-sync-passphrase
}
fill_form "$url"
must click "$pid" "$shots" "Connect and preview"
"$ui" see "$pid" "$shots" 85-2-certificate 60 "Confirm this device" || fail 'The self-made NAS certificate was not shown for confirmation.'
[[ $(nas_read 'len(requests)') == 0 ]] || fail 'Waft sent a request before the certificate was trusted.'
must click "$pid" "$shots" "Trust and connect"
"$ui" see "$pid" "$shots" 85-3-preview 60 "Sync preview" || fail 'Trusting the certificate did not lead to the sync preview.'
must click "$pid" "$shots" "Start syncing"
for ((n=0; n<120; n++)); do
    [[ $(nas_read '"/WaftMail/waftmail-accounts.v1.enc" in files') == True ]] && break
    sleep 0.5
done
[[ $(nas_read '"/WaftMail/waftmail-accounts.v1.enc" in files') == True ]] || fail 'Sync did not write the accounts file to the NAS.'
"$ui" see "$pid" "$shots" 85-4-connected 30 "Sync now" || fail 'WebDAV did not show as connected.'
seen=$(nas_read 'len(requests)')
kill -USR2 "$nas"
for ((n=0; n<25; n++)); do [[ $(nas_read certificate) == other ]] && break; sleep 0.2; done
must click "$pid" "$shots" "Sync now"
"$ui" see "$pid" "$shots" 85-5-certificate-changed 60 "certificate has changed" || fail 'A changed NAS certificate did not pause sync.'
[[ $(nas_read 'len(requests)') == "$seen" ]] || fail 'Waft sent a request to the NAS with a different certificate.'
must click "$pid" "$shots" "Disconnect"
must click "$pid" "$shots" "Confirm disconnect"
sleep 2
echo "MAC_HOME_NAS: the self-made certificate was shown, trusted and synced with; a changed certificate paused sync."

step "#85 macOS asks before Waft reaches a device on the local network"
gateway=$(route -n get default 2>/dev/null | awk '/gateway:/ {print $2}')
echo "default gateway: ${gateway:-none}"
if ! python3 -c 'import ipaddress,sys; sys.exit(0 if ipaddress.ip_address(sys.argv[1]).is_private else 1)' "${gateway:-x}" 2>/dev/null; then
    echo "LOCAL_NETWORK_NOT_CHECKED: the runner has no private gateway to stand in for a NAS."
    exit 0
fi
must scroll "$pid" "$shots" "WebDAV sync"
must click "$pid" "$shots" "Connect" --row "WebDAV sync"
fill_form "https://$gateway:5006/WaftMail/"
must click "$pid" "$shots" "Connect and preview"
if "$ax" alert "$pid" 45 "local network" "本地网络" | tee "$shots/85-6-macos-prompt.txt"; then
    "$ui" desktop "$pid" "$shots" 85-6-macos-prompt
    "$ui" see "$pid" "$shots" 85-7-waiting 10 "Waiting for macOS" || fail 'Waft did not say it is waiting for macOS while the prompt was open.'
    if [[ $answer == allow ]]; then
        "$ax" alert-press "$pid" "local network" "Allow" "允许" || fail 'Could not press Allow in the macOS prompt.'
        "$ui" see "$pid" "$shots" 85-8-allowed 60 "Could not connect to WebDAV" "Confirm this device" "Sync preview" ||
            fail 'Waft did not carry on after macOS allowed local network access.'
        "$ax" gone "$pid" 5 "Waiting for macOS" || fail 'The waiting line stayed after macOS allowed access.'
        echo "MAC_LOCAL_NETWORK_ALLOWED: macOS asked, Waft waited, and carried on by itself once allowed."
    else
        "$ax" alert-press "$pid" "local network" "Don’t Allow" "Don't Allow" "不允许" || fail "Could not press Don't Allow in the macOS prompt."
        "$ui" see "$pid" "$shots" 85-8-denied 60 "allowed Waft" || fail 'Waft did not explain the refusal.'
        must click "$pid" "$shots" "Open Privacy & Security"
        sleep 3
        front=$(lsappinfo info -only bundleid "$(lsappinfo front)" | sed -E 's/.*="?([^"]*)"?/\1/')
        "$ui" desktop "$pid" "$shots" 85-9-privacy-settings
        [[ $front == com.apple.systempreferences || $front == com.apple.Settings ]] || fail "The button opened $front instead of System Settings."
        echo "MAC_LOCAL_NETWORK_DENIED: macOS asked, Waft explained the refusal and opened Privacy & Security."
    fi
else
    "$ui" see "$pid" "$shots" 85-6-no-prompt 60 "Could not connect" "allowed Waft" "Confirm this device" "Sync preview" || true
    echo "LOCAL_NETWORK_PROMPT_NOT_SHOWN: macOS did not ask on this runner; see 85-6-no-prompt.png for what Waft showed."
fi
stop
