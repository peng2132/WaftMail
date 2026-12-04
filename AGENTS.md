# WaftMail AI 开发规则

## 开工前

- 先运行 `git status --short`，再读涉及的调用路径和现有测试。已有工作区改动由原作者保留。
- 把任务写成可检查的行为。修复问题时，优先用合成数据复现，然后做最小修复并运行对应回归。
- 提交、推送、合并、正式发布及使用真实账号发送测试邮件前，确认已有任务授权。

## 按改动找入口

| 改动范围 | 先看的代码和规则 |
| --- | --- |
| 窗口、邮箱列表、阅读和写信界面 | `src/components/`、`src/hooks/`、`src/lib/tauri.ts`，以及 [UI 验收](docs/testing.md#按改动范围验收) |
| 邮件同步、发送、回复、转发和附件 | `src-tauri/src/mail/`、`src-tauri/src/commands.rs`、`src-tauri/src/reliability_tests.rs` |
| 邮件安全、渲染和外部链接 | `src-tauri/src/security.rs`、`src-tauri/src/privacy.rs`、`src/lib/` |
| 邮箱登录、模型和翻译密钥 | `src-tauri/src/credentials.rs`、`src-tauri/src/credentials/windows_store.rs`、`src-tauri/src/mail/oauth.rs` |
| 数据库、索引和升级 | `src-tauri/src/db/`、`src-tauri/src/reliability_tests.rs` |
| CI、签名和安装包 | `.github/workflows/`、`src-tauri/tauri.conf.json`、[发版流程](docs/releasing.md) |
| 应用内更新 | `src/hooks/useDesktopUpdater.ts`、`src-tauri/src/desktop_update.rs`、[自动更新与验收](docs/automatic-updates.md) |

## 发版与更新

- 发版前读[发版手册](docs/releasing.md)和[发布候选验收](docs/testing.md#发布候选验收)。只有本次任务明确授权正式发版时，才推正式标签或运行 `Desktop release`。发布触发后会自动公开完整 Release。
- 将四处项目版本与 `v主版本.次版本.修订号` 对齐，候选必须高于所有已公开的正式版本，并且对应 `main` 上由推送触发的成功 CI。每个版本按[模板](docs/releases/README.md)写中英文用户更新说明，逐条写实际新增、改进和修复。GitHub Release 和侧栏使用该文件，PR 摘要、贡献者名单和提交对比留在开发记录。
- 正式发布由同一任务核对四个安装包、两平台更新签名和 `latest.json` 后推进 `Latest`。保持既有发布密钥的信任连续性。已公开版本的修订使用更高版本号。
- 分别记录 macOS、Windows 实际安装并从旧版进入应用内更新的结果。使用测试公钥、隔离邮箱数据和测试入口验收。预发布测试及失败恢复按[自动更新文档](docs/automatic-updates.md#实施与验收)执行。

## 邮件与本地数据

- 凭据通过 `credentials` 模块保存。macOS 使用钥匙串，Windows 邮箱凭据由当前用户的 DPAPI 加密，AI 和翻译密钥使用 Windows 凭据管理器。Linux 通过桌面 Secret Service 存取凭据。保持已有平台凭据的读取兼容。
- 使用合成邮箱、虚构附件和隔离的应用数据测试。提交、日志、截图和公开报告里只使用脱敏材料。
- 同步和迁移改动保留旧版邮件、草稿和索引，验证中断、失败和重试。发送相关改动核对最终账号、收件人与附件，并测试失败或结果未知时的重试行为。
- UI 更改沿用现有组件和命令边界，跨平台交互分别核对窗口、键盘和路径行为。

## Release 说明

- 每个版本按[模板](docs/releases/README.md)提供中英文用户说明，逐条写实际新增、改进和修复。使用工作流读入该文件生成正文。PR 摘要、贡献者名单和提交对比留在开发记录。

## 完成前

1. 按 [测试要求](docs/testing.md) 选择本次触发的检查。前端运行 `pnpm build`，Rust 运行 `cargo test --locked --manifest-path src-tauri/Cargo.toml`。本机有专用构建与存储入口时遵循该机器的规则。
2. 已动的路径用针对性场景复测。改到安装或启动流程时，验证构建产物安装后的入口。变更导致的失败在本次修复，保留回归用例、断言和必过检查。
3. 在交付说明里记录实际运行的命令、平台、结果和缺失覆盖。分别标记交叉编译、模拟、CI 和安装后验证的结果。每个平台单独判断是否完成验收。
