// Drives the installed Windows app through its WebView: discards drafts, restores mail from the
// Trash and updates through the notes dialog. Uses only the stock synthetic mailbox.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [port, phase, stateFile] = process.argv.slice(2);
const OLD = "0.4.4";
const NEW = "0.4.6";
const shots = process.env.WAFT_QA_SCREENSHOT_DIR;

async function waitFor(read, accept, description, seconds = 60) {
  const deadline = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await read();
      if (accept(last)) return last;
    } catch (error) {
      last = error.cause ? String(error) + " (" + error.cause + ")" : String(error);
    }
    await delay(150);
  }
  throw new Error(description + ": " + JSON.stringify(last));
}

const page = await waitFor(async () => {
  const targets = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
  return targets.find((target) =>
    target.type === "page" && /^(?:https?:\/\/tauri\.localhost(?:\/|$)|tauri:)/.test(target.url));
}, (target) => Boolean(target?.webSocketDebuggerUrl), "Find the installed Waft main WebView", 120);

const socket = new WebSocket(page.webSocketDebuggerUrl);
let serial = 0;
const pending = new Map();
const watchdog = setTimeout(() => {
  console.error("The installed WebView stopped responding.");
  process.exit(1);
}, 600_000);

try {
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", () => reject(new Error("Cannot connect to the Waft WebView")), { once: true });
  });
  socket.addEventListener("message", ({ data }) => {
    const response = JSON.parse(data);
    const callback = pending.get(response.id);
    if (!callback) return;
    pending.delete(response.id);
    if (response.error) callback.reject(new Error(response.error.message));
    else callback.resolve(response.result);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const invoke = (command, args = {}) =>
    evaluate("window.__TAURI_INTERNALS__.invoke(" + JSON.stringify(command) + "," + JSON.stringify(args) + ")");
  const shot = async (name) => {
    if (!shots) return;
    mkdirSync(shots, { recursive: true });
    await delay(500);
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(shots, name + ".png"), Buffer.from(data, "base64"));
  };
  // A real pointer click on the element an expression finds, once nothing covers it.
  const click = async (expression, description, last = false) => {
    const point = await waitFor(() => evaluate(`(() => {
      const target = ${expression};
      if (!target || target.disabled) return null;
      target.scrollIntoView({ block: "nearest" });
      const box = target.getBoundingClientRect();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      const hit = document.elementFromPoint(x, y);
      return hit && (target.contains(hit) || hit.contains(target)) ? { x, y } : null;
    })()`), Boolean, "Reach " + description);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", buttons: 1, clickCount: 1, ...point });
    const released = send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", buttons: 0, clickCount: 1, ...point });
    // The last click closes the app, which may never answer.
    await (last ? Promise.race([released, delay(2000)]) : released);
  };
  const hover = async (expression, description) => {
    const point = await waitFor(() => evaluate(`(() => {
      const target = ${expression};
      if (!target) return null;
      target.scrollIntoView({ block: "nearest" });
      const box = target.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`), Boolean, "Reach " + description);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  };
  const row = (id) => `document.querySelector('[data-thread-id=${JSON.stringify(id)}]')`;
  const rows = () => evaluate("[...document.querySelectorAll('[data-thread-id]')].map((entry) => entry.dataset.threadId)");
  const folder = (name) =>
    `[...document.querySelectorAll('[data-tour=sidebar] button')].find((entry) => entry.textContent.trim().startsWith(${JSON.stringify(name)}))`;
  const open = async (name, expectTitle = name) => {
    await click(folder(name), "the " + name + " folder");
    await waitFor(() => evaluate("document.body.innerText"), (text) => text.includes(expectTitle), "Open " + name);
    await delay(400);
  };
  const detail = (id) => invoke("get_thread_detail", { threadId: id, spam: false });
  const drafts = (thread) => (thread?.messages ?? []).filter((message) => message.isDraft);
  const toast = (text) => waitFor(
    () => evaluate("[...document.querySelectorAll('[data-sonner-toast]')].map((entry) => entry.innerText).join('|')"),
    (shown) => shown.includes(text), "See the notice " + text);
  const quiet = async () => {
    await evaluate("document.querySelectorAll('[data-sonner-toast] [data-close-button]').forEach((entry) => entry.click()); true");
    // Notices that cannot be closed by hand leave on their own; a click waits until nothing covers its target.
    await waitFor(() => evaluate("document.querySelectorAll('[data-sonner-toast]').length"), (count) => count === 0, "Notices cleared", 12).catch(() => {});
  };

  const version = await waitFor(() => invoke("plugin:app|version"), Boolean, "Read the launched app version");
  const accounts = await waitFor(() => invoke("list_accounts"), (values) => values?.some((entry) => entry.provider === "demo"), "Load the stock synthetic mailbox");
  const account = accounts.find((entry) => entry.provider === "demo");

  if (phase === "after") {
    assert.equal(version, NEW);
    const kept = JSON.parse(readFileSync(stateFile, "utf8"));
    const first = await detail(kept.first);
    assert.equal(first.messages.length, kept.firstMessages);
    assert.equal(drafts(first).length, 0);
    assert.equal(first.summary.isTrash, false);
    assert.equal(first.summary.inInbox, true);
    const second = await detail(kept.second);
    assert.equal(second.summary.isTrash, false);
    assert.equal(second.summary.inInbox, false);
    await waitFor(() => evaluate("!!document.querySelector('[data-desktop-update]')"), (shown) => !shown, "No further update offered", 30);
    await shot("7-after-update");
    console.log("REAL_APP_UPDATED: running " + NEW + " after the notes dialog, with the discarded drafts gone and the restored mail in place.");
    process.exit(0);
  }

  assert.equal(version, OLD);
  await evaluate("localStorage.setItem('waftmail.firstRun.intro','1'); localStorage.setItem('waftmail.firstRun.tour','1'); true");
  await invoke("save_settings", { settings: { ...await invoke("get_settings"), language: "zh-CN", newMailNotifications: false } });
  await send("Page.reload");
  await waitFor(rows, (ids) => ids?.length >= 2, "List the sample Inbox", 90);
  await delay(1500);

  // --- 1. A reply draft is discarded on its own, from the conversation ---------------------
  const [first, second] = await rows();
  const before = await detail(first);
  assert.equal(drafts(before).length, 0);
  const count = before.messages.length;
  const original = before.messages.at(-1);
  const reply = (text) => ({
    accountId: account.id, to: ["reply-fixture@example.test"], cc: [], bcc: [],
    subject: "Re: " + before.summary.subject, htmlBody: "<p>" + text + "</p>", textBody: text,
    inReplyTo: original.rfcMessageId || null, references: original.rfcMessageId || null,
    threadId: first, draftId: null, attachments: [],
  });
  await invoke("save_draft", { req: reply("Synthetic reply draft one"), notify: true });
  assert.equal(drafts(await detail(first)).length, 1);
  await send("Page.reload");
  await waitFor(rows, (ids) => ids?.includes(first), "List the Inbox again", 60);
  await click(row(first), "the conversation with a draft");
  await waitFor(() => evaluate("!!document.querySelector('[data-discard-draft]')"), Boolean, "Show Discard next to the draft");
  await shot("1-draft-in-conversation");
  await click("document.querySelector('[data-discard-draft]')", "Discard next to the draft");
  await waitFor(() => detail(first), (thread) => thread.messages.length === count && drafts(thread).length === 0, "Only the draft is removed");
  for (const wait of [300, 1500, 4000]) {
    await delay(wait);
    console.log("After discard +" + wait + "ms:", await evaluate(`JSON.stringify({
      toaster: document.querySelector('[data-sonner-toaster]')?.outerHTML.slice(0, 900) ?? null,
      toasts: document.querySelectorAll('[data-sonner-toast]').length,
      visible: document.visibilityState, focus: document.hasFocus(),
      discardButtons: document.querySelectorAll('[data-discard-draft]').length,
      readerMessages: document.querySelectorAll('[data-tour=reader] [data-message-id]').length,
    })`));
  }
  await shot("2a-after-discard");
  await toast("已舍弃草稿");
  assert.ok((await rows()).includes(first), "the conversation stays in the Inbox");
  await shot("2-draft-discarded");
  console.log("REAL_APP_DRAFT_DISCARDED: the reply draft is gone and the " + count + " original message(s) stay in the Inbox.");

  // Undo brings the draft back; discarding again removes it again.
  await click("[...document.querySelectorAll('[data-sonner-toast] button')].find((entry) => entry.textContent.trim() === '撤销')", "Undo in the notice");
  await waitFor(() => detail(first), (thread) => thread.messages.length === count + 1 && drafts(thread).length === 1, "Undo restores the draft");
  await quiet();
  await waitFor(() => evaluate("!!document.querySelector('[data-discard-draft]')"), Boolean, "Show the restored draft");
  await click("document.querySelector('[data-discard-draft]')", "Discard next to the restored draft");
  await waitFor(() => detail(first), (thread) => thread.messages.length === count && drafts(thread).length === 0, "The restored draft is removed");
  await quiet();
  console.log("REAL_APP_DRAFT_UNDO: Undo brought the draft back and it was discarded again.");

  // --- 2. Deleting in Drafts discards the draft and leaves the conversation ------------------
  await invoke("save_draft", { req: reply("Synthetic reply draft two"), notify: true });
  await open("草稿箱");
  await waitFor(rows, (ids) => ids?.includes(first), "List the reply draft in Drafts");
  await hover(row(first), "the draft row");
  const removeDraft = `${row(first)}?.querySelector('button[aria-label="舍弃草稿"]')`;
  await waitFor(() => evaluate("!!" + removeDraft), Boolean, "The row's delete entry reads 舍弃草稿");
  await click(removeDraft, "舍弃草稿 on the draft row");
  await waitFor(() => detail(first), (thread) => thread.messages.length === count && drafts(thread).length === 0, "Drafts removes only the draft");
  const afterDrafts = await detail(first);
  assert.equal(afterDrafts.summary.isTrash, false);
  assert.equal(afterDrafts.summary.inInbox, true);
  await waitFor(rows, (ids) => !ids.includes(first), "The draft leaves Drafts");
  await quiet();
  await open("收件箱");
  await waitFor(rows, (ids) => ids?.includes(first), "The conversation is still in the Inbox");
  console.log("REAL_APP_DRAFTS_FOLDER: deleting in Drafts discarded the draft only; the original mail is still in the Inbox.");

  // --- 3. Mail in the Trash goes back to where it was ---------------------------------------
  await invoke("mutate_threads", { req: { threadIds: [second], action: "archive" } });
  await click(row(first), "the conversation to delete");
  await click("[...document.querySelectorAll('button[aria-label=\"移至废纸篓\"]')].find((entry) => !entry.closest('[data-thread-id]'))", "Move to Trash in the reader");
  await waitFor(() => detail(first), (thread) => thread?.summary.isTrash === true, "The conversation is in the Trash");
  await invoke("mutate_threads", { req: { threadIds: [second], action: "trash" } });
  await quiet();
  await open("废纸篓");
  await waitFor(rows, (ids) => ids?.includes(first) && ids.includes(second), "List both in the Trash");
  await click(row(first), "the trashed conversation");
  await waitFor(() => evaluate("!!document.querySelector('[data-restore-thread]')"), Boolean, "Show Restore in the reader");
  await shot("3-trash-restore");
  await click("document.querySelector('[data-restore-thread]')", "Restore in the reader");
  await waitFor(() => detail(first), (thread) => thread?.summary.isTrash === false && thread.summary.inInbox === true, "Restored to the Inbox");
  await toast("已恢复");
  await quiet();
  await hover(row(second), "the archived conversation in the Trash");
  const restoreRow = `${row(second)}?.querySelector('button[aria-label="恢复"]')`;
  await click(restoreRow, "恢复 on the row");
  await waitFor(() => detail(second), (thread) => thread?.summary.isTrash === false && thread.summary.inInbox === false, "Restored to the archive, not the Inbox");
  await waitFor(rows, (ids) => !ids.includes(first) && !ids.includes(second), "Both left the Trash");
  await quiet();
  await open("收件箱");
  const inbox = await waitFor(rows, (ids) => ids?.includes(first), "The restored conversation is listed in the Inbox");
  assert.ok(!inbox.includes(second), "the archived conversation does not return to the Inbox");
  assert.equal((await detail(first)).messages.length, count);
  await shot("4-restored-in-inbox");
  console.log("REAL_APP_RESTORED: Inbox mail returned to the Inbox and archived mail to the archive.");
  writeFileSync(stateFile, JSON.stringify({ first, second, firstMessages: count }));

  // --- 4. The update entry opens the notes of every missed version first ---------------------
  await waitFor(() => evaluate("document.querySelector('[data-desktop-update]')?.innerText"), (text) => text?.includes(NEW), "Wait for the offer of " + NEW, 180);
  const ready = "document.querySelector('[data-desktop-update] button:not(:disabled) .lucide-rotate-cw')?.closest('button')";
  await waitFor(() => evaluate("!!(" + ready + ") && !document.querySelector('[data-desktop-update] p[role=status]')"), Boolean, "Wait for the verified download", 180);
  await click(ready, "the ready update button in the sidebar");
  await waitFor(() => evaluate("!!document.querySelector('[data-update-notes]')"), Boolean, "The update button opens the notes first");
  assert.equal(await invoke("plugin:app|version"), OLD, "nothing is installed before the notes are read");
  const shown = await evaluate(`({
    since: document.querySelector('[data-update-since]')?.innerText,
    versions: document.querySelector('[data-update-versions]')?.innerText,
    kinds: [...document.querySelectorAll('[data-update-kind]')].map((entry) => entry.dataset.updateKind),
    text: document.querySelector('[data-update-notes]').innerText,
    title: document.querySelector('[role=dialog]').innerText,
  })`);
  console.log("Update notes dialog:", JSON.stringify(shown));
  assert.ok(shown.title.includes("更新到 Waft " + NEW));
  assert.ok(shown.since.includes(OLD), shown.since);
  assert.ok(shown.versions.includes("2 个版本") && shown.versions.includes("0.4.5") && shown.versions.includes(NEW), shown.versions);
  assert.deepEqual(shown.kinds, ["new", "improved", "fixed"]);
  const published = readFileSync(new URL("../../docs/releases/v0.4.5.md", import.meta.url), "utf8")
    .split("## What's new")[0].split("\n").filter((line) => line.startsWith("- ")).map((line) => line.slice(2).trim());
  assert.equal(published.length, 5);
  for (const note of [...published, "合成的改进条目，用来核对跨版本的更新说明。", "合成的修复条目。"]) {
    assert.ok(shown.text.includes(note), "missing note: " + note);
  }
  await shot("5-update-notes");
  const inDialog = (label) =>
    `[...document.querySelectorAll('[role=dialog] button')].find((entry) => entry.textContent.trim() === ${JSON.stringify(label)})`;
  await click(inDialog("稍后"), "Later in the notes");
  await waitFor(() => evaluate("!document.querySelector('[data-update-notes]') && !document.querySelector('[data-desktop-update]')"), Boolean, "Later closes the notes and folds the card");
  assert.equal(await invoke("plugin:app|version"), OLD);
  await click(`document.querySelector('button[aria-label*="${NEW}"]')`, "the folded update entry");
  await waitFor(() => evaluate("!!document.querySelector('[data-update-notes]')"), Boolean, "The folded entry opens the same notes");
  await shot("6-update-notes-reopened");
  console.log("REAL_APP_UPDATE_NOTES: the update entry showed the notes of 0.4.5 and " + NEW + " grouped by kind before installing.");
  await click(inDialog("重启更新"), "Restart to update in the notes", true);
  console.log("Selected Restart to update in the notes dialog.");
} finally {
  clearTimeout(watchdog);
  socket.close();
}
