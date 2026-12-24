#if DEBUG
import SwiftUI

/// Opens one state of the pages about mailboxes, for a picture or a test. What is typed on the
/// way there is filled in by `AddMailboxModel.show` and `BackupModel.show`.
enum AccountScenes {
    static func show(_ name: String, in app: AppModel) async -> Bool {
        switch name {
        case "welcome":
            for account in app.accounts { try? await app.core.removeAccount(account.id) }
            await app.reload()
        case "add", "add-search", "add-other", "add-signin", "conn", "conn-done": app.router.present(.addMailbox(.providers))
        case "add-form": app.router.present(.addMailbox(.provider(.qq)))
        case "add-web": app.router.present(.addMailbox(.provider(.outlook)))
        case "fix": app.router.present(.fixAccount(id: "qq"))
        case "fix-web": app.router.present(.fixAccount(id: "work"))
        case "acctset", "acctset-review": app.router.path = [.settings(.root), .settings(.account(id: "qq"))]
        case "acctset-web": app.router.path = [.settings(.root), .settings(.account(id: "work"))]
        case "backup":
            app.router.path = [.settings(.root), .settings(.backup)]
            try? await connectDrive(app.core)
        case "backup-start", "backup-form", "backup-conflict", "backup-certificate", "backup-network":
            app.router.path = [.settings(.root), .settings(.backup)]
        default: return false
        }
        return true
    }

    /// The set-up of the mailboxes is on the drive, and so is the login of one of them.
    private static func connectDrive(_ core: CoreClient) async throws {
        let preview = try await core.previewWebDav(WebDavForm.sample.setup(trusting: nil))
        try await core.confirmWebDav(token: preview.token, choices: [:])
        guard let token = try await core.prepareWebDavPasswords(["me"], recoveryKey: nil).token else { return }
        try await core.confirmWebDavPasswords(token: token)
    }
}
#endif
