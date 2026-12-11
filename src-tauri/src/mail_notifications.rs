use crate::db::Database;
use tauri::{AppHandle, Manager};
pub(crate) mod permission;
#[cfg(target_os = "windows")]
pub(crate) mod windows_sender;
#[cfg(not(target_os = "windows"))]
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

/// Whether the reader is looking at a Waft window, where new mail already shows.
pub(crate) fn in_use(app: &AppHandle) -> bool {
    app.webview_windows().values().any(|window| {
        window.is_focused().unwrap_or(false)
            && window.is_visible().unwrap_or(true)
            && !window.is_minimized().unwrap_or(false)
    })
}

/// Returns whether this sync round has handed off its notification to the platform.
pub(crate) fn announce(app: &AppHandle, db: &Database) -> bool {
    if db.take_new_inbox_count() == 0 {
        return false;
    }
    let Ok(settings) = db.get_settings() else {
        return false;
    };
    if !settings.new_mail_notifications || in_use(app) {
        return false;
    }
    let body = message(&settings.language);
    #[cfg(target_os = "macos")]
    if !tauri::is_dev() {
        return macos::show(app, body);
    }

    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "windows")]
        let result = notify_rust::Notification::new()
            .app_id(&app.config().identifier).summary("Waft").body(body).sound_name("Default")
            .show().map(|_| ());
        #[cfg(not(target_os = "windows"))]
        let result = {
            let notification = app.notification().builder().title("Waft").body(body);
            #[cfg(target_os = "macos")]
            let notification = notification.sound("NSUserNotificationDefaultSoundName");
            notification.show()
        };
        match result {
            Ok(()) => tracing::debug!("desktop new-mail notification requested"),
            Err(error) => tracing::warn!(%error, "could not show desktop new-mail notification"),
        }
    });
    true
}

// Keep the native API available on the same versions of macOS as the app bundle.
#[cfg(target_os = "macos")]
#[allow(deprecated)]
mod macos {
    use objc2::rc::Retained;
    use objc2::runtime::ProtocolObject;
    use objc2::{define_class, msg_send, AnyThread};
    use objc2_foundation::{
        NSObject, NSObjectProtocol, NSString, NSUserNotification, NSUserNotificationCenter,
        NSUserNotificationCenterDelegate, NSUserNotificationDefaultSoundName,
    };
    use tauri::AppHandle;

    define_class!(
        #[unsafe(super(NSObject))]
        struct WaftMailNotificationDelegate;

        unsafe impl NSObjectProtocol for WaftMailNotificationDelegate {}

        unsafe impl NSUserNotificationCenterDelegate for WaftMailNotificationDelegate {
            #[unsafe(method(userNotificationCenter:shouldPresentNotification:))]
            fn should_present(
                &self,
                _center: &NSUserNotificationCenter,
                _notification: &NSUserNotification,
            ) -> bool {
                // Minimizing the last window can leave Waft as macOS's active app.
                // The caller has already checked that no Waft window is in use.
                true
            }
        }
    );

    thread_local! {
        static DELEGATE: Retained<WaftMailNotificationDelegate> =
            unsafe { msg_send![WaftMailNotificationDelegate::alloc(), init] };
    }

    fn notification(body: &str) -> Retained<NSUserNotification> {
        let notification = NSUserNotification::new();
        notification.setTitle(Some(&NSString::from_str("Waft")));
        notification.setInformativeText(Some(&NSString::from_str(body)));
        notification.setHasActionButton(false);
        notification.setSoundName(Some(unsafe { NSUserNotificationDefaultSoundName }));
        notification
    }

    extern "C" fn delivered(error: *const std::ffi::c_char) {
        if error.is_null() {
            tracing::debug!("desktop new-mail notification requested");
        } else {
            let error = unsafe { std::ffi::CStr::from_ptr(error) }.to_string_lossy();
            tracing::warn!(%error, "could not show desktop new-mail notification");
        }
    }

    pub(super) fn show(app: &AppHandle, body: &'static str) -> bool {
        if let Err(error) = app.run_on_main_thread(move || {
            if objc2::available!(macos = 10.14) {
                extern "C" {
                    fn waft_deliver_notification(body: *const std::ffi::c_char, complete: extern "C" fn(*const std::ffi::c_char));
                }
                let body = std::ffi::CString::new(body).expect("localized notification text has no NUL");
                unsafe { waft_deliver_notification(body.as_ptr(), delivered) };
                return;
            }
            let center = NSUserNotificationCenter::defaultUserNotificationCenter();
            DELEGATE.with(|delegate| {
                // The delegate is unretained by the center. Keep it on the main thread.
                unsafe { center.setDelegate(Some(ProtocolObject::from_ref(&**delegate))) };
            });
            center.deliverNotification(&notification(body));
            tracing::debug!("desktop new-mail notification requested");
        }) {
            tracing::warn!(%error, "could not schedule desktop new-mail notification");
            return false;
        }
        true
    }

    #[cfg(test)]
    #[test]
    fn new_mail_uses_the_macos_default_sound() {
        let notification = notification(super::message("en"));
        assert_eq!(
            notification.soundName().as_deref(),
            Some(unsafe { NSUserNotificationDefaultSoundName })
        );
    }
}
