import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { NAS_PASSWORD, NAS_USER, nasIdentity, startNas } from "./desktop-webdav-nas.mjs";

// Connects the installed app to a NAS on this machine that uses a certificate it made itself:
// the first connection shows the certificate, trusting it leads to the sync preview, and where
// this runner can keep the WebDAV password, sync runs and then stops once the NAS presents a
// different certificate. Leaves WebDAV disconnected, as it was.
async function checkHomeNas({ evaluate, waitFor, capture, zh, section }) {
  const quote = JSON.stringify;
  const text = (zhText, enText) => (zh ? zhText : enText);
  const until = (js, name, seconds = 60) => waitFor(() => evaluate(js), Boolean, name, seconds);
  const button = (scope, label) =>
    `[...document.querySelectorAll(${quote(scope + " button")})].find((b) => b.textContent.trim() === ${quote(label)} && !b.disabled)`;
  const press = async (scope, label, name) => {
    await until("!!(" + button(scope, label) + ")", "Find " + name);
    await evaluate(button(scope, label) + ".click(); true");
  };
  const sectionText = () => evaluate("document.querySelector(" + quote(section) + ")?.innerText ?? ''");
  const status = () => evaluate("window.__TAURI_INTERNALS__.invoke('webdav_status')");
  // Long enough for the backend's own connection attempts, which give up after 20 seconds.
  const answer = (accept, name) => waitFor(sectionText, accept, name, 90);
  const fill = (label, value) => evaluate(`(() => {
    const field = [...document.querySelectorAll(${quote(section + " form label")})]
      .find((entry) => entry.querySelector("span")?.textContent.trim() === ${quote(label)})?.querySelector("input");
    if (!field) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, ${quote(value)});
    field.dispatchEvent(new Event("input", { bubbles: true }));
    return field.value === ${quote(value)};
  })()`);

  const nas = await startNas("nas");
  try {
    const fields = [
      [text("WebDAV 文件夹地址", "WebDAV folder URL"), nas.url],
      [text("WebDAV 用户名", "WebDAV username"), NAS_USER],
      [text("WebDAV 应用密码", "WebDAV app password"), NAS_PASSWORD],
      [text("同步密码", "Sync passphrase"), "waft-ci-sync-passphrase"],
    ];
    for (const [label, value] of fields) {
      assert.ok(await fill(label, value), "Could not fill the WebDAV field " + label);
    }
    await evaluate("document.querySelector(" + quote(section + " form button[type=submit]") + ").click(); true");

    // 1. The NAS certificate is shown for confirmation; nothing was sent to the NAS yet.
    const review = section + " [role=group]";
    const shown = await waitFor(
      () => evaluate("document.querySelector(" + quote(review + " [data-fingerprint]") + ")?.dataset.fingerprint ?? null"),
      Boolean, "Show the self-made NAS certificate for confirmation", 90);
    assert.equal(shown, nasIdentity("nas").fingerprint, "The panel shows a different certificate than the NAS presents");
    assert.deepEqual(nas.requests, [], "Waft sent a request before the certificate was trusted");
    const reviewText = await evaluate("document.querySelector(" + quote(review) + ").innerText");
    assert.match(reviewText, /DiskStation/, "The certificate name is missing from the panel");
    await evaluate("document.querySelector(" + quote(review) + ").scrollIntoView({block:'center'}); true");
    await capture("webdav-certificate");

    // 2. Trusting it connects to the preview.
    await press(review, text("信任并连接", "Trust and connect"), "Trust and connect");
    await answer((shownText) => shownText.includes(text("同步预览", "Sync preview")), "Reach the sync preview after trusting the NAS");
    assert.ok(nas.requests.some((entry) => entry.startsWith("PROPFIND ")), "The NAS folder was not checked");
    await capture("webdav-trusted-preview");

    if (process.platform !== "win32") {
      // This runner has no desktop secret store for the WebDAV password: stop at the preview.
      await press(section, text("取消", "Cancel"), "Cancel in the preview");
      await answer((shownText) => !shownText.includes(text("同步预览", "Sync preview")), "Leave the preview");
      assert.equal((await status()).url, null);
      console.log("REAL_APP_HOME_NAS: the self-made certificate was shown, trusted and led to the sync preview.");
      return;
    }

    // 3. Sync writes the encrypted accounts file to the NAS.
    await press(section, text("开始同步", "Start syncing"), "Start syncing");
    await waitFor(status, (value) => value?.url === nas.url && value.lastSyncedAt, "Finish the first sync with the NAS", 90);
    assert.ok(nas.files.has("/WaftMail/waftmail-accounts.v1.enc"), "The accounts file is missing on the NAS");
    await capture("webdav-connected");

    // 4. A different certificate on the same address stops sync with a clear message.
    const seen = nas.requests.length;
    await nas.replaceCertificate("other");
    await press(section, text("立即同步", "Sync now"), "Sync now");
    await answer((shownText) => shownText.includes(text("证书已更换", "certificate has changed")),
      "Pause sync when the NAS certificate changes");
    assert.equal(nas.requests.length, seen, "Waft sent a request to a NAS with a different certificate");
    await capture("webdav-certificate-changed");

    // 5. Disconnect again.
    await press(section, text("断开连接", "Disconnect"), "Disconnect");
    await press(section, text("确认断开", "Confirm disconnect"), "Confirm disconnect");
    await waitFor(status, (value) => value?.url === null, "Disconnect WebDAV", 60);
    console.log("REAL_APP_HOME_NAS: trusted the self-made NAS certificate, synced, and paused when the certificate changed.");
  } finally {
    await nas.stop();
    await delay(200);
  }
}

export async function checkInstalledAccountSync({ evaluate, waitFor, capture, language }) {
  const zh = language === "zh-CN";
  const settings = zh ? "设置" : "Settings";
  const close = zh ? "关闭设置" : "Close settings";
  const accounts = zh ? "账号" : "Accounts";
  const confirmLabel = zh ? "移至废纸篓前显示确认" : "Confirm before moving to Trash";
  const trash = zh ? "移至废纸篓" : "Move to Trash";
  const card = zh ? "WebDAV 同步" : "WebDAV sync";
  const quote = JSON.stringify;
  const until = (js, name) => waitFor(() => evaluate(js), Boolean, name);
  const click = (selector) => evaluate("document.querySelector(" + quote(selector) + ").click(); true");
  const byName = (label) => "button[aria-label=" + quote(label) + "]";
  const toggle = "[...document.querySelectorAll('label')].find(l=>l.textContent===" + quote(confirmLabel) + ")?.control";
  const accountTab = "[...document.querySelectorAll('[role=dialog] button')].find(b=>b.textContent.trim()===" + quote(accounts) + ")";
  const section = "section[aria-label=" + quote(card) + "]";
  const connect = section + " button[aria-expanded]";
  await click(byName(settings));
  await until("!!(" + toggle + ")", "Open the installed general settings");
  const alreadyEnabled = await evaluate(toggle + ".getAttribute('aria-checked') === 'true'");
  if (!alreadyEnabled) await evaluate(toggle + ".click(); true");
  await until("(async()=> (await window.__TAURI_INTERNALS__.invoke('get_settings')).confirmBeforeTrash)()",
    "Persist the trash preference on disk");
  await evaluate("window.__TAURI_INTERNALS__.invoke('trim_memory').then(() => true)");
  if (zh) {
    const toggleByTitle = (label) =>
      "[...document.querySelectorAll('label')].find(l=>l.textContent===" + quote(label) + ")?.control";
    for (const title of ["开机自动启动", "启动时最小化到后台"]) {
      const control = toggleByTitle(title);
      await until("!!(" + control + ")", "Find settings switch " + title);
      if (await evaluate(control + ".getAttribute('aria-checked') !== 'true'")) {
        await evaluate(control + ".click(); true");
      }
    }
    await until("(async()=>{const s=await window.__TAURI_INTERNALS__.invoke('get_settings');return s.launchAtLogin&&s.startMinimized})()",
      "Persist launchAtLogin and startMinimized settings");
    for (const title of ["启动时最小化到后台", "开机自动启动"]) {
      const control = toggleByTitle(title);
      if (await evaluate(control + ".getAttribute('aria-checked') === 'true'")) {
        await evaluate(control + ".click(); true");
      }
    }
    await until("(async()=>{const s=await window.__TAURI_INTERNALS__.invoke('get_settings');return !s.launchAtLogin&&!s.startMinimized})()",
      "Restore launchAtLogin and startMinimized defaults");
  }

  await until("!!(" + accountTab + ")", "Find the installed accounts tab");
  await evaluate(accountTab + ".click(); true");
  await until("document.querySelector(" + quote(connect) + ")?.disabled === false", "Load WebDAV status from the installed backend");
  const status = await evaluate("window.__TAURI_INTERNALS__.invoke('webdav_status')");
  assert.equal(status.url, null);
  assert.equal(status.accountCount, 0);
  const credentialStatus = await evaluate("window.__TAURI_INTERNALS__.invoke('webdav_credentials_status')");
  assert.equal(credentialStatus.enabled, false);
  assert.deepEqual(credentialStatus.selectedIds, []);
  await click(connect);
  await until("!!document.querySelector(" + quote(section + " form") + ")", "Show the native WebDAV form");
  await evaluate("document.querySelector(" + quote(section) + ").scrollIntoView({block:'center'}); true");
  const bounds = await evaluate(`(() => {
    const node = document.querySelector(${quote(section)});
    const rect = node.getBoundingClientRect();
    return { left: rect.left, right: rect.right, width: innerWidth, fits: node.scrollWidth <= node.clientWidth + 1 };
  })()`);
  assert.ok(bounds.left >= 0 && bounds.right <= bounds.width + 1 && bounds.fits, "WebDAV form overflows");
  await capture("webdav-settings");
  await checkHomeNas({ evaluate, waitFor, capture, zh, section });

  await click(byName(close));
  await until("!document.querySelector('[role=dialog]')", "Close the installed settings");
  await click('[data-tour="list"] [role="button"]');
  const readerTrash = '[data-tour="reader"] ' + byName(trash);
  await until("!!document.querySelector(" + quote(readerTrash) + ")", "Open a synthetic mail in the native reader");
  await click(readerTrash);
  await until("!!document.querySelector('dialog[open] #mail-confirm-title')", "Render the trash confirmation inside the native WebView");
  assert.equal(await evaluate("document.querySelector('dialog[open] #mail-confirm-title').textContent"),
    zh ? "移至废纸篓？" : "Move to Trash?");
  assert.ok(await evaluate("document.activeElement === document.querySelector('dialog[open] button')"));
  await capture("trash-confirmation");
  await click("dialog[open] button");
  await until("!document.querySelector('dialog[open]')", "Cancel without removing the synthetic mail");
  assert.ok(await evaluate("!!document.querySelector(" + quote(readerTrash) + ")"));

  if (!alreadyEnabled) {
    await evaluate(`(async () => {
      const ipc = window.__TAURI_INTERNALS__;
      const current = await ipc.invoke("get_settings");
      await ipc.invoke("save_settings", { settings: { ...current, confirmBeforeTrash: false } });
      return true;
    })()`);
  }
}
