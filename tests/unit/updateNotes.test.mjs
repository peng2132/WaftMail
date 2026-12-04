import assert from "node:assert/strict";
import test from "node:test";
import { updateNotePoints } from "../../src/lib/updateNotes.ts";

test("each change of the release notes becomes one point without its list mark", () => {
  const notes = [
    "- 新邮件到得更快。",
    "- 打开邮件更快。再次打开看过的邮件不再重新处理正文。",
    "* Outlook 邮箱先同步收件箱。",
    "• 写信时输入更顺。",
  ].join("\n");
  assert.deepEqual(updateNotePoints(notes), [
    "新邮件到得更快。",
    "打开邮件更快。再次打开看过的邮件不再重新处理正文。",
    "Outlook 邮箱先同步收件箱。",
    "写信时输入更顺。",
  ]);
});

test("a line that continues a point stays with it", () => {
  assert.deepEqual(
    updateNotePoints("- 修复首次打开后没有新手引导的问题：\n  现在回到邮箱界面就开始引导。\n- 第二项"),
    ["修复首次打开后没有新手引导的问题：现在回到邮箱界面就开始引导。", "第二项"]
  );
  // Latin text is joined with a space, as a line break in a sentence reads.
  assert.deepEqual(
    updateNotePoints("- New mail arrives\n  sooner.\n- Second"),
    ["New mail arrives sooner.", "Second"]
  );
});

test("headings, blank lines and Windows line endings do not become points", () => {
  const notes = "## 更新内容\r\n\r\n- 第一项\r\n\r\n- 第二项\r\n\r\n";
  assert.deepEqual(updateNotePoints(notes), ["第一项", "第二项"]);
});

test("numbered lists and plain paragraphs are kept", () => {
  assert.deepEqual(updateNotePoints("1. 第一项\n2) 第二项\n3、第三项"), ["第一项", "第二项", "第三项"]);
  assert.deepEqual(
    updateNotePoints("这一版主要修复问题。\n\n另外更新了翻译。"),
    ["这一版主要修复问题。", "另外更新了翻译。"]
  );
  // A hyphen inside the text is not a list mark.
  assert.deepEqual(updateNotePoints("- 支持 IMAP-IDLE 推送\n- 1 - 2 项"), ["支持 IMAP-IDLE 推送", "1 - 2 项"]);
});

test("missing or empty notes give no points", () => {
  for (const notes of [undefined, null, "", "  \n \n", "- \n-  "]) {
    assert.deepEqual(updateNotePoints(notes), [], JSON.stringify(notes));
  }
});

test("nothing of the text is lost or reordered", () => {
  const notes = "- 甲\n- 乙\n继续\n\n丙\n- 丁";
  assert.deepEqual(updateNotePoints(notes), ["甲", "乙继续", "丙", "丁"]);
});
