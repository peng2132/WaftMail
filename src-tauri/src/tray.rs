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
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub const UNREAD_TRAY_ID: &str = "waft-unread";

/// Whether a tray icon exists to bring the window back.
static TRAY_READY: AtomicBool = AtomicBool::new(false);

pub fn is_ready() -> bool {
    TRAY_READY.load(Ordering::SeqCst)
}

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

/// Tooltip shown on the dedicated unread-mail tray icon when unread messages exist.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn unread_tooltip(language: &str) -> &'static str {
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
            crate::main_window::remember_frame(window.app_handle());
            let _ = window.hide();
            crate::main_window::hidden(window.app_handle());
        });
        return true;
    }
    crate::main_window::remember_frame(window.app_handle());
    let _ = window.hide();
    crate::main_window::hidden(window.app_handle());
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

/// Shows a separate high-contrast mail envelope icon next to Waft's main tray icon while
/// any real account has unread mail in the inbox, matching Outlook's notification-area cue.
/// The `"waft-unread"` icon is created once on first unread mail and toggled with
/// `set_visible` so Windows remembers its taskbar placement instead of hiding recreated icons.
#[cfg(any(not(target_os = "macos"), test))]
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn track_unread<R: Runtime>(app: &AppHandle<R>, db: &crate::db::Database) {
    use std::sync::Arc;
    use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
    use tauri::Listener;
    use tokio::sync::Notify;

    if !is_ready() || app.tray_by_id("waft").is_none() {
        return;
    }

    let icon_size = app
        .default_window_icon()
        .map(|icon| icon.width().min(icon.height()).clamp(32, 48))
        .unwrap_or(32);
    let envelope = unread_envelope_icon(icon_size);
    let wake = Arc::new(Notify::new());
    let db = db.clone();
    let app = app.clone();

    app.listen_any("waftmail://data-changed", {
        let wake = wake.clone();
        move |_| wake.notify_one()
    });
    wake.notify_one();

    tauri::async_runtime::spawn(async move {
        let mut unread_tray: Option<TrayIcon<R>> = None;
        let mut visible = false;
        loop {
            wake.notified().await;
            let Ok(unread) = db.has_unread_inbox() else {
                continue;
            };
            if unread == visible {
                continue;
            }
            if unread {
                if let Some(tray) = unread_tray.as_ref() {
                    match tray.set_visible(true) {
                        Ok(()) => visible = true,
                        Err(err) => tracing::debug!("显示托盘未读邮件图标失败: {err}"),
                    }
                    continue;
                }
                let language = db
                    .get_settings()
                    .map(|settings| settings.language)
                    .unwrap_or_default();
                let builder = TrayIconBuilder::with_id(UNREAD_TRAY_ID)
                    .icon(envelope.clone())
                    .tooltip(unread_tooltip(&language))
                    .show_menu_on_left_click(false)
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        }
                        | TrayIconEvent::DoubleClick {
                            button: MouseButton::Left,
                            ..
                        } = event
                        {
                            show_main(tray.app_handle());
                        }
                    });
                match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| builder.build(&app)))
                {
                    Ok(Ok(tray)) => {
                        unread_tray = Some(tray);
                        visible = true;
                    }
                    Ok(Err(err)) => tracing::debug!("创建托盘未读邮件图标失败: {err}"),
                    Err(_) => tracing::debug!("系统不支持创建独立的托盘未读邮件图标"),
                }
            } else if let Some(tray) = unread_tray.as_ref() {
                match tray.set_visible(false) {
                    Ok(()) => visible = false,
                    Err(err) => tracing::debug!("隐藏托盘未读邮件图标失败: {err}"),
                }
            }
        }
    });
}

#[cfg(any(not(target_os = "macos"), test))]
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn point_to_segment_distance(px: f32, py: f32, ax: f32, ay: f32, bx: f32, by: f32) -> f32 {
    let dx = bx - ax;
    let dy = by - ay;
    let len_sq = dx * dx + dy * dy;
    if len_sq == 0.0 {
        return (px - ax).hypot(py - ay);
    }
    let t = (((px - ax) * dx + (py - ay) * dy) / len_sq).clamp(0.0, 1.0);
    let proj_x = ax + t * dx;
    let proj_y = ay + t * dy;
    (px - proj_x).hypot(py - proj_y)
}

#[cfg(any(not(target_os = "macos"), test))]
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn rounded_rect_sdf(px: f32, py: f32, half_w: f32, half_h: f32, radius: f32) -> f32 {
    let qx = px.abs() - (half_w - radius);
    let qy = py.abs() - (half_h - radius);
    qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0) - radius
}

/// Renders a crisp, high-contrast landscape mail envelope icon (warm golden-amber body with
/// dark umber outline and V-flap creases) visible on both light and dark taskbars.
#[cfg(any(not(target_os = "macos"), test))]
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(crate) fn unread_envelope_icon(size: u32) -> tauri::image::Image<'static> {
    let size = size.max(16);
    let mut rgba = vec![0u8; (size * size * 4) as usize];
    const SUB: usize = 4;
    let total_samples = (SUB * SUB) as f32;

    // Envelope box centered horizontally at (0.50, 0.51), width 0.88, height 0.66.
    let cx = 0.50f32;
    let cy = 0.51f32;
    let half_w = 0.44f32;
    let half_h = 0.33f32;
    let corner_r = 0.08f32;
    let border_half = 0.038f32;
    let flap_half = 0.042f32;
    let crease_half = 0.026f32;

    for y in 0..size {
        for x in 0..size {
            let mut acc_r = 0.0f32;
            let mut acc_g = 0.0f32;
            let mut acc_b = 0.0f32;
            let mut covered = 0usize;

            for sy in 0..SUB {
                for sx in 0..SUB {
                    let u = (x as f32 + (sx as f32 + 0.5) / SUB as f32) / size as f32;
                    let v = (y as f32 + (sy as f32 + 0.5) / SUB as f32) / size as f32;

                    let d_outer = rounded_rect_sdf(u - cx, v - cy, half_w, half_h, corner_r);
                    if d_outer > 0.0 {
                        continue;
                    }

                    // Gradient fill across the envelope body (lighter top flap -> richer amber base).
                    let grad_t = ((v - (cy - half_h)) / (2.0 * half_h)).clamp(0.0, 1.0);
                    let mut r = 254.0 - grad_t * 9.0; // 254 -> 245
                    let mut g = 240.0 - grad_t * 78.0; // 240 -> 162
                    let mut b = 138.0 - grad_t * 124.0; // 138 -> 14

                    // Bright upper flap highlight inside the V.
                    let v_flap_y = 0.22 + (0.56 - 0.22) * (1.0 - (u - 0.5).abs() / 0.41);
                    if v < v_flap_y && (u - 0.5).abs() <= 0.41 {
                        r = 255.0;
                        g = 247.0;
                        b = 186.0;
                    }

                    let d_left_flap = point_to_segment_distance(u, v, 0.09, 0.22, 0.50, 0.56);
                    let d_right_flap = point_to_segment_distance(u, v, 0.91, 0.22, 0.50, 0.56);
                    let d_flap = d_left_flap.min(d_right_flap);

                    let d_left_crease = point_to_segment_distance(u, v, 0.10, 0.80, 0.37, 0.48);
                    let d_right_crease = point_to_segment_distance(u, v, 0.90, 0.80, 0.63, 0.48);
                    let d_crease = d_left_crease.min(d_right_crease);

                    if d_outer > -border_half * 2.0 || d_flap < flap_half {
                        r = 120.0;
                        g = 53.0;
                        b = 15.0;
                    } else if d_crease < crease_half {
                        r = 161.0;
                        g = 82.0;
                        b = 22.0;
                    }

                    acc_r += r;
                    acc_g += g;
                    acc_b += b;
                    covered += 1;
                }
            }

            let offset = ((y * size + x) * 4) as usize;
            if covered > 0 {
                let count = covered as f32;
                rgba[offset] = (acc_r / count).round().clamp(0.0, 255.0) as u8;
                rgba[offset + 1] = (acc_g / count).round().clamp(0.0, 255.0) as u8;
                rgba[offset + 2] = (acc_b / count).round().clamp(0.0, 255.0) as u8;
                rgba[offset + 3] = ((count / total_samples) * 255.0).round().clamp(0.0, 255.0) as u8;
            }
        }
    }

    tauri::image::Image::new_owned(rgba, size, size)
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
        if let Some(unread) = app.tray_by_id(UNREAD_TRAY_ID) {
            let _ = unread.set_tooltip(Some(unread_tooltip(language)));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unread_envelope_icon_renders_crisp_envelope_across_standard_tray_sizes() {
        for size in [16, 20, 24, 32, 48] {
            let icon = unread_envelope_icon(size);
            let pixel = |x, y| {
                let offset = ((y * size + x) * 4) as usize;
                &icon.rgba()[offset..offset + 4]
            };
            assert_eq!((icon.width(), icon.height()), (size, size));
            // Top & bottom outer margins outside the landscape envelope are transparent.
            assert_eq!(pixel(size / 2, 0)[3], 0);
            assert_eq!(pixel(0, 0)[3], 0);
            assert_eq!(pixel(size / 2, size - 1)[3], 0);
            // Center-bottom body is opaque warm gold/amber.
            let body = pixel(size / 2, size * 70 / 100);
            assert_eq!(body[3], 255);
            assert!(body[0] > 200 && body[1] > 140 && body[2] < 120);
            // Center V-flap vertex area displays crisp dark-umber contrast.
            let mut has_dark_flap = false;
            for yy in (size * 50 / 100)..=(size * 58 / 100) {
                let flap_px = pixel(size / 2, yy);
                if flap_px[3] == 255 && flap_px[0] < 165 && flap_px[1] < 105 {
                    has_dark_flap = true;
                }
            }
            assert!(has_dark_flap, "size {size} should show clear dark envelope flap lines");
        }
    }

    #[test]
    fn tray_menu_and_unread_tooltip_cover_every_interface_language() {
        for language in ["zh-CN", "zh-Hant", "en", "ja", "fr", "es", ""] {
            let (open, quit) = labels(language);
            assert!(open.contains("Waft") && quit.contains("Waft"), "{language}");
            assert_ne!(open, quit);
            let tip = unread_tooltip(language);
            assert!(tip.contains("Waft"), "{language}");
            assert_ne!(tip, "Waft");
        }
        assert_eq!(labels(""), labels("zh-CN"));
        assert_eq!(unread_tooltip(""), unread_tooltip("zh-CN"));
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
