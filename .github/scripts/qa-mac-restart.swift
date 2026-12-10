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

func findButton(_ labels: Set<String>) -> AXUIElement? {
    var elements = [app]
    var visited = Set<CFHashCode>()
    while let node = elements.popLast(), visited.count < 1400 {
        guard visited.insert(CFHash(node)).inserted else { continue }
        if attribute(node, "AXRole") as? String == "AXButton",
           attribute(node, "AXSubrole") as? String != "AXCloseButton" {
            let names = ["AXTitle", "AXDescription", "AXHelp", "AXValue"].compactMap { attribute(node, $0) as? String }
            if names.contains(where: labels.contains), attribute(node, "AXEnabled") as? Bool != false {
                return node
            }
        }
        elements += (attribute(node, "AXChildren") as? [AXUIElement]) ?? []
    }
    return nil
}

func pressKey(_ key: CGKeyCode) {
    CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: true)?.postToPid(pid)
    CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: false)?.postToPid(pid)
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
    return (request.results ?? []).compactMap { item in
        guard let text = item.topCandidates(1).first?.string else { return nil }
        return (text, CGPoint(x: x + width * item.boundingBox.midX, y: y + height * (1 - item.boundingBox.midY)))
    }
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
let stop = Date().addingTimeInterval(60)
var attempt = 0
while Date() < stop {
    attempt += 1
    if let onboarding = findButton(["Get started", "Get Started", "开始使用", "Skip tour", "跳过引导", "Close account setup", "关闭添加邮箱"]),
       AXUIElementPerformAction(onboarding, kAXPressAction as CFString) == .success {
        Thread.sleep(forTimeInterval: 1)
        continue
    }
    if let restart = findButton(["Restart to update", "重启更新"]),
       AXUIElementPerformAction(restart, kAXPressAction as CFString) == .success {
        print("Pressed Restart to update in the accessibility tree of the public Mac app.")
        exit(0)
    }
    if attempt % 3 == 1 {
        let controls = visibleControls()
        if attempt == 1 || attempt == 10 { print("Waft window text sample:", controls.prefix(30).map { $0.0 }) }
        if let enter = controls.first(where: { ["get started", "skip tour", "开始使用", "跳过引导"].contains($0.0.lowercased()) }) {
            click(enter.1)
        } else if controls.contains(where: { $0.0.lowercased().contains("add email account") || $0.0.contains("添加邮箱账号") }) {
            pressKey(53)
        } else if let restart = controls.first(where: { $0.0.lowercased().contains("restart to update") || $0.0.contains("重启更新") }) {
            click(restart.1)
            print("Clicked Restart to update in the visible public Mac app.")
            exit(0)
        }
    }
    Thread.sleep(forTimeInterval: 1)
}
print("The updater control was not exposed on the hosted accessibility tree.")
exit(77)
