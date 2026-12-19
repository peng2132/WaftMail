use crate::db::{Database, InboxPreview};
use crate::models::AppSettings;
use tauri::{AppHandle, Manager};
pub(crate) mod permission;
#[cfg(target_os = "windows")]
pub(crate) mod windows_sender;
#[cfg(not(target_os = "windows"))]
use tauri_plugin_notification::NotificationExt;

/// The private fallback must never include mail or account details.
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

/// Keep each untrusted field on one line, even in the expanded notification.
fn line(value: &str, limit: usize) -> String {
    let mut text = String::new();
    let mut space = false;
    let mut length = 0;
    for c in value.chars() {
        if c.is_whitespace() {
            space = !text.is_empty();
            continue;
        }
        if c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}') {
            continue;
        }
        length += 1 + usize::from(space);
        if length > limit {
            text.push('…');
            break;
        }
        if space { text.push(' '); }
        text.push(c);
        space = false;
    }
    text
}

fn details(language: &str, count: usize, mail: InboxPreview) -> (String, String) {
    let (unknown, untitled, separator) = match language {
        "en" => ("Unknown sender", "(No subject)", ": "),
        "fr" => ("Expéditeur inconnu", "(Sans objet)", " : "),
        "es" => ("Remitente desconocido", "(Sin asunto)", ": "),
        "ja" => ("不明な差出人", "（件名なし）", "："),
        "zh-Hant" => ("未知發件人", "(無主題)", "："),
        _ => ("未知发件人", "(无主题)", "："),
    };
    let email = line(&mail.email, 80);
    let name = line(&mail.display_name, 20);
    let original = mail.display_name.trim();
    let address = mail.email.trim();
    let mut title = if name.is_empty() || original.eq_ignore_ascii_case(address)
        || address.split_once('@').is_some_and(|(local, _)| original.eq_ignore_ascii_case(local))
    {
        email
    } else {
        format!("{name} · {email}")
    };
    if count > 1 { title = format!("({count}) {title}"); }

    let mut sender = line(&mail.from.name, 30);
    if sender.is_empty() { sender = line(&mail.from.email, 50); }
    if sender.is_empty() { sender = unknown.into(); }
    let subject = line(&mail.subject, 64);
    let subject = if subject.is_empty() { untitled } else { &subject };
    let mut body = format!("{sender}{separator}{subject}");
    let snippet = line(&mail.snippet, 80);
    if !snippet.is_empty() && snippet != subject {
        body.push('\n');
        body.push_str(&snippet);
    }
    (title, body)
}

pub(crate) fn content(
    db: &Database, settings: &AppSettings, count: usize, id: Option<&str>,
) -> (String, String) {
    if let Some(id) = id.filter(|_| settings.show_notification_details) {
        match db.inbox_preview(id) {
            Ok(Some(mail)) => return details(&settings.language, count, mail),
            Ok(None) => {}
            Err(_) => tracing::warn!("could not read desktop notification preview"),
        }
    }
    ("Waft".into(), message(&settings.language).into())
}

#[cfg(test)]
#[test]
fn preview_handles_long_account_names_and_empty_or_multiline_fields() {
    let mail = || InboxPreview {
        display_name: "LONG-ACCOUNT-NAME@example.com ".into(),
        email: "long-account-name@example.com".into(),
        from: crate::models::Participant { name: "\0\n".into(), email: "alex@example.com".into() },
        subject: "\u{202e}".into(),
        snippet: " \tHello\r\n world\0 ".into(),
    };
    let (title, body) = details("en", 3, mail());
    assert_eq!(title, "(3) long-account-name@example.com");
    assert_eq!(body, "alex@example.com: (No subject)\nHello world");
    let repeated = InboxPreview { subject: "Hello world".into(), ..mail() };
    assert_eq!(details("en", 1, repeated).1, "alex@example.com: Hello world");
    assert_eq!(line("本周会议", 2), "本周…");
}

#[cfg(target_os = "windows")]
fn windows_notification(app_id: &str, title: &str, body: &str) -> tauri_winrt_notification::Toast {
    let toast = tauri_winrt_notification::Toast::new(app_id).title(title);
    let (first, second) = windows_rows(body);
    toast.text1(first).text2(second)
}

#[cfg(target_os = "windows")]
fn windows_rows(body: &str) -> (&str, &str) {
    body.split_once('\n').unwrap_or(("", body))
}

#[cfg(all(test, target_os = "windows"))]
#[test]
fn windows_preview_uses_separate_rows_without_changing_private_notifications() {
    assert_eq!(windows_rows("Alex: Meeting\nAt noon"), ("Alex: Meeting", "At noon"));
    assert_eq!(windows_rows(message("en")), ("", "You have new mail."));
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
    let pending = db.take_new_inbox();
    if pending.count == 0 {
        return false;
    }
    let Ok(settings) = db.get_settings() else {
        return false;
    };
    if !settings.new_mail_notifications || in_use(app) {
        return false;
    }
    let (title, body) = content(db, &settings, pending.count, pending.preview_id());
    #[cfg(windows)]
    let target = pending.message_id().and_then(|id| match db.notification_target(id) {
        Ok(target) => target,
        Err(_) => {
            tracing::warn!("could not resolve desktop notification target");
            None
        }
    });
    #[cfg(target_os = "macos")]
    if !tauri::is_dev() {
        return macos::show(app, title, body);
    }

    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "windows")]
        let result = windows_notification(&app.config().identifier, &title, &body)
            .on_activated(move |_| {
                // WinRT invokes this on its own thread. Keep activation in process and
                // never put mail identifiers into the system notification arguments.
                let app = app.clone();
                let target = target.clone();
                tauri::async_runtime::spawn_blocking(move || crate::main_window::open_notification(&app, target));
                Ok(())
            })
            .show();
        #[cfg(not(target_os = "windows"))]
        let result = {
            // Linux notification servers may interpret the body as markup.
            #[cfg(target_os = "linux")]
            let body = body.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
            let notification = app.notification().builder().title(title).body(body);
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

    fn notification(title: &str, body: &str) -> Retained<NSUserNotification> {
        let notification = NSUserNotification::new();
        notification.setTitle(Some(&NSString::from_str(title)));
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

    pub(super) fn show(app: &AppHandle, title: String, body: String) -> bool {
        if let Err(error) = app.run_on_main_thread(move || {
            if objc2::available!(macos = 10.14) {
                extern "C" {
                    fn waft_deliver_notification(
                        title: *const std::ffi::c_char, body: *const std::ffi::c_char,
                        complete: extern "C" fn(*const std::ffi::c_char),
                    );
                }
                let title = std::ffi::CString::new(title).expect("notification title has no NUL");
                let body = std::ffi::CString::new(body).expect("notification body has no NUL");
                unsafe { waft_deliver_notification(title.as_ptr(), body.as_ptr(), delivered) };
                return;
            }
            let center = NSUserNotificationCenter::defaultUserNotificationCenter();
            DELEGATE.with(|delegate| {
                // The delegate is unretained by the center. Keep it on the main thread.
                unsafe { center.setDelegate(Some(ProtocolObject::from_ref(&**delegate))) };
            });
            center.deliverNotification(&notification(&title, &body));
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
        let notification = notification("Waft", super::message("en"));
        assert_eq!(
            notification.soundName().as_deref(),
            Some(unsafe { NSUserNotificationDefaultSoundName })
        );
    }
}
