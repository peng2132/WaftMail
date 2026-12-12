import AppKit
import ApplicationServices
import Vision

// Run only against the signed public app in a clean hosted runner.
guard let pid = Int32(CommandLine.arguments.last ?? ""), AXIsProcessTrusted() else {
    print("The hosted runner does not expose native accessibility to this helper.")
    exit(77)
}
let app = AXUIElementCreateApplication(pid)
_ = AXUIElementSetMessagingTimeout(app, 1)
_ = AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
_ = AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
let running = NSRunningApplication(processIdentifier: pid)
running?.activate(options: [.activateAllWindows])

func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success ? value : nil
}

func findButtons(_ labels: Set<String>) -> [AXUIElement] {
    var elements = [app]
    var visited = Set<CFHashCode>()
    var found: [AXUIElement] = []
    while let node = elements.popLast(), visited.count < 1400 {
        guard visited.insert(CFHash(node)).inserted else { continue }
        if attribute(node, "AXRole") as? String == "AXButton",
           attribute(node, "AXSubrole") as? String != "AXCloseButton" {
            let names = ["AXTitle", "AXDescription", "AXHelp", "AXValue"].compactMap { attribute(node, $0) as? String }
            if names.contains(where: labels.contains), attribute(node, "AXEnabled") as? Bool != false {
                found.append(node)
            }
        }
        elements += (attribute(node, "AXChildren") as? [AXUIElement]) ?? []
    }
    return found
}

func findButton(_ labels: Set<String>) -> AXUIElement? { findButtons(labels).first }

func pressKey(_ key: CGKeyCode) {
    running?.activate(options: [.activateAllWindows])
    Thread.sleep(forTimeInterval: 0.2)
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { return }
    CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: true)?.post(tap: .cghidEventTap)
    Thread.sleep(forTimeInterval: 0.08)
    CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: false)?.post(tap: .cghidEventTap)
}

func visibleControls() -> [(String, CGPoint)] {
    guard CGPreflightScreenCaptureAccess(),
          let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]],
          let window = windows.first(where: { ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }),
          let id = window[kCGWindowNumber as String] as? Int,
          let box = window[kCGWindowBounds as String] as? [String: CGFloat],
          let x = box["X"], let y = box["Y"], let width = box["Width"], let height = box["Height"],
          width >= 740, height >= 500, let dir = ProcessInfo.processInfo.environment["RUNNER_TEMP"] else { return [] }
    let url = URL(fileURLWithPath: dir).appendingPathComponent("waft-mac-update-0300.png")
    let capture = Process()
    capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    capture.arguments = ["-x", "-o", "-l", String(id), url.path]
    guard (try? capture.run()) != nil else { return [] }
    capture.waitUntilExit()
    guard capture.terminationStatus == 0 else { return [] }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["en-US", "zh-Hans"]
    try? VNImageRequestHandler(url: url).perform([request])
    let controls: [(String, CGPoint)] = (request.results ?? []).compactMap { item in
        guard let text = item.topCandidates(1).first?.string else { return nil }
        return (text, CGPoint(x: x + width * item.boundingBox.midX, y: y + height * (1 - item.boundingBox.midY)))
    }
    if let header = controls.first(where: { ["add email account", "添加邮箱账号"].contains($0.0.lowercased()) }) {
        // The 0.4.7 provider dialog is centered, 540 points wide. Its X is 31 points from the edge.
        click(CGPoint(x: x + width / 2 + 270 - 31, y: header.1.y))
        print("Clicked the close button in the visible 0.4.7 account setup header.")
        Thread.sleep(forTimeInterval: 0.8)
        pressKey(53) // Skip the tour that follows setup.
        return []
    }
    return controls
}

func click(_ point: CGPoint) {
    running?.activate(options: [.activateAllWindows])
    for type in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
        CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.08)
    }
}

pressKey(36) // Enter the mailbox from the first-run welcome screen.
Thread.sleep(forTimeInterval: 1.5)
pressKey(53) // Dismiss account setup on this isolated sample mailbox.
// From 0.4.6 the button in the sidebar opens the update notes and the one in that dialog
// installs, so every enabled "Restart to update" is pressed until this copy of the app quits.
let stop = Date().addingTimeInterval(90)
var attempt = 0
var pressed = false
while Date() < stop {
    attempt += 1
    if kill(pid, 0) != 0 {
        print(pressed ? "The app quit after Restart to update was pressed." : "The app quit before anything was pressed.")
        exit(pressed ? 0 : 1)
    }
    if let onboarding = findButton(["Get started", "Get Started", "开始使用", "Skip tour", "跳过引导", "Close account setup", "关闭添加邮箱"]),
       AXUIElementPerformAction(onboarding, kAXPressAction as CFString) == .success {
        Thread.sleep(forTimeInterval: 1)
        continue
    }
    var done = 0
    for restart in findButtons(["Restart to update", "重启更新"])
    where AXUIElementPerformAction(restart, kAXPressAction as CFString) == .success {
        done += 1
        Thread.sleep(forTimeInterval: 0.6)
    }
    if done > 0 {
        print("Pressed \(done) Restart to update button(s) in the accessibility tree of the Mac app.")
        pressed = true
        Thread.sleep(forTimeInterval: 1)
        continue
    }
    if attempt % 3 == 1 {
        let controls = visibleControls()
        if attempt == 1 || attempt == 10 { print("Waft window text sample:", controls.prefix(30).map { $0.0 }) }
        if let enter = controls.first(where: { ["get started", "skip tour", "开始使用", "跳过引导"].contains($0.0.lowercased()) }) {
            click(enter.1)
        } else if controls.contains(where: { $0.0.lowercased().contains("add email account") || $0.0.contains("添加邮箱账号") }) {
            pressKey(53)
        } else if let restart = controls.filter({ $0.0.lowercased().contains("restart to update") || $0.0.contains("重启更新") })
            .max(by: { $0.1.x < $1.1.x }) {
            // With the notes open, the button of the dialog is the one further right.
            click(restart.1)
            print("Clicked Restart to update in the visible Mac app.")
            pressed = true
        }
    }
    Thread.sleep(forTimeInterval: 1)
}
if pressed {
    print("Restart to update was pressed but the app did not quit.")
    exit(1)
}
print("The updater control was not exposed on the hosted accessibility tree.")
exit(77)
