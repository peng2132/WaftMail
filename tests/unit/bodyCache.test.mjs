import assert from "node:assert/strict";
import test from "node:test";
import { bodyByteSize, createMessageBodyCache } from "../../src/lib/bodyCache.ts";

const makeBody = (text) => ({
  htmlBody: `<p>${text}</p>`,
  textBody: text,
  inlinePreviews: {},
});

test("trim keeps open thread messages and frees inactive entries accurately", () => {
  const cache = createMessageBodyCache(1024, 8);
  const active = makeBody("active message body");
  const oldA = makeBody("older archived mail one");
  const oldB = makeBody("older archived mail two");

  cache.set("m-old-1", 1, oldA);
  cache.set("m-active", 2, active);
  cache.set("m-old-2", 1, oldB);
  assert.equal(cache.size, 3);
  assert.equal(cache.bytes, bodyByteSize(oldA) + bodyByteSize(active) + bodyByteSize(oldB));

  const evicted = cache.trim(new Set(["m-active"]));
  assert.equal(evicted, 2);
  assert.equal(cache.size, 1);
  assert.equal(cache.bytes, bodyByteSize(active));
  assert.deepEqual(cache.get("m-active", 2), active);
  assert.equal(cache.get("m-old-1", 1), undefined);
  assert.equal(cache.get("m-old-2", 1), undefined);
});

test("trim handles empty keep set without underflowing bytes", () => {
  const cache = createMessageBodyCache(1024, 8);
  cache.set("m1", 1, makeBody("hello"));
  const evicted = cache.trim();
  assert.equal(evicted, 1);
  assert.equal(cache.size, 0);
  assert.equal(cache.bytes, 0);
});
