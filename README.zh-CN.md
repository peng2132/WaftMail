# ![Waftmail —— 极速、安静的现代邮箱客户端。](docs/assets/waftmail-banner.webp)

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">把多个邮箱放在一个桌面客户端里，查邮件、读会话、回信都顺手。</p>

<p align="center">
  <a href="#下载与登录"><strong>下载与登录</strong></a> ·
  <a href="#从源码运行">从源码运行</a> ·
  <a href="#参与贡献">参与贡献</a>
</p>

## GPUI 原生桌面客户端

从 [v0.5.0](https://github.com/peng2132/WaftMail/releases/tag/v0.5.0) 开始，发布版桌面客户端已经使用 Rust 和 [GPUI](https://www.gpui.rs/) 重写。收件箱、邮件阅读器、写信窗口、设置、菜单和平台窗口都由 [`native/`](native/) 下的原生客户端绘制。

目前最明确的性能提升体现在内存占用上。在同一台 Mac 上使用同一个合成邮箱连续阅读 1,000 封邮件，分别测试 3 次后，GPUI 版总内存占用中位数为 **231 MB**，Tauri 版为 **622 MB**，按这组工作负载计算约降低 **63%**。实际结果会随设备和邮件内容变化。

## 日常邮件

- **找邮件**时，可以在本机搜索主题和正文，也可以按账号、文件夹或会话翻阅。
- **写信和回信**时，可以保存草稿、核对回复对象，转发时带上原邮件的附件。
- **读到陌生邮件**时，可以查看发件人、可疑链接和跟踪像素的提示，再决定如何处理。
- **遇到外文或想润色草稿**时，可以按需配置翻译服务或 AI 模型。
- **在 Mac 上让本机 Agent 查邮件**，可以在设置中授权一个邮箱，并选择是否允许保存回复草稿。 [Agent CLI 使用说明](docs/agent-cli.md)

## 下载与登录

可从 [GitHub Releases](https://github.com/peng2132/WaftMail/releases) 下载安装包，也可[从源码运行](#从源码运行)。安装后的应用名为 **Waft**。

| 平台 | 安装包 |
| --- | --- |
| Apple 芯片 Mac | 下载 `*_aarch64.dmg`，打开后将 Waft 拖入「应用程序」。 |
| Intel 芯片 Mac | 下载 `*_x64.dmg`，打开后将 Waft 拖入「应用程序」。 |
| Windows x64 | 下载 `*_x64-setup.exe`。发布说明会标明签名状态。 |
| Linux x64 | Ubuntu 或 Debian 用户可安装 `.deb`，也可为 `.AppImage` 添加执行权限后运行。 |

- **Gmail**。在 Waft 里选择「添加邮箱 → Gmail」。先[开启 Google 两步验证](https://myaccount.google.com/signinoptions/two-step-verification)，再[创建应用专用密码](https://myaccount.google.com/apppasswords)，应用名称填 `Waft`。回到 Waft，填入邮箱地址和生成的 16 位密码。部分工作或学校账号，以及启用了高级保护的账号，可能无法创建应用专用密码。 [Google 应用专用密码帮助](https://support.google.com/accounts/answer/185833?hl=zh-Hans)
- **Outlook**。选择「Outlook → 继续使用 Microsoft 登录」，在浏览器完成授权。工作或学校账号可能需要管理员批准。
- **其他邮箱**。用 IMAP 或 POP3 收信，用 SMTP 发信。按服务商要求填写服务器配置和应用专用密码。

Linux 登录需要桌面会话提供可用的 Secret Service，例如 GNOME Keyring。

## 数据与隐私

邮件索引和草稿保存在本机数据库，邮箱凭据与服务密钥由系统加密保护。邮件同步直连对应邮箱服务商。开启翻译或 AI 功能时，相关请求会交给你配置的服务处理。

## 从源码运行

需要 Node.js 26.13.1、pnpm 10.32.0 和 [rustup](https://rustup.rs/)。Rust 工具链由 [`rust-toolchain.toml`](rust-toolchain.toml) 指定。macOS 需要 Xcode 命令行工具，Windows x64 需要 MSVC、Windows SDK 和 WebView2 Runtime。Linux 需要 WebKitGTK 4.1 和 D-Bus 开发库（Ubuntu 或 Debian 上为 `libdbus-1-dev`）。安装说明见 [Tauri 开发环境](https://v2.tauri.app/start/prerequisites/)。

```sh
git clone https://github.com/peng2132/WaftMail.git
cd WaftMail
pnpm install --frozen-lockfile
pnpm tauri dev
```

## 参与贡献

欢迎在 [Issues](https://github.com/peng2132/WaftMail/issues) 报告问题或提出建议。准备改代码时，请查看[贡献指南](CONTRIBUTING.zh-CN.md)、[AI 开发规则](AGENTS.md)和[测试要求](docs/testing.md)。

安全问题请按[安全政策](SECURITY.zh-CN.md)私下报告。测试、发版和应用内更新见[文档索引](docs/README.md)。

项目代码采用 [Apache License 2.0](LICENSE)。

## 社区

- [LINUX DO](https://linux.do/)：交流使用经验、反馈问题与建议。
