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
      await read((await (bundle ??= buildTestBundle("reader-details.tsx", "fixture", { styles: true }))) + "\n;void 0");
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
      // The frame corrects colours and sizes the page after its content is in place. A slow
      // machine can reach this line first, so wait for both before reading them.
      await until(`(() => {
        const d = ${doc};
        return d.documentElement.style.zoom === "1" && d.documentElement.scrollWidth > d.documentElement.clientWidth
          && d.defaultView.getComputedStyle(d.getElementById("low-contrast")).color !== "rgb(7, 7, 7)";
      })()`);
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

      const table = '<table style="min-width:1440px;table-layout:fixed"><tr><td id="first-cell" style="width:1120px">December</td>' +
        '<td id="last-cell" style="text-align:center"><a href="https://example.test/attendance">Final column</a></td></tr></table>';
      const fixedTable = '<div style="width:1440px"><h1>Attendance report</h1>' + table + '</div>';
      const openTemplate = async (view, body, marker) => {
        await read(`fixture.open(${JSON.stringify(view)},"manual",${JSON.stringify({body})}); void 0`);
        await until("document.querySelector('iframe')?.contentDocument?.documentElement?.dataset.waftmailBound === '1'");
        await until(`${doc}.getElementById(${JSON.stringify(marker)}) !== null`);
      };
      const frame = "document.querySelector('iframe')";
      await t.test("long mail expands and contracts with late images and text in both views", async () => {
        await page.setViewport(1330, 850);
        for (const view of ["reader", "flow"]) {
          await openTemplate(view, '<p id="copy">Short</p><img id="late"><p id="ending">End</p>', "ending");
          const fitsHeight = `${doc}.getElementById('ending').getBoundingClientRect().bottom <= ${frame}.clientHeight + 1`;
          await until(`${frame}.clientHeight < 300 && ${fitsHeight}`);
          const image = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="1800"/>');
          await read(`${doc}.getElementById('late').src = ${JSON.stringify(image)}; void 0`);
          await until(`${frame}.clientHeight >= 1800 && ${fitsHeight}`);
          await read(`${doc}.getElementById('copy').textContent = 'Longer text '.repeat(1200); void 0`);
          await until(`${frame}.clientHeight >= 3000 && ${fitsHeight}`);
          await read(`${doc}.getElementById('copy').textContent = 'Short'; ${doc}.getElementById('late').remove()`);
          await until(`${frame}.clientHeight < 300 && ${fitsHeight}`);
        }
      });
      const fits = `(() => {
        const d = ${doc};
        const cell = d.getElementById("last-cell").getBoundingClientRect();
        return cell.width > 0 && cell.left >= 0 && cell.right <= d.defaultView.innerWidth + 1;
      })()`;
      const slider = 'document.querySelector(\'input[aria-label="横向滚动邮件正文"]\')';
      await t.test("a fixed-width template fits the available width in both reading views", async () => {
        await page.setViewport(1330, 850);
        for (const view of ["reader", "flow"]) {
          await openTemplate(view, fixedTable, "last-cell");
          await until(`${frame}.clientWidth > 1150 && ${fits} && !${slider}`);
          assert.ok(await read(`Number(${doc}.documentElement.style.zoom) > 0.8`));
        }
      });
      await t.test("a clipped table is readable at desktop width and scrollable in a narrow reader", async () => {
        await page.setViewport(1330, 850);
        await openTemplate("reader", '<div style="width:100%;overflow:hidden">' + fixedTable + "</div>", "last-cell");
        await until(`${frame}.clientWidth > 1150 && ${fits}`);
        await page.setViewport(740, 560);
        await until(`!!${slider} && ${frame}.clientWidth <= 740 && !${fits}`);
        await until(`(() => {
          const control = ${slider};
          if (!control) return false;
          const rect = control.getBoundingClientRect();
          if (document.elementFromPoint(rect.right - 3, rect.top + rect.height / 2) !== control) return false;
          // Change the width and use the slider before React can render its new range.
          const doc = ${doc};
          doc.querySelector("table").style.minWidth = "1620px";
          doc.getElementById("first-cell").style.width = "1300px";
          const scroll = doc.scrollingElement;
          if (scroll.scrollWidth - scroll.clientWidth <= Number(control.max)) throw Error("Expected a stale slider range");
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(control, control.max);
          control.dispatchEvent(new Event("input", {bubbles: true}));
          return true;
        })()`);
        await until(`${doc}.scrollingElement.scrollLeft > 0 && ${fits}`);
        await until(`(() => {
          const link = document.querySelector('[role=link][aria-label="Final column"]')?.getBoundingClientRect();
          const frame = ${frame}.getBoundingClientRect();
          return link && link.left >= frame.left && link.right <= frame.right;
        })()`);
        await read(`${doc}.scrollingElement.scrollLeft = 0`);
        await until(`${slider}.valueAsNumber === 0 && !${fits}`);
        await page.setViewport(1330, 850);
        await until(`!${slider} && ${fits}`);
        await read("fixture.nextMail(); void 0");
        await until(`${frame}?.clientWidth === 716 && !${slider}`);
      });
      await t.test("a responsive wide picture and intentional vertical cropping retain their layout", async () => {
        await page.setViewport(1330, 850);
        const image = '<img id="photo" width="1440" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+rXCsAAAAASUVORK5CYII=">';
        await openTemplate("reader", image, "photo");
        await until(`${doc}.getElementById("photo").naturalWidth > 0`);
        assert.equal(await read(`${frame}.clientWidth`), 716);
        assert.equal(await read(`${doc}.getElementById("photo").clientWidth`), 716);
        assert.equal(await read(`!!${slider}`), false);
        await openTemplate("reader", '<div id="crop" style="overflow:hidden;height:12px">' + fixedTable + "</div>", "crop");
        assert.ok(await read(`${doc}.getElementById("crop").scrollHeight > 12`));
        assert.equal(await read(`${doc}.getElementById("crop").style.overflow`), "hidden");
        assert.equal(await read(`!!${slider}`), false);
      });
      await t.test("a wide quoted reply can scroll after it is expanded", async () => {
        await page.setViewport(740, 560);
        await openTemplate("reader", '<p id="lead">Current reply</p><div class="gmail_quote">' + fixedTable + "</div>", "lead");
        assert.equal(await read(`!!${slider}`), false);
        const toggleQuote = (label) => read(`[...document.querySelectorAll("button")]
          .find((button) => button.textContent.includes(${JSON.stringify(label)})).click()`);
        await toggleQuote("展开历史引用");
        await until(`!!${slider} && ${doc}.getElementById("last-cell").offsetWidth > 0`);
        await toggleQuote("收起引用内容");
        await until(`!${slider}`);
      });
      await t.test("a centered wide table keeps its first column reachable", async () => {
        await page.setViewport(740, 560);
        await openTemplate("reader", '<div style="display:flex;justify-content:center">' + table + '</div>', "first-cell");
        await until(`!!${slider} && ${doc}.getElementById("first-cell").getBoundingClientRect().left >= 0`);
      });
      await t.test("a wide right-to-left table scrolls to its left edge", async () => {
        await page.setViewport(740, 560);
        await openTemplate("reader", '<p dir="rtl">رسالة تجريبية</p><style>html{direction:rtl}</style>' + table, "last-cell");
        await until(`!!${slider} && Number(${slider}.min) < 0 && ${slider}.valueAsNumber === 0`);
        const point = await read(`(() => {
          const rect = ${slider}.getBoundingClientRect();
          return {x: rect.left + 3, y: rect.top + rect.height / 2};
        })()`);
        await page.pointer("down", point.x, point.y, "left", 1);
        await page.pointer("up", point.x, point.y, "left", 0);
        await until(`${doc}.scrollingElement.scrollLeft < 0 && ${fits}`);
      });
      await t.test("background trim keeps the current body and drops late history and prefetch results", async () => {
        await read("void fixture.trimDuringReads().then(result => window.trimResult = result)");
        await until("!!window.trimResult");
        assert.deepEqual(await read("window.trimResult"), {
          calls: ["active", "previous", "previous"], delivered: ["active", "previous"],
        });
      });
    } finally {
      await browser.close();
    }
  });
}
