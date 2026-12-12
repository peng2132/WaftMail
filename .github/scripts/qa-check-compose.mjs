import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

// Run on a clean Windows hosted runner against the installer and the stock demo only.
export async function verifyCompose({ main, waitFor, findPage, checkDocuments }) {
  const read = main.evaluate;
  const until = (expression, description) => waitFor(() => read(expression), Boolean, description);
  const click = async expression => {
    await until("!!(" + expression + ")", "Locate " + expression);
    await read("(" + expression + ").click(); true");
  };
  const invoke = (command, args = {}) => read("window.__TAURI_INTERNALS__.invoke(" + JSON.stringify(command) + "," + JSON.stringify(args) + ")");
  assert.equal(await invoke("plugin:app|version"), "0.4.8");
  assert.deepEqual((await invoke("list_accounts")).map(a => a.id), ["demo-waftmail"]);
  await click("document.querySelector('[data-tour=add-account]')");
  await click("[...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent.includes('自定义邮箱'))");
  await until("!!document.querySelector('#waft-smtp-port')", "Default SMTP fields");
  await click("document.querySelector('#waft-receive-only')");
  for (const protocol of ["imap","pop3"]) {
    await read("(() => { const dropdown = document.querySelector('#waft-incoming-protocol'); dropdown.value=" + JSON.stringify(protocol) + "; dropdown.dispatchEvent(new Event('change',{bubbles:true})); return true; })()");
    await until("!!document.querySelector('#waft-" + protocol + "-port') && !document.querySelector('#waft-smtp-port') && document.body.innerText.includes('测试收信连接')", "Incoming-only " + protocol);
    await delay(300);
    await main.capture("receive-only-" + protocol);
  }
  await click("document.querySelector('button[aria-label=关闭添加邮箱]')");
  await until("!document.querySelector('#waft-account-email')", "Close account dialog");
  console.log("The installed account dialog hides SMTP for IMAP and POP3 and offers an incoming-only test.");
  await click("[...document.querySelectorAll('[data-tour=sidebar] button')].find(b => b.innerText.trim()==='已发送' || b.title==='已发送')");
  const threadId = "demo-waftmail:th:th-roadmap";
  await click("document.querySelector('[data-thread-id=\"demo-waftmail:th:th-roadmap\"] [role=button]')");
  const source = () => invoke("get_thread_detail", { threadId, spam:false }).then(t => t.messages.find(m => m.id==="demo-msg-roadmap-2"));
  const sent = await source();
  assert.ok(sent.isSent && !sent.isDraft && sent.cc.length);
  const action = "document.querySelector('[data-message-id=\"demo-msg-roadmap-2\"] [data-edit-as-new]')";
  await until("!!" + action, "Find the sent message in the mixed conversation");
  assert.equal(await read("document.querySelectorAll('[data-edit-as-new]').length"), 1);
  await delay(350);
  await main.capture("sent-again");
  await click(action);
  const compose = await findPage(label => label.startsWith("compose-"), "Edit as new compose window", 30);
  try {
    await waitFor(() => compose.evaluate("document.querySelector('.tiptap')?.innerText.includes('SQLite WAL')"), Boolean, "Load the original content");
    const draft = await compose.evaluate("window.__TAURI_INTERNALS__.invoke('compose_window_draft')");
    assert.equal(draft.accountId, sent.accountId);
    assert.equal(draft.subject, sent.subject);
    for (const key of ["to","cc","bcc"]) assert.deepEqual(draft[key], sent[key].map(p => p.email));
    assert.equal(draft.mode, "new");
    assert.ok(draft.draftId.startsWith("draft:") && draft.draftId !== sent.id);
    assert.equal(draft.threadId, null);
    assert.equal(draft.inReplyTo, null);
    assert.equal(draft.references, null);
    await compose.evaluate("document.querySelector('.tiptap').focus()");
    await compose.send("Input.insertText", {text:"QA-048 "});
    await waitFor(() => compose.evaluate("document.querySelector('.tiptap').innerText.includes('QA-048')"), Boolean, "Edit the new copy");
    await checkDocuments(compose);
    const saved = await compose.evaluate("window.__TAURI_INTERNALS__.invoke('edit_local_draft',{id:" + JSON.stringify(draft.draftId) + ",confirmUncertain:false})");
    assert.ok(saved.htmlBody.includes("QA-048") && saved.htmlBody.includes("SQLite WAL"));
    assert.deepEqual(saved.to, draft.to);
    assert.deepEqual(saved.cc, draft.cc);
    assert.equal(saved.subject, sent.subject);
    const old = await source();
    assert.equal(old.bodyVersion, sent.bodyVersion);
    assert.equal(old.subject, sent.subject);
    assert.ok(old.isSent && !old.isDraft);
    console.log("Verified Edit as new in installed Waft 0.4.8, recipient lists, subject, independent edited draft, two persisted documents and intact sent original. No mail sent.");
  } finally { compose.close(); }
}
