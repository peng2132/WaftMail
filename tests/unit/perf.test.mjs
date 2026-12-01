import assert from "node:assert/strict";
import test from "node:test";
import { perfMark, perfMeasureFromMark, perfMeasureSince, perfNow, perfTime } from "../../src/lib/perf.ts";

const measures = (name) => performance.getEntriesByName(name, "measure");
const marks = (name) => performance.getEntriesByName(name, "mark");

test("perfTime returns the task's result and records one measure", () => {
  performance.clearMeasures("unit:time");
  assert.equal(perfTime("unit:time", () => 42), 42);
  assert.equal(measures("unit:time").length, 1);
  assert.ok(measures("unit:time")[0].duration >= 0);
});

test("perfTime lets the task's error through and still records the time", () => {
  performance.clearMeasures("unit:throws");
  assert.throws(() => perfTime("unit:throws", () => { throw new RangeError("from the task"); }), /from the task/);
  assert.equal(measures("unit:throws").length, 1);
});

test("a mark replaces the earlier mark of its name", () => {
  perfMark("unit:mark");
  perfMark("unit:mark");
  perfMark("unit:mark");
  assert.equal(marks("unit:mark").length, 1);
  performance.clearMarks("unit:mark");
});

test("a mark is measured once, and a missing mark is not an error", () => {
  performance.clearMeasures("unit:from-mark");
  perfMeasureFromMark("unit:from-mark", "unit:never-set");
  assert.equal(measures("unit:from-mark").length, 0);
  perfMark("unit:start");
  perfMeasureFromMark("unit:from-mark", "unit:start");
  assert.equal(measures("unit:from-mark").length, 1);
  assert.equal(marks("unit:start").length, 0);
  perfMeasureFromMark("unit:from-mark", "unit:start");
  assert.equal(measures("unit:from-mark").length, 1);
});

test("perfMeasureSince measures from a perfNow() time", () => {
  performance.clearMeasures("unit:since");
  const start = perfNow();
  assert.ok(start > 0);
  perfMeasureSince("unit:since", start);
  const [entry] = measures("unit:since");
  assert.ok(Math.abs(entry.startTime - start) < 1e-6);
});

test("the timeline does not grow without bound", () => {
  performance.clearMeasures("unit:many");
  for (let i = 0; i < 2500; i++) perfTime("unit:many", () => i);
  assert.ok(measures("unit:many").length <= 200, String(measures("unit:many").length));
  assert.ok(measures("unit:many").length >= 1);
  performance.clearMeasures("unit:many");
});

test("nothing here throws on bad input", () => {
  for (const name of ["", "x".repeat(10_000), "\u0000", "navigationStart"]) {
    assert.doesNotThrow(() => perfMark(name));
    assert.doesNotThrow(() => perfMeasureSince(name, perfNow()));
    assert.doesNotThrow(() => perfMeasureSince(name, NaN));
    assert.doesNotThrow(() => perfMeasureSince(name, -1));
    assert.doesNotThrow(() => perfMeasureSince(name, 1e18));
    assert.doesNotThrow(() => perfMeasureFromMark(name, name));
    assert.equal(perfTime(name, () => "ok"), "ok");
  }
});

test("without a performance timeline everything is a plain pass-through", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "performance");
  for (const substitute of [undefined, {}, { now: () => 1 }, { mark: 1, measure: 1, now: 1 }]) {
    Object.defineProperty(globalThis, "performance", { value: substitute, configurable: true, writable: true });
    try {
      // A new copy of the module, evaluated while there is no usable timeline.
      const bare = await import("../../src/lib/perf.ts?bare=" + JSON.stringify(substitute ?? null) + Math.random());
      assert.equal(bare.perfNow(), 0);
      assert.doesNotThrow(() => bare.perfMark("x"));
      assert.doesNotThrow(() => bare.perfMeasureSince("x", 0));
      assert.doesNotThrow(() => bare.perfMeasureFromMark("x", "y"));
      assert.equal(bare.perfTime("x", () => 7), 7);
      assert.throws(() => bare.perfTime("x", () => { throw new Error("task"); }), /task/);
    } finally {
      Object.defineProperty(globalThis, "performance", descriptor);
    }
  }
});

test("a timeline that throws is tolerated", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "performance");
  const hostile = {
    now() { throw new Error("now"); },
    mark() { throw new Error("mark"); },
    measure() { throw new Error("measure"); },
    clearMarks() { throw new Error("clearMarks"); },
    clearMeasures() { throw new Error("clearMeasures"); },
    getEntriesByName() { throw new Error("getEntriesByName"); },
  };
  Object.defineProperty(globalThis, "performance", { value: hostile, configurable: true, writable: true });
  try {
    const guarded = await import("../../src/lib/perf.ts?hostile=" + Math.random());
    assert.equal(guarded.perfNow(), 0);
    assert.doesNotThrow(() => guarded.perfMark("x"));
    assert.doesNotThrow(() => guarded.perfMeasureSince("x", 0));
    assert.doesNotThrow(() => guarded.perfMeasureFromMark("x", "y"));
    assert.equal(guarded.perfTime("x", () => 7), 7);
  } finally {
    Object.defineProperty(globalThis, "performance", descriptor);
  }
});
