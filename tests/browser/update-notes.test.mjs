import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { availableEngines, buildTestBundle } from "./engines.mjs";

const cssDir = new URL("../../dist/assets/", import.meta.url);

let bundle;
for (const engine of availableEngines()) {
  test(engine.name + ": the update lists every missed version before it restarts", async (t) => {
    if (!engine.path && process.env.WAFT_REQUIRE_BROWSER !== "1") return t.skip(engine.missing);
    assert.ok(engine.path, engine.missing);
    const browser = await engine.launch();
    try {
      const page = await browser.openPage();
      await page.setViewport(1100, 760);
      const read = (expression) => page.evaluate(expression);
      const act = (expression) => read(expression + "; void 0");
      const until = async (expression) => {
        for (let attempt = 0; attempt < 150; attempt++) {
          if (await read(expression)) return;
          await delay(30);
        }
        assert.fail("Missing state: " + expression);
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
      await act((await (bundle ??= buildTestBundle("update-notes.tsx", "updates"))));

      // Two versions behind: the sidebar's restart button opens the notes instead of restarting.
      await act("updates.mount()");
      await until('!!document.querySelector("[data-desktop-update]")');
      await shot("update-card");
      await act('updates.click("重启更新", "[data-desktop-update]")');
      await until("!!updates.notes()");
      assert.deepEqual(await read("updates.history_()"), []);
      assert.deepEqual(await read("updates.notes()"), {
        title: "更新到 Waft 0.4.7",
        since: "自 0.4.5 以来的更新内容",
        versions: "2 个版本 · 0.4.6 – 0.4.7",
        groups: [
          { heading: "新功能1", points: ["废纸篓里的邮件可以放回删除前的位置。0.4.7"] },
          { heading: "改进2", points: ["打开长邮件更快。0.4.6", "搜索结果按相关度排列。0.4.6"] },
          { heading: "修复2", points: ["修复回复草稿删不掉的问题。0.4.7", "修复附件名显示成乱码的问题。0.4.6"] },
        ],
        plain: [],
        buttons: ["关闭", "稍后", "重启更新"],
      });
      await shot("update-notes-two-versions");

      // Only the dialog's button installs the update.
      await act('updates.click("重启更新", "[role=dialog]")');
      assert.deepEqual(await read("updates.history_()"), ["restart"]);

      // "Later" leaves a small entry in the sidebar that opens the same notes again.
      await act('updates.click("稍后", "[role=dialog]")');
      await until("!updates.notes()");
      await until('!document.querySelector("[data-desktop-update]")');
      await act('updates.click("发现新版 Waft 0.4.7")');
      await until("!!updates.notes()");
      assert.equal(await read("updates.notes().groups.length"), 3);
      await act('updates.click("关闭", "[role=dialog]")');
      await until("!updates.notes()");

      // Three versions behind, in English.
      await act('updates.mount({ from: "0.4.4", language: "en" })');
      await act('updates.click("Waft 0.4.7 is available")');
      await until("!!updates.notes()");
      const english = await read("updates.notes()");
      assert.equal(english.since, "What’s new since 0.4.4");
      assert.equal(english.versions, "3 versions · 0.4.5 – 0.4.7");
      assert.deepEqual(english.groups.map((group) => group.heading), ["New2", "Improved2", "Fixed2"]);
      assert.equal(english.groups[0].points[1], "Updates list what changed in every missed version.0.4.5");
      await shot("update-notes-english");
      await act('updates.click("Close", "[role=dialog]")');
      await until("!updates.notes()");

      // One version behind: no version tags, nothing to count.
      await act('updates.mount({ from: "0.4.6", collapsed: true })');
      await act('updates.click("发现新版 Waft 0.4.7")');
      await until("!!updates.notes()");
      const single = await read("updates.notes()");
      assert.equal(single.versions, null);
      assert.deepEqual(single.groups, [
        { heading: "新功能1", points: ["废纸篓里的邮件可以放回删除前的位置。"] },
        { heading: "修复1", points: ["修复回复草稿删不掉的问题。"] },
      ]);
      await act('updates.click("关闭", "[role=dialog]")');
      await until("!updates.notes()");

      // A manifest without the history still shows the notes of the offered version.
      await act('updates.mount({ plain: true, collapsed: true })');
      await act('updates.click("发现新版 Waft 0.4.7")');
      await until("!!updates.notes()");
      const plain = await read("updates.notes()");
      assert.equal(plain.since, null);
      assert.deepEqual(plain.groups, []);
      assert.deepEqual(plain.plain, ["废纸篓里的邮件可以放回删除前的位置。", "修复回复草稿删不掉的问题。"]);
    } finally {
      await browser.close();
    }
  });
}
