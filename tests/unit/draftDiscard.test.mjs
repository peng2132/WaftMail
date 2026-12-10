import assert from "node:assert/strict";
import test from "node:test";
import { discardsDrafts } from "../../src/lib/draftDiscard.ts";

test("deleting in Drafts discards drafts only when every conversation holds one", () => {
  assert.equal(discardsDrafts("drafts", [true]), true);
  assert.equal(discardsDrafts("drafts", [true, true]), true);
  // A received mail opened from a search while Drafts is showing is deleted as usual.
  assert.equal(discardsDrafts("drafts", [false]), false);
  assert.equal(discardsDrafts("drafts", [true, false]), false);
  assert.equal(discardsDrafts("drafts", []), false);
});

test("outside Drafts a conversation with a draft is deleted whole", () => {
  for (const role of ["inbox", "label", "sent", "trash", "archive", "starred"]) {
    assert.equal(discardsDrafts(role, [true]), false, role);
  }
});
