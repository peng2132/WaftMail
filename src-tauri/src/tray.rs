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
/// Waft's one notification-area icon.
#[cfg_attr(target_os = "macos", allow(dead_code))]
const TRAY_ID: &str = "waft";
/// The unread dot, in sixteenths of the icon's shorter side: the grid of the 16-pixel icon
/// Windows shows at 100% scaling, so the dot's edge falls on whole pixels there. It sits
/// flush in the bottom-right corner, clear of the envelope, with a gap around it.
#[cfg_attr(target_os = "macos", allow(dead_code))]
const UNREAD_DOT_CENTER: (f32, f32) = (13.0, 13.0);
#[cfg_attr(target_os = "macos", allow(dead_code))]
const UNREAD_DOT_RADIUS: f32 = 3.0;
#[cfg_attr(target_os = "macos", allow(dead_code))]
const UNREAD_GAP_RADIUS: f32 = 4.0;
#[cfg_attr(target_os = "macos", allow(dead_code))]
const UNREAD_DOT_COLOR: [u8; 3] = [255, 59, 48];

/// Whether a tray icon exists to bring the window back.
static TRAY_READY: AtomicBool = AtomicBool::new(false);
/// Whether the tray icon currently carries the unread mark.
#[cfg_attr(target_os = "macos", allow(dead_code))]
static UNREAD_MARKED: AtomicBool = AtomicBool::new(false);

pub fn is_ready() -> bool {
    TRAY_READY.load(Ordering::SeqCst)
}

/// The tray menu entries, kept so their text follows the interface language.
#[cfg(not(target_os = "macos"))]
struct TrayMenu<R: Runtime> {
    open: tauri::menu::MenuItem<R>,
    quit: tauri::menu::MenuItem<R>,
}

/// The tray menu entries ("open", "quit") in the interface language, shared by the macOS
/// menu bar item.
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

/// The tray icon's tooltip: the app name, saying so while the inbox has unread mail.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn tooltip(language: &str, unread: bool) -> &'static str {
    if unread {
        unread_tooltip(language)
    } else {
        "Waft"
    }
}

#[cfg_attr(target_os = "macos", allow(dead_code))]
fn unread_tooltip(language: &str) -> &'static str {
    match language {
        "en" => "Waft — Unread mail",
        "zh-Hant" => "Waft — 有未讀郵件",
        "ja" => "Waft — 未読メールがあります",
        "fr" => "Waft — Courrier non lu",
        "es" => "Waft — Correo sin leer",
        _ => "Waft — 有未读邮件",
    }
}

/// Shows, restores and focuses the main window. If its page was released while Waft sat in
/// the background, the window is built again first.
pub fn show_main<R: Runtime>(app: &AppHandle<R>) {
    #[cfg(target_os = "macos")]
    crate::menu_bar::window_shown(app);
    if crate::main_window::open(app, crate::main_window::Then::Show) {
        return;
    }
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Whether closing the main window should hide it rather than quit: the user wants that,
/// and there is a way back (the Dock or the menu bar on macOS, the tray icon elsewhere).
fn keeps_running<R: Runtime>(app: &AppHandle<R>) -> bool {
    let wanted = app
        .try_state::<crate::commands::AppState>()
        .and_then(|state| state.db.get_settings().ok())
        .is_some_and(|settings| settings.close_to_tray || (cfg!(target_os = "macos") && settings.menu_bar_mode));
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
            crate::main_window::remember_frame(window.app_handle());
            let _ = window.hide();
            crate::main_window::hidden(window.app_handle());
            crate::menu_bar::window_hidden(window.app_handle());
        });
        return true;
    }
    crate::main_window::remember_frame(window.app_handle());
    let _ = window.hide();
    crate::main_window::hidden(window.app_handle());
    #[cfg(target_os = "macos")]
    crate::menu_bar::window_hidden(window.app_handle());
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
    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip(tooltip(language, false))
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

/// Marks Waft's own tray icon while any real account has unread mail in the inbox.
///
/// The mark is drawn on the one icon Waft already shows: a second notification-area icon
/// reads as a second program. The database event is emitted by sync and local changes even
/// with the window hidden or its page released.
#[cfg(any(not(target_os = "macos"), test))]
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn track_unread<R: Runtime>(app: &AppHandle<R>, db: &crate::db::Database) {
    use std::sync::Arc;
    use tauri::Listener;
    use tokio::sync::Notify;

    if !is_ready() {
        return;
    }
    let (Some(tray), Some(icon)) = (app.tray_by_id(TRAY_ID), app.default_window_icon()) else {
        return;
    };
    let icon = icon.clone().to_owned();
    let marked = unread_icon(&icon);
    let wake = Arc::new(Notify::new());
    let db = db.clone();

    app.listen_any("waftmail://data-changed", {
        let wake = wake.clone();
        move |_| wake.notify_one()
    });
    wake.notify_one();

    tauri::async_runtime::spawn(async move {
        loop {
            wake.notified().await;
            let Ok(unread) = db.has_unread_inbox() else {
                continue;
            };
            if unread == UNREAD_MARKED.load(Ordering::SeqCst) {
                continue;
            }
            let next = if unread { &marked } else { &icon };
            match tray.set_icon(Some(next.clone())) {
                Ok(()) => {
                    UNREAD_MARKED.store(unread, Ordering::SeqCst);
                    let language = db.get_settings().map(|settings| settings.language).unwrap_or_default();
                    let _ = tray.set_tooltip(Some(tooltip(&language, unread)));
                }
                Err(err) => tracing::debug!("更新托盘未读标记失败: {err}"),
            }
        }
    });
}

/// The tray icon with a red dot in its bottom-right corner.
///
/// The dot is kept apart from the icon by a gap cut out of it rather than by a ring of
/// its own, so it reads as part of the icon on a light or a dark taskbar alike.
#[cfg(any(not(target_os = "macos"), test))]
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(crate) fn unread_icon(icon: &tauri::image::Image<'_>) -> tauri::image::Image<'static> {
    const SAMPLES: u32 = 4;

    let (width, height) = (icon.width(), icon.height());
    let unit = width.min(height) as f32 / 16.0;
    let (cx, cy) = (UNREAD_DOT_CENTER.0 * unit, UNREAD_DOT_CENTER.1 * unit);
    let (dot_radius, gap_radius) = (UNREAD_DOT_RADIUS * unit, UNREAD_GAP_RADIUS * unit);
    let mut rgba = icon.rgba().to_vec();
    for y in 0..height {
        for x in 0..width {
            if (x as f32 + 0.5 - cx).hypot(y as f32 + 0.5 - cy) > gap_radius + 1.0 {
                continue;
            }
            // How much of the pixel the dot covers, and how much the gap around it clears.
            let (mut in_dot, mut in_gap) = (0u32, 0u32);
            for sy in 0..SAMPLES {
                for sx in 0..SAMPLES {
                    let px = x as f32 + (sx as f32 + 0.5) / SAMPLES as f32;
                    let py = y as f32 + (sy as f32 + 0.5) / SAMPLES as f32;
                    let distance = (px - cx).hypot(py - cy);
                    in_dot += u32::from(distance <= dot_radius);
                    in_gap += u32::from(distance > dot_radius && distance <= gap_radius);
                }
            }
            if in_dot + in_gap == 0 {
                continue;
            }
            let total = (SAMPLES * SAMPLES) as f32;
            let dot = in_dot as f32 / total;
            let kept = 1.0 - (in_dot + in_gap) as f32 / total;
            let offset = ((y * width + x) * 4) as usize;
            let under = rgba[offset + 3] as f32 / 255.0 * kept;
            let alpha = dot + under;
            if alpha <= 0.0 {
                rgba[offset..offset + 4].copy_from_slice(&[0; 4]);
                continue;
            }
            for channel in 0..3 {
                let mixed = UNREAD_DOT_COLOR[channel] as f32 * dot + rgba[offset + channel] as f32 * under;
                rgba[offset + channel] = (mixed / alpha).round().clamp(0.0, 255.0) as u8;
            }
            rgba[offset + 3] = (alpha * 255.0).round().clamp(0.0, 255.0) as u8;
        }
    }
    tauri::image::Image::new_owned(rgba, width, height)
}

/// Puts the tray menu and unread tooltip in the interface language after it changes.
pub fn relabel<R: Runtime>(app: &AppHandle<R>, language: &str) {
    #[cfg(target_os = "macos")]
    let _ = (app, language);
    #[cfg(not(target_os = "macos"))]
    {
        if let Some(menu) = app.try_state::<TrayMenu<R>>() {
            let (open, quit) = labels(language);
            let _ = menu.open.set_text(open);
            let _ = menu.quit.set_text(quit);
        }
        if let Some(tray) = app.tray_by_id(TRAY_ID) {
            let _ = tray.set_tooltip(Some(tooltip(language, UNREAD_MARKED.load(Ordering::SeqCst))));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A plain icon of one colour, standing in for the app icon.
    fn plain_icon(size: u32, color: [u8; 4]) -> tauri::image::Image<'static> {
        tauri::image::Image::new_owned(color.repeat((size * size) as usize), size, size)
    }

    #[test]
    fn unread_mark_is_a_crisp_dot_in_the_bottom_right_corner_at_every_tray_size() {
        const BLUE: [u8; 4] = [28, 99, 232, 255];
        const RED: [u8; 4] = [UNREAD_DOT_COLOR[0], UNREAD_DOT_COLOR[1], UNREAD_DOT_COLOR[2], 255];
        for size in [16u32, 20, 24, 32, 48, 64, 256] {
            let unread = unread_icon(&plain_icon(size, BLUE));
            let pixel = |x: u32, y: u32| {
                let offset = ((y * size + x) * 4) as usize;
                &unread.rgba()[offset..offset + 4]
            };
            assert_eq!((unread.width(), unread.height()), (size, size));
            let unit = size as f32 / 16.0;
            let (cx, cy) = (UNREAD_DOT_CENTER.0 * unit, UNREAD_DOT_CENTER.1 * unit);
            for y in 0..size {
                for x in 0..size {
                    let distance = (x as f32 + 0.5 - cx).hypot(y as f32 + 0.5 - cy);
                    let at = pixel(x, y);
                    if distance <= (UNREAD_DOT_RADIUS - 0.75) * unit {
                        assert_eq!(at, &RED, "size {size}: the dot at {x},{y}");
                    } else if distance >= (UNREAD_DOT_RADIUS + 0.75) * unit && distance <= (UNREAD_GAP_RADIUS - 0.75) * unit {
                        assert_eq!(at[3], 0, "size {size}: the gap at {x},{y}");
                    } else if distance >= (UNREAD_GAP_RADIUS + 0.75) * unit {
                        // Everything else, the envelope included, is the app icon untouched.
                        assert_eq!(at, &BLUE, "size {size}: the icon at {x},{y}");
                    }
                }
            }
            // Three eighths of the icon across: seen at a glance, without hiding the envelope.
            let across = (0..size).filter(|x| pixel(*x, cy as u32)[..3] == RED[..3] && pixel(*x, cy as u32)[3] >= 128).count() as f32;
            assert!(across >= size as f32 * 0.3 && across <= size as f32 * 0.4, "size {size}: {across} px wide");
            let touched = unread.rgba().chunks_exact(4).filter(|pixel| *pixel != BLUE).count() as f32;
            assert!(touched / ((size * size) as f32) < 0.22, "size {size}: the mark takes {touched} px");
        }
    }

    #[test]
    fn unread_mark_edges_fall_between_pixels_of_the_sixteen_pixel_icon() {
        // Windows halves the 32-pixel icon for a 100% taskbar. The dot then spans columns
        // and rows 10..16 of that small icon exactly, with no red bleeding into the ninth.
        const BLUE: [u8; 4] = [28, 99, 232, 255];
        const RED: [u8; 4] = [UNREAD_DOT_COLOR[0], UNREAD_DOT_COLOR[1], UNREAD_DOT_COLOR[2], 255];
        let unread = unread_icon(&plain_icon(32, BLUE));
        let pixel = |x: u32, y: u32| {
            let offset = ((y * 32 + x) * 4) as usize;
            &unread.rgba()[offset..offset + 4]
        };
        // One pixel of the small icon: four of the large one.
        let block = |x: u32, y: u32| [pixel(x * 2, y * 2), pixel(x * 2 + 1, y * 2), pixel(x * 2, y * 2 + 1), pixel(x * 2 + 1, y * 2 + 1)];
        for y in 0..32 {
            for x in 0..32 {
                if x < 20 || y < 20 {
                    assert!(pixel(x, y)[3] == 0 || pixel(x, y)[..3] == BLUE[..3], "red outside the dot's square at {x},{y}");
                }
            }
        }
        for (x, y) in [(11, 11), (12, 12), (13, 13), (14, 14), (12, 11), (11, 13), (14, 12)] {
            assert!(block(x, y).iter().all(|pixel| *pixel == RED), "inside the dot at {x},{y}");
        }
        // The dot reaches its square's edges: top, left, right and bottom.
        for (x, y) in [(12, 10), (13, 10), (10, 12), (10, 13), (15, 12), (12, 15)] {
            assert!(block(x, y).iter().filter(|pixel| pixel[..3] == RED[..3] && pixel[3] >= 128).count() >= 2, "the dot's edge at {x},{y}");
        }
        for (x, y) in [(12, 7), (7, 12), (0, 0), (15, 0), (0, 15), (8, 8)] {
            assert!(block(x, y).iter().all(|pixel| *pixel == BLUE), "the icon at {x},{y}");
        }
    }

    #[test]
    fn unread_mark_keeps_the_transparent_corners_of_a_rounded_icon() {
        let size = 32;
        let unread = unread_icon(&plain_icon(size, [0, 0, 0, 0]));
        let pixel = |x: u32, y: u32| {
            let offset = ((y * size + x) * 4) as usize;
            &unread.rgba()[offset..offset + 4]
        };
        // On a fully transparent icon only the dot is drawn, fading at its edge.
        for (x, y) in [(0, 0), (size - 1, 0), (0, size - 1), (size / 2, size / 2), (size - 1, size - 1)] {
            assert_eq!(pixel(x, y)[3], 0, "{x},{y}");
        }
        assert!(unread.rgba().chunks_exact(4).any(|pixel| pixel[3] > 0 && pixel[3] < 255));
        assert!(unread.rgba().chunks_exact(4).all(|pixel| pixel[3] == 0 || pixel[..3] == UNREAD_DOT_COLOR));
    }

    #[test]
    fn tray_menu_and_unread_tooltip_cover_every_interface_language() {
        for language in ["zh-CN", "zh-Hant", "en", "ja", "fr", "es", ""] {
            let (open, quit) = labels(language);
            assert!(open.contains("Waft") && quit.contains("Waft"), "{language}");
            assert_ne!(open, quit);
            let tip = tooltip(language, true);
            assert!(tip.contains("Waft"), "{language}");
            assert_ne!(tip, "Waft");
            assert_eq!(tooltip(language, false), "Waft");
        }
        assert_eq!(labels(""), labels("zh-CN"));
        assert_eq!(tooltip("", true), tooltip("zh-CN", true));
    }

    #[test]
    fn closing_quits_by_default_only_where_no_tray_icon_may_be_shown() {
        let settings = crate::models::AppSettings::default();
        assert_eq!(settings.close_to_tray, !cfg!(target_os = "linux"));
        assert!(!settings.launch_at_login);
        assert!(!settings.start_minimized);
        // Settings saved before these options existed take their defaults.
        let legacy: crate::models::AppSettings = serde_json::from_str(
            r#"{"theme":"system","listDensity":"card","shortcutPreset":"modern","blockTrackers":true,
                "darkenMessages":true,"sendDelaySeconds":5,"markReadOnOpen":true,"archiveAfterReply":false,
                "confirmBeforeTrash":false,"textZoom":1.0}"#,
        )
        .unwrap();
        assert_eq!(legacy.close_to_tray, !cfg!(target_os = "linux"));
        assert_eq!(legacy.sync_window_days, None);
        assert!(!legacy.launch_at_login);
        assert!(!legacy.start_minimized);
    }
}
