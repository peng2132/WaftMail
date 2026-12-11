// The installed Windows app's AI features, driven through its WebView2 pages over the loopback
// debug port the installer smoke test opened. The compose window is a page of its own.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { checkInstalledAi } from "./desktop-ai-fixture.mjs";

const [port, directory] = process.argv.slice(2);
const watchdog = setTimeout(() => {
  console.error("The installed AI check did not finish in time.");
  process.exit(1);
}, 12 * 60_000);

async function waitFor(read, accept, description, seconds = 15) {
  const deadline = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await read();
      if (accept(last)) return last;
    } catch (error) {
      last = String(error);
    }
    await delay(150);
  }
  throw new Error(description + ": " + JSON.stringify(last));
}

const pages = async () => (await (await fetch("http://127.0.0.1:" + port + "/json/list")).json())
  .filter((target) => target.type === "page" && /^(?:https?:\/\/tauri\.localhost(?:\/|$)|tauri:)/.test(target.url));

async function connect(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  let serial = 0;
  const pending = new Map();
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", () => reject(new Error("Cannot connect to a Waft WebView")), { once: true });
  });
  socket.addEventListener("message", ({ data }) => {
    const response = JSON.parse(data);
    const callback = pending.get(response.id);
    if (!callback) return;
    pending.delete(response.id);
    if (response.error) callback.reject(new Error(response.error.message));
    else callback.resolve(response.result);
  });
  socket.addEventListener("close", () => {
    for (const callback of pending.values()) callback.reject(new Error("The WebView closed"));
    pending.clear();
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
  const capture = async (stage) => {
    const result = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    writeFileSync(join(directory, "ai-" + stage + ".png"), Buffer.from(result.data, "base64"));
  };
  const label = await waitFor(() => evaluate("window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? null"),
    Boolean, "Read the window label of a Waft WebView");
  return { target, label, send, evaluate, capture, close: () => socket.close() };
}

async function findPage(accept, description, seconds) {
  return waitFor(async () => {
    for (const target of await pages()) {
      const page = await connect(target);
      if (accept(page.label)) return page;
      page.close();
    }
    return null;
  }, Boolean, description, seconds);
}

const main = await findPage((label) => label === "main", "Find the installed Waft main WebView", 30);
try {
  await main.evaluate(`(async () => {
    const ipc = window.__TAURI_INTERNALS__;
    const settings = await ipc.invoke("get_settings");
    await ipc.invoke("save_settings", { settings: { ...settings, theme: "light", language: "zh-CN" } });
    localStorage.setItem("waftmail.firstRun.intro", "1");
    localStorage.setItem("waftmail.firstRun.tour", "1");
    localStorage.setItem("waftmail.theme", "light");
    return true;
  })()`);
  await main.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
  await main.send("Page.reload");
  await waitFor(() => main.evaluate("document.documentElement.lang === 'zh-CN' && !!document.querySelector('[data-tour=list] [role=button]')"),
    Boolean, "Load the synthetic inbox in Simplified Chinese", 30);
  await main.evaluate("document.fonts.ready.then(() => true)");

  await checkInstalledAi({
    platform: "Windows",
    evaluate: main.evaluate,
    waitFor,
    capture: main.capture,
    composeWindow: async () => {
      const page = await findPage((label) => label?.startsWith("compose-"), "Find the compose window's WebView", 30);
      return {
        evaluate: page.evaluate,
        capture: page.capture,
        done: async () => {
          await waitFor(async () => (await pages()).some((target) => target.id === page.target.id), (open) => !open,
            "Close the compose window", 20);
          page.close();
        },
      };
    },
  });
  console.log("Installed Windows app: the AI features, sorting, to-dos and the fixed address suffix passed.");
} finally {
  clearTimeout(watchdog);
  main.close();
}
