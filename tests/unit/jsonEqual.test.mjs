import assert from "node:assert/strict";
import test from "node:test";
import { jsonEqual } from "../../src/lib/jsonEqual.ts";
import { mutateJsonValue, randomJsonValue, seededRandom } from "../support/random.ts";

/** What the store compared with before: the two JSON texts. */
const sameJsonText = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function check(a, b, label = "") {
  assert.equal(jsonEqual(a, b), sameJsonText(a, b), label + " " + String(JSON.stringify(a)) + " vs " + String(JSON.stringify(b)));
  assert.equal(jsonEqual(b, a), sameJsonText(b, a), label + " (reversed)");
}

test("agrees with comparing JSON text on the rules that are easy to get wrong", () => {
  const cases = [
    [{ a: 1, b: 2 }, { b: 2, a: 1 }], // key order matters in JSON text
    [{ a: 1, b: undefined }, { a: 1 }], // an undefined property is not written
    [{ a: undefined, b: 1 }, { b: 1 }],
    [{ a: 1 }, { a: 1, b: () => 1 }],
    [{ a: 1 }, { a: 1, [Symbol("s")]: 2 }],
    [[undefined], [null]], // written as null inside an array
    [[() => 1, Symbol("s")], [null, null]],
    [[NaN], [null]],
    [{ a: Infinity }, { a: null }],
    [{ a: -Infinity }, { a: NaN }],
    [NaN, null],
    [0, -0],
    [[0], [-0]],
    [undefined, undefined],
    [undefined, null],
    [undefined, () => 1],
    [null, null],
    [null, {}],
    [[], {}],
    [[], []],
    [{}, {}],
    [[1, 2], [1, 2, undefined]],
    [new Array(2), [null, null]], // holes
    ["1", 1],
    ["null", null],
    [true, "true"],
    [{ 2: "b", 1: "a" }, { 1: "a", 2: "b" }], // integer keys are written in numeric order
    [{ a: { b: [1, { c: null }] } }, { a: { b: [1, { c: null }] } }],
    [{ a: { b: [1, { c: null }] } }, { a: { b: [1, { c: 0 }] } }],
    [new Date(0), "1970-01-01T00:00:00.000Z"],
    [{ at: new Date(0) }, { at: "1970-01-01T00:00:00.000Z" }],
    [new Number(1), 1],
    [new String("a"), "a"],
    [{ toJSON: () => undefined }, undefined],
    [{ a: { toJSON: () => undefined } }, {}],
    [[{ toJSON: () => undefined }], [null]],
    [{ toJSON: () => ({ a: 1 }) }, { a: 1 }],
    [Object.create(null), {}],
    [Object.assign(Object.create(null), { a: 1 }), { a: 1 }],
    [new Map([[1, 2]]), {}],
    [Object.assign([1], { extra: 1 }), [1]],
    ["a\ud800", "a\ud800"],
    ["😀", "😀"],
  ];
  for (const [a, b] of cases) check(a, b);
});

test("the same object is equal to itself, as before", () => {
  const value = { list: [1, { deep: "x" }], text: "y" };
  assert.equal(jsonEqual(value, value), true);
  assert.equal(jsonEqual(value, structuredClone(value)), true);
});

test("throws on a bigint, as JSON.stringify does", () => {
  assert.throws(() => JSON.stringify({ a: 1n }), TypeError);
  assert.throws(() => jsonEqual({ a: 1n }, { a: 1n }), TypeError);
});

test("agrees with comparing JSON text on 40,000 random pairs", () => {
  const random = seededRandom(20261201);
  let equal = 0;
  for (let i = 0; i < 40_000; i++) {
    const a = randomJsonValue(random);
    const b = random.chance(0.75) ? mutateJsonValue(random, a) : randomJsonValue(random);
    if (sameJsonText(a, b)) equal++;
    check(a, b, "pair " + i);
  }
  // The generator must exercise both answers.
  assert.ok(equal > 4000 && equal < 36_000, "equal pairs: " + equal);
});

test("agrees on mail rows as the backend sends them, changed one field at a time", () => {
  const thread = () => ({
    id: "t1", accountId: "a1", accountColor: "#3b82f6", accountEmail: "reader@example.test",
    subject: "Quarterly notes", snippet: "A short preview of the message",
    participants: [{ name: "Sender One", email: "sender.one@example.test" }, { name: "", email: "two@example.test" }],
    lastDate: 1_780_000_000_000, messageCount: 2, isUnread: true, isStarred: false, isImportant: false,
    inInbox: true, isArchived: false, isTrash: false, isSpam: false, isSent: false, isDraft: false,
    snoozeUntil: null, hasAttachments: true, trackerCount: 0, otpCode: null, labels: ["Work", "Notes"],
    folderId: "f1", securityRisk: "safe",
  });
  const base = thread();
  assert.equal(jsonEqual(base, thread()), true);
  const edits = [
    (t) => { t.isUnread = false; },
    (t) => { t.snippet += "."; },
    (t) => { t.participants[1].name = "Two"; },
    (t) => { t.participants.push({ name: "Three", email: "three@example.test" }); },
    (t) => { t.labels = ["Notes", "Work"]; },
    (t) => { t.labels = []; },
    (t) => { t.snoozeUntil = 1; },
    (t) => { delete t.securityRisk; },
    (t) => { t.securityRisk = undefined; },
    (t) => { t.lastDate += 1; },
    (t) => { t.extra = null; },
  ];
  for (const [index, edit] of edits.entries()) {
    const changed = thread();
    edit(changed);
    check(base, changed, "edit " + index);
    assert.equal(jsonEqual(base, changed), false, "edit " + index + " must be noticed");
  }
});
