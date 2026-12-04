# WaftMail Agent CLI

## 在 Mac 上接入

1. 打开 Waft 的「设置 → Agent 访问」，选择一个已添加的邮箱，再打开「允许本机 Agent 访问」。
2. 如果想让 Agent 拟回信，打开「允许保存回复草稿」。点击「复制接入说明」，粘贴到能在同一台 Mac、同一系统用户下执行命令的 Agent。
3. 在 Agent 里直接说「帮我在 Waft 查一下最近的报价邮件」。由 Agent 执行下列命令。启动路径以「复制接入说明」里的路径为准。

窗口隐藏时，只要 Waft 仍在运行，命令就能用。关闭「允许本机 Agent 访问」即可收回授权。

## English

1. Open **Settings → Agent Access** in Waft on macOS. Choose a mailbox and enable **Allow local Agent access**.
2. Optionally enable **Allow saving reply drafts**. Copy the connection instructions and paste them into an agent that can execute commands on the same Mac as your macOS user.
3. Ask the agent to find an email in Waft. Use the executable path in the copied instructions if Waft is installed in a different location.

Waft must be running, including when its window is hidden. Turn off **Allow local Agent access** to revoke the connection.

## 命令示例 / Examples

```sh
WAFT_BIN="/Applications/Waft.app/Contents/MacOS/Waft"
"$WAFT_BIN" agent --help
"$WAFT_BIN" agent accounts
"$WAFT_BIN" agent list --unread --limit 20
"$WAFT_BIN" agent search "报价" --limit 10
"$WAFT_BIN" agent read "MESSAGE_ID"
printf '%s\n' '收到，谢谢。' | "$WAFT_BIN" agent draft reply "MESSAGE_ID"
"$WAFT_BIN" agent draft show "DRAFT_ID"
printf '%s\n' '收到，我明天回复。' | "$WAFT_BIN" agent draft update "DRAFT_ID" --revision "REVISION"
"$WAFT_BIN" agent draft open "DRAFT_ID"
```

- 命令返回版本化 JSON。成功时 `ok` 为 `true`，结果在 `data` 中。失败时退出码非零，原因在 `error.code` 和 `error.message` 中。
- `list` 浏览收件箱，使用 `nextCursor` 和 `--before` 继续翻页。`search` 查本地索引，可以根据 `lastSyncedAt` 判断数据时间，并在 `hasMore` 为 `true` 时缩小搜索范围。`read` 返回纯文本，使用 `nextOffset` 和 `--offset` 继续读正文。
- `draft reply` 根据原信确定发件账号和回复地址。相同邮件与正文会复用仍可编辑的草稿。`draft update` 使用 `draft show` 或写入回执给出的 `revision`，以保护在桌面端做的编辑。打开草稿后在 Waft 的写信窗口审阅和发送。

Responses are versioned JSON. Use the last sync timestamp to interpret local results and the returned cursor or offset to continue reading. Draft commands take UTF-8 reply text on standard input. Review and send the saved draft in Waft.
