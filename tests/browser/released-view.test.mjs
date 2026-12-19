import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { availableEngines, buildTestBundle } from "./engines.mjs";

let bundle;
const cssDir = new URL("../../dist/assets/", import.meta.url);
const [width, height] = [1250, 660];

for (const engine of availableEngines()) {
  test(engine.name + ": a page released in the background comes back where it was", async (t) => {
    if (!engine.path) {
      if (process.env.WAFT_REQUIRE_BROWSER === "1") assert.fail(engine.missing);
      return t.skip(engine.missing);
    }
    const browser = await engine.launch();
    try {
      const page = await browser.openPage();
      const css = readdirSync(cssDir).filter((file) => file.endsWith(".css"))
        .map((file) => readFileSync(new URL(file, cssDir), "utf8")).join("\n");
      assert.ok(css.length > 10_000);
      await page.setViewport?.(width, height);
      const read = (expression) => page.evaluate("document.querySelector('iframe').contentWindow.eval("
        + JSON.stringify(expression) + ")");
      const until = async (condition) => {
        for (let i = 0; i < 200; i++) {
          if (await read(condition)) return;
          await delay(35);
        }
        assert.fail("Expected " + condition + " " + JSON.stringify(await read("fixture.state()"))
          + " " + JSON.stringify(await read("fixture.released()")));
      };
      // A fresh frame is a fresh page: nothing of the previous one survives but what it handed over.
      const freshPage = async (handover, missed = null) => {
        await page.evaluate("document.body.replaceChildren(); document.body.style.margin='0';"
          + "var f = document.createElement('iframe'); f.style.border='0'; f.width=" + width
          + "; f.height=" + height + "; document.body.append(f); void 0");
        await read("document.head.appendChild(document.createElement('style')).textContent = "
          + JSON.stringify(css) + "; void 0");
        await read((await (bundle ??= buildTestBundle("released-view.tsx", "fixture"))) + "\n;void 0");
        await read("void fixture.mount(" + JSON.stringify(handover) + ", " + JSON.stringify(missed) + ")");
      };

      await freshPage(null);
      await until("fixture.state().status === 'ready' && fixture.state().rows === 120");
      await read("fixture.showUnreadOnly(); void 0");
      await until("fixture.state().unread && fixture.state().rows === 40");
      await read("fixture.open(27); void 0");
      await until("fixture.state().opened === '27' && fixture.state().readerHeight > 1200");
      await read("fixture.scroll('list', 1100); fixture.scroll('reader', 420); void 0");
      await until("fixture.state().listTop === 1100 && fixture.state().readerTop === 420");

      // With a dialog open the page stays, whatever the web view believes about being seen
      // (hiding a window does not reach the page on every desktop).
      for (const hidden of [false, true]) {
        await read("fixture.setHidden(" + hidden + "); fixture.setSettingsOpen(true); fixture.requestRelease(6); void 0");
        await delay(250);
        assert.equal((await read("fixture.released()")).releases, 0, "a page with settings open was released");
        await read("fixture.setSettingsOpen(false); void 0");
        await delay(400);
      }

      assert.deepEqual((await read("fixture.released()")).kept, ["6:overlayOpen", "6:overlayOpen"]);

      // Text typed into a field would be lost with the page, so it stays. A slider (the one
      // under a wide mail) or a read-only field holds nothing typed and does not keep it.
      await read("fixture.addField('text', 'half a thought'); fixture.requestRelease(5); void 0");
      await until("fixture.released().kept.includes('5:typedText')");
      assert.equal((await read("fixture.released()")).releases, 0, "a page with typed text was released");
      await read("fixture.clearFields(); fixture.addField('range', '3');"
        + " fixture.addField('text', 'shown, not typed', true); void 0");

      // At rest it hands over what it shows, naming the request it answers.
      await read("fixture.setHidden(false); fixture.requestRelease(7); void 0");
      await until("fixture.released().releases === 1");
      const { view, turn } = await read("fixture.released()");
      assert.equal(turn, 7);
      assert.equal(view.selectedThreadId, "27");
      assert.equal(view.onlyUnread, true);
      assert.equal(view.listScrollTop, 1100);
      assert.equal(view.readerScrollTop, 420);

      // The page built later starts from that view (it travels as JSON through the backend),
      // and shows how the sends ended that finished while no page was there.
      await freshPage(JSON.parse(JSON.stringify(view)), {
        deliveries: [
          { outcome: "failed", messageId: null, detail: "Synthetic send failure" },
          { unexpected: true },
          { outcome: "sent", messageId: "m1", detail: "Synthetic send done" },
        ],
        syncStatuses: [
          { accountId: "released-fixture", state: "error", detail: "Synthetic sync failure", pendingOpsCount: 0,
            progress: null, needsReview: false, needsReauth: false },
          { state: "error" },
        ],
      });
      await until("fixture.state().status === 'ready' && fixture.state().opened === '27'");
      const restored = await read("fixture.state()");
      assert.equal(restored.selected, "27");
      assert.equal(restored.unread, true);
      assert.equal(restored.rows, 40);
      assert.ok(restored.rendered.includes("Synthetic letter 27"), "the open mail is not shown");
      await until("fixture.state().listTop === 1100");
      await until("fixture.state().readerTop === 420");
      await until("fixture.notices().length === 2");
      assert.deepEqual(await read("fixture.syncs()"), ["released-fixture:error"]);
      assert.deepEqual((await read("fixture.notices()")).sort(),
        [["error", "Synthetic send failure"], ["success", "Synthetic send done"]]);
      // The view was taken once: nothing keeps pulling the page back to it afterwards.
      await read("fixture.scroll('reader', 80); void 0");
      await delay(400);
      assert.equal((await read("fixture.state()")).readerTop, 80, "the reader was pulled back");

      // Without a handed-over view a page starts as it always did.
      await freshPage(null);
      await until("fixture.state().status === 'ready' && fixture.state().rows === 120");
      assert.equal((await read("fixture.state()")).unread, false);
      assert.equal((await read("fixture.state()")).listTop, 0);
      assert.deepEqual(await read("fixture.notices()"), []);
      assert.deepEqual(await read("fixture.syncs()"), []);

      await read("fixture.refreshDeep(false); void 0");
      await until("fixture.refreshState().updated");
      assert.deepEqual(await read("fixture.refreshState()"), { sizes: [1], updated: true, more: true });
      await read("fixture.refreshDeep(true); void 0");
      await until("fixture.refreshState().updated");
      assert.deepEqual(await read("fixture.refreshState()"), { sizes: [1, 301], updated: true, more: false });

      // Click through the real palette. A stale hit must not read the other half of a thread.
      const choose = async (id) => {
        await read("fixture.search(); void 0");
        await until("!!document.querySelector('[cmdk-input]')");
        await read(`{
          const el = document.querySelector('[cmdk-input]');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'needle');
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }; void 0`);
        const row = `document.querySelector('[data-value="mail:${id}"]')`;
        await until("!!" + row);
        await read(row + ".click(); void 0");
        await until("!document.querySelector('[cmdk-input]')");
      };
      await choose("gone");
      await until("fixture.notices().some(([kind]) => kind === 'error')");
      assert.equal((await read("fixture.searchState()")).folder, "inbox");
      assert.deepEqual((await read("fixture.searchState()")).reads, []);
      // An independent page verifies a valid result without the stale-hit notice.
      await freshPage(null);
      await until("fixture.state().status === 'ready' && fixture.state().rows === 120");
      await choose("spam-hit");
      await until("fixture.searchState().reads.length > 0 && fixture.searchState().rowUnread !== undefined");
      assert.deepEqual(await read("fixture.notices()"), []);
      assert.deepEqual(await read("fixture.searchState()"), {
        folder: "spam", target: "spam-hit", reads: [["read", true, "spam-hit"]], rowUnread: false,
      });
      await until(`!!document.querySelector('[data-message-id="spam-hit"]')`);
      assert.equal(await read(`!!document.querySelector('[data-message-id="regular"]')`), false);
      await until(`!!document.querySelector('[data-message-id="spam-hit"] iframe')`);
      assert.equal(await read(`!!document.querySelector('[data-message-id="newest"] iframe')`), false);
      const directory = process.env.WAFT_QA_SCREENSHOT_DIR;
      if (directory && page.screenshot) {
        await delay(400);
        mkdirSync(directory, { recursive: true });
        writeFileSync(join(directory, "search-spam-hit.png"), await page.screenshot());
      }

      // A live click leaves spam and reveals the precise inbox letter, not its spam siblings.
      await read("fixture.setSettingsOpen(true)");
      await until("!!document.querySelector('[role=dialog]')");
      await read("void fixture.notificationClick('regular', true)");
      await delay(300);
      assert.equal((await read("fixture.notificationState()")).target, "spam-hit");
      assert.deepEqual((await read("fixture.searchState()")).reads, [["read", true, "spam-hit"]]);
      await read("fixture.setSettingsOpen(false)");
      await until("fixture.notificationState().target === 'regular'");
      assert.deepEqual(await read("fixture.notificationState()"), {
        account: "released-fixture", mode: "inbox", folder: "inbox", target: "regular",
      });
      await until(`!!document.querySelector('[data-message-id="regular"] iframe')`);
      await read("void fixture.notificationClick('gone')");
      await until("fixture.notices().some(([kind]) => kind === 'error')");
      assert.equal((await read("fixture.notificationState()")).target, "regular");

      // A click that rebuilt the page takes precedence over its restored selection.
      await freshPage(view, { notificationTarget: {
        accountId: "released-fixture", threadId: "42", messageId: "42",
      } });
      await until("fixture.state().opened === '42' && fixture.notificationState().target === '42'");
      await until(`!!document.querySelector('[data-message-id="42"] iframe')`);
    } finally {
      await browser.close();
    }
  });
}
