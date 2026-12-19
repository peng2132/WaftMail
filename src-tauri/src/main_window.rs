//! Releasing the main window's page while Waft waits in the background.
//!
//! A hidden window still holds its whole page: the web view's processes keep several hundred
//! megabytes for it. Checking mail, new-mail notifications, the tray icon, snoozes and
//! queued sends all run in this process and need none of that. So once the window has stayed
//! hidden for a while, the page is asked whether it can go. If nothing unsaved lives in it,
//! it hands over what it was showing and the window is destroyed. Opening Waft again builds
//! the window where it was, and the new page picks up from the handed-over view.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Runtime, State, WebviewWindow,
    WebviewWindowBuilder,
};

use crate::db::NotificationTarget;
use crate::tray::MAIN_WINDOW;

/// How long the window stays hidden before its page may be released. Long enough that
/// closing the window and coming straight back never waits for the page to load again.
const RELEASE_AFTER: Duration = Duration::from_secs(120);
/// Lets a test (or someone measuring memory) shorten the wait.
const RELEASE_AFTER_ENV: &str = "WAFT_RELEASE_HIDDEN_WINDOW_AFTER_SECS";
/// Asked of the hidden page, with the turn (`epoch`) the question belongs to; it answers by
/// calling `release_main_window` with that turn, or not at all.
const RELEASE_REQUEST: &str = "waftmail://release-main-window";

/// What happens to a window that had to be built first, once it is ready.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u8)]
pub enum Then {
    /// Stays out of sight: something other than the user needs the page.
    StayHidden = 0,
    /// Sits minimized in the taskbar, for a background start with no tray icon to return by.
    Minimize = 1,
    Show = 2,
}

impl Then {
    fn from_u8(value: u8) -> Self {
        match value {
            2 => Self::Show,
            1 => Self::Minimize,
            _ => Self::StayHidden,
        }
    }
}

/// Where the window was on screen, in physical pixels of the display it was on.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Frame {
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    /// Pixels per point on that display.
    scale: f64,
    maximized: bool,
}

/// What a page that was not there did not hear. A page built after a release (or after a
/// background start) asks for it; until it has, send results are kept rather than sent to
/// a page that may not be listening yet.
#[derive(Default)]
struct Missed {
    listening: bool,
    /// How sends ended while no page was listening.
    results: Vec<Value>,
    /// The latest sync status of each account, whoever heard it.
    statuses: HashMap<String, Value>,
    /// A new message was asked for (from the menu bar) while no page was listening.
    compose: bool,
    notification_target: Option<NotificationTarget>,
}

/// Handed to the page that asks what it missed.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MissedEvents {
    deliveries: Vec<Value>,
    /// Empty for a page that was there from the start: it heard them itself.
    sync_statuses: Vec<Value>,
    /// Start a new message once the page is ready.
    compose_requested: bool,
    notification_target: Option<NotificationTarget>,
}

/// More unseen results than this and the oldest are dropped.
const MISSED_LIMIT: usize = 50;
const DELIVERY: &str = "waftmail://delivery";
/// Asks the main page to start a new message.
const COMPOSE_REQUEST: &str = "waftmail://compose-requested";

impl Missed {
    /// Whether the page hears this result now. Otherwise it is kept for the next page.
    fn hears(&mut self, result: impl FnOnce() -> Option<Value>) -> bool {
        if self.listening {
            return true;
        }
        if let Some(result) = result() {
            if self.results.len() >= MISSED_LIMIT {
                self.results.remove(0);
            }
            self.results.push(result);
        }
        false
    }

    /// Whether the page hears a request for a new message now. Otherwise it waits for the
    /// next page.
    fn hears_compose(&mut self) -> bool {
        if !self.listening {
            self.compose = true;
        }
        self.listening
    }

    #[cfg(any(windows, test))]
    fn hears_notification(&mut self, target: &NotificationTarget) -> bool {
        if !self.listening {
            self.notification_target = Some(target.clone());
        }
        self.listening
    }

    fn take(&mut self) -> MissedEvents {
        let late = !std::mem::replace(&mut self.listening, true);
        MissedEvents {
            deliveries: std::mem::take(&mut self.results),
            sync_statuses: if late { self.statuses.values().cloned().collect() } else { Vec::new() },
            compose_requested: std::mem::take(&mut self.compose),
            notification_target: self.notification_target.take(),
        }
    }
}

pub struct MainWindow {
    app: AppHandle,
    release_after: Duration,
    /// Held while the window is let go and while someone asks for it, so that a request to
    /// open it either stops the release or finds it finished, never in between.
    gate: Mutex<()>,
    /// Moves on every hide and every request to open; a release acts only if it has not
    /// moved since the page agreed to go.
    epoch: AtomicU64,
    /// Waft is running without a main window on purpose, and builds one when asked.
    released: AtomicBool,
    building: AtomicBool,
    /// The most visible of the outcomes asked for while the window is being built.
    then: AtomicU8,
    frame: Mutex<Option<Frame>>,
    /// What the released page was showing, until the next page asks for it.
    view: Mutex<Option<Value>>,
    missed: Mutex<Missed>,
}

fn release_after(configured: Option<&str>) -> Duration {
    configured
        .and_then(|value| value.trim().parse::<u64>().ok())
        .filter(|secs| *secs > 0)
        .map(Duration::from_secs)
        .unwrap_or(RELEASE_AFTER)
}

impl MainWindow {
    pub fn new(app: &AppHandle) -> Self {
        Self {
            app: app.clone(),
            release_after: release_after(std::env::var(RELEASE_AFTER_ENV).ok().as_deref()),
            gate: Mutex::new(()),
            epoch: AtomicU64::new(0),
            released: AtomicBool::new(false),
            building: AtomicBool::new(false),
            then: AtomicU8::new(Then::StayHidden as u8),
            frame: Mutex::new(None),
            view: Mutex::new(None),
            // A window built at startup hears everything, as it always has.
            missed: Mutex::new(Missed {
                listening: true,
                ..Default::default()
            }),
        }
    }

    fn page_gone(&self) {
        if let Ok(mut missed) = self.missed.lock() {
            missed.listening = false;
        }
    }

    fn window(&self) -> Option<WebviewWindow> {
        self.app.get_webview_window(MAIN_WINDOW)
    }

    fn remember_frame(&self) {
        let Some(window) = self.window() else { return };
        let (Ok(position), Ok(size)) = (window.outer_position(), window.inner_size()) else {
            return;
        };
        // A window that is minimized or not on screen reports nothing useful on some desktops.
        if size.width == 0 || size.height == 0 || window.is_minimized().unwrap_or(false) {
            return;
        }
        let frame = Frame {
            position,
            size,
            scale: window.scale_factor().unwrap_or(1.0),
            maximized: window.is_maximized().unwrap_or(false),
        };
        if let Ok(mut saved) = self.frame.lock() {
            *saved = Some(frame);
        }
    }

    fn has_compose_window(&self) -> bool {
        self.app
            .webview_windows()
            .keys()
            .any(|label| label.starts_with(crate::compose_window::LABEL_PREFIX))
    }

    /// The window was just hidden: from now on, ask its page every so often whether it can go.
    fn hidden(&self) {
        let epoch = self.epoch.fetch_add(1, Ordering::SeqCst) + 1;
        let app = self.app.clone();
        let wait = self.release_after;
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(wait).await;
                let Some(state) = app.try_state::<MainWindow>() else { return };
                if state.epoch.load(Ordering::SeqCst) != epoch
                    || state.released.load(Ordering::SeqCst)
                {
                    return;
                }
                let Some(window) = state.window() else { return };
                if window.is_visible().unwrap_or(true) {
                    tracing::debug!("the main window is on screen again and keeps its page");
                    return;
                }
                // A message being written reports back to this page when it is sent or saved.
                if state.has_compose_window() {
                    tracing::debug!("a message is being written; the hidden page stays for now");
                    continue;
                }
                tracing::debug!(turn = epoch, "asking the hidden page whether it can be released");
                let _ = window.emit_to(MAIN_WINDOW, RELEASE_REQUEST, epoch);
            }
        });
    }

    /// Lets the hidden window go. Runs on the main thread, where windows are shown and
    /// destroyed, and does nothing if anyone has asked for the window since `epoch`.
    fn release(&self, epoch: u64, view: Value) {
        let Ok(_gate) = self.gate.lock() else { return };
        if self.epoch.load(Ordering::SeqCst) != epoch || self.released.load(Ordering::SeqCst) {
            return;
        }
        let Some(window) = self.window() else { return };
        if window.is_visible().unwrap_or(true) || self.has_compose_window() {
            return;
        }
        if self.frame.lock().is_ok_and(|frame| frame.is_none()) {
            self.remember_frame();
        }
        if let Ok(mut held) = self.view.lock() {
            *held = Some(view);
        }
        self.released.store(true, Ordering::SeqCst);
        if let Err(error) = window.destroy() {
            tracing::warn!(%error, "无法在后台释放主窗口");
            self.released.store(false, Ordering::SeqCst);
            if let Ok(mut held) = self.view.lock() {
                held.take();
            }
            return;
        }
        self.page_gone();
        tracing::info!("main window released in the background");
    }

    /// Takes over a request for the window when its page was released: builds the window,
    /// then does `then` with it. Returns false when the window was never released, leaving
    /// it to the caller.
    fn open(&self, then: Then) -> bool {
        {
            let Ok(_gate) = self.gate.lock() else { return false };
            self.epoch.fetch_add(1, Ordering::SeqCst);
            if self.released.load(Ordering::SeqCst) {
                self.then.fetch_max(then as u8, Ordering::SeqCst);
                if !self.building.swap(true, Ordering::SeqCst) {
                    self.rebuild();
                }
                return true;
            }
        }
        // The page was there all along. Asked for without being shown, a hidden window
        // starts its wait over (the request just ended the one that was running).
        if then == Then::StayHidden {
            self.hidden();
        }
        false
    }

    fn rebuild(&self) {
        let app = self.app.clone();
        // Not built here: creating a window inside an event handler deadlocks on Windows.
        tauri::async_runtime::spawn(async move {
            // The window just released keeps its name until it has finished closing.
            for _ in 0..60 {
                if app.get_webview_window(MAIN_WINDOW).is_none() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            let built = build(&app);
            let Some(state) = app.try_state::<MainWindow>() else { return };
            let window = match built {
                Ok(window) => window,
                Err(error) => {
                    tracing::error!(%error, "无法重新打开主窗口");
                    state.then.store(Then::StayHidden as u8, Ordering::SeqCst);
                    state.building.store(false, Ordering::SeqCst);
                    return;
                }
            };
            tracing::info!("main window rebuilt");
            let then = {
                let _gate = state.gate.lock();
                state.released.store(false, Ordering::SeqCst);
                state.building.store(false, Ordering::SeqCst);
                Then::from_u8(state.then.swap(Then::StayHidden as u8, Ordering::SeqCst))
            };
            match then {
                Then::Show => {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
                Then::Minimize => {
                    let _ = window.show();
                    let _ = window.minimize();
                }
                Then::StayHidden => state.hidden(),
            }
        });
    }
}

fn build(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == MAIN_WINDOW)
        .cloned()
        .ok_or(tauri::Error::WindowNotFound)?;
    // Shown by the caller once it is back in its place, so it never jumps across the screen.
    config.visible = false;
    let window = WebviewWindowBuilder::from_config(app, &config)?.build()?;
    let frame = app
        .try_state::<MainWindow>()
        .and_then(|state| state.frame.lock().ok().and_then(|frame| *frame));
    if let Some(frame) = frame {
        // macOS places windows in points, and the new window may have been built on a
        // display with another scale than the one the frame was measured on.
        #[cfg(target_os = "macos")]
        {
            let _ = window.set_size(frame.size.to_logical::<f64>(frame.scale));
            let _ = window.set_position(frame.position.to_logical::<f64>(frame.scale));
        }
        // Elsewhere the desktop is laid out in pixels. Moved first: arriving on a display
        // with another scale resizes the window, and the size set afterwards stands.
        #[cfg(not(target_os = "macos"))]
        {
            let _ = window.set_position(frame.position);
            let _ = window.set_size(frame.size);
        }
        if frame.maximized {
            let _ = window.maximize();
        }
    }
    prepare(&window);
    if let Some(state) = app.try_state::<crate::commands::AppState>() {
        if let Ok(settings) = state.db.get_settings() {
            crate::apply_window_theme(app, &settings.theme);
        }
    }
    Ok(window)
}

/// What every main window needs beyond its configuration, at launch and when it is rebuilt.
pub fn prepare(window: &WebviewWindow) {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    crate::context_menu::install(window);
    #[cfg(target_os = "macos")]
    {
        let target = window.clone();
        let _ = window.run_on_main_thread(move || {
            use window_vibrancy::{apply_vibrancy, NSVisualEffectMaterial};
            let _ = apply_vibrancy(&target, NSVisualEffectMaterial::Sidebar, None, None);
        });
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let _ = window;
}

/// Remembers where the window is. Call before hiding it.
pub fn remember_frame<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<MainWindow>() {
        state.remember_frame();
    }
}

/// Call after the window has been hidden.
pub fn hidden<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<MainWindow>() {
        state.hidden();
    }
}

/// Someone needs the main window. If its page was released, the window is built and `then`
/// is done with it; the result is true. Otherwise the window (if any) is untouched and the
/// result is false, so the caller carries on as it always has.
pub fn open<R: Runtime>(app: &AppHandle<R>, then: Then) -> bool {
    app.try_state::<MainWindow>()
        .is_some_and(|state| state.open(then))
}

/// Whether Waft is running without a main window on purpose. The window going away then
/// is not a reason to quit.
pub fn is_released<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<MainWindow>()
        .is_some_and(|state| state.released.load(Ordering::SeqCst))
}

/// Waft was started in the background and no window was built: one is built when asked for.
pub fn start_released<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<MainWindow>() {
        state.released.store(true, Ordering::SeqCst);
        state.page_gone();
    }
}

/// Asks the main page to start a new message in a compose window, building the page first
/// if it was released. A page that is not listening yet finds the request when it asks what
/// it missed.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn request_compose<R: Runtime>(app: &AppHandle<R>) {
    let Some(state) = app.try_state::<MainWindow>() else { return };
    let listening = state.missed.lock().map(|mut missed| missed.hears_compose());
    let _ = open(app, Then::StayHidden);
    if listening.unwrap_or(false) {
        let _ = app.emit_to(MAIN_WINDOW, COMPOSE_REQUEST, ());
    }
}

#[cfg(windows)]
pub(crate) fn open_notification(app: &AppHandle, target: Option<NotificationTarget>) {
    // Showing the window first cancels a pending release, or starts rebuilding the page.
    crate::tray::show_main(app);
    let Some(target) = target else { return };
    let state = app.state::<MainWindow>();
    let listening = state.missed.lock().is_ok_and(|mut missed| missed.hears_notification(&target));
    if listening && app.emit_to(MAIN_WINDOW, "waftmail://open-notification", target).is_err() {
        tracing::warn!("could not open the selected mail notification");
    }
}

/// Tells the main page how a send ended. With no page there, the result waits for the
/// next one, which shows it as the hidden page would have on coming back.
pub fn announce_delivery<R: Runtime>(app: &AppHandle<R>, result: &crate::models::SendResponse) {
    if let Some(state) = app.try_state::<MainWindow>() {
        if let Ok(mut missed) = state.missed.lock() {
            if !missed.hears(|| serde_json::to_value(result).ok()) {
                return;
            }
        }
    }
    let _ = app.emit(DELIVERY, result);
}

/// The hidden page agrees to go and hands over what it was showing, answering the request
/// of `turn`. Nothing happens if the window has been asked for or hidden anew since that
/// request, or a message is being written.
#[tauri::command]
pub async fn release_main_window(
    app: AppHandle,
    window: WebviewWindow,
    view: Value,
    turn: u64,
) -> Result<(), String> {
    if window.label() != MAIN_WINDOW {
        return Err("只有主窗口可以在后台释放".into());
    }
    let epoch = turn;
    // On the main thread, and not from inside the page's own call: the page is about to go.
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if let Some(state) = handle.try_state::<MainWindow>() {
            state.release(epoch, view);
        }
    })
    .map_err(|error| error.to_string())
}

/// The hidden page stays, and says what holds it (names only, for the log).
#[tauri::command]
pub fn keep_main_window(window: WebviewWindow, turn: u64, reasons: Vec<String>) {
    if window.label() != MAIN_WINDOW {
        return;
    }
    let reasons: Vec<&str> = reasons
        .iter()
        .take(8)
        .map(|reason| reason.as_str())
        .filter(|reason| reason.len() <= 32 && reason.chars().all(|c| c.is_ascii_alphanumeric()))
        .collect();
    tracing::debug!(turn, held_by = %reasons.join(","), "the hidden page stays");
}

/// The view handed over by the page that was released, once.
#[tauri::command]
pub fn take_released_view(window: WebviewWindow, state: State<'_, MainWindow>) -> Option<Value> {
    if window.label() != MAIN_WINDOW {
        return None;
    }
    state.view.lock().ok()?.take()
}

/// Keeps the latest sync status of an account for a page that is built later. The page
/// that is there hears it through the event, as always.
pub fn remember_sync_status<R: Runtime>(app: &AppHandle<R>, account_id: &str, status: &impl Serialize) {
    let Some(state) = app.try_state::<MainWindow>() else { return };
    let Ok(status) = serde_json::to_value(status) else { return };
    if let Ok(mut missed) = state.missed.lock() {
        missed.statuses.insert(account_id.to_string(), status);
    };
}

/// What the main page was not there to hear, once: how sends ended, and for a page built
/// late where each account's sync stands. From here on the page hears these as they come,
/// so it must already be listening when it asks.
#[tauri::command]
pub fn take_missed_events(window: WebviewWindow, state: State<'_, MainWindow>) -> MissedEvents {
    if window.label() != MAIN_WINDOW {
        return MissedEvents::default();
    }
    state.missed.lock().map(|mut missed| missed.take()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notification_click_waits_for_the_rebuilt_window_and_is_consumed_once() {
        let mut missed = Missed::default();
        let target = NotificationTarget {
            account_id: "work".into(), thread_id: "meeting".into(), message_id: "latest".into(),
        };
        assert!(!missed.hears_notification(&target));
        assert_eq!(missed.take().notification_target.as_ref(), Some(&target));
        assert!(missed.hears_notification(&target));
        assert!(missed.take().notification_target.is_none());
    }

    #[test]
    fn send_results_wait_for_a_page_that_is_listening() {
        let mut missed = Missed { listening: true, ..Default::default() };
        assert!(missed.hears(|| unreachable!("a listening page is told directly")));
        missed.statuses.insert("a".into(), Value::from("error"));
        // The page that was there from the start heard the status itself.
        let heard = missed.take();
        assert!(heard.deliveries.is_empty() && heard.sync_statuses.is_empty());

        missed.listening = false;
        for number in 0..MISSED_LIMIT + 2 {
            assert!(!missed.hears(|| Some(Value::from(number))));
        }
        let waiting = missed.take();
        assert_eq!(waiting.deliveries.len(), MISSED_LIMIT);
        assert_eq!(waiting.deliveries.first(), Some(&Value::from(2)));
        assert_eq!(waiting.deliveries.last(), Some(&Value::from(MISSED_LIMIT + 1)));
        assert_eq!(waiting.sync_statuses, vec![Value::from("error")]);

        assert!(missed.hears(|| unreachable!("the page that asked is listening")));
        let again = missed.take();
        assert!(again.deliveries.is_empty() && again.sync_statuses.is_empty());
    }

    #[test]
    fn a_new_message_asked_for_with_no_page_waits_for_the_next_one_and_is_started_once() {
        let mut missed = Missed { listening: true, ..Default::default() };
        assert!(missed.hears_compose(), "a listening page is asked directly");
        assert!(!missed.take().compose_requested);

        missed.listening = false;
        assert!(!missed.hears_compose());
        assert!(!missed.hears_compose(), "asked twice, it is still one new message");
        assert!(missed.take().compose_requested);
        assert!(!missed.take().compose_requested, "the page that took it is the one to start it");
        assert!(missed.hears_compose());
    }

    #[test]
    fn a_window_being_built_ends_up_as_visible_as_anyone_asked() {
        for then in [Then::StayHidden, Then::Minimize, Then::Show] {
            assert_eq!(Then::from_u8(then as u8), then);
        }
        assert!(Then::Show > Then::Minimize && Then::Minimize > Then::StayHidden);
    }

    #[test]
    fn the_wait_before_release_can_only_be_set_to_whole_positive_seconds() {
        assert_eq!(release_after(None), RELEASE_AFTER);
        assert_eq!(release_after(Some("5")), Duration::from_secs(5));
        assert_eq!(release_after(Some(" 30 ")), Duration::from_secs(30));
        for invalid in ["", "0", "-3", "1.5", "soon"] {
            assert_eq!(release_after(Some(invalid)), RELEASE_AFTER, "{invalid:?}");
        }
    }
}
