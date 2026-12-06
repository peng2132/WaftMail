fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let bridge = "src/mail_notifications/permission.m";
        println!("cargo:rerun-if-changed={bridge}");
        cc::Build::new().file(bridge).flag("-fobjc-arc").flag("-fblocks").compile("waft_notification_permission");
        // UserNotifications is available from 10.14. Older installations still use AppKit.
        println!("cargo:rustc-link-arg=-Wl,-weak_framework,UserNotifications");
    }
    tauri_build::build()
}
