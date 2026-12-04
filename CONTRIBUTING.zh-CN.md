# 贡献指南

[English](CONTRIBUTING.md) · 简体中文

欢迎报告问题、完善文档和提交代码。开发环境与运行方式见 [README](README.zh-CN.md)。邮箱、数据库和凭据相关改动遵循 [项目协作规则](AGENTS.md)。

## 报告问题

在 [Issues](https://github.com/peng2132/WaftMail/issues) 说明 WaftMail 版本、系统版本与架构、邮箱类型、重现步骤及预期结果。用示例地址和虚构邮件替换个人内容。安全问题通过 [私密渠道](SECURITY.zh-CN.md) 报告。

## 提交 Pull Request

1. 从最新的 `main` 建分支，或先 fork 仓库。每个 PR 围绕一个问题或功能。
2. 根据 [测试要求](docs/testing.md) 运行受影响的检查，记录实际运行的平台、命令和结果。
3. 在 PR 写明行为变化、验证结果及已知风险。界面改动附脱敏截图或录屏。数据迁移改动说明兼容性和恢复方式。
4. 根据 CI 和审阅反馈调整改动。分支合并以 GitHub 上的 `verify` 检查和仓库规则为准。

贡献适用仓库的 [Apache License 2.0](LICENSE)。提交前确认有权贡献相关代码、素材和文档。
