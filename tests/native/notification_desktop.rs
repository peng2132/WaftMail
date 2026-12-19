// Included only in the GitHub acceptance build by prepare-notification-test.py.
use crate::{credentials::AccountSecret, db::Database, mail::sync::sync_account_now, mail_notifications, models::{AuthMethod, ProviderKind, ServerConfig}};
use std::sync::atomic::{AtomicUsize, Ordering};

pub(crate) const ACCOUNT: &str = "notification-acceptance";
pub(crate) static MESSAGES: AtomicUsize = AtomicUsize::new(0);
pub(crate) static REQUESTS: AtomicUsize = AtomicUsize::new(0);

pub(crate) fn secret() -> AccountSecret {
    AccountSecret { password: Some("fixture".into()), access_token: None, refresh_token: None, expires_at: None, client_id: None }
}
use serde_json::json;
use std::{path::Path, time::Duration};
use tauri::{AppHandle, Manager};

fn record(dir: &Path, name: &str, value: serde_json::Value) {
    let file = dir.join(format!("{name}.tmp"));
    std::fs::write(&file, value.to_string()).unwrap();
    std::fs::rename(file, dir.join(format!("{name}.json"))).unwrap();
}

pub(crate) fn start(app: AppHandle) {
    std::thread::spawn(move || {
        let dir = Path::new(env!("WAFT_NOTIFICATION_SMOKE_DIR"));
        if dir.join("check-system-off").exists() {
            let state = tauri::async_runtime::block_on(mail_notifications::permission::notification_permission(app.clone()));
            record(dir, "system-off", json!({"state": state}));
            app.exit(0);
            return;
        }
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            tauri::async_runtime::block_on(run(&app, dir))
        }));
        record(dir, "finished", json!({"ok": result.is_ok()}));
        app.exit(if result.is_ok() { 0 } else { 1 });
    });
}

async fn run(app: &AppHandle, dir: &Path) {
    assert!(!tauri::is_dev());
    let window = app.get_webview_window("main").unwrap();
    let window_state = || json!({"minimized": window.is_minimized().unwrap(),
        "focused": window.is_focused().unwrap(), "visible": window.is_visible().unwrap()});
    let read = || mail_notifications::permission::notification_permission(app.clone());
    let initial = read().await;
    record(dir, "permission-before", json!({"state": initial, "identifier": app.config().identifier}));
    if initial == mail_notifications::permission::Permission::NotDetermined {
        for _ in 0..120 {
            if dir.join("request-permission").exists() { break; }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        tauri::async_runtime::spawn(mail_notifications::permission::request_notification_permission(app.clone()));
    }
    #[cfg(target_os = "macos")]
    for _ in 0..130 {
        if read().await == mail_notifications::permission::Permission::Allowed { break; }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    record(dir, "permission-after", json!({"state": read().await}));

    let db = Database::open_in_memory().unwrap();
    db.seed_demo_if_empty().unwrap();
    let mut account = db.list_accounts().unwrap().remove(0);
    account.id = ACCOUNT.into();
    account.email = "inbox@example.invalid".into();
    account.provider = ProviderKind::CustomImap;
    account.auth_method = AuthMethod::Password;
    account.server_config = ServerConfig { imap_host: "127.0.0.1".into(), imap_port: 1, ..Default::default() };
    account.last_synced_at = None;
    db.insert_account(&account).unwrap();
    db.ensure_default_folders(&account.id).unwrap();
    let mut settings = db.get_settings().unwrap();
    settings.language = "en".into();
    // The native OCR probe checks the fixed, privacy-preserving notification.
    settings.show_notification_details = false;
    db.save_settings(&settings).unwrap();
    window.minimize().unwrap();
    for _ in 0..80 {
        if window.is_minimized().unwrap() { break; }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    // Let the independent recorder see the historical import, then trigger one new arrival.
    for (n, trigger) in [(1, "import"), (2, "deliver")] {
        record(dir, &format!("ready-{trigger}"), window_state());
        for _ in 0..240 {
            if dir.join(trigger).exists() { break; }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        assert!(dir.join(trigger).exists(), "recorder did not trigger {trigger}");
        MESSAGES.store(n, Ordering::SeqCst);
        let before = REQUESTS.load(Ordering::SeqCst);
        let timestamp = chrono::Utc::now().timestamp_millis();
        let result = sync_account_now(app, &db, ACCOUNT).await;
        assert!(result.unwrap_err().contains("Other"));
        let requests = REQUESTS.load(Ordering::SeqCst) - before;
        assert!(requests <= 1);
        let rows = db.list_threads(Some(&account.id), "inbox", None, false, false, 10, None).unwrap();
        assert_eq!(rows.len(), n);
        assert!(window.is_minimized().unwrap());
        assert!(sync_account_now(app, &db, ACCOUNT).await.unwrap_err().contains("Other"));
        let duplicate = REQUESTS.load(Ordering::SeqCst) > before + requests;
        record(dir, trigger, json!({"rows": n, "otherFolderFailed": true, "window": window_state(),
            "requested": requests == 1, "timeMs": timestamp, "duplicate": duplicate, "entryPoint": "sync_account_now"}));
        assert!(!duplicate);
        assert_eq!(requests, n - 1);
    }
    tokio::time::sleep(Duration::from_secs(10)).await;
}
