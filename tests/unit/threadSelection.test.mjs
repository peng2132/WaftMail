import assert from "node:assert/strict";
import test from "node:test";
import { threadsInListOrder, threadsInSelectionOrder } from "../../src/lib/threadSelection.ts";

const threads = [
  { id: "a", accountId: "work", isStarred: false },
  { id: "b", accountId: "personal", isStarred: true },
  { id: "a", accountId: "work", isStarred: true },
];
const selections = [[], ["missing"], ["a"], ["b", "missing", "a", "b"], ["a", "a"]];

test("menu, drag and spam confirmation keep every matching row in list order", () => {
  for (const ids of selections) {
    const expected = threads.filter((thread) => ids.includes(thread.id));
    assert.deepEqual(threadsInListOrder(threads, ids), expected);
  }
});

test("palette targets retain repeated IDs in selection order and use their first matching row", () => {
  for (const ids of selections) {
    const expected = ids.map((id) => threads.find((thread) => thread.id === id)).filter(Boolean);
    assert.deepEqual(threadsInSelectionOrder(threads, ids), expected);
  }
});
