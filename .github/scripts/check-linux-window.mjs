import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { inspectReplyBadge, inspectWideMail, wideMailIsReadable } from "./desktop-reader-fixture.mjs";
import { checkInstalledLabels } from "./desktop-label-fixture.mjs";
import { checkInstalledContacts } from "./desktop-contacts-fixture.mjs";
import { checkInstalledTextSelection } from "./desktop-text-selection-fixture.mjs";
import { checkInstalledAccountSync } from "./desktop-account-sync-fixture.mjs";
import { checkInstalledAi } from "./desktop-ai-fixture.mjs";

const [binary, directory] = process.argv.slice(2);
assert.ok(binary && directory && process.env.XDG_DATA_HOME, "Provide a binary, screenshot directory and isolated profile.");

const socket = createServer();
await new Promise((resolve, reject) => {
  socket.once("error", reject);
  socket.listen(0, "127.0.0.1", resolve);
});
const { port } = socket.address();
await new Promise((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
const driver = spawn("WebKitWebDriver", ["--host=127.0.0.1", "--port=" + port], {
  env: { ...process.env, TAURI_WEBVIEW_AUTOMATION: "true" },
  stdio: ["ignore", "inherit", "inherit"],
});

async function request(method, route, data) {
  const response = await fetch("http://127.0.0.1:" + port + route, {
    method,
    headers: { "Content-Type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
    signal: AbortSignal.timeout(45_000),
  }).catch((error) => {
    throw new Error(method + " " + route + ": " + error.message, { cause: error });
  });
  const { value } = await response.json();
  if (!response.ok || value?.error) throw new Error(method + " " + route + ": " + JSON.stringify(value));
  return value;
}

async function waitFor(read, accepts, description, seconds = 15) {
  const deadline = Date.now() + seconds * 1000;
  let result;
  while (Date.now() < deadline) {
    try {
      result = await read();
      if (accepts(result)) return result;
    } catch (error) {
      result = String(error);
    }
    await delay(120);
  }
  throw new Error(description + ": " + JSON.stringify(result));
}

let route;
let windowId;
const command = (method, endpoint, body) => request(method, route + endpoint, body);
const evaluate = (code) => command("POST", "/execute/sync", { script: "return " + code, args: [] });
const inboxRow = '[data-tour="list"] [role="button"]';
const inspect = String.raw`(() => {
  const reader = document.querySelector('[data-tour=reader]');
  const toolbar = reader?.querySelector('[data-tauri-drag-region]');
  const bounds = toolbar?.getBoundingClientRect();
  const active = reader?.querySelector("iframe")?.contentDocument?.body;
  const header = document.querySelector('[data-tour=list] h1');
  return {
    width: innerWidth, dark: document.documentElement.classList.contains("dark"),
    language: document.documentElement.lang, list: !!document.querySelector('[data-tour=list]'),
    reader: !!reader,
    platform: document.documentElement.dataset.windowPlatform,
    sidebar: document.querySelector('[data-tour=sidebar]')?.getBoundingClientRect().width > 0
      ? getComputedStyle(document.querySelector('[data-tour=sidebar]')).backgroundColor : null,
    subjectClipped: !!header && header.scrollWidth > header.clientWidth + 2,
    readable: !!active?.textContent.trim(),
    toolbarFits: !!bounds && [...toolbar.querySelectorAll("button")].every((button) => {
      const rect = button.getBoundingClientRect();
      return rect.width >= 24 && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
    }),
  };
})()`;

function snapshot(filename) {
  const path = join(directory, filename);
  execFileSync("import", ["-silent", "-window", "0x" + Number(windowId).toString(16), "-strip", path], { timeout: 10_000 });
  return readFileSync(path);
}

async function capture(filename) {
  // X11 can display the previous frame after WebKit has updated the DOM.
  let previous;
  await waitFor(() => {
    const png = snapshot(filename);
    if (png.length <= 4_096 || png.subarray(1, 4).toString() !== "PNG") {
      previous = undefined;
      return false;
    }
    const settled = previous?.equals(png);
    previous = png;
    return settled;
  }, Boolean, "Render the native window for " + filename);
}

try {
  await waitFor(() => request("GET", "/status"), (value) => value?.ready, "Start the loopback WebKitGTK driver");
  const session = await request("POST", "/session", {
    capabilities: { alwaysMatch: { pageLoadStrategy: "none", "webkitgtk:browserOptions": { binary, args: [] } } },
  });
  assert.ok(session.sessionId, "Open a session in the installed Waft executable.");
  route = "/session/" + session.sessionId;
  await waitFor(() => evaluate("!!window.__TAURI_INTERNALS__?.invoke"), Boolean, "Start the native Waft WebView");
  windowId = await waitFor(() => execFileSync("xdotool", ["search", "--onlyvisible", "--name", "^Waft$"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  }).trim(), (value) => /^\d+$/.test(value), "Locate the native Waft window");

  for (const [theme, width, height, language] of [
    ["light", 1280, 820, "en"],
    ["dark", 1280, 820, "en"],
    ["light", 740, 560, "zh-CN"],
    ["dark", 740, 560, "fr"],
  ]) {
    execFileSync("xdotool", ["windowsize", windowId, String(width), String(height)]);
    const wide = width === 740 && theme === "dark";
    if (wide) {
      execFileSync("python3", [
        fileURLToPath(new URL("./seed-wide-reader.py", import.meta.url)),
        join(process.env.XDG_DATA_HOME, "app.waftmail.desktop", "waftmail.sqlite"),
      ], { stdio: "inherit" });
    }
    await evaluate(`(async () => {
      const ipc = window.__TAURI_INTERNALS__;
      const settings = await ipc.invoke("get_settings");
      await ipc.invoke("save_settings", { settings: { ...settings, theme: ${JSON.stringify(theme)}, language: ${JSON.stringify(language)} } });
      localStorage.setItem("waftmail.firstRun.intro", "1");
      localStorage.setItem("waftmail.firstRun.tour", "1");
      localStorage.setItem("waftmail.theme", ${JSON.stringify(theme)});
      return true;
    })()`);
    await command("POST", "/refresh", {});
    await waitFor(() => evaluate(inspect), (view) => view.language === language && view.dark === (theme === "dark")
      && view.platform === "linux" && view.sidebar?.startsWith("rgb(")
      && Math.abs(view.width - width) <= 24 && view.list && !view.subjectClipped,
    "Lay out the installed inbox at " + width + "px in " + language);
    await waitFor(() => evaluate("!!document.querySelector(" + JSON.stringify(inboxRow) + ")"), Boolean, "Load the synthetic inbox");
    await waitFor(() => evaluate("document.fonts.status"), (status) => status === "loaded", "Load the interface fonts");
    const prefix = [theme, width, language].join("-");
    await capture(prefix + "-inbox.png");

    await evaluate("document.querySelector(" + JSON.stringify(inboxRow) + ").click()");
    await waitFor(() => evaluate(inspect), (view) => view.readable && view.toolbarFits
      && view.list === (width === 1280), "Open mail with a visible body and unclipped toolbar");
    await capture(prefix + "-reader.png");
    if (theme === "light") {
      const move = ({x, y}) => ["mousemove", "--window", windowId, String(Math.round(x)), String(Math.round(y))];
      await checkInstalledTextSelection({
        evaluate, waitFor, capture: (stage) => capture(prefix + "-" + stage + ".png"),
        drag: (start, end) => execFileSync("xdotool", [
          ...move(start), "mousedown", "1", "sleep", "0.08", ...move(end), "sleep", "0.08", "mouseup", "1",
        ]),
        rightClick: (point) => execFileSync("xdotool", [...move(point), "click", "3"]),
      });
    }
    if (wide) {
      await waitFor(() => evaluate(inspectWideMail), wideMailIsReadable, "Read the last column and dark text of a wide message");
      await waitFor(() => evaluate(inspectReplyBadge), Boolean, "Show the reply indicator in the installed narrow reader");
      await capture(prefix + "-last-column.png");
    }
    await checkInstalledLabels({
      evaluate, waitFor,
      database: join(process.env.XDG_DATA_HOME, "app.waftmail.desktop", "waftmail.sqlite"),
      reload: () => command("POST", "/refresh", {}),
      capture: (stage) => capture(prefix + "-" + stage + ".png"),
    });
    if (width === 1280 && theme === "light") {
      await checkInstalledAccountSync({
        evaluate, waitFor, language, capture: (stage) => capture(prefix + "-" + stage + ".png"),
      });
    }
    if (width === 740 && language === "zh-CN") {
      await checkInstalledContacts({
        evaluate, waitFor, capture: (stage) => capture(prefix + "-" + stage + ".png"),
      });
    }
    console.log(`Installed WebKitGTK layout passed in ${language}, ${theme}, ${width}px.`);
  }

  // The AI features, sorting and to-dos against a pretend AI service on this machine. Last,
  // so what they change in the sample mailbox stays out of the layout checks above.
  execFileSync("xdotool", ["windowsize", windowId, "1280", "820"]);
  await evaluate(`(async () => {
    const ipc = window.__TAURI_INTERNALS__;
    const settings = await ipc.invoke("get_settings");
    await ipc.invoke("save_settings", { settings: { ...settings, theme: "light", language: "zh-CN" } });
    localStorage.setItem("waftmail.theme", "light");
    return true;
  })()`);
  await command("POST", "/refresh", {});
  await waitFor(() => evaluate(inspect), (view) => view.language === "zh-CN" && !view.dark
    && Math.abs(view.width - 1280) <= 24 && view.list && view.reader, "Lay out the installed inbox for the AI checks");
  await waitFor(() => evaluate("!!document.querySelector(" + JSON.stringify(inboxRow) + ")"), Boolean, "Load the synthetic inbox");
  const mainHandle = await command("GET", "/window");
  await checkInstalledAi({
    platform: "Linux", evaluate, waitFor,
    capture: (stage) => capture("ai-" + stage + ".png"),
    // WebKitWebDriver reaches another window of the app through its window handle, if it lists one.
    composeWindow: async () => {
      const handle = await waitFor(async () => (await command("GET", "/window/handles")).find((h) => h !== mainHandle),
        Boolean, "Find the compose window", 20).catch(() => null);
      if (!handle) return null;
      await command("POST", "/window", { handle });
      return {
        evaluate,
        done: async () => {
          await waitFor(async () => (await command("GET", "/window/handles")).includes(handle), (open) => !open,
            "Close the compose window", 20).catch(() => {});
          await command("POST", "/window", { handle: mainHandle });
        },
      };
    },
  });
} catch (error) {
  if (windowId) {
    try { snapshot("failure.png"); } catch {}
  }
  throw error;
} finally {
  if (route) await command("DELETE", "").catch(() => {});
  driver.kill();
}
