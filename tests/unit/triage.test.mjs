import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  ATTACHMENT_THRESHOLD,
  DECISION_SERVICES,
  PHISHING_HINT_THRESHOLD,
  TRIAGE_CATEGORIES,
  aliyunHost,
  decisionDraftOf,
  decisionGap,
  decisionReady,
  decisionService,
  effectiveTriageFilter,
  isLocalService,
  modelFlagsMissingAttachment,
  phishingHints,
  switchDecisionService,
  triageCategoryLabel,
  triageFiltersOffered,
} from "../../src/lib/triage.ts";

const JEV = "https://api.typesafe.ai/v1/systemone";
const config = (patch = {}) => ({
  enabled: true,
  provider: "jev",
  baseUrl: JEV,
  model: "jev-latest",
  protocol: "systemone",
  reply: true,
  categories: true,
  sendCheck: true,
  phishing: true,
  hasApiKey: true,
  ...patch,
});

test("the decision model counts as ready only when switched on and fully set up", () => {
  assert.equal(decisionReady(config()), true);
  assert.equal(decisionReady(null), false);
  assert.equal(decisionReady(undefined), false);
  assert.equal(decisionReady(config({ enabled: false })), false);
  // A remote service needs a key, an address and a model.
  assert.equal(decisionReady(config({ hasApiKey: false })), false);
  assert.equal(decisionReady(config({ baseUrl: "" })), false);
  assert.equal(decisionReady(config({ baseUrl: "  " })), false);
  assert.equal(decisionReady(config({ model: " " })), false);
  // A service on this computer needs no key.
  assert.equal(decisionReady(config({ baseUrl: "http://127.0.0.1:11434/v1", hasApiKey: false })), true);
});

test("what is still missing is named in the order the user fills it in", () => {
  assert.equal(decisionGap(config()), null);
  assert.equal(decisionGap(config({ baseUrl: "", model: "", hasApiKey: false })), "address");
  assert.equal(decisionGap(config({ model: "", hasApiKey: false })), "model");
  assert.equal(decisionGap(config({ hasApiKey: false })), "key");
  assert.equal(decisionGap({ baseUrl: "http://localhost:8080/v1", hasApiKey: false }), null);
});

test("only this computer's own addresses count as a local service", () => {
  for (const local of ["http://localhost:11434/v1", "http://127.0.0.1:8000", "http://[::1]:9/v1", " http://127.9.9.9/v1 "]) {
    assert.equal(isLocalService(local), true, local);
  }
  for (const remote of [
    "",
    "localhost",
    "https://llm.example.invalid/v1",
    "http://127.0.0.1.example.invalid/v1",
    "http://localhost.example.invalid/v1",
    "http://192.168.1.4/v1",
  ]) {
    assert.equal(isLocalService(remote), false, remote);
  }
});

test("the inbox offers the filters that are switched on, and nothing elsewhere", () => {
  assert.deepEqual(triageFiltersOffered(config(), "inbox"), { reply: true, categories: true });
  assert.deepEqual(triageFiltersOffered(config({ reply: false }), "inbox"), { reply: false, categories: true });
  assert.deepEqual(triageFiltersOffered(config({ categories: false }), "inbox"), { reply: true, categories: false });
  for (const role of ["sent", "drafts", "archive", "trash", "junk", ""]) {
    assert.deepEqual(triageFiltersOffered(config(), role), { reply: false, categories: false }, role);
  }
  assert.deepEqual(triageFiltersOffered(config({ enabled: false }), "inbox"), { reply: false, categories: false });
  assert.deepEqual(triageFiltersOffered(config({ hasApiKey: false }), "inbox"), { reply: false, categories: false });
  assert.deepEqual(triageFiltersOffered(null, "inbox"), { reply: false, categories: false });
});

test("a filter left over from another state never hides mail", () => {
  assert.equal(effectiveTriageFilter(config(), "inbox", "reply"), "reply");
  assert.equal(effectiveTriageFilter(config(), "inbox", "receipt"), "receipt");
  assert.equal(effectiveTriageFilter(config(), "inbox", null), null);
  assert.equal(effectiveTriageFilter(config(), "inbox", ""), null);
  // Another folder, the decision model switched off, or that one feature switched off.
  assert.equal(effectiveTriageFilter(config(), "sent", "reply"), null);
  assert.equal(effectiveTriageFilter(config({ enabled: false }), "inbox", "reply"), null);
  assert.equal(effectiveTriageFilter(config({ reply: false }), "inbox", "reply"), null);
  assert.equal(effectiveTriageFilter(config({ categories: false }), "inbox", "receipt"), null);
  assert.equal(effectiveTriageFilter(config({ categories: false }), "inbox", "reply"), "reply");
  // Anything that is not a known category is dropped.
  for (const unknown of ["all", "Reply", "people' OR 1=1 --", "__proto__"]) {
    assert.equal(effectiveTriageFilter(config(), "inbox", unknown), null, unknown);
  }
});

test("the categories match the ones the backend stores", () => {
  const rust = readFileSync(new URL("../../src-tauri/src/db/triage.rs", import.meta.url), "utf8");
  const listed = /pub const CATEGORIES: \[&str; \d+\] = \[([^\]]+)\]/.exec(rust);
  assert.ok(listed, "CATEGORIES in db/triage.rs");
  const backend = [...listed[1].matchAll(/"([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(TRIAGE_CATEGORIES.map((c) => c.id), backend);
  assert.equal(triageCategoryLabel("receipt"), "账单与订单");
  assert.equal(triageCategoryLabel("nothing"), undefined);
});

test("only traits the model is confident about are mentioned, most likely first", () => {
  assert.deepEqual(phishingHints(null), []);
  assert.deepEqual(phishingHints(undefined), []);
  assert.deepEqual(phishingHints({ urgent: 0.74, credentials: 0.2, impersonation: 0 }), []);
  assert.deepEqual(phishingHints({ urgent: PHISHING_HINT_THRESHOLD, credentials: 0.2, impersonation: 0 }), ["催促你立刻操作"]);
  assert.deepEqual(phishingHints({ urgent: 0.8, credentials: 0.99, impersonation: 0.9 }), [
    "索要密码、验证码或付款",
    "自称的机构与发件域名不符",
    "催促你立刻操作",
  ]);
  // An answer that is not a number says nothing.
  assert.deepEqual(phishingHints({ urgent: Number.NaN, credentials: Infinity, impersonation: undefined }), []);
});

test("the model adds an attachment warning only when sure, and never without an answer", () => {
  assert.equal(modelFlagsMissingAttachment(ATTACHMENT_THRESHOLD, 0, false), true);
  assert.equal(modelFlagsMissingAttachment(0.95, 0, false), true);
  assert.equal(modelFlagsMissingAttachment(0.69, 0, false), false);
  // Something is attached, or the keyword check has already raised it.
  assert.equal(modelFlagsMissingAttachment(0.95, 1, false), false);
  assert.equal(modelFlagsMissingAttachment(0.95, 0, true), false);
  // Off, slow or failed: no answer never holds a message back.
  for (const none of [null, undefined, Number.NaN, "0.9"]) {
    assert.equal(modelFlagsMissingAttachment(none, 0, false), false, String(none));
  }
});

test("the services offered match what the backend knows how to reach", () => {
  const rust = readFileSync(new URL("../../src-tauri/src/decision.rs", import.meta.url), "utf8");
  for (const service of DECISION_SERVICES.filter((s) => s.id !== "custom")) {
    const entry = new RegExp(
      'id: "' + service.id + '",[\\s\\S]*?model: "([^"]+)",[\\s\\S]*?protocol: "([^"]+)"'
    ).exec(rust);
    assert.ok(entry, service.id);
    assert.deepEqual([entry[1], entry[2]], [service.model, service.protocol], service.id);
  }
  assert.deepEqual(DECISION_SERVICES.map((s) => s.id), ["jev", "aliyun", "tencent", "custom"]);
  assert.equal(decisionService("tencent").protocol, "chat");
  // An unknown service falls back to the first one rather than breaking the page.
  assert.equal(decisionService("somewhere").id, "jev");
});

test("the settings page shows the short form of what is stored", () => {
  assert.deepEqual(decisionDraftOf(null), {
    enabled: false,
    provider: "jev",
    address: "",
    model: "jev-latest",
    protocol: "systemone",
    reply: true,
    categories: true,
    sendCheck: true,
    phishing: true,
  });
  const aliyun = decisionDraftOf(
    config({
      provider: "aliyun",
      baseUrl: "https://llm-synthetic123.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/systemone",
      model: "decision-model",
      phishing: false,
    })
  );
  assert.equal(aliyun.address, "llm-synthetic123.cn-beijing.maas.aliyuncs.com");
  assert.equal(aliyun.phishing, false);
  // A fixed service shows no address field; a custom one shows the address as typed.
  assert.equal(decisionDraftOf(config()).address, "");
  const custom = decisionDraftOf(config({ provider: "custom", baseUrl: "http://127.0.0.1:11434/v1", model: "small", protocol: "chat" }));
  assert.deepEqual([custom.address, custom.model, custom.protocol], ["http://127.0.0.1:11434/v1", "small", "chat"]);
  assert.equal(decisionDraftOf(config({ provider: "custom", protocol: "anything" })).protocol, "chat");
  assert.equal(decisionDraftOf(config({ provider: "tencent", protocol: "systemone", model: "" })).protocol, "chat");
  assert.equal(decisionDraftOf(config({ provider: "tencent", model: "" })).model, "hy4-flash");
});

test("only an Alibaba Cloud workspace host is shown back in its field", () => {
  assert.equal(aliyunHost("https://llm-x.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/systemone"), "llm-x.cn-beijing.maas.aliyuncs.com");
  for (const other of ["", "llm-x", "https://api.typesafe.ai/v1/systemone", "https://maas.aliyuncs.com.example.invalid/v1"]) {
    assert.equal(aliyunHost(other), "", other);
  }
});

test("choosing another service takes its own model and interface and keeps the switches", () => {
  const jev = decisionDraftOf(config({ reply: false }));
  const tencent = switchDecisionService(jev, "tencent");
  assert.deepEqual(
    [tencent.provider, tencent.address, tencent.model, tencent.protocol, tencent.enabled, tencent.reply],
    ["tencent", "", "hy4-flash", "chat", true, false]
  );
  const aliyun = switchDecisionService(tencent, "aliyun");
  assert.deepEqual([aliyun.address, aliyun.model, aliyun.protocol], ["", "decision-model", "systemone"]);
  const custom = switchDecisionService(aliyun, "custom");
  assert.deepEqual([custom.address, custom.model, custom.protocol], ["", "", "chat"]);
  // What was typed for a service earlier comes back with it.
  const typed = { address: "https://llm.example.invalid/v1", model: "tiny-flash", protocol: "systemone" };
  assert.deepEqual(
    (({ address, model, protocol }) => ({ address, model, protocol }))(switchDecisionService(jev, "custom", typed)),
    typed
  );
  // A fixed service never takes over an address or interface typed for another one.
  const back = switchDecisionService(custom, "jev", { address: "https://elsewhere.example.invalid", model: "jev-1.14.0", protocol: "chat" });
  assert.deepEqual([back.address, back.model, back.protocol], ["", "jev-1.14.0", "systemone"]);
});

test("every name the decision model shows has a translation", () => {
  const english = JSON.parse(readFileSync(new URL("../../src/i18n/messages/en.json", import.meta.url), "utf8"));
  const shown = [
    ...TRIAGE_CATEGORIES.map((c) => c.label),
    ...phishingHints({ urgent: 1, credentials: 1, impersonation: 1 }),
    ...DECISION_SERVICES.filter((s) => s.id !== "jev").map((s) => s.name),
    ...DECISION_SERVICES.map((s) => s.note),
  ];
  assert.deepEqual(shown.filter((text) => !Object.hasOwn(english, text)), []);
});
