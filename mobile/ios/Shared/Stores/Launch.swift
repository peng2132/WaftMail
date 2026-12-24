import Foundation

/// How the app was launched. Debug builds can open a fictional mailbox (`-demo`), go straight to
/// one state of a page (`-scene <name>`) and pick the appearance (`-theme dark`), for tests and
/// screenshots without anyone's mail.
nonisolated enum Launch {
    #if DEBUG
    static let isDemo = CommandLine.arguments.contains("-demo")
    static let scene = value(of: "-scene")
    static let theme = value(of: "-theme")
    /// The room the app takes on a large display, as in a window of its own.
    static let width = value(of: "-width").flatMap(Double.init).map { CGFloat($0) }

    private static func value(of name: String) -> String? {
        let arguments = CommandLine.arguments
        guard let at = arguments.firstIndex(of: name), at + 1 < arguments.count else { return nil }
        return arguments[at + 1]
    }
    #else
    static let isDemo = false
    #endif

    /// The demo keeps its choices apart, and starts afresh every time.
    static let defaults: UserDefaults = {
        guard isDemo, let demo = UserDefaults(suiteName: "demo") else { return .standard }
        demo.removePersistentDomain(forName: "demo")
        return demo
    }()

    /// The interface language, as the mail code names it.
    static var language: String {
        let code = Bundle.main.preferredLocalizations.first ?? "en"
        return code == "zh-Hans" ? "zh-CN" : code
    }

    static func coreOptions() throws -> CoreOptions {
        let files = FileManager.default
        let place = isDemo ? files.temporaryDirectory.appending(path: "Demo") : URL.applicationSupportDirectory.appending(path: "Waft")
        if isDemo { try? files.removeItem(at: place) }
        let saved = isDemo ? place.appending(path: "Files") : URL.documentsDirectory
        try files.createDirectory(at: place, withIntermediateDirectories: true)
        try files.createDirectory(at: saved, withIntermediateDirectories: true)
        return CoreOptions(
            dataDir: place.path(percentEncoded: false),
            filesDir: saved.path(percentEncoded: false),
            language: language,
            demo: isDemo,
            keychainService: isDemo ? nil : "app.waftmail.ios",
            backgroundSync: !isDemo
        )
    }
}

#if DEBUG
extension AppModel {
    /// The conversation of the fictional mailbox whose subject contains `words`, wherever it is.
    func sample(_ words: String) async -> ThreadSummary? {
        for role in [FolderRole.inbox, .snoozed, .drafts, .sent, .archive, .spam, .trash] {
            let threads = try? await core.threads(ThreadQuery(folderRole: role.rawValue))
            if let found = threads?.first(where: { $0.subject.contains(words) }) { return found }
        }
        return nil
    }
}
#endif
