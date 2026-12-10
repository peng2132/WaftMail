import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { availableEngines, buildTestBundle } from "./engines.mjs";

const cssDir = new URL("../../dist/assets/", import.meta.url);
const reader = "[data-tour=reader]";
const row = (id) => `[data-tour=list] [data-thread-id="${id}"]`;
const undo = "[...document.querySelectorAll('[data-sonner-toast] button')].find(button => button.textContent === '撤销')";

let bundle;
for (const engine of availableEngines()) {
  test(engine.name + ": a draft goes on its own and trashed mail returns to where it was", async (t) => {
    if (!engine.path && process.env.WAFT_REQUIRE_BROWSER !== "1") return t.skip(engine.missing);
    assert.ok(engine.path, engine.missing);
    const browser = await engine.launch();
    try {
      const page = await browser.openPage();
      await page.setViewport(1280, 820);
      const read = (expression) => page.evaluate(expression);
      const act = (expression) => read(expression + "; void 0");
      const until = async (expression) => {
        for (let attempt = 0; attempt < 150; attempt++) {
          if (await read(expression)) return;
          await delay(30);
        }
        assert.fail("Missing state: " + expression + "\n" + JSON.stringify(await read("qa.state()")));
      };
      const shows = (field, value) => until(`JSON.stringify(qa.state().${field}) === ${JSON.stringify(JSON.stringify(value))}`);
      const press = (css) => until(`(() => {
        const target = document.querySelector(${JSON.stringify(css)});
        if (!target) return false;
        target.click();
        return true;
      })()`);
      const quiet = async () => {
        await act("qa.clearToasts()");
        await until("document.querySelectorAll('[data-sonner-toast]').length === 0");
      };
      const shot = async (name) => {
        const directory = process.env.WAFT_QA_SCREENSHOT_DIR;
        if (!directory || !page.screenshot) return;
        await until(`!document.getAnimations().some(animation => animation.playState === "running"
          && animation.effect?.getTiming().iterations !== Infinity)`);
        mkdirSync(directory, { recursive: true });
        writeFileSync(join(directory, name + ".png"), await page.screenshot());
      };
      const css = readdirSync(cssDir).filter((file) => file.endsWith(".css"))
        .map((file) => readFileSync(new URL(file, cssDir), "utf8")).join("\n");
      assert.ok(css.length > 10_000);
      await act("document.head.appendChild(document.createElement('style')).textContent = " + JSON.stringify(css));
      await act(await (bundle ??= buildTestBundle("drafts-trash.tsx", "qa")));
      await act("qa.mount()");
      await shows("listed", ["question"]);

      // In the conversation: the draft has its own way out, and the mail it answers stays.
      await act('qa.select("question")');
      await shows("open", ["question-received", "draft:reply"]);
      assert.equal(await read("qa.state().discardButtons"), 1);
      await shot("draft-in-conversation");
      await press(`${reader} [data-discard-draft]`);
      await shows("open", ["question-received"]);
      assert.deepEqual(await read("qa.state().discards"), [{ threadIds: [], messageId: "draft:reply" }]);
      assert.deepEqual(await read("qa.state().mutations"), [], "nothing was moved to the Trash");
      assert.deepEqual(await read("qa.state().listed"), ["question"]);
      await until("qa.state().toast.includes('已舍弃草稿')");
      await shot("draft-discarded");
      // Undo writes the same draft again.
      await until(`!!(${undo})`);
      await act(`(${undo}).click()`);
      await shows("open", ["question-received", "draft:reply"]);
      assert.deepEqual(await read("qa.state().saves"), ["draft:reply"]);
      await quiet();

      // In Drafts, deleting the row discards the draft and leaves the received mail in the Inbox.
      await act('qa.open("drafts")');
      await shows("listed", ["question"]);
      await press(`${row("question")} button[aria-label="舍弃草稿"]`);
      await shows("listed", []);
      assert.deepEqual(await read("qa.state().discards[1]"), { threadIds: ["question"], messageId: null });
      assert.deepEqual(await read("qa.state().mutations"), []);
      await quiet();
      await act('qa.open("trash")');
      await shows("listed", ["deleted"]);
      await act('qa.open("inbox")');
      await shows("listed", ["question"]);
      await act('qa.select("question")');
      await shows("open", ["question-received"]);
      assert.equal(await read("qa.state().discardButtons"), 0);

      // In the Trash the delete control is a restore, in the list and in the reader.
      await act('qa.open("trash")');
      await shows("listed", ["deleted"]);
      await until(`!!document.querySelector(${JSON.stringify(row("deleted") + ' button[aria-label="恢复"]')})`);
      assert.equal(await read(`!!document.querySelector(${JSON.stringify(row("deleted") + ' button[aria-label="移至废纸篓"]')})`), false);
      await act('qa.select("deleted")');
      await until(`!!document.querySelector("${reader} [data-restore-thread]")`);
      await shot("trash-restore");
      await press(`${reader} [data-restore-thread]`);
      await shows("listed", []);
      assert.deepEqual(await read("qa.state().mutations"), [{ threadIds: ["deleted"], action: "restore" }]);
      await until("qa.state().toast.includes('已恢复到原来的位置')");
      await quiet();
      await act('qa.open("inbox")');
      await shows("listed", ["question", "deleted"]);

      // Deleting from a folder: undo restores to that folder instead of moving to the Inbox.
      await act('qa.open("label", "label-projects")');
      await shows("listed", ["filed"]);
      await press(`${row("filed")} button[aria-label="移至废纸篓"]`);
      await shows("listed", []);
      assert.deepEqual(await read("qa.state().mutations[1]"), { threadIds: ["filed"], action: "trash" });
      await until(`!!(${undo})`);
      await act(`(${undo}).click()`);
      await shows("listed", ["filed"]);
      assert.deepEqual(await read("qa.state().mutations[2]"), { threadIds: ["filed"], action: "restore" });
      await act('qa.open("inbox")');
      await shows("listed", ["question", "deleted"]);
    } finally {
      await browser.close();
    }
  });
}
