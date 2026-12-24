import Observation
import SwiftUI

/// What a list of conversations shows. Which mailbox it covers is `AppModel.scope`, except for a
/// label, which belongs to one mailbox.
nonisolated struct MailList: Hashable, Sendable {
    var role: FolderRole
    /// For a label or a folder of the user's own.
    var folderId: String?

    static let inbox = MailList(role: .inbox)

    init(role: FolderRole, folderId: String? = nil) {
        self.role = role
        self.folderId = folderId
    }
}

/// A conversation to read.
nonisolated struct ThreadRef: Hashable, Sendable {
    var id: String
    /// The part of the conversation that is in the spam folder.
    var spam = false
    /// The message to open at, from a search result or a notification.
    var messageId: String?
    /// The conversations of the list it was opened from, for "previous" and "next".
    var order: [String] = []
}

nonisolated enum SettingsPage: Hashable, Sendable {
    case root, general, notifications, swipes, lock, reading, imageSenders, writing, translation
    case ai, aiReply, todos, contacts, backup, shortcuts, about
    case account(id: String)
}

/// A page pushed on top of the mailboxes page.
nonisolated enum Route: Hashable, Sendable {
    case list(MailList)
    case thread(ThreadRef)
    case search(query: String)
    case todos
    case settings(SettingsPage)
    /// Asking the AI about a passage of the letter beside it. Where there is no such place, a sheet.
    case ask(threadId: String, messageId: String?, quote: String)

    /// Other pages are opened from it. With room for two, it stands on the left and they on the right.
    var isList: Bool {
        switch self {
        case .list, .search, .todos, .settings(.root): true
        case .thread, .settings, .ask: false
        }
    }
}

/// What to write.
nonisolated enum Composition: Hashable, Sendable {
    /// A new message, filled in as far as it is known.
    case new(to: [String] = [], subject: String = "", text: String = "", from: String? = nil)
    /// Without a message id, the answer goes to the conversation's latest message. `text` is put
    /// above the quote.
    case reply(threadId: String, messageId: String? = nil, all: Bool = false, spam: Bool = false, text: String = "")
    case forward(threadId: String, messageId: String? = nil, spam: Bool = false)
    /// A reply the AI drafts first, with the wording chosen in the AI reply sheet.
    case aiReply(threadId: String, messageId: String? = nil, all: Bool = false, intent: AiReplyPreset, tone: AiReplyPreset?, instruction: String = "")
    /// A saved draft. `confirmUncertain`: the reader knows an earlier attempt to send it may
    /// have gone through.
    case draft(messageId: String, confirmUncertain: Bool = false)
    /// A message taken back before it went out.
    case restored(ComposeRequest)
}

nonisolated extension Composition {
    /// It belongs to a conversation, which is good to have in view meanwhile.
    var isAnswer: Bool {
        switch self {
        case .reply, .forward, .aiReply: true
        case .new, .draft, .restored: false
        }
    }
}

/// Where adding a mailbox starts.
nonisolated enum AddMailboxStart: Hashable, Sendable {
    case providers
    case provider(ProviderKind)
    /// Restoring the mailboxes of another device from its backup.
    case backup
}

nonisolated enum SheetRoute: Hashable, Sendable {
    case snooze([ThreadSummary])
    case move([ThreadSummary])
    /// The name and the colour of a folder.
    case folder(Folder)
    /// A new folder in a mailbox. `threads`: what the sheet for moving, below this one, wants to
    /// move; it goes into the folder as soon as that is there.
    case newFolder(accountId: String, name: String = "", threads: [ThreadSummary] = [])
    case security(MessageDetail)
    case ask(threadId: String, messageId: String?, quote: String)
    case aiReply(threadId: String, messageId: String?)
    case compose(Composition)
    case addMailbox(AddMailboxStart)
    case fixAccount(id: String)
    case releaseNotes
}

nonisolated enum CoverRoute: Hashable, Sendable {
    /// Going through the inbox one conversation at a time.
    case flow
    /// A message beside its translation. The conversation is one that is open.
    case bilingual(ThreadRef, messageId: String)
}

/// Where the user is, and the way anywhere else: pages push on `path`, sheets and covers stack
/// on top of each other.
@Observable final class Router {
    struct Presented: Identifiable, Equatable {
        enum Content: Hashable { case sheet(SheetRoute), cover(CoverRoute) }

        let id = UUID()
        var content: Content
    }

    /// A message put aside at the bottom of the lists while its writer looks something up.
    struct Docked: Identifiable {
        let id: UUID
        var title: String
        var detail: String
        var resume: () -> Void
        var close: () -> Void
    }

    /// The app opens in the inbox, one step in from the mailboxes page.
    var path: [Route] = [.list(.inbox)] {
        didSet {
            guard path != oldValue else { return }
            stopAsking()
            forget()
        }
    }
    /// There are two pages, as on an iPad or an open iPhone Duo: the lists stand on the left, what
    /// was opened from them on the right. Else each page covers the one before.
    var isSideBySide = false
    /// The mailboxes have a column of their own beside the lists.
    var hasSidebar = false
    /// A message is written on the right page, with the mail in view on the left one. Else on a sheet.
    var writesOnPage = false
    /// The AI is asked on the left page, beside the letter. Else on a sheet.
    var asksOnPage = false
    /// While a message is written, its page took the place of what was open. That is on the left now.
    private(set) var readsOnLeft = false
    /// The conversation on the screen. The reader may have gone on from the one it was opened with.
    var reading: String? {
        didSet {
            guard let reading, case .sheet(.ask(let asked, _, _))? = presented.first?.content, asked != reading else { return }
            stopAsking()
        }
    }
    var presented: [Presented] = [] { didSet { forget() } }
    var docked: [Docked] = []

    @ObservationIgnored private var memory: [Route: AnyObject] = [:]
    @ObservationIgnored private var sheetMemory: [SheetRoute: AnyObject] = [:]

    /// Opens a page, from another one if that is known: what that one had open makes room.
    func push(_ route: Route, from page: Route? = nil) {
        // Beside a message that is being written.
        if writing != nil { readsOnLeft = true }
        if let page, let at = path.lastIndex(of: page) { path.replaceSubrange((at + 1)..., with: [route]) } else { path.append(route) }
    }

    /// Closes a page, wherever it stands.
    func close(_ page: Route) {
        guard let at = path.lastIndex(of: page) else { return }
        if isSideBySide, page.isList { lists = lists.filter { $0 != page } } else { path.remove(at: at) }
    }

    /// Whether nothing covers a page that was opened.
    func isInView(_ page: Route) -> Bool { path.last == page || isSideBySide && (opened.last == page || left.last == page) }

    /// What a page knows, for as long as it is open. A window that changes its shape draws its
    /// pages anew, in other places; there they go on with this.
    func memory<Memory: AnyObject>(of page: Route, _ make: () -> Memory) -> Memory {
        if let known = memory[page] as? Memory { return known }
        let new = make()
        if path.contains(page) { memory[page] = new }
        return new
    }

    /// What a sheet knows, which can become a page and a sheet again.
    func memory<Memory: AnyObject>(of sheet: SheetRoute, _ make: () -> Memory) -> Memory {
        if let known = sheetMemory[sheet] as? Memory { return known }
        let new = make()
        if isPresented(sheet) { sheetMemory[sheet] = new }
        return new
    }

    func isPresented(_ sheet: SheetRoute) -> Bool { presented.contains { $0.content == .sheet(sheet) } }

    private func forget() {
        memory = memory.filter { path.contains($0.key) }
        sheetMemory = sheetMemory.filter { isPresented($0.key) }
    }

    func present(_ sheet: SheetRoute) {
        // Another passage of the letter takes the place of the one before.
        if case .ask = sheet { stopAsking() }
        presented.append(Presented(content: .sheet(sheet)))
    }

    func present(_ cover: CoverRoute) { presented.append(Presented(content: .cover(cover))) }

    func compose(_ composition: Composition) {
        // The one on the right page makes room, and waits at the bottom of the lists.
        if let onPage { presented.removeAll { $0.id == onPage.id } }
        readsOnLeft = composition.isAnswer
        present(.compose(composition))
    }

    /// Closes the topmost sheet or cover.
    func dismiss() { if !presented.isEmpty { presented.removeLast() } }

    /// Closes a sheet together with everything on it.
    func dismiss(_ sheet: SheetRoute) {
        if let level = presented.firstIndex(where: { $0.content == .sheet(sheet) }) { presented.removeSubrange(level...) }
    }

    /// A sheet has left the screen, with everything on it. One that only became a page beside the
    /// mail, as when a display unfolds, is still open.
    func sheetLeft(at level: Int) {
        guard level < presented.count, presented[level].id != onPage?.id else { return }
        presented.removeSubrange(level...)
    }

    func dismissAll() { presented.removeAll() }

    /// Goes to a page from anywhere, such as from a notification.
    func show(_ path: [Route]) {
        dismissAll()
        self.path = path
    }

    // MARK: Side by side

    /// The message that is written on the right page.
    var writing: Presented? {
        guard writesOnPage, let first = presented.first, case .sheet(.compose) = first.content else { return nil }
        return first
    }

    /// What is asked about the letter on the right, on the left page.
    var asking: Presented? {
        guard asksOnPage, let first = presented.first, case .sheet(.ask) = first.content else { return nil }
        return first
    }

    /// The first of the sheets, if it is a page beside the mail instead.
    var onPage: Presented? { writing ?? asking }

    /// The letter it was about is gone, or another one is asked about.
    private func stopAsking() {
        if case .sheet(.ask)? = presented.first?.content { presented.removeAll() }
    }

    /// What the left page shows, or the only one there is.
    var left: [Route] {
        get { showsAllOnLeft ? path : lists + question }
        set {
            guard !showsAllOnLeft else { return path = newValue }
            // Only going back closes it. While the display unfolds, there can still be the path of
            // the one page that was there before.
            if asking != nil, newValue == Array(lists.prefix(newValue.count)) { stopAsking() }
            lists = newValue.filter(\.isList)
        }
    }

    /// The page on top of the lists where the AI is asked.
    private var question: [Route] {
        guard case .sheet(.ask(let threadId, let messageId, let quote))? = asking?.content else { return [] }
        return [.ask(threadId: threadId, messageId: messageId, quote: quote)]
    }

    private var showsAllOnLeft: Bool { !isSideBySide || writing != nil && readsOnLeft }

    /// The lists of the path, one on top of the other.
    var lists: [Route] {
        get { path.filter(\.isList) }
        set {
            guard newValue != lists else { return }
            // Going back on the left does not take the letter from the right.
            let letter: [Route] = if case .thread? = opened.first { opened } else { [] }
            path = newValue + letter
        }
    }

    /// What stands beside the lists: what was opened from the topmost, or still from the one before.
    var opened: [Route] {
        get { Array(path[openedRange]) }
        set { path.replaceSubrange(openedRange, with: newValue) }
    }

    private var openedRange: Range<Int> {
        guard let end = path.lastIndex(where: { !$0.isList }) else { return path.endIndex..<path.endIndex }
        let start = path[..<end].lastIndex(where: \.isList).map { $0 + 1 } ?? 0
        return start..<(end + 1)
    }
}
