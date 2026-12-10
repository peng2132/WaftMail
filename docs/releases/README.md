# 版本更新说明

每次发版在这里添加与标签同名的 Markdown 文件，例如 `v0.4.5.md`。先列中文更新内容，再列对应的英文说明。每条写清用户会看到的新增、改进或修复。

从 v0.4.5 起，两种语言都按「新增」「改进」「修复」分组，顺序固定，没有内容的分组不写。两种语言的分组和每组的条数必须一致。应用内更新会把用户当前版本之后每个版本的这些条目合在一起，按分组展示，所以每条要能脱离上下文单独读懂。

```markdown
## 更新内容

### 新增

- 新增在设置中调整邮件正文字号的选项。

### 改进

- 打开长邮件更快。

### 修复

- 修复重启后部分草稿附件未显示的问题。

## What's new

### New

- Added a setting for adjusting the font size of email messages.

### Improved

- Long messages open faster.

### Fixed

- Fixed an issue that hid some draft attachments after restarting.
```

v0.4.4 及更早的版本是每种语言一个不分组的列表，保持原样。格式由 `python3 .github/scripts/release_notes.py --check-all docs/releases` 检查，CI 每次都会运行。

GitHub Release 正文使用该文件和[下载说明](downloads.md)。PR 标题、贡献者名单、提交对比链接和内部 CI 变更留在开发记录中。安装包类型或签名状态变化时，同步改下载说明。

[桌面发版流程](../releasing.md)
