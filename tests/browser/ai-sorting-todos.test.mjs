import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { availableEngines, buildTestBundle } from "./engines.mjs";

const cssDir = new URL("../../dist/assets/", import.meta.url);
const list = "[data-tour=list]";
const row = (index) => list + ' [data-thread-id="thread-' + index + '"]';
const q = (css) => "document.querySelector(" + JSON.stringify(css) + ")";

let bundle;
for (const engine of availableEngines()) {
  test(engine.name + ": reply to everyone, file conversations by hand, and write to-dos of one's own", async (t) => {
    if (!engine.path) {
      if (process.env.WAFT_REQUIRE_BROWSER === "1") assert.fail(engine.missing);
      return t.skip(engine.missing);
    }
    const browser = await engine.launch();
    try {
      const page = await browser.openPage();
      await page.setViewport?.(1280, 820);
      await page.startErrorCapture?.();
      const read = (expression) => page.evaluate(expression);
      const until = async (expression) => {
        for (let attempt = 0; attempt < 150; attempt++) {
          if (await read(expression)) return;
          await delay(30);
        }
        assert.fail("Missing state: " + expression + "\n" + (await read("document.body.innerText")).slice(0, 1500));
      };
      const run = (fn, ...args) => read("qa." + fn + "(" + args.map((arg) => JSON.stringify(arg)).join(",") + "); void 0");
      const results = () => read("qa.results()");
      const clickText = (selector, text) => until("(() => {const node=[...document.querySelectorAll(" +
        JSON.stringify(selector) + ")].find(n => n.textContent.trim() === " + JSON.stringify(text) +
        "); if (!node) return false; node.click(); return true;})()");
      const typeInto = (selector, value) => read("(() => {const input=" + q(selector) + "; input.focus();" +
        "Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input," + JSON.stringify(value) + ");" +
        "input.dispatchEvent(new Event('input',{bubbles:true}));})()");
      const press = (selector, key) => read(q(selector) + ".dispatchEvent(new KeyboardEvent('keydown',{key:" +
        JSON.stringify(key) + ",bubbles:true,cancelable:true})); void 0");
      const screenshot = async (name) => {
        const directory = process.env.WAFT_QA_SCREENSHOT_DIR;
        if (engine.name !== "Chromium" || !directory) return;
        mkdirSync(directory, { recursive: true });
        await delay(260);
        writeFileSync(path.join(directory, name + ".png"), await page.screenshot());
      };
      const css = readdirSync(cssDir).filter((file) => file.endsWith(".css"))
        .map((file) => readFileSync(new URL(file, cssDir), "utf8")).join("\n");
      assert.ok(css.length > 10_000);
      await read("document.head.appendChild(document.createElement('style')).textContent = " + JSON.stringify(css) + "; void 0");
      await read((await (bundle ??= buildTestBundle("ai-sorting-todos.tsx", "qa"))) + "\n;void 0");
      await run("mount");
      await until("!!" + q(row(1)));

      await t.test("the list marks mail waiting for an answer, and the mark can be set by hand", async () => {
        await until("!!" + q(row(0) + " [data-reply-badge]"));
        assert.equal(await read("!!" + q(row(1) + " [data-reply-badge]")), false);
        await screenshot("b2-01-reply-badge");
        await read(`(() => {
          const target = ${q(row(1) + " [role=button]")} ?? ${q(row(1))};
          const rect = target.getBoundingClientRect();
          target.dispatchEvent(new MouseEvent("contextmenu", {
            bubbles: true, cancelable: true, button: 2, clientX: rect.x + 12, clientY: rect.y + 12,
          }));
        })()`);
        await clickText("[role=menuitem]", "分类");
        await until("!!document.querySelector('[data-triage-menu]')");
        await screenshot("b2-02-category-menu");
        await clickText("[data-triage-menu] [role=menuitemcheckbox]", "待回复");
        await until("qa.results().filed.length === 1");
        assert.deepEqual((await results()).filed[0], { threadIds: ["thread-1"], needsReply: true });
        await until("!!" + q(row(1) + " [data-reply-badge]"));
        await until("!document.querySelector('[data-triage-menu]')");
      });

      await t.test("a conversation's category is changed from the reader", async () => {
        await run("readThread", 0);
        await until("!!" + q("[data-triage-tag]"));
        await read(q("[data-triage-tag]") + ".focus(); void 0");
        await press("[data-triage-tag]", "Enter");
        await clickText("[data-triage-tag-menu] [role=menuitem]", "通知");
        await until("qa.results().filed.length === 2");
        assert.deepEqual((await results()).filed[1], { threadIds: ["thread-0"], category: "notification" });
        // The menu fades out, then hands focus back to the tag; on a slow machine that would land
        // after the next step opens its popover, and focus leaving a popover closes it.
        await until("!document.querySelector('[data-triage-tag-menu]') && !!document.activeElement?.matches('[data-triage-tag]')");
      });

      await t.test("an AI reply can answer everyone in the conversation", async () => {
        await until("!!document.querySelector('button[aria-label=\"AI 智能回复\"]')");
        await read("document.querySelector('button[aria-label=\"AI 智能回复\"]').click(); void 0");
        await until("!!" + q("[data-ai-reply-to]"));
        assert.match(await read(q("[data-ai-reply-to]") + ".textContent"), /maya@example\.test/);
        assert.doesNotMatch(await read(q("[data-ai-reply-to]") + ".textContent"), /luca@example\.test/);
        await read(q("[role=switch]") + ".click(); void 0");
        await until(q("[role=switch]") + ".getAttribute('aria-checked') === 'true'");
        // The line fades out before the new one fades in, so for a moment there is none.
        await until("/luca@example\\.test/.test(" + q("[data-ai-reply-to]") + "?.textContent ?? '')");
        assert.match(await read(q("[data-ai-reply-to]") + ".textContent"), /design@example\.test/);
        assert.doesNotMatch(await read(q("[data-ai-reply-to]") + ".textContent"), /alex@example\.test/);
        const prompt = "input[placeholder=\"输入你的回复要点…\"]";
        await until("!!" + q(prompt));
        await typeInto(prompt, "同意预算");
        await read("setTimeout(() => " + q(prompt) + ".form.requestSubmit(), 0); void 0");
        await until("qa.results().opened.length === 1");
        const { replyRequests, opened } = await results();
        const audience = replyRequests[0].audience;
        assert.equal(audience.length, 3, JSON.stringify(audience));
        for (const address of ["maya@example.test", "luca@example.test", "design@example.test"]) {
          assert.ok(audience.some((entry) => entry.includes(address)), address);
        }
        assert.equal(opened[0].mode, "replyAll");
        assert.deepEqual([...opened[0].to].sort(), ["luca@example.test", "maya@example.test"]);
        assert.deepEqual(opened[0].cc, ["design@example.test"]);
        assert.deepEqual(opened[0].aiReply.audience, audience);
        assert.ok(opened[0].htmlBody.includes("预算我这边没有问题。"), opened[0].htmlBody);

        // Opened again, it answers the sender only until everyone is chosen again.
        await read("document.querySelector('button[aria-label=\"AI 智能回复\"]').click(); void 0");
        await until(q("[role=switch]") + "?.getAttribute('aria-checked') === 'false'");
        // The line fades from one set of names to the other; wait until only the sender is named.
        await until("[...document.querySelectorAll('[data-ai-reply-to]')].every(n => !n.textContent.includes('luca@example.test'))");
        await read(q("[role=switch]") + ".click(); void 0");
        // The line fades out before the new one fades in, so for a moment there is none.
        await until("/luca@example\\.test/.test(" + q("[data-ai-reply-to]") + "?.textContent ?? '')");
        await screenshot("b2-03-reply-all");
        await read("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); void 0");
      });

      await t.test("to-dos can be added and renamed in place", async () => {
        await run("showTodos");
        await until("!!document.querySelector('[data-mail-todos] [data-todo=todo-mail]')");
        await until("!!" + q("[data-add-todo] input"));
        await typeInto("[data-add-todo] input", "  预订会议室 ");
        await read("(" + q("[data-add-todo]") + ").requestSubmit(); void 0");
        await until("qa.results().added.length === 1");
        assert.deepEqual((await results()).added[0], { title: "预订会议室", accountId: null });
        await until("!!document.querySelector('[data-todo=todo-own-1]')");
        await until(q("[data-add-todo] input") + ".value === ''");
        assert.equal(await read("document.activeElement === " + q("[data-add-todo] input")), true);
        // A to-do written by hand has no message to open, so it names no subject.
        assert.equal(await read(q("[data-todo=todo-own-1]") + ".innerText.trim()"), "预订会议室");
        await screenshot("b2-04-todo-added");

        await read(q("[data-todo=todo-own-1] button[aria-label=修改待办]") + ".click(); void 0");
        await until("!!" + q("[data-todo-title-field]"));
        await until("document.activeElement === " + q("[data-todo-title-field]"));
        await typeInto("[data-todo-title-field]", "预订三楼会议室");
        await screenshot("b2-05-todo-editing");
        await press("[data-todo-title-field]", "Enter");
        await until("qa.results().renamed.length === 1");
        assert.deepEqual((await results()).renamed[0], { id: "todo-own-1", title: "预订三楼会议室" });
        await until(q("[data-todo=todo-own-1]") + ".innerText.includes('预订三楼会议室')");
        assert.equal(await read("!!" + q("[data-todo-title-field]")), false);

        // Escape leaves the title as it was.
        await read(q("[data-todo=todo-mail] button[aria-label=修改待办]") + ".click(); void 0");
        await until("!!" + q("[data-todo-title-field]"));
        await typeInto("[data-todo-title-field]", "不要保存");
        await press("[data-todo-title-field]", "Escape");
        await until("!" + q("[data-todo-title-field]"));
        assert.equal((await results()).renamed.length, 1);
        assert.match(await read(q("[data-todo=todo-mail]") + ".innerText"), /周六前保存手头的工作[\s\S]*系统维护通知/);
      });
      assert.deepEqual(page.getApplicationErrors?.() ?? [], []);
    } finally {
      await browser.close();
    }
  });
}
