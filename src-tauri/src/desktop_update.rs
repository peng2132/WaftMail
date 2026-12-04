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

/// Starts the version that was just installed and ends this one.
///
/// Tauri's restart reopens a macOS app with `open -g`, which keeps it in the background:
/// after "Restart to update" the new version was running, but behind whatever else was on
/// screen, and looked as if it had not reopened. Here the installed app is opened the
/// ordinary way, in front, and this instance then quits. If that cannot be done, Tauri's
/// restart still brings the app back.
#[tauri::command]
pub(crate) fn restart_after_update(app: tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    {
        use tauri::Manager;
        let opened = tauri::process::current_binary(&app.env())
            .ok()
            .and_then(|executable| app_bundle(&executable).map(std::path::Path::to_path_buf))
            .is_some_and(|bundle| {
                std::process::Command::new("/usr/bin/open")
                    .arg("-n")
                    .arg(bundle)
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .status()
                    .is_ok_and(|status| status.success())
            });
        if opened {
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
