fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let bridge = "src/mail_notifications/permission.m";
        println!("cargo:rerun-if-changed={bridge}");
        let mut build = cc::Build::new();
        build
            .file(bridge)
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("waft_notification_permission");
        let notch = "src/sign_in_notch/notch.m";
        println!("cargo:rerun-if-changed={notch}");
        cc::Build::new()
            .file(notch)
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("waft_sign_in_notch");
        let menu_bar = "src/menu_bar/item.m";
        println!("cargo:rerun-if-changed={menu_bar}");
        cc::Build::new()
            .file(menu_bar)
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("waft_menu_bar");
        let local_network = "src/local_network/probe.m";
        println!("cargo:rerun-if-changed={local_network}");
        cc::Build::new()
            .file(local_network)
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("waft_local_network");
        println!("cargo:rustc-link-lib=framework=QuartzCore");
        // The Network framework arrived in 10.14; the probe only runs from macOS 15.
        println!("cargo:rustc-link-arg=-Wl,-weak_framework,Network");
        // Rust links without Clang's default runtime. @available uses its macOS version check.
        let runtime = build
            .get_compiler()
            .to_command()
            .arg("-print-file-name=libclang_rt.osx.a")
            .output()
            .expect("locate the macOS Clang runtime");
        let runtime_path = std::str::from_utf8(&runtime.stdout).unwrap().trim();
        assert!(
            runtime.status.success() && std::path::Path::new(runtime_path).is_file(),
            "Clang could not locate libclang_rt.osx.a"
        );
        println!("cargo:rustc-link-arg={runtime_path}");
        // UserNotifications is available from 10.14. Older installations still use AppKit.
        println!("cargo:rustc-link-arg=-Wl,-weak_framework,UserNotifications");
    }
    tauri_build::build()
}
