use crate::db::Database;
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;

/// An OS notification can show on the lock screen. Keep it free of mail and account details.
fn message(language: &str) -> &'static str {
    match language {
        "en" => "You have new mail.",
        "zh-Hant" => "你有新郵件。",
        "ja" => "新着メールがあります。",
        "fr" => "Vous avez du nouveau courrier.",
        "es" => "Tienes correo nuevo.",
        _ => "你有新邮件。",
    }
}

/// Returns whether this sync round has handed off its notification to the platform.
pub(crate) fn announce(app: &AppHandle, db: &Database) -> bool {
    if db.take_new_inbox_count() == 0 {
        return false;
    }
    let Ok(settings) = db.get_settings() else {
        return false;
    };
    if !settings.new_mail_notifications
        || app.webview_windows().values().any(|window| {
            window.is_focused().unwrap_or(false)
                && window.is_visible().unwrap_or(true)
                && !window.is_minimized().unwrap_or(false)
        })
    {
        return false;
    }
    let app = app.clone();
    let body = message(&settings.language);
    tauri::async_runtime::spawn_blocking(move || {
        match app.notification().builder().title("Waft").body(body).show() {
            Ok(()) => tracing::debug!("desktop new-mail notification requested"),
            Err(error) => tracing::warn!(%error, "could not show desktop new-mail notification"),
        }
    });
    true
}
