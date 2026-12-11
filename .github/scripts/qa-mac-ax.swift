import AppKit
import ApplicationServices

// Drives and inspects the running Waft app on a hosted Mac through the accessibility tree,
// the way assistive software does. One command per call:
//   trusted                              exit 0 when this helper may use accessibility
//   policy PID                           regular | accessory | prohibited
//   windows PID                          on-screen windows: "main=N status=M"
//   texts PID                            every text and control name in the app, one per line
//   wait PID SECONDS TEXT...             wait until a text contains one of TEXT; print it
//   gone PID SECONDS TEXT...             wait until no text contains any of TEXT
//   press PID LABEL...                   press the first enabled control named LABEL
//   fill PID LABEL VALUE                 focus the field whose name starts with LABEL and type VALUE
//   close PID                            press the close button of the front window
//   menubar PID                          print the app's menu bar items (title, frame)
//   menubar-choose PID LABEL...          open the app's menu bar item and choose LABEL
//   alert PID SECONDS TEXT...            wait for a window of an app other than PID mentioning TEXT
//   alert-press PID TEXT LABEL...        press LABEL in that window
//   dock NAME                            count Dock tiles titled NAME

let args = Array(CommandLine.arguments.dropFirst())
guard let command = args.first else { exit(2) }

func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success ? value : nil
}

func string(_ element: AXUIElement, _ key: String) -> String? {
    (attribute(element, key) as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
}

func names(_ element: AXUIElement) -> [String] {
    ["AXTitle", "AXDescription", "AXValue", "AXHelp", "AXPlaceholderValue"].compactMap { string(element, $0) }.filter { !$0.isEmpty }
}

func children(_ element: AXUIElement) -> [AXUIElement] {
    var all = (attribute(element, "AXChildren") as? [AXUIElement]) ?? []
    if all.isEmpty, let web = attribute(element, "AXChildrenInNavigationOrder") as? [AXUIElement] { all = web }
    return all
}

// The app's own menu bar is skipped: it is not part of the window, and the Apple menu lists
// the computer's recent documents.
func walk(_ root: AXUIElement, limit: Int = 12000, _ visit: (AXUIElement) -> Bool) {
    var stack = [root]
    var seen = Set<CFHashCode>()
    while let node = stack.popLast(), seen.count < limit {
        guard seen.insert(CFHash(node)).inserted else { continue }
        if string(node, "AXRole") == "AXMenuBar" { continue }
        if visit(node) { return }
        stack += children(node).reversed()
    }
}

func application(_ pid: pid_t) -> AXUIElement {
    let app = AXUIElementCreateApplication(pid)
    _ = AXUIElementSetMessagingTimeout(app, 3)
    _ = AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    _ = AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
    // WebKit builds the tree of the page only once assistive software asks for it.
    var ready = false
    for _ in 0..<20 where !ready {
        walk(app, limit: 400) { node in
            ready = string(node, "AXRole") == "AXWebArea"
            return ready
        }
        if !ready { Thread.sleep(forTimeInterval: 0.25) }
    }
    return app
}

func pid(_ index: Int) -> pid_t {
    guard args.count > index, let value = pid_t(args[index]) else { fputs("missing pid\n", stderr); exit(2) }
    return value
}

func texts(_ root: AXUIElement) -> [String] {
    var found: [String] = []
    walk(root) { node in
        let role = string(node, "AXRole") ?? ""
        for name in names(node) where !name.isEmpty {
            found.append(role + "\t" + name)
        }
        return false
    }
    return found
}

func wait(_ seconds: Double, _ check: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(seconds)
    repeat {
        if check() { return true }
        Thread.sleep(forTimeInterval: 0.3)
    } while Date() < deadline
    return false
}

func enabled(_ node: AXUIElement) -> Bool { (attribute(node, "AXEnabled") as? Bool) != false }

func pressable(_ node: AXUIElement) -> Bool {
    var actions: CFArray?
    guard AXUIElementCopyActionNames(node, &actions) == .success, let list = actions as? [String] else { return false }
    return list.contains(kAXPressAction as String)
}

func control(in root: AXUIElement, named labels: Set<String>) -> AXUIElement? {
    var found: AXUIElement?
    walk(root) { node in
        let role = string(node, "AXRole") ?? ""
        guard ["AXButton", "AXLink", "AXMenuItem", "AXMenuBarItem", "AXRadioButton", "AXCheckBox", "AXPopUpButton"].contains(role)
            || pressable(node) else { return false }
        if names(node).contains(where: labels.contains), enabled(node) {
            found = node
            return true
        }
        return false
    }
    return found
}

func front(_ pid: pid_t) {
    NSRunningApplication(processIdentifier: pid)?.activate(options: [.activateAllWindows])
    Thread.sleep(forTimeInterval: 0.3)
}

func type(_ text: String) {
    let source = CGEventSource(stateID: .hidSystemState)
    for character in text {
        let units = Array(String(character).utf16)
        for down in [true, false] {
            guard let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down) else { continue }
            units.withUnsafeBufferPointer { event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: $0.baseAddress) }
            event.post(tap: .cghidEventTap)
        }
        Thread.sleep(forTimeInterval: 0.02)
    }
}

func key(_ code: CGKeyCode, flags: CGEventFlags = []) {
    let source = CGEventSource(stateID: .hidSystemState)
    for down in [true, false] {
        let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
        event?.flags = flags
        event?.post(tap: .cghidEventTap)
    }
    Thread.sleep(forTimeInterval: 0.1)
}

func otherAppWindows(mentioning needles: [String], except other: pid_t) -> (pid_t, AXUIElement, [String])? {
    let mine = ProcessInfo.processInfo.processIdentifier
    for app in NSWorkspace.shared.runningApplications where app.processIdentifier != mine && app.processIdentifier != other {
        let element = AXUIElementCreateApplication(app.processIdentifier)
        _ = AXUIElementSetMessagingTimeout(element, 0.5)
        for window in (attribute(element, "AXWindows") as? [AXUIElement]) ?? [] {
            let content = texts(window).map { $0.split(separator: "\t", maxSplits: 1).last.map(String.init) ?? "" }
            if needles.contains(where: { needle in content.contains { $0.localizedCaseInsensitiveContains(needle) } }) {
                return (app.processIdentifier, window, content)
            }
        }
    }
    return nil
}

switch command {
case "trusted":
    exit(AXIsProcessTrusted() ? 0 : 1)

case "policy":
    switch NSRunningApplication(processIdentifier: pid(1))?.activationPolicy {
    case .regular?: print("regular")
    case .accessory?: print("accessory")
    case .prohibited?: print("prohibited")
    default: print("gone"); exit(1)
    }

case "windows":
    let target = pid(1)
    let info = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
    let mine = info.filter { ($0[kCGWindowOwnerPID as String] as? pid_t) == target }
    let main = mine.filter { ($0[kCGWindowLayer as String] as? Int) == 0 && (($0[kCGWindowBounds as String] as? [String: CGFloat])?["Height"] ?? 0) > 200 }
    let status = mine.filter { ($0[kCGWindowLayer as String] as? Int) == Int(CGWindowLevelForKey(.statusWindow)) }
    print("main=\(main.count) status=\(status.count)")

case "tree":
    func show(_ node: AXUIElement, _ depth: Int) {
        guard depth < 14, string(node, "AXRole") != "AXMenuBar" else { return }
        let line = String(repeating: "  ", count: depth) + (string(node, "AXRole") ?? "?") + " " + (string(node, "AXSubrole") ?? "") + " " + names(node).joined(separator: " | ")
        print(line.prefix(160))
        for child in children(node) { show(child, depth + 1) }
    }
    show(application(pid(1)), 0)

case "texts":
    for line in texts(application(pid(1))) { print(line) }

case "wait", "gone":
    let app = application(pid(1))
    let seconds = Double(args[2]) ?? 10
    let needles = Array(args.dropFirst(3))
    var hit: String?
    let ok = wait(seconds) {
        hit = texts(app).first { line in needles.contains { line.localizedCaseInsensitiveContains($0) } }
        return command == "wait" ? hit != nil : hit == nil
    }
    if let hit { print(hit) }
    exit(ok ? 0 : 1)

case "press":
    let target = pid(1)
    let app = application(target)
    let labels = Set(args.dropFirst(2))
    var button: AXUIElement?
    guard wait(15, { button = control(in: app, named: labels); return button != nil }), let button else {
        fputs("No enabled control named \(labels.sorted())\n", stderr)
        exit(1)
    }
    front(target)
    let result = AXUIElementPerformAction(button, kAXPressAction as CFString)
    print("pressed \(names(button).first ?? "?") -> \(result.rawValue)")
    exit(result == .success ? 0 : 1)

case "fill":
    let target = pid(1)
    let app = application(target)
    let label = args[2], value = args[3]
    var field: AXUIElement?
    let found = wait(15) {
        walk(app) { node in
            let role = string(node, "AXRole") ?? ""
            guard role == "AXTextField" || role == "AXSecureTextField" || role == "AXTextArea" else { return false }
            if names(node).contains(where: { $0.hasPrefix(label) }) || (attribute(node, "AXTitleUIElement").map { names($0 as! AXUIElement).contains { $0.hasPrefix(label) } } ?? false) {
                field = node
                return true
            }
            return false
        }
        return field != nil
    }
    guard found, let field else { fputs("No field named \(label)\n", stderr); exit(1) }
    front(target)
    _ = AXUIElementSetAttributeValue(field, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    Thread.sleep(forTimeInterval: 0.3)
    key(0, flags: .maskCommand) // select all, so typing replaces what is there
    type(value)
    Thread.sleep(forTimeInterval: 0.3)
    if string(field, "AXRole") == "AXTextField", let typed = string(field, "AXValue"), typed != value {
        fputs("Typed \(typed) instead of \(value)\n", stderr)
        exit(1)
    }
    print("filled \(label)")

case "close":
    let target = pid(1)
    let app = application(target)
    front(target)
    let windows = (attribute(app, "AXWindows") as? [AXUIElement]) ?? []
    for window in windows {
        if let close = attribute(window, "AXCloseButton"), AXUIElementPerformAction(close as! AXUIElement, kAXPressAction as CFString) == .success {
            print("pressed the close button")
            exit(0)
        }
    }
    key(13, flags: .maskCommand) // ⌘W
    print("sent Command-W")

case "menubar":
    let app = application(pid(1))
    guard let bar = attribute(app, "AXExtrasMenuBar") else { print("no menu bar item"); exit(1) }
    for item in children(bar as! AXUIElement) {
        var frame = CGRect.zero
        if let position = attribute(item, "AXPosition"), let size = attribute(item, "AXSize") {
            AXValueGetValue(position as! AXValue, .cgPoint, &frame.origin)
            AXValueGetValue(size as! AXValue, .cgSize, &frame.size)
        }
        print("item title=\(string(item, "AXTitle") ?? "") description=\(string(item, "AXDescription") ?? "") help=\(string(item, "AXHelp") ?? "") frame=\(Int(frame.minX)),\(Int(frame.minY)),\(Int(frame.width))x\(Int(frame.height))")
    }

case "menubar-choose":
    let app = application(pid(1))
    guard let bar = attribute(app, "AXExtrasMenuBar"), let item = children(bar as! AXUIElement).first else {
        fputs("no menu bar item\n", stderr)
        exit(1)
    }
    let labels = Set(args.dropFirst(2))
    var entry: AXUIElement?
    // The menu opens on a real click on the icon; a press through accessibility may not open it.
    _ = AXUIElementPerformAction(item, kAXPressAction as CFString)
    if !wait(1.5, { entry = control(in: item, named: labels); return entry != nil }) {
        var frame = CGRect.zero
        if let position = attribute(item, "AXPosition"), let size = attribute(item, "AXSize") {
            AXValueGetValue(position as! AXValue, .cgPoint, &frame.origin)
            AXValueGetValue(size as! AXValue, .cgSize, &frame.size)
        }
        let point = CGPoint(x: frame.maxX - 12, y: frame.midY)
        let source = CGEventSource(stateID: .hidSystemState)
        for type in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
            CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
            Thread.sleep(forTimeInterval: 0.08)
        }
        print("clicked the menu bar icon at \(Int(point.x)),\(Int(point.y))")
    }
    guard wait(5, { entry = control(in: item, named: labels) ?? control(in: app, named: labels); return entry != nil }), let entry else {
        fputs("The menu has no entry \(labels.sorted()); it shows: \(texts(item))\n", stderr)
        key(53)
        exit(1)
    }
    if let shot = ProcessInfo.processInfo.environment["WAFT_QA_MENU_SHOT"] {
        let capture = Process()
        capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        capture.arguments = ["-x", shot]
        try? capture.run()
        capture.waitUntilExit()
    }
    print("menu: " + texts(item).map { $0.split(separator: "\t").last.map(String.init) ?? "" }.joined(separator: " | "))
    exit(AXUIElementPerformAction(entry, kAXPressAction as CFString) == .success ? 0 : 1)

case "alert":
    let target = pid(1)
    let seconds = Double(args[2]) ?? 10
    let needles = Array(args.dropFirst(3))
    var hit: (pid_t, AXUIElement, [String])?
    let ok = wait(seconds) { hit = otherAppWindows(mentioning: needles, except: target); return hit != nil }
    if let hit {
        let owner = NSRunningApplication(processIdentifier: hit.0)
        print("owner=\(owner?.bundleIdentifier ?? owner?.localizedName ?? String(hit.0))")
        for line in hit.2 where !line.isEmpty { print(line) }
    }
    exit(ok ? 0 : 1)

case "alert-press":
    let target = pid(1)
    let needles = [args[2]]
    let labels = Set(args.dropFirst(3))
    guard let hit = otherAppWindows(mentioning: needles, except: target), let button = control(in: hit.1, named: labels) else {
        fputs("No alert with \(labels.sorted())\n", stderr)
        exit(1)
    }
    let result = AXUIElementPerformAction(button, kAXPressAction as CFString)
    print("pressed \(names(button).first ?? "?") -> \(result.rawValue)")
    exit(result == .success ? 0 : 1)

case "dock":
    let name = args[1]
    guard let dock = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.dock").first else { exit(1) }
    // Only tiles of the running app count: the Dock also keeps recently used apps, not running.
    var count = 0
    walk(application(dock.processIdentifier), limit: 2000) { node in
        if string(node, "AXSubrole") == "AXApplicationDockItem", string(node, "AXTitle") == name,
           (attribute(node, "AXIsApplicationRunning") as? Bool) == true {
            count += 1
        }
        return false
    }
    print(count)

case "allwindows":
    let target = pid(1)
    let info = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]]) ?? []
    for entry in info where (entry[kCGWindowOwnerPID as String] as? pid_t) == target {
        let box = entry[kCGWindowBounds as String] as? [String: CGFloat] ?? [:]
        print("window layer=\(entry[kCGWindowLayer as String] ?? "?") alpha=\(entry[kCGWindowAlpha as String] ?? "?") bounds=\(Int(box["X"] ?? 0)),\(Int(box["Y"] ?? 0)) \(Int(box["Width"] ?? 0))x\(Int(box["Height"] ?? 0))")
    }

default:
    fputs("unknown command \(command)\n", stderr)
    exit(2)
}
