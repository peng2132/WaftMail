import AppKit
import Vision

// Reads the running Waft window with text recognition and works it with real pointer and
// keyboard events, as a person would. The page inside the window is not in the accessibility
// tree, so this is how the hosted Mac reaches the WebDAV form. For hosted runners only.
// One command per call:
//   see PID DIR NAME SECONDS TEXT...      wait until a line contains one of TEXT; save DIR/NAME.png
//   click PID DIR TEXT... [--row ANCHOR]  click the line that reads TEXT (on the row of ANCHOR)
//   field PID DIR LABEL VALUE             click the field below LABEL and type VALUE
//   scroll PID DIR TEXT...                scroll the settings content until TEXT is near the top
//   onboard PID DIR                       get from the first-run welcome to the sample inbox
//   key PID CODE [command]                press a key (with Command)
//   desktop PID DIR NAME                  save the whole screen as DIR/NAME.png
//   desktop-text PID DIR NAME TEXT...     read the whole screen; print the line with TEXT
//   desktop-click PID DIR NAME SECONDS TEXT...  click TEXT anywhere on screen

let args = Array(CommandLine.arguments.dropFirst())
guard args.count >= 2, let pid = Int32(args[1]) else { exit(2) }
let command = args[0]
let input = CGEventSource(stateID: .hidSystemState)

struct Line {
    let text: String
    let box: CGRect
    var point: CGPoint { CGPoint(x: box.midX, y: box.midY) }
    var plain: String { text.lowercased().filter { !$0.isWhitespace } }
}

func plain(_ text: String) -> String { text.lowercased().filter { !$0.isWhitespace } }

/// Whether a line reads one of `labels` (already plain), allowing for an icon before or after
/// the words that OCR reads as one or two stray characters ("9 Accounts", "Connect v").
func reads(_ text: String, _ labels: [String]) -> Bool {
    var words = text.split(whereSeparator: \.isWhitespace).map(String.init)
    if labels.contains(plain(words.joined())) { return true }
    if words.count > 1, words[0].count <= 2 { words.removeFirst() }
    if words.count > 1, words[words.count - 1].count <= 2 { words.removeLast() }
    return labels.contains(plain(words.joined()))
}

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

func window() -> CGRect? {
    let info = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
    for entry in info where (entry[kCGWindowOwnerPID as String] as? Int32) == pid && (entry[kCGWindowLayer as String] as? Int) == 0 {
        guard let box = entry[kCGWindowBounds as String] as? [String: CGFloat],
              let x = box["X"], let y = box["Y"], let width = box["Width"], let height = box["Height"],
              width >= 600, height >= 400 else { continue }
        return CGRect(x: x, y: y, width: width, height: height)
    }
    return nil
}

func screenshot(_ path: String, area: CGRect?) {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    var arguments = ["-x"]
    if let area { arguments += ["-R", "\(Int(area.minX)),\(Int(area.minY)),\(Int(area.width)),\(Int(area.height))"] }
    process.arguments = arguments + [path]
    guard (try? process.run()) != nil else { fail("Could not run screencapture.") }
    process.waitUntilExit()
}

func read(_ path: String = NSTemporaryDirectory() + "waft-qa-ui.png") -> [Line] {
    guard let frame = window() else { return [] }
    screenshot(path, area: frame)
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["en-US"]
    request.customWords = ["Waft", "WebDAV", "DiskStation", "NAS"]
    guard (try? VNImageRequestHandler(url: URL(fileURLWithPath: path)).perform([request])) != nil else { return [] }
    return (request.results ?? []).compactMap { item in
        guard let text = item.topCandidates(1).first?.string else { return nil }
        let rect = item.boundingBox
        return Line(text: text, box: CGRect(
            x: frame.minX + frame.width * rect.minX,
            y: frame.minY + frame.height * (1 - rect.maxY),
            width: frame.width * rect.width,
            height: frame.height * rect.height))
    }
}

func activate() {
    NSRunningApplication(processIdentifier: pid)?.activate(options: [.activateAllWindows])
    Thread.sleep(forTimeInterval: 0.3)
}

func mouse(_ type: CGEventType, _ point: CGPoint) {
    let event = CGEvent(mouseEventSource: input, mouseType: type, mouseCursorPosition: point, mouseButton: .left)
    event?.setIntegerValueField(.mouseEventClickState, value: 1)
    event?.post(tap: .cghidEventTap)
    Thread.sleep(forTimeInterval: 0.07)
}

func click(_ point: CGPoint) {
    activate()
    mouse(.mouseMoved, point)
    mouse(.leftMouseDown, point)
    mouse(.leftMouseUp, point)
    Thread.sleep(forTimeInterval: 0.4)
}

func key(_ code: CGKeyCode, flags: CGEventFlags = []) {
    // Command is pressed and released around the key, so no modifier is left held afterwards.
    let command = flags.contains(.maskCommand)
    func post(_ virtualKey: CGKeyCode, _ down: Bool, _ eventFlags: CGEventFlags) {
        let event = CGEvent(keyboardEventSource: input, virtualKey: virtualKey, keyDown: down)
        event?.flags = eventFlags
        event?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.06)
    }
    if command { post(55, true, .maskCommand) }
    post(code, true, flags)
    post(code, false, flags)
    if command { post(55, false, []) }
    Thread.sleep(forTimeInterval: 0.3)
}

func type(_ text: String) {
    for character in text {
        let units = Array(String(character).utf16)
        for down in [true, false] {
            guard let event = CGEvent(keyboardEventSource: input, virtualKey: 0, keyDown: down) else { continue }
            units.withUnsafeBufferPointer { event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: $0.baseAddress) }
            event.flags = []
            event.post(tap: .cghidEventTap)
        }
        Thread.sleep(forTimeInterval: 0.03)
    }
}

/// Scrolls the settings content, the right-hand part of the dialog in the middle of the window.
func wheel(_ pixels: Int32) {
    guard let frame = window() else { return }
    let point = CGPoint(x: frame.midX + 120, y: frame.midY)
    mouse(.mouseMoved, point)
    let event = CGEvent(scrollWheelEvent2Source: input, units: .pixel, wheelCount: 1, wheel1: pixels, wheel2: 0, wheel3: 0)
    event?.location = point
    event?.post(tap: .cghidEventTap)
    Thread.sleep(forTimeInterval: 0.35)
}

/// Retries a search over fresh reads of the window for a while, scrolling down now and then
/// when what is looked for may be below the visible part of the settings.
func find(_ seconds: Double, scrolling: Bool = true, _ match: ([Line]) -> Line?) -> (Line?, [Line]) {
    let deadline = Date().addingTimeInterval(seconds)
    var lines: [Line] = []
    var attempt = 0
    repeat {
        lines = read()
        if let hit = match(lines) { return (hit, lines) }
        attempt += 1
        if scrolling && attempt % 3 == 0 { wheel(-120) }
        Thread.sleep(forTimeInterval: 0.4)
    } while Date() < deadline
    return (nil, lines)
}

func listing(_ lines: [Line]) -> String { lines.map(\.text).joined(separator: " | ") }

switch command {
case "see":
    let dir = args[2], name = args[3], seconds = Double(args[4]) ?? 15
    let needles = args.dropFirst(5).map(plain)
    let (hit, lines) = find(seconds) { lines in lines.first { line in needles.contains { line.plain.contains($0) } } }
    if let frame = window() { screenshot(dir + "/" + name + ".png", area: frame) }
    guard let hit else { fail("Not shown: \(args.dropFirst(5).joined(separator: " / ")). The window reads: " + listing(lines)) }
    print(hit.text)

case "click":
    var rest = Array(args.dropFirst(3))
    var anchor: String?
    if let index = rest.firstIndex(of: "--row"), index + 1 < rest.count {
        anchor = plain(rest[index + 1])
        rest.removeSubrange(index...(index + 1))
    }
    let labels = rest.map(plain)
    let (hit, lines) = find(20) { lines in
        let row = anchor.flatMap { anchor in lines.first { reads($0.text, [anchor]) } }
        if anchor != nil && row == nil { return nil }
        return lines.filter { line in
            reads(line.text, labels) && (row.map { abs($0.point.y - line.point.y) < 14 && line.point.x > $0.point.x } ?? true)
        }.max { $0.point.y < $1.point.y }
    }
    guard let hit else { fail("Nothing reads \(rest.joined(separator: " / ")). The window reads: " + listing(lines)) }
    click(hit.point)
    print("clicked \(hit.text) at \(Int(hit.point.x)),\(Int(hit.point.y))")

case "field":
    let label = plain(args[3]), value = args[4]
    let (hit, lines) = find(20) { lines in lines.first { $0.plain == label } ?? lines.first { $0.plain.contains(label) } }
    guard let hit else { fail("No field label \(args[3]). The window reads: " + listing(lines)) }
    // Side-by-side labels can be read as one line: start where this label starts in it.
    let start = hit.plain.range(of: label).map { hit.plain.distance(from: hit.plain.startIndex, to: $0.lowerBound) } ?? 0
    let left = hit.box.minX + hit.box.width * CGFloat(start) / CGFloat(max(hit.plain.count, 1))
    // The field sits just below its label, starting at the same left edge.
    click(CGPoint(x: left + 60, y: hit.box.maxY + 18))
    let before = window()
    key(0, flags: .maskCommand)
    type(value)
    Thread.sleep(forTimeInterval: 0.3)
    if let frame = window() { screenshot(args[2] + "/field-" + label + ".png", area: frame) }
    if window() != before { fail("Typing into \(args[3]) opened or moved a window.") }
    print("typed into \(hit.text)")

case "scroll":
    // Scrolls until TEXT is in the upper part of the window, or the content ends below it.
    let needles = args.dropFirst(3).map(plain)
    guard let frame = window() else { fail("No window") }
    activate()
    var last: CGFloat?
    for _ in 0..<40 {
        let lines = read()
        if let line = lines.first(where: { line in needles.contains { line.plain.contains($0) } }) {
            if line.point.y < frame.minY + frame.height * 0.4 || last == line.point.y {
                print("scrolled to \(line.text)")
                exit(0)
            }
            last = line.point.y
        }
        wheel(-160)
    }
    fail("Could not scroll to \(args.dropFirst(3).joined(separator: " / ")). The window reads: " + listing(read()))

case "onboard":
    // From the first-run welcome to the sample inbox: Get started, Skip tour, close account setup.
    let deadline = Date().addingTimeInterval(90)
    var lines: [Line] = []
    while Date() < deadline {
        lines = read()
        if let entry = lines.first(where: { ["getstarted", "skiptour"].contains($0.plain) }) {
            click(entry.point)
        } else if lines.contains(where: { $0.plain.contains("addemailaccount") }) {
            activate()
            key(53)
        } else if lines.contains(where: { $0.text.contains("849201") }) {
            if let frame = window() { screenshot(args[2] + "/0-inbox.png", area: frame) }
            print("reached the sample inbox")
            exit(0)
        }
        Thread.sleep(forTimeInterval: 0.8)
    }
    fail("Did not reach the sample inbox. The window reads: " + listing(lines))

case "key":
    activate()
    key(CGKeyCode(args[2]) ?? 53, flags: args.count > 3 ? .maskCommand : [])

case "desktop":
    screenshot(args[2] + "/" + args[3] + ".png", area: nil)

case "desktop-text":
    // The whole screen, for what Waft shows outside its window: print the first line that
    // contains one of TEXT, or fail with everything that was read.
    let path = args[2] + "/" + args[3] + ".png"
    let needles = args.dropFirst(4).map(plain)
    screenshot(path, area: nil)
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["en-US", "zh-Hans"]
    guard (try? VNImageRequestHandler(url: URL(fileURLWithPath: path)).perform([request])) != nil else { fail("Could not read the screen.") }
    let texts = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
    guard let hit = texts.first(where: { text in needles.contains { plain(text).contains($0) } }) else {
        fail("Not on screen: \(args.dropFirst(4).joined(separator: " / ")). The screen reads: " + texts.joined(separator: " | "))
    }
    print(hit)

case "desktop-click":
    // Anywhere on screen, for panels outside the window: wait up to SECONDS for a line that
    // reads TEXT, click it without bringing Waft forward, and save the screen as DIR/NAME.png.
    let path = args[2] + "/" + args[3] + ".png", seconds = Double(args[4]) ?? 10
    let labels = args.dropFirst(5).map(plain)
    let screen = CGDisplayBounds(CGMainDisplayID())
    let deadline = Date().addingTimeInterval(seconds)
    var texts: [String] = []
    repeat {
        screenshot(path, area: nil)
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages = ["en-US", "zh-Hans"]
        if (try? VNImageRequestHandler(url: URL(fileURLWithPath: path)).perform([request])) != nil {
            let lines = (request.results ?? []).compactMap { item -> Line? in
                guard let text = item.topCandidates(1).first?.string else { return nil }
                let rect = item.boundingBox
                return Line(text: text, box: CGRect(
                    x: screen.minX + screen.width * rect.minX, y: screen.minY + screen.height * (1 - rect.maxY),
                    width: screen.width * rect.width, height: screen.height * rect.height))
            }
            texts = lines.map(\.text)
            if let hit = lines.first(where: { reads($0.text, labels) }) {
                mouse(.mouseMoved, hit.point)
                mouse(.leftMouseDown, hit.point)
                mouse(.leftMouseUp, hit.point)
                print("clicked \(hit.text) at \(Int(hit.point.x)),\(Int(hit.point.y))")
                exit(0)
            }
        }
        Thread.sleep(forTimeInterval: 0.3)
    } while Date() < deadline
    fail("Nothing on screen reads \(args.dropFirst(5).joined(separator: " / ")). The screen reads: " + texts.joined(separator: " | "))

default:
    fail("unknown command \(command)")
}
