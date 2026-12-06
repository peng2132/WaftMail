"""Install the native synthetic fixture in the disposable runner checkout only."""
import os
from pathlib import Path

assert os.environ.get("GITHUB_ACTIONS") == "true"
assert os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted"
# A debug console can cover the Windows desktop and activate its full-screen quiet rule.
# Use the same GUI subsystem as the distributed executable while retaining debug build times.
if os.environ["RUNNER_OS"] == "Windows":
    main = Path("src-tauri/src/main.rs")
    source = main.read_text(encoding="utf-8")
    guard = 'cfg_attr(not(debug_assertions), windows_subsystem = "windows")'
    assert guard in source
    main.write_text(source.replace(guard, 'windows_subsystem = "windows"'), encoding="utf-8")

# Exercise the same sync_account_now/sync_locked and notification code as the app.
# Substitute only the synthetic account's saved password and authenticated IMAP transport.
def replace_once(path, old, new):
    file = Path(path)
    source = file.read_text(encoding="utf-8")
    assert source.count(old) == 1, (path, old)
    file.write_text(source.replace(old, new), encoding="utf-8")

sync = "src-tauri/src/mail/sync.rs"
replace_once(sync, "let mut secret = load_secret(account_id)?;\n        // 1. Drain",
             "let mut secret = if account_id == crate::notification_desktop::ACCOUNT { crate::notification_desktop::secret() } "
             "else { load_secret(account_id)? };\n        // 1. Drain")
anchor = "    let (credential, is_oauth) = if let Some(password) = &secret.password {"
replace_once(sync, anchor,
             "    if account.id == crate::notification_desktop::ACCOUNT {\n"
             "        let count = crate::notification_desktop::MESSAGES.load(std::sync::atomic::Ordering::SeqCst);\n"
             "        return Ok(crate::notification_inbox::session(count, true).await.0);\n    }\n" + anchor)
anchor = "pub(crate) fn announce(app: &AppHandle, db: &Database) -> bool {"
replace_once("src-tauri/src/mail_notifications.rs", anchor, anchor + """
    let requested = announce_native(app, db);
    if requested { crate::notification_desktop::REQUESTS.fetch_add(1, std::sync::atomic::Ordering::SeqCst); }
    requested
}

fn announce_native(app: &AppHandle, db: &Database) -> bool {""")

lib = Path("src-tauri/src/lib.rs")
text = lib.read_text(encoding="utf-8")
anchor = "            app.manage(AppState { db });"
assert text.count(anchor) == 1
text = text.replace(anchor, anchor + "\n            notification_desktop::start(app.handle().clone());")
for module in ("notification_desktop", "notification_inbox"):
    text += f'\n#[path = "../../tests/native/{module}.rs"]\nmod {module};\n'
# Keep the native submission HRESULT in the test evidence without capturing mail or unrelated logs.
logger = "    tracing_subscriber::fmt()"
assert text.count(logger) == 1
text = text.replace(logger, logger + '\n        .with_ansi(false).with_writer(std::fs::OpenOptions::new().create(true).append(true).open(std::path::Path::new(env!("WAFT_NOTIFICATION_SMOKE_DIR")).join("native.log")).unwrap())')
text = text.replace('"waftmail=info".into()', '"waftmail_lib::mail_notifications=debug".into()')
lib.write_text(text, encoding="utf-8")
