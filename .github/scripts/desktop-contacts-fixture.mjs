import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export async function checkInstalledContacts({ evaluate, waitFor, capture }) {
  const until = (code, description) => waitFor(() => evaluate(code), Boolean, description);
  const ipc = (name, args) => evaluate("window.__TAURI_INTERNALS__.invoke(" + JSON.stringify(name) + "," + JSON.stringify(args ?? {}) + ")");
  const button = (text) => "[...document.querySelectorAll('[role=dialog] button')].find(b=>b.textContent.trim()===" + JSON.stringify(text) + ")";
  const gear = '[data-tour="sidebar"] button:has(.lucide-settings)';
  await until("!!document.querySelector(" + JSON.stringify(gear) + ")", "Find settings in the installed sidebar");
  await evaluate("document.querySelector(" + JSON.stringify(gear) + ").click(); true");
  await until("!!(" + button("通用") + ")", "Open installed settings");

  await evaluate(button("通用") + ".click(); true");
  const notification = "document.getElementById([...document.querySelectorAll('[role=dialog] label')].find(el=>el.textContent==='新邮件通知')?.htmlFor)";
  await until(notification + "?.getAttribute('aria-checked') === 'true'", "Show the notification preference");
  await evaluate(notification + ".click(); true");
  await waitFor(() => ipc("get_settings"), (settings) => settings?.newMailNotifications === false, "Persist notifications turned off");
  await until(notification + "?.getAttribute('aria-checked') === 'false'", "Render the disabled preference");
  await evaluate(notification + ".click(); true");
  await waitFor(() => ipc("get_settings"), (settings) => settings?.newMailNotifications === true, "Persist notifications turned back on");

  await evaluate(button("联系人") + ".click(); true");
  const picker = '[role="dialog"] input[type="file"][aria-label="导入联系人"]';
  await until("!!document.querySelector(" + JSON.stringify(picker) + ")", "Open the contacts page");
  await evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(picker)});
    const transfer = new DataTransfer();
    const content = "姓名,电子邮件\\r\\n周示例,native-fixture@example.test\\r\\n重复,NATIVE-FIXTURE@example.test\\r\\n";
    transfer.items.add(new File([content], "synthetic.csv", {type: "text/csv"}));
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  })()`);
  await until("document.querySelector('[role=dialog]')?.textContent.includes('将导入 1 位，重复 1 位，无效 0 项')", "Preview real CSV parsing and deduplication");
  assert.deepEqual(await ipc("suggest_contacts", { query: "native-fixture@" }), []);
  const fits = await evaluate(`(() => {
    const dialog = document.querySelector('[role=dialog]');
    const bounds = dialog.getBoundingClientRect();
    const buttons = [...dialog.querySelectorAll('button')].filter(b=>['导入联系人','导出联系人','取消','确认导入'].includes(b.textContent.trim()));
    return buttons.length === 4 && buttons.every(b => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.left >= bounds.left && r.right <= bounds.right &&
        r.top >= bounds.top && r.bottom <= bounds.bottom && b.scrollWidth <= b.clientWidth + 1;
    });
  })()`);
  assert.ok(fits, "The contacts import actions must fit inside the narrow settings window");
  await capture("contacts-preview");
  await evaluate(button("确认导入") + ".click(); true");
  await waitFor(() => ipc("suggest_contacts", { query: "native-fixture@" }),
    (list) => list?.length === 1 && list[0].name === "周示例", "Use the imported contact for address suggestions");
  const exported = await ipc("export_contacts_csv");
  assert.match(exported.name, /^Waft Contacts(?: \(\d+\))?\.csv$/);
  const contents = readFileSync(exported.path, "utf8");
  assert.match(contents, /Name,Email\r\n/);
  assert.match(contents, /周示例,native-fixture@example\.test/);
  await evaluate("document.querySelector('[role=dialog] button:has(.lucide-x)').click(); true");
  await until("!document.querySelector('[role=dialog]')", "Close installed contacts settings");
  console.log("Installed app notification preference and CSV import, suggestions and export passed.");
}
