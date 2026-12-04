//! Keeping Waft running after its main window is closed.
//!
//! With "close to tray" on, closing the main window hides it instead of quitting, so mail
//! keeps arriving. On Windows and Linux a notification-area icon opens the window again or
//! quits; on macOS the Dock icon does, as for any Mac app. Where no tray icon could be
//! created (a Linux desktop without the indicator library), closing quits as before, so
//! the app never ends up running with no way back to it.

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager, Runtime, Window};

pub const MAIN_WINDOW: &str = "main";

/// Whether a tray icon exists to bring the window back.
static TRAY_READY: AtomicBool = AtomicBool::new(false);

/// The tray menu entries, kept so their text follows the interface language.
#[cfg(not(target_os = "macos"))]
struct TrayMenu<R: Runtime> {
    open: tauri::menu::MenuItem<R>,
    quit: tauri::menu::MenuItem<R>,
}

/// The tray menu entries ("open", "quit") in the interface language.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn labels(language: &str) -> (&'static str, &'static str) {
    match language {
        "en" => ("Open Waft", "Quit Waft"),
        "zh-Hant" => ("開啟 Waft", "結束 Waft"),
        "ja" => ("Waft を開く", "Waft を終了"),
        "fr" => ("Ouvrir Waft", "Quitter Waft"),
        "es" => ("Abrir Waft", "Salir de Waft"),
        _ => ("打开 Waft", "退出 Waft"),
    }
}

/// Shows, restores and focuses the main window.
pub fn show_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Whether closing the main window should hide it rather than quit: the user wants that,
/// and there is a way back (the Dock on macOS, the tray icon elsewhere).
fn keeps_running<R: Runtime>(app: &AppHandle<R>) -> bool {
    let wanted = app
        .try_state::<crate::commands::AppState>()
        .and_then(|state| state.db.get_settings().ok())
        .is_some_and(|settings| settings.close_to_tray);
    wanted && (cfg!(target_os = "macos") || TRAY_READY.load(Ordering::SeqCst))
}

/// Handles a request to close `window`. Returns true when the window was hidden instead.
pub fn hide_instead_of_closing<R: Runtime>(window: &Window<R>) -> bool {
    if window.label() != MAIN_WINDOW || !keeps_running(window.app_handle()) {
        return false;
    }
    #[cfg(target_os = "macos")]
    if window.is_fullscreen().unwrap_or(false) {
        // A full-screen window hidden in place leaves an empty Space behind. Leave full
        // screen first and hide once the animation has finished.
        let _ = window.set_fullscreen(false);
        let window = window.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(800));
            let _ = window.hide();
        });
        return true;
    }
    let _ = window.hide();
    true
}

/// Creates the notification-area icon (not on macOS, which uses the Dock).
pub fn create<R: Runtime>(app: &AppHandle<R>, language: &str) {
    #[cfg(target_os = "macos")]
    let _ = (app, language);
    #[cfg(not(target_os = "macos"))]
    {
        // On Linux the indicator library is loaded at run time and its absence panics.
        let built = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| build(app, language)));
        match built {
            Ok(Ok(())) => TRAY_READY.store(true, Ordering::SeqCst),
            Ok(Err(error)) => tracing::warn!("无法创建托盘图标，关闭窗口将直接退出: {error}"),
            Err(_) => tracing::warn!("系统缺少托盘图标支持，关闭窗口将直接退出"),
        }
    }
}

#[cfg(not(target_os = "macos"))]
fn build<R: Runtime>(app: &AppHandle<R>, language: &str) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let (open_label, quit_label) = labels(language);
    let open = MenuItem::with_id(app, "tray-open", open_label, true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "tray-quit", quit_label, true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&open, &separator, &quit])?;
    let mut tray = TrayIconBuilder::with_id("waft")
        .tooltip("Waft")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray-open" => show_main(app),
            "tray-quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }
            | TrayIconEvent::DoubleClick { button: MouseButton::Left, .. } = event
            {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    app.manage(TrayMenu { open, quit });
    Ok(())
}

/// Puts the tray menu in the interface language after it changes.
pub fn relabel<R: Runtime>(app: &AppHandle<R>, language: &str) {
    #[cfg(target_os = "macos")]
    let _ = (app, language);
    #[cfg(not(target_os = "macos"))]
    if let Some(menu) = app.try_state::<TrayMenu<R>>() {
        let (open, quit) = labels(language);
        let _ = menu.open.set_text(open);
        let _ = menu.quit.set_text(quit);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_menu_has_text_for_every_interface_language() {
        for language in ["zh-CN", "zh-Hant", "en", "ja", "fr", "es", ""] {
            let (open, quit) = labels(language);
            assert!(open.contains("Waft") && quit.contains("Waft"), "{language}");
            assert_ne!(open, quit);
        }
        assert_eq!(labels(""), labels("zh-CN"));
    }

    #[test]
    fn closing_quits_by_default_only_where_no_tray_icon_may_be_shown() {
        let settings = crate::models::AppSettings::default();
        assert_eq!(settings.close_to_tray, !cfg!(target_os = "linux"));
        // Settings saved before the option existed take the platform default.
        let legacy: crate::models::AppSettings = serde_json::from_str(
            r#"{"theme":"system","listDensity":"card","shortcutPreset":"modern","blockTrackers":true,
                "darkenMessages":true,"sendDelaySeconds":5,"markReadOnOpen":true,"archiveAfterReply":false,
                "confirmBeforeTrash":false,"textZoom":1.0}"#,
        )
        .unwrap();
        assert_eq!(legacy.close_to_tray, !cfg!(target_os = "linux"));
        assert_eq!(legacy.sync_window_days, None);
    }
}
