use std::sync::Mutex;

static UPDATE_GATE: UpdateGate = UpdateGate(Mutex::new(UpdateState {
    active: 0,
    reserved: false,
}));

#[derive(Default)]
struct UpdateState {
    active: usize,
    reserved: bool,
}

struct UpdateGate(Mutex<UpdateState>);

pub(crate) struct UpdateActivity<'a> {
    gate: &'a UpdateGate,
}

impl Drop for UpdateActivity<'_> {
    fn drop(&mut self) {
        self.gate.0.lock().expect("update gate poisoned").active -= 1;
    }
}

impl UpdateGate {
    fn begin(&self) -> Option<UpdateActivity<'_>> {
        let mut state = self.0.lock().expect("update gate poisoned");
        if state.reserved {
            return None;
        }
        state.active += 1;
        Some(UpdateActivity { gate: self })
    }

    fn reserve(&self) -> bool {
        let mut state = self.0.lock().expect("update gate poisoned");
        if state.active != 0 || state.reserved {
            return false;
        }
        state.reserved = true;
        true
    }

    fn release(&self) {
        self.0.lock().expect("update gate poisoned").reserved = false;
    }
}

pub(crate) fn begin_activity() -> Result<UpdateActivity<'static>, String> {
    UPDATE_GATE
        .begin()
        .ok_or_else(|| "Waft 正在安装更新。".into())
}

#[tauri::command]
pub(crate) fn desktop_update_target(app: tauri::AppHandle) -> Option<&'static str> {
    let target = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => "darwin-aarch64",
        ("macos", "x86_64") => "darwin-x86_64",
        ("windows", "x86_64") => "windows-x86_64",
        _ => return None,
    };

    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|config| config.get("pubkey"))
        .and_then(serde_json::Value::as_str)
        .filter(|key| !key.trim().is_empty())
        .map(|_| target)
}

#[tauri::command]
pub(crate) fn reserve_desktop_update(app: tauri::AppHandle) -> Result<bool, String> {
    if desktop_update_target(app).is_none() {
        return Err("当前安装包未配置应用内更新。".into());
    }
    Ok(UPDATE_GATE.reserve())
}

#[tauri::command]
pub(crate) fn release_desktop_update() {
    UPDATE_GATE.release();
    crate::DELIVERY_CHANGED.notify_one();
}

/// The `.app` an executable runs from (`…/Waft.app/Contents/MacOS/Waft` → `…/Waft.app`).
fn app_bundle(executable: &std::path::Path) -> Option<&std::path::Path> {
    let macos = executable.parent()?;
    let contents = macos.parent()?;
    let named = |dir: &std::path::Path, name: &str| dir.file_name().is_some_and(|n| n == name);
    if !named(macos, "MacOS") || !named(contents, "Contents") {
        return None;
    }
    contents
        .parent()
        .filter(|bundle| bundle.extension().is_some_and(|ext| ext == "app"))
}

/// Waits for the process `$1` to end, then opens the app `$2` with the program `$3`.
///
/// The Dock ties its pinned tile to the running copy. A second copy started while the first
/// is still alive gets a tile of its own, which stays after the first has quit: the Dock
/// then shows Waft twice. So the installed app is opened only once this copy has gone. If
/// it has not gone after `$4` tenths of a second, the app is started as a new copy, which
/// is the only way to bring the installed version up next to a copy that will not quit.
#[cfg(any(target_os = "macos", all(unix, test)))]
const REOPEN_WHEN_GONE: &str = r#"n=0
while kill -0 "$1" 2>/dev/null; do
  if [ "$n" -ge "$4" ]; then exec "$3" -n "$2"; fi
  sleep 0.1
  n=$((n + 1))
done
exec "$3" "$2""#;

/// How long the helper waits for this copy to quit, in tenths of a second.
#[cfg(target_os = "macos")]
const REOPEN_PATIENCE: u32 = 100;

/// The helper that reopens `bundle` after the process `pid` has ended. It runs in a process
/// group of its own, so it outlives the app that starts it.
#[cfg(any(target_os = "macos", all(unix, test)))]
fn reopen_when_gone(pid: u32, bundle: &std::path::Path, opener: &str, patience: u32) -> std::process::Command {
    use std::os::unix::process::CommandExt;
    let mut helper = std::process::Command::new("/bin/sh");
    helper
        .arg("-c")
        .arg(REOPEN_WHEN_GONE)
        .arg("waft-reopen")
        .arg(pid.to_string())
        .arg(bundle)
        .arg(opener)
        .arg(patience.to_string())
        .process_group(0)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    helper
}

/// Starts the version that was just installed and ends this one.
///
/// Tauri's restart reopens a macOS app with `open -g`, which keeps it in the background:
/// after "Restart to update" the new version was running, but behind whatever else was on
/// screen, and looked as if it had not reopened. Here a helper opens the installed app the
/// ordinary way, in front, as soon as this instance has quit. If the helper cannot be
/// started, Tauri's restart still brings the app back.
#[tauri::command]
pub(crate) fn restart_after_update(app: tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    {
        use tauri::Manager;
        let waiting = tauri::process::current_binary(&app.env())
            .ok()
            .and_then(|executable| app_bundle(&executable).map(std::path::Path::to_path_buf))
            .is_some_and(|bundle| {
                reopen_when_gone(std::process::id(), &bundle, "/usr/bin/open", REOPEN_PATIENCE)
                    .spawn()
                    .is_ok()
            });
        if waiting {
            app.exit(0);
            return;
        }
    }
    app.request_restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_installed_app_is_found_from_the_running_executable() {
        use std::path::Path;
        let bundle = |path: &str| app_bundle(Path::new(path)).map(|p| p.to_string_lossy().into_owned());
        assert_eq!(
            bundle("/Applications/Waft.app/Contents/MacOS/Waft").as_deref(),
            Some("/Applications/Waft.app")
        );
        assert_eq!(
            bundle("/Users/someone/Applications/My Apps/Waft.app/Contents/MacOS/Waft").as_deref(),
            Some("/Users/someone/Applications/My Apps/Waft.app")
        );
        // A development build, or anything else that is not inside an app bundle, is left to
        // Tauri's own restart.
        for path in [
            "/work/target/debug/waftmail",
            "/Applications/Waft.app/Contents/Resources/Waft",
            "/Applications/Waft.app/Other/MacOS/Waft",
            "/Applications/Waft/Contents/MacOS/Waft",
            "/Contents/MacOS/Waft",
            "Waft",
        ] {
            assert_eq!(bundle(path), None, "{path}");
        }
    }

    /// Starts the helper for a stand-in of the running app, with `echo` in place of `open`
    /// so that what it would open is read from its output.
    #[cfg(unix)]
    fn reopening(patience: u32) -> (std::process::Child, std::process::Child) {
        let old = std::process::Command::new("sleep").arg("30").spawn().unwrap();
        let bundle = std::path::Path::new("/Applications/My Apps/Waft.app");
        let helper = reopen_when_gone(old.id(), bundle, "/bin/echo", patience)
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        (old, helper)
    }

    #[cfg(unix)]
    #[test]
    fn the_installed_app_is_opened_only_after_the_running_copy_has_quit() {
        let (mut old, mut helper) = reopening(600);
        std::thread::sleep(std::time::Duration::from_millis(600));
        assert!(helper.try_wait().unwrap().is_none(), "the app was opened next to the running copy");
        old.kill().unwrap();
        old.wait().unwrap();
        let opened = helper.wait_with_output().unwrap();
        assert!(opened.status.success());
        // Opened the ordinary way: the bundle alone, with its spaces intact, and no `-n`.
        assert_eq!(String::from_utf8(opened.stdout).unwrap(), "/Applications/My Apps/Waft.app\n");
    }

    #[cfg(unix)]
    #[test]
    fn a_copy_that_will_not_quit_still_gets_the_installed_app_started() {
        let (mut old, helper) = reopening(3);
        let opened = helper.wait_with_output().unwrap();
        assert!(old.try_wait().unwrap().is_none());
        old.kill().unwrap();
        old.wait().unwrap();
        assert!(opened.status.success());
        // `echo` takes the `-n` as its own option and leaves out the line end, where the
        // ordinary way of opening above keeps it.
        assert_eq!(String::from_utf8(opened.stdout).unwrap(), "/Applications/My Apps/Waft.app");
    }

    #[test]
    fn restart_waits_for_mail_and_account_activity_and_allows_retry() {
        let gate = UpdateGate(Mutex::new(UpdateState::default()));
        let send = gate.begin().unwrap();
        let account_change = gate.begin().unwrap();
        assert!(!gate.reserve());
        drop(send);
        assert!(!gate.reserve());
        drop(account_change);
        assert!(gate.reserve());
        assert!(gate.begin().is_none());
        assert!(!gate.reserve());
        gate.release();
        assert!(gate.begin().is_some());
    }
}
