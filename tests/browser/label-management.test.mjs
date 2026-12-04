import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { availableEngines, buildTestBundle } from "./engines.mjs";

let bundle;
for (const engine of availableEngines()) {
  test(engine.name + ": sidebar label edits, hiding and server refresh", async (t) => {
    if (!engine.path) {
      if (process.env.WAFT_REQUIRE_BROWSER === "1") assert.fail(engine.missing);
      return t.skip(engine.missing);
    }
    const browser = await engine.launch();
    try {
      const page = await browser.openPage();
      const read = (expr) => page.evaluate(expr);
      const act = (expr) => read(expr + "; void 0");
      const until = async (expr) => {
        for (let i = 0; i < 100; i++) {
          if (await read(expr)) return;
          await delay(35);
        }
        assert.fail("Expected " + expr);
      };
      await act((await (bundle ??= buildTestBundle("label-management.tsx", "fixture"))) + "\nfixture.open()");

      await act('fixture.menu("custom")');
      await until('!!document.querySelector("[role=menuitem]")');
      await act('fixture.choose("重命名")');
      await until('document.activeElement?.id === "label-rename-input"');
      assert.equal(await read('document.activeElement.value'), "Project");
      await act('fixture.rename("used")');
      await act('document.querySelector("form button[type=submit]").click()');
      await until('document.querySelector("[role=alert]")?.textContent === "此名称已被使用"');
      await act('fixture.rename("Renamed")');
      await act('document.querySelector("form button[type=submit]").click()');
      await until('document.querySelector("[data-drop-folder=custom]")?.textContent === "Renamed"');

      await act('fixture.menu("custom")');
      await until('!!document.querySelector("[role=menuitem]")');
      await act('fixture.choose("删除标签")');
      await until('!!document.querySelector("dialog[open]")');
      assert.ok(await read('document.querySelector("dialog[open]").textContent.includes("邮件会保留")'));
      await act('document.querySelector("dialog[open] button").click()');
      await until('!document.querySelector("dialog[open]")');
      assert.deepEqual(await read("fixture.history()"), ["rename_folder"]);

      await act('document.querySelector("[data-drop-folder=system]").click()');
      await until('fixture.activeFolder() === "system"');
      await act('fixture.menu("system")');
      await until('!!document.querySelector("[role=menuitem]")');
      assert.deepEqual(await read('[...document.querySelectorAll("[role=menuitem]")].map(item => item.textContent.trim())'), ["隐藏标签"]);
      await act('fixture.choose("隐藏标签")');
      await until('!document.querySelector("[data-drop-folder=system]") && fixture.activeFolder() === null');
      await act('document.querySelector("details summary").click()');
      assert.equal(await read('document.querySelector("details button").getAttribute("aria-label")'), "恢复显示 Priority");
      await act('document.querySelector("details button").click()');
      await until('!!document.querySelector("[data-drop-folder=system]")');

      await act('document.querySelector("[data-drop-folder=custom]").click()');
      await until('fixture.activeFolder() === "custom"');
      await act("fixture.replaceFromWeb()");
      await until('!document.querySelector("[data-drop-folder=custom]") && fixture.activeFolder() === null');
      await until('!!document.querySelector("[data-drop-folder=new]")');
      await act('fixture.menu("new")');
      await until('!!document.querySelector("[role=menuitem]")');
      await act('fixture.choose("删除标签")');
      await until('!!document.querySelector("dialog[open]")');
      await act('document.querySelector("dialog[open] button:last-child").click()');
      await until('!document.querySelector("[data-drop-folder=new]")');
      assert.deepEqual(await read("fixture.history()"), ["rename_folder", "set_folder_hidden", "set_folder_hidden", "delete_folder"]);
    } finally {
      await browser.close();
    }
  });
}
