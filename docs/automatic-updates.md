# macOS 与 Windows 自动更新

Waft 用 Tauri Updater 从同一仓库的 GitHub Release 获取更新。应用内更新支持 Apple 芯片 Mac 和 Windows x64，安装包矩阵还包含 Linux 的 DEB 和 AppImage。启用更新签名的正式安装包从带 Updater 的首个发布版本开始分发。[发版手册](releasing.md) · [公开版本 v0.1.1](https://github.com/peng2132/WaftMail/releases/tag/v0.1.1)

## 用户操作

1. 正式安装包在主窗就绪后延迟 5 秒检查，持续运行时每小时复查，不需要用户手动检查。「设置 → 关于」显示正在运行的版本，并提供「检查更新」。
2. 发现更高版本后，在左侧栏底部「添加邮箱」上方显示版本，同时后台下载。下载并验签通过后，点卡片上的「重启更新」或「更新内容」都会先打开更新说明：对话框按新功能、改进和修复列出当前版本之后每个版本的内容，跨多个版本更新时每条后面标出所属版本。看完在对话框里点「重启更新」安装，或点「稍后」收起到侧栏的更新图标。下载资源留在当前会话，退出后下次启动重新检查与下载。
3. 点击「重启更新」后，先核对稳定入口仍提供相同的更新文件和签名，然后保存打开的草稿。发信、账号变更或附件处理进行中时提示稍后。已撤回的下载会被清除，下载失败可重新下载或打开正式发布页。 macOS 上安装完成后，由一个辅助进程等当前实例完全退出，再用普通方式把已安装的应用打开到前台；旧实例还在运行时不启动第二个实例，否则固定在程序坞的图标旁边会多出一个图标。

客户端为 macOS 和 Windows 在 `src-tauri/src/lib.rs` 注册 Updater，在这两个平台的主窗 capability 授权实际使用的检查、下载和安装操作。设置页调用 Tauri 的 `check`、`download`、`install`，用同一份更新状态驱动入口与进度。macOS 安装成功后由 `restart_after_update` 在前台打开刚装好的应用并退出当前实例。Tauri 自带的重启入口用 `open -g` 在后台打开应用，新版本会藏在其他窗口后面，看起来像没有重新打开，只在前台打开失败时作为后备。Windows 调用安装前完成保存，安装进程接管退出和重启。[Tauri 更新与重启说明](https://v2.tauri.app/plugin/updater/#checking-for-updates)

## 安装包与平台差异

| 平台 | GitHub Release 首装包 | 更新清单键 | 应用内更新文件 |
| --- | --- | --- | --- |
| macOS Apple 芯片 | `Waft_<版本>_aarch64.dmg` | `darwin-aarch64` | `Waft.app.tar.gz` 和对应 `.sig` |
| macOS Intel 芯片 | `Waft_<版本>_x64.dmg` | `darwin-x86_64` | `Waft_x64.app.tar.gz` 和对应 `.sig` |
| Windows x64 | `Waft_<版本>_x64-setup.exe` | `windows-x86_64` | 复用同一 NSIS `-setup.exe` 和对应 `.sig` |

两个平台的发布构建通过专用配置开启 `bundle.createUpdaterArtifacts: true` 并传入公钥。PR CI 使用普通测试构建。项目锁定 Tauri CLI 2.12.6、Updater 2.14.1 和 Rust 1.95.0。[Tauri 更新产物](https://v2.tauri.app/plugin/updater/#building) · [Rust 工具链](../rust-toolchain.toml)

### macOS

- 正式包使用现有 Developer ID Application、Team ID 和应用标识 `app.waftmail.desktop`。`Waft.app` 先签名、公证、附票据，再被归档签署更新签名。构建任务分别检查应用归档和 DMG。[macOS 发布任务](../.github/workflows/release.yml) · [Tauri 的应用公证步骤](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.12.6/crates/tauri-bundler/src/bundle/macos/app.rs#L115-L149)
- 从最终归档解出应用，核对签名、Team ID、公证票据、架构和应用版本。测试真实安装位置的替换和重启。从 DMG 内运行或安装目录不可写时，提示先安装到「应用程序」或提供官方 DMG 入口。

### Windows

- 延续当前 NSIS 安装方式、应用标识和安装位置，采用 `passive` 更新模式显示安装进度。验证已有安装路径、WebView2、安装器语言选择和安装完成后的启动。Tauri 在启动安装器后会退出应用，UI 调用安装前要等草稿写入结束。[Windows 更新模式](https://v2.tauri.app/plugin/updater/#installmode-on-windows) · [Windows 退出行为](https://v2.tauri.app/plugin/updater/#checking-for-updates)
- 正式更新构建启用 Tauri 签名。锁定的 CLI 在测试构建传入 `--no-sign` 时会跳过 Updater 签名。正式 NSIS 的 Authenticode 状态写在发布说明里，分别验收 Tauri 签名、SmartScreen、UAC 和标准用户下的安装体验。[CLI 签名逻辑](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.12.6/crates/tauri-cli/src/bundle.rs#L237-L269) · [Windows 系统签名说明](https://v2.tauri.app/distribute/sign/windows/)

## GitHub Release 分发

稳定更新入口为 `https://github.com/peng2132/WaftMail/releases/latest/download/latest.json`。清单的 `version` 来自发布标签，`notes` 使用[版本更新说明](releases/README.md)的中文更新列表，供 0.4.5 之前的版本显示。`history` 是 Waft 自己加的字段：从 v0.4.5 起到本次版本的每个版本各一项（最多最近 40 个），内容是该版本中英文的「新增 / 改进 / 修复」条目；应用取其中高于当前版本的部分展示，清单里没有可用的 `history` 时退回显示 `notes`。各平台的 `url` 固定到同一版本的 `/releases/download/v<版本>/<文件名>`，`signature` 使用对应 `.sig` 的内容。[Tauri 静态清单格式](https://v2.tauri.app/plugin/updater/#static-json-file) · [GitHub 最新附件链接](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases)

1. **构建与签名。** 保留现有三平台矩阵和版本检查。macOS、Windows 构建任务使用同一把 Tauri 更新签名密钥，由各自的受保护发布环境注入 `TAURI_SIGNING_PRIVATE_KEY` 及使用密码时的 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。客户端内置对应公钥。选用支持 `requireSignedVersion` 的插件并开启它，让客户端同时核对签名绑定的版本和清单版本，延续默认的升版本判断。[Tauri 签名配置](https://v2.tauri.app/plugin/updater/#signing-updates) · [签名版本校验](https://github.com/tauri-apps/plugins-workspace/blob/updater-v2.14.1/plugins/updater/src/config.rs#L117-L135)
2. **统一生成清单。** 发布任务按平台目录收集附件，通过 Minisign 验证最终字节、公钥及签名内的版本与文件名。[汇总脚本](../.github/scripts/prepare-desktop-release.py)生成一份 `latest.json` 和 `SHA256SUMS.txt`。三个更新目标和所有安装附件完整后才公开草稿。使用 `resume_run` 时做同样的检查。
3. **按版本推进 Latest。** 正式发布串行执行，公开前检查候选高于已公开的最高稳定版。每个成为 `Latest` 的版本都带两个平台的清单。工作流公开后匿名下载稳定清单并核对内容，验收时在两平台走安装路径。[GitHub 发布接口](https://docs.github.com/en/rest/releases/releases#update-a-release)

## 实施与验收

| 顺序 | 验收标准 |
| --- | --- |
| 1. 打通打包 | 用两种原生 runner 产出预期文件。确认 macOS 更新归档内的应用已公证，Windows 的安装器可运行，两平台的 `.sig` 与客户端公钥和签名版本匹配。 |
| 2. 跑通完整更新 | 取两个连续版本，用独立的 HTTPS 测试清单和测试密钥，在 Apple 芯片 Mac、Windows 11 x64 分别从已安装的旧版更新。验证手动检查、后台下载、稍后、安装和重启后的版本。覆盖 Windows 的自定义安装目录，以及 Mac 的只读或权限不足路径。 |
| 3. 验证失败与数据保留 | 测试无新版、断网、404、缺平台配置、篡改文件、错误公钥、版本与签名不符、下载后撤回、安装中断和下次重试。用合成邮箱确认原用户的 macOS 钥匙串、Windows 加密凭据、草稿、缓存、设置、附件索引和待处理任务可继续使用，并验证发信和草稿写入结束后再安装。 |
| 4. 接通正式入口 | 用已通过验证的配置发第一个带 Updater 的正式版本。现有 `v0.1.1` 用户先覆盖安装这一版，之后可从应用内更新。用下一正式版本分别验收两平台从真实 GitHub 稳定入口升级。 |

稳定入口可能让用户跨过多个版本直接升级。涉及数据库迁移时，用支持范围内的旧版数据验证跳版本升级。CI 构建、原生安装升级和邮箱数据验证分别记录。安装测试使用独立系统测试用户和合成邮箱。涉及真实邮箱收发时按[测试与验收](testing.md#发布候选验收)的授权要求执行。

## 恢复与密钥管理

- 更新清单或安装包有问题时，停止推送故障版本。经维护者确认可将 `Latest` 指回包含有效清单的上一正式版。已经升级的用户走更高版本的热修。数据库回退另按迁移兼容性验证。
- 通过授权的发布环境管理更新私钥并保有加密离线备份。需要换公钥时，先验证仍信任旧密钥的客户端如何过渡。密钥丢失或旧密钥不再可信时，引导用户通过官方 Release 手动更新，并在发布说明中给出平台签名状态和校验方法。
