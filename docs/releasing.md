# 桌面发版手册

[文档索引](README.md) · [测试与验收](testing.md) · [应用内更新](automatic-updates.md)

正式发布使用 `Desktop release`。它为 Apple 芯片和 Intel 芯片 Mac、Windows x64 和 Linux x64 构建安装包，核对 Release 草稿中的安装和更新附件后自动公开。`Package macOS` 可在 `main` 单独生成两种架构的签名、公证 DMG 供验收，产物通过 Actions Artifacts 下载。[正式发版工作流](../.github/workflows/release.yml) · [macOS 单独打包](../.github/workflows/macos-package.yml)

## 版本与标签

- 使用 `v主版本.次版本.修订号`，例如 `v0.1.1`。同步更新 `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 和 `src-tauri/Cargo.lock` 中 `waftmail` 的版本。
- 在候选提交加入[版本更新说明](releases/README.md)文件 `docs/releases/v<版本>.md`，写明用户可见的新增、改进和修复。工作流将中英文列表和下载说明用于 Release 正文，并把中文更新列表写入应用内更新清单。补发草稿时使用同一份正文。
- 候选提交必须已进入 `main`，并由该提交推送触发的 `CI / verify` 通过后才会公开。发版工作流可以在这次 CI 还在运行时启动：安装包与 CI 同时构建，`CI on main` 任务等到 CI 通过才放行公开。正式发版授权在运行工作流或推送标签前确认。
- 一次发一个正式版本。启动前按版本号三段数值确认候选版本高于已公开的最高正式版。发布任务串行执行，在公开前再次核对最高版本，合格后将新版本设为 `Latest`。
- 已公开版本的标签与安装包作为发布记录保留。代码、签名配置或安装包内容有修订时，用更高版本重新走构建和验收。

## GitHub 的一次性设置

- 在 **Actions** 确认 `verify` 已成功运行。它汇总 macOS、Windows 和 Linux 的原生检查。在 **Settings → Rules → Rulesets** 为 `main` 要求通过 PR 合并、禁止强推与删除，并设置必过检查 `verify`。有独立审阅人时再设置最低审批人数。
- 在 **Settings → Environments** 配置 `macos-release`、`windows-release` 和 `linux-release`，允许 `main` 与发布标签 `v*`。签名凭据放在对应发布环境，公开 PR 的 CI 使用只读仓库权限和测试配置。
- 在 **Settings → Advanced Security** 启用 **Private vulnerability reporting**，使 [安全政策](../SECURITY.md) 中的私密报告入口可用。

## 签名与登录配置

macOS 使用开发者团队的 **Developer ID Application** 证书，并导出包含私钥的 `.p12`。签名和公证凭据放入 `macos-release` 环境的 secrets。证书导出和公证账户配置见 [Tauri macOS 签名文档](https://v2.tauri.app/distribute/sign/macos/)。

macOS 打包使用 Xcode 26 或更新版本编译 `Waft.icon`。DMG 和更新归档都必须包含 `Assets.car` 和供旧系统使用的 `icon.icns`。

| 环境 secret | 内容 |
| --- | --- |
| `APPLE_CERTIFICATE` | Developer ID Application 证书和私钥导出的 `.p12`，以 Base64 编码 |
| `APPLE_CERTIFICATE_PASSWORD` | 导出 `.p12` 时设置的密码 |
| `APPLE_SIGNING_IDENTITY` | 证书在钥匙串中的签名身份名称 |
| `APPLE_ID` | 公证使用的 Apple 账户 |
| `APPLE_PASSWORD` | 该账户的 App 专用密码 |
| `APPLE_TEAM_ID` | Apple Developer Team ID |

在仓库的 Actions **Variables** 中配置 `WAFT_UPDATER_PUBLIC_KEY`，使用 Tauri 生成的公钥内容。在 `macos-release` 和 `windows-release` 的 **Secrets** 配置同一把 `TAURI_SIGNING_PRIVATE_KEY`，以及使用私钥密码时的 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。正式构建从这组配置启用两平台的签名更新包，发布任务使用公钥验证签名绑定的版本与文件字节。生产私钥由维护者保管和备份。[Tauri 更新签名](https://v2.tauri.app/plugin/updater/#signing-updates)

Windows 当前发布未做 Authenticode 签名的 x64 NSIS 安装包。验收时用 `Get-AuthenticodeSignature -LiteralPath .\Waft_0.1.1_x64-setup.exe` 检查实际状态，文件名用对应发布版本。接入 Authenticode 后分别验证应用和安装包，并同步更新发布说明。[Tauri Windows 签名文档](https://v2.tauri.app/distribute/sign/windows/)

新添加的 Gmail 账号使用 Google 应用专用密码，通过 IMAP/SMTP 连接。发布构建无需设置 Google OAuth 客户端变量。Gmail 添加界面和中英文 README 提供了开启两步验证和创建应用专用密码的入口。

官方包的 Outlook 登录使用 Waft 自己的 Microsoft Entra **移动和桌面应用程序**注册。在 Entra 中选择支持任意组织目录和个人 Microsoft 账户，添加回调 `http://localhost/oauth/callback`。Waft 在授权时使用动态端口。配置 Microsoft Graph 的委托权限 `User.Read`、`Mail.ReadWrite` 和 `Mail.Send`，将 Application (client) ID 写入仓库的 Actions 变量 `WAFT_OUTLOOK_CLIENT_ID`，供三平台打包使用。Waft 使用 PKCE 和用户逐一授权。[Microsoft 应用注册](https://learn.microsoft.com/en-us/graph/auth-register-app-v2) · [Microsoft 回调地址规则](https://learn.microsoft.com/en-us/entra/identity-platform/reply-url)

## 执行正式发布

1. 在 GitHub Actions 从 `main` 运行 **Desktop release**，常规发版将 `resume_run` 留空。工作流从项目版本确定标签并在发布时创建。也可给通过检查的候选提交推送相同版本的标签。
2. 查看各平台任务的结果。macOS 验证 DMG 布局和公证票据，并从更新归档中核验 `.app` 的签名、Team ID、票据和架构。Windows 验证 NSIS 安装、启动、数据库创建和卸载。Linux 验证 DEB 的安装和卸载以及 DEB、AppImage 在虚拟显示器中的启动。
3. 工作流先验签，再把五个安装包、两个 macOS 更新归档、三个更新目标的签名、`latest.json`、`SHA256SUMS.txt` 和 `LICENSE` 上传到同一 Release。核对附件名称后公开，并从公开的 `Latest` 下载清单复查。
4. 从 Release 重新下载安装包与更新附件，核对标签、更新说明和实际签名状态。在附件所在目录用 `shasum -a 256 -c SHA256SUMS.txt` 比对校验值。Windows 可用 `Get-FileHash -Algorithm SHA256 -LiteralPath .\Waft_0.1.1_x64-setup.exe` 核对指定版本的安装包。按[发布候选验收](testing.md#发布候选验收)记录平台实测。

5. 用正式版的提交构建并部署官网。在两个域名核对五个安装包直链与同一个 GitHub Release 一致，并模拟发布接口不可用，核对下载入口仍可打开最新正式版。[官网下载与部署](../web/README.md#下载与发版)

发布说明记录用户能感知的变更、安装包适用的系统与架构、签名状态，以及需要用户操作的迁移步骤。验收记录附版本、提交、Actions 运行记录和实际覆盖。

## 重试与修订

公开版本的文案勘误可直接编辑 Release 正文。同步更新仓库内的对应版本说明，保留该版本原有的标签、安装包、签名和校验值。涉及应用或安装包内容的修订使用新标签。

| 情况 | 处理 |
| --- | --- |
| 构建、平台检查或公证出现临时失败 | 在同一候选提交重跑对应任务。若要改代码，先让新提交通过 `main` 的 CI，并按版本与标签规则发版。 |
| 发版构建期间 `main` 的 CI 失败 | 重跑失败的 CI 任务。十分钟内重跑时，发版运行继续等待并在通过后公开。超过后 `CI on main` 失败且不公开：等 CI 通过，再由 `main` 运行 **Desktop release** 并在 `resume_run` 填入这次发版的运行 ID，公开已构建并验收的安装包。 |
| 全部构建目标已成功，上传或公开失败 | Actions 产物保留 1 天。到期前可由 `main` 再次运行 **Desktop release**，在 `resume_run` 填入本仓库由 `main` 发起且已完成的发版运行 ID。工作流会核对来源、候选源码和构建结果。到期后重新打包。 |
| 存在同标签 Release | 工作流只能补齐自身创建并带标记的草稿。维护者先核对该标签是否仍对应候选提交。公开后的修订走更高版本。 |
| 发布后发现回归 | 记录受影响的平台、版本和数据兼容性，保留已验证的安装包，按更高版本发修订。应用内更新启用后，按[更新恢复策略](automatic-updates.md#恢复与密钥管理)处理更新入口。 |
