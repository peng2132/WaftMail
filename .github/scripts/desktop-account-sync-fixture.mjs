import assert from "node:assert/strict";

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
