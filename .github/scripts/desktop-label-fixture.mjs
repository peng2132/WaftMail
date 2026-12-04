import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export async function checkInstalledLabels({ evaluate, waitFor, reload, capture, database }) {
  const seed = (stage) => execFileSync(process.platform === "win32" ? "python" : "python3", [
    fileURLToPath(new URL("./seed-labels.py", import.meta.url)), database, stage,
  ], { stdio: "inherit" });
  const selector = (id) => '[data-drop-folder="qa-label-' + id + '"]';
  const read = (expression) => evaluate(expression);
  const exists = (css) => "!!document.querySelector(" + JSON.stringify(css) + ")";
  const until = (expression, description) => waitFor(() => read(expression), Boolean, description);
  const click = (css) => read("document.querySelector(" + JSON.stringify(css) + ").click(); true");
  const menuItem = (icon) => '[role=menuitem]:has(.lucide-' + icon + ')';
  const customRow = selector("custom");
  const systemRow = selector("system");
  const title = '[data-tour="list"] h1';
  const reloadApp = async () => {
    const previousPage = await read("performance.timeOrigin");
    await reload();
    await until("performance.timeOrigin !== " + JSON.stringify(previousPage)
      + " && !!window.__TAURI_INTERNALS__?.invoke", "Wait for the new Waft document after reloading");
  };
  const openMenu = async (css) => {
    await read(`(() => {
      const row = document.querySelector(${JSON.stringify(css)});
      row.scrollIntoView({ block: "nearest" });
      const rect = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent("contextmenu", {
        clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
        button: 2, bubbles: true, cancelable: true,
      }));
      return true;
    })()`);
    await until("(() => { const menu = document.querySelector('[role=menu][data-state=open]');"
      + "return !!menu && Number(getComputedStyle(menu).opacity) >= 0.99; })()", "Open and render the label menu");
  };
  const checkBounds = async (css, controls = "button") => {
    const actual = await read(`(() => {
      const panel = document.querySelector(${JSON.stringify(css)});
      const bounds = panel.getBoundingClientRect();
      const items = [...panel.querySelectorAll(${JSON.stringify(controls)})]
        .map((element) => {
          const rect = element.getBoundingClientRect();
          return { visible: rect.width > 0 && rect.height > 0, fits:
            rect.left >= bounds.left - 2 && rect.right <= bounds.right + 2
            && rect.top >= bounds.top - 2 && rect.bottom <= bounds.bottom + 2,
            textFits: element.tagName === "INPUT" || element.scrollWidth <= element.clientWidth + 2,
          };
        });
      return { inside: bounds.left >= -1 && bounds.top >= -1 && bounds.right <= innerWidth + 1
        && bounds.bottom <= innerHeight + 1, items };
    })()`);
    assert.ok(actual.inside && actual.items.every((item) => item.visible && item.fits && item.textFits),
      "Clipped label controls: " + JSON.stringify({ css, actual }));
  };
  const openInbox = () => until(exists(title) + " && " + exists('[data-tour="list"] button[role="button"], [data-tour="list"] [role="button"]'),
    "Return to the synthetic inbox");

  seed("prepare");
  try {
    await reloadApp();
    await until(exists(customRow) + " && " + exists(systemRow), "Load editable and system labels");
    const footer = await read(`(() => {
      const label = document.querySelector('[data-tour="sidebar"] [data-tour="add-account"] span');
      const text = document.createRange();
      text.selectNodeContents(label);
      return { lines: text.getClientRects().length, clipped: label.scrollWidth > label.clientWidth + 2 };
    })()`);
    assert.deepEqual(footer, { lines: 1, clipped: false }, "Keep the localized add-account button on one line.");
    const truncate = await read(`(() => {
      const row = document.querySelector(${JSON.stringify(customRow)});
      const text = row.querySelector(".truncate");
      return text.scrollWidth > text.clientWidth && getComputedStyle(text).textOverflow === "ellipsis"
        && row.getBoundingClientRect().right <= row.closest("aside").getBoundingClientRect().right + 1;
    })()`);
    assert.ok(truncate, "The long label should fit the original sidebar and ellipsize its text.");

    await openMenu(customRow);
    assert.ok(await read(exists(menuItem("pencil")) + " && " + exists(menuItem("trash-2"))
      + " && !" + exists(menuItem("eye-off"))), "Show rename and delete for the custom label.");
    await checkBounds('[role=menu][data-state=open]', '[role=menuitem]');
    await capture("label-actions");

    await click(menuItem("pencil"));
    await until("document.activeElement?.id === 'label-rename-input'", "Focus the rename field");
    await until("Number(getComputedStyle(document.querySelector('[role=dialog]')).opacity) >= 0.99", "Render the rename dialog");
    assert.match(await read("document.activeElement.value"), /Product planning and handoff/);
    await checkBounds('[role=dialog]', "input, button");
    await capture("label-rename");
    await click('[role=dialog] form button[type=button]');
    await until("!" + exists("#label-rename-input"), "Cancel rename");

    await openMenu(customRow);
    await click(menuItem("trash-2"));
    await until(exists("dialog[open]"), "Open the Gmail label deletion confirmation");
    assert.ok(await read("document.activeElement === document.querySelector('dialog[open] button')"),
      "Put focus on Cancel before a destructive action.");
    await checkBounds("dialog[open]", "button, dd");
    await capture("label-delete");
    await click("dialog[open] button");
    await until("!" + exists("dialog[open]") + " && " + exists(customRow), "Cancel deletion and keep the label");

    await openMenu(systemRow);
    assert.ok(await read(exists(menuItem("eye-off")) + " && !" + exists(menuItem("pencil"))
      + " && !" + exists(menuItem("trash-2"))), "Expose only Hide for the system label.");
    await checkBounds('[role=menu][data-state=open]', '[role=menuitem]');
    await capture("label-system");
    await click(menuItem("eye-off"));
    await until("!" + exists(systemRow) + " && " + exists("[data-tour=sidebar] details summary"), "Hide the system label");
    assert.equal(await read(`(async () => (await window.__TAURI_INTERNALS__.invoke("list_folders"))
      .find((folder) => folder.id === "qa-label-system").isHidden)()`), true);
    await click("[data-tour=sidebar] details summary");
    await read("document.querySelector('[data-tour=sidebar] details button').scrollIntoView({block:'nearest'}); true");
    await checkBounds("[data-tour=sidebar] details[open]", "summary, button");
    await capture("label-hidden");
    await click("[data-tour=sidebar] details button");
    await until(exists(systemRow), "Restore the hidden system label");
    assert.equal(await read(`(async () => (await window.__TAURI_INTERNALS__.invoke("list_folders"))
      .find((folder) => folder.id === "qa-label-system").isHidden)()`), false);

    await click(customRow);
    await until(`document.querySelector(${JSON.stringify(title)})?.textContent.includes("Product planning")`, "Select the old custom label");
    seed("refresh");
    await read(`window.__TAURI_INTERNALS__.invoke("plugin:event|emit", {
      event: "waftmail://data-changed",
      payload: { accountId: "demo-waftmail", accountChanged: false, foldersChanged: true, threadIds: [] },
    }).then(() => true)`);
    await until(exists(selector("renamed")) + " && !" + exists(customRow), "Replace the externally renamed label");
    await openInbox();
    console.log("Installed label menu, rename and deletion dialogs, persisted hide/restore and catalog refresh passed.");
  } finally {
    seed("restore");
    await reloadApp();
    await openInbox();
  }
}
