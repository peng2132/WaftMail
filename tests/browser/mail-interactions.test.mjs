import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { availableEngines, buildTestBundle } from "./engines.mjs";

let bundle;
for (const engine of availableEngines()) {
  test(engine.name + ": address entry, send confirmation, account validation and custom snooze", async (t) => {
    if (!engine.path) {
      if (process.env.WAFT_REQUIRE_BROWSER === "1") assert.fail(engine.missing);
      return t.skip(engine.missing);
    }
    const browser = await engine.launch();
    try {
      const page = await browser.openPage();
      const read = (expr) => page.evaluate(expr);
      const run = (method, ...args) => read("fixture." + method + "(" + args.map(arg => JSON.stringify(arg)).join(",") + "); void 0");
      const until = async (expr) => {
        for (let i = 0; i < 100; i++) {
          if (await read(expr)) return;
          await delay(35);
        }
        assert.fail("Expected " + expr);
      };
      await read((await (bundle ??= buildTestBundle("mail-interactions.tsx", "fixture"))) + "\n;void 0");
      await run("open", "compose");
      const field = (name) => 'input[role=combobox][aria-label="' + name + '"]';
      await until("!!document.querySelector('[role=combobox]')");
      for (const name of ["收件人", "抄送", "密送"]) {
        if (name !== "收件人") await run("click", name);
        const selector = field(name);
        if (name === "收件人") {
          await run("type", selector, "old");
          await delay(120);
        }
        await run("type", selector, "林");
        await run("key", selector, "Enter", true);
        await until("document.querySelector('[role=option]')?.textContent.includes('lin1@example.test')");
        await delay(250);
        assert.equal(await read("document.querySelector('[role=combobox]:focus')?.value"), "林");
        assert.equal(await read("document.querySelector('[role=option]').textContent.includes('stale')"), false);
        await run("key", selector, "ArrowDown");
        if (name === "抄送") await run("key", selector, "ArrowDown");
        await run("key", selector, "Enter");
        await until("document.querySelector(" + JSON.stringify(selector) + ").value === ''");
      }
      await run("paste", field("密送"), "extra@example.test；EXTRA@example.test; remove@example.test");
      await until("!!document.querySelector('[title=\"remove@example.test\"]')");
      await run("key", field("密送"), "Backspace");
      await until("document.activeElement?.getAttribute('role') === 'row'");
      await run("key", ":focus", "Delete");
      await until("!document.querySelector('[title=\"remove@example.test\"]')");
      await run("click", "发送");
      await until("!!document.querySelector('dialog[open]')");
      let dialog = await read("document.querySelector('dialog').innerText");
      for (const part of ["正文提到了附件", "邮件主题是空的", "sender@example.test", "lin2@example.test", "extra@example.test"]) assert.ok(dialog.includes(part), part);
      await run("click", "返回编辑");
      assert.equal(await read("fixture.deliveries().length"), 0);
      await run("click", "发送");
      await run("click", "确认发送");
      await until("fixture.deliveries().length === 1");
      assert.deepEqual(await read("fixture.deliveryDelays()"), [0]);
      const sent = (await read("fixture.deliveries()"))[0];
      assert.deepEqual([sent.to, sent.cc, sent.bcc], [["lin1@example.test"], ["lin2@example.test"], ["lin1@example.test", "extra@example.test"]]);

      await run("open", "account");
      await run("click", "自定义邮箱");
      await until("!!document.querySelector('#waft-account-email')");
      await run("type", "#waft-account-email", "invalid");
      await run("type", "#waft-account-password", "synthetic");
      await until("!!document.getElementById('waft-email-error')");
      await run("type", "#waft-account-email", "demo@example.test");
      for (const port of ["imap", "smtp"]) {
        await run("type", "#waft-" + port + "-port", "99999");
        await until("!!document.querySelector('#waft-" + port + "-port-error')");
        assert.ok(await read("[...document.querySelectorAll('button')].filter(b=>/^(添加邮箱|测试收发连接)/.test(b.textContent.trim())).every(b=>b.disabled)"));
        await run("type", "#waft-" + port + "-port", "993");
      }
      await run("click", "测试收发连接");
      await until("document.body.innerText.includes('Fixture timeout')");
      assert.equal((await read("fixture.accountsSubmitted()"))[0].args.serverConfig.pop3, undefined);

      await run("select", "#waft-incoming-protocol", "pop3");
      await until("document.querySelector('#waft-pop3-port')?.value === '995'");
      await run("select", "#waft-incoming-security", "starttls");
      await until("document.querySelector('#waft-pop3-port')?.value === '110'");
      await run("select", "#waft-incoming-protocol", "imap");
      await until("document.querySelector('#waft-imap-port')?.value === '993'");
      await run("click", "探测");
      await until("document.body.innerText.includes('使用 POP3 继续')");
      await run("click", "使用 POP3 继续");
      await until("document.querySelector('#waft-incoming-protocol')?.value === 'pop3'");
      assert.deepEqual(await read("['#waft-incoming-host','#waft-pop3-port','#waft-incoming-security'].map(s=>document.querySelector(s).value)"), [
        "pop.example.test", "110", "starttls",
      ]);
      await run("type", "#waft-pop3-port", "99999");
      await until("!!document.querySelector('#waft-pop3-port-error')");
      await run("select", "#waft-incoming-security", "tls");
      await run("type", "#waft-pop3-port", "465");
      await run("click", "测试收发连接");
      await until("document.body.innerText.includes('这个端口提供的是 SMTP 发信服务，请填写 POP3 收信端口。')");
      assert.deepEqual((await read("fixture.accountsSubmitted()")).map((item) => item.command), [
        "test_imap_connection", "test_imap_connection",
      ]);
      await run("select", "#waft-incoming-security", "starttls");
      await run("type", "#waft-pop3-port", "110");
      const settings = { host: "pop.example.test", port: 110, security: "starttls" };
      await run("click", "测试收发连接");
      await until("document.body.innerText.includes('Fixture POP3 passed')");
      assert.deepEqual((await read("fixture.accountsSubmitted()"))[2].args.serverConfig.pop3, settings);
      await run("click", "添加邮箱");
      await until("fixture.accountsSubmitted().length === 4");
      const added = (await read("fixture.accountsSubmitted()"))[3];
      assert.equal(added.command, "add_password_account");
      assert.deepEqual(added.args.req.serverConfig.pop3, settings);
      await until("!document.querySelector('#waft-account-email')");

      await run("open", "account");
      await run("click", "自定义邮箱");
      await until("!!document.querySelector('#waft-account-email')");
      await run("type", "#waft-account-email", "demo@example.test");
      await run("click", "探测");
      await until("document.body.innerText.includes('使用 POP3 继续')");
      await run("click", "使用 POP3 继续");
      await until("document.querySelector('#waft-incoming-protocol')?.value === 'pop3'");
      await run("type", "#waft-account-password", "first-fixture-password");
      await run("type", "#waft-account-email", "demo@imap-only.example.test");
      await until("document.querySelector('#waft-incoming-host').value === ''");
      assert.equal(await read("document.querySelector('#waft-account-password').value"), "");
      await run("click", "测试收发连接");
      await run("click", "添加邮箱");
      assert.deepEqual(await read("fixture.accountsSubmitted()"), []);
      await run("click", "探测");
      await until("document.querySelector('#waft-incoming-host').value === 'imap.imap-only.example.test'");
      await run("type", "#waft-account-password", "second-fixture-password");
      await run("click", "添加邮箱");
      await until("fixture.accountsSubmitted().length === 1");
      const replaced = (await read("fixture.accountsSubmitted()"))[0].args.req.serverConfig;
      assert.equal(replaced.pop3, undefined);
      assert.equal(replaced.imapHost, "imap.imap-only.example.test");
      assert.equal(replaced.smtpHost, "smtp.imap-only.example.test");
      await until("!document.querySelector('#waft-account-email')");

      await run("open", "snooze");
      await run("click", "稍后提醒");
      await until("document.body.innerText.includes('自定义提醒时间')");
      await run("click", "自定义提醒时间");
      await until("!!document.querySelector('dialog[open] input')");
      await run("type", "dialog input", "2000-01-01T12:00");
      await run("click", "设置提醒");
      await until("!!document.getElementById('snooze-time-error')");
      assert.deepEqual(await read("fixture.pickedTimes()"), []);
      await run("type", "dialog input", "2090-01-05T15:30");
      await run("click", "设置提醒");
      await until("!document.querySelector('dialog[open]')");
      assert.deepEqual(await read("fixture.pickedTimes()"), [await read("new Date(2090, 0, 5, 15, 30).getTime()")]);

      await t.test("testing a model key leaves sorting off and history requires its own action", async () => {
        await run("open", "decision");
        await until("!!document.querySelector('input[type=password]')");
        await run("paste", "input[type=password]", "synthetic-api-key");
        await until("fixture.decisionSaves().length === 1");
        assert.deepEqual(await read("fixture.decisionSaves()"), [false]);
        assert.deepEqual(await read("fixture.backfillActions()"), []);
        await until("document.querySelector('[data-decision-status]')?.textContent.includes('密钥已保存')");
        await read("document.querySelector('[role=switch]').click()");
        await until("fixture.decisionSaves().length === 2");
        assert.deepEqual(await read("fixture.decisionSaves()"), [false, true]);
        await until("[...document.querySelectorAll('button')].some(b => b.textContent.includes('开始补分拣') && !b.disabled)");
        await run("click", "开始补分拣");
        await until("document.body.innerText.includes('停止补分拣')");
        await run("click", "停止补分拣");
        await until("document.body.innerText.includes('开始补分拣')");
        assert.deepEqual(await read("fixture.backfillActions()"), [true, false]);
      });
    } finally {
      await browser.close();
    }
  });
}
