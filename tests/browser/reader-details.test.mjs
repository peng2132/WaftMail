import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { availableEngines, buildTestBundle } from "./engines.mjs";

let bundle;
for (const engine of availableEngines()) {
  test(engine.name + ": reader and flow expose recipients, security details and on-demand translation", async (t) => {
    if (!engine.path) {
      if (process.env.WAFT_REQUIRE_BROWSER === "1") assert.fail(engine.missing);
      return t.skip(engine.missing);
    }
    const browser = await engine.launch();
    try {
      const page = await browser.openPage();
      const read = (expression) => page.evaluate(expression);
      const checkSubjectHeader = async () => {
        const header = await read("document.querySelector('[data-tour=reader] h2').parentElement.textContent");
        assert.ok(header.includes("Design review on Friday"));
        assert.ok(header.includes("Follow-up"));
        assert.ok(!header.includes("ari@example.test"), "The mailbox account badge appeared beside the subject");
      };
      const until = async (expression) => {
        for (let attempt = 0; attempt < 100; attempt++) {
          if (await read(expression)) return;
          await delay(30);
        }
        assert.fail("Missing rendered state: " + expression);
      };
      await read((await (bundle ??= buildTestBundle("reader-details.tsx", "fixture"))) + "\n;void 0");
      for (const view of ["reader", "flow"]) {
        await read('fixture.open("' + view + '"); void 0');
        await until("!!document.querySelector('iframe')");
        if (view === "reader") await checkSubjectHeader();
        await until("document.body.innerText.includes('模型提示需核实')");
        assert.equal(await read("document.body.innerText.includes('催促你立刻操作')"), false);
        assert.equal(await read("document.body.innerText.includes('检测到外语邮件内容')"), false);
        await read("document.querySelector('button[title=\"收件人详情\"]').click()");
        await until("!!document.querySelector('[role=dialog][aria-label=\"收件人详情\"]')");
        const dialog = "document.querySelector('[role=dialog][aria-label=\"收件人详情\"]')";
        assert.equal(await read(dialog + ".querySelectorAll('li').length"), 34);
        for (const address of ["ari@example.test", "long-recipient-address-for-the-final-design-review@example.test", "sam@example.test"]) {
          assert.ok(await read(dialog + ".textContent.includes(" + JSON.stringify(address) + ")"));
        }
        await read("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
        await until("!" + dialog);
        await read("[...document.querySelectorAll('button')].find(b=>b.textContent.includes('模型提示需核实')).click()");
        await until("document.querySelector('[role=dialog]')?.innerText.includes('催促你立刻操作')");
        assert.ok(await read("document.querySelector('[role=dialog]').innerText.includes('本地风险分 0/100')"));
        await read("document.querySelector('[role=dialog] button[aria-label=\"关闭\"]').click()");
        await until("!document.querySelector('[role=dialog]')");
        assert.equal(await read("fixture.translations().length"), 0);
        await read("document.querySelector('button[aria-label=\"翻译邮件\"]').click()");
        await until("fixture.translations().length > 0");
        await read("fixture.nextMail(); void 0");
        await until("document.body.innerText.includes('未发现明显风险')");
        await delay(200);
        assert.equal(await read("fixture.translations().some(id=>id.startsWith('second'))"), false);
        assert.equal(await read("document.body.innerText.includes('模型提示需核实')"), false);
        await read('fixture.open("' + view + '","always"); void 0');
        await until("fixture.translations().length > 0");
        await read('fixture.open("' + view + '","manual",{hasLocalResult:false}); void 0');
        await until("document.body.innerText.includes('模型提示需核实')");
        await read("[...document.querySelectorAll('button')].find(b=>b.textContent.includes('模型提示需核实')).click()");
        await until("document.querySelector('[role=dialog]')?.innerText.includes('催促你立刻操作')");
        assert.ok(await read("document.querySelector('[role=dialog]').innerText.includes('本封邮件的风险检查暂不可用')"));
        assert.equal(await read("document.querySelector('[role=dialog]').innerText.includes('/100')"), false);
      }
      await read('fixture.open("reader","manual",{conversation:true}); void 0');
      await until("document.querySelectorAll('article').length===2");
      await checkSubjectHeader();
      await read("document.querySelectorAll('article')[1].querySelector('button[title=\"收件人详情\"]').click()");
      await until("!!document.querySelector('[role=dialog]')");
      assert.ok(await read("document.querySelectorAll('article')[1].querySelector('button[aria-label=\"折叠这封邮件\"]')?.getAttribute('aria-expanded') === 'true'"));
      assert.equal(await read("!!document.querySelector('article').querySelector('button[title=\"收件人详情\"]')"), false);

      await read('fixture.open("reader","manual",{layout:true}); void 0');
      const doc = "document.querySelector('iframe').contentDocument";
      await until("!!document.querySelector('iframe')?.contentDocument?.getElementById('low-contrast')");
      await t.test("wide mail can scroll to its final column", async () => {
        const metrics = await read(`(() => {
          const d = ${doc};
          return [d.defaultView.getComputedStyle(d.documentElement).overflowX, d.documentElement.scrollWidth, d.documentElement.clientWidth, d.documentElement.style.zoom];
        })()`);
        assert.ok(metrics[1] > metrics[2]);
        assert.equal(metrics[0], "auto");
        assert.equal(metrics[3], "1");
        await read(doc + ".scrollingElement.scrollLeft = " + doc + ".documentElement.scrollWidth");
        assert.ok(await read(doc + ".scrollingElement.scrollLeft > 0"));
        assert.ok(await read(`(() => {
          const d = ${doc};
          const range = d.createRange();
          range.selectNodeContents(d.querySelector('[data-waftmail-link="https://example.test/tail"]'));
          const bounds = range.getBoundingClientRect();
          return bounds.left >= 0 && bounds.right <= d.defaultView.innerWidth + 1;
        })()`));
      });
      await t.test("a mail with its own dark scheme keeps readable colors and corrects dark ink", async () => {
        const colors = await read(`(() => {
          const d = ${doc};
          return ["low-contrast", "good-contrast"].map(id => d.defaultView.getComputedStyle(d.getElementById(id)).color);
        })()`);
        assert.notEqual(colors[0], "rgb(7, 7, 7)");
        assert.equal(colors[1], "rgb(236, 236, 236)");
      });
      await t.test("attachments are visible on collapsed messages and reachable before the body", async () => {
        assert.ok(await read('!!document.querySelector("article header [title=\\"1 个附件\\"]")'));
        const beforeBody = await read(`(() => {
          const att = document.querySelector('[title="review-summary.pdf"]');
          return !!att && !!(att.compareDocumentPosition(document.querySelector('iframe')) & Node.DOCUMENT_POSITION_FOLLOWING);
        })()`);
        assert.ok(beforeBody);
      });
      await t.test("a history block is excluded from translation", async () => {
        await read("document.querySelector('button[aria-label=\"翻译邮件\"]').click()");
        await until("fixture.translationInput().some(html => html.includes('latest figures'))");
        assert.equal(await read("fixture.translationInput().some(html => html.includes('previous discussion'))"), false);
      });
      await t.test("an inline preview arrives without delaying the message body", async () => {
        for (const view of ["reader", "flow"]) {
          await read('fixture.open(' + JSON.stringify(view) + ',"manual",{inline:true}); void 0');
          await until("fixture.fetchingInline() && !!document.querySelector('iframe')?.contentDocument?.body?.textContent.includes('Welcome to the meeting')");
          assert.equal(await read(doc + ".getElementById('meeting-screenshot').getAttribute('src')"), "cid:screen@example.test");
          await read("window.inlineDocument = " + doc + "; void 0");
          await read("fixture.resolveInline(); void 0");
          await until(doc + ".getElementById('meeting-screenshot')?.src.startsWith('data:image/png;')");
          assert.ok(await read(doc + " === window.inlineDocument"));
          await read("delete window.inlineDocument");
        }
      });
      await t.test("rapidly leaving mail drops queued previews and prioritizes the current reader", async () => {
        await read('fixture.open("reader","manual",{inline:true}); void 0');
        await until("fixture.inlineRequests().length === 1");
        for (let index = 1; index <= 8; index++) {
          await read("fixture.selectInline(" + index + "); void 0");
          await until("document.querySelector('iframe')?.contentDocument?.body?.textContent.includes('example:graph:inline:" + index + "')");
        }
        assert.deepEqual(await read("fixture.inlineRequests()"), ["example:graph:inline", "example:graph:inline:1"]);
        await read("fixture.resolveInline(); void 0");
        await until("fixture.inlineRequests().length === 3");
        assert.equal(await read("fixture.inlineRequests()[2]"), "example:graph:inline:8");
        await read("fixture.resolveInline(); void 0");
        await until(doc + ".getElementById('meeting-screenshot')?.src.startsWith('data:image/png;')");
      });
    } finally {
      await browser.close();
    }
  });
}
