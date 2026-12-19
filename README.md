# ![Waftmail — The fast, quiet email client.](docs/assets/waftmail-banner-en.webp)

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">Bring your accounts into one desktop app. Find a message, follow the conversation, and get back to writing.</p>

<p align="center">
  <a href="#download-and-connect"><strong>Download and connect</strong></a> ·
  <a href="#run-from-source">Run from source</a> ·
  <a href="#contributing">Contributing</a>
</p>

## Native GPUI desktop client

Starting with [v0.5.0](https://github.com/peng2132/WaftMail/releases/tag/v0.5.0), the released desktop client has been rewritten in Rust with [GPUI](https://www.gpui.rs/). The inbox, message reader, compose window, settings, menus, and platform shell are drawn by the native client in [`native/`](native/).

The clearest measured improvement is memory use. On the same Mac, using the same synthetic mailbox and continuously reading 1,000 messages, three runs gave a median total memory footprint of **231 MB** for the GPUI build versus **622 MB** for the Tauri build, about **63% lower** in that workload. Results vary with the computer and mail content.

## Everyday email

- **Find a message** with local search across subjects and message bodies. Browse mail by account, folder, or conversation.
- **Pick up where you left off** with saved drafts. Check who will receive a reply and carry original attachments when forwarding.
- **Check unfamiliar mail** with notices about senders, suspicious links, and tracking pixels.
- **Translate a message or polish a draft** with the translation service or AI model you configure.
- **Use a local agent on macOS** to search one authorized mailbox and optionally save reply drafts. [Agent CLI guide](docs/agent-cli.md#english)

## Download and connect

Download an installer from [GitHub Releases](https://github.com/peng2132/WaftMail/releases) or [run from source](#run-from-source). The installed app appears as **Waft**.

| Platform | Installer |
| --- | --- |
| Apple silicon Mac | Download `*_aarch64.dmg`, open it, and drag Waft to Applications. |
| Intel Mac | Download `*_x64.dmg`, open it, and drag Waft to Applications. |
| Windows x64 | Download `*_x64-setup.exe`. See the release notes for its signing status. |
| Linux x64 | Install the `.deb` on compatible Ubuntu or Debian systems, or make the `.AppImage` executable and run it. |

- **Gmail**. In Waft, choose **Add account → Gmail**. [Turn on Google 2-Step Verification](https://myaccount.google.com/signinoptions/two-step-verification), then [create an app password](https://myaccount.google.com/apppasswords) named `Waft`. Enter your Gmail address and the generated 16-character password. Some work or school accounts and accounts with Advanced Protection may not offer app passwords. [Google app password help](https://support.google.com/accounts/answer/185833)
- **Outlook**. Choose **Outlook → Continue with Microsoft** to authorize Waft in your browser. Work or school accounts may require administrator approval.
- **Other providers**. Use IMAP or POP3 for incoming mail and SMTP for outgoing mail. Enter an app password if your provider requires one.

Signing in on Linux requires a desktop Secret Service such as GNOME Keyring.

## Data and privacy

Waftmail stores its mail index and drafts in a local database. The operating system protects account credentials and service keys. Mail sync connects directly to your email provider. When you enable translation or AI features, those requests go to the service you configured.

## Run from source

Install Node.js 26.13.1, pnpm 10.32.0, and [rustup](https://rustup.rs/). The repository pins Rust in [`rust-toolchain.toml`](rust-toolchain.toml). macOS requires the Xcode Command Line Tools. Windows x64 requires MSVC, the Windows SDK, and the WebView2 Runtime. Linux requires WebKitGTK 4.1 and the D-Bus development library (`libdbus-1-dev` on Ubuntu and Debian). See the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for platform setup.

```sh
git clone https://github.com/peng2132/WaftMail.git
cd WaftMail
pnpm install --frozen-lockfile
pnpm tauri dev
```

## Contributing

Bug reports and ideas are welcome in [Issues](https://github.com/peng2132/WaftMail/issues). Before making changes, read the [contribution guide](CONTRIBUTING.md), [AI development rules (Chinese)](AGENTS.md), and [testing requirements (Chinese)](docs/testing.md).

Report vulnerabilities privately as described in the [security policy](SECURITY.md). The [documentation index](docs/README.md) links to testing, releases, and desktop updates.

Waftmail is licensed under the [Apache License 2.0](LICENSE).

## Community

- [LINUX DO](https://linux.do/): Share your experience, report issues, and suggest improvements.
