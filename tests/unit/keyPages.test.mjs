import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { KEY_PAGE_SERVICES, keyPage } from "../../src/lib/keyPages.ts";
import { DECISION_SERVICES } from "../../src/lib/triage.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("every hosted service offered in settings has a page for creating a key", () => {
  const presets = /const AI_PRESETS = \[([\s\S]*?)\] as const;/.exec(read("../../src/components/SettingsModal.tsx"));
  assert.ok(presets, "AI_PRESETS in SettingsModal.tsx");
  const ai = [...presets[1].matchAll(/id: "([a-z]+)"/g)].map((m) => m[1]);
  assert.ok(ai.includes("deepseek") && ai.includes("custom"));
  // A service on this computer and a custom one have no page to go to.
  for (const id of ai) assert.equal(!!keyPage(id), id !== "ollama" && id !== "custom", id);
  for (const { id } of DECISION_SERVICES) assert.equal(!!keyPage(id), id !== "custom", id);
  // Nothing is listed that settings does not offer.
  const offered = new Set([...ai, ...DECISION_SERVICES.map((s) => s.id)]);
  assert.deepEqual(KEY_PAGE_SERVICES.filter((id) => !offered.has(id)), []);
});

test("a key page is a plain https address on the service's own site", () => {
  const hosts = {
    deepseek: "platform.deepseek.com",
    openai: "platform.openai.com",
    openrouter: "openrouter.ai",
    siliconflow: "cloud.siliconflow.cn",
    jev: "console.typesafe.ai",
    aliyun: "bailian.console.aliyun.com",
    tencent: "console.cloud.tencent.com",
  };
  assert.deepEqual([...KEY_PAGE_SERVICES].sort(), Object.keys(hosts).sort());
  for (const id of KEY_PAGE_SERVICES) {
    const url = new URL(keyPage(id).url);
    assert.equal(url.protocol, "https:", id);
    assert.equal(url.hostname, hosts[id], id);
    assert.equal(url.username + url.password + url.search + url.hash, "", id);
  }
});

test("an unknown service, or a name borrowed from Object, has no key page", () => {
  for (const id of ["", "custom", "ollama", "somewhere", "constructor", "__proto__", "toString"]) {
    assert.equal(keyPage(id), undefined, id);
  }
});

test("the service names shown in the link have a translation", () => {
  const english = JSON.parse(read("../../src/i18n/messages/en.json"));
  const names = KEY_PAGE_SERVICES.map((id) => keyPage(id).name).filter((name) => /\p{Script=Han}/u.test(name));
  assert.deepEqual(names.filter((name) => !Object.hasOwn(english, name)), []);
  assert.ok(Object.hasOwn(english, "前往 {0} 获取密钥") && Object.hasOwn(english, "前往{0}获取密钥"));
});
