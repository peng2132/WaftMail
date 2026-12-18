// Disposable runner only. Watch the released 0.4.8 window and, when it offers the public
// update on its own, press its own "Restart to update" buttons. Nothing else is pressed.
// Usage: swift post_release_mac.swift <pid> <positive|negative> <expected version>
import AppKit
import ApplicationServices

setvbuf(stdout, nil, _IOLBF, 0)

func stop(_ code: String) -> Never {
    print("proof post_release=" + code)
    exit(1)
}

let args = CommandLine.arguments
guard ProcessInfo.processInfo.environment["RUNNER_ENVIRONMENT"] == "github-hosted",
      args.count == 4, let pid = Int32(args[1]),
      let app = NSRunningApplication(processIdentifier: pid),
      app.bundleIdentifier == "app.waftmail.desktop",
      ["positive", "negative"].contains(args[2]) else { stop("guest") }
let positive = args[2] == "positive"
let expected = args[3]
guard AXIsProcessTrusted() else { stop("no_accessibility") }
let root = AXUIElementCreateApplication(pid)
_ = AXUIElementSetMessagingTimeout(root, 2)
_ = AXUIElementSetAttributeValue(root, "AXManualAccessibility" as CFString, kCFBooleanTrue)

func attribute(_ el: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, key as CFString, &value) == .success else { return nil }
    return value
}
func children(_ el: AXUIElement) -> [AXUIElement] { attribute(el, "AXChildren") as? [AXUIElement] ?? [] }
func text(_ el: AXUIElement, _ key: String) -> String { attribute(el, key) as? String ?? "" }
func squeeze(_ s: String) -> String { s.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ") }

/// Every button and text in the app's windows, with the names a person would read.
func scan() -> (buttons: [(AXUIElement, [String])], texts: [String]) {
    var buttons: [(AXUIElement, [String])] = []
    var texts: [String] = []
    var stack = (attribute(root, "AXWindows") as? [AXUIElement] ?? []).reversed().map { $0 }
    var seen = 0
    while let node = stack.popLast() {
        seen += 1
        if seen > 8192 { break }
        let role = text(node, "AXRole")
        if role == "AXButton" {
            var names = ["AXTitle", "AXDescription", "AXHelp"].map { squeeze(text(node, $0)) }
            var level = children(node)
            for _ in 0..<4 {
                var sub: [AXUIElement] = []
                for child in level.prefix(24) {
                    if text(child, "AXRole") == "AXStaticText" { names.append(squeeze(text(child, "AXValue"))) }
                    else { sub += children(child) }
                }
                level = sub
            }
            let joined = squeeze(names.filter { !$0.isEmpty }.joined(separator: " "))
            buttons.append((node, names.filter { !$0.isEmpty } + [joined]))
        } else if role == "AXStaticText" {
            texts.append(squeeze(text(node, "AXValue")))
        }
        stack += children(node).reversed()
    }
    return (buttons, texts)
}

func enabled(_ el: AXUIElement) -> Bool { attribute(el, "AXEnabled") as? Bool ?? false }
func position(_ el: AXUIElement) -> CGPoint? {
    guard let value = attribute(el, "AXPosition"), CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    var point = CGPoint.zero
    return AXValueGetValue(value as! AXValue, .cgPoint, &point) ? point : nil
}
func press(_ el: AXUIElement, _ code: String) {
    guard AXUIElementPerformAction(el, kAXPressAction as CFString) == .success else { stop("press_" + code) }
}

// 0.4.8's own strings (src/i18n/messages), in the languages a runner can start in.
let restart = ["Restart to update", "重启更新", "重新啟動以更新", "再起動して更新",
               "Reiniciar para actualizar", "Redémarrer et mettre à jour"]
let offered = ["Waft \(expected) is available", "发现新版 Waft \(expected)", "發現新版 Waft \(expected)"]
let downloading = ["Downloading update…", "正在下载更新…", "正在下載更新…"]
let failed = ["The download or verification failed. You can try again.", "下载或验证失败，可以重新下载",
              "下載或驗證失敗，可以重新下載", "Try download again", "重新下载", "重新下載"]

_ = app.activate(options: [])
// The window is up and its web view readable.
let loaded = Date().addingTimeInterval(90)
while scan().buttons.count < 3 {
    guard Date() < loaded else { stop("no_window") }
    guard !app.isTerminated else { stop("terminated") }
    Thread.sleep(forTimeInterval: 0.5)
}
print("proof post_release=window_ready buttons=\(scan().buttons.count)")

// A fresh profile starts with the welcome, offers to add a mailbox, then tours the sample
// mail. Pass them as a newcomer does, so the sidebar, where the update card is, is in front.
let intro = ["Get started", "开始使用", "開始使用"]
let closeSetup = ["Close account setup", "关闭添加邮箱"]
let skipTour = ["Skip tour", "跳过引导", "跳過引導"]
let addAccount = ["Add account", "添加邮箱", "新增信箱"]
func only(_ buttons: [(AXUIElement, [String])], _ labels: [String]) -> AXUIElement? {
    let found = buttons.filter { b in b.1.contains(where: { labels.contains($0) }) && enabled(b.0) }
    return found.count == 1 ? found[0].0 : nil
}
var done: [String] = []
var calm: Date?
var introSeen: Date?
let firstRunEnd = Date().addingTimeInterval(180)
firstRun: while true {
    guard Date() < firstRunEnd else { stop("first_run_" + done.joined(separator: "_")) }
    guard !app.isTerminated else { stop("terminated_in_first_run") }
    let buttons = scan().buttons
    if let button = only(buttons, intro) {
        // The welcome ignores presses until it has focused its button.
        introSeen = introSeen ?? Date()
        let focused = (attribute(button, "AXFocused") as? Bool == true)
            || (attribute(root, "AXFocusedUIElement").map { CFEqual($0, button) } ?? false)
        if focused || Date().timeIntervalSince(introSeen!) > 24 {
            press(button, "intro")
            done.append("intro")
            print("proof post_release=first_run_intro focused=\(focused ? 1 : 0)")
            introSeen = nil
            Thread.sleep(forTimeInterval: 1)
        }
        calm = nil
    } else if let button = only(buttons, closeSetup) {
        Thread.sleep(forTimeInterval: 0.35)
        press(button, "close_setup")
        done.append("setup")
        print("proof post_release=first_run_setup")
        calm = nil
    } else if let button = only(buttons, skipTour) {
        Thread.sleep(forTimeInterval: 0.35)
        press(button, "skip_tour")
        done.append("tour")
        print("proof post_release=first_run_tour")
        calm = nil
    } else if only(buttons, addAccount) != nil {
        calm = calm ?? Date()
        // The tour starts once the sample mail is in front; give it time to appear.
        if done.contains("tour") || Date().timeIntervalSince(calm!) > 20 {
            print("proof post_release=mailbox_in_front first_run=\(done.joined(separator: ",")) "
                  + "buttons=\(buttons.count)")
            break firstRun
        }
    } else {
        calm = nil
    }
    Thread.sleep(forTimeInterval: 0.5)
}

if !positive {
    // The public Latest is the running version: no offer may appear (the first check runs 5 s in).
    let end = Date().addingTimeInterval(75)
    while Date() < end {
        let (buttons, texts) = scan()
        let names = buttons.flatMap { $0.1 } + texts
        if names.contains(where: { n in restart.contains(n) || downloading.contains(n) || failed.contains(n)
                                       || (n.hasPrefix("Waft ") && n.hasSuffix(" is available")) || n.hasPrefix("发现新版 Waft") }) {
            stop("unexpected_offer")
        }
        Thread.sleep(forTimeInterval: 1)
    }
    print("proof post_release=no_offer seconds=75")
    exit(0)
}

// The automatic check (5 s after start) downloads the update, then offers it.
var first: AXUIElement?
var sawDownloading = false
let deadline = Date().addingTimeInterval(600)
while first == nil {
    guard Date() < deadline else { stop(sawDownloading ? "download_not_ready" : "no_offer") }
    guard !app.isTerminated else { stop("terminated_before_offer") }
    let (buttons, texts) = scan()
    let names = buttons.flatMap { $0.1 } + texts
    if names.contains(where: { failed.contains($0) }) { stop("download_failed") }
    if !sawDownloading && names.contains(where: { downloading.contains($0) }) {
        sawDownloading = true
        print("proof post_release=downloading")
    }
    let ready = buttons.filter { b in b.1.contains(where: { restart.contains($0) }) && enabled(b.0) }
    let icon = buttons.filter { b in b.1.contains(where: { offered.contains($0) }) && enabled(b.0) }
    if ready.count == 1 {
        first = ready[0].0
        print("proof post_release=offered version=\(expected) via=card")
    } else if ready.isEmpty && icon.count == 1 {
        first = icon[0].0
        print("proof post_release=offered version=\(expected) via=icon")
    } else if ready.count > 1 {
        stop("ambiguous_offer")
    }
    if first == nil { Thread.sleep(forTimeInterval: 1) }
}
let firstAt = position(first!)
press(first!, "offer")
// The notes dialog, with its own "Restart to update".
let dialog = Date().addingTimeInterval(30)
while true {
    guard Date() < dialog else { stop("no_dialog") }
    let candidates = scan().buttons.filter { b in
        b.1.contains(where: { restart.contains($0) }) && enabled(b.0) && !CFEqual(b.0, first!)
            && (firstAt == nil || position(b.0) != firstAt)
    }
    if candidates.count == 1 {
        press(candidates[0].0, "restart")
        print("proof post_release=restart_pressed")
        exit(0)
    }
    guard candidates.count < 2 else { stop("ambiguous_restart") }
    Thread.sleep(forTimeInterval: 0.3)
}
