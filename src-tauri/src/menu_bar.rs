//! Lightweight mode on macOS: Waft in the menu bar rather than the Dock.
//!
//! With the setting on, a menu bar item shows Waft's glyph and how many conversations in the
//! inbox are unread, and opens a small menu: the unread count, open Waft, new message, quit.
//! The Dock icon stays while a Waft window is on screen, so Command-Tab and the app's menus
//! work as usual, and goes once the last window has closed. Mail keeps arriving meanwhile.
//!
//! There is always a way back on screen: when the menu bar is too full and macOS tucks the
//! item under the camera housing, the Dock icon stays (and comes back if the item is pushed
//! out of view later). The first time the Dock icon goes, a bubble points at the item.

/// Shown beside the glyph: nothing while all is read, and never wider than "99+".
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn count_label(unread: u64) -> Option<String> {
    match unread {
        0 => None,
        1..=99 => Some(unread.to_string()),
        _ => Some("99+".into()),
    }
}

/// The menu's entries ("new message"), in the interface language. Opening and quitting share
/// their wording with the tray menu of the other platforms.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn compose_label(language: &str) -> &'static str {
    match language {
        "en" => "New Message",
        "zh-Hant" => "寫新郵件",
        "ja" => "新規メッセージ",
        "fr" => "Nouveau message",
        "es" => "Mensaje nuevo",
        _ => "写新邮件",
    }
}

/// The one-time bubble under the item: where Waft went, and what the item does.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn bubble_text(language: &str) -> (&'static str, &'static str) {
    match language {
        "en" => ("Waft is still here, getting your mail", "Click this icon to open Waft or write a message"),
        "zh-Hant" => ("Waft 在這裡，繼續幫你收信", "點這個圖示打開 Waft 或寫新郵件"),
        "ja" => ("Waft はここでメールを受信し続けます", "このアイコンから Waft を開いたり、メールを書いたりできます"),
        "fr" => ("Waft est toujours là et relève vos courriels", "Cliquez sur cette icône pour ouvrir Waft ou écrire un message"),
        "es" => ("Waft sigue aquí recibiendo tu correo", "Haz clic en este icono para abrir Waft o escribir un mensaje"),
        _ => ("Waft 在这里，继续帮你收信", "点这个图标打开 Waft 或写新邮件"),
    }
}

/// Whether macOS shows the menu bar item: `None` with lightweight mode off (or off macOS),
/// `Some(false)` while a full menu bar keeps it out of view.
#[tauri::command]
pub async fn menu_bar_icon_in_view(app: tauri::AppHandle) -> Option<bool> {
    #[cfg(target_os = "macos")]
    return mac::icon_in_view(&app);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        None
    }
}

/// The first, informational line of the menu.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn unread_line(language: &str, unread: u64) -> String {
    match (language, unread) {
        ("en", 0) => "No unread mail".into(),
        ("en", 1) => "1 unread email".into(),
        ("en", n) => format!("{n} unread emails"),
        ("zh-Hant", 0) => "沒有未讀郵件".into(),
        ("zh-Hant", n) => format!("{n} 封未讀郵件"),
        ("ja", 0) => "未読メールはありません".into(),
        ("ja", n) => format!("未読メール {n} 件"),
        ("fr", 0) => "Aucun courriel non lu".into(),
        ("fr", 1) => "1 courriel non lu".into(),
        ("fr", n) => format!("{n} courriels non lus"),
        ("es", 0) => "No hay correos sin leer".into(),
        ("es", 1) => "1 correo sin leer".into(),
        ("es", n) => format!("{n} correos sin leer"),
        (_, 0) => "没有未读邮件".into(),
        (_, n) => format!("{n} 封未读邮件"),
    }
}

#[cfg(target_os = "macos")]
pub use mac::*;

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, c_void, CString};
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{Arc, Mutex, OnceLock};
    use std::time::Duration;

    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::TrayIconBuilder;
    use tauri::{ActivationPolicy, AppHandle, Listener, Manager};
    use tokio::sync::Notify;

    use super::{bubble_text, compose_label, count_label, unread_line};
    use crate::db::Database;
    use crate::models::AppSettings;

    const ITEM_ID: &str = "waft-menu-bar";
    const GLYPH: &[u8] = include_bytes!("../icons/menubar@2x.png");
    /// Hiding the Dock icon straight after showing it can leave a stale icon behind, so it
    /// goes only once no Waft window has been on screen for this long.
    const DOCK_HIDE_DELAY: Duration = Duration::from_millis(1200);

    /// Whether lightweight mode is on.
    static ON: AtomicBool = AtomicBool::new(false);
    /// Whether Waft has taken its icon out of the Dock.
    static DOCK_HIDDEN: AtomicBool = AtomicBool::new(false);
    /// Moves on every change of what is on screen; a pending Dock change acts only if it has not moved.
    static DOCK_TURN: AtomicU64 = AtomicU64::new(0);
    /// Moves each time the item moves; a pending check acts only if it has not moved again.
    static MOVE_TURN: AtomicU64 = AtomicU64::new(0);
    static APP: OnceLock<AppHandle> = OnceLock::new();

    // src/menu_bar/item.m, called on the main thread with the item's `NSStatusItem`.
    extern "C" {
        fn waft_menu_bar_item_in_view(item: *const c_void) -> bool;
        fn waft_menu_bar_watch(item: *const c_void);
        fn waft_menu_bar_unwatch();
        fn waft_menu_bar_bubble(item: *const c_void, title: *const c_char, detail: *const c_char);
    }

    /// Runs `f` on the main thread with the item's `NSStatusItem`, if the item exists.
    fn with_item<T: Send + 'static>(app: &AppHandle, f: impl FnOnce(*const c_void) -> T + Send + 'static) -> Option<T> {
        let item = app.tray_by_id(ITEM_ID)?;
        item.with_inner_tray_icon(move |inner| {
            inner.ns_status_item().map(|status| f(&*status as *const _ as *const c_void))
        })
        .ok()
        .flatten()
    }

    /// Whether macOS shows the item: on a menu bar and clear of the camera housing.
    pub fn icon_in_view(app: &AppHandle) -> Option<bool> {
        if !ON.load(Ordering::SeqCst) {
            return None;
        }
        with_item(app, |item| unsafe { waft_menu_bar_item_in_view(item) })
    }

    /// macOS moved the item (another app's item came or went, a screen changed). If that took it
    /// out of view while Waft is out of the Dock, the Dock icon comes back.
    #[no_mangle]
    extern "C" fn waft_menu_bar_item_moved() {
        if !DOCK_HIDDEN.load(Ordering::SeqCst) {
            return;
        }
        let Some(app) = APP.get().cloned() else { return };
        let turn = MOVE_TURN.fetch_add(1, Ordering::SeqCst) + 1;
        tauri::async_runtime::spawn(async move {
            // A rearranged menu bar moves items in a burst; look once it has settled.
            tokio::time::sleep(Duration::from_millis(500)).await;
            if MOVE_TURN.load(Ordering::SeqCst) != turn || icon_in_view(&app) != Some(false) {
                return;
            }
            if DOCK_HIDDEN.swap(false, Ordering::SeqCst) {
                let _ = app.set_activation_policy(ActivationPolicy::Regular);
                tracing::debug!("the menu bar item went out of view, so Waft is back in the Dock");
            }
        });
    }

    struct Entries {
        unread: MenuItem<tauri::Wry>,
        open: MenuItem<tauri::Wry>,
        compose: MenuItem<tauri::Wry>,
        quit: MenuItem<tauri::Wry>,
    }

    /// The menu bar item's entries while it exists, and the latest unread count.
    pub struct MenuBar {
        db: Database,
        entries: Mutex<Option<Entries>>,
        unread: AtomicU64,
        wake: Arc<Notify>,
    }

    /// Starts following the unread count and puts the menu bar item up if the setting is on.
    pub fn setup(app: &AppHandle, db: &Database, settings: &AppSettings) {
        let _ = APP.set(app.clone());
        let state = MenuBar {
            db: db.clone(),
            entries: Mutex::new(None),
            unread: AtomicU64::new(0),
            wake: Arc::new(Notify::new()),
        };
        let wake = state.wake.clone();
        app.manage(state);
        // Sync and local changes report here even with the window hidden or its page released.
        app.listen_any("waftmail://data-changed", {
            let wake = wake.clone();
            move |_| wake.notify_one()
        });
        let follower = app.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                wake.notified().await;
                refresh(&follower);
                // A burst of changes (a sync landing) is counted once.
                tokio::time::sleep(Duration::from_millis(400)).await;
            }
        });
        apply(app, settings);
    }

    /// Follows the settings: puts the item up or takes it down, in the interface language,
    /// and settles the Dock icon.
    pub fn apply(app: &AppHandle, settings: &AppSettings) {
        ON.store(settings.menu_bar_mode, Ordering::SeqCst);
        let Some(state) = app.try_state::<MenuBar>() else { return };
        if settings.menu_bar_mode {
            let exists = state.entries.lock().is_ok_and(|entries| entries.is_some());
            if !exists {
                if let Err(error) = build(app, &state, &settings.language) {
                    tracing::warn!(%error, "could not put Waft in the menu bar");
                }
            }
            relabel(&state, &settings.language);
            state.wake.notify_one();
        } else {
            let _ = app.run_on_main_thread(|| unsafe { waft_menu_bar_unwatch() });
            let _ = app.remove_tray_by_id(ITEM_ID);
            if let Ok(mut entries) = state.entries.lock() {
                entries.take();
            }
        }
        settle_dock(app, DOCK_HIDE_DELAY);
    }

    fn build(app: &AppHandle, state: &MenuBar, language: &str) -> tauri::Result<()> {
        let (open_label, quit_label) = crate::tray::labels(language);
        let unread = MenuItem::with_id(app, "menubar-unread", unread_line(language, 0), false, None::<&str>)?;
        let open = MenuItem::with_id(app, "menubar-open", open_label, true, None::<&str>)?;
        let compose = MenuItem::with_id(app, "menubar-compose", compose_label(language), true, None::<&str>)?;
        let quit = MenuItem::with_id(app, "menubar-quit", quit_label, true, Some("CmdOrCtrl+Q"))?;
        let menu = Menu::with_items(app, &[
            &unread,
            &PredefinedMenuItem::separator(app)?,
            &open,
            &compose,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ])?;
        TrayIconBuilder::with_id(ITEM_ID)
            .icon(glyph())
            .icon_as_template(true)
            .tooltip("Waft")
            .menu(&menu)
            .show_menu_on_left_click(true)
            .on_menu_event(|app, event| match event.id().as_ref() {
                "menubar-open" => crate::tray::show_main(app),
                "menubar-compose" => crate::main_window::request_compose(app),
                "menubar-quit" => app.exit(0),
                _ => {}
            })
            .build(app)?;
        if let Ok(mut entries) = state.entries.lock() {
            *entries = Some(Entries { unread, open, compose, quit });
        }
        with_item(app, |item| unsafe { waft_menu_bar_watch(item) });
        Ok(())
    }

    fn relabel(state: &MenuBar, language: &str) {
        let Ok(entries) = state.entries.lock() else { return };
        let Some(entries) = entries.as_ref() else { return };
        let (open, quit) = crate::tray::labels(language);
        let _ = entries.open.set_text(open);
        let _ = entries.compose.set_text(compose_label(language));
        let _ = entries.quit.set_text(quit);
        let _ = entries.unread.set_text(unread_line(language, state.unread.load(Ordering::SeqCst)));
    }

    /// Counts the unread mail again and shows it beside the glyph and in the menu.
    fn refresh(app: &AppHandle) {
        if !ON.load(Ordering::SeqCst) {
            return;
        }
        let Some(state) = app.try_state::<MenuBar>() else { return };
        let Ok(unread) = state.db.unread_inbox_count() else { return };
        state.unread.store(unread, Ordering::SeqCst);
        let language = state.db.get_settings().map(|settings| settings.language).unwrap_or_default();
        if let Some(item) = app.tray_by_id(ITEM_ID) {
            let _ = item.set_title(count_label(unread));
            tracing::debug!(unread, place = ?item.rect().ok().flatten(), "showed the unread count in the menu bar");
        }
        relabel(&state, &language);
    }

    fn glyph() -> tauri::image::Image<'static> {
        let mut decoder = png::Decoder::new(std::io::Cursor::new(GLYPH));
        decoder.set_transformations(png::Transformations::normalize_to_color8());
        let decoded = decoder.read_info().ok().and_then(|mut reader| {
            let mut rgba = vec![0; reader.output_buffer_size()?];
            let frame = reader.next_frame(&mut rgba).ok()?;
            (frame.color_type == png::ColorType::Rgba).then(|| {
                rgba.truncate(frame.buffer_size());
                tauri::image::Image::new_owned(rgba, frame.width, frame.height)
            })
        });
        decoded.unwrap_or_else(|| tauri::image::Image::new_owned(vec![0; 4], 1, 1))
    }

    /// A Waft window is about to be shown: the Dock icon comes back first, so the window
    /// arrives with the app's menus and a place in Command-Tab.
    pub fn window_shown<R: tauri::Runtime>(app: &AppHandle<R>) {
        DOCK_TURN.fetch_add(1, Ordering::SeqCst);
        if DOCK_HIDDEN.swap(false, Ordering::SeqCst) {
            let _ = app.set_activation_policy(ActivationPolicy::Regular);
            tracing::debug!("a window is coming, so Waft is back in the Dock");
        }
    }

    /// A Waft window has gone (or the setting changed). In lightweight mode, once no window
    /// has been on screen for `delay` and the menu bar item is in view, the Dock icon goes;
    /// otherwise it comes back.
    pub fn settle_dock<R: tauri::Runtime>(app: &AppHandle<R>, delay: Duration) {
        let turn = DOCK_TURN.fetch_add(1, Ordering::SeqCst) + 1;
        if !ON.load(Ordering::SeqCst) {
            if DOCK_HIDDEN.swap(false, Ordering::SeqCst) {
                let _ = app.set_activation_policy(ActivationPolicy::Regular);
            }
            return;
        }
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(delay).await;
            if DOCK_TURN.load(Ordering::SeqCst) != turn || !ON.load(Ordering::SeqCst) {
                return;
            }
            let on_screen = app
                .webview_windows()
                .values()
                // A minimized window lives in the Dock and needs its icon there.
                .any(|window| window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(false));
            if on_screen {
                return;
            }
            let Some(item_app) = APP.get() else { return };
            if icon_in_view(item_app) != Some(true) {
                // Without a visible item the Dock is the only way back.
                tracing::debug!("the menu bar has no room for Waft's icon, so Waft stays in the Dock");
                if DOCK_HIDDEN.swap(false, Ordering::SeqCst) {
                    let _ = app.set_activation_policy(ActivationPolicy::Regular);
                }
                return;
            }
            if !DOCK_HIDDEN.swap(true, Ordering::SeqCst) {
                let _ = app.set_activation_policy(ActivationPolicy::Accessory);
                tracing::debug!("no window on screen, so Waft left the Dock");
                first_bubble(item_app);
            }
        });
    }

    /// The first time Waft leaves the Dock, a bubble under the item says where it went.
    fn first_bubble(app: &AppHandle) {
        let Some(state) = app.try_state::<MenuBar>() else { return };
        if !state.db.take_first_menu_bar_bubble().unwrap_or(false) {
            return;
        }
        let language = state.db.get_settings().map(|settings| settings.language).unwrap_or_default();
        let (title, detail) = bubble_text(&language);
        let (title, detail) = (CString::new(title).unwrap_or_default(), CString::new(detail).unwrap_or_default());
        with_item(app, move |item| unsafe { waft_menu_bar_bubble(item, title.as_ptr(), detail.as_ptr()) });
        tracing::debug!("pointed at the menu bar item with a bubble, once");
    }

    /// A Waft window has been hidden or closed.
    pub fn window_hidden<R: tauri::Runtime>(app: &AppHandle<R>) {
        settle_dock(app, DOCK_HIDE_DELAY);
    }

}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_count_beside_the_glyph_shows_unread_mail_only_and_stays_narrow() {
        assert_eq!(count_label(0), None);
        assert_eq!(count_label(1).as_deref(), Some("1"));
        assert_eq!(count_label(99).as_deref(), Some("99"));
        assert_eq!(count_label(100).as_deref(), Some("99+"));
        assert_eq!(count_label(48_211).as_deref(), Some("99+"));
    }

    #[test]
    fn the_menu_reads_in_every_interface_language() {
        let languages = ["zh-CN", "zh-Hant", "en", "ja", "fr", "es"];
        let mut seen = std::collections::HashSet::new();
        for language in languages {
            let none = unread_line(language, 0);
            let some = unread_line(language, 12);
            assert!(!none.contains("12") && some.contains("12"), "{language}");
            assert_ne!(none, some, "{language}");
            assert!(seen.insert(compose_label(language)), "{language} has its own wording");
            let (open, quit) = crate::tray::labels(language);
            assert!(!open.is_empty() && !quit.is_empty());
        }
        assert_eq!(unread_line("en", 1), "1 unread email");
        assert_eq!(unread_line("en", 3), "3 unread emails");
        assert_eq!(unread_line("zh-CN", 3), "3 封未读邮件");
        let bubbles: std::collections::HashSet<_> = languages.iter().map(|language| bubble_text(language)).collect();
        assert_eq!(bubbles.len(), languages.len(), "each language has its own bubble");
        assert_eq!(bubble_text("xx"), bubble_text("zh-CN"));
        // An unknown language falls back to Simplified Chinese, like the rest of the app.
        assert_eq!(unread_line("xx", 0), unread_line("zh-CN", 0));
    }
}
