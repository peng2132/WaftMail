import assert from "node:assert/strict";
import test from "node:test";
import { createLruCache } from "../../src/lib/lru.ts";

test("keeps the most recently used entries up to the entry limit", () => {
  const cache = createLruCache({ maxEntries: 3 });
  cache.set("a", 1);
  cache.set("b", 2);
  cache.set("c", 3);
  assert.equal(cache.get("a"), 1); // a is now the most recent
  cache.set("d", 4); // b is the oldest and leaves
  assert.deepEqual(cache.keys(), ["c", "a", "d"]);
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.size, 3);
});

test("storing a key again replaces its value and makes it the most recent", () => {
  const cache = createLruCache({ maxEntries: 2 });
  cache.set("a", 1);
  cache.set("b", 2);
  cache.set("a", 10);
  assert.deepEqual(cache.keys(), ["b", "a"]);
  cache.set("c", 3);
  assert.deepEqual(cache.keys(), ["a", "c"]);
  assert.equal(cache.get("a"), 10);
});

test("a miss does not disturb the order", () => {
  const cache = createLruCache({ maxEntries: 2 });
  cache.set("a", 1);
  cache.set("b", 2);
  assert.equal(cache.get("missing"), undefined);
  assert.deepEqual(cache.keys(), ["a", "b"]);
});

test("the weight budget evicts the oldest entries and tracks the total", () => {
  const cache = createLruCache({ maxEntries: 10, maxWeight: 10, weigh: (value) => value.length });
  cache.set("a", "xxxx");
  cache.set("b", "xxxx");
  assert.equal(cache.weight, 8);
  cache.set("c", "xxxx"); // 12 > 10: a leaves
  assert.deepEqual(cache.keys(), ["b", "c"]);
  assert.equal(cache.weight, 8);
  cache.set("b", "x"); // replacing subtracts the old weight first
  assert.equal(cache.weight, 5);
  cache.delete("c");
  assert.equal(cache.weight, 1);
  cache.clear();
  assert.equal(cache.weight, 0);
  assert.equal(cache.size, 0);
});

test("a value heavier than the whole budget is not kept, and drops what it would have replaced", () => {
  const cache = createLruCache({ maxEntries: 10, maxWeight: 5, weigh: (value) => value.length });
  assert.equal(cache.set("a", "xx"), true);
  assert.equal(cache.set("a", "xxxxxxxx"), false);
  assert.equal(cache.get("a"), undefined);
  assert.equal(cache.weight, 0);
  assert.equal(cache.set("b", "xxxxx"), true);
  assert.equal(cache.weight, 5);
});

test("the weigh function sees the key, and falsy values are stored like any other", () => {
  const cache = createLruCache({ maxEntries: 4, maxWeight: 100, weigh: (value, key) => key.length + String(value).length });
  cache.set("key", "");
  cache.set("zero", 0);
  assert.equal(cache.get("key"), "");
  assert.equal(cache.get("zero"), 0);
  assert.equal(cache.weight, 3 + 0 + 4 + 1);
});

test("never holds more than its limits over a long mixed run", () => {
  const cache = createLruCache({ maxEntries: 5, maxWeight: 40, weigh: (value) => value.length });
  const model = [];
  for (let step = 0; step < 2000; step++) {
    const key = "k" + ((step * 7919) % 17);
    if (step % 3 === 0) {
      const hit = cache.get(key);
      const index = model.findIndex((entry) => entry.key === key);
      assert.equal(hit, index < 0 ? undefined : model[index].value);
      if (index >= 0) model.push(...model.splice(index, 1));
    } else {
      const value = "v".repeat((step * 31) % 23);
      cache.set(key, value);
      const index = model.findIndex((entry) => entry.key === key);
      if (index >= 0) model.splice(index, 1);
      model.push({ key, value });
      while (model.length > 5 || model.reduce((sum, entry) => sum + entry.value.length, 0) > 40) model.shift();
    }
    assert.deepEqual(cache.keys(), model.map((entry) => entry.key));
    assert.ok(cache.size <= 5 && cache.weight <= 40);
  }
});
