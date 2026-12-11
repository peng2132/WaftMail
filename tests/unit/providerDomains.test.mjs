import assert from "node:assert/strict";
import test from "node:test";
import { addressParts, joinAddress, PROVIDER_DOMAINS } from "../../src/lib/providerDomains.ts";

test("personal-mail providers start on their usual domain; company and custom mail take any domain", () => {
  assert.equal(PROVIDER_DOMAINS.qq?.[0], "qq.com");
  assert.equal(PROVIDER_DOMAINS.netease163?.[0], "163.com");
  assert.equal(PROVIDER_DOMAINS.netease126?.[0], "126.com");
  assert.equal(PROVIDER_DOMAINS.icloud?.[0], "icloud.com");
  assert.equal(PROVIDER_DOMAINS.gmail?.[0], "gmail.com");
  for (const open of ["customImap", "exmailQq", "aliyunQiye", "feishu", "outlook", "demo"]) {
    assert.equal(PROVIDER_DOMAINS[open], undefined, open);
  }
  for (const [provider, domains] of Object.entries(PROVIDER_DOMAINS)) {
    assert.equal(new Set(domains).size, domains.length, provider);
    for (const domain of domains) assert.match(domain, /^[a-z0-9.-]+\.[a-z]+$/, provider);
  }
});

test("an address on one of the provider's domains splits into the name and that domain", () => {
  const qq = PROVIDER_DOMAINS.qq;
  assert.deepEqual(addressParts("10001@qq.com", qq), { local: "10001", domain: "qq.com" });
  assert.deepEqual(addressParts(" Lin.Wei@Foxmail.COM ", qq), { local: "Lin.Wei", domain: "foxmail.com" });
  assert.deepEqual(addressParts("vip@vip.qq.com", qq), { local: "vip", domain: "vip.qq.com" });
  for (const other of ["10001@example.test", "10001@", "@qq.com", "10001", "", "a@b@qq.com"]) {
    assert.equal(addressParts(other, qq), null, other);
  }
  assert.equal(addressParts("10001@qq.com", undefined), null);
});

test("the address is the typed name before the fixed domain, and nothing while no name is typed", () => {
  assert.equal(joinAddress("10001", "qq.com"), "10001@qq.com");
  assert.equal(joinAddress("  lin  ", "163.com"), "lin@163.com");
  assert.equal(joinAddress("", "qq.com"), "");
  assert.equal(joinAddress("   ", "qq.com"), "");
});
