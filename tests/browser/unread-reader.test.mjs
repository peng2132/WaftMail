import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { availableEngines, buildTestBundle } from "./engines.mjs";

let bundle;
for (const engine of availableEngines()) {
  test(engine.name + ": reading unread mail keeps the selected conversation", async (t) => {
    if (!engine.path) {
      if (process.env.WAFT_REQUIRE_BROWSER === "1") assert.fail(engine.missing);
      return t.skip(engine.missing);
    }
    const browser = await engine.launch();
    try {
      const page = await browser.openPage();
      for (const width of [1250, 740]) {
        await page.evaluate("document.body.replaceChildren(); var f = document.createElement('iframe'); f.width="
          + width + "; f.height=660; document.body.append(f); void 0");
        const read = (expression) => page.evaluate("document.querySelector('iframe').contentWindow.eval("
          + JSON.stringify(expression) + ")");
        const until = async (condition) => {
          for (let i = 0; i < 100; i++) {
            if (await read(condition)) return;
            await delay(35);
          }
          assert.fail("At width " + width + " expected " + condition + " " + JSON.stringify(await read("fixture.state()")));
        };
        await read((await (bundle ??= buildTestBundle("unread-reader.tsx", "fixture"))) + "\n;void 0");
        await read("fixture.mount(); void 0");
        await until("fixture.state().rows.length === 3");
        await read("fixture.clickButton('Unread'); void 0");
        await until("fixture.state().unread");
        await read("fixture.clickLetter(1); void 0");
        await until("fixture.state().rows.join(',') === '0,2' && fixture.state().marked.join(',') === '1'");
        assert.equal(await read("fixture.state().selected"), "1", "mark-read refresh replaced the open reader");
        await until("fixture.state().rendered.includes('Unread sample Bravo')");
        if (width === 740) await read("fixture.goBack(); void 0");
        await until("!!fixture.mailRow(2)");
        await read("fixture.clickLetter(2); void 0");
        await until("fixture.state().rows.join(',') === '0' && fixture.state().marked.join(',') === '1,2'");
        assert.equal(await read("fixture.state().selected"), "2");
        await until("fixture.state().rendered.includes('Unread sample Charlie')");
        if (width === 1250) {
          await read("fixture.clickButton('All'); void 0");
          await until("!fixture.state().unread && fixture.state().rows.length === 3");
          await read("fixture.clickButton('Unread'); void 0");
          await until("fixture.state().unread && fixture.state().rows.join(',') === '0'");
          assert.equal(await read("fixture.state().selected"), "0", "a new filter scope picks a matching row");
        }
      }
    } finally {
      await browser.close();
    }
  });
}
