import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { inspectReplyBadge, inspectWideMail, wideMailIsReadable } from "./desktop-reader-fixture.mjs";
import { checkInstalledLabels } from "./desktop-label-fixture.mjs";
import { checkInstalledContacts } from "./desktop-contacts-fixture.mjs";
import { checkInstalledTextSelection } from "./desktop-text-selection-fixture.mjs";
import { checkInstalledAccountSync } from "./desktop-account-sync-fixture.mjs";

const [port, theme, widthArg, language, screenshot, database, firstRun] = process.argv.slice(2);
const width = Number(widthArg);
const palette = JSON.parse(readFileSync(new URL("../../src/lib/windowsPalette.json", import.meta.url), "utf8"));
const surface = "rgb(" + palette[theme].surface.join(", ") + ")";

async function waitFor(read, accept, description, seconds = 15) {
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
}, 60_000);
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
  const capture = async (path) => {
    const result = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    writeFileSync(path, Buffer.from(result.data, "base64"));
  };

  if (firstRun === "check-first-run") {
    const welcome = await waitFor(() => evaluate(`(async () => {
      const button = document.querySelector(".waftmail-intro-enter[data-state=shown]");
      if (!button) return null;
      const settings = await window.__TAURI_INTERNALS__.invoke("get_settings");
      return {
        systemLanguage: navigator.language,
        appLanguage: document.documentElement.lang,
        savedLanguage: settings.language,
        label: button.textContent,
      };
    })()`), Boolean, "Wait for the installed app's first-run welcome screen");
    await capture(screenshot.replace(/\.png$/, "-first-launch.png"));
    assert.match(welcome.systemLanguage, /^en(?:-|$)/i);
    assert.deepEqual(
      [welcome.appLanguage, welcome.savedLanguage, welcome.label],
      ["zh-CN", "zh-CN", "开始使用"],
    );
    console.log("The installed app opened in Simplified Chinese on an English Windows desktop.");
  }

  // Set the theme through the same command used by Settings, then load the normal inbox.
  await waitFor(() => evaluate("(async () => {"
    + "const settings = await window.__TAURI_INTERNALS__.invoke('get_settings');"
    + "await window.__TAURI_INTERNALS__.invoke('save_settings', {settings: {...settings, theme: " + JSON.stringify(theme)
    + ", language: " + JSON.stringify(language) + "}});"
    + "localStorage.setItem('waftmail.firstRun.intro','1');"
    + "localStorage.setItem('waftmail.firstRun.tour','1');"
    + "localStorage.setItem('waftmail.theme'," + JSON.stringify(theme) + ");"
    + "return true; })()"), Boolean, "Apply the saved " + theme + " theme");
  await send("Emulation.setDeviceMetricsOverride", {
    width, height: width < 1280 ? 560 : 820, deviceScaleFactor: 1, mobile: false,
  });
  await send("Page.reload");

  const listRow = '[data-tour="list"] [role="button"]';
  await waitFor(() => evaluate("document.documentElement.lang === " + JSON.stringify(language)
    + " && !!document.querySelector(" + JSON.stringify(listRow) + ")"),
  Boolean, "Wait for the synthetic inbox in " + language);
  await evaluate("document.fonts.ready.then(() => true)");

  if (language === "zh-CN") {
    const threadIds = await evaluate(`(async () => {
      const { invoke } = window.__TAURI_INTERNALS__;
      const accounts = await invoke("list_accounts");
      if (accounts.length !== 1 || accounts[0].id !== "demo-waftmail" || accounts[0].provider !== "demo") {
        throw new Error("Use only the clean synthetic inbox for the layout test");
      }
      const rows = await invoke("list_threads", {
        accountId: "demo-waftmail", folderRole: "inbox", onlyUnread: false, hasAttachment: false,
      });
      return rows.map(({ id }) => id);
    })()`);
    assert.ok(threadIds.length > 0, "The demo inbox must contain mail before the check");
    const move = (action) => evaluate(`window.__TAURI_INTERNALS__.invoke("mutate_threads", {
      req: ${JSON.stringify({ threadIds, action })},
    }).then(() => true)`);
    const sync = (state) => evaluate(`window.__TAURI_INTERNALS__.invoke("plugin:event|emit", {
      event: "waftmail://sync-status", payload: ${JSON.stringify({
        accountId: "demo-waftmail", state, detail: "", pendingOpsCount: 0,
        progress: state === "syncing" ? { folder: "QA Inbox", completed: 2, total: 7 } : undefined,
      })},
    }).then(() => true)`);
    const empty = () => evaluate(`(() => {
      const list = document.querySelector('[data-tour="list"]');
      const label = [...list.querySelectorAll('div')].find((node) =>
        node.childElementCount === 0 && node.textContent.trim() === '收件箱已清空');
      if (!label) return null;
      const title = label.getBoundingClientRect();
      const progress = list.querySelector('[role=progressbar]');
      return { title: title.top, icon: label.previousElementSibling.getBoundingClientRect().top,
        bottom: title.bottom, progress: progress?.getAttribute('aria-valuenow') ?? null,
        progressY: progress?.getBoundingClientRect().top ?? null };
    })()`);
    try {
      await move("archive");
      const idle = await waitFor(empty, (state) => state?.progress === null, "Show the empty inbox without a sync footer");
      await capture(screenshot.replace(/\.png$/, "-empty-idle.png"));
      await sync("syncing");
      await waitFor(empty, (state) => state?.progress === "2", "Show synthetic sync progress");
      await delay(220);
      const syncing = await empty();
      await capture(screenshot.replace(/\.png$/, "-empty-syncing.png"));
      await sync("idle");
      const finished = await waitFor(empty, (state) => state?.progress === null, "Dismiss the sync footer");
      console.log(`${width}px empty inbox geometry ${JSON.stringify({ idle, syncing, finished })}`);
      assert.equal(syncing.progress, "2");
      assert.ok(syncing.progressY > syncing.bottom && syncing.progressY < (width < 1280 ? 560 : 820),
        "The progress footer should remain visible below the empty-state label");
      for (const position of [syncing, finished]) {
        assert.ok(Math.abs(position.title - idle.title) <= 0.5 && Math.abs(position.icon - idle.icon) <= 0.5,
          "Empty inbox moved when the sync footer changed");
      }
    } finally {
      await sync("idle");
      await move("unarchive");
      await waitFor(() => evaluate(`!!document.querySelector(${JSON.stringify(listRow)})`), Boolean, "Restore the demo inbox");
    }
  }

  const sidebarToggle = '[data-tour=sidebar] button:has(.lucide-panel-left)';
  const accountButton = '[data-tour=sidebar] button[aria-haspopup=dialog]';
  const menuOpen = () => evaluate("document.querySelector(" + JSON.stringify(accountButton) + ").getAttribute('aria-expanded') === 'true'");
  const clickButton = async (selector) => {
    const point = await evaluate(`(() => {
      const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
    }
  };
  const sidebarLayout = () => evaluate(`(() => {
    const pane = document.querySelector('[data-tour=sidebar]').getBoundingClientRect();
    const toggle = document.querySelector(${JSON.stringify(sidebarToggle)}).getBoundingClientRect();
    const account = document.querySelector(${JSON.stringify(accountButton)}).getBoundingClientRect();
    const center = (rect) => rect.top + rect.height / 2;
    return {
      width: Math.round(pane.width),
      toggleY: center(toggle) - pane.top,
      accountY: center(account) - pane.top,
      beside: account.right <= toggle.left && Math.abs(center(toggle) - center(account)) <= 1,
      below: account.top >= toggle.bottom && account.top - toggle.bottom <= 12,
    };
  })()`);
  const initialHeader = await waitFor(sidebarLayout, (s) => s.width === 64 || s.width === 220, "Settle the sidebar");
  const checkHeader = (s) => {
    assert.ok(s.toggleY > 0 && s.toggleY <= 32, "Keep the sidebar toggle in the first toolbar row: " + JSON.stringify(s));
    assert.ok(s.width === 64 ? s.below : s.beside, "Place the account beside the toggle, or immediately below it in the rail: " + JSON.stringify(s));
  };
  checkHeader(initialHeader);
  for (const targetWidth of [initialHeader.width === 64 ? 220 : 64, initialHeader.width]) {
    await clickButton(sidebarToggle);
    checkHeader(await waitFor(sidebarLayout, (s) => s.width === targetWidth, "Toggle the sidebar"));
    await clickButton(accountButton);
    await waitFor(menuOpen, Boolean, "Open the account menu");
    await clickButton(accountButton);
    await waitFor(menuOpen, (open) => !open, "Close the account menu");
  }

  const inspect = String.raw`(() => {
    const pane = (name) => document.querySelector("[data-tour=" + name + "]");
    const background = (element) => {
      for (let current = element; current; current = current.parentElement) {
        const color = getComputedStyle(current).backgroundColor;
        if (color !== "rgba(0, 0, 0, 0)") return color;
      }
      return "transparent";
    };
    const names = ["sidebar", "list", "reader"].filter((name) => pane(name));
    const colors = [document.documentElement, document.body, document.getElementById("root")].map(background);
    for (const name of names) {
      colors.push(background(pane(name)));
      colors.push(background(pane(name).querySelector("[data-tauri-drag-region]")));
    }
    const reader = pane("reader");
    const opened = !!reader?.querySelector("article");
    const toolbar = reader?.querySelector("[data-tauri-drag-region]");
    const frame = reader?.querySelector("iframe");
    const doc = frame?.contentDocument;
    const headline = pane("list")?.querySelector("h1");
    const groups = toolbar ? [...toolbar.children].map((group) => group.getBoundingClientRect()) : [];
    const overlaps = opened && groups[0].right > groups[1].left + 1;
    const clipped = opened && [...toolbar.querySelectorAll("button")].some((button) => {
      const bounds = button.getBoundingClientRect();
      const area = toolbar.getBoundingClientRect();
      return bounds.width < 24 || bounds.left < area.left || bounds.right > area.right;
    });
    return {
      names, colors, width: innerWidth,
      opened, overlaps, clipped,
      clippedTitle: !!headline && headline.scrollWidth > headline.clientWidth + 2,
      flowLabelVisible: !!pane("list")?.querySelector("[data-tour=flow] span")?.getClientRects().length,
      schemes: doc?.body ? [getComputedStyle(frame).colorScheme, doc.defaultView.getComputedStyle(doc.documentElement).colorScheme] : [],
      dark: document.documentElement.classList.contains("dark"),
      language: document.documentElement.lang,
      platform: document.documentElement.dataset.windowPlatform,
    };
  })()`;
  const assertAppearance = (actual) => {
    assert.equal(actual.platform, "windows");
    assert.equal(actual.dark, theme === "dark");
    assert.equal(actual.language, language);
    assert.equal(actual.width, width);
    assert.ok(actual.colors.every((color) => color === surface), JSON.stringify(actual));
    assert.ok(!actual.clippedTitle, "Inbox title should fit in " + language);
    if (width === 1280) assert.ok(actual.flowLabelVisible, "Keep the action label at desktop width");
  };
  assertAppearance(await evaluate(inspect));

  // Use the real inbox row to open a mail, including the narrow reader route.
  const narrow = width === 740;
  const wide = narrow && theme === "dark";
  await evaluate("document.querySelector(" + JSON.stringify(listRow) + ").click(); true");
  const opened = await waitFor(() => evaluate(inspect), (state) =>
    state.opened && state.schemes.length === 2 && (state.names.includes("list") !== narrow)
      && !state.overlaps && !state.clipped,
  "Open the selected mail");
  assertAppearance(opened);
  assert.deepEqual(opened.schemes, [theme, theme]);
  await capture(screenshot);
  if (theme === "light") {
    const mouse = (type, point, button, buttons) =>
      send("Input.dispatchMouseEvent", { type, ...point, button, buttons, clickCount: 1 });
    await checkInstalledTextSelection({
      evaluate, waitFor, capture: (stage) => capture(screenshot.replace(/\.png$/, "-" + stage + ".png")),
      drag: async (start, end) => {
        await mouse("mouseMoved", start, "none", 0);
        await mouse("mousePressed", start, "left", 1);
        await mouse("mouseMoved", end, "left", 1);
        await mouse("mouseReleased", end, "left", 0);
      },
      rightClick: async (point) => {
        await mouse("mouseMoved", point, "none", 0);
        await mouse("mousePressed", point, "right", 2);
        await mouse("mouseReleased", point, "right", 0);
      },
    });
  }
  if (wide) {
    await waitFor(() => evaluate(inspectWideMail), wideMailIsReadable, "Read the last column and dark text of a wide message");
    await waitFor(() => evaluate(inspectReplyBadge), Boolean, "Show the reply indicator in the installed narrow reader");
    await capture(screenshot.replace(/\.png$/, "-last-column.png"));
  }
  if (narrow) {
    const shortcut = { key: "k", code: "KeyK", windowsVirtualKeyCode: 75, modifiers: 2 };
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...shortcut });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...shortcut });
    await waitFor(() => evaluate("!!document.querySelector('[cmdk-input]')"), Boolean, "Open search with Ctrl+K");
    for (const type of ["rawKeyDown", "keyUp"]) {
      await send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    }
    await waitFor(() => evaluate("!document.querySelector('[cmdk-input]')"), Boolean, "Dismiss search");
    await evaluate("document.querySelector('[data-tour=reader] [data-tauri-drag-region] button').click(); true");
    await waitFor(() => evaluate("!!document.querySelector(" + JSON.stringify(listRow) + ")"), Boolean, "Return to the inbox");
  }
  await evaluate("document.querySelector('[data-tour=flow]').click(); true");
  const hints = await waitFor(() => evaluate(String.raw`[...document.querySelectorAll("button kbd")].map((key) => {
    const style = getComputedStyle(key);
    const {left, right, width} = key.getBoundingClientRect();
    return {
      key: key.textContent, foreground: style.color, background: style.backgroundColor,
      visible: left >= 0 && right <= innerWidth && width > 0, labelColor: getComputedStyle(key.closest("button")).color,
    };
  })`), (keys) => keys.length === 7, "Show the one-by-one processing shortcuts");
  // Blend the glass over the least favorable email color for the current theme.
  const dockBackground = await evaluate(`(() => {
    const paint = document.createElement("canvas").getContext("2d");
    paint.fillStyle = document.documentElement.classList.contains("dark") ? "white" : "black";
    paint.fillRect(0, 0, 1, 1);
    paint.fillStyle = getComputedStyle(document.querySelector("button kbd").closest(".waftmail-glass")).backgroundColor;
    paint.fillRect(0, 0, 1, 1);
    return "rgb(" + [...paint.getImageData(0, 0, 1, 1).data].slice(0, 3).join(", ") + ")";
  })()`);
  const luminance = (color) => {
    const rgb = color.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
    assert.ok(rgb, "Shortcut colors must be opaque: " + color);
    return rgb.slice(1).map((channel) => {
      const s = Number(channel) / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
  };
  for (const key of ["L", "I", "T", "R", "S", "Del"]) {
    const hint = hints.find((hint) => hint.key === key);
    assert.ok(hint?.visible, "Shortcut should be in the viewport: " + key);
    for (const [foreground, background] of [[hint.foreground, hint.background], [hint.labelColor, dockBackground]]) {
      const colors = [luminance(foreground), luminance(background)];
      assert.ok((Math.max(...colors) + 0.05) / (Math.min(...colors) + 0.05) >= 4.5, "Unreadable shortcut or action label: " + key);
    }
  }
  await capture(screenshot.replace(/\.png$/, "-shortcuts.png"));
  if (database) {
    await checkInstalledLabels({
      evaluate, waitFor, database, reload: () => send("Page.reload"),
      capture: (stage) => capture(screenshot.replace(/\.png$/, "-" + stage + ".png")),
    });
    if (width === 1280 && language === "zh-CN") {
      await checkInstalledAccountSync({
        evaluate, waitFor, language, capture: (stage) => capture(screenshot.replace(/\.png$/, "-" + stage + ".png")),
      });
    }
  }
  if (width === 740 && language === "zh-CN") {
    await checkInstalledContacts({ evaluate, waitFor,
      capture: (stage) => capture(screenshot.replace(/\.png$/, "-" + stage + ".png")),
    });
  }
  console.log("Installed WebView: " + language + ", " + theme + " at " + width + "px, matching surfaces and readable, separated toolbars.");
} finally {
  clearTimeout(watchdog);
  socket.close();
}
