//! Starting Waft minimized and registering it to launch at OS login (issue #70).

use std::ffi::OsStr;
use std::path::Path;

#[cfg(not(target_os = "windows"))]
use std::io::ErrorKind;

#[cfg(target_os = "windows")]
const WINDOWS_RUN_KEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
#[cfg(target_os = "windows")]
const WINDOWS_RUN_VALUE: &str = "Waft";

/// Returns `true` when launch arguments ask Waft to start hidden in the tray / background.
pub fn args_request_minimized<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    args.into_iter().skip(1).any(|arg| {
        let s = arg.as_ref();
        s == "--minimized" || s == "--hidden"
    })
}

/// Checks the current process command-line arguments for `--minimized` / `--hidden`.
pub fn launched_minimized_from_args() -> bool {
    args_request_minimized(std::env::args_os())
}

#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
pub(crate) fn windows_run_command(exe: &Path, start_minimized: bool) -> String {
    let exe_str = exe.to_string_lossy();
    if start_minimized {
        format!("\"{exe_str}\" --minimized")
    } else {
        format!("\"{exe_str}\"")
    }
}

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
fn escape_xml(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
pub(crate) fn macos_launch_agent_plist(
    identifier: &str,
    exe: &Path,
    start_minimized: bool,
) -> String {
    let label = escape_xml(identifier);
    let exe_escaped = escape_xml(&exe.to_string_lossy());
    let minimized_arg = if start_minimized {
        "\n        <string>--minimized</string>"
    } else {
        ""
    };
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>{label}</string>
    <key>ProgramArguments</key>
    <array>
        <string>{exe_escaped}</string>{minimized_arg}
    </array>
    <key>RunAtLoad</key>
    <true/>
</dict>
</plist>
"#
    )
}

#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
fn escape_desktop_exec(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let mut escaped = String::with_capacity(raw.len() + 2);
    escaped.push('"');
    for ch in raw.chars() {
        if matches!(ch, '"' | '`' | '$' | '\\') {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    escaped.push('"');
    escaped
}

#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
pub(crate) fn linux_desktop_entry(exe: &Path, start_minimized: bool) -> String {
    let mut exec = escape_desktop_exec(exe);
    if start_minimized {
        exec.push_str(" --minimized");
    }
    format!(
        "[Desktop Entry]\nType=Application\nVersion=1.0\nName=Waft\nComment=Calm, privacy-first desktop email client\nExec={exec}\nTerminal=false\nX-GNOME-Autostart-enabled=true\n"
    )
}

#[cfg(target_os = "windows")]
pub fn apply<R: tauri::Runtime>(
    _app: &tauri::AppHandle<R>,
    enabled: bool,
    start_minimized: bool,
) -> Result<(), String> {
    if enabled {
        let exe = std::env::current_exe().map_err(|e| format!("无法获取程序路径: {e}"))?;
        let command = windows_run_command(&exe, start_minimized);
        let key = windows_registry::CURRENT_USER
            .create(WINDOWS_RUN_KEY)
            .map_err(|e| format!("无法打开开机自启注册表项: {e}"))?;
        key.set_string(WINDOWS_RUN_VALUE, command)
            .map_err(|e| format!("无法写入开机自启设置: {e}"))
    } else {
        if let Ok(key) = windows_registry::CURRENT_USER
            .options()
            .read()
            .write()
            .open(WINDOWS_RUN_KEY)
        {
            if let Err(err) = key.remove_value(WINDOWS_RUN_VALUE) {
                if key.get_string(WINDOWS_RUN_VALUE).is_ok() {
                    return Err(format!("无法取消开机自启设置: {err}"));
                }
            }
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
fn write_or_remove_file(path: &Path, enabled: bool, content: impl FnOnce() -> String) -> Result<(), String> {
    if enabled {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("无法创建自启配置目录: {e}"))?;
        }
        std::fs::write(path, content()).map_err(|e| format!("无法写入自启配置文件: {e}"))
    } else {
        match std::fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("无法移除自启配置文件: {e}")),
        }
    }
}

#[cfg(target_os = "macos")]
pub fn apply<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    enabled: bool,
    start_minimized: bool,
) -> Result<(), String> {
    use tauri::Manager;

    let identifier = &app.config().identifier;
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    let plist_path = home
        .join("Library")
        .join("LaunchAgents")
        .join(format!("{identifier}.plist"));
    let exe = std::env::current_exe().map_err(|e| format!("无法获取程序路径: {e}"))?;
    write_or_remove_file(&plist_path, enabled, || {
        macos_launch_agent_plist(identifier, &exe, start_minimized)
    })
}

#[cfg(target_os = "linux")]
fn write_or_remove_file(path: &Path, enabled: bool, content: impl FnOnce() -> String) -> Result<(), String> {
    if enabled {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("无法创建自启配置目录: {e}"))?;
        }
        std::fs::write(path, content()).map_err(|e| format!("无法写入自启配置文件: {e}"))
    } else {
        match std::fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("无法移除自启配置文件: {e}")),
        }
    }
}

#[cfg(target_os = "linux")]
pub fn apply<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    enabled: bool,
    start_minimized: bool,
) -> Result<(), String> {
    use tauri::Manager;

    let identifier = &app.config().identifier;
    let config_dir = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|v| !v.is_empty())
        .map(std::path::PathBuf::from)
        .or_else(|| app.path().home_dir().ok().map(|h| h.join(".config")))
        .ok_or_else(|| "无法定位用户配置目录".to_string())?;
    let desktop_path = config_dir
        .join("autostart")
        .join(format!("{identifier}.desktop"));
    let exe = std::env::current_exe().map_err(|e| format!("无法获取程序路径: {e}"))?;
    write_or_remove_file(&desktop_path, enabled, || {
        linux_desktop_entry(&exe, start_minimized)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cli_flag_detection_ignores_argv0_and_recognizes_minimized_flags() {
        assert!(!args_request_minimized(["--minimized"]));
        assert!(args_request_minimized(["waft", "--minimized"]));
        assert!(args_request_minimized(["waft", "--other", "--hidden"]));
        assert!(!args_request_minimized(["waft", "--open"]));
    }

    #[test]
    fn platform_autostart_formatters_quote_paths_and_include_minimized_flag() {
        assert_eq!(
            windows_run_command(Path::new(r"C:\Program Files\Waft\Waft.exe"), false),
            "\"C:\\Program Files\\Waft\\Waft.exe\""
        );
        assert_eq!(
            windows_run_command(Path::new(r"C:\Program Files\Waft\Waft.exe"), true),
            "\"C:\\Program Files\\Waft\\Waft.exe\" --minimized"
        );

        let plist = macos_launch_agent_plist(
            "app.waftmail.desktop",
            Path::new("/Applications/Waft & Co.app/Contents/MacOS/Waft"),
            true,
        );
        assert!(plist.contains("<string>app.waftmail.desktop</string>"));
        assert!(plist.contains("<string>/Applications/Waft &amp; Co.app/Contents/MacOS/Waft</string>"));
        assert!(plist.contains("<string>--minimized</string>"));
        assert!(plist.contains("<true/>"));

        let desktop = linux_desktop_entry(Path::new("/opt/Waft Mail/bin$1/waft"), true);
        assert!(desktop.contains("Exec=\"/opt/Waft Mail/bin\\$1/waft\" --minimized"));
        assert!(desktop.contains("X-GNOME-Autostart-enabled=true"));
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn file_writer_creates_and_cleans_up_autostart_entries() {
        let dir = std::env::temp_dir().join(format!("waftmail-autostart-{}", uuid::Uuid::new_v4()));
        let target = dir.join("nested").join("app.waftmail.desktop.plist");

        write_or_remove_file(&target, true, || {
            macos_launch_agent_plist("app.waftmail.desktop", Path::new("/tmp/waft"), true)
        })
        .unwrap();
        assert!(target.exists());
        assert!(std::fs::read_to_string(&target).unwrap().contains("--minimized"));

        write_or_remove_file(&target, false, String::new).unwrap();
        assert!(!target.exists());
        // Removing an already missing entry is a no-op.
        write_or_remove_file(&target, false, String::new).unwrap();

        let _ = std::fs::remove_dir_all(&dir);
    }
}
