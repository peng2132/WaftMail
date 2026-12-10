import AppKit
import ApplicationServices

// Lists the Dock's application tiles named like the argument, and how the pinned tile's
// bookmark resolves. Run only on a hosted runner.
let wanted = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "Waft"
guard AXIsProcessTrusted() else {
    print("NO_ACCESSIBILITY")
    exit(77)
}
guard let dock = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.dock").first else {
    print("NO_DOCK")
    exit(1)
}
func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success ? value : nil
}
func children(_ element: AXUIElement) -> [AXUIElement] {
    (attribute(element, "AXChildren") as? [AXUIElement]) ?? []
}
let root = AXUIElementCreateApplication(dock.processIdentifier)
var tiles = 0
var position = 0
for list in children(root) {
    for item in children(list) {
        position += 1
        guard attribute(item, "AXSubrole") as? String == "AXApplicationDockItem" else { continue }
        let title = attribute(item, "AXTitle") as? String ?? ""
        guard title.localizedCaseInsensitiveContains(wanted) else { continue }
        tiles += 1
        let running = attribute(item, "AXIsApplicationRunning") as? Bool
        let url = (attribute(item, "AXURL") as? URL)?.path ?? "-"
        print("DOCK_TILE position=\(position) title=\(title) running=\(running.map(String.init) ?? "-") url=\(url)")
    }
}
print("DOCK_TILES \(wanted)=\(tiles) of \(position) items")

// The pinned entries as the Dock last saved them.
let export = Process()
export.executableURL = URL(fileURLWithPath: "/usr/bin/defaults")
export.arguments = ["export", "com.apple.dock", "-"]
let pipe = Pipe()
export.standardOutput = pipe
try? export.run()
let data = pipe.fileHandleForReading.readDataToEndOfFile()
export.waitUntilExit()
if let plist = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
   let pinned = plist["persistent-apps"] as? [[String: Any]] {
    for entry in pinned {
        guard let tile = entry["tile-data"] as? [String: Any],
              let file = tile["file-data"] as? [String: Any],
              let path = file["_CFURLString"] as? String, path.localizedCaseInsensitiveContains(wanted) else { continue }
        var note = "no bookmark saved"
        if let book = tile["book"] as? Data {
            var stale = false
            if let resolved = try? URL(resolvingBookmarkData: book, options: [.withoutUI, .withoutMounting], bookmarkDataIsStale: &stale) {
                note = "bookmark -> \(resolved.path) stale=\(stale)"
            } else {
                note = "bookmark does not resolve"
            }
        }
        print("DOCK_PINNED \(path) \(note)")
    }
}
