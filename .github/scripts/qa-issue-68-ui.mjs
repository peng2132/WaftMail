import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [port, directory] = process.argv.slice(2);
const evidence = join(directory, "evidence");
const control = "control@example.test";
const compatible = "compatible@example.test";

async function waitFor(read, description, seconds = 25) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await delay(125);
  }
  throw new Error(description);
}

const page = await waitFor(async () => {
  try {
    const response = await fetch("http://127.0.0.1:" + port + "/json/list");
    return (await response.json()).find((target) =>
      target.type === "page" && /^(?:https?:\/\/tauri\.localhost(?:\/|$)|tauri:)/.test(target.url));
  } catch {
    return null;
  }
}, "Could not locate the installed Waft WebView", 75);

const socket = new WebSocket(page.webSocketDebuggerUrl);
const watchdog = setTimeout(() => { throw new Error("The Waft WebView test timed out"); }, 200_000);
try {
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  let serial = 0;
  const pending = new Map();
  socket.addEventListener("message", ({ data }) => {
    const reply = JSON.parse(data);
    if (!pending.has(reply.id)) return;
    const { resolve, reject } = pending.get(reply.id);
    pending.delete(reply.id);
    if (reply.error) reject(new Error(reply.error.message));
    else resolve(reply.result);
  });
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    }
    return result.result.value;
  };
  const app = (fn, ...args) => evaluate("(" + fn.toString() + ")(..." + JSON.stringify(args) + ")");
  const invoke = (command, args = {}) => app((command, args) => window.__TAURI_INTERNALS__.invoke(command, args), command, args);
  const findAccount = async (email) => (await invoke("list_accounts")).find((account) => account.email === email);
  const mode = (name) => writeFileSync(join(directory, "mode"), name);
  const trace = () => readFileSync(join(evidence, "smtp-imap.txt"), "utf-8").split(/\r?\n/).filter(Boolean);
  const screenshot = async (name) => {
    await delay(350);
    const { data } = await cdp("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(evidence, name + ".png"), Buffer.from(data, "base64"));
  };

  await waitFor(() => app(() => !!window.__TAURI_INTERNALS__?.invoke), "Wait for native IPC");
  assert.equal(await invoke("plugin:app|version"), "0.3.15");
  const oldPage = await app(() => {
    localStorage.setItem("waftmail.firstRun.intro", "1");
    localStorage.setItem("waftmail.firstRun.tour", "1");
    localStorage.setItem("waftmail.layout.v1", JSON.stringify({ sidebarCollapsed: false }));
    return performance.timeOrigin;
  });
  await invoke("save_settings", {
    settings: { ...await invoke("get_settings"), language: "zh-CN", theme: "light", newMailNotifications: false },
  });
  await cdp("Emulation.setDeviceMetricsOverride", {
    width: 1120, height: 820, deviceScaleFactor: 1, mobile: false,
  });
  await cdp("Page.reload");
  try {
    await waitFor(async () => {
      try {
        return await app((oldPage) => performance.timeOrigin !== oldPage &&
          !!document.querySelector('[data-tour="sidebar"]'), oldPage);
      } catch (error) {
        if (/context|navigat/i.test(error.message)) return false;
        throw error;
      }
    }, "Wait for the reloaded mailbox view");
    const layout = await app(() => {
      const header = document.querySelector('[data-tour="sidebar"] header');
      header?.querySelector('button[aria-expanded="false"]:has(.lucide-panel-left)')?.click();
      return { width: innerWidth, language: document.documentElement.lang };
    });
    await waitFor(() => app(() => !!document.querySelector('[data-tour="add-account"]')), "Wait for the expanded sidebar");
    console.log("MAILBOX VIEW:", JSON.stringify(layout));
  } catch (error) {
    console.log("STARTUP:", await app(() => ({
      width: innerWidth, language: document.documentElement.lang,
      reloaded: performance.timeOrigin, sidebar: !!document.querySelector('[data-tour="sidebar"]'),
      collapsed: document.querySelector('[data-tour="sidebar"] header')?.dataset.collapsed,
    })));
    await screenshot("startup-error");
    throw error;
  }

  const click = (pattern) => waitFor(() => app((pattern) => {
    const buttons = document.querySelectorAll('[role="dialog"] button:not(:disabled)');
    const button = [...buttons].find((item) => new RegExp(pattern).test(item.innerText.trim()));
    if (!button) return false;
    button.click();
    return true;
  }, pattern), "Find the enabled button " + pattern);
  const notice = (expected) => waitFor(() => app((expected) => {
    const text = [...document.querySelectorAll('[role="dialog"] span')].map((item) => item.innerText);
    return text.find((item) => new RegExp(expected).test(item));
  }, expected), "Wait for the connection result");

  async function openCustom(email) {
    await app(() => document.querySelector('[data-tour="add-account"]').click());
    try {
      await click("自定义邮箱|Custom mailbox");
    } catch (error) {
      console.log("Account chooser:", await app(() => ({
        language: document.documentElement.lang,
        dialogs: Array.from(document.querySelectorAll('[role="dialog"]')).map((dialog) => dialog.ariaLabel),
        buttons: Array.from(document.querySelectorAll('[role="dialog"] button')).map((button) => button.innerText.trim()),
      })));
      await screenshot("account-chooser-error");
      throw error;
    }
    await waitFor(() => app(() => !!document.querySelector("#waft-incoming-host")), "Open custom server fields");
    const settings = await app((email) => {
      const put = (input, value) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      };
      const smtpPort = document.querySelector("#waft-smtp-port");
      const smtpSecurity = smtpPort.parentElement.nextElementSibling.querySelector("select");
      put(document.getElementById("waft-account-email"), email);
      put(document.getElementById("waft-account-password"), "fixture");
      put(document.getElementById("waft-incoming-host"), "localhost");
      const host = smtpPort.parentElement.previousElementSibling.querySelector("input");
      put(host, "localhost");
      return [
        document.querySelector("#waft-incoming-protocol").value,
        document.querySelector("#waft-imap-port").value,
        document.querySelector("#waft-incoming-security").value,
        smtpPort.value, smtpSecurity.value,
      ];
    }, email);
    assert.deepEqual(settings, ["imap", "993", "tls", "465", "tls"]);
  }

  await openCustom(control);
  await click("^(测试收发连接|Test connections)");
  const success = await notice("^(收发验证均通过|Incoming and outgoing checks passed)");
  assert.match(success, /localhost:\s*465/);
  console.log("CONTROL:", success);
  await click("^(添加邮箱|Add account)$");
  const saved = await waitFor(() => findAccount(control), "Save the healthy synthetic account");
  assert.equal(saved.serverConfig.smtpPort, 465);
  assert.equal(saved.serverConfig.smtpTls, "tls");
  await waitFor(() => app(() => !document.querySelector('[role="dialog"]:has(#waft-account-email)')), "Close the saved mailbox dialog");

  mode("reject-noop");
  await openCustom(compatible);
  const before = trace().length;
  await click("^(测试收发连接|Test connections)");
  const compatibility = await notice("^(收发验证均通过|Incoming and outgoing checks passed|IMAP 已通过，但|IMAP passed, but)");
  assert.match(compatibility, /^(收发验证均通过|Incoming and outgoing checks passed).*localhost:\s*465/);
  await screenshot("noop-compatible");
  await click("^(添加邮箱|Add account)$");
  const account = await waitFor(() => findAccount(compatible), "Save account on a NOOP-rejecting server");
  assert.equal(account.serverConfig.smtpPort, 465);
  assert.equal(account.serverConfig.smtpTls, "tls");
  await waitFor(() => app(() => !document.querySelector('[role="dialog"]:has(#waft-account-email)')), "Close the compatible mailbox dialog");
  const verifiedTrace = trace().slice(before);
  assert.equal(verifiedTrace.filter((line) => line === "SMTP reject-noop AUTH 235").length, 2);
  assert.ok(!verifiedTrace.some((line) => line.includes(" NOOP ")));
  console.log("COMPATIBILITY: test passed and the account was saved after AUTH 235 on the NOOP-rejecting server.");

  const deliveryStart = trace().length;
  const result = await invoke("send_message", { req: {
    accountId: account.id, to: ["recipient@example.test"], cc: [], bcc: [],
    subject: "Issue 68 synthetic delivery", textBody: "Fixture data", htmlBody: "", attachments: [],
  } });
  assert.equal(result.outcome, "sent", JSON.stringify(result));
  const sentTrace = trace().slice(deliveryStart).filter((line) => line.startsWith("SMTP"));
  assert.ok(sentTrace.includes("SMTP reject-noop AUTH 235"));
  assert.ok(sentTrace.includes("SMTP reject-noop MAIL 250"));
  assert.ok(sentTrace.includes("SMTP reject-noop RCPT 250"));
  assert.ok(sentTrace.includes("SMTP reject-noop DATA 250"));
  console.log("DELIVERY: the newly added account sent one synthetic message.");

  for (const [scenario, code] of [["reject-auth", 535], ["unconfirmed-auth", 250]]) {
    mode(scenario);
    const email = scenario + "@example.test";
    await openCustom(email);
    const last = trace().length;
    await click("^(添加邮箱|Add account)$");
    const authFailure = await notice("^(IMAP 已通过，但|IMAP passed, but).*" + code);
    assert.equal(await findAccount(email), undefined);
    assert.ok(trace().slice(last).includes("SMTP " + scenario + " AUTH " + code));
    assert.ok(!trace().slice(last).some((line) => line.includes(" NOOP ")));
    console.log("AUTH CONTROL: " + authFailure);
    await app(() => document.querySelector('[role="dialog"] button:has(.lucide-x)').click());
    await waitFor(() => app(() => !document.querySelector('[role="dialog"]:has(#waft-account-email)')), "Close the rejected mailbox dialog");
  }

  mode("close-after-quit");
  const closing = "close-after-quit@example.test";
  await openCustom(closing);
  await click("^(添加邮箱|Add account)$");
  await waitFor(() => findAccount(closing), "AUTH success was lost when the server closed after QUIT");
  console.log("CLEANUP: saved the account even though the server closed without a QUIT reply.");

} finally {
  clearTimeout(watchdog);
  socket.close();
}
