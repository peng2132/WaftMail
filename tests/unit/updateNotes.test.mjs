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

const history = [
  {
    version: "0.4.7",
    notes: {
      zh: { new: ["废纸篓里的邮件可以放回原处。"], fixed: ["修复草稿删不掉的问题。"] },
      en: { new: ["Mail in the Trash can be put back."], fixed: ["Fixed drafts that could not be deleted."] },
    },
  },
  {
    version: "0.4.6",
    notes: {
      zh: { improved: ["打开邮件更快。", "搜索更准。"], fixed: ["修复附件名乱码。"] },
      en: { improved: ["Mail opens sooner.", "Search is more accurate."], fixed: ["Fixed garbled attachment names."] },
    },
  },
  {
    version: "0.4.5",
    notes: { zh: { new: ["更新前先看更新内容。"] }, en: { new: ["See what changed before updating."] } },
  },
];

test("an update across several versions lists every missed version by kind, newest first", async () => {
  const { updateHistory } = await import("../../src/lib/updateNotes.ts");
  assert.deepEqual(updateHistory(history, "0.4.5", "0.4.7", "zh-CN"), {
    versions: ["0.4.7", "0.4.6"],
    groups: [
      { kind: "new", notes: [{ text: "废纸篓里的邮件可以放回原处。", version: "0.4.7" }] },
      { kind: "improved", notes: [
        { text: "打开邮件更快。", version: "0.4.6" },
        { text: "搜索更准。", version: "0.4.6" },
      ] },
      { kind: "fixed", notes: [
        { text: "修复草稿删不掉的问题。", version: "0.4.7" },
        { text: "修复附件名乱码。", version: "0.4.6" },
      ] },
    ],
  });
});

test("the history leaves out the installed version, older ones and anything newer than the offer", async () => {
  const { updateHistory } = await import("../../src/lib/updateNotes.ts");
  assert.deepEqual(updateHistory(history, "0.4.6", "0.4.7", "zh-Hant").versions, ["0.4.7"]);
  assert.deepEqual(updateHistory(history, "0.4.4", "0.4.6", "zh-CN").versions, ["0.4.6", "0.4.5"]);
  // 0.4.10 is newer than 0.4.9: versions compare as numbers, not as text.
  const later = [{ version: "0.4.10", notes: { zh: { fixed: ["甲"] } } }, { version: "0.4.9", notes: { zh: { fixed: ["乙"] } } }];
  assert.deepEqual(updateHistory(later, "0.4.9", "0.4.10", "zh-CN").versions, ["0.4.10"]);
  assert.deepEqual(updateHistory(later, "0.4.8", "0.4.10", "zh-CN").versions, ["0.4.10", "0.4.9"]);
});

test("the notes follow the interface language and fall back to the other one", async () => {
  const { updateHistory } = await import("../../src/lib/updateNotes.ts");
  for (const language of ["en", "fr", "ja", "es"]) {
    assert.equal(
      updateHistory(history, "0.4.6", "0.4.7", language).groups[0].notes[0].text,
      "Mail in the Trash can be put back.",
    );
  }
  const chineseOnly = [{ version: "0.4.7", notes: { zh: { fixed: ["只有中文。"] } } }];
  assert.equal(updateHistory(chineseOnly, "0.4.6", "0.4.7", "en").groups[0].notes[0].text, "只有中文。");
});

test("a manifest without usable history falls back to the plain notes", async () => {
  const { updateHistory } = await import("../../src/lib/updateNotes.ts");
  assert.equal(updateHistory(undefined, "0.4.5", "0.4.7", "zh-CN"), null);
  assert.equal(updateHistory("- 一条", "0.4.5", "0.4.7", "zh-CN"), null);
  assert.equal(updateHistory([], "0.4.5", "0.4.7", "zh-CN"), null);
  // The offered version itself is not described.
  assert.equal(updateHistory(history.slice(1), "0.4.5", "0.4.7", "zh-CN"), null);
  // Entries that are not notes are skipped without failing the rest.
  const mixed = [null, 7, { version: "x" }, { version: "0.4.7", notes: { zh: { new: ["", 3, "  有效  "], other: ["忽略"] } } }];
  assert.deepEqual(updateHistory(mixed, "0.4.6", "0.4.7", "zh-CN"), {
    versions: ["0.4.7"],
    groups: [{ kind: "new", notes: [{ text: "有效", version: "0.4.7" }] }],
  });
  // An unknown installed version shows only the offered one.
  assert.deepEqual(updateHistory(history, null, "0.4.7", "zh-CN").versions, ["0.4.7"]);
});
