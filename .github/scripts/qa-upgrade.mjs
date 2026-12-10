import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {setTimeout as delay} from "node:timers/promises";
const [port,phase,dbPath]=process.argv.slice(2);
async function waitFor(read, accept, description) {
  const deadline = Date.now() + 125_000;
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

// The installer smoke test starts only the synthetic app with a loopback debug port.
const page = await waitFor(async () => {
  const targets = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
  return targets.find((target) =>
    target.type === "page" && /^(?:https?:\/\/tauri\.localhost(?:\/|$)|tauri:)/.test(target.url));
}, (target) => Boolean(target?.webSocketDebuggerUrl), "Find the installed Waft main WebView");

const socket = new WebSocket(page.webSocketDebuggerUrl);
let serial = 0;
const pending = new Map();
const watchdog = setTimeout(() => {
  console.error("The installed WebView stopped responding.");
  process.exit(1);
}, 170_000);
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


  const invoke = (command, args = {}) => evaluate("window.__TAURI_INTERNALS__.invoke(" + JSON.stringify(command) + "," + JSON.stringify(args) + ")");
  const version = await waitFor(() => invoke("plugin:app|version"), Boolean, "Read the launched app version");

  if (phase === "status") {
    console.log("Running version and visible update state:", version, await evaluate("JSON.stringify({card:document.querySelector('[data-desktop-update]')?.innerText, notices:[...document.querySelectorAll('[data-sonner-toast]')].map(x=>x.innerText)})"));
    process.exit(0);
  }
  const accounts = await waitFor(() => invoke("list_accounts"), (values) => values?.some(v => v.provider === "demo"), "Load the stock synthetic mailbox");
  const account = accounts.find(a => a.provider === "demo");
  const marker = "Waft 0.4.5 upgrade acceptance";
  const contactFile = "Name,Email\nUpgrade fixture,upgrade-fixture@example.test\nDuplicate,UPGRADE-FIXTURE@example.test\n";
  const preference = {enabled:false, providerPreset:"custom", baseUrl:"https://waft-qa.invalid/v1", model:"offline-test", autoAnalyzePhishing:false};
  if (phase === "before") {
    assert.equal(version,"0.4.4");
    await evaluate("localStorage.setItem('waftmail.firstRun.intro','1'); localStorage.setItem('waftmail.firstRun.tour','1'); true");
    await invoke("save_settings",{settings:{...await invoke("get_settings"),language:"zh-CN",theme:"dark",sendDelaySeconds:10,newMailNotifications:false}});
    const draft = await invoke("save_draft",{req:{accountId:account.id,to:[],cc:[],bcc:[],subject:marker,htmlBody:"<p>"+marker+"</p>",textBody:marker,attachments:[]},notify:false});
    assert.ok(draft);
    const cfg = await invoke("save_ai_config",{req:{...preference,apiKey:"waft-fictitious-offline-ci-value"}});
    assert.equal(cfg.hasApiKey,true);
    assert.deepEqual(await invoke("preview_contact_import",{content:contactFile}),{added:1,duplicates:1,invalid:0});
    assert.deepEqual(await invoke("suggest_contacts",{query:"upgrade-fixture@"}),[]);
    assert.equal((await invoke("import_contacts_csv",{content:contactFile})).added,1);
    assert.equal((await invoke("suggest_contacts",{query:"upgrade-fixture@"}))[0].name,"Upgrade fixture");
    execFileSync("python", [fileURLToPath(new URL("./qa-storage.py", import.meta.url)), "seed-todo", dbPath], {stdio:"inherit"});
    await send("Page.reload");
    await waitFor(() => evaluate("document.querySelector('[data-desktop-update]')?.innerText"), s=>s?.includes("0.4.5"), "Wait for the public 0.4.5 offer");
    await waitFor(() => evaluate("!!document.querySelector('[data-desktop-update] button:not(:disabled) .lucide-rotate-cw') && !document.querySelector('[data-desktop-update] p[role=status]')"), Boolean,"Wait for the verified update download");
    await evaluate("document.querySelector('[data-desktop-update] > button').click(); true");
    const expectedNotes = readFileSync(new URL("../../docs/releases/v0.4.5.md", import.meta.url), "utf8")
      .split("## What's new")[0].split("\n").filter(line => line.startsWith("- ")).map(line => line.slice(2).trim());
    assert.ok(expectedNotes.length > 0);
    const notes = await waitFor(() => evaluate("document.querySelector('[data-update-notes]')?.innerText"),
      text => expectedNotes.every(note => text?.includes(note)), "Read the published update notes");
    assert.ok(notes.length>10);
    assert.ok(!notes.includes("###") && !notes.includes("新增\n"), "the earlier version lists the notes without group headings");
    await evaluate("document.querySelector('[role=dialog] button').click(); true");
    await waitFor(() => evaluate("!document.querySelector('[data-update-notes]')"),Boolean,"Close notes");
    const point = await waitFor(() => evaluate("(()=>{const b=document.querySelector('[data-desktop-update] button:not(:disabled) .lucide-rotate-cw')?.closest('button');if(!b)return null;const r=b.getBoundingClientRect();const x=r.x+r.width/2,y=r.y+r.height/2;return document.elementFromPoint(x,y)?.closest('button')===b?{x,y}:null;})()"), Boolean, "Locate the unobstructed restart button");
    await send("Input.dispatchMouseEvent",{type:"mousePressed",button:"left",buttons:1,clickCount:1,...point});
    await Promise.race([send("Input.dispatchMouseEvent",{type:"mouseReleased",button:"left",buttons:0,clickCount:1,...point}), delay(2000)]);
    console.log("Dispatched a Windows pointer click on the enabled 0.4.5 restart control.");
    console.log("Public 0.4.4 created a synthetic draft and credential, downloaded 0.4.5, opened release notes and selected restart through the sidebar.");
  } else {
    assert.equal(version,"0.4.5");
    const settings = await invoke("get_settings");
    assert.equal(settings.theme,"dark");
    assert.equal(settings.language,"zh-CN");
    assert.equal(settings.sendDelaySeconds,10);
    assert.equal(settings.newMailNotifications,false);
    assert.equal(settings.autoExtractTodos,false);
    assert.equal(settings.todoScanHours,48);
    assert.equal((await invoke("suggest_contacts",{query:"upgrade-fixture@"}))[0].name,"Upgrade fixture");
    assert.equal((await invoke("save_ai_config",{req:preference})).hasApiKey,true);
    const rectangle = await waitFor(()=>evaluate("(()=>{const a=document.querySelector('[data-tour=sidebar] button[aria-haspopup=dialog]'),t=document.querySelector('[data-tour=sidebar] button:has(.lucide-panel-left)'); if(!a||!t)return null; const x=a.getBoundingClientRect(),y=t.getBoundingClientRect();return [x.right,y.left,x.y+x.height/2,y.y+y.height/2];})()"),Boolean,"Read the upgraded native header");
    assert.ok(rectangle[0]<=rectangle[1] && Math.abs(rectangle[2]-rectangle[3])<=1);
    const listed = await waitFor(() => evaluate("[...document.querySelectorAll('[data-thread-id]')].map(row=>row.dataset.threadId)"), ids=>ids?.length>0, "List the Inbox of the updated client");
    const conversation = listed[0];
    const whole = await invoke("get_thread_detail",{threadId:conversation,spam:false});
    const answered = whole.messages.at(-1).rfcMessageId || null;
    await invoke("save_draft",{req:{accountId:account.id,to:["reply-fixture@example.test"],cc:[],bcc:[],subject:"Re: "+whole.summary.subject,htmlBody:"<p>Discard check</p>",textBody:"Discard check",inReplyTo:answered,references:answered,threadId:conversation,draftId:null,attachments:[]},notify:false});
    const held = await invoke("get_thread_detail",{threadId:conversation,spam:false});
    assert.equal(held.messages.length, whole.messages.length+1);
    const extra = held.messages.find(message=>message.isDraft).id;
    const discarded = await invoke("discard_drafts",{threadIds:[],messageId:extra});
    assert.equal(discarded.requests.length,1);
    const left = await invoke("get_thread_detail",{threadId:conversation,spam:false});
    assert.equal(left.messages.length, whole.messages.length);
    assert.ok(!left.messages.some(message=>message.isDraft) && !left.summary.isTrash);
    await invoke("mutate_threads",{req:{threadIds:[conversation],action:"trash"}});
    assert.equal((await invoke("get_thread_detail",{threadId:conversation,spam:false})).summary.isTrash,true);
    await invoke("mutate_threads",{req:{threadIds:[conversation],action:"restore"}});
    const back = await invoke("get_thread_detail",{threadId:conversation,spam:false});
    assert.ok(!back.summary.isTrash && back.summary.inInbox===whole.summary.inInbox && back.messages.length===whole.messages.length);
    console.log("PUBLIC_0.4.5_NEW_ACTIONS: a reply draft was discarded alone and a trashed conversation was restored to where it was.");
    const tasks = await invoke("list_mail_todos",{accountId:account.id});
    const retained = tasks.find(task => task.id === "qa-retained-todo");
    assert.ok(retained?.completed && retained.messageId);
    await evaluate("document.querySelector('[data-tour=sidebar] button[aria-label=待办事项]').click(); true");
    await waitFor(() => evaluate("!!document.querySelector('[data-mail-todos]')"),Boolean,"Open to-dos in the installed client");
    await evaluate("[...document.querySelectorAll('[data-mail-todos] button')].find(b=>b.textContent==='已完成').click(); true");
    const taskButton = "[...document.querySelectorAll('[data-mail-todos] li button')].find(b=>b.textContent.includes('Review the upgrade checklist'))";
    await waitFor(() => evaluate("Boolean(" + taskButton + ")"),Boolean,"Find the retained completed task");
    await evaluate("(" + taskButton + ").click(); true");
    const source = JSON.stringify(retained.messageId);
    await waitFor(() => evaluate("[...document.querySelectorAll('[data-tour=reader] [data-message-id]')].some(m=>m.dataset.messageId===" + source + ")"),Boolean,"Open the retained task's source message");
    console.log("Installed Windows client kept automatic extraction off and opened the retained task's original email.");
    console.log("Verified the running public 0.4.5 with the same account, theme, language, readable synthetic credential and aligned sidebar.");
  }
} finally {
  clearTimeout(watchdog);
  socket.close();
}
